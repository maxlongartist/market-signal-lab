'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Indicators = require('../extension/src/strategy/indicators');
const Structure = require('../extension/src/strategy/structure');

test('detectFVGs detects bullish & bearish imbalances and tracks forward mitigation', () => {
  const t0 = Math.floor(Date.UTC(2026, 5, 10, 14, 0, 0) / 1000);
  const candles = [
    { time: t0, open: 21400, high: 21408, low: 21398, close: 21405, volume: 600 },
    { time: t0 + 60, open: 21405, high: 21432, low: 21404, close: 21430, volume: 1800 }, // strong impulse
    { time: t0 + 120, open: 21430, high: 21440, low: 21422, close: 21438, volume: 1100 }, // low 21422 > c0.high 21408 => 14pt FVG
    { time: t0 + 180, open: 21438, high: 21442, low: 21425, close: 21435, volume: 700 }, // still unmitigated
    { time: t0 + 240, open: 21435, high: 21436, low: 21405, close: 21406, volume: 1500 }, // drops below 21408 => mitigated!
  ];
  const atr = Indicators.calcATR(candles, 3);
  const fvgs = Structure.detectFVGs(candles, atr, 0.25);

  const bullFvg = fvgs.find((f) => f.direction === 'bullish');
  assert.ok(bullFvg, 'Should detect bullish FVG');
  assert.equal(bullFvg.bottom, 21408);
  assert.equal(bullFvg.top, 21422);
  assert.equal(bullFvg.ce, 21415);
  assert.equal(bullFvg.mitigated, true);
  assert.equal(bullFvg.mitigatedAt, 4);
});

test('extractSessionLevels locks NY 15m ORB accurately at 09:45 ET', () => {
  // 09:25 ET to 10:00 ET (35 1-min bars) on Wed 2026-06-10 (EDT => 13:25 UTC)
  const t0 = Math.floor(Date.UTC(2026, 5, 10, 13, 25, 0) / 1000);
  const candles = [];
  for (let i = 0; i < 36; i++) {
    // Bars 5..19 are 09:30..09:44 ET
    const inOrb = i >= 5 && i < 20;
    const hi = inOrb ? (i === 10 ? 21465 : 21445) : 21430;
    const lo = inOrb ? (i === 14 ? 21405 : 21420) : 21418;
    candles.push({
      time: t0 + i * 60,
      open: 21425,
      high: hi,
      low: lo,
      close: 21428,
      volume: 800,
    });
  }
  const struct = Structure.extractSessionLevels(candles, 15);
  assert.ok(struct.orb, 'Should detect NY ORB');
  assert.equal(struct.orb.high, 21465);
  assert.equal(struct.orb.low, 21405);
  assert.equal(struct.orb.mid, 21435);
  assert.equal(struct.orb.locked, true);
  assert.equal(struct.orb.lockedAt, 20); // 09:45 ET bar!
});

test('detectSweepsAndMSS identifies sell-side liquidity raid + close back inside', () => {
  const t0 = Math.floor(Date.UTC(2026, 5, 10, 13, 45, 0) / 1000);
  const candles = [];
  for (let i = 0; i < 15; i++) {
    candles.push({
      time: t0 + i * 60,
      open: 21420,
      high: 21428,
      low: 21414,
      close: 21422,
      volume: 600,
    });
  }
  // Bar 12 sweeps a known SSL pool at 21410 down to 21401 and closes back above at 21418!
  candles[12] = {
    time: t0 + 12 * 60,
    open: 21416,
    high: 21421,
    low: 21401,
    close: 21418,
    volume: 1900,
  };
  const pools = [
    { id: 'LON_L', label: 'Lon L', type: 'SSL', price: 21410, availableAt: 2, priority: 3 },
  ];
  const atr = Indicators.calcATR(candles, 14);
  const swings = Indicators.detectSwings(candles, 2, 2);
  const { sweeps } = Structure.detectSweepsAndMSS(candles, pools, swings, atr);

  const bullSweep = sweeps.find((s) => s.direction === 'bullish' && s.poolId === 'LON_L');
  assert.ok(bullSweep, 'Should detect bullish sweep of London Low');
  assert.equal(bullSweep.sweepIndex, 12);
  assert.equal(bullSweep.extremePrice, 21401);
});

test('inverse gap rejects wick-only inversions and consumes an unsuccessful first retest', () => {
  const gap = { direction: 'bearish', top: 105, bottom: 100, ce: 102.5, createdAt: 2 };
  const prices = [
    [106,108,105,107], [107,108,99,100], [99,100,97,98],
    [98,106,97,103], [103,105,99,104], [104,108,103,107],
    [107,108,102,104], [104,110,103,109],
  ];
  const bars = prices.map(([open, high, low, close], i) => ({ time: i*60, open, high, low, close }));
  const run = n => Structure.findInverseFvgRetests(bars.slice(0,n), [gap], 60, n-1);
  assert.equal(run(5).waitingZone, null);
  assert.equal(run(6).waitingZone.invertedAt, 5);
  assert.equal(run(8).retests.size, 0);
  assert.equal(run(8).waitingZone, null);
});
