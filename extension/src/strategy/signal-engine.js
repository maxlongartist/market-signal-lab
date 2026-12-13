(function (root) {
  'use strict';

  const ns = (root.VestNQ = root.VestNQ || {});
  const Config =
    ns.Config || (typeof require === 'function' ? require('../shared/config') : null);
  const TimeSessions =
    ns.TimeSessions || (typeof require === 'function' ? require('../shared/time-sessions') : null);
  const Indicators =
    ns.Indicators || (typeof require === 'function' ? require('./indicators') : null);
  const Structure =
    ns.Structure || (typeof require === 'function' ? require('./structure') : null);
  const VolumeProfile =
    ns.VolumeProfile || (typeof require === 'function' ? require('./volume-profile') : null);
  const CrossAsset =
    ns.CrossAsset || (typeof require === 'function' ? require('./cross-asset') : null);

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function computeTrendBiasFromSeries(candles) {
    if (!candles || candles.length < 15) {
      return { bias: 'neutral', strength: 0, ema9: null, ema21: null };
    }
    const closes = candles.map((c) => c.close);
    const e9 = Indicators.calcEMA(closes, 9);
    const e21 = Indicators.calcEMA(closes, 21);
    const last = candles.length - 1;
    const v9 = e9[last];
    const v21 = e21[last];
    const c = closes[last];

    if (v9 === null || v21 === null) {
      const first = closes[Math.max(0, last - 10)];
      const diff = c - first;
      return {
        bias: diff > 0 ? 'bullish' : diff < 0 ? 'bearish' : 'neutral',
        strength: 0.4,
        ema9: v9,
        ema21: v21,
      };
    }

    const slope9 = last >= 3 && e9[last - 3] !== null ? v9 - e9[last - 3] : 0;
    const slope21 = last >= 3 && e21[last - 3] !== null ? v21 - e21[last - 3] : 0;
    if (c > v9 && v9 > v21 && slope9 >= 0 && slope21 >= 0) {
      return { bias: 'bullish', strength: 1.0, ema9: v9, ema21: v21 };
    }
    if (c < v9 && v9 < v21 && slope9 <= 0 && slope21 <= 0) {
      return { bias: 'bearish', strength: 1.0, ema9: v9, ema21: v21 };
    }
    if (v9 > v21 && c >= v21) return { bias: 'bullish', strength: 0.65, ema9: v9, ema21: v21 };
    if (v9 < v21 && c <= v21) return { bias: 'bearish', strength: 0.65, ema9: v9, ema21: v21 };
    return { bias: 'neutral', strength: 0, ema9: v9, ema21: v21 };
  }

  function getHTFLadder(baseSec) {
    if (baseSec <= 60) return [300, 900]; // 1m -> 5m, 15m
    if (baseSec <= 300) return [900, 3600]; // 3m/5m -> 15m, 1h
    if (baseSec <= 900) return [3600, 14400]; // 15m -> 1h, 4h
    if (baseSec <= 1800) return [7200, 14400]; // 30m -> 2h, 4h
    if (baseSec <= 3600) return [14400, 86400]; // 1h -> 4h, 1D
    return [baseSec * 4, baseSec * 12];
  }

  function formatTfLabel(sec) {
    if (sec < 60) return `${sec}s`;
    if (sec < 3600) return `${Math.round(sec / 60)}m`;
    if (sec < 86400) return `${Math.round(sec / 3600)}h`;
    return `${Math.round(sec / 86400)}D`;
  }

  /**
   * Build strictly non-repainting point-in-time Higher-Timeframe bias for every bar `i`.
   */
  function buildPointInTimeHTFBias(candles, baseSec, externalHtf) {
    const n = candles.length;
    const out = new Array(n).fill(null).map(() => ({ bias: 'neutral', strength: 0 }));
    if (n < 20) return out;

    const [htfSec] = getHTFLadder(baseSec);
    const tfLabel = formatTfLabel(htfSec);
    const htfCandles =
      externalHtf && externalHtf[tfLabel] && externalHtf[tfLabel].length >= 25
        ? externalHtf[tfLabel]
        : Indicators.resampleCandles(candles, htfSec);

    if (htfCandles.length < 10) return out;

    const closes = htfCandles.map((c) => c.close);
    const e9 = Indicators.calcEMA(closes, 9);
    const e21 = Indicators.calcEMA(closes, 21);

    let hPtr = -1;
    for (let i = 0; i < n; i++) {
      const barTime = candles[i].time;
      while (hPtr + 1 < htfCandles.length && htfCandles[hPtr + 1].time + htfSec <= barTime + baseSec) {
        hPtr++;
      }
      if (hPtr < 5) continue;

      const v9 = e9[hPtr];
      const v21 = e21[hPtr];
      const hc = closes[hPtr];
      if (v9 !== null && v21 !== null) {
        const slope21 = hPtr >= 2 && e21[hPtr - 2] !== null ? v21 - e21[hPtr - 2] : 0;
        if (hc > v9 && v9 > v21 && slope21 >= 0) {
          out[i] = { bias: 'bullish', strength: 1.0 };
        } else if (hc < v9 && v9 < v21 && slope21 <= 0) {
          out[i] = { bias: 'bearish', strength: 1.0 };
        } else if (v9 > v21) {
          out[i] = { bias: 'bullish', strength: 0.6 };
        } else if (v9 < v21) {
          out[i] = { bias: 'bearish', strength: 0.6 };
        }
      } else if (hPtr >= 6) {
        const diff = hc - closes[hPtr - 6];
        out[i] = { bias: diff > 0 ? 'bullish' : diff < 0 ? 'bearish' : 'neutral', strength: 0.45 };
      }
    }
    return out;
  }

  function computeMTFAt(candles, baseSec, externalHtf) {
    const [tf1Sec, tf2Sec] = getHTFLadder(baseSec);
    const lbl1 = formatTfLabel(tf1Sec);
    const lbl2 = formatTfLabel(tf2Sec);

    const series1 =
      externalHtf && externalHtf[lbl1] && externalHtf[lbl1].length >= 25
        ? externalHtf[lbl1]
        : Indicators.resampleCandles(candles, tf1Sec);

    const series2 =
      externalHtf && externalHtf[lbl2] && externalHtf[lbl2].length >= 25
        ? externalHtf[lbl2]
        : Indicators.resampleCandles(candles, tf2Sec);

    const baseBias = computeTrendBiasFromSeries(candles);
    const htf1 = computeTrendBiasFromSeries(series1);
    const htf2 = computeTrendBiasFromSeries(series2);

    const toNum = (b) => (b.bias === 'bullish' ? b.strength : b.bias === 'bearish' ? -b.strength : 0);
    const compositeScore = toNum(baseBias) * 0.25 + toNum(htf1) * 0.4 + toNum(htf2) * 0.35;

    let overall = 'neutral';
    if (compositeScore >= 0.35) overall = 'bullish';
    else if (compositeScore <= -0.35) overall = 'bearish';

    return {
      baseLabel: formatTfLabel(baseSec),
      htf1Label: lbl1,
      htf2Label: lbl2,
      base: baseBias,
      htf1,
      htf2,
      overall,
      compositeScore,
    };
  }

  function calculatePropSizing(entry, sl, propRisk, assetOrIsNQ = true) {
    const stopPoints = Math.abs(entry - sl);
    const accountSize = propRisk.accountSize || 50000;
    const riskPct = propRisk.riskPerTradePct || 0.5;
    const dllPct = propRisk.dailyLossLimitPct || 3.0;
    const riskDollars = (accountSize * riskPct) / 100;
    const dllDollars = (accountSize * dllPct) / 100;
    const maxDdDollars = (accountSize * (propRisk.maxDrawdownPct || 6.0)) / 100;

    const isNQ =
      typeof assetOrIsNQ === 'boolean'
        ? assetOrIsNQ
        : Boolean(assetOrIsNQ && assetOrIsNQ.id === 'NQ');
    const dec =
      typeof assetOrIsNQ === 'object' && assetOrIsNQ && assetOrIsNQ.decimals !== undefined
        ? assetOrIsNQ.decimals
        : entry < 100
          ? 3
          : 2;

    if (stopPoints <= 0 || entry <= 0) {
      return {
        stopPoints: 0,
        stopPct: 0,
        riskDollars,
        notionalUSD: 0,
        dollarsPerPoint: 0,
        mnqEquivalent: 0,
        dllUsagePct: 0,
        dllDollars,
        maxDdDollars,
      };
    }

    const notionalUSD = (riskDollars * entry) / stopPoints;
    const dollarsPerPoint = riskDollars / stopPoints;
    const mnqEquivalent = isNQ ? dollarsPerPoint / 2 : 0;
    const dllUsagePct = dllPct > 0 ? (riskPct / dllPct) * 100 : 0;
    const stopPct = (stopPoints / entry) * 100;

    return {
      stopPoints: Number(stopPoints.toFixed(dec)),
      stopPct: Math.round(stopPct * 1000) / 1000,
      riskDollars: Math.round(riskDollars * 100) / 100,
      notionalUSD: Math.round(notionalUSD),
      dollarsPerPoint: Math.round(dollarsPerPoint * 100) / 100,
      mnqEquivalent: Math.round(mnqEquivalent * 10) / 10,
      dllUsagePct: Math.round(dllUsagePct * 10) / 10,
      dllDollars: Math.round(dllDollars),
      maxDdDollars: Math.round(maxDdDollars),
    };
  }

  function checkRsiDivergence(candles, rsi, i, direction) {
    if (rsi[i] === null || i < 15) return false;
    const lookbackStart = Math.max(2, i - 24);
    const curPrice = direction === 'bullish' ? candles[i].low : candles[i].high;
    const curRsi = rsi[i];

    for (let j = i - 4; j >= lookbackStart; j--) {
      if (rsi[j] === null) continue;
      if (direction === 'bullish') {
        if (candles[j].low > curPrice && rsi[j] < curRsi - 3.0 && rsi[j] <= 36) return true;
      } else {
        if (candles[j].high < curPrice && rsi[j] > curRsi + 3.0 && rsi[j] >= 64) return true;
      }
    }
    return false;
  }

  /**
   * Compute nearest untouched liquidity magnets above (BSL) and below (SSL) current price.
   */
  function findNearestMagnets(price, pools, priorProf, devProf, profile) {
    const above = [];
    const below = [];
    const addMag = (label, p, priority = 2) => {
      if (!Number.isFinite(p) || Math.abs(p - price) < (profile.tickSize || 0.01) * 2) return;
      const dist = Math.abs(p - price);
      const item = {
        label,
        price: Config.roundToTick(p, profile),
        dist: Number(dist.toFixed(profile.decimals)),
        distPct: Math.round((dist / price) * 10000) / 100,
        priority,
      };
      if (p > price) above.push(item);
      else below.push(item);
    };

    for (const pool of pools || []) {
      if (pool.priority >= 2) addMag(pool.label, pool.price, pool.priority);
    }
    if (priorProf) {
      addMag('pdVAH', priorProf.vah, 3);
      addMag('pdPOC', priorProf.poc, 3);
      addMag('pdVAL', priorProf.val, 3);
    }
    if (devProf) {
      addMag('dPOC', devProf.poc, 2);
    }

    above.sort((a, b) => a.dist - b.dist);
    below.sort((a, b) => a.dist - b.dist);
    return {
      above: above[0] || null,
      below: below[0] || null,
    };
  }

  function isFirstOrbRetest(i, ctx, orb, side) {
    const { candles, atr, rvol, baseSec } = ctx;
    const bar = candles[i];
    const edge = side === 1 ? orb.high : orb.low;
    const distance = (price) => side * (price - edge);
    const nearWick = (c) => side === 1 ? c.low : c.high;
    const opening = TimeSessions.toNYParts(orb.startTime);
    if (opening.minuteOfDay !== 9 * 60 + 30 || orb.endIndex - orb.startIndex + 1 !== 900 / baseSec ||
        bar.time + baseSec > orb.startTime + 90 * 60 || distance(nearWick(bar)) > 0 ||
        distance(bar.close) > atr[i] * 0.65) return false;

    // Require continuous observations from 09:30 through the retest.
    for (let j = orb.startIndex + 1; j <= i; j++) {
      if (candles[j].time - candles[j - 1].time !== baseSec) return false;
    }
    for (let j = i - 1; j >= orb.lockedAt; j--) {
      const breakout = candles[j];
      if (bar.time - breakout.time > 30 * 60 || distance(breakout.close) <= 0) return false;
      if (distance(candles[j - 1].close) <= 0) {
        return rvol[j] >= 1.2 && side * (breakout.close - breakout.open) >= atr[j] * 0.65;
      }
      if (distance(nearWick(breakout)) <= 0) return false;
    }
    return false;
  }

  /**
   * Split Strategy Pack Evaluator (Indices vs Metals vs Crypto), tuned for high-conviction 15m-1h swings!
   */
  // Only matched, consecutive returns known at the divergence can qualify its peer.
  function peerCorrelation(candles, peerByTime, end, seconds) {
    if (end < 48 || !peerByTime) return null;
    let xSum = 0, ySum = 0, xx = 0, yy = 0, xy = 0;
    for (let i = end - 47; i <= end; i++) {
      const a = candles[i-1], b = candles[i];
      const pa = peerByTime.get(a.time), pb = peerByTime.get(b.time);
      if (b.time - a.time !== seconds || !(pa > 0 && pb > 0 && a.close > 0 && b.close > 0)) return null;
      const x = Math.log(b.close / a.close), y = Math.log(pb / pa);
      xSum += x;
      ySum += y;
      xx += x*x;
      yy += y*y;
      xy += x*y;
    }
    const denominator = Math.sqrt((48*xx - xSum*xSum) * (48*yy - ySum*ySum));
    return denominator > 0 ? (48*xy - xSum*ySum) / denominator : null;
  }

  function evaluateBarCandidates(i, ctx) {
    const {
      candles,
      ema9,
      ema21,
      ema50,
      atr,
      rsi,
      adx,
      plusDI,
      minusDI,
      chop,
      vwap,
      rvol,
      delta,
      swings,
      sweeps,
      fvgs,
      orderBlocks,
      allOrbs,
      allPools,
      htfBiasArr,
      vpResult,
      smtResult,
      peerLeader,
      squeeze,
      fundingInfo,
      baseSec,
      settings,
      profile,
    } = ctx;

    const c = candles[i];
    const prev = candles[i - 1];
    const curAtr = atr[i];
    const range = c.high - c.low;
    if (!curAtr || curAtr <= 0 || range <= 0) return [];

    const body = Math.abs(c.close - c.open);
    const isBull = c.close > c.open;
    const isBear = c.close < c.open;
    const clv = (c.close - c.low) / range;
    const lowerWickRatio = (Math.min(c.open, c.close) - c.low) / range;
    const upperWickRatio = (c.high - Math.max(c.open, c.close)) / range;

    const e9 = ema9[i];
    const e21 = ema21[i];
    const e50 = ema50[i];
    const e21Prev = i >= 3 ? ema21[i - 3] : null;
    const e21Slope = e21 !== null && e21Prev !== null ? e21 - e21Prev : 0;

    const vwapVal = vwap.vwap[i];
    const vwapSlope = vwap.slope[i];
    const u1 = vwap.upper1[i];
    const l1 = vwap.lower1[i];
    const u2 = vwap.upper2[i];
    const l2 = vwap.lower2[i];
    const sd = vwap.stdDev[i];
    const adxVal = adx[i] || 18;
    const pdi = plusDI[i] || 20;
    const mdi = minusDI[i] || 20;
    const chopVal = chop[i] !== null ? chop[i] : 50;
    const rsiVal = rsi[i] !== null ? rsi[i] : 50;
    const curRvol = rvol[i] || 1.0;
    const barDelta = delta.barDelta[i] || 0;
    const cvdRising = delta.cvd[i] > delta.cvdEma[i];

    const htf = htfBiasArr[i] || { bias: 'neutral', strength: 0 };
    const peerAt = (peerLeader && peerLeader.peerBiasAt && peerLeader.peerBiasAt[i]) || {
      bias: 'neutral',
      strength: 0,
    };
    const priorProf = vpResult && vpResult.priorAt ? vpResult.priorAt[i] : null;
    const devProf = vpResult && vpResult.developingAt ? vpResult.developingAt[i] : null;
    const location = VolumeProfile
      ? VolumeProfile.classifyLocation(c.close, priorProf, devProf, curAtr)
      : { zone: 'UNKNOWN', label: 'N/A', isKeyLevel: false };

    const sessionInfo = TimeSessions.getSessionInfo(c.time, profile.marketClass);
    const propRisk = settings.propRisk;
    const playbooks = settings.playbooks;
    const pack = profile.strategyPack || 'indices';
    const isCrypto = pack === 'crypto';
    const isMetals = pack === 'metals';
    const isIndices = pack === 'indices';
    const isSwingTf = baseSec >= 900; // 15m+ swing calibration!

    // Check recent Cross-Asset SMT event (within last 4 bars)
    const recentBullSMT =
      smtResult &&
      smtResult.events.find((e) => e.direction === 'bullish' && e.index <= i && i - e.index <= 4);
    const recentBearSMT =
      smtResult &&
      smtResult.events.find((e) => e.direction === 'bearish' && e.index <= i && i - e.index <= 4);

    // Timeframe-adaptive stop bounds: 15m/1h swings use pure ATR + % bounds (never artificially choked by 1m point caps!)
    const atrMinStop = curAtr * (profile.minStopAtr || 1.15);
    const pctMinStop = c.close * (profile.minStopPct || 0.0004);
    const minStop =
      profile.id === 'NQ' && !isSwingTf
        ? Math.max(propRisk.minStopPoints || 6, atrMinStop)
        : Math.max(atrMinStop, pctMinStop);

    const atrMaxStop = curAtr * (profile.maxStopAtr || 2.8);
    const pctMaxStop = c.close * (profile.maxStopPct || 0.025);
    const maxStop =
      profile.id === 'NQ' && !isSwingTf
        ? Math.min(propRisk.maxStopPoints || 55, atrMaxStop)
        : Math.min(atrMaxStop, pctMaxStop);

    // Check if bar `i` is touching or reacting from a true Institutional Key Level (Location-First rule)
    const nearMajorPool = allPools.find(
      (p) =>
        p.availableAt <= i &&
        p.priority >= 2 &&
        (Math.abs(c.low - p.price) <= curAtr * 0.65 ||
          Math.abs(c.high - p.price) <= curAtr * 0.65 ||
          Math.abs(c.close - p.price) <= curAtr * 0.65)
    );
    const nearVwap = vwapVal !== null && (Math.abs(c.low - vwapVal) <= curAtr * 0.55 || Math.abs(c.high - vwapVal) <= curAtr * 0.55);
    const atKeyLocation = Boolean(location.isKeyLevel || nearMajorPool || nearVwap);

    const candidates = [];

    if (profile.kind && !(candles[i].volume > 0)) return [];

    const buildSignal = ({
      playbookId,
      playbookName,
      shortTag,
      direction,
      setupQuality,
      rawSl,
      customTp1,
      customTp2,
      reasons,
      zoneRef,
      isRetestEntry,
      hasStructuralLocation,
      locationTag,
    }) => {
      if (profile.kind === 'spot' && direction === 'short') return null;
      if (ctx.guardedCrypto) {
        const long = direction === 'long';
        const againstTrend = long ? e9 < e21 && mdi > pdi : e9 > e21 && pdi > mdi;
        if (adxVal >= 25 && againstTrend) return null;
        if (playbookId === 'smtSweep') {
          const event = long ? recentBullSMT : recentBearSMT;
          if (!event || event.index >= i || !ctx.peerLeader.available) return null;
          const recent = candles.slice(i-3,i);
          const brokeStructure = long ? c.close > Math.max(...recent.map(b => b.high))
                                      : c.close < Math.min(...recent.map(b => b.low));
          if (!brokeStructure || (long ? peerAt.bias === 'bearish' : peerAt.bias === 'bullish')) return null;
          reasons.push('Peer correlation ≥ 0.5', '3-bar structure break');
        }
      }
      // LOCATION-FIRST GUARD: If requireKeyLocation is ON, block signals firing in mid-range no-man's-land!
      if (settings.requireKeyLocation && !hasStructuralLocation && !atKeyLocation) {
        return null;
      }

      // CRYPTO BTC LEADER GUARD: For ETH / HYPE, NEVER blindly trade against a strong BTC breakdown/breakout
      // unless backed by an explicit Cross-Asset SMT Divergence!
      const isAltWithBtcLeader = isCrypto && (profile.peerDisplayName === 'BTC' || profile.id === 'ETH' || profile.id === 'HYPE') && peerLeader && peerLeader.available;
      const hasSmtMatch =
        (direction === 'long' && Boolean(recentBullSMT)) ||
        (direction === 'short' && Boolean(recentBearSMT));

      if (isAltWithBtcLeader && !hasSmtMatch) {
        if (direction === 'long' && peerAt.bias === 'bearish' && peerAt.strength >= 0.9) {
          return null;
        }
        if (direction === 'short' && peerAt.bias === 'bullish' && peerAt.strength >= 0.9) {
          return null;
        }
      }

      const entry = c.close;
      let sl = rawSl;
      let stopDist = direction === 'long' ? entry - sl : sl - entry;

      if (stopDist < minStop) {
        stopDist = minStop;
        sl = direction === 'long' ? entry - stopDist : entry + stopDist;
      }
      const effectiveMaxStop = isRetestEntry ? maxStop * 1.2 : maxStop;
      if (stopDist > effectiveMaxStop) return null;

      const relRange = range / curAtr;
      if (relRange > 2.55 && !isRetestEntry) return null;

      const tp1Mult = propRisk.tp1R || (isSwingTf ? 1.5 : 1.25);
      const tp2Mult = propRisk.tp2R || (isSwingTf ? 2.8 : 2.25);

      if (ctx.guardedCrypto) {
        // A far-away volume node must not push either target past the configured R plan.
        if (Math.abs(customTp1 - entry) > stopDist * tp1Mult) customTp1 = undefined;
        if (Math.abs(customTp2 - entry) > stopDist * tp2Mult) customTp2 = undefined;
      }
      const tp1 =
        customTp1 !== undefined &&
        Math.abs(customTp1 - entry) >= stopDist * 1.1 &&
        ((direction === 'long' && customTp1 > entry) || (direction === 'short' && customTp1 < entry))
          ? customTp1
          : direction === 'long'
            ? entry + stopDist * tp1Mult
            : entry - stopDist * tp1Mult;

      const tp2 =
        customTp2 !== undefined &&
        Math.abs(customTp2 - entry) >= stopDist * 1.9 &&
        ((direction === 'long' && customTp2 > tp1) || (direction === 'short' && customTp2 < tp1))
          ? customTp2
          : direction === 'long'
            ? entry + stopDist * tp2Mult
            : entry - stopDist * tp2Mult;

      const rr1 = Math.abs(tp1 - entry) / stopDist;
      const rr2 = Math.abs(tp2 - entry) / stopDist;

      // 1. Setup structure quality (0..36)
      let qPts = clamp(Math.round(setupQuality), 12, 34);
      if (isRetestEntry) qPts = clamp(qPts + 3, 12, 36);

      // 2. HTF + Cross-Asset SMT + Peer Leader + VWAP Confluence (-14..+28)
      let trendPts = 0;
      const htfAligned =
        (direction === 'long' && htf.bias === 'bullish') ||
        (direction === 'short' && htf.bias === 'bearish');
      const htfOpposed =
        (direction === 'long' && htf.bias === 'bearish') ||
        (direction === 'short' && htf.bias === 'bullish');

      const vwapAligned =
        vwapVal !== null &&
        ((direction === 'long' && entry >= vwapVal) || (direction === 'short' && entry <= vwapVal));
      const emaAligned =
        e9 !== null &&
        e21 !== null &&
        ((direction === 'long' && e9 > e21) || (direction === 'short' && e9 < e21));

      if (hasSmtMatch && !(ctx.guardedCrypto && playbookId === 'smtSweep')) {
        trendPts += 11;
        const smtObj = direction === 'long' ? recentBullSMT : recentBearSMT;
        reasons.push(smtObj.label);
      }

      if (isAltWithBtcLeader) {
        if (
          (direction === 'long' && peerAt.bias === 'bullish') ||
          (direction === 'short' && peerAt.bias === 'bearish')
        ) {
          trendPts += 6;
          reasons.push(`BTC ${peerAt.bias === 'bullish' ? 'Bull' : 'Bear'} ✓`);
        }
      }

      if (playbookId === 'extremeRevert' || playbookId === 'smtSweep' || playbookId === 'vpReclaim') {
        if (htfAligned) {
          trendPts += 8;
          reasons.push('HTF Aligned');
        }
        if (vwapAligned) {
          trendPts += 5;
          reasons.push(direction === 'long' ? 'Above VWAP' : 'Below VWAP');
        }
        if (emaAligned && playbookId === 'vpReclaim') {
          trendPts += 4;
          reasons.push(direction === 'long' ? 'EMA 9>21' : 'EMA 9<21');
        }
      } else {
        if (htfAligned) {
          trendPts += htf.strength >= 0.8 ? 10 : 6;
          reasons.push('HTF Aligned');
        } else if (htfOpposed) {
          trendPts -= htf.strength >= 0.8 ? 14 : 8;
        }
        if (vwapAligned) {
          trendPts += 5;
          reasons.push(direction === 'long' ? 'Above VWAP' : 'Below VWAP');
        }
        if (emaAligned) {
          trendPts += 4;
          reasons.push(direction === 'long' ? 'EMA 9>21' : 'EMA 9<21');
        }
      }

      // Live Crypto Funding Rate Crowding Edge (on recent bars)
      if (isCrypto && fundingInfo && Number.isFinite(fundingInfo.rate) && i >= candles.length - 6) {
        // Heavily positive funding (> 0.015%/hr or high annualized) = crowded longs -> tailwind for shorts!
        if (direction === 'short' && fundingInfo.rate > 0.00015) {
          trendPts += 4;
          reasons.push('Crowded Longs Funding');
        } else if (direction === 'long' && fundingInfo.rate < -0.0001) {
          trendPts += 4;
          reasons.push('Short-Squeeze Funding');
        }
      }

      trendPts = clamp(trendPts, -14, 28);

      // 3. Volume & Order-Flow Delta (0..14)
      let volPts = 0;
      if (curRvol >= 1.5) {
        volPts += 8;
        reasons.push(`RVOL ${curRvol.toFixed(1)}x`);
      } else if (curRvol >= 1.15) {
        volPts += 5;
        reasons.push(`RVOL ${curRvol.toFixed(1)}x`);
      } else if (curRvol >= 0.9) {
        volPts += 2;
      }
      if ((direction === 'long' && barDelta > 0) || (direction === 'short' && barDelta < 0)) volPts += 4;
      if ((direction === 'long' && cvdRising) || (direction === 'short' && !cvdRising)) {
        volPts += 2;
        reasons.push(direction === 'long' ? 'CVD +' : 'CVD -');
      }
      volPts = clamp(volPts, 0, 14);

      // 4. Session / Killzone Timing
      let sessionPts = sessionInfo.scoreBonus;
      if (sessionInfo.isLunchChop && settings.avoidLunchChop && !isSwingTf) {
        sessionPts = -14;
        reasons.push('Lunch Chop Caution');
      } else if (sessionInfo.quality === 'prime') {
        reasons.push(sessionInfo.shortName);
      }

      // 5. Location & Execution Quality (-18..+12)
      let execPts = 5;
      if (hasStructuralLocation || atKeyLocation) execPts += 4;
      if (relRange >= 0.7 && relRange <= 1.95) execPts += 3;
      else if (relRange > (isRetestEntry ? 2.65 : 2.15)) {
        execPts -= 6;
        reasons.push('Stretched Bar');
      }
      if (playbookId !== 'extremeRevert' && playbookId !== 'volSqueeze' && e9 !== null) {
        const distFromE9 = direction === 'long' ? entry - e9 : e9 - entry;
        if (distFromE9 > curAtr * 1.8) {
          execPts -= 8;
          reasons.push('Extended >1.8 ATR');
        }
      }

      // Headroom check vs opposing major pool
      const blockingPool = allPools.find((p) => {
        if (p.availableAt > i || p.priority < 2) return false;
        if (direction === 'long' && p.type === 'BSL' && p.price > entry && p.price - entry < stopDist * 0.85) {
          return true;
        }
        if (direction === 'short' && p.type === 'SSL' && p.price < entry && entry - p.price < stopDist * 0.85) {
          return true;
        }
        return false;
      });
      if (blockingPool && playbookId !== 'vpReclaim') {
        execPts -= 9;
        reasons.push(`Near ${blockingPool.label}`);
      }
      if (playbookId !== 'extremeRevert' && playbookId !== 'volSqueeze' && chopVal > 59) {
        execPts -= 8;
        reasons.push('Choppy CI>59');
      }
      execPts = clamp(execPts, -18, 12);

      const score = clamp(Math.round(qPts + trendPts + volPts + sessionPts + execPts), 0, 100);
      const grade = Config.scoreToGrade(score);

      const roundedEntry = Config.roundToTick(entry, profile);
      const roundedSl = Config.roundToTick(sl, profile);
      const roundedTp1 = Config.roundToTick(tp1, profile);
      const roundedTp2 = Config.roundToTick(tp2, profile);
      const sizing = calculatePropSizing(roundedEntry, roundedSl, propRisk, profile);

      return {
        id: `${profile.id}_${playbookId}_${direction}_${c.time}`,
        index: i,
        time: c.time,
        direction,
        strategyPack: pack,
        playbookId,
        playbookName,
        shortTag,
        hasSMT: hasSmtMatch,
        locationTag: locationTag || location.label,
        score,
        grade,
        entry: roundedEntry,
        sl: roundedSl,
        tp1: roundedTp1,
        tp2: roundedTp2,
        rr1: Math.round(rr1 * 100) / 100,
        rr2: Math.round(rr2 * 100) / 100,
        atr: Number(curAtr.toFixed(profile.decimals)),
        rvol: Math.round(curRvol * 100) / 100,
        session: sessionInfo.shortName,
        sessionQuality: sessionInfo.quality,
        reasons: Array.from(new Set(reasons)).slice(0, 6),
        breakdown: {
          setup: qPts,
          trend: trendPts,
          volume: volPts,
          session: sessionPts,
          execution: execPts,
        },
        sizing,
        zoneRef: zoneRef || null,
        status: 'OPEN',
      };
    };

    const wave = settings.elliottEnabled && ctx.elliott?.entries.get(i);
    if (wave) {
      const risk = Math.max(minStop, wave.sign * (c.close - wave.stop));
      if (wave.sign*(wave.tp1-c.close) >= 1.1*risk && wave.sign*(wave.tp2-c.close) >= 1.9*risk) {
        const sig = buildSignal({playbookId:'elliottWave', playbookName:'Elliott Wave 3 Breakout', shortTag:'EW3',
          direction:wave.sign===1?'long':'short', setupQuality:30, rawSl:wave.stop, customTp1:wave.tp1, customTp2:wave.tp2,
          hasStructuralLocation:true, locationTag:'Wave 1 breakout', reasons:['Confirmed wave 2','Close beyond wave 1']});
        if (sig) candidates.push(sig);
      }
    }

    if (ctx.inverseFvg) {
      for (const zone of ctx.inverseFvg.retests.get(i) || []) {
        const long = zone.direction === 'bullish';
        const sig = buildSignal({
          playbookId: 'inverseFvg', playbookName: 'Inverse FVG Retest', shortTag: 'IFVG RETEST',
          direction: long ? 'long' : 'short', setupQuality: 30,
          rawSl: long ? Math.min(zone.bottom, c.low) - profile.tickSize
                      : Math.max(zone.top, c.high) + profile.tickSize,
          reasons: [long ? 'Close above bearish FVG' : 'Close below bullish FVG', 'First retest rejected'],
          isRetestEntry: true, hasStructuralLocation: true,
          locationTag: `IFVG ${zone.bottom}–${zone.top}`, zoneRef: zone,
        });
        if (sig) candidates.push(sig);
      }
    }

    // =========================================================================
    // PACK PLAYBOOK A (INDICES & CRYPTO): CROSS-ASSET SMT DIVERGENCE REVERSAL
    // NQ <-> ES SMT  |  BTC <-> ETH / HYPE SMT at Key Swing / Liquidity Pool!
    // =========================================================================
    if (playbooks.smtSweep && (isIndices || isCrypto)) {
      if (recentBullSMT && isBull && clv >= 0.65 && body >= curAtr * 0.45) {
        const reasons = [recentBullSMT.label];
        let q = 28;
        if (lowerWickRatio >= 0.35 || candles[recentBullSMT.index].low < recentBullSMT.refSwingPrice) {
          q += 4;
          reasons.push('Swing Sweep');
        }
        if (priorProf && c.low <= priorProf.val + curAtr * 0.4) {
          q += 3;
          reasons.push('At Discount/VAL');
        }
        const sig = buildSignal({
          playbookId: 'smtSweep',
          playbookName: 'Cross-Asset SMT Reversal',
          shortTag: 'SMT ⚡',
          direction: 'long',
          setupQuality: q,
          rawSl: Math.min(recentBullSMT.primaryPrice, c.low) - curAtr * 0.35,
          customTp1: priorProf && priorProf.poc > c.close ? priorProf.poc : undefined,
          customTp2: priorProf && priorProf.vah > c.close ? priorProf.vah : undefined,
          reasons,
          isRetestEntry: true,
          hasStructuralLocation: true,
          locationTag: recentBullSMT.label,
        });
        if (sig) candidates.push(sig);
      }

      if (recentBearSMT && isBear && clv <= 0.35 && body >= curAtr * 0.45) {
        const reasons = [recentBearSMT.label];
        let q = 28;
        if (upperWickRatio >= 0.35 || candles[recentBearSMT.index].high > recentBearSMT.refSwingPrice) {
          q += 4;
          reasons.push('Swing Sweep');
        }
        if (priorProf && c.high >= priorProf.vah - curAtr * 0.4) {
          q += 3;
          reasons.push('At Premium/VAH');
        }
        const sig = buildSignal({
          playbookId: 'smtSweep',
          playbookName: 'Cross-Asset SMT Reversal',
          shortTag: 'SMT ⚡',
          direction: 'short',
          setupQuality: q,
          rawSl: Math.max(recentBearSMT.primaryPrice, c.high) + curAtr * 0.35,
          customTp1: priorProf && priorProf.poc < c.close ? priorProf.poc : undefined,
          customTp2: priorProf && priorProf.val < c.close ? priorProf.val : undefined,
          reasons,
          isRetestEntry: true,
          hasStructuralLocation: true,
          locationTag: recentBearSMT.label,
        });
        if (sig) candidates.push(sig);
      }
    }

    // =========================================================================
    // PACK PLAYBOOK B (ALL MARKETS): VOLUME PROFILE 80% RULE & VAH/POC/VAL RECLAIM
    // High-conviction institutional Value Area reclaim & POC bounce!
    // =========================================================================
    if (playbooks.vpReclaim && priorProf) {
      const vaHeight = priorProf.vah - priorProf.val;
      if (vaHeight >= curAtr * 1.4) {
        // 1. Bullish 80% Rule VAL Reclaim: dipped below pdVAL, closes cleanly back INSIDE pdVAL -> targets pdPOC / pdVAH
        const valReclaim =
          (prev.close <= priorProf.val || c.low < priorProf.val) &&
          c.close > priorProf.val &&
          c.close < priorProf.poc &&
          isBull &&
          clv >= 0.68 &&
          body >= curAtr * 0.5 &&
          curRvol >= 1.05 &&
          !(htf.bias === 'bearish' && htf.strength >= 0.9 && !recentBullSMT);

        if (valReclaim) {
          const reasons = ['pdVAL Reclaim (80% Rule)'];
          const sig = buildSignal({
            playbookId: 'vpReclaim',
            playbookName: 'Volume Profile VA Reclaim',
            shortTag: 'VP VAL',
            direction: 'long',
            setupQuality: 29,
            rawSl: Math.min(c.low, prev.low, priorProf.val) - curAtr * 0.35,
            customTp1: priorProf.poc,
            customTp2: priorProf.vah,
            reasons,
            isRetestEntry: true,
            hasStructuralLocation: true,
            locationTag: 'pdVAL Reclaim',
          });
          if (sig) candidates.push(sig);
        }

        // 2. Bearish 80% Rule VAH Reclaim: poked above pdVAH, closes cleanly back INSIDE pdVAH -> targets pdPOC / pdVAL
        const vahReclaim =
          (prev.close >= priorProf.vah || c.high > priorProf.vah) &&
          c.close < priorProf.vah &&
          c.close > priorProf.poc &&
          isBear &&
          clv <= 0.32 &&
          body >= curAtr * 0.5 &&
          curRvol >= 1.05 &&
          !(htf.bias === 'bullish' && htf.strength >= 0.9 && !recentBearSMT);

        if (vahReclaim) {
          const reasons = ['pdVAH Reclaim (80% Rule)'];
          const sig = buildSignal({
            playbookId: 'vpReclaim',
            playbookName: 'Volume Profile VA Reclaim',
            shortTag: 'VP VAH',
            direction: 'short',
            setupQuality: 29,
            rawSl: Math.max(c.high, prev.high, priorProf.vah) + curAtr * 0.35,
            customTp1: priorProf.poc,
            customTp2: priorProf.val,
            reasons,
            isRetestEntry: true,
            hasStructuralLocation: true,
            locationTag: 'pdVAH Reclaim',
          });
          if (sig) candidates.push(sig);
        }

        // 3. Trend-Aligned Prior POC / VAH Support-Resistance Retest Bounce
        const bullPocBounce =
          htf.bias === 'bullish' &&
          e9 > e21 &&
          isBull &&
          clv >= 0.7 &&
          ((c.low <= priorProf.poc + curAtr * 0.25 && c.low >= priorProf.poc - curAtr * 0.45 && c.close > priorProf.poc) ||
            (c.low <= priorProf.vah + curAtr * 0.25 && c.low >= priorProf.vah - curAtr * 0.4 && c.close > priorProf.vah));

        if (bullPocBounce && (prev.close < prev.open || lowerWickRatio >= 0.32)) {
          const hitVah = c.close > priorProf.vah;
          const sig = buildSignal({
            playbookId: 'vpReclaim',
            playbookName: 'Volume Profile POC/VA Retest',
            shortTag: hitVah ? 'VAH BOUNCE' : 'POC BOUNCE',
            direction: 'long',
            setupQuality: 28,
            rawSl: Math.min(c.low, prev.low) - curAtr * 0.35,
            reasons: [hitVah ? 'pdVAH Support Flip' : 'pdPOC Trend Bounce'],
            isRetestEntry: true,
            hasStructuralLocation: true,
            locationTag: hitVah ? 'At pdVAH' : 'At pdPOC',
          });
          if (sig) candidates.push(sig);
        }

        const bearPocBounce =
          htf.bias === 'bearish' &&
          e9 < e21 &&
          isBear &&
          clv <= 0.3 &&
          ((c.high >= priorProf.poc - curAtr * 0.25 && c.high <= priorProf.poc + curAtr * 0.45 && c.close < priorProf.poc) ||
            (c.high >= priorProf.val - curAtr * 0.25 && c.high <= priorProf.val + curAtr * 0.4 && c.close < priorProf.val));

        if (bearPocBounce && (prev.close > prev.open || upperWickRatio >= 0.32)) {
          const hitVal = c.close < priorProf.val;
          const sig = buildSignal({
            playbookId: 'vpReclaim',
            playbookName: 'Volume Profile POC/VA Retest',
            shortTag: hitVal ? 'VAL REJECT' : 'POC REJECT',
            direction: 'short',
            setupQuality: 28,
            rawSl: Math.max(c.high, prev.high) + curAtr * 0.35,
            reasons: [hitVal ? 'pdVAL Resistance Flip' : 'pdPOC Trend Reject'],
            isRetestEntry: true,
            hasStructuralLocation: true,
            locationTag: hitVal ? 'At pdVAL' : 'At pdPOC',
          });
          if (sig) candidates.push(sig);
        }
      }
    }

    // =========================================================================
    // PACK PLAYBOOK C (CRYPTO SPECIFIC — BTC, ETH, HYPE): VOLATILITY SQUEEZE BREAKOUT
    // BB-inside-KC Compression Release + RVOL Expansion + HTF & BTC Leader Alignment!
    // =========================================================================
    if (playbooks.volSqueeze && isCrypto && squeeze && squeeze.squeezeFired[i]) {
      const sqDir = squeeze.squeezeFired[i];
      const bullSq =
        sqDir === 'bullish' &&
        isBull &&
        clv >= 0.68 &&
        curRvol >= 1.25 &&
        e9 > e21 &&
        htf.bias !== 'bearish';
      const bearSq =
        sqDir === 'bearish' &&
        isBear &&
        clv <= 0.32 &&
        curRvol >= 1.25 &&
        e9 < e21 &&
        htf.bias !== 'bullish';

      if (bullSq) {
        const sig = buildSignal({
          playbookId: 'volSqueeze',
          playbookName: 'Crypto Volatility Squeeze',
          shortTag: 'SQUEEZE ▲',
          direction: 'long',
          setupQuality: 30,
          rawSl: Math.min(c.low, e21 || c.low) - curAtr * 0.4,
          reasons: ['BB/KC Squeeze Release', `RVOL ${curRvol.toFixed(1)}x`],
          isRetestEntry: false,
          hasStructuralLocation: true,
          locationTag: 'Squeeze Coil Breakout',
        });
        if (sig) candidates.push(sig);
      } else if (bearSq) {
        const sig = buildSignal({
          playbookId: 'volSqueeze',
          playbookName: 'Crypto Volatility Squeeze',
          shortTag: 'SQUEEZE ▼',
          direction: 'short',
          setupQuality: 30,
          rawSl: Math.max(c.high, e21 || c.high) + curAtr * 0.4,
          reasons: ['BB/KC Squeeze Release', `RVOL ${curRvol.toFixed(1)}x`],
          isRetestEntry: false,
          hasStructuralLocation: true,
          locationTag: 'Squeeze Coil Breakdown',
        });
        if (sig) candidates.push(sig);
      }
    }

    // =========================================================================
    // PACK PLAYBOOK D (ALL MARKETS): MAJOR LIQUIDITY SWEEP + MSS + FVG
    // =========================================================================
    if (playbooks.sweepFvg) {
      for (let s = sweeps.length - 1; s >= 0; s--) {
        const sw = sweeps[s];
        if (sw.sweepIndex > i) continue;
        if (i - sw.sweepIndex > 10) break;

        if (sw.direction === 'bullish' && isBull && clv >= 0.65) {
          const sweepFvg = fvgs.find(
            (f) =>
              f.direction === 'bullish' &&
              f.createdAt >= sw.sweepIndex &&
              f.createdAt <= i &&
              (!f.mitigated || f.mitigatedAt > i)
          );
          let prevSwingHigh = null;
          for (let sh = swings.highs.length - 1; sh >= 0; sh--) {
            if (swings.highs[sh].confirmedAt <= i && swings.highs[sh].index < i) {
              prevSwingHigh = swings.highs[sh];
              break;
            }
          }
          const hasMss =
            (prevSwingHigh && c.close > prevSwingHigh.price) ||
            (i > sw.sweepIndex && c.close > candles[sw.sweepIndex].high && body >= curAtr * 0.65);

          const isFvgRetest =
            Boolean(sweepFvg) &&
            sweepFvg.createdAt < i &&
            c.low <= sweepFvg.top &&
            c.close >= sweepFvg.ce &&
            c.close > prev.open;
          const isFreshFvgMss = Boolean(sweepFvg) && sweepFvg.createdAt === i && hasMss;

          const strongBearHtf = htf.bias === 'bearish' && htf.strength >= 0.8;
          if (strongBearHtf && (sw.poolPriority < 2 || !hasMss || !sweepFvg)) continue;
          // On 15m+ swing charts, require major pool OR SMT for counter-trend sweeps
          if (isSwingTf && sw.poolPriority < 2 && !recentBullSMT && htf.bias !== 'bullish') continue;

          if (isFvgRetest || isFreshFvgMss) {
            const reasons = [`Swept ${sw.poolLabel}`];
            let q = 22;
            if (sw.poolPriority >= 2) q += 5;
            if (hasMss) {
              q += 4;
              reasons.push('Bull MSS');
            }
            if (sweepFvg) {
              q += isFvgRetest ? 5 : 3;
              reasons.push(isFvgRetest ? 'FVG Retest' : 'Bull FVG');
            }
            const oppBsl = allPools
              .filter((p) => p.type === 'BSL' && p.availableAt <= i && p.price > c.close + curAtr * 2.2)
              .sort((a, b) => a.price - b.price)[0];

            const sweepSl = Math.min(sw.extremePrice, c.low) - curAtr * 0.35;
            const fvgSl = sweepFvg ? sweepFvg.bottom - curAtr * 0.3 : sweepSl;
            const rawSl = c.close - sweepSl <= maxStop ? sweepSl : fvgSl;

            const sig = buildSignal({
              playbookId: 'sweepFvg',
              playbookName: isMetals ? 'COMEX/LDN Judas Sweep' : 'Sweep + MSS + FVG',
              shortTag: isMetals ? 'JUDAS+FVG' : 'SWEEP+FVG',
              direction: 'long',
              setupQuality: q,
              rawSl,
              customTp2: oppBsl ? oppBsl.price : undefined,
              reasons,
              zoneRef: sweepFvg ? sweepFvg.id : sw.poolId,
              isRetestEntry: isFvgRetest,
              hasStructuralLocation: sw.poolPriority >= 2 || Boolean(recentBullSMT),
              locationTag: `Swept ${sw.poolLabel}`,
            });
            if (sig) candidates.push(sig);
            break;
          }
        }

        if (sw.direction === 'bearish' && isBear && clv <= 0.35) {
          const sweepFvg = fvgs.find(
            (f) =>
              f.direction === 'bearish' &&
              f.createdAt >= sw.sweepIndex &&
              f.createdAt <= i &&
              (!f.mitigated || f.mitigatedAt > i)
          );
          let prevSwingLow = null;
          for (let slIdx = swings.lows.length - 1; slIdx >= 0; slIdx--) {
            if (swings.lows[slIdx].confirmedAt <= i && swings.lows[slIdx].index < i) {
              prevSwingLow = swings.lows[slIdx];
              break;
            }
          }
          const hasMss =
            (prevSwingLow && c.close < prevSwingLow.price) ||
            (i > sw.sweepIndex && c.close < candles[sw.sweepIndex].low && body >= curAtr * 0.65);

          const isFvgRetest =
            Boolean(sweepFvg) &&
            sweepFvg.createdAt < i &&
            c.high >= sweepFvg.bottom &&
            c.close <= sweepFvg.ce &&
            c.close < prev.open;
          const isFreshFvgMss = Boolean(sweepFvg) && sweepFvg.createdAt === i && hasMss;

          const strongBullHtf = htf.bias === 'bullish' && htf.strength >= 0.8;
          if (strongBullHtf && (sw.poolPriority < 2 || !hasMss || !sweepFvg)) continue;
          if (isSwingTf && sw.poolPriority < 2 && !recentBearSMT && htf.bias !== 'bearish') continue;

          if (isFvgRetest || isFreshFvgMss) {
            const reasons = [`Swept ${sw.poolLabel}`];
            let q = 22;
            if (sw.poolPriority >= 2) q += 5;
            if (hasMss) {
              q += 4;
              reasons.push('Bear MSS');
            }
            if (sweepFvg) {
              q += isFvgRetest ? 5 : 3;
              reasons.push(isFvgRetest ? 'FVG Retest' : 'Bear FVG');
            }
            const oppSsl = allPools
              .filter((p) => p.type === 'SSL' && p.availableAt <= i && p.price < c.close - curAtr * 2.2)
              .sort((a, b) => b.price - a.price)[0];

            const sweepSl = Math.max(sw.extremePrice, c.high) + curAtr * 0.35;
            const fvgSl = sweepFvg ? sweepFvg.top + curAtr * 0.3 : sweepSl;
            const rawSl = sweepSl - c.close <= maxStop ? sweepSl : fvgSl;

            const sig = buildSignal({
              playbookId: 'sweepFvg',
              playbookName: isMetals ? 'COMEX/LDN Judas Sweep' : 'Sweep + MSS + FVG',
              shortTag: isMetals ? 'JUDAS+FVG' : 'SWEEP+FVG',
              direction: 'short',
              setupQuality: q,
              rawSl,
              customTp2: oppSsl ? oppSsl.price : undefined,
              reasons,
              zoneRef: sweepFvg ? sweepFvg.id : sw.poolId,
              isRetestEntry: isFvgRetest,
              hasStructuralLocation: sw.poolPriority >= 2 || Boolean(recentBearSMT),
              locationTag: `Swept ${sw.poolLabel}`,
            });
            if (sig) candidates.push(sig);
            break;
          }
        }
      }
    }

    // =========================================================================
    // PACK PLAYBOOK E (INDICES & GOLD ONLY — NOT CRYPTO): OPENING RANGE BREAK & RETEST
    // =========================================================================
    if (playbooks.nyOrb && !isCrypto && allOrbs.length > 0 && chopVal <= 56 && vwapVal !== null) {
      const p = sessionInfo.parts;
      const orb = allOrbs.find(
        (o) => o.dateKey === p.dateKey && o.locked && i >= o.lockedAt && i <= o.lockedAt + 90
      );
      if (orb && orb.range > 0) {
        const firstRetest = profile.id === 'NQ' && settings.nqPreset === 'ny-orb-retest';
        const notBearHtf = !(htf.bias === 'bearish' && htf.strength >= 0.8);
        const notBullHtf = !(htf.bias === 'bullish' && htf.strength >= 0.8);

        if (notBearHtf && c.close > vwapVal && e9 > e21) {
          const isFreshBullBreak =
            prev.close <= orb.high &&
            c.close > orb.high &&
            c.close - orb.high <= curAtr * 1.4 &&
            isBull &&
            clv >= 0.7 &&
            body >= curAtr * 0.65 &&
            curRvol >= 1.2;
          const isBullRetest =
            i > orb.lockedAt + (firstRetest ? 0 : 1) &&
            isBull &&
            clv >= 0.68 &&
            c.low <= orb.high + curAtr * 0.35 &&
            c.low >= orb.mid &&
            c.close > orb.high &&
            candles.slice(orb.lockedAt, i).some((bar) => bar.close > orb.high);

          if (firstRetest ? isBullRetest && isFirstOrbRetest(i, ctx, orb, 1) : isFreshBullBreak || isBullRetest) {
            const rawSl = Math.min(orb.high - curAtr * 0.7, Math.min(c.low, prev.low) - curAtr * 0.35);
            const sig = buildSignal({
              playbookId: firstRetest ? 'nyOrbFirstRetest' : 'nyOrb',
              playbookName: firstRetest ? 'NY ORB First Retest' : `${isMetals ? 'COMEX' : 'NY'} ${orb.orbMinutes}m ORB`,
              shortTag: firstRetest ? 'FIRST RETEST' : isBullRetest ? 'ORB RETEST' : 'ORB BREAK',
              direction: 'long',
              setupQuality: isBullRetest ? 31 : 26,
              rawSl,
              reasons: firstRetest ? ['First ORB retest', 'Breakout RVOL ≥1.2×'] : [isBullRetest ? 'ORB Retest' : 'ORB Breakout'],
              isRetestEntry: isBullRetest,
              hasStructuralLocation: true,
              locationTag: 'At ORH',
            });
            if (sig) candidates.push(sig);
          }
        }

        if (notBullHtf && c.close < vwapVal && e9 < e21) {
          const isFreshBearBreak =
            prev.close >= orb.low &&
            c.close < orb.low &&
            orb.low - c.close <= curAtr * 1.4 &&
            isBear &&
            clv <= 0.3 &&
            body >= curAtr * 0.65 &&
            curRvol >= 1.2;
          const isBearRetest =
            i > orb.lockedAt + (firstRetest ? 0 : 1) &&
            isBear &&
            clv <= 0.32 &&
            c.high >= orb.low - curAtr * 0.35 &&
            c.high <= orb.mid &&
            c.close < orb.low &&
            candles.slice(orb.lockedAt, i).some((bar) => bar.close < orb.low);

          if (firstRetest ? isBearRetest && isFirstOrbRetest(i, ctx, orb, -1) : isFreshBearBreak || isBearRetest) {
            const rawSl = Math.max(orb.low + curAtr * 0.7, Math.max(c.high, prev.high) + curAtr * 0.35);
            const sig = buildSignal({
              playbookId: firstRetest ? 'nyOrbFirstRetest' : 'nyOrb',
              playbookName: firstRetest ? 'NY ORB First Retest' : `${isMetals ? 'COMEX' : 'NY'} ${orb.orbMinutes}m ORB`,
              shortTag: firstRetest ? 'FIRST RETEST' : isBearRetest ? 'ORB RETEST' : 'ORB BREAK',
              direction: 'short',
              setupQuality: isBearRetest ? 31 : 26,
              rawSl,
              reasons: firstRetest ? ['First ORB retest', 'Breakout RVOL ≥1.2×'] : [isBearRetest ? 'ORB Retest' : 'ORB Breakdown'],
              isRetestEntry: isBearRetest,
              hasStructuralLocation: true,
              locationTag: 'At ORL',
            });
            if (sig) candidates.push(sig);
          }
        }
      }
    }

    // =========================================================================
    // PACK PLAYBOOK F (ALL MARKETS): HTF-ALIGNED VWAP / EMA 21 TREND PULLBACK
    // =========================================================================
    if (playbooks.vwapPullback && e9 !== null && e21 !== null && e50 !== null && vwapVal !== null) {
      const bullTrend =
        htf.bias !== 'bearish' &&
        e9 > e21 &&
        e21 > e50 &&
        e21Slope > 0 &&
        c.close > vwapVal &&
        vwapSlope >= 0 &&
        adxVal >= 22 &&
        pdi > mdi &&
        chopVal <= 54;

      if (bullTrend && isBull && clv >= 0.7 && c.close > e9 && c.close - e9 <= curAtr * 1.85) {
        const touchedValueZone =
          c.low <= e9 + curAtr * 0.12 &&
          c.low >= Math.min(e21, vwapVal) - curAtr * 0.75;
        const prevPullback = prev.close < prev.open || prev.low <= e9;
        const nearBullOB = orderBlocks.some(
          (ob) =>
            ob.direction === 'bullish' &&
            ob.createdAt < i &&
            (!ob.mitigated || ob.mitigatedAt > i) &&
            c.low <= ob.top + curAtr * 0.35 &&
            c.low >= ob.bottom - curAtr * 0.35
        );
        const engulfOrBounce = c.close > prev.high || lowerWickRatio >= 0.34;

        if (touchedValueZone && prevPullback && engulfOrBounce && curRvol >= 0.95) {
          const reasons = ['VWAP Trend PB', `ADX ${Math.round(adxVal)}`];
          let q = 25;
          if (nearBullOB) {
            q += 5;
            reasons.push('Order Block Tap');
          }
          if (lowerWickRatio >= 0.34) {
            q += 3;
            reasons.push('Rejection Wick');
          }
          const rawSl = Math.min(c.low, prev.low) - curAtr * 0.35;
          const sig = buildSignal({
            playbookId: 'vwapPullback',
            playbookName: 'HTF Trend Pullback',
            shortTag: 'TREND PB',
            direction: 'long',
            setupQuality: q,
            rawSl,
            reasons,
            isRetestEntry: true,
            hasStructuralLocation: nearVwap || location.isKeyLevel || nearBullOB || Boolean(prevPullback),
            locationTag: nearVwap ? 'At VWAP' : 'EMA 9/21 Pullback',
          });
          if (sig) candidates.push(sig);
        }
      }

      const bearTrend =
        htf.bias !== 'bullish' &&
        e9 < e21 &&
        e21 < e50 &&
        e21Slope < 0 &&
        c.close < vwapVal &&
        vwapSlope <= 0 &&
        adxVal >= 22 &&
        mdi > pdi &&
        chopVal <= 54;

      if (bearTrend && isBear && clv <= 0.3 && c.close < e9 && e9 - c.close <= curAtr * 1.85) {
        const touchedValueZone =
          c.high >= e9 - curAtr * 0.12 &&
          c.high <= Math.max(e21, vwapVal) + curAtr * 0.75;
        const prevPullback = prev.close > prev.open || prev.high >= e9;
        const nearBearOB = orderBlocks.some(
          (ob) =>
            ob.direction === 'bearish' &&
            ob.createdAt < i &&
            (!ob.mitigated || ob.mitigatedAt > i) &&
            c.high >= ob.bottom - curAtr * 0.35 &&
            c.high <= ob.top + curAtr * 0.35
        );
        const engulfOrBounce = c.close < prev.low || upperWickRatio >= 0.34;

        if (touchedValueZone && prevPullback && engulfOrBounce && curRvol >= 0.95) {
          const reasons = ['VWAP Trend PB', `ADX ${Math.round(adxVal)}`];
          let q = 25;
          if (nearBearOB) {
            q += 5;
            reasons.push('Order Block Tap');
          }
          if (upperWickRatio >= 0.34) {
            q += 3;
            reasons.push('Rejection Wick');
          }
          const rawSl = Math.max(c.high, prev.high) + curAtr * 0.35;
          const sig = buildSignal({
            playbookId: 'vwapPullback',
            playbookName: 'HTF Trend Pullback',
            shortTag: 'TREND PB',
            direction: 'short',
            setupQuality: q,
            rawSl,
            reasons,
            isRetestEntry: true,
            hasStructuralLocation: nearVwap || location.isKeyLevel || nearBearOB || Boolean(prevPullback),
            locationTag: nearVwap ? 'At VWAP' : 'EMA 9/21 Pullback',
          });
          if (sig) candidates.push(sig);
        }
      }
    }

    // =========================================================================
    // PACK PLAYBOOK G (OPTIONAL): RANGE / CLIMAX VWAP ±2σ REVERSION
    // =========================================================================
    if (
      playbooks.extremeRevert &&
      vwapVal !== null &&
      sd >= curAtr * 0.8 &&
      u2 !== null &&
      l2 !== null &&
      adxVal <= 42
    ) {
      if (c.low <= l2 && c.close > l2 && isBull && clv >= 0.65 && curRvol >= 1.15) {
        const hasDiv = checkRsiDivergence(candles, rsi, i, 'bullish');
        const rangeDivSetup = adxVal <= 28 && hasDiv && (lowerWickRatio >= 0.36 || rsiVal <= 32);
        const climaxSnapSetup = lowerWickRatio >= 0.48 && curRvol >= 1.75 && rsiVal <= 31;

        if (rangeDivSetup || climaxSnapSetup) {
          const reasons = ['VWAP -2σ Snap'];
          let q = 25;
          if (hasDiv) {
            q += 6;
            reasons.push('RSI Bull Div');
          }
          if (lowerWickRatio >= 0.45) {
            q += 5;
            reasons.push('Climax Wick');
          }
          const sig = buildSignal({
            playbookId: 'extremeRevert',
            playbookName: 'VWAP ±2σ Reversion',
            shortTag: '2σ REVERT',
            direction: 'long',
            setupQuality: q,
            rawSl: Math.min(c.low, prev.low) - curAtr * 0.3,
            customTp1: l1,
            customTp2: vwapVal,
            reasons,
            isRetestEntry: true,
            hasStructuralLocation: true,
            locationTag: 'VWAP -2σ Extreme',
          });
          if (sig) candidates.push(sig);
        }
      }

      if (c.high >= u2 && c.close < u2 && isBear && clv <= 0.35 && curRvol >= 1.15) {
        const hasDiv = checkRsiDivergence(candles, rsi, i, 'bearish');
        const rangeDivSetup = adxVal <= 28 && hasDiv && (upperWickRatio >= 0.36 || rsiVal >= 68);
        const climaxSnapSetup = upperWickRatio >= 0.48 && curRvol >= 1.75 && rsiVal >= 69;

        if (rangeDivSetup || climaxSnapSetup) {
          const reasons = ['VWAP +2σ Snap'];
          let q = 25;
          if (hasDiv) {
            q += 6;
            reasons.push('RSI Bear Div');
          }
          if (upperWickRatio >= 0.45) {
            q += 5;
            reasons.push('Climax Wick');
          }
          const sig = buildSignal({
            playbookId: 'extremeRevert',
            playbookName: 'VWAP ±2σ Reversion',
            shortTag: '2σ REVERT',
            direction: 'short',
            setupQuality: q,
            rawSl: Math.max(c.high, prev.high) + curAtr * 0.3,
            customTp1: u1,
            customTp2: vwapVal,
            reasons,
            isRetestEntry: true,
            hasStructuralLocation: true,
            locationTag: 'VWAP +2σ Extreme',
          });
          if (sig) candidates.push(sig);
        }
      }
    }

    return candidates;
  }

  function evaluateSignalOutcomes(signals, candles, scaleOutMode = 'partial_be') {
    let tp2Hits = 0;
    let tp1Hits = 0;
    let slHits = 0;
    let openCount = 0;
    let netR = 0;

    for (let s = 0; s < signals.length; s++) {
      const sig = signals[s];
      let hitTp1 = false;
      let outcome = 'OPEN';
      let outcomeBar = null;

      for (let j = sig.index + 1; j < candles.length; j++) {
        const bar = candles[j];
        const long = sig.direction === 'long';
        const runnerAtBE = hitTp1 && scaleOutMode === 'partial_be';
        const stop = runnerAtBE ? sig.entry : sig.sl;
        if (long ? bar.low <= stop : bar.high >= stop) {
          outcome = runnerAtBE ? 'TP1' : 'SL';
        } else {
          if (long ? bar.high >= sig.tp1 : bar.low <= sig.tp1) hitTp1 = true;
          if (hitTp1 && scaleOutMode === 'tp1_full') outcome = 'TP1';
          else if (long ? bar.high >= sig.tp2 : bar.low <= sig.tp2) outcome = 'TP2';
          else if (hitTp1 && scaleOutMode === 'partial_be' &&
              (long ? bar.close <= sig.entry : bar.close >= sig.entry)) outcome = 'TP1';
        }
        if (outcome !== 'OPEN') {
          outcomeBar = j;
          break;
        }
      }

      if (outcome === 'OPEN' && hitTp1) outcome = 'TP1+';
      sig.status = outcome;
      sig.outcomeBar = outcomeBar;

      if (outcome === 'TP2') {
        tp2Hits++;
        netR += scaleOutMode === 'partial_be' ? (sig.rr1 + sig.rr2) / 2 : sig.rr2;
      } else if (outcome === 'TP1') {
        tp1Hits++;
        netR += scaleOutMode === 'tp1_full' ? sig.rr1 : sig.rr1 * 0.5;
      } else if (outcome === 'SL') {
        slHits++;
        netR -= 1.0;
      } else {
        openCount++;
      }
    }

    const closed = tp2Hits + tp1Hits + slHits;
    const winRate = closed > 0 ? Math.round(((tp2Hits + tp1Hits) / closed) * 100) : null;
    return {
      total: signals.length,
      closed,
      open: openCount,
      tp2Hits,
      tp1Hits,
      slHits,
      winRate,
      netR: Math.round(netR * 100) / 100,
    };
  }

  /**
   * Main v2.0 Multi-Asset Swing Strategy Entrypoint
   * Accepts optional `options.peerCandles`, `options.peerSymbol`, and `options.fundingInfo`.
   */
  function analyze(candles, rawSettings, options = {}) {
    const settings = Config.deepMergeSettings(Config.DEFAULT_SETTINGS, rawSettings || {});
    const symbol = options.symbol || 'NQ-PERP';
    const profile = Config.getAssetProfile(symbol);
    const isNQ = options.isNQ !== undefined ? options.isNQ : profile.id === 'NQ';
    const preset = profile.id === 'NQ' ? Config.getNqPreset(settings.nqPreset) : null;
    const nqPreset = preset ? preset.id : null;
    if (preset && preset.playbook) {
      settings.playbooks = Object.fromEntries(
        Object.keys(Config.DEFAULT_SETTINGS.playbooks).map((id) => [id, id === preset.playbook])
      );
      if (preset.chartLevels === 'orb') settings.orbMinutes = 15;
    }
    const assumeLastClosed = Boolean(options.assumeLastClosed);

    if (!candles || candles.length < 30) {
      return {
        ready: false,
        reason: `Waiting for candle history (${candles ? candles.length : 0}/30 bars)`,
        symbol,
        assetId: profile.id,
        nqPreset,
        strategyPack: profile.strategyPack,
        strategyPackLabel: profile.strategyPackLabel,
        marketClass: profile.marketClass,
        isNQ,
        signals: [],
        activeSignal: null,
        pendingSignal: null,
        stats: { total: 0, closed: 0, open: 0, tp2Hits: 0, tp1Hits: 0, slHits: 0, winRate: null, netR: 0 },
      };
    }

    const closes = candles.map((c) => c.close);
    const ema9 = Indicators.calcEMA(closes, 9);
    const ema21 = Indicators.calcEMA(closes, 21);
    const ema50 = Indicators.calcEMA(closes, 50);
    const atr = Indicators.calcATR(candles, 14);
    const rsi = Indicators.calcRSI(candles, 14);
    const { adx, plusDI, minusDI } = Indicators.calcADX(candles, 14);
    const chop = Indicators.calcChoppiness(candles, 14);

    const effectiveVwapAnchor =
      !settings.vwapAnchor || settings.vwapAnchor === 'auto'
        ? profile.vwapDefaultAnchor || 'globex'
        : settings.vwapAnchor;
    const vwap = Indicators.calcSessionVWAP(candles, effectiveVwapAnchor);

    const rvol = Indicators.calcRVOL(candles, 20);
    const delta = Indicators.calcCandleDelta(candles);
    const swings = Indicators.detectSwings(candles, 3, 2);

    const baseSec = options.timeframeSec || Indicators.inferTimeframeSec(candles);
    const incompatibleOrbTimeframe = preset?.chartLevels === 'orb' && 900 % baseSec !== 0;
    if (incompatibleOrbTimeframe) settings.playbooks.nyOrb = false;
    const sessionStruct = Structure.extractSessionLevels(
      candles,
      settings.orbMinutes,
      profile.orbStartMin
    );
    const eqPools = Structure.detectEqualLevels(swings, atr);
    const allPools = sessionStruct.levels.concat(eqPools);
    const fvgs = Structure.detectFVGs(candles, atr, 0.3);
    const elliott = settings.elliottEnabled || settings.layers.fibonacci
      ? Structure.elliottImpulse(candles,swings,candles.length-(assumeLastClosed ? 1 : 2),profile,settings) : null;
    const inverseFvg = profile.id === 'NQ' && settings.playbooks.inverseFvg
      ? Structure.findInverseFvgRetests(candles, fvgs, baseSec, candles.length - (assumeLastClosed ? 1 : 2))
      : null;
    const orderBlocks = Structure.detectOrderBlocks(candles, atr, swings);
    const { sweeps } = Structure.detectSweepsAndMSS(candles, allPools, swings, atr);

    // 1. Volume Profile (Prior-Day VAH/POC/VAL + Developing POC/VA)
    const vpResult = VolumeProfile
      ? VolumeProfile.analyzeVolumeProfiles(candles, profile.marketClass)
      : { priorAt: [], developingAt: [], latestPrior: null, latestDeveloping: null };

    // 2. Cross-Asset SMT Divergence & Peer Leader (NQ<->ES, BTC<->ETH, ETH/HYPE<-BTC)
    const peerSymbol = options.peerSymbol || profile.peerDisplayName || null;
    const peerCandles = Array.isArray(options.peerCandles) ? options.peerCandles : null;
    const smtResult =
      CrossAsset && peerCandles && peerCandles.length >= 20
        ? CrossAsset.detectSMTDivergence(candles, peerCandles, swings, atr, baseSec, peerSymbol)
        : { events: [], latest: null, alignedCount: 0 };

    const peerLeader =
      CrossAsset && peerCandles && peerCandles.length >= 25
        ? CrossAsset.analyzePeerLeader(candles, peerCandles, baseSec, peerSymbol)
        : { available: false, peerSymbol, currentBias: 'neutral', rsPct: 0, peerBiasAt: [] };

    // 3. Crypto Volatility Squeeze (BB inside KC)
    const squeeze =
      CrossAsset && profile.strategyPack === 'crypto'
        ? CrossAsset.calcVolatilitySqueeze(candles, 20, 2.0, 1.5)
        : { squeezeOn: [], squeezeBars: [], squeezeFired: [], momentum: [] };

    const htfBiasArr = buildPointInTimeHTFBias(candles, baseSec, options.externalHtf);
    const mtf = computeMTFAt(candles, baseSec, options.externalHtf);

    const guardedCrypto = profile.strategyPack === 'crypto' && options.strictCrypto;
    if (guardedCrypto && smtResult.events.length) {
      const prices = new Map(peerCandles.map(bar => [bar.time, bar.close]));
      smtResult.events = smtResult.events.filter(event =>
        peerCorrelation(candles, prices, event.index, baseSec) >= 0.5);
      smtResult.latest = smtResult.events.at(-1) || null;
    }
    const ctx = {
      guardedCrypto,
      candles,
      ema9,
      ema21,
      ema50,
      atr,
      rsi,
      adx,
      plusDI,
      minusDI,
      chop,
      vwap,
      rvol,
      delta,
      swings,
      sweeps,
      fvgs,
      inverseFvg, elliott,
      orderBlocks,
      allOrbs: sessionStruct.allOrbs,
      allPools,
      htfBiasArr,
      vpResult,
      smtResult,
      peerLeader,
      squeeze,
      fundingInfo: options.fundingInfo || null,
      baseSec,
      settings,
      profile,
    };

    const minScore = Config.gradeMinScore(settings.minGrade);
    const baseCooldown = Math.max(2, settings.cooldownBars || 10);
    const lastClosedIdx = assumeLastClosed ? candles.length - 1 : candles.length - 2;
    const evalStart = Math.max(25, candles.length - 440);

    const confirmedSignals = [];
    let lastSig = null;

    for (let i = evalStart; i <= lastClosedIdx; i++) {
      const cands = evaluateBarCandidates(i, ctx);
      if (cands.length === 0) continue;

      cands.sort((a, b) => b.score - a.score);
      const best = cands[0];
      if (best.score < minScore) continue;

      if (lastSig) {
        const barsSinceLast = i - lastSig.index;
        let prevStoppedOut = false;
        if (best.direction === lastSig.direction && barsSinceLast <= baseCooldown + 6) {
          for (let k = lastSig.index + 1; k <= i; k++) {
            if (
              (lastSig.direction === 'long' && candles[k].low <= lastSig.sl) ||
              (lastSig.direction === 'short' && candles[k].high >= lastSig.sl)
            ) {
              prevStoppedOut = true;
              break;
            }
          }
        }
        const requiredCooldown = prevStoppedOut && best.score < 84 ? baseCooldown + 5 : baseCooldown;
        const isStrongOppositeReversal =
          best.direction !== lastSig.direction && best.score >= 84 && barsSinceLast >= 3;
        if (barsSinceLast < requiredCooldown && !isStrongOppositeReversal) continue;
      }

      confirmedSignals.push(best);
      lastSig = best;
    }

    const maxKept = Math.max(5, settings.maxSignalsOnChart || 20);
    const visibleSignals =
      confirmedSignals.length > maxKept
        ? confirmedSignals.slice(confirmedSignals.length - maxKept)
        : confirmedSignals;

    const stats = evaluateSignalOutcomes(confirmedSignals, candles, settings.shadow.scaleOutMode);

    let pendingSignal = null;
    if (!assumeLastClosed && settings.showFormingPreview && candles.length >= 30) {
      const liveIdx = candles.length - 1;
      const liveCands = evaluateBarCandidates(liveIdx, ctx);
      if (liveCands.length > 0) {
        liveCands.sort((a, b) => b.score - a.score);
        const top = liveCands[0];
        if (top.score >= Math.max(65, minScore - 4)) {
          top.forming = true;
          top.status = 'FORMING';
          pendingSignal = top;
        }
      }
    }

    const last = candles.length - 1;
    const lastCandle = candles[last];
    const lastSession = TimeSessions.getSessionInfo(lastCandle.time, profile.marketClass);

    for (let s = 0; s < visibleSignals.length; s++) {
      const sig = visibleSignals[s];
      const barsAgo = Math.max(0, last - sig.index);
      const stopPts = Math.max(1e-6, Math.abs(sig.entry - sig.sl));
      const priceDist = Math.abs(lastCandle.close - sig.entry);
      const sigParts = TimeSessions.toNYParts(sig.time);
      sig.barsAgo = barsAgo;
      sig.timeEt = `${String(sigParts.month).padStart(2, '0')}/${String(sigParts.day).padStart(2, '0')} ${String(sigParts.hour).padStart(2, '0')}:${String(sigParts.minute).padStart(2, '0')} ET`;
      sig.isActionable =
        (sig.status === 'OPEN' || sig.status === 'TP1+') &&
        barsAgo <= 10 &&
        priceDist <= stopPts * 1.4;
    }

    const latestSignal = visibleSignals.length > 0 ? visibleSignals[visibleSignals.length - 1] : null;
    const activeSignal = latestSignal && latestSignal.isActionable ? latestSignal : null;

    const lastAdx = adx[last] || 0;
    const lastChop = chop[last] !== null ? chop[last] : 50;
    const lastE9 = ema9[last];
    const lastE21 = ema21[last];
    const lastVwap = vwap.vwap[last];

    let regime = 'RANGE / BALANCED';
    let regimeTone = 'neutral';
    if (lastSession.isWeekendClosed || lastSession.isFridayCutoff) {
      regime = 'VEST RISK WINDOW';
      regimeTone = 'danger';
    } else if (squeeze.squeezeOn && squeeze.squeezeOn[last]) {
      regime = `SQUEEZE COIL (${squeeze.squeezeBars[last]}b)`;
      regimeTone = 'warn';
    } else if (lastChop > 60 || (lastSession.isLunchChop && lastAdx < 22)) {
      regime = 'CHOP — WAIT';
      regimeTone = 'warn';
    } else if (lastAdx >= 22 && lastE9 > lastE21 && lastCandle.close >= lastVwap) {
      regime = 'BULLISH TREND';
      regimeTone = 'bull';
    } else if (lastAdx >= 22 && lastE9 < lastE21 && lastCandle.close <= lastVwap) {
      regime = 'BEARISH TREND';
      regimeTone = 'bear';
    }

    const currentLocation = VolumeProfile
      ? VolumeProfile.classifyLocation(
          lastCandle.close,
          vpResult.latestPrior,
          vpResult.latestDeveloping,
          atr[last]
        )
      : { zone: 'UNKNOWN', label: 'No Profile', isKeyLevel: false };

    const magnets = findNearestMagnets(
      lastCandle.close,
      allPools,
      vpResult.latestPrior,
      vpResult.latestDeveloping,
      profile
    );

    const recentSmtSummary =
      smtResult.latest && last - smtResult.latest.index <= 8 ? smtResult.latest : null;

    const activeFvgs = fvgs.filter((f) => !f.mitigated).slice(-10);
    const activeObs = orderBlocks.filter((o) => !o.mitigated).slice(-6);

    return {
      ready: true,
      symbol,
      assetId: profile.id,
      nqPreset,
      nqPresetNotice: incompatibleOrbTimeframe && !settings.elliottEnabled ? 'Use a 1m, 3m, 5m or 15m chart for the NY opening range.' : null,
      strategyPack: profile.strategyPack,
      strategyPackLabel: profile.strategyPackLabel,
      marketClass: profile.marketClass,
      decimals: profile.decimals,
      isNQ,
      timeframeSec: baseSec,
      isSwingTf: baseSec >= 900,
      barCount: candles.length,
      lastPrice: lastCandle.close,
      lastTime: lastCandle.time,
      regime: {
        label: regime,
        tone: regimeTone,
        adx: Math.round(lastAdx * 10) / 10,
        chop: Math.round(lastChop * 10) / 10,
        atr: Number((atr[last] || 0).toFixed(profile.decimals)),
        rsi: Math.round((rsi[last] || 50) * 10) / 10,
        rvol: Math.round((rvol[last] || 1) * 100) / 100,
        vwap: lastVwap ? Config.roundToTick(lastVwap, profile) : null,
        vwapDist: lastVwap ? Number((lastCandle.close - lastVwap).toFixed(profile.decimals)) : 0,
        cvdBullish: delta.cvd[last] >= delta.cvdEma[last],
      },
      context: {
        location: currentLocation,
        magnets,
        peer: {
          available: peerLeader.available,
          symbol: peerSymbol,
          bias: peerLeader.currentBias,
          rsPct: peerLeader.rsPct,
          smt: recentSmtSummary,
        },
        funding: options.fundingInfo || null,
        squeezeActive: Boolean(squeeze.squeezeOn && squeeze.squeezeOn[last]),
        squeezeBars: (squeeze.squeezeBars && squeeze.squeezeBars[last]) || 0,
      },
      session: lastSession,
      mtf,
      indicators: {
        ema9,
        ema21,
        ema50,
        vwap,
        atr,
        squeeze,
      },
      elliott: elliott?.display,
      structure: {
        orb: incompatibleOrbTimeframe ? null : sessionStruct.orb,
        liquidityLevels: allPools.slice(-14),
        fvgs: activeFvgs,
        inverseFvgZone: inverseFvg?.waitingZone || null,
        orderBlocks: activeObs,
        recentSweeps: sweeps.slice(-10),
        volumeProfile: {
          prior: vpResult.latestPrior,
          developing: vpResult.latestDeveloping,
        },
        smtEvents: smtResult.events.slice(-8),
      },
      signals: visibleSignals,
      ...(options.compareStrategies ? { strictSignals: profile.strategyPack === 'crypto'
        ? analyze(candles, rawSettings, {...options, strictCrypto:true, compareStrategies:false}).signals
        : visibleSignals } : {}),
      latestSignal,
      activeSignal,
      pendingSignal,
      stats,
    };
  }

  const exported = {
    peerCorrelation,
    analyze,
    calculatePropSizing,
    computeMTFAt,
    buildPointInTimeHTFBias,
    evaluateSignalOutcomes,
    findNearestMagnets,
  };

  ns.SignalEngine = exported;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
