(function (root) {
  'use strict';

  const ns = (root.VestNQ = root.VestNQ || {});
  const Indicators =
    ns.Indicators || (typeof require === 'function' ? require('./indicators') : null);

  /**
   * Align peer candles strictly to primary candle timestamps (returns array parallel to `primary`).
   */
  function alignPeerBars(primary, peer, timeframeSec = 900) {
    const n = primary.length;
    const aligned = new Array(n).fill(null);
    if (!peer || peer.length === 0 || n === 0) return aligned;

    const byTime = new Map();
    for (let i = 0; i < peer.length; i++) {
      byTime.set(peer[i].time, peer[i]);
    }

    const tol = Math.max(60, Math.floor(timeframeSec * 0.6));
    let pPtr = 0;

    for (let i = 0; i < n; i++) {
      const t = primary[i].time;
      const exact = byTime.get(t);
      if (exact) {
        aligned[i] = exact;
        continue;
      }
      while (pPtr + 1 < peer.length && peer[pPtr + 1].time <= t) pPtr++;
      const cand = peer[pPtr];
      if (cand && Math.abs(cand.time - t) <= tol) {
        aligned[i] = cand;
      }
    }
    return aligned;
  }

  /**
   * Strictly non-repainting Cross-Asset SMT Divergence Detector (NQ <-> ES, BTC <-> ETH/HYPE).
   *
   * Bullish SMT: Primary breaks below a prior confirmed swing low (making a lower low),
   *              while the correlated peer REFUSES to break its corresponding swing low (higher low).
   * Bearish SMT: Primary breaks above a prior confirmed swing high (making a higher high),
   *              while the correlated peer REFUSES to break its corresponding swing high (lower high).
   */
  function detectSMTDivergence(primary, peer, swings, atr, timeframeSec = 900, peerSymbol = 'ES-PERP') {
    const events = [];
    if (!primary || !peer || primary.length < 20 || peer.length < 20) {
      return { events, latest: null, alignedCount: 0 };
    }

    const aligned = alignPeerBars(primary, peer, timeframeSec);
    let alignedCount = 0;
    for (let i = 0; i < aligned.length; i++) {
      if (aligned[i]) alignedCount++;
    }
    if (alignedCount < 15) return { events, latest: null, alignedCount };

    const peerWindowExtreme = (centerIdx, type) => {
      let best = type === 'low' ? Infinity : -Infinity;
      for (let k = Math.max(0, centerIdx - 1); k <= Math.min(primary.length - 1, centerIdx + 1); k++) {
        const b = aligned[k];
        if (!b) continue;
        if (type === 'low' && b.low < best) best = b.low;
        if (type === 'high' && b.high > best) best = b.high;
      }
      return Number.isFinite(best) ? best : null;
    };

    for (let i = 10; i < primary.length; i++) {
      const c = primary[i];
      const pc = aligned[i];
      if (!pc) continue;
      const curAtr = atr[i] || Math.max(1e-5, c.close * 0.002);

      // 1. Check Bullish SMT against recent confirmed swing lows (within 5..45 bars)
      for (let s = swings.lows.length - 1; s >= 0; s--) {
        const sw = swings.lows[s];
        if (sw.confirmedAt > i) continue;
        const distBars = i - sw.index;
        if (distBars < 4) continue;
        if (distBars > 45) break;

        // Primary sweeps / makes a lower low than prior swing low
        const primaryBreak = sw.price - c.low;
        if (primaryBreak > curAtr * 0.06 && primaryBreak <= curAtr * 2.6) {
          const peerPrevLow = peerWindowExtreme(sw.index, 'low');
          const peerCurLow = Math.min(pc.low, aligned[i - 1] ? aligned[i - 1].low : pc.low);
          if (peerPrevLow !== null && peerCurLow > peerPrevLow * 1.00005) {
            // Avoid repeating same SMT within 6 bars
            const dup = events.some((e) => e.direction === 'bullish' && i - e.index <= 6);
            if (!dup) {
              events.push({
                id: `SMT_BULL_${i}`,
                direction: 'bullish',
                index: i,
                time: c.time,
                peerSymbol,
                primaryPrice: c.low,
                refSwingIndex: sw.index,
                refSwingPrice: sw.price,
                peerCurrent: peerCurLow,
                peerRef: peerPrevLow,
                label: `⚡ Bull SMT vs ${peerSymbol.replace(/-PERP|-USD-PERP/i, '')}`,
              });
            }
            break;
          }
        }
      }

      // 2. Check Bearish SMT against recent confirmed swing highs (within 5..45 bars)
      for (let s = swings.highs.length - 1; s >= 0; s--) {
        const sw = swings.highs[s];
        if (sw.confirmedAt > i) continue;
        const distBars = i - sw.index;
        if (distBars < 4) continue;
        if (distBars > 45) break;

        const primaryBreak = c.high - sw.price;
        if (primaryBreak > curAtr * 0.06 && primaryBreak <= curAtr * 2.6) {
          const peerPrevHigh = peerWindowExtreme(sw.index, 'high');
          const peerCurHigh = Math.max(pc.high, aligned[i - 1] ? aligned[i - 1].high : pc.high);
          if (peerPrevHigh !== null && peerCurHigh < peerPrevHigh * 0.99995) {
            const dup = events.some((e) => e.direction === 'bearish' && i - e.index <= 6);
            if (!dup) {
              events.push({
                id: `SMT_BEAR_${i}`,
                direction: 'bearish',
                index: i,
                time: c.time,
                peerSymbol,
                primaryPrice: c.high,
                refSwingIndex: sw.index,
                refSwingPrice: sw.price,
                peerCurrent: peerCurHigh,
                peerRef: peerPrevHigh,
                label: `⚡ Bear SMT vs ${peerSymbol.replace(/-PERP|-USD-PERP/i, '')}`,
              });
            }
            break;
          }
        }
      }
    }

    return {
      events,
      latest: events.length > 0 ? events[events.length - 1] : null,
      alignedCount,
    };
  }

  /**
   * Analyze Correlated Peer / Leader Regime (e.g. BTC-PERP when trading ETH/HYPE, or ES-PERP when trading NQ).
   * Returns strictly point-in-time `peerBiasAt[i]` and Relative Strength (`rsPct`).
   */
  function analyzePeerLeader(primary, peer, timeframeSec = 900, peerSymbol = 'BTC-PERP') {
    const n = primary.length;
    const peerBiasAt = new Array(n).fill(null).map(() => ({ bias: 'neutral', strength: 0 }));
    if (!primary || !peer || peer.length < 25 || n < 20) {
      return {
        available: false,
        peerSymbol,
        currentBias: 'neutral',
        rsPct: 0,
        peerBiasAt,
      };
    }

    const peerCloses = peer.map((c) => c.close);
    const pE9 = Indicators.calcEMA(peerCloses, 9);
    const pE21 = Indicators.calcEMA(peerCloses, 21);
    const pE50 = Indicators.calcEMA(peerCloses, 50);

    const peerIdxByTime = new Map();
    for (let i = 0; i < peer.length; i++) peerIdxByTime.set(peer[i].time, i);

    let ptr = 0;
    for (let i = 0; i < n; i++) {
      const t = primary[i].time;
      let pIdx = peerIdxByTime.get(t);
      if (pIdx === undefined) {
        while (ptr + 1 < peer.length && peer[ptr + 1].time <= t) ptr++;
        if (Math.abs(peer[ptr].time - t) <= timeframeSec) pIdx = ptr;
      }
      if (pIdx === undefined || pIdx < 20) continue;

      const c = peerCloses[pIdx];
      const e9 = pE9[pIdx];
      const e21 = pE21[pIdx];
      const e50 = pE50[pIdx];
      if (e9 !== null && e21 !== null) {
        if (c > e9 && e9 > e21 && (e50 === null || e21 > e50)) {
          peerBiasAt[i] = { bias: 'bullish', strength: 1.0 };
        } else if (c < e9 && e9 < e21 && (e50 === null || e21 < e50)) {
          peerBiasAt[i] = { bias: 'bearish', strength: 1.0 };
        } else if (e9 > e21) {
          peerBiasAt[i] = { bias: 'bullish', strength: 0.6 };
        } else if (e9 < e21) {
          peerBiasAt[i] = { bias: 'bearish', strength: 0.6 };
        }
      }
    }

    // Relative Strength over last 12 bars: primary % move minus peer % move
    let rsPct = 0;
    const lb = Math.min(12, n - 1, peer.length - 1);
    if (lb >= 3) {
      const primRet = (primary[n - 1].close - primary[n - 1 - lb].close) / primary[n - 1 - lb].close;
      const peerRet = (peer[peer.length - 1].close - peer[peer.length - 1 - lb].close) / peer[peer.length - 1 - lb].close;
      rsPct = Math.round((primRet - peerRet) * 10000) / 100;
    }

    const cur = peerBiasAt[n - 1] || { bias: 'neutral', strength: 0 };
    return {
      available: true,
      peerSymbol,
      currentBias: cur.bias,
      strength: cur.strength,
      rsPct,
      peerBiasAt,
    };
  }

  /**
   * Bollinger-Band-Inside-Keltner-Channel Volatility Squeeze Engine (ideal for 15m/1h Crypto BTC/ETH/HYPE).
   */
  function calcVolatilitySqueeze(candles, period = 20, bbMult = 2.0, kcMult = 1.5) {
    const n = candles.length;
    const squeezeOn = new Array(n).fill(false);
    const squeezeBars = new Array(n).fill(0);
    const squeezeFired = new Array(n).fill(null); // null | 'bullish' | 'bearish'
    const momentum = new Array(n).fill(0);
    if (n < period + 2) {
      return { squeezeOn, squeezeBars, squeezeFired, momentum };
    }

    const closes = candles.map((c) => c.close);
    const sma = Indicators.calcSMA(closes, period);
    const ema = Indicators.calcEMA(closes, period);
    const atr = Indicators.calcATR(candles, period);

    let consec = 0;
    let prevBbUpper = null;
    let prevBbLower = null;
    let prevKcUpper = null;
    let prevKcLower = null;
    for (let i = period; i < n; i++) {
      const mean = sma[i];
      const midEma = ema[i];
      const curAtr = atr[i];
      if (mean === null || midEma === null || !curAtr) continue;

      let sqSum = 0;
      for (let j = i - period + 1; j <= i; j++) {
        const diff = closes[j] - mean;
        sqSum += diff * diff;
      }
      const sd = Math.sqrt(sqSum / period);
      const bbUpper = mean + bbMult * sd;
      const bbLower = mean - bbMult * sd;
      const kcUpper = midEma + kcMult * curAtr;
      const kcLower = midEma - kcMult * curAtr;

      const isOn = bbUpper < kcUpper && bbLower > kcLower;
      squeezeOn[i] = isOn;
      consec = isOn ? consec + 1 : 0;
      squeezeBars[i] = consec;

      // Momentum proxy: close distance vs midline average of Donchian mid & EMA
      let hi = -Infinity;
      let lo = Infinity;
      for (let j = i - period + 1; j <= i; j++) {
        if (candles[j].high > hi) hi = candles[j].high;
        if (candles[j].low < lo) lo = candles[j].low;
      }
      const midline = ((hi + lo) / 2 + midEma) / 2;
      momentum[i] = closes[i] - midline;

      // Fire when >=4-bar coil releases OR price decisively closes outside BOTH BB & prior KC!
      const hadCompression =
        (i >= 1 && squeezeBars[i - 1] >= 4) ||
        (i >= 2 && squeezeBars[i - 2] >= 4);
      const refKcU = prevKcUpper !== null ? prevKcUpper : kcUpper;
      const refKcL = prevKcLower !== null ? prevKcLower : kcLower;
      const freshBullCoilBreak =
        hadCompression &&
        closes[i] > bbUpper &&
        closes[i] > refKcU &&
        momentum[i] > 0 &&
        (prevBbUpper === null || closes[i - 1] <= prevBbUpper || closes[i - 1] <= refKcU);
      const freshBearCoilBreak =
        hadCompression &&
        closes[i] < bbLower &&
        closes[i] < refKcL &&
        momentum[i] < 0 &&
        (prevBbLower === null || closes[i - 1] >= prevBbLower || closes[i - 1] >= refKcL);

      if ((!isOn && hadCompression && closes[i] > bbUpper && momentum[i] > 0) || freshBullCoilBreak) {
        squeezeFired[i] = 'bullish';
      } else if ((!isOn && hadCompression && closes[i] < bbLower && momentum[i] < 0) || freshBearCoilBreak) {
        squeezeFired[i] = 'bearish';
      }
      prevBbUpper = bbUpper;
      prevBbLower = bbLower;
      prevKcUpper = kcUpper;
      prevKcLower = kcLower;
    }

    return { squeezeOn, squeezeBars, squeezeFired, momentum };
  }

  const exported = {
    alignPeerBars,
    detectSMTDivergence,
    analyzePeerLeader,
    calcVolatilitySqueeze,
  };

  ns.CrossAsset = exported;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
