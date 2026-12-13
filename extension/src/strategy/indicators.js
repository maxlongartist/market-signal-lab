(function (root) {
  'use strict';

  const ns = (root.VestNQ = root.VestNQ || {});
  const TimeSessions =
    ns.TimeSessions || (typeof require === 'function' ? require('../shared/time-sessions') : null);

  function calcSMA(values, period) {
    const n = values.length;
    const out = new Array(n).fill(null);
    if (n === 0 || period <= 0) return out;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const v = Number(values[i]);
      sum += Number.isFinite(v) ? v : 0;
      if (i >= period) {
        const old = Number(values[i - period]);
        sum -= Number.isFinite(old) ? old : 0;
      }
      if (i >= period - 1) {
        out[i] = sum / period;
      }
    }
    return out;
  }

  function calcEMA(values, period) {
    const n = values.length;
    const out = new Array(n).fill(null);
    if (n === 0 || period <= 0) return out;
    const k = 2 / (period + 1);
    let ema = null;
    let seedSum = 0;
    let seedCount = 0;

    for (let i = 0; i < n; i++) {
      const v = Number(values[i]);
      if (!Number.isFinite(v)) continue;
      if (ema === null) {
        seedSum += v;
        seedCount++;
        if (seedCount === period) {
          ema = seedSum / period;
          out[i] = ema;
        }
      } else {
        ema = v * k + ema * (1 - k);
        out[i] = ema;
      }
    }
    return out;
  }

  function calcATR(candles, period = 14) {
    const n = candles.length;
    const out = new Array(n).fill(null);
    if (n === 0) return out;
    const baseStep = inferTimeframeSec(candles);
    const tr = new Array(n).fill(0);
    for (let i = 0; i < n; i++) {
      const c = candles[i];
      const intra = Math.max(0, c.high - c.low);
      if (i === 0) {
        tr[i] = intra;
      } else {
        const dt = c.time - candles[i - 1].time;
        // Across weekend or CME maintenance gaps (> 3 bars skipped), use intrabar range
        // so a 48-hour weekend gap doesn't explode ATR by 4x on Sunday reopen!
        if (dt > baseStep * 3) {
          tr[i] = intra;
        } else {
          const prevClose = candles[i - 1].close;
          tr[i] = Math.max(intra, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));
        }
      }
    }
    let atr = 0;
    for (let i = 0; i < n; i++) {
      if (i < period) {
        atr += tr[i];
        if (i === period - 1) {
          atr /= period;
          out[i] = atr;
        } else if (i > 0) {
          // Warmup estimate so early bars still have a sensible ATR baseline
          out[i] = atr / (i + 1);
        } else {
          out[i] = tr[0];
        }
      } else {
        atr = (atr * (period - 1) + tr[i]) / period;
        out[i] = atr;
      }
    }
    return out;
  }

  function calcRSI(candles, period = 14) {
    const n = candles.length;
    const out = new Array(n).fill(null);
    if (n <= period) return out;

    let gainSum = 0;
    let lossSum = 0;
    for (let i = 1; i <= period; i++) {
      const diff = candles[i].close - candles[i - 1].close;
      if (diff >= 0) gainSum += diff;
      else lossSum -= diff;
    }
    let avgGain = gainSum / period;
    let avgLoss = lossSum / period;
    out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

    for (let i = period + 1; i < n; i++) {
      const diff = candles[i].close - candles[i - 1].close;
      const gain = diff > 0 ? diff : 0;
      const loss = diff < 0 ? -diff : 0;
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
      out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
    }
    return out;
  }

  function calcADX(candles, period = 14) {
    const n = candles.length;
    const adx = new Array(n).fill(null);
    const plusDI = new Array(n).fill(null);
    const minusDI = new Array(n).fill(null);
    if (n < period * 2) return { adx, plusDI, minusDI };

    const baseStep = inferTimeframeSec(candles);
    const tr = new Array(n).fill(0);
    const pdm = new Array(n).fill(0);
    const mdm = new Array(n).fill(0);

    for (let i = 1; i < n; i++) {
      const c = candles[i];
      const p = candles[i - 1];
      const dt = c.time - p.time;
      const intra = Math.max(0, c.high - c.low);
      if (dt > baseStep * 3) {
        tr[i] = intra;
        pdm[i] = 0;
        mdm[i] = 0;
      } else {
        tr[i] = Math.max(intra, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
        const upMove = c.high - p.high;
        const downMove = p.low - c.low;
        pdm[i] = upMove > downMove && upMove > 0 ? upMove : 0;
        mdm[i] = downMove > upMove && downMove > 0 ? downMove : 0;
      }
    }

    let trSmooth = 0;
    let pdmSmooth = 0;
    let mdmSmooth = 0;
    for (let i = 1; i <= period; i++) {
      trSmooth += tr[i];
      pdmSmooth += pdm[i];
      mdmSmooth += mdm[i];
    }

    const dx = new Array(n).fill(null);
    for (let i = period; i < n; i++) {
      if (i > period) {
        trSmooth = trSmooth - trSmooth / period + tr[i];
        pdmSmooth = pdmSmooth - pdmSmooth / period + pdm[i];
        mdmSmooth = mdmSmooth - mdmSmooth / period + mdm[i];
      }
      const pdi = trSmooth > 0 ? (100 * pdmSmooth) / trSmooth : 0;
      const mdi = trSmooth > 0 ? (100 * mdmSmooth) / trSmooth : 0;
      plusDI[i] = pdi;
      minusDI[i] = mdi;
      const sumDI = pdi + mdi;
      dx[i] = sumDI > 0 ? (100 * Math.abs(pdi - mdi)) / sumDI : 0;
    }

    let adxSum = 0;
    for (let i = period; i < period * 2; i++) {
      adxSum += dx[i] || 0;
    }
    let adxVal = adxSum / period;
    adx[period * 2 - 1] = adxVal;

    for (let i = period * 2; i < n; i++) {
      adxVal = (adxVal * (period - 1) + (dx[i] || 0)) / period;
      adx[i] = adxVal;
    }
    return { adx, plusDI, minusDI };
  }

  /**
   * Choppiness Index (0..100). > 61.8 indicates choppy sideways range; < 38.2 strong trend.
   */
  function calcChoppiness(candles, period = 14) {
    const n = candles.length;
    const out = new Array(n).fill(null);
    if (n <= period) return out;

    const baseStep = inferTimeframeSec(candles);
    const tr = new Array(n).fill(0);
    for (let i = 0; i < n; i++) {
      const c = candles[i];
      const intra = Math.max(0, c.high - c.low);
      if (i === 0 || c.time - candles[i - 1].time > baseStep * 3) tr[i] = intra;
      else {
        const pc = candles[i - 1].close;
        tr[i] = Math.max(intra, Math.abs(c.high - pc), Math.abs(c.low - pc));
      }
    }

    const logP = Math.log10(period);
    for (let i = period; i < n; i++) {
      let trSum = 0;
      let hi = -Infinity;
      let lo = Infinity;
      for (let j = i - period + 1; j <= i; j++) {
        trSum += tr[j];
        if (candles[j].high > hi) hi = candles[j].high;
        if (candles[j].low < lo) lo = candles[j].low;
      }
      const range = hi - lo;
      if (range <= 0 || trSum <= 0) {
        out[i] = 50;
      } else {
        const val = (100 * Math.log10(trSum / range)) / logP;
        out[i] = Math.max(0, Math.min(100, val));
      }
    }
    return out;
  }

  /**
   * Session-anchored VWAP + ±1σ / ±2σ volume-weighted standard deviation bands.
   */
  function calcSessionVWAP(candles, anchorMode = 'globex') {
    const n = candles.length;
    const vwap = new Array(n).fill(null);
    const upper1 = new Array(n).fill(null);
    const lower1 = new Array(n).fill(null);
    const upper2 = new Array(n).fill(null);
    const lower2 = new Array(n).fill(null);
    const stdDev = new Array(n).fill(0);
    const slope = new Array(n).fill(0);

    let currentKey = null;
    let cumPV = 0;
    let cumV = 0;
    let cumP2V = 0;

    for (let i = 0; i < n; i++) {
      const c = candles[i];
      const key = TimeSessions
        ? TimeSessions.getVwapAnchorKey(c.time, anchorMode)
        : Math.floor(c.time / 86400);

      if (key !== currentKey) {
        currentKey = key;
        cumPV = 0;
        cumV = 0;
        cumP2V = 0;
      }

      const tp = (c.high + c.low + c.close) / 3;
      const vol = c.volume > 0 ? c.volume : 1;
      cumPV += tp * vol;
      cumV += vol;
      cumP2V += tp * tp * vol;

      const v = cumPV / cumV;
      const variance = Math.max(0, cumP2V / cumV - v * v);
      const sd = Math.sqrt(variance);

      vwap[i] = v;
      stdDev[i] = sd;
      upper1[i] = v + sd;
      lower1[i] = v - sd;
      upper2[i] = v + 2 * sd;
      lower2[i] = v - 2 * sd;
      slope[i] = i >= 3 && vwap[i - 3] !== null ? v - vwap[i - 3] : 0;
    }

    return { vwap, upper1, lower1, upper2, lower2, stdDev, slope };
  }

  function calcRVOL(candles, period = 20) {
    const vols = candles.map((c) => (c.volume > 0 ? c.volume : 0));
    const avgVol = calcSMA(vols, period);
    return candles.map((c, i) => {
      const avg = avgVol[i];
      if (!avg || avg <= 0 || !c.volume || c.volume <= 0) return 1.0;
      return c.volume / avg;
    });
  }

  /**
   * Bar-level buying/selling pressure delta proxy + session-resetting CVD.
   * If a candle has real live tape delta (`c.delta`), uses it directly.
   */
  function calcCandleDelta(candles) {
    const n = candles.length;
    const barDelta = new Array(n).fill(0);
    const cvd = new Array(n).fill(0);
    const cvdEma = new Array(n).fill(0);

    let running = 0;
    let currentDay = null;
    for (let i = 0; i < n; i++) {
      const c = candles[i];
      const dayKey = TimeSessions ? TimeSessions.toNYParts(c.time).tradingDayKey : 0;
      if (dayKey !== currentDay) {
        currentDay = dayKey;
        running = 0;
      }

      let d;
      if (Number.isFinite(c.delta)) {
        d = c.delta;
      } else {
        const range = c.high - c.low;
        const vol = c.volume > 0 ? c.volume : 1;
        if (range <= 0) {
          d = c.close >= c.open ? vol * 0.25 : -vol * 0.25;
        } else {
          // Close location value in [-1, +1] blended with body ratio
          const clv = ((c.close - c.low) - (c.high - c.close)) / range;
          const bodyBias = (c.close - c.open) / range;
          d = vol * (0.65 * clv + 0.35 * bodyBias);
        }
      }
      barDelta[i] = d;
      running += d;
      cvd[i] = running;
    }

    const ema = calcEMA(cvd, 9);
    for (let i = 0; i < n; i++) {
      cvdEma[i] = ema[i] !== null ? ema[i] : cvd[i];
    }
    return { barDelta, cvd, cvdEma };
  }

  /**
   * Strictly non-repainting fractal Swing Highs & Lows.
   * A swing at bar `idx` is only known/usable at `confirmedAt = idx + rightBars`.
   */
  function detectSwings(candles, leftBars = 2, rightBars = 2) {
    const highs = [];
    const lows = [];
    const n = candles.length;
    if (n < leftBars + rightBars + 1) return { highs, lows };

    for (let i = leftBars; i < n - rightBars; i++) {
      const hi = candles[i].high;
      const lo = candles[i].low;
      let isHigh = true;
      let isLow = true;

      for (let l = 1; l <= leftBars; l++) {
        if (candles[i - l].high > hi) isHigh = false;
        if (candles[i - l].low < lo) isLow = false;
      }
      for (let r = 1; r <= rightBars; r++) {
        if (candles[i + r].high >= hi) isHigh = false;
        if (candles[i + r].low <= lo) isLow = false;
      }

      if (isHigh) {
        highs.push({
          index: i,
          confirmedAt: i + rightBars,
          time: candles[i].time,
          price: hi,
        });
      }
      if (isLow) {
        lows.push({
          index: i,
          confirmedAt: i + rightBars,
          time: candles[i].time,
          price: lo,
        });
      }
    }
    return { highs, lows };
  }

  /**
   * Infer base candle timeframe in seconds from candle timestamps.
   */
  function inferTimeframeSec(candles) {
    if (!candles || candles.length < 2) return 60;
    const diffs = [];
    const start = Math.max(1, candles.length - 30);
    for (let i = start; i < candles.length; i++) {
      const d = candles[i].time - candles[i - 1].time;
      if (d > 0 && d <= 86400) diffs.push(d);
    }
    if (diffs.length === 0) return 60;
    diffs.sort((a, b) => a - b);
    return diffs[Math.floor(diffs.length / 2)];
  }

  /**
   * Resample lower-timeframe candles into a higher timeframe (targetSec).
   */
  function resampleCandles(candles, targetSec) {
    if (!candles || candles.length === 0 || !targetSec || targetSec <= 0) return [];
    const buckets = [];
    let current = null;

    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      const bucketTime = Math.floor(c.time / targetSec) * targetSec;
      if (!current || current.time !== bucketTime) {
        current = {
          time: bucketTime,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume || 0,
          sourceEndIndex: i,
        };
        buckets.push(current);
      } else {
        if (c.high > current.high) current.high = c.high;
        if (c.low < current.low) current.low = c.low;
        current.close = c.close;
        current.volume += c.volume || 0;
        current.sourceEndIndex = i;
      }
    }
    return buckets;
  }

  const exported = {
    calcSMA,
    calcEMA,
    calcATR,
    calcRSI,
    calcADX,
    calcChoppiness,
    calcSessionVWAP,
    calcRVOL,
    calcCandleDelta,
    detectSwings,
    inferTimeframeSec,
    resampleCandles,
  };

  ns.Indicators = exported;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
