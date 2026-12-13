'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Config = require('../extension/src/shared/config');
const SignalEngine = require('../extension/src/strategy/signal-engine');

function buildNySweepFvgRally() {
  // Starts at 08:45 ET (12:45 UTC on 2026-06-10 EDT) -> runs through NY AM Silver Bullet
  const startTs = Math.floor(Date.UTC(2026, 5, 10, 12, 45, 0) / 1000);
  const bars = [];
  let p = 21430;
  for (let i = 0; i < 120; i++) {
    let o = p;
    let c = p;
    let h, l;
    let vol = 550;

    if (i < 45) {
      // Pre-market oscillation between 21415 and 21442
      const target = 21428 + Math.sin(i * 0.45) * 11;
      c = target;
      h = Math.max(o, c) + 3;
      l = Math.min(o, c) - 3;
    } else if (i < 60) {
      // 09:30 - 09:45 NY ORB range: 21412 - 21448
      const target = 21430 + Math.sin((i - 45) * 0.6) * 16;
      c = target;
      h = Math.max(o, c) + 3;
      l = Math.min(o, c) - 3;
      vol = 850;
    } else if (i === 65) {
      // Liquidity sweep below ORL (21412 -> 21401) and closes back above at 21419
      o = 21417;
      l = 21401;
      c = 21419;
      h = 21422;
      vol = 2100;
    } else if (i === 66) {
      // Impulsive bullish displacement candle
      o = 21419;
      l = 21418;
      c = 21442;
      h = 21445;
      vol = 2400;
    } else if (i === 67) {
      // Completes bullish FVG (low 21434 > bar65.high 21422) and breaks ORH!
      o = 21442;
      l = 21434;
      c = 21456;
      h = 21459;
      vol = 1950;
    } else {
      // Clean uptrend follow-through so TP1 & TP2 get hit!
      c = o + 3.2;
      h = c + 2.5;
      l = o - 1.5;
      vol = 900;
    }

    bars.push({
      time: startTs + i * 60,
      open: o,
      high: h,
      low: l,
      close: c,
      volume: vol,
    });
    p = c;
  }
  return bars;
}

test('SignalEngine detects Sweep + MSS + FVG / ORB long setup and hits TP2 cleanly', () => {
  const candles = buildNySweepFvgRally();
  const res = SignalEngine.analyze(candles, { minGrade: 'B+' }, { symbol: 'NDX-USD-PERP', assumeLastClosed: true });

  assert.equal(res.ready, true);
  assert.equal(res.isNQ, true);
  assert.ok(res.signals.length >= 1, `Expected at least 1 high-grade signal, got ${res.signals.length}`);

  const longSig = res.signals.find((s) => s.direction === 'long' && s.index >= 65 && s.index <= 70);
  assert.ok(longSig, 'Should emit a LONG signal right on the sweep/FVG/ORB breakout window');
  assert.ok(longSig.score >= 65, `Expected confluence score >= 65, got ${longSig.score}`);
  assert.ok(longSig.sl < longSig.entry, 'Long SL must be below entry');
  assert.ok(longSig.tp1 > longSig.entry && longSig.tp2 > longSig.tp1, 'Long TP1/TP2 must be above entry');
  assert.equal(longSig.status, 'TP2', 'Uptrend follow-through should hit TP2');
  assert.equal(longSig.isActionable, false, 'Already-closed historical signal must not be flagged as live actionable');
  assert.equal(res.activeSignal, null, 'activeSignal must be null when latest signal is already closed/stale');
});

test('SignalEngine is strictly non-repainting for closed-bar structure and levels', () => {
  const full = buildNySweepFvgRally();
  const cutoff = 68; // Bar 67 is the last closed bar when full.slice(0, 68) is analyzed with assumeLastClosed: true
  const prefixRes = SignalEngine.analyze(
    full.slice(0, cutoff),
    { minGrade: 'B' },
    { symbol: 'NDX-USD-PERP', assumeLastClosed: true }
  );
  const fullRes = SignalEngine.analyze(
    full,
    { minGrade: 'B' },
    { symbol: 'NDX-USD-PERP', assumeLastClosed: true }
  );

  const prefixSig = prefixRes.signals.find((s) => s.index === 66 || s.index === 67);
  assert.ok(prefixSig, 'Prefix analysis should fire signal immediately upon close without future bars');

  const matchingFullSig = fullRes.signals.find(
    (s) => s.index === prefixSig.index && s.direction === prefixSig.direction
  );
  assert.ok(matchingFullSig, 'Signal must persist at the exact same bar when future candles arrive');
  assert.equal(matchingFullSig.entry, prefixSig.entry);
  assert.equal(matchingFullSig.sl, prefixSig.sl);
});

test('calculatePropSizing computes exact Vest Markets perps notional and DLL risk usage', () => {
  const sizing = SignalEngine.calculatePropSizing(
    21500,
    21480, // 20pt stop
    { accountSize: 50000, riskPerTradePct: 0.5, dailyLossLimitPct: 3.0, maxDrawdownPct: 6.0 },
    true
  );
  // 0.5% of $50,000 = $250 risk. Stop = 20 pts.
  // $250 / 20 pts = $12.50/pt => Notional = $250 * 21500 / 20 = $268,750
  assert.equal(sizing.stopPoints, 20);
  assert.equal(sizing.riskDollars, 250);
  assert.equal(sizing.dollarsPerPoint, 12.5);
  assert.equal(sizing.notionalUSD, 268750);
  assert.equal(sizing.mnqEquivalent, 6.3);
  assert.equal(Math.round(sizing.dllUsagePct), 17); // 0.5% / 3% = 16.7%
});

test('Config.isNQSymbol recognizes Vest Markets NQ perpetual aliases', () => {
  assert.equal(Config.isNQSymbol('NDX-USD-PERP'), true);
  assert.equal(Config.isNQSymbol('NQ-PERP'), true);
  assert.equal(Config.isNQSymbol('NQ-USD-PERP'), true);
  assert.equal(Config.isNQSymbol('NAS100'), true);
  assert.equal(Config.isNQSymbol('BTC-USD-PERP'), false);
});

test('SignalEngine fires VWAP + EMA Trend Micro-Pullback in confirmed NQ uptrend', () => {
  // 09:30 ET steady bullish uptrend with a controlled pullback to EMA9/21 then engulfing bounce
  const startTs = Math.floor(Date.UTC(2026, 5, 10, 13, 30, 0) / 1000);
  const bars = [];
  let p = 21300;
  for (let i = 0; i < 90; i++) {
    let o = p;
    let c, h, l;
    let vol = 700;
    if (i < 72) {
      // Strong steady climb to establish EMA9 > EMA21 > EMA50, price > VWAP, ADX > 22
      c = o + (i % 7 === 0 ? -2.5 : 4.2);
      h = Math.max(o, c) + 2;
      l = Math.min(o, c) - 2;
      vol = 800;
    } else if (i === 72) {
      // Controlled low-volume pullback down into EMA9..21 pocket
      c = o - 14;
      h = o + 1;
      l = c - 3;
      vol = 420;
    } else if (i === 73) {
      // High-volume bullish rejection & engulfing bar closing back above EMA9
      c = o + 20;
      l = o - 7;
      h = c + 2;
      vol = 1850;
    } else {
      c = o + 3.5;
      h = c + 2;
      l = o - 1.5;
      vol = 850;
    }
    bars.push({ time: startTs + i * 60, open: o, high: h, low: l, close: c, volume: vol });
    p = c;
  }

  const res = SignalEngine.analyze(
    bars,
    {
      minGrade: 'B+',
      nqPreset: 'vwap-pullback',
    },
    { symbol: 'NDX-USD-PERP', assumeLastClosed: true }
  );

  assert.ok(res.signals.every((signal) => signal.playbookId === 'vwapPullback'));
  const pbSig = res.signals.find((s) => s.playbookId === 'vwapPullback' && s.direction === 'long');
  assert.ok(pbSig, 'Should emit a VWAP + EMA Trend Pullback LONG signal');
  assert.ok(pbSig.score >= 65, `Expected score >= 65, got ${pbSig.score}`);
});

test('SignalEngine fires VWAP -2σ Climax Reversion on overextended long-wick exhaustion', () => {
  // Oscillating range so VWAP bands build cleanly, then sharp flush below -2σ with climax wick
  const startTs = Math.floor(Date.UTC(2026, 5, 10, 13, 30, 0) / 1000);
  const bars = [];
  let p = 21450;
  for (let i = 0; i < 95; i++) {
    let o = p;
    let c, h, l;
    let vol = 750;
    if (i < 60) {
      // Wide range oscillation around 21450 so VWAP stdDev widens and ADX stays modest
      const target = 21450 + Math.sin(i * 0.32) * 32;
      c = target;
      h = Math.max(o, c) + 5;
      l = Math.min(o, c) - 5;
    } else if (i < 74) {
      // Flush downward past -2σ
      c = o - 7.5;
      h = o + 2;
      l = c - 3;
      vol = 950;
    } else if (i === 74) {
      // Climax exhaustion hammer well below -2σ with huge lower rejection wick + volume spike
      o = p;
      l = p - 32;
      c = p + 14;
      h = c + 2;
      vol = 2800;
    } else {
      // Mean reversion bounce back toward VWAP
      c = o + 6.5;
      h = c + 3;
      l = o - 2;
    }
    bars.push({ time: startTs + i * 60, open: o, high: h, low: l, close: c, volume: vol });
    p = c;
  }

  const res = SignalEngine.analyze(
    bars,
    {
      minGrade: 'B',
      nqPreset: 'vwap-reversion',
    },
    { symbol: 'NDX-USD-PERP', assumeLastClosed: true }
  );

  assert.ok(res.signals.every((signal) => signal.playbookId === 'extremeRevert'));
  const revSig = res.signals.find((s) => s.playbookId === 'extremeRevert' && s.direction === 'long');
  assert.ok(revSig, 'Should emit a VWAP -2σ Climax Reversion LONG signal');
  assert.ok(revSig.tp2 > revSig.entry, 'Reversion TP2 should target upward back toward VWAP');
});


test('NY ORB preset scopes the playbook to NQ and requires bars that fit a 15-minute range', () => {
  const candles = buildNySweepFvgRally();
  const settings = { minGrade: 'B', nqPreset: 'ny-orb', orbMinutes: 5 };
  const options = { symbol: 'NDX-USD-PERP', timeframeSec: 60, assumeLastClosed: true };
  const nq = SignalEngine.analyze(candles, settings, options);
  assert.equal(nq.nqPreset, 'ny-orb');
  assert.equal(nq.structure.orb.orbMinutes, 15);
  assert.ok(nq.signals.length > 0, 'fixture produces an opening range signal');
  assert.ok(nq.signals.every((signal) => signal.playbookId === 'nyOrb'));

  const broadBar = SignalEngine.analyze(candles, settings, { ...options, timeframeSec: 1800 });
  assert.ok(broadBar.nqPresetNotice);
  assert.equal(broadBar.structure.orb, null);
  assert.deepEqual(broadBar.signals, []);

  const btcOptions = { ...options, symbol: 'BTC-PERP' };
  const btc = SignalEngine.analyze(candles, settings, btcOptions);
  assert.deepEqual(btc, SignalEngine.analyze(candles, { ...settings, nqPreset: 'custom' }, btcOptions));
});

test('NQ first retest waits for a fresh opening range hold on both sides', () => {
  const bars = buildNySweepFvgRally().slice(0, 69);
  const edge = Math.max(...bars.slice(45, 60).map(c => c.high));
  Object.assign(bars[68], { open: edge + 0.5, low: edge - 1, high: edge + 5, close: edge + 4.5 });
  const options = { symbol: 'NQ-PERP', timeframeSec: 60, assumeLastClosed: true };
  const analyze = (candles, opts = options) => SignalEngine.analyze(candles,
    { nqPreset: 'ny-orb-retest', minGrade: 'B' }, opts);
  assert.equal(analyze(bars.slice(0, -1)).signals.length, 0);
  const signal = analyze(bars).signals.at(-1);
  assert.equal(signal?.index, 68);
  assert.equal(signal.playbookId, 'nyOrbFirstRetest');
  assert.equal(signal.direction, 'long');
  // A failed first touch consumes this breakout, even if the next bar holds.
  const failedTouch = { ...bars[68], open: edge + 4, close: edge + 1 };
  const secondTouch = { ...bars[68], time: bars[68].time + 60 };
  assert.deepEqual(analyze([...bars.slice(0, -1), failedTouch, secondTouch]).signals, []);
  const mirrored = bars.map(c => ({ ...c, open: 43000 - c.open, close: 43000 - c.close,
    high: 43000 - c.low, low: 43000 - c.high }));
  assert.equal(analyze(mirrored).signals.at(-1)?.direction, 'short');
  assert.deepEqual(analyze(bars.filter((_, i) => i !== 48)).signals, []);
  assert.deepEqual(analyze(bars.map((c, i) => i === 67 ? { ...c, volume: 10 } : c)).signals, []);
  assert.deepEqual(analyze(bars, { ...options, assumeLastClosed: false }).signals, []);
  assert.ok(analyze(bars, { ...options, timeframeSec: 1800 }).nqPresetNotice);
});

test('NQ IFVG requires a close-through and a separate first retest for longs and shorts', () => {
  const history = buildNySweepFvgRally().slice(0, 78);
  const price = history.at(-1).close;
  const start = history.at(-1).time + 60;
  const pattern = [
    [1, 4, 0, 2], [2, 3, -12, -11], [-11, -6, -13, -9], // bearish gap [-6, 0]
    [-9, 2, -10, -1], // wick above 0 cannot invert
    [-1, 6, -2, 5], // close-through
    [2, 8, -1, 7], // first retest
  ].map(([o,h,l,c], i) => ({time: start + 60*i, open: price+o, high: price+h,
    low: price+l, close: price+c, volume: 2400}));
  const bars = history.concat(pattern);
  const settings = { nqPreset: 'inverse-fvg', minGrade: 'B' };
  const run = (candles, opts = {}) => SignalEngine.analyze(candles, settings,
    { symbol: 'NQ-PERP', timeframeSec: 60, assumeLastClosed: true, ...opts });
  for (const mirror of [false, true]) {
    const data = mirror ? bars.map(c => ({ ...c, open: 2*price-c.open, close: 2*price-c.close,
      high: 2*price-c.low, low: 2*price-c.high })) : bars;
    const sig = run(data).signals.find(s => s.index === data.length-1);
    assert.equal(sig?.direction, mirror ? 'short' : 'long');
    assert.equal(sig.zoneRef.invertedAt, data.length-2);
    assert.ok(mirror ? sig.sl > sig.zoneRef.top : sig.sl < sig.zoneRef.bottom);
    assert.ok(!run(data, { assumeLastClosed: false }).signals.some(s => s.index === data.length-1));
  }
  const runNoGap = run(bars.filter((_, i) => i !== bars.length-2));
  assert.ok(!runNoGap.signals.some(s => s.time === bars.at(-1).time));
  assert.ok(!run(bars, { symbol: 'ES-PERP' }).signals.some(s => s.playbookId === 'inverseFvg'));
});

test('chart sample counts closed trades and respects each exit mode', () => {
  const signal = { index: 0, direction: 'long', entry: 100, sl: 90, tp1: 115, tp2: 130, rr1: 1.5, rr2: 3 };
  const bars = [{}, { high: 117, low: 95, close: 115 }];
  const stats = (mode, tail = []) => SignalEngine.evaluateSignalOutcomes([{ ...signal }], bars.concat(tail), mode);
  assert.equal(stats('partial_be').closed, 0);
  assert.equal(stats('partial_be').winRate, null);
  assert.equal(stats('tp1_full').netR, 1.5);
  const reversal = [{ high: 116, low: 89, close: 92 }];
  assert.equal(stats('partial_be', reversal).netR, 0.75);
  assert.equal(stats('tp2_full', reversal).netR, -1);
  assert.equal(stats('partial_be', [{ high: 131, low: 110, close: 130 }]).netR, 2.25);
});
