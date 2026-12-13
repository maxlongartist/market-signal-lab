'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const Config = require('../extension/src/shared/config');
const Indicators = require('../extension/src/strategy/indicators');
const VolumeProfile = require('../extension/src/strategy/volume-profile');
const CrossAsset = require('../extension/src/strategy/cross-asset');
const SignalEngine = require('../extension/src/strategy/signal-engine');
const ShadowTrader = require('../extension/src/strategy/shadow-trader');

test('VolumeProfile computes accurate POC/VAH/VAL, enforces non-repainting prior-day rollout, and classifies location', () => {
  // Day 1 (Wed 2026-06-10 08:00-17:00 ET = 12:00-21:00 UTC) heavy volume clustered around 25500
  // Day 2 (Thu 2026-06-11 08:00-14:00 ET) trades near pdVAL and mid-value
  const day1Start = Math.floor(Date.UTC(2026, 5, 10, 12, 0, 0) / 1000);
  const day2Start = Math.floor(Date.UTC(2026, 5, 11, 12, 0, 0) / 1000);
  const bars = [];

  for (let i = 0; i < 36; i++) {
    const isCluster = i >= 10 && i <= 26;
    const mid = isCluster ? 25500 + ((i % 3) - 1) * 8 : i < 10 ? 25360 + i * 10 : 25640 - (i - 26) * 10;
    bars.push({
      time: day1Start + i * 900,
      open: mid - 6,
      high: mid + 18,
      low: mid - 18,
      close: mid + 6,
      volume: isCluster ? 4500 : 800,
    });
  }
  const day1Count = bars.length;

  for (let i = 0; i < 24; i++) {
    const mid = 25450 + i * 5;
    bars.push({
      time: day2Start + i * 900,
      open: mid - 5,
      high: mid + 15,
      low: mid - 15,
      close: mid + 5,
      volume: 1200,
    });
  }

  const vp = VolumeProfile.analyzeVolumeProfiles(bars, 'equity_index');
  assert.equal(vp.priorAt[day1Count - 1], null, 'Day 1 should have no prior-day profile');
  assert.ok(vp.priorAt[day1Count], 'Day 2 first bar should receive completed Day 1 profile');
  const p1 = vp.latestPrior;
  assert.ok(p1.vah > p1.poc && p1.poc > p1.val, `Expected VAH(${p1.vah}) > POC(${p1.poc}) > VAL(${p1.val})`);
  assert.ok(Math.abs(p1.poc - 25500) <= 25, `POC should center near 25500 cluster (got ${p1.poc})`);

  // Location classification checks
  const atPoc = VolumeProfile.classifyLocation(p1.poc, p1, vp.latestDeveloping, 25);
  assert.equal(atPoc.zone, 'AT_POC');
  assert.equal(atPoc.isKeyLevel, true);

  const atVal = VolumeProfile.classifyLocation(p1.val, p1, vp.latestDeveloping, 25);
  assert.equal(atVal.zone, 'AT_VAL');
  assert.equal(atVal.isKeyLevel, true);

  const prem = VolumeProfile.classifyLocation(p1.vah + 80, p1, vp.latestDeveloping, 25);
  assert.equal(prem.zone, 'PREMIUM');
  assert.equal(prem.isKeyLevel, false);

  const disc = VolumeProfile.classifyLocation(p1.val - 80, p1, vp.latestDeveloping, 25);
  assert.equal(disc.zone, 'DISCOUNT');
  assert.equal(disc.isKeyLevel, false);
});

test('CrossAsset.detectSMTDivergence catches Bullish NQ<->ES SMT and rejects in-sync moves', () => {
  const startTs = Math.floor(Date.UTC(2026, 5, 10, 12, 0, 0) / 1000);
  const nq = [];
  const es = [];
  const esSync = [];

  for (let i = 0; i < 45; i++) {
    const t = startTs + i * 900;
    let nqClose = 25500;
    let esClose = 6100;
    let esSyncClose = 6100;

    if (i < 15) {
      nqClose = 25520 - i * 4;
      esClose = 6105 - i * 1;
      esSyncClose = esClose;
    } else if (i === 15) {
      // Confirmed swing low #1
      nqClose = 25440;
      esClose = 6085;
      esSyncClose = 6085;
    } else if (i < 28) {
      nqClose = 25440 + (i - 15) * 8;
      esClose = 6085 + (i - 15) * 2;
      esSyncClose = esClose;
    } else if (i < 35) {
      nqClose = 25540 - (i - 27) * 14;
      esClose = 6110 - (i - 27) * 2.5;
      esSyncClose = 6110 - (i - 27) * 4;
    } else if (i === 35) {
      // Bar 35: NQ makes a LOWER LOW (< 25425), ES holds a HIGHER LOW (> 6090), esSync breaks lower too!
      nqClose = 25435;
      esClose = 6098;
      esSyncClose = 6076;
    } else {
      nqClose = 25455 + (i - 35) * 12;
      esClose = 6102 + (i - 35) * 3;
      esSyncClose = 6080 + (i - 35) * 3;
    }

    const nqLow = i === 15 ? 25425 : i === 35 ? 25410 : nqClose - 12;
    const esLow = i === 15 ? 6080 : i === 35 ? 6093 : esClose - 3;
    const esSyncLow = i === 15 ? 6080 : i === 35 ? 6072 : esSyncClose - 3;

    nq.push({ time: t, open: nqClose - 5, high: nqClose + 14, low: nqLow, close: nqClose, volume: 1500 });
    es.push({ time: t, open: esClose - 1, high: esClose + 3, low: esLow, close: esClose, volume: 1500 });
    esSync.push({ time: t, open: esSyncClose - 1, high: esSyncClose + 3, low: esSyncLow, close: esSyncClose, volume: 1500 });
  }

  const swings = Indicators.detectSwings(nq, 3, 2);
  const atr = Indicators.calcATR(nq, 14);

  const smtDiv = CrossAsset.detectSMTDivergence(nq, es, swings, atr, 900, 'ES-PERP');
  assert.ok(
    smtDiv.events.some((e) => e.direction === 'bullish' && e.index === 35),
    `Expected Bullish SMT at bar 35 vs ES-PERP (got ${JSON.stringify(smtDiv.events)})`
  );

  const smtNone = CrossAsset.detectSMTDivergence(nq, esSync, swings, atr, 900, 'ES-PERP');
  assert.equal(
    smtNone.events.filter((e) => e.direction === 'bullish' && e.index === 35).length,
    0,
    'In-sync breakdown on both NQ and ES must NOT trigger false Bullish SMT'
  );
});

test('Crypto BTC Leader guard blocks counter-BTC HYPE longs while boosting BTC-aligned HYPE longs', () => {
  const startTs = Math.floor(Date.UTC(2026, 10, 22, 14, 0, 0) / 1000);
  const hype = [];
  const btcBear = [];
  const btcBull = [];

  let pH = 60.0;
  let pBBear = 96000;
  let pBBull = 90000;

  for (let i = 0; i < 95; i++) {
    const t = startTs + i * 900; // 15m swing bars
    let oH = pH;
    let cH, hH, lH, vH = 20000;
    if (i < 72) {
      cH = oH + (i % 7 === 0 ? -0.08 : 0.09);
      hH = Math.max(oH, cH) + 0.05;
      lH = Math.min(oH, cH) - 0.05;
    } else if (i === 72) {
      cH = oH - 0.28;
      hH = oH + 0.04;
      lH = cH - 0.06;
      vH = 12000;
    } else if (i === 73) {
      cH = oH + 0.4;
      lH = oH - 0.14;
      hH = cH + 0.04;
      vH = 55000;
    } else {
      cH = oH + 0.08;
      hH = cH + 0.05;
      lH = oH - 0.03;
    }
    hype.push({ time: t, open: oH, high: hH, low: lH, close: cH, volume: vH });
    pH = cH;

    // Strong steady BTC downtrend
    const cBear = pBBear - 120;
    btcBear.push({ time: t, open: pBBear, high: pBBear + 40, low: cBear - 40, close: cBear, volume: 1000 });
    pBBear = cBear;

    // Strong steady BTC uptrend
    const cBull = pBBull + 120;
    btcBull.push({ time: t, open: pBBull, high: cBull + 40, low: pBBull - 40, close: cBull, volume: 1000 });
    pBBull = cBull;
  }

  const blocked = SignalEngine.analyze(
    hype,
    { minGrade: 'B+' },
    { symbol: 'HYPE-PERP', timeframeSec: 900, peerCandles: btcBear, peerSymbol: 'BTC-PERP', assumeLastClosed: true }
  );
  assert.equal(blocked.strategyPack, 'crypto');
  assert.equal(blocked.mtf.htf1Label, '1h', '15m chart should use 1h / 4h swing ladder');
  assert.equal(blocked.mtf.htf2Label, '4h');
  assert.equal(
    blocked.signals.filter((s) => s.direction === 'long' && !s.hasSMT).length,
    0,
    'Strong BTC downtrend must block non-SMT HYPE longs'
  );

  const aligned = SignalEngine.analyze(
    hype,
    { minGrade: 'B+' },
    { symbol: 'HYPE-PERP', timeframeSec: 900, peerCandles: btcBull, peerSymbol: 'BTC-PERP', assumeLastClosed: true }
  );
  const alignedLongs = aligned.signals.filter((s) => s.direction === 'long');
  assert.ok(alignedLongs.length >= 1, 'BTC-aligned HYPE long should fire cleanly');
  assert.ok(
    alignedLongs.some((s) => s.reasons.some((r) => /BTC Bull/i.test(r))),
    `Expected BTC Bull confirmation reason (got ${JSON.stringify(alignedLongs[0].reasons)})`
  );
});

test('Crypto Volatility Squeeze fires on BB-inside-KC release and Crypto pack never fires equity NY ORB', () => {
  // Start right before US Cash Open (09:30 ET) on a Wednesday to verify nyOrb is suppressed on BTC-PERP
  const startTs = Math.floor(Date.UTC(2026, 5, 10, 6, 0, 0) / 1000);
  const bars = [];
  let p = 92000;

  for (let i = 0; i < 85; i++) {
    const t = startTs + i * 900; // 15m bars
    let o = p;
    let c, h, l, vol = 1500;
    if (i < 42) {
      // Prior wide volatile bars to establish higher baseline ATR/KC
      const dir = i % 2 === 0 ? 1 : -1;
      c = o + dir * 240 + 35;
      h = Math.max(o, c) + 210;
      l = Math.min(o, c) - 210;
    } else if (i < 66) {
      // Realistic tight 24-bar BTC coil: compressed closes & wicks so BB (2*SD) sits cleanly inside KC (1.5*ATR)
      const jitter = (i % 2 === 0 ? 1 : -1) * 18;
      c = p + jitter;
      h = Math.max(o, c) + 95;
      l = Math.min(o, c) - 95;
      vol = 900;
    } else if (i === 66) {
      // High-RVOL bullish squeeze release breakout decisively clearing BOTH BB and KC!
      c = o + 520;
      h = c + 40;
      l = o - 25;
      vol = 4800;
    } else {
      c = o + 140;
      h = c + 60;
      l = o - 40;
      vol = 2000;
    }
    bars.push({ time: t, open: o, high: h, low: l, close: c, volume: vol });
    p = c;
  }

  const sq = CrossAsset.calcVolatilitySqueeze(bars, 20, 2.0, 1.5);
  assert.ok(sq.squeezeBars[65] >= 4, `Expected >=4 squeeze coil bars before breakout (got ${sq.squeezeBars[65]})`);
  assert.equal(sq.squeezeFired[66], 'bullish', 'Expected bullish volatility squeeze fire at bar 66');

  const res = SignalEngine.analyze(
    bars,
    { minGrade: 'B+' },
    {
      symbol: 'BTC-PERP',
      timeframeSec: 900,
      fundingInfo: { rate: -0.00018, openInterest: 50000000 },
      assumeLastClosed: true,
    }
  );
  assert.equal(
    res.signals.filter((s) => s.playbookId === 'nyOrb').length,
    0,
    'Crypto strategy pack must NEVER fire equity NY ORB'
  );
  assert.ok(
    res.signals.some((s) => s.playbookId === 'volSqueeze' && s.direction === 'long'),
    `Expected volSqueeze long signal on BTC-PERP (got ${JSON.stringify(res.signals.map((s) => s.playbookId))})`
  );
});

test('Indices 15m Volume Profile 80% Rule fires pdVAL reclaim targeting pdPOC/pdVAH and 1h ladder uses 4h/1D', () => {
  // Day 1 builds clear Volume Profile between 25300 and 25700 (POC ~25500, VAL ~25400, VAH ~25600)
  const day1Start = Math.floor(Date.UTC(2026, 5, 10, 12, 0, 0) / 1000);
  const day2Start = Math.floor(Date.UTC(2026, 5, 11, 13, 30, 0) / 1000); // NY Open Thu
  const bars = [];

  for (let i = 0; i < 40; i++) {
    const mid = 25320 + (i < 20 ? i * 18 : (40 - i) * 18);
    const vol = mid >= 25420 && mid <= 25580 ? 4500 : 900;
    bars.push({
      time: day1Start + i * 900,
      open: mid - 8,
      high: mid + 22,
      low: mid - 22,
      close: mid + 8,
      volume: vol,
    });
  }

  const vpDay1 = VolumeProfile.computeProfileFromBars(bars, 48, 0.7);
  // Day 2: steady base below pdVAL, then crisp bullish reclaim bar back inside pdVAL -> runs to pdVAH
  let p = vpDay1.val - 35;
  for (let i = 0; i < 18; i++) {
    const t = day2Start + i * 900;
    let o = p;
    let c, h, l, vol = 1600;
    if (i < 6) {
      c = o + 3;
      h = c + 12;
      l = o - 12;
    } else if (i === 6) {
      // Dip below pdVAL, then impulsive close back INSIDE pdVAL (80% Rule trigger!)
      o = vpDay1.val - 12;
      l = vpDay1.val - 28;
      c = vpDay1.val + 22;
      h = c + 4;
      vol = 4200;
    } else {
      c = o + 18;
      h = c + 10;
      l = o - 6;
      vol = 2000;
    }
    bars.push({ time: t, open: o, high: h, low: l, close: c, volume: vol });
    p = c;
  }

  const res = SignalEngine.analyze(bars, { minGrade: 'B+' }, { symbol: 'NQ-PERP', timeframeSec: 900, assumeLastClosed: true });
  const vpSigs = res.signals.filter((s) => s.playbookId === 'vpReclaim' && s.direction === 'long');
  assert.ok(vpSigs.length >= 1, `Expected Volume Profile 80% Rule long signal (got ${JSON.stringify(res.signals.map((s) => s.playbookId))})`);
  assert.ok(res.structure.volumeProfile.prior, 'Analysis should expose prior Volume Profile for canvas overlay');

  // Verify 1h timeframe ladder maps to 4h and 1D
  const h1Bars = bars.map((b, idx) => Object.assign({}, b, { time: day1Start + idx * 3600 }));
  const h1Res = SignalEngine.analyze(h1Bars, { minGrade: 'A' }, { symbol: 'NQ-PERP', timeframeSec: 3600, assumeLastClosed: true });
  assert.equal(h1Res.mtf.baseLabel, '1h');
  assert.equal(h1Res.mtf.htf1Label, '4h');
  assert.equal(h1Res.mtf.htf2Label, '1D');
});

test('ShadowTrader v2.0 tracks strategyPack, hasSMT, locationTag, byConfluence stats, and CSV columns', () => {
  const journal = ShadowTrader.createEmptyJournal(50000);
  const sig = {
    id: 'NQ_smtSweep_long_1700000000',
    time: Math.floor(Date.UTC(2026, 5, 10, 14, 0, 0) / 1000),
    symbol: 'NQ-PERP',
    timeframeSec: 900,
    direction: 'long',
    strategyPack: 'indices',
    playbookId: 'smtSweep',
    playbookName: 'Cross-Asset SMT Reversal',
    shortTag: 'SMT ⚡',
    hasSMT: true,
    locationTag: '⚡ Bull SMT vs ES',
    grade: 'A+',
    score: 88,
    entry: 25500,
    sl: 25460,
    tp1: 25560,
    tp2: 25612,
    rr1: 1.5,
    rr2: 2.8,
    session: 'AM SB',
    reasons: ['⚡ Bull SMT vs ES', 'At Discount/VAL'],
  };

  const res = ShadowTrader.openShadowTrade(journal, sig, Config.DEFAULT_SETTINGS, 'LIVE');
  assert.equal(res.opened, true);
  assert.equal(res.trade.strategyPack, 'indices');
  assert.equal(res.trade.hasSMT, true);
  assert.equal(res.trade.locationTag, '⚡ Bull SMT vs ES');

  // Hit TP2 cleanly
  ShadowTrader.updateOpenTradesWithBar(
    journal,
    { time: sig.time + 900, open: 25505, high: 25620, low: 25495, close: 25615, volume: 3000 },
    Config.DEFAULT_SETTINGS,
    'LIVE',
    'NQ-PERP'
  );

  const stats = ShadowTrader.computeJournalStats(journal, Config.DEFAULT_SETTINGS, 'LIVE');
  assert.equal(stats.closedCount, 1);
  assert.ok(stats.byConfluence.some((g) => g.key === '⚡ SMT Confirmed' && g.wins === 1));

  const csv = ShadowTrader.exportTradesToCSV(journal.trades);
  assert.ok(csv.includes('StrategyPack'));
  assert.ok(csv.includes('HasSMT'));
  assert.ok(csv.includes('"YES"'));
  assert.ok(csv.includes('"indices"'));
});

async function workerHarness() {
  const swDir = path.resolve(__dirname, '../extension/src/background');
  const swCode = fs.readFileSync(path.join(swDir, 'service-worker.js'), 'utf8');

  let messageListener = null;
  let alarmListener;
  const storageWrites = [];
  const sentMessages = [];
  const fetchedUrls = [];

  const mockBars = (basePrice, stepSec, count = 40) => {
    const start = Math.floor(Date.UTC(2026, 5, 10, 0, 0, 0) / 1000);
    return Array.from({ length: count }, (_, i) => [
      (start + i * stepSec) * 1000,
      basePrice + i,
      basePrice + i + 5,
      basePrice + i - 5,
      basePrice + i + 2,
      1000,
    ]);
  };

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    AbortController,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    Map,
    Set,
    Promise,
    RegExp,
    JSON,
    encodeURIComponent,
    importScripts: (...relPaths) => {
      for (const rel of relPaths) {
        const abs = path.resolve(swDir, rel);
        vm.runInContext(fs.readFileSync(abs, 'utf8'), ctx, { filename: abs });
      }
    },
    fetch: async (url) => {
      fetchedUrls.push(url);
      if (url.includes('/ticker/latest')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            tickers: [
              { symbol: 'BTC-PERP', oneHrFundingRate: '0.00012', openInterest: '45000000', markPrice: '60800' },
            ],
          }),
        };
      }
      const isEth = url.includes('ETH-PERP');
      const step = url.includes('interval=4h') ? 14400 : url.includes('interval=1h') ? 3600 : 900;
      return {
        ok: true,
        status: 200,
        json: async () => mockBars(isEth ? 3200 : 60800, step, 45),
      };
    },
    chrome: {
      alarms: { get: async () => null, create: () => {}, onAlarm: { addListener: fn => { alarmListener = fn; } } },
      storage: {
        local: { get: (_k, cb) => cb({}), set: data => storageWrites.push(data) },
        onChanged: { addListener: () => {} },
      },
      tabs: {
        query: (_q, cb) => (typeof cb === 'function' ? cb([]) : Promise.resolve([])),
        get: async () => null,
        sendMessage: async (_tabId, msg) => {
          sentMessages.push(msg);
          return {};
        },
        onRemoved: { addListener: () => {} },
      },
      action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
      scripting: { executeScript: async () => {} },
      runtime: {
        onMessage: { addListener: (fn) => (messageListener = fn) },
        getURL: (p) => `chrome-extension://test/${p}`,
        lastError: null,
      },
    },
  };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(swCode, ctx, { filename: 'service-worker.js' });

  return { ctx, messageListener, sentMessages, fetchedUrls, alarmListener, storageWrites };
}

test('Service Worker boots and syncs BTC-PERP with peer, HTF and funding', async () => {
  const { messageListener, sentMessages } = await workerHarness();
  assert.equal(typeof messageListener, 'function');

  const response = await new Promise((resolve) => {
    messageListener(
      { type: 'REQUEST_REST_SYNC', payload: { symbol: 'BTC-PERP', timeframeSec: 900 } },
      { tab: { id: 77 } },
      resolve
    );
  });

  assert.equal(response.ok, true);
  assert.equal(response.symbol, 'BTC-PERP');

  const hydrate = sentMessages.find((m) => m.type === 'HYDRATE_CANDLES');
  assert.ok(hydrate, 'Should broadcast HYDRATE_CANDLES to tab');
  assert.equal(hydrate.payload.peerSymbol, 'ETH-PERP');
  assert.ok(Array.isArray(hydrate.payload.peerCandles) && hydrate.payload.peerCandles.length >= 25);
  assert.ok(hydrate.payload.htfCandles['1h'] && hydrate.payload.htfCandles['4h'], '15m sync must include 1h and 4h HTF');
  assert.ok(hydrate.payload.fundingInfo && Math.abs(hydrate.payload.fundingInfo.rate - 0.00012) < 1e-8);
});

test('background alarm scans all eight markets and limits revised exposure', async () => {
  const { ctx, alarmListener, messageListener, storageWrites } = await workerHarness();
  const tick = () => alarmListener({ name: 'shadow-background-scan' });
  const time = Math.floor(Date.now() / 300000) * 300;
  ctx.Date = class extends Date { static now() { return (time + 30) * 1000; } };
  ctx.bars = Array.from({ length: 50 }, (_, index) => ({
    time: time - (49 - index) * 300, open: 3200, low: 3199, high: 3201, close: 3200, volume: 1000,
  }));
  await vm.runInContext('ensureJournalLoaded()', ctx);
  vm.runInContext(`
    cachedSettings.shadow.backgroundMarkets = ['BTC','ETH']; // previous release's saved subset
    cachedSettings.shadow.maxConcurrentTrades = 1; // previous chart-based cap
    VestNQ.TimeSessions.getSessionInfo = () => ({isWeekendClosed:false});
    fetchVestKlines = async () => ({candles: bars});
    fetchPeerAndContext = async () => ({});
    VestNQ.SignalEngine.analyze = (bars, settings, options) => ({
      ready: true, ...options, signals: [{id:options.symbol + '_TEST', time:bars.at(-2).time, direction:'long',
        entry:3200, sl:3190, tp1:3220, tp2:3230, score:92, grade:'A+', shortTag:'TEST'}],
    });
  `, ctx);
  messageListener({type:'ANALYSIS_UPDATE', payload:{ready:true, symbol:'BTC-PERP',
    lastTime:time, timeframeSec:300}}, {tab:{id:77}}, () => {});
  await tick();
  const status = () => storageWrites.filter(x => x.vestNqScanStatus).at(-1).vestNqScanStatus.results;
  assert.equal(status().BTC, 'Scanned');
  assert.equal(status().ETH, 'Scanned');
  await tick();
  assert.deepEqual(Object.keys(status()).sort(), ['BTC','ES','ETH','GC','HYPE','NQ','SI','SOL']);
  assert.deepEqual(Array.from(vm.runInContext('cachedJournal.experiment.original.trades.map(t => t.assetId).sort()', ctx)),
    ['BTC','ES','ETH','GC','HYPE','NQ','SI','SOL']);
  assert.equal(vm.runInContext("Config.getAssetProfile('SILVER-PERP').marketClass", ctx), 'metals');
  assert.equal(vm.runInContext("Config.getAssetProfile('SOL-PERP').marketClass", ctx), 'crypto');
  assert.equal(vm.runInContext('cachedJournal.trades.length', ctx), 6);
  assert.equal(vm.runInContext('cachedJournal.trades[0].feedSource', ctx), 'Background 5m');
  ctx.bars.forEach(bar => { bar.time -= 300; });
  await tick();
  assert.equal(status().ETH, 'Waiting for fresh bars');
});
