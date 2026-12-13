'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Indicators = require('../extension/src/strategy/indicators');

function makeTrendCandles(count, startPrice = 21400, step = 4) {
  const start = Math.floor(Date.UTC(2026, 5, 10, 13, 30, 0) / 1000);
  const out = [];
  let p = startPrice;
  for (let i = 0; i < count; i++) {
    const o = p;
    const c = p + step;
    out.push({
      time: start + i * 60,
      open: o,
      high: Math.max(o, c) + 3,
      low: Math.min(o, c) - 2,
      close: c,
      volume: 500 + (i % 5) * 100,
    });
    p = c;
  }
  return out;
}

test('EMA, ATR, RSI, ADX, and Choppiness compute expected directional regimes', () => {
  const up = makeTrendCandles(60, 21400, 5);
  const closes = up.map((c) => c.close);
  const ema9 = Indicators.calcEMA(closes, 9);
  const ema21 = Indicators.calcEMA(closes, 21);
  const atr = Indicators.calcATR(up, 14);
  const rsi = Indicators.calcRSI(up, 14);
  const { adx, plusDI, minusDI } = Indicators.calcADX(up, 14);
  const chop = Indicators.calcChoppiness(up, 14);

  const last = up.length - 1;
  assert.ok(ema9[last] > ema21[last], 'EMA 9 should exceed EMA 21 in uptrend');
  assert.ok(atr[last] > 5 && atr[last] < 15, `ATR should match candle range (${atr[last]})`);
  assert.ok(rsi[last] > 80, 'Steady uptrend RSI should be > 80');
  assert.ok(adx[last] > 40 && plusDI[last] > minusDI[last], 'ADX +DI should dominate in uptrend');
  assert.ok(chop[last] < 45, `Choppiness should be low in steady trend (${chop[last]})`);
});

test('Session VWAP and ±1σ/±2σ bands reset cleanly across session boundary', () => {
  // 5 bars before 09:30 ET and 5 bars at/after 09:30 ET
  const t0 = Math.floor(Date.UTC(2026, 5, 10, 13, 25, 0) / 1000); // 09:25 ET
  const candles = [];
  for (let i = 0; i < 10; i++) {
    const base = i < 5 ? 21000 : 21500 + (i - 5) * 10;
    candles.push({
      time: t0 + i * 60,
      open: base,
      high: base + 4,
      low: base - 4,
      close: base + 2,
      volume: 1000,
    });
  }
  const v = Indicators.calcSessionVWAP(candles, 'rth');
  // Bar 5 (09:30 ET) must reset immediately to ~21500, NOT carry 21000 history!
  assert.ok(Math.abs(v.vwap[5] - 21500.67) < 2, `RTH VWAP should reset at 09:30 ET (got ${v.vwap[5]})`);
  assert.ok(v.upper2[9] > v.upper1[9] && v.upper1[9] > v.vwap[9]);
  assert.ok(v.lower2[9] < v.lower1[9] && v.lower1[9] < v.vwap[9]);
});

test('detectSwings enforces strict non-repainting confirmedAt delay', () => {
  const t0 = Math.floor(Date.UTC(2026, 5, 10, 13, 30, 0) / 1000);
  const prices = [100, 104, 112, 106, 101, 95, 102, 108, 105];
  const candles = prices.map((p, i) => ({
    time: t0 + i * 60,
    open: p,
    high: p + 1,
    low: p - 1,
    close: p,
    volume: 500,
  }));
  const swings = Indicators.detectSwings(candles, 2, 2);
  assert.equal(swings.highs.length, 1);
  assert.equal(swings.highs[0].index, 2);
  assert.equal(swings.highs[0].confirmedAt, 4); // Not known until bar 4 closes!
  assert.equal(swings.lows.length, 1);
  assert.equal(swings.lows[0].index, 5);
  assert.equal(swings.lows[0].confirmedAt, 7);
});

test('resampleCandles aggregates 1m bars into 5m bars accurately', () => {
  const m1 = makeTrendCandles(15, 21400, 2);
  const m5 = Indicators.resampleCandles(m1, 300);
  assert.equal(m5.length, 3);
  assert.equal(m5[0].open, m1[0].open);
  assert.equal(m5[0].close, m1[4].close);
  assert.equal(m5[0].high, Math.max(...m1.slice(0, 5).map((c) => c.high)));
  assert.equal(m5[0].low, Math.min(...m1.slice(0, 5).map((c) => c.low)));
});

test('calcATR ignores 48-hour weekend reopen gaps so ATR stays realistic on Sunday 18:00 ET open', () => {
  // 20 Friday 5m bars with ~20pt range around 25300, then a 49-hour weekend gap +410pts to 25710!
  const friStart = Math.floor(Date.UTC(2026, 10, 20, 20, 0, 0) / 1000);
  const candles = [];
  for (let i = 0; i < 20; i++) {
    candles.push({
      time: friStart + i * 300,
      open: 25300,
      high: 25310,
      low: 25290,
      close: 25297,
      volume: 600,
    });
  }
  const sunReopen = friStart + 20 * 300 + 49 * 3600;
  for (let j = 0; j < 5; j++) {
    candles.push({
      time: sunReopen + j * 300,
      open: 25705,
      high: 25720,
      low: 25695,
      close: 25710,
      volume: 800,
    });
  }
  const atr = Indicators.calcATR(candles, 14);
  const reopenAtr = atr[candles.length - 1];
  assert.ok(reopenAtr < 30, `Sunday reopen ATR should stay ~20-25pt, NOT explode to 100+ (got ${reopenAtr})`);
});
