(function (root) {
  'use strict';

  const ns = (root.VestNQ = root.VestNQ || {});
  const TimeSessions =
    ns.TimeSessions || (typeof require === 'function' ? require('../shared/time-sessions') : null);

  function getSessionDayKey(tsSec, marketClass) {
    if (!TimeSessions) return String(Math.floor(tsSec / 86400));
    if (marketClass === 'crypto') {
      return TimeSessions.getVwapAnchorKey(tsSec, 'utc_day');
    }
    return TimeSessions.getVwapAnchorKey(tsSec, 'globex');
  }

  /**
   * Build a 48-bin Volume Profile (POC, VAH, VAL covering 70% value area) from a slice of bars.
   */
  function computeProfileFromBars(bars, numBins = 48, valueAreaPct = 0.7) {
    if (!bars || bars.length < 3) return null;

    let minP = Infinity;
    let maxP = -Infinity;
    for (let i = 0; i < bars.length; i++) {
      if (bars[i].low < minP) minP = bars[i].low;
      if (bars[i].high > maxP) maxP = bars[i].high;
    }
    const span = maxP - minP;
    if (!Number.isFinite(span) || span <= 0) return null;

    const binSize = span / numBins;
    const vols = new Array(numBins).fill(0);
    let totalVol = 0;

    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const v = b.volume > 0 ? b.volume : 1;
      const loBin = Math.max(0, Math.min(numBins - 1, Math.floor((b.low - minP) / binSize)));
      const hiBin = Math.max(0, Math.min(numBins - 1, Math.floor((b.high - minP) / binSize)));
      const count = hiBin - loBin + 1;
      const share = v / count;
      for (let k = loBin; k <= hiBin; k++) {
        vols[k] += share;
      }
      totalVol += v;
    }

    if (totalVol <= 0) return null;

    let pocIdx = 0;
    let maxBinVol = -1;
    for (let k = 0; k < numBins; k++) {
      if (vols[k] > maxBinVol) {
        maxBinVol = vols[k];
        pocIdx = k;
      }
    }

    // Standard Market Profile 70% Value Area expansion outward from POC (2-bin comparison)
    const targetVol = totalVol * valueAreaPct;
    let accVol = vols[pocIdx];
    let lo = pocIdx;
    let hi = pocIdx;

    while (accVol < targetVol && (lo > 0 || hi < numBins - 1)) {
      const upVol =
        (hi + 1 < numBins ? vols[hi + 1] : 0) + (hi + 2 < numBins ? vols[hi + 2] : 0);
      const dnVol =
        (lo - 1 >= 0 ? vols[lo - 1] : 0) + (lo - 2 >= 0 ? vols[lo - 2] : 0);

      if (upVol >= dnVol && hi < numBins - 1) {
        hi++;
        accVol += vols[hi];
        if (accVol < targetVol && hi < numBins - 1) {
          hi++;
          accVol += vols[hi];
        }
      } else if (lo > 0) {
        lo--;
        accVol += vols[lo];
        if (accVol < targetVol && lo > 0) {
          lo--;
          accVol += vols[lo];
        }
      } else if (hi < numBins - 1) {
        hi++;
        accVol += vols[hi];
      } else {
        break;
      }
    }

    const poc = minP + (pocIdx + 0.5) * binSize;
    const vah = minP + (hi + 1) * binSize;
    const val = minP + lo * binSize;

    // Compact normalized bins (maxVol = 1.0) for optional chart rendering
    const bins = [];
    for (let k = 0; k < numBins; k++) {
      bins.push({
        price: minP + (k + 0.5) * binSize,
        ratio: maxBinVol > 0 ? vols[k] / maxBinVol : 0,
        inVA: k >= lo && k <= hi,
      });
    }

    return {
      poc,
      vah,
      val,
      high: maxP,
      low: minP,
      totalVol,
      binSize,
      bins,
      startTime: bars[0].time,
      endTime: bars[bars.length - 1].time,
    };
  }

  /**
   * Compute strictly non-repainting Prior-Day Volume Profiles + Developing Session POC/VA
   * for every bar index `i` (prior day profile only becomes active after that day closes).
   */
  function analyzeVolumeProfiles(candles, marketClass = 'equity_index') {
    const n = candles.length;
    const priorAt = new Array(n).fill(null);
    const developingAt = new Array(n).fill(null);
    if (n < 10) {
      return { priorAt, developingAt, latestPrior: null, latestDeveloping: null, dailyProfiles: [] };
    }

    // Group bars by session day
    const dayGroups = [];
    let curGroup = null;
    for (let i = 0; i < n; i++) {
      const key = getSessionDayKey(candles[i].time, marketClass);
      if (!curGroup || curGroup.key !== key) {
        curGroup = { key, startIdx: i, endIdx: i, bars: [candles[i]] };
        dayGroups.push(curGroup);
      } else {
        curGroup.endIdx = i;
        curGroup.bars.push(candles[i]);
      }
    }

    // Compute completed profile for each session day
    const dailyProfiles = dayGroups.map((g) => {
      const prof = computeProfileFromBars(g.bars, 48, 0.7);
      return prof
        ? Object.assign(prof, {
            dayKey: g.key,
            startIdx: g.startIdx,
            endIdx: g.endIdx,
            availableAt: g.endIdx + 1, // Strictly available only starting NEXT session!
          })
        : null;
    });

    // Assign completed prior-day profile strictly to subsequent day's bars
    for (let gIdx = 1; gIdx < dayGroups.length; gIdx++) {
      const prevProf = dailyProfiles[gIdx - 1];
      if (!prevProf) continue;
      const g = dayGroups[gIdx];
      for (let i = g.startIdx; i <= g.endIdx; i++) {
        priorAt[i] = prevProf;
      }
    }

    // Fallback when loaded window only covers a single partial day: use first half as composite reference
    // strictly for bars in the second half (zero lookahead!)
    if (dayGroups.length === 1 && n >= 40) {
      const splitIdx = Math.floor(n * 0.5);
      const refProf = computeProfileFromBars(candles.slice(0, splitIdx), 48, 0.7);
      if (refProf) {
        refProf.dayKey = `${dayGroups[0].key}_comp`;
        refProf.availableAt = splitIdx;
        for (let i = splitIdx; i < n; i++) {
          priorAt[i] = refProf;
        }
      }
    }

    // Compute developing session POC/VAH/VAL incrementally for recent bars (fast rolling update every 2 bars)
    const lastGroup = dayGroups[dayGroups.length - 1];
    let lastDev = null;
    for (let i = lastGroup.startIdx; i <= lastGroup.endIdx; i++) {
      const countInDay = i - lastGroup.startIdx + 1;
      if (countInDay >= 6 && (countInDay % 2 === 0 || i === lastGroup.endIdx)) {
        lastDev = computeProfileFromBars(candles.slice(lastGroup.startIdx, i + 1), 36, 0.7);
      }
      developingAt[i] = lastDev;
    }

    // Also populate developingAt for prior day's bars so historical evaluation has dPOC/dVA
    if (dayGroups.length >= 2) {
      const prevG = dayGroups[dayGroups.length - 2];
      let pDev = null;
      for (let i = prevG.startIdx; i <= prevG.endIdx; i++) {
        const count = i - prevG.startIdx + 1;
        if (count >= 6 && (count % 3 === 0 || i === prevG.endIdx)) {
          pDev = computeProfileFromBars(candles.slice(prevG.startIdx, i + 1), 32, 0.7);
        }
        developingAt[i] = pDev;
      }
    }

    const latestPrior = priorAt[n - 1] || null;
    const latestDeveloping = developingAt[n - 1] || null;

    return {
      priorAt,
      developingAt,
      latestPrior,
      latestDeveloping,
      dailyProfiles: dailyProfiles.filter(Boolean),
    };
  }

  /**
   * Classify exact price location relative to institutional Value Area (Location-First filter).
   */
  function classifyLocation(price, priorProf, devProf, atr) {
    const ref = priorProf || devProf;
    if (!ref || !Number.isFinite(price)) {
      return { zone: 'UNKNOWN', label: 'No Profile', isKeyLevel: false, biasHint: 'neutral' };
    }
    const tol = Math.max(1e-5, (atr || (ref.vah - ref.val) * 0.1) * 0.48);

    if (Math.abs(price - ref.poc) <= tol) {
      return { zone: 'AT_POC', label: 'At Prior POC', isKeyLevel: true, biasHint: 'pivot', levelPrice: ref.poc };
    }
    if (Math.abs(price - ref.vah) <= tol) {
      return { zone: 'AT_VAH', label: 'At Prior VAH', isKeyLevel: true, biasHint: 'resistance', levelPrice: ref.vah };
    }
    if (Math.abs(price - ref.val) <= tol) {
      return { zone: 'AT_VAL', label: 'At Prior VAL', isKeyLevel: true, biasHint: 'support', levelPrice: ref.val };
    }
    if (devProf && Math.abs(price - devProf.poc) <= tol) {
      return { zone: 'AT_DPOC', label: 'At Dev POC', isKeyLevel: true, biasHint: 'pivot', levelPrice: devProf.poc };
    }
    if (price > ref.vah) {
      return { zone: 'PREMIUM', label: 'Premium (> VAH)', isKeyLevel: false, biasHint: 'premium' };
    }
    if (price < ref.val) {
      return { zone: 'DISCOUNT', label: 'Discount (< VAL)', isKeyLevel: false, biasHint: 'discount' };
    }
    return { zone: 'IN_VALUE', label: 'Mid Value (Wait)', isKeyLevel: false, biasHint: 'neutral' };
  }

  const exported = {
    computeProfileFromBars,
    analyzeVolumeProfiles,
    classifyLocation,
  };

  ns.VolumeProfile = exported;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
