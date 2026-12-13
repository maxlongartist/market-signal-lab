'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Config = require('../extension/src/shared/config');
const ShadowTrader = require('../extension/src/strategy/shadow-trader');

function makeSignal(overrides = {}) {
  const t = Math.floor(Date.UTC(2026, 5, 10, 14, 15, 0) / 1000); // 10:15 ET AM Silver Bullet
  return Object.assign(
    {
      id: `sig_${t}`,
      index: 50,
      time: t,
      symbol: 'NQ-PERP',
      timeframeSec: 180,
      direction: 'long',
      playbookId: 'sweepFvg',
      playbookName: 'Sweep + MSS + FVG',
      shortTag: 'SWEEP+FVG',
      grade: 'B+',
      score: 70,
      session: 'AM SB',
      entry: 25300,
      sl: 25280, // 20pt stop
      tp1: 25330, // 1.5R
      tp2: 25350, // 2.5R
      rr1: 1.5,
      rr2: 2.5,
      reasons: ['Swept Lon L', 'Bull MSS', 'Bull FVG'],
    },
    overrides
  );
}

test('ShadowTrader enforces B+ threshold, logs skipped B signals, and prevents duplicates', () => {
  const journal = ShadowTrader.createEmptyJournal(50000);
  const settings = Config.deepMergeSettings(Config.DEFAULT_SETTINGS, {
    shadow: { enabled: true, minGrade: 'B+', slippagePoints: 0.5, feeBps: 0 },
  });

  // Below threshold (B = 60 < 65) should be skipped & logged
  const lowRes = ShadowTrader.openShadowTrade(
    journal,
    makeSignal({ id: 'low_1', grade: 'B', score: 60 }),
    settings,
    'LIVE'
  );
  assert.equal(lowRes.opened, false);
  assert.equal(lowRes.reason, 'below-grade');
  assert.equal(journal.trades.length, 0);
  assert.ok(journal.logs.some((l) => l.tag === 'SKIP'));

  // B+ (70 >= 65) should open cleanly with slippage applied
  const okRes = ShadowTrader.openShadowTrade(
    journal,
    makeSignal({ id: 'bplus_1', grade: 'B+', score: 70 }),
    settings,
    'LIVE'
  );
  assert.equal(okRes.opened, true);
  assert.equal(okRes.trade.fillEntry, 25300.5); // 25300 + 0.5pt slippage
  assert.equal(okRes.trade.status, 'OPEN');

  // Re-submitting same signal id must be ignored
  const dupRes = ShadowTrader.openShadowTrade(
    journal,
    makeSignal({ id: 'bplus_1', grade: 'B+', score: 70 }),
    settings,
    'LIVE'
  );
  assert.equal(dupRes.opened, false);
  assert.equal(dupRes.reason, 'already-seen');
});

test('ShadowTrader partial_be scales 50% at TP1, trails SL to BE, and tracks MFE/MAE accurately', () => {
  const journal = ShadowTrader.createEmptyJournal(50000);
  const settings = Config.deepMergeSettings(Config.DEFAULT_SETTINGS, {
    propRisk: { accountSize: 50000, riskPerTradePct: 0.5 }, // $250 risk
    shadow: { enabled: true, minGrade: 'B+', scaleOutMode: 'partial_be', useAssetSlippage: false, slippagePoints: 0, feeBps: 0 },
  });

  const sig = makeSignal({ id: 'runner_1', entry: 25300, sl: 25280, tp1: 25330, tp2: 25350 });
  const { trade } = ShadowTrader.openShadowTrade(journal, sig, settings, 'LIVE');

  // Bar 1: dips -6pts (MAE=6) then rallies to TP1 (25330 -> MFE=30)
  ShadowTrader.updateOpenTradesWithBar(
    journal,
    { time: sig.time + 180, open: 25300, high: 25334, low: 25294, close: 25328, volume: 900 },
    settings,
    'LIVE'
  );
  assert.equal(trade.status, 'PARTIAL_TP1');
  assert.equal(trade.remainingFraction, 0.5);
  assert.equal(trade.currentSl, 25300, 'SL must trail immediately to breakeven after TP1');
  assert.equal(trade.maePoints, 6);
  assert.equal(trade.mfePoints, 34);

  // Bar 2: retraces back to breakeven (25300) -> exits runner as TP1+BE profit!
  ShadowTrader.updateOpenTradesWithBar(
    journal,
    { time: sig.time + 360, open: 25325, high: 25326, low: 25298, close: 25302, volume: 800 },
    settings,
    'LIVE'
  );
  assert.equal(trade.status, 'CLOSED');
  assert.equal(trade.exitReason, 'TP1+BE');
  // 50% of 30pts * $12.50/pt = +$187.50 (+0.75R)
  assert.equal(trade.netPnl, 187.5);
  assert.equal(trade.rMultiple, 0.75);
});

test('ShadowTrader enforces conservative worst-case SL fill when same bar hits both SL and TP', () => {
  const journal = ShadowTrader.createEmptyJournal(50000);
  const settings = Config.deepMergeSettings(Config.DEFAULT_SETTINGS, {
    shadow: { enabled: true, minGrade: 'B+', scaleOutMode: 'tp1_full', useAssetSlippage: false, slippagePoints: 0, feeBps: 0 },
  });
  const sig = makeSignal({ id: 'whipsaw_1', entry: 25300, sl: 25280, tp1: 25330, tp2: 25350 });
  const { trade } = ShadowTrader.openShadowTrade(journal, sig, settings, 'LIVE');

  // Huge news whipsaw bar touches BOTH 25275 (SL) and 25340 (TP1)
  ShadowTrader.updateOpenTradesWithBar(
    journal,
    { time: sig.time + 180, open: 25300, high: 25340, low: 25275, close: 25335, volume: 3000 },
    settings,
    'LIVE'
  );
  assert.equal(trade.status, 'CLOSED');
  assert.equal(trade.exitReason, 'SL', 'Conservative fill must count SL first on dual-touch bar');
  assert.equal(trade.netPnl, -250);
});

test('computeJournalStats calculates Win Rate, Profit Factor, Vest Prop Guardrails, and CSV export', () => {
  const journal = ShadowTrader.createEmptyJournal(50000);
  const settings = Config.deepMergeSettings(Config.DEFAULT_SETTINGS, {
    propRisk: { accountSize: 50000, riskPerTradePct: 1.0, dailyLossLimitPct: 3.0, maxDrawdownPct: 6.0 },
    shadow: { enabled: true, minGrade: 'B+', scaleOutMode: 'tp2_full', useAssetSlippage: false, slippagePoints: 0, feeBps: 0 },
  });

  // Trade 1: Win (+2.5R = +$1250)
  const s1 = makeSignal({ id: 't1', time: 1781100900, grade: 'A+', score: 90 });
  ShadowTrader.openShadowTrade(journal, s1, settings, 'LIVE');
  ShadowTrader.updateOpenTradesWithBar(
    journal,
    { time: s1.time + 180, open: 25300, high: 25355, low: 25295, close: 25352 },
    settings,
    'LIVE'
  );

  // Trade 2: Loss (-1.0R = -$500)
  const s2 = makeSignal({ id: 't2', time: 1781102000, grade: 'B+', score: 68, playbookId: 'nyOrb', playbookName: 'NY 15m ORB' });
  ShadowTrader.openShadowTrade(journal, s2, settings, 'LIVE');
  ShadowTrader.updateOpenTradesWithBar(
    journal,
    { time: s2.time + 180, open: 25300, high: 25305, low: 25275, close: 25278 },
    settings,
    'LIVE'
  );

  const stats = ShadowTrader.computeJournalStats(journal, settings, 'LIVE');
  assert.equal(stats.closedCount, 2);
  assert.equal(stats.wins, 1);
  assert.equal(stats.losses, 1);
  assert.equal(stats.winRate, 50);
  assert.equal(stats.profitFactor, 2.5);
  assert.equal(stats.netPnl, 750);
  assert.equal(stats.totalR, 1.5);
  assert.equal(stats.propStatus, 'SAFE');
  assert.equal(stats.byPlaybook.length, 2);
  assert.equal(stats.byGrade.length, 2);

  const csv = ShadowTrader.exportTradesToCSV(journal.trades);
  assert.ok(csv.includes('Sweep + MSS + FVG') && csv.includes('NY 15m ORB'));
});

test('NQ preset changes reject stale or pre-selection live entries and continue managing open trades', () => {
  const journal = ShadowTrader.createEmptyJournal();
  const signal = makeSignal({ id: 'pullback', playbookId: 'vwapPullback', score: 84, grade: 'A' });
  const timeframeSec = signal.timeframeSec;
  const confirmedAt = signal.time + timeframeSec;
  const bars = Array.from({ length: 52 }, (_, index) => ({
    time: signal.time + (index - signal.index) * timeframeSec,
    open: 25300, high: 25308, low: 25295, close: 25302, volume: 1000,
  }));
  const analysis = { ready: true, observedAt: bars.at(-1).time, symbol: 'NQ-PERP', nqPreset: 'vwap-pullback', timeframeSec, signals: [signal] };
  const settings = Config.deepMergeSettings(Config.DEFAULT_SETTINGS, {
    nqPreset: 'vwap-pullback',
    nqPresetSince: confirmedAt + 1,
    shadow: { feeBps: 0 },
  });
  assert.equal(ShadowTrader.processLiveUpdate(journal, analysis, bars, settings).changed, false);

  settings.nqPresetSince = confirmedAt - 1;
  const stale = { ...analysis, nqPreset: 'custom' };
  assert.equal(ShadowTrader.processLiveUpdate(journal, stale, bars, settings).changed, false);
  assert.equal(journal.trades.length, 0);

  assert.equal(ShadowTrader.processLiveUpdate(journal, analysis, bars, settings).changed, true);
  const [trade] = journal.trades;
  assert.equal(trade.nqPreset, 'vwap-pullback');
  assert.match(ShadowTrader.exportTradesToCSV(journal.trades), /NQPreset\n.*"VWAP Pullback"/);

  settings.nqPreset = 'vwap-reversion';
  bars.push({ ...bars.at(-1), time: bars.at(-1).time + timeframeSec, low: 25270 });
  assert.equal(ShadowTrader.processLiveUpdate(journal, analysis, bars, settings).changed, true);
  assert.equal(trade.status, 'CLOSED');
  assert.equal(ShadowTrader.computeJournalStats(journal, settings, 'LIVE').byPreset[0].key, 'VWAP Pullback');
});

test('replays have independent market limits and live flips require the same asset', () => {
  const journal = ShadowTrader.createEmptyJournal();
  const settings = Config.deepMergeSettings(Config.DEFAULT_SETTINGS, { shadow: { allowOppositeFlip: true } });
  const nq = makeSignal({ score: 88, grade: 'A+' });
  const btc = makeSignal({
    id: 'btc', symbol: 'BTC-PERP', direction: 'short', score: 88, grade: 'A+',
    entry: 60000, sl: 60600, tp1: 59100, tp2: 58500,
  });

  assert.equal(ShadowTrader.openShadowTrade(journal, btc, settings, 'REPLAY').opened, true);
  assert.equal(ShadowTrader.openShadowTrade(journal, nq, settings, 'REPLAY').opened, true);
  const { trade } = ShadowTrader.openShadowTrade(journal, btc, settings, 'LIVE');
  const second = ShadowTrader.openShadowTrade(journal, nq, settings, 'LIVE');
  assert.equal(second.reason, 'max-concurrent');
  assert.equal(trade.status, 'OPEN');
});

function forwardFixture() {
  const signal = makeSignal({ score: 86, grade: 'A+', index: 50 });
  const bars = Array.from({ length: 52 }, (_, index) => ({
    time: signal.time + (index - signal.index) * 180,
    open: 25301, low: 25293, high: 25308, close: 25302,
  }));
  const analysis = { ready: true, timeframeSec: 180, symbol: signal.symbol,
    signals: [signal], observedAt: bars.at(-1).time + 15 };
  return { signal, bars, analysis, settings: Config.deepMergeSettings(Config.DEFAULT_SETTINGS, { shadow: { feeBps: 0 } }) };
}

test('forward fills use the observed price and ignore pre-fill wicks and pre-TP1 lows on refresh', () => {
  const { bars, analysis, settings } = forwardFixture();
  const journal = ShadowTrader.createEmptyJournal();
  const run = () => ShadowTrader.processLiveUpdate(journal, analysis, bars, settings);
  run();
  const [trade] = journal.trades;
  assert.equal(trade.openedAt, analysis.observedAt);
  assert.equal(trade.observedPrice, 25302);
  assert.equal(trade.plannedEntry, 25300);
  assert.equal(trade.fillEntry, 25302 + Config.getAssetProfile('NQ-PERP').defaultSlippage);
  assert.equal(run().changed, false);
  const current = bars.at(-1);
  current.high = 25334;
  current.close = 25329;
  analysis.observedAt++;
  run();
  assert.equal(trade.status, 'PARTIAL_TP1');
  assert.equal(run().changed, false);
  bars.push({ ...current, time: current.time + 180, low: 25320, close: 25327 });
  analysis.observedAt += 180;
  run();
  assert.equal(trade.status, 'PARTIAL_TP1');
  assert.equal(run().changed, false);
  bars.at(-1).close = trade.fillEntry;
  bars.at(-1).low = trade.fillEntry;
  run();
  assert.equal(trade.exitReason, 'TP1+BE');
  assert.ok(trade.closedAt >= trade.events.find(e => e.type === 'PARTIAL').ts);
});

test('late and expired forward fills are skipped and logged once', () => {
  const { bars, analysis, settings } = forwardFixture();
  const journal = ShadowTrader.createEmptyJournal();
  const last = bars.at(-1);
  last.high = last.close = 25320;
  const initialTime = analysis.observedAt;
  analysis.observedAt += 180;
  assert.equal(ShadowTrader.processLiveUpdate(journal, analysis, bars, settings).changed, false);
  analysis.observedAt = initialTime;
  assert.equal(ShadowTrader.processLiveUpdate(journal, analysis, bars, settings).changed, true);
  assert.equal(ShadowTrader.processLiveUpdate(journal, analysis, bars, settings).changed, false);
  assert.equal(journal.trades.length, 0);
  assert.equal(journal.logs.length, 1);
  assert.match(journal.logs[0].message, /Entry late/);
  assert.equal(Config.entryQuality({ direction: 'short', sl: 110, tp1: 80 }, 90).r, 0.5);
});

test('NQ preset journals independently take the same observation and never enter account totals', () => {
  const { signal, bars, analysis, settings } = forwardFixture();
  const journal = ShadowTrader.createEmptyJournal();
  analysis.presetSignals = Object.fromEntries(Config.NQ_PRESETS.filter(p => p.playbook)
    .map(p => [p.id, [{ ...signal, playbookId: p.playbook }]]));
  const run = () => ShadowTrader.updatePresetJournals(journal, analysis, bars, settings);
  assert.equal(run(), true);
  const books = Object.values(journal.presetJournals);
  assert.equal(books.length, 5);
  assert.ok(books.every(book => book.trades.length === 1 && book.trades[0].openedAt === analysis.observedAt));
  settings.nqPreset = 'ny-orb';
  assert.equal(run(), false);
  assert.equal(ShadowTrader.computeJournalStats(journal, settings).openCount, 0);
  analysis.symbol = 'BTC-PERP';
  assert.equal(run(), false);
});

test('NQ forward fills skip a trade with less than 1R after configured costs', () => {
  const { analysis, bars, settings } = forwardFixture();
  settings.shadow.feeBps = 2;
  const journal = ShadowTrader.createEmptyJournal();
  ShadowTrader.processLiveUpdate(journal, analysis, bars, settings);
  assert.equal(journal.trades.length, 0);
  assert.match(journal.logs[0].message, /Below 1R after costs/);
});
