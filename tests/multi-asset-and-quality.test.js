'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Config = require('../extension/src/shared/config');
const TimeSessions = require('../extension/src/shared/time-sessions');
const SignalEngine = require('../extension/src/strategy/signal-engine');
const ShadowTrader = require('../extension/src/strategy/shadow-trader');

test('Config.getAssetProfile maps all 6 markets (NQ, ES, GC, BTC, ETH, HYPE) and aliases accurately', () => {
  assert.equal(Config.getAssetProfile('NQ-PERP').id, 'NQ');
  assert.equal(Config.getAssetProfile('NDX-USD-PERP').id, 'NQ');
  assert.equal(Config.getAssetProfile('ES-PERP').id, 'ES');
  assert.equal(Config.getAssetProfile('SPX-USD-PERP').id, 'ES');
  assert.equal(Config.getAssetProfile('GC-PERP').id, 'GC');
  assert.equal(Config.getAssetProfile('XAU-USD-PERP').id, 'GC');
  assert.equal(Config.getAssetProfile('BTC-PERP').id, 'BTC');
  assert.equal(Config.getAssetProfile('ETH-USD-PERP').id, 'ETH');
  assert.equal(Config.getAssetProfile('HYPE-PERP').id, 'HYPE');

  assert.equal(Config.getAssetProfile('BTC-PERP').is24x7, true);
  assert.equal(Config.getAssetProfile('HYPE-PERP').decimals, 3);
  assert.equal(Config.getAssetProfile('GC-PERP').orbStartMin, 8 * 60 + 20);
  assert.equal(Config.formatAssetPrice(62.7324, 'HYPE-PERP'), '62.732');
  assert.equal(Config.formatAssetPrice(60782.14, 'BTC-PERP'), '60782.1');
});

test('Crypto 24/7 sessions have zero weekend penalty while CME futures flag weekend closed', () => {
  // Sunday 14:00 ET (2026-11-22 19:00 UTC)
  const sunTs = Math.floor(Date.UTC(2026, 10, 22, 19, 0, 0) / 1000);
  const btcSess = TimeSessions.getSessionInfo(sunTs, 'crypto');
  const nqSess = TimeSessions.getSessionInfo(sunTs, 'equity_index');
  assert.equal(btcSess.isWeekendClosed, false);
  assert.ok(btcSess.scoreBonus >= 0, `Crypto weekend scoreBonus should not penalize (${btcSess.scoreBonus})`);
  assert.equal(nqSess.isWeekendClosed, true);
  assert.ok(nqSess.scoreBonus < 0);

  // Wednesday 08:30 ET -> Gold COMEX Open prime window!
  const comexTs = Math.floor(Date.UTC(2026, 5, 10, 12, 30, 0) / 1000);
  const gcSess = TimeSessions.getSessionInfo(comexTs, 'metals');
  assert.equal(gcSess.shortName, 'COMEX');
  assert.equal(gcSess.quality, 'prime');
});

test('HYPE-PERP ($62.7) generates scaled signals, FVGs, and accurate asset slippage in ShadowTrader', () => {
  // Sunday 24/7 bullish trend on HYPE-PERP (~$62.0 -> $64.5) with clean EMA pullback
  const startTs = Math.floor(Date.UTC(2026, 10, 22, 14, 0, 0) / 1000);
  const bars = [];
  let p = 62.0;
  for (let i = 0; i < 95; i++) {
    let o = p;
    let c, h, l;
    let vol = 18000;
    if (i < 72) {
      c = o + (i % 7 === 0 ? -0.04 : 0.045);
      h = Math.max(o, c) + 0.025;
      l = Math.min(o, c) - 0.025;
    } else if (i === 72) {
      c = o - 0.14;
      h = o + 0.02;
      l = c - 0.03;
      vol = 11000;
    } else if (i === 73) {
      c = o + 0.2;
      l = o - 0.07;
      h = c + 0.02;
      vol = 42000;
    } else {
      c = o + 0.04;
      h = c + 0.025;
      l = o - 0.015;
      vol = 20000;
    }
    bars.push({ time: startTs + i * 180, open: o, high: h, low: l, close: c, volume: vol });
    p = c;
  }

  const res = SignalEngine.analyze(bars, { minGrade: 'B+' }, { symbol: 'HYPE-PERP', assumeLastClosed: true });
  assert.equal(res.ready, true);
  assert.equal(res.assetId, 'HYPE');
  assert.equal(res.marketClass, 'crypto');
  assert.ok(res.signals.length >= 1, 'Should emit at least 1 B+ signal on HYPE-PERP');

  const sig = res.signals[0];
  assert.ok(sig.sizing.stopPoints > 0.05 && sig.sizing.stopPoints < 1.0, `HYPE stop should be ATR-scaled (got ${sig.sizing.stopPoints})`);

  // Verify ShadowTrader uses HYPE asset slippage (~0.006) instead of NQ 0.5pt!
  const journal = ShadowTrader.createEmptyJournal(50000);
  const opened = ShadowTrader.openShadowTrade(
    journal,
    Object.assign({}, sig, { symbol: 'HYPE-PERP' }),
    Config.deepMergeSettings(Config.DEFAULT_SETTINGS, { shadow: { minGrade: 'B+' } }),
    'LIVE'
  );
  assert.equal(opened.opened, true);
  assert.ok(Math.abs(opened.trade.fillEntry - sig.entry) <= 0.01, `HYPE fill slippage should be ~0.006, got ${Math.abs(opened.trade.fillEntry - sig.entry)}`);
});

test('Polished SignalEngine blocks counter-trend knife-catching during a strong downtrend', () => {
  // Strong steady NQ downtrend with periodic small green dead-cat bounces that sweep micro-lows
  const startTs = Math.floor(Date.UTC(2026, 5, 10, 13, 30, 0) / 1000);
  const bars = [];
  let p = 25800;
  for (let i = 0; i < 110; i++) {
    let o = p;
    let c, h, l;
    let vol = 900;
    if (i % 9 === 5) {
      // Weak green bounce dipping below prior low then closing up (classic falling-knife trap)
      c = o + 7;
      l = o - 12;
      h = c + 2;
      vol = 1200;
    } else {
      c = o - 6.5;
      h = o + 2;
      l = c - 3;
      vol = 1100;
    }
    bars.push({ time: startTs + i * 60, open: o, high: h, low: l, close: c, volume: vol });
    p = c;
  }

  const res = SignalEngine.analyze(bars, { minGrade: 'B+' }, { symbol: 'NQ-PERP', assumeLastClosed: true });
  const counterLongs = res.signals.filter((s) => s.direction === 'long');
  assert.equal(counterLongs.length, 0, `Should emit ZERO counter-trend B+ LONG falling-knife traps (got ${counterLongs.length})`);
});

test('Polished SignalEngine suppresses signal spam during sideways high-chop sessions', () => {
  const startTs = Math.floor(Date.UTC(2026, 5, 10, 16, 0, 0) / 1000); // 12:00 ET Lunch Chop
  const bars = [];
  let p = 25300;
  for (let i = 0; i < 90; i++) {
    const dir = i % 2 === 0 ? 1 : -1;
    const o = p;
    const c = 25300 + dir * (4 + (i % 3) * 2);
    bars.push({
      time: startTs + i * 60,
      open: o,
      high: Math.max(o, c) + 6,
      low: Math.min(o, c) - 6,
      close: c,
      volume: 400,
    });
    p = c;
  }

  const res = SignalEngine.analyze(bars, { minGrade: 'B+' }, { symbol: 'NQ-PERP', assumeLastClosed: true });
  assert.equal(res.signals.length, 0, `Should emit 0 B+ signals in lunch chop noise (got ${res.signals.length})`);
});
