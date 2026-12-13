'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const AxisCalibratorLib = require('../extension/src/injected/axis-calibrator');

test('fitPriceAxis accurately recovers linear scale despite noisy floating price badges', () => {
  // True scale: price 21600 -> y=40, price 21400 -> y=440 => y = 40 + (21600 - price) * 2
  const trueY = (p) => 40 + (21600 - p) * 2;
  const samples = [
    { price: 21600, y: trueY(21600) },
    { price: 21550, y: trueY(21550) },
    { price: 21500, y: trueY(21500) },
    { price: 21450, y: trueY(21450) },
    { price: 21400, y: trueY(21400) },
    // Inject spurious outliers (e.g. indicator value pill & misaligned badge)
    { price: 54.2, y: 310 },
    { price: 21512.75, y: 120 }, // shifted outlier
  ];

  const model = AxisCalibratorLib.fitPriceAxis(samples, { min: 21380, max: 21620 });
  assert.ok(model, 'Should fit price axis model');
  assert.equal(model.isLog, false);
  assert.ok(model.inlierCount >= 5);
  assert.ok(Math.abs(model.priceToY(21475.25) - trueY(21475.25)) < 0.25);
});

test('fitPriceAxis recovers logarithmic scale accurately when chart uses log axis', () => {
  // True log scale: y = a + b * ln(price)
  const pTop = 22000;
  const pBot = 18000;
  const b = (440 - 40) / (Math.log(pBot) - Math.log(pTop));
  const a = 40 - b * Math.log(pTop);
  const trueY = (p) => a + b * Math.log(p);

  const samples = [22000, 21200, 20400, 19600, 18800, 18000].map((price) => ({
    price,
    y: trueY(price),
  }));

  const model = AxisCalibratorLib.fitPriceAxis(samples, { min: 18000, max: 22000 });
  assert.ok(model, 'Should fit log price axis');
  assert.equal(model.isLog, true);
  assert.ok(Math.abs(model.priceToY(20000) - trueY(20000)) < 0.3);
});

test('fitTimeAxis maps TradingView HH:MM labels cleanly to candle bar indices', () => {
  // 120 1-minute candles starting at 09:00 ET (13:00 UTC in EDT, offset -240)
  const startTs = Math.floor(Date.UTC(2026, 5, 10, 13, 0, 0) / 1000);
  const candles = [];
  for (let i = 0; i < 120; i++) {
    candles.push({
      time: startTs + i * 60,
      open: 21400,
      high: 21405,
      low: 21395,
      close: 21402,
      volume: 500,
    });
  }

  // Suppose barSpacing = 8px, bar 0 sits at x = 20 => bar i sits at 20 + i*8
  const barX = (idx) => 20 + idx * 8;
  const timeSamples = [
    { text: '09:30', x: barX(30) },
    { text: '10:00', x: barX(60) },
    { text: '10:30', x: barX(90) },
    { text: '10:45', x: barX(105) },
  ];

  const model = AxisCalibratorLib.fitTimeAxis(timeSamples, candles, 60);
  assert.ok(model, 'Should fit time axis model');
  assert.ok(Math.abs(model.barSpacing - 8) < 0.05);
  assert.ok(Math.abs(model.indexToX(75) - barX(75)) < 0.5);
  assert.ok(Math.abs(model.timeToX(candles[82].time) - barX(82)) < 0.5);
});

test('fitTimeAxis ignores future empty-margin ticks after Friday close even when prior evening exists', () => {
  // Replicates a 3m NQ-PERP chart from Thu 18:00 EST through Fri 17:00 EST (460 bars of 3m)
  // with visible Friday ticks 09:00..16:30 PLUS empty future margin ticks 18:00, 19:30, 21:00!
  // Thu Nov 19 2026 18:00 EST = 23:00 UTC
  const startTs = Math.floor(Date.UTC(2026, 10, 19, 23, 0, 0) / 1000);
  const candles = [];
  for (let i = 0; i < 460; i++) {
    candles.push({
      time: startTs + i * 180,
      open: 25400,
      high: 25420,
      low: 25380,
      close: 25405,
      volume: 400,
    });
  }

  // Fri 09:00 EST is 15 hours after Thu 18:00 EST => bar index 15 * 20 = 300
  // Suppose bar 300 sits at x = 80 and barSpacing = 4px (30 bars = 90min = 120px)
  const barX = (idx) => 80 + (idx - 300) * 4;
  const timeSamples = [
    { text: '09:00', x: barX(300) },
    { text: '10:30', x: barX(330) },
    { text: '12:00', x: barX(360) },
    { text: '13:30', x: barX(390) },
    { text: '15:00', x: barX(420) },
    { text: '16:30', x: barX(450) },
    // Empty future right-margin ticks (no Friday candles exist here, though Thu 18:00/19:30/21:00 are at bars 0, 30, 60!)
    { text: '18:00', x: barX(480) },
    { text: '19:30', x: barX(510) },
    { text: '21:00', x: barX(540) },
  ];

  const model = AxisCalibratorLib.fitTimeAxis(timeSamples, candles, 180);
  assert.ok(model, 'Should lock onto Friday candles despite future margin ticks');
  assert.ok(model.inlierCount >= 6, `Expected >= 6 Friday inliers, got ${model.inlierCount}`);
  assert.ok(Math.abs(model.barSpacing - 4) < 0.05, `Expected barSpacing ~4, got ${model.barSpacing}`);
  assert.ok(Math.abs(model.indexToX(420) - barX(420)) < 0.5);
});

test('fitTimeAxis parses 12h AM/PM labels and day-of-month ticks across a 15m weekend gap', () => {
  // Reproduces exact 15m NQ-PERP chart from Sun Nov 22 18:00 EST -> Tue Nov 24 08:00 EST
  // with axis labels: "22", "03:00 AM", "12:00 PM", "24", plus future right-margin "12:00 PM", "25"
  const sunOpen = Math.floor(Date.UTC(2026, 10, 22, 23, 0, 0) / 1000); // Sun Nov 22 18:00 EST
  const candles = [];
  // 152 bars of 15m = 38 hours (Sun 18:00 EST -> Tue 08:00 EST)
  for (let i = 0; i < 152; i++) {
    candles.push({
      time: sunOpen + i * 900,
      open: 26400,
      high: 26450,
      low: 26350,
      close: 26410,
      volume: 1000,
    });
  }

  // Bar 0 = Nov 22 18:00 EST ("22")
  // Bar 24 = Nov 23 00:00 EST ("23")
  // Bar 36 = Nov 23 03:00 EST ("03:00 AM")
  // Bar 72 = Nov 23 12:00 EST ("12:00 PM")
  // Bar 120 = Nov 24 00:00 EST ("24")
  const barX = (idx) => 60 + idx * 4.5;
  const timeSamples = [
    { text: '22', x: barX(0) },
    { text: '03:00 AM', x: barX(36) },
    { text: '12:00 PM', x: barX(72) },
    { text: '24', x: barX(120) },
    // Future right-margin labels (after Tue 08:00 EST)
    { text: '12:00 PM', x: barX(168) },
    { text: '25', x: barX(216) },
  ];

  const model = AxisCalibratorLib.fitTimeAxis(timeSamples, candles, 900);
  assert.ok(model, 'Should fit 15m chart using 12h AM/PM + day-of-month ticks');
  assert.ok(model.inlierCount >= 4, `Expected >= 4 inliers (22, 03:00 AM, 12:00 PM, 24), got ${model.inlierCount}`);
  assert.ok(Math.abs(model.barSpacing - 4.5) < 0.08, `Expected barSpacing ~4.5, got ${model.barSpacing}`);
  assert.ok(Math.abs(model.indexToX(120) - barX(120)) < 1.0);
});

test('AxisCalibrator preserves price-axis ticks during 2-label crosshair hover repaints', () => {
  const cal = new AxisCalibratorLib.AxisCalibrator();
  const fakeCanvas = {
    width: 100,
    height: 600,
    dataset: {},
    isConnected: true,
    getBoundingClientRect: () => ({ left: 800, top: 40, width: 80, height: 500 }),
  };
  const fakeCtx = { getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }) };

  // 1. Paint full 10-tick price axis burst
  for (let i = 0; i < 10; i++) {
    cal._observeText(fakeCtx, fakeCanvas, (27000 - i * 100).toFixed(2), 10, 30 + i * 45);
  }
  const state = cal.priceSamplesByCanvas.get(fakeCanvas);
  assert.equal(state.samples.length, 10);

  // 2. Simulate > 80ms later crosshair hover painting ONLY 2 price pills
  state.lastTs = Date.now() - 250;
  cal._observeText(fakeCtx, fakeCanvas, '26260.50', 10, 310);
  cal._observeText(fakeCtx, fakeCanvas, '26832.88', 10, 120);

  assert.equal(
    state.samples.length,
    10,
    'Crosshair hover painting 2 floating pills must NOT wipe out the 10-tick price axis batch'
  );
});

test('native time scale keeps chart overlays aligned through pan, zoom, and empty right margin', () => {
  const candles = Array.from({ length: 90 }, (_, i) => ({ time: 1800000000 + i * 1800 }));
  const width = 1000;
  const scale = { origin: 0, spacing: 8 };
  const chartApi = {
    getTimeScale: () => ({
      width: () => width,
      barSpacing: () => scale.spacing,
      coordinateToTime: (x) => candles[Math.round((x - scale.origin) / scale.spacing)]?.time ?? null,
    }),
    getVisibleBarsRange: () => ({ to: candles[Math.min(89, Math.round((width - scale.origin) / scale.spacing))].time }),
    getVisibleRange: () => ({ from: candles[0].time, to: candles[89].time + 400 * 1800 }),
    getVisiblePriceRange: () => ({ from: 26900, to: 28000 }),
  };

  for (const api of [chartApi, { ...chartApi, getVisibleBarsRange: undefined }]) {
    for (const [origin, spacing] of [[30, 6], [-180, 12], [-615, 20], [-420, 5], [-900, 20]]) {
      Object.assign(scale, { origin, spacing });
      const model = AxisCalibratorLib.buildFromTVApi(api, candles, width, 600, 1800);
      assert.equal(model.native, true);
      assert.equal(model.barSpacing, spacing);
      assert.ok(Math.abs(model.indexToX(70) - (origin + 70 * spacing)) < 0.1);
      assert.ok(Math.abs(model.timeToX(candles[83].time) - (origin + 83 * spacing)) < 0.1);
    }
  }
});

test('API range fallback does not pin the last candle on screen when panned into the future', () => {
  const candles = Array.from({ length: 90 }, (_, i) => ({ time: 1800000000 + i * 1800 }));
  const last = candles.at(-1).time;
  const chartApi = { getVisibleRange: () => ({ from: last + 20 * 1800, to: last + 120 * 1800 }) };
  const model = AxisCalibratorLib.buildFromTVApi(chartApi, candles, 1000, 600, 1800);
  assert.equal(model.barSpacing, 10);
  assert.equal(model.indexToX(89), -200);
});

test('viewport rejects a time-label fit aliased to a different day', () => {
  const start = Date.UTC(2026, 11, 1) / 1000;
  const candles = Array.from({ length: 96 }, (_, i) => ({ time: start + i * 1800 }));
  const cal = new AxisCalibratorLib.AxisCalibrator();
  const paneRect = { left: 0, top: 0, width: 960, height: 500 };
  cal.findChartPane = () => ({ canvas: {}, rect: paneRect });
  const timeAxis = {
    isConnected: true,
    getBoundingClientRect: () => ({ ...paneRect, top: 500, height: 25 }),
  };
  cal.observedCanvases.add(timeAxis);
  cal.timeSamplesByCanvas.set(timeAxis, {
    samples: [{ x: 120, text: '03:00' }, { x: 240, text: '06:00' }],
  });
  const chartApi = {
    getVisibleRange: () => ({ from: candles[70].time, to: candles[95].time + 23 * 1800 }),
    getVisiblePriceRange: () => ({ from: 26900, to: 28000 }),
  };
  const projector = cal.getProjector(candles, chartApi, 1800);
  assert.equal(projector.locked, true);
  assert.equal(projector.barSpacing, 20);
  assert.equal(projector.indexToX(70), 0);
  assert.equal(projector.indexToX(95), 500);
});
