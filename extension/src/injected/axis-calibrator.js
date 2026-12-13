(function (root) {
  'use strict';

  const ns = (root.VestNQ = root.VestNQ || {});

  /**
   * Parse numeric price strings rendered on TradingView's price axis (e.g. "21,450.25", "21450.00").
   */
  function parseAxisPrice(text) {
    if (typeof text !== 'string') return null;
    const trimmed = text.trim();
    // Ignore clock/countdown strings (e.g., "00:42"), percentages, or short single-digit labels
    if (!trimmed || trimmed.includes(':') || trimmed.includes('%') || /[a-zA-Z]/.test(trimmed)) {
      return null;
    }
    const cleaned = trimmed.replace(/,/g, '').replace(/\u2212/g, '-');
    if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
    const num = Number(cleaned);
    return Number.isFinite(num) ? num : null;
  }

  /**
   * Robust consensus-inlier linear fit for price axis: y = a + b * transform(price)
   * Automatically ignores floating live-price badges, indicator readouts, or countdown overlays.
   * Supports both linear and logarithmic scales.
   */
  function fitPriceAxis(samples, expectedPriceRange = null) {
    if (!samples || samples.length < 3) return null;

    // Filter samples roughly near the instrument's known price range if provided
    let filtered = samples.filter((s) => Number.isFinite(s.y) && Number.isFinite(s.price));
    if (expectedPriceRange && expectedPriceRange.min > 0 && expectedPriceRange.max > 0) {
      const span = Math.max(expectedPriceRange.max - expectedPriceRange.min, expectedPriceRange.max * 0.05);
      const lo = expectedPriceRange.min - span * 3;
      const hi = expectedPriceRange.max + span * 3;
      filtered = filtered.filter((s) => s.price >= lo && s.price <= hi);
    }

    // Deduplicate samples at nearly identical y positions
    const dedup = [];
    const sorted = filtered.slice().sort((a, b) => a.y - b.y);
    for (let i = 0; i < sorted.length; i++) {
      if (dedup.length === 0 || Math.abs(sorted[i].y - dedup[dedup.length - 1].y) > 4) {
        dedup.push(sorted[i]);
      }
    }
    if (dedup.length < 3) return null;

    const tryMode = (isLog) => {
      const pts = dedup
        .map((s) => ({ y: s.y, v: isLog ? (s.price > 0 ? Math.log(s.price) : NaN) : s.price, price: s.price }))
        .filter((p) => Number.isFinite(p.v));
      if (pts.length < 3) return null;

      let bestInliers = [];
      let bestErr = Infinity;

      const maxPairs = Math.min(pts.length, 24);
      for (let i = 0; i < maxPairs; i++) {
        for (let j = i + 1; j < maxPairs; j++) {
          const dv = pts[j].v - pts[i].v;
          const dy = pts[j].y - pts[i].y;
          // Price increases UPWARDS, so y must decrease as price increases => slope b < 0
          if (Math.abs(dv) < 1e-9 || dy / dv >= -1e-9) continue;
          const b = dy / dv;
          const a = pts[i].y - b * pts[i].v;

          const inliers = [];
          let errSum = 0;
          for (let k = 0; k < pts.length; k++) {
            const predY = a + b * pts[k].v;
            const err = Math.abs(predY - pts[k].y);
            if (err <= 2.2) {
              inliers.push(pts[k]);
              errSum += err * err;
            }
          }

          if (
            inliers.length > bestInliers.length ||
            (inliers.length === bestInliers.length && errSum < bestErr)
          ) {
            bestInliers = inliers;
            bestErr = errSum;
          }
        }
      }

      if (bestInliers.length < 3) return null;

      // Refine with ordinary least squares over consensus inliers
      let sumV = 0;
      let sumY = 0;
      let sumVV = 0;
      let sumVY = 0;
      const m = bestInliers.length;
      for (let i = 0; i < m; i++) {
        sumV += bestInliers[i].v;
        sumY += bestInliers[i].y;
        sumVV += bestInliers[i].v * bestInliers[i].v;
        sumVY += bestInliers[i].v * bestInliers[i].y;
      }
      const denom = m * sumVV - sumV * sumV;
      if (Math.abs(denom) < 1e-12) return null;
      const b = (m * sumVY - sumV * sumY) / denom;
      const a = (sumY - b * sumV) / m;
      if (b >= 0) return null;

      let rmse = 0;
      for (let i = 0; i < m; i++) {
        const diff = a + b * bestInliers[i].v - bestInliers[i].y;
        rmse += diff * diff;
      }
      rmse = Math.sqrt(rmse / m);

      return {
        isLog,
        a,
        b,
        inlierCount: m,
        rmse,
        priceToY(price) {
          const v = isLog ? Math.log(Math.max(price, 1e-9)) : price;
          return a + b * v;
        },
        yToPrice(y) {
          const v = (y - a) / b;
          return isLog ? Math.exp(v) : v;
        },
      };
    };

    const lin = tryMode(false);
    const log = tryMode(true);
    if (!lin && !log) return null;
    if (lin && !log) return lin;
    if (!lin && log) return log;

    // Prefer linear unless log has strictly more inliers or dramatically lower RMSE
    if (log.inlierCount > lin.inlierCount + 1) return log;
    if (log.inlierCount === lin.inlierCount && log.rmse < lin.rmse * 0.45 && lin.rmse > 0.6) {
      return log;
    }
    return lin;
  }

  const MONTH_NAMES = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$/i;

  /**
   * Parse TradingView time-axis tick labels across 24h ("15:00"), 12h ("03:00 AM", "12:00 PM"),
   * and day-of-month boundaries ("22", "24", "Nov 24", "24 Nov") on 15m/1h/4h charts.
   */
  function parseTimeTickLabel(rawText) {
    const cleaned = String(rawText || '').trim();
    if (!cleaned || cleaned.length > 18) return null;

    // 1. 12-hour or 24-hour clock: "03:00 AM", "12:00 PM", "15:00", "9:30"
    const hm = cleaned.match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/i);
    if (hm) {
      let hour = Number(hm[1]);
      const minute = Number(hm[2]);
      const meridiem = hm[3] ? hm[3].toUpperCase() : null;
      if (minute < 0 || minute > 59) return null;
      if (meridiem) {
        if (hour < 1 || hour > 12) return null;
        if (meridiem === 'AM') hour = hour === 12 ? 0 : hour;
        else hour = hour === 12 ? 12 : hour + 12;
      } else if (hour < 0 || hour > 23) {
        return null;
      }
      return { kind: 'hm', hour, minute };
    }

    // 2. Pure day-of-month number on 15m/1h/4h charts: "22", "24", "25"
    const dayOnly = cleaned.match(/^([1-9]|[12]\d|3[01])$/);
    if (dayOnly) {
      return { kind: 'day', day: Number(dayOnly[1]) };
    }

    // 3. "Nov 24" or "24 Nov"
    const mdy = cleaned.match(/^([A-Za-z]{3})\s+([1-9]|[12]\d|3[01])$/);
    if (mdy && MONTH_NAMES.test(mdy[1])) {
      return { kind: 'day', day: Number(mdy[2]) };
    }
    const dmy = cleaned.match(/^([1-9]|[12]\d|3[01])\s+([A-Za-z]{3})$/);
    if (dmy && MONTH_NAMES.test(dmy[2])) {
      return { kind: 'day', day: Number(dmy[1]) };
    }

    return null;
  }

  /**
   * Parse HH:MM (24h & 12h AM/PM) and Day-of-Month time ticks from TradingView's bottom time axis
   * and fit exact barIndex <-> pixel X mapping (immune to weekend gaps!).
   */
  function fitTimeAxis(timeSamples, candles, timeframeSec = 60) {
    if (!timeSamples || timeSamples.length < 2 || !candles || candles.length < 5) return null;

    const parsedSamples = [];
    for (let i = 0; i < timeSamples.length; i++) {
      const parsed = parseTimeTickLabel(timeSamples[i].text);
      if (parsed) {
        parsedSamples.push(Object.assign({ x: timeSamples[i].x, raw: timeSamples[i].text }, parsed));
      }
    }
    if (parsedSamples.length < 2) return null;

    parsedSamples.sort((a, b) => a.x - b.x);
    // Deduplicate labels within 12px
    const ticks = [];
    for (const s of parsedSamples) {
      if (ticks.length === 0 || Math.abs(s.x - ticks[ticks.length - 1].x) > 12) {
        ticks.push(s);
      }
    }
    if (ticks.length < 2) return null;

    // Prioritize the exact timezone displayed by TradingView:
    // 1. Browser local offset at the latest candle's timestamp (DST-accurate!)
    // 2. Exact America/New_York offset at the latest candle's timestamp (if user isn't in NY)
    // 3. UTC (0) only as a last resort if neither local nor NY achieves a clean lock
    const refTs = candles[candles.length - 1].time;
    const localOffsetAtRef = -new Date(refTs * 1000).getTimezoneOffset();
    const TimeSessions = ns.TimeSessions || (typeof require === 'function' ? require('../shared/time-sessions') : null);
    const nyOffsetAtRef = TimeSessions ? TimeSessions.getNYOffsetMinutes(refTs) : -300;
    const candidateOffsets = Array.from(new Set([localOffsetAtRef, nyOffsetAtRef, 0]));

    let bestModel = null;

    for (const offsetMin of candidateOffsets) {
      let offsetBest = null;
      // Build lookup: "hm:H:MM" and "day:D" (first candle of each calendar day!) -> array of candle indices
      const labelToIndices = new Map();
      let prevDay = -1;
      for (let idx = 0; idx < candles.length; idx++) {
        const d = new Date((candles[idx].time + offsetMin * 60) * 1000);
        const hmKey = `hm:${d.getUTCHours()}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
        if (!labelToIndices.has(hmKey)) labelToIndices.set(hmKey, []);
        labelToIndices.get(hmKey).push(idx);

        const day = d.getUTCDate();
        if (idx === 0 || day !== prevDay) {
          const dayKey = `day:${day}`;
          if (!labelToIndices.has(dayKey)) labelToIndices.set(dayKey, []);
          labelToIndices.get(dayKey).push(idx);
          prevDay = day;
        }
      }

      // Anchor pairs of adjacent/spaced ticks to hypothesize (barSpacingPx, x0)
      const matchedTicks = ticks
        .map((t) => {
          const key =
            t.kind === 'hm'
              ? `hm:${t.hour}:${String(t.minute).padStart(2, '0')}`
              : `day:${t.day}`;
          return {
            x: t.x,
            kind: t.kind,
            indices: labelToIndices.get(key) || [],
          };
        })
        .filter((t) => t.indices.length > 0);

      if (matchedTicks.length < 2) continue;

      // Test adjacent and spaced tick pairs (NOT just the rightmost two ticks, which may be
      // future empty-margin timestamps after market close like 18:00/19:30/21:00 or tomorrow's day
      // that alias to prior-day candles!). Enforce strict chronological monotonicity across matched ticks.
      const pairCandidates = [];
      for (let a = 0; a < matchedTicks.length - 1; a++) {
        pairCandidates.push([matchedTicks[a], matchedTicks[a + 1]]);
        if (a + 2 < matchedTicks.length) {
          pairCandidates.push([matchedTicks[a], matchedTicks[a + 2]]);
        }
      }

      for (let pIdx = 0; pIdx < pairCandidates.length; pIdx++) {
        const tPrev = pairCandidates[pIdx][0];
        const tNext = pairCandidates[pIdx][1];

        for (let i2 = tNext.indices.length - 1; i2 >= Math.max(0, tNext.indices.length - 4); i2--) {
          const idx2 = tNext.indices[i2];
          for (let i1 = tPrev.indices.length - 1; i1 >= Math.max(0, tPrev.indices.length - 4); i1--) {
            const idx1 = tPrev.indices[i1];
            if (idx1 >= idx2) continue;
            const barSpacing = (tNext.x - tPrev.x) / (idx2 - idx1);
            if (barSpacing < 0.5 || barSpacing > 120) continue;
            const originX = tNext.x - idx2 * barSpacing;

            // Score hypothesis against all ticks strictly enforcing monotonic candle indices
            let inliers = 0;
            let errSum = 0;
            const pairs = [];
            let lastMatchedIdx = -1;

            for (const mt of matchedTicks) {
              const expectedIdx = (mt.x - originX) / barSpacing;
              // Skip future right-margin ticks beyond the end of loaded candles
              if (expectedIdx > candles.length + 1.5 || expectedIdx < -1.5) continue;

              let bestIdx = null;
              let bestDist = Infinity;
              for (const cIdx of mt.indices) {
                if (cIdx <= lastMatchedIdx) continue;
                const dist = Math.abs(cIdx - expectedIdx);
                if (dist < bestDist) {
                  bestDist = dist;
                  bestIdx = cIdx;
                }
              }
              // Day boundary ticks on Globex futures can sit 1 bar off midnight UTC/local vs 18:00 open
              const maxBarDist = mt.kind === 'day' ? 1.15 : 0.7;
              if (bestIdx !== null && bestDist <= maxBarDist) {
                const pxErr = Math.abs(originX + bestIdx * barSpacing - mt.x);
                if (pxErr <= Math.max(5.5, barSpacing * maxBarDist)) {
                  inliers++;
                  errSum += pxErr * pxErr;
                  pairs.push({ idx: bestIdx, x: mt.x });
                  lastMatchedIdx = bestIdx;
                }
              }
            }

            if (inliers >= 2) {
              // Refine via OLS over matched pairs
              let sI = 0, sX = 0, sII = 0, sIX = 0;
              for (const p of pairs) {
                sI += p.idx;
                sX += p.x;
                sII += p.idx * p.idx;
                sIX += p.idx * p.x;
              }
              const m = pairs.length;
              const denom = m * sII - sI * sI;
              const slope = Math.abs(denom) > 1e-9 ? (m * sIX - sI * sX) / denom : barSpacing;
              const intercept = (sX - slope * sI) / m;
              const rmse = Math.sqrt(errSum / m);
              const maxIdx = pairs[pairs.length - 1].idx;

              if (
                !offsetBest ||
                inliers > offsetBest.inlierCount ||
                (inliers === offsetBest.inlierCount && maxIdx > offsetBest.maxIdx) ||
                (inliers === offsetBest.inlierCount && maxIdx === offsetBest.maxIdx && rmse < offsetBest.rmse)
              ) {
                offsetBest = {
                  offsetMin,
                  barSpacing: slope,
                  originX: intercept,
                  inlierCount: inliers,
                  maxIdx,
                  rmse,
                  timeframeSec,
                  indexToX(idx) {
                    return intercept + idx * slope;
                  },
                  timeToX(tsSec) {
                    const n = candles.length;
                    if (n === 0) return null;
                    if (tsSec <= candles[0].time) {
                      const deltaBars = (tsSec - candles[0].time) / timeframeSec;
                      return intercept + deltaBars * slope;
                    }
                    if (tsSec >= candles[n - 1].time) {
                      const deltaBars = (tsSec - candles[n - 1].time) / timeframeSec;
                      return intercept + (n - 1 + deltaBars) * slope;
                    }
                    let lo = 0;
                    let hi = n - 1;
                    while (lo <= hi) {
                      const mid = (lo + hi) >> 1;
                      if (candles[mid].time === tsSec) return intercept + mid * slope;
                      if (candles[mid].time < tsSec) lo = mid + 1;
                      else hi = mid - 1;
                    }
                    const iLeft = Math.max(0, lo - 1);
                    const iRight = Math.min(n - 1, lo);
                    const span = candles[iRight].time - candles[iLeft].time;
                    const frac = span > 0 ? (tsSec - candles[iLeft].time) / span : 0;
                    return intercept + (iLeft + frac) * slope;
                  },
                };
              }
            }
          }
        }
      }

      if (offsetBest) {
        if (!bestModel || offsetBest.inlierCount > bestModel.inlierCount) {
          bestModel = offsetBest;
        }
        // Accept exact local / NY timezone lock immediately if it has strong multi-tick consensus
        // so UTC cannot falsely alias future right-margin ticks to earlier hours!
        if (offsetBest.inlierCount >= 3 && offsetBest.rmse <= 3.0) {
          return offsetBest;
        }
      }
    }

    return bestModel;
  }

  function candleIndexAtTime(candles, time, timeframeSec) {
    const last = candles.length - 1;
    if (time <= candles[0].time) return (time - candles[0].time) / timeframeSec;
    if (time >= candles[last].time) return last + (time - candles[last].time) / timeframeSec;

    let left = 0;
    let right = last;
    while (right - left > 1) {
      const mid = (left + right) >> 1;
      if (candles[mid].time <= time) left = mid;
      else right = mid;
    }
    return left + (time - candles[left].time) / (candles[right].time - candles[left].time);
  }

  function buildTVTimeModel(chartApi, candles, paneWidth, timeframeSec) {
    if (!candles || candles.length < 2) return null;
    const indexAt = (time) => candleIndexAtTime(candles, time, Math.max(1, timeframeSec));
    const scale = chartApi.getTimeScale?.();
    const spacing = scale?.barSpacing?.();

    if (Number.isFinite(spacing) && spacing > 0 && typeof scale.coordinateToTime === 'function') {
      const width = scale.width?.() || paneWidth;
      const timeAt = (x) => scale.coordinateToTime(x);
      // Anchor to an actual visible candle. Clock labels in the blank right margin can
      // repeat earlier sessions, but the time-scale API returns the full bar timestamp.
      const vr = chartApi.getVisibleBarsRange?.();
      if (Number.isFinite(vr?.to)) {
        const lastVisible = Math.floor(indexAt(vr.to));
        const bar = candles[lastVisible];
        if (bar?.time === vr.to) {
          // Locate both edges of the candle's bar-spacing slot. The scale maps the
          // entire slot to the same timestamp even when zoomed or panned.
          let lo = 0;
          let hi = width - 0.01;
          for (let i = 0; i < 17 && hi - lo > 0.1; i++) {
            const mid = (lo + hi) / 2;
            const time = timeAt(mid);
            if (!Number.isFinite(time) || time >= bar.time) hi = mid;
            else lo = mid;
          }
          const leftEdge = hi;
          const probe = Math.min(width - 0.01, leftEdge + spacing * 0.25);
          if (leftEdge > 0.15 && timeAt(probe) === bar.time) {
            const center = leftEdge + spacing / 2;
            const indexToX = (index) => center + (index - lastVisible) * spacing;
            return { indexToX, timeToX: (time) => indexToX(indexAt(time)), barSpacing: spacing, native: true };
          }
        }
      }

      // The last bar can be cut off at the left edge, or the visible-bars API may
      // be absent. In that case, locate an interior bar with a complete left edge.
      const edgeInset = Math.min(spacing / 2, width / 32);
      const probes = [width - edgeInset, ...Array.from({ length: 15 }, (_, i) => width * (15 - i) / 16), edgeInset];
      for (const x of probes) {
        const time = timeAt(x);
        if (!Number.isFinite(time)) continue;
        const index = indexAt(time);
        if (candles[index]?.time !== time) continue;

        // A partially visible bar can be calibrated from either edge of its slot.
        let edge = Math.max(0, x - spacing);
        let centerOffset = spacing / 2;
        if (timeAt(edge) === time) {
          edge = Math.min(width - 0.01, x + spacing);
          centerOffset = -spacing / 2;
          if (timeAt(edge) === time) continue;
        }
        let inside = x;
        for (let j = 0; j < 12 && Math.abs(inside - edge) > 0.1; j++) {
          const mid = (inside + edge) / 2;
          if (timeAt(mid) === time) inside = mid;
          else edge = mid;
        }
        const center = (inside + edge) / 2 + centerOffset;
        const indexToX = (idx) => center + (idx - index) * spacing;
        return { indexToX, timeToX: (ts) => indexToX(indexAt(ts)), barSpacing: spacing, native: true };
      }
    }

    const range = chartApi.getVisibleRange?.();
    if (!Number.isFinite(range?.from) || !Number.isFinite(range?.to) || range.to <= range.from) return null;
    const fromIndex = indexAt(range.from);
    const span = indexAt(range.to) - fromIndex;
    if (span <= 0) return null;
    const barSpacing = paneWidth / span;
    const indexToX = (index) => (index - fromIndex) * barSpacing;
    return { indexToX, timeToX: (time) => indexToX(indexAt(time)), barSpacing, native: false };
  }

  /**
   * Build a coordinate projector from TradingView's time and price scale APIs.
   */
  function buildFromTVApi(chartApi, candles, paneWidth, paneHeight, timeframeSec = 900) {
    if (!chartApi || !paneWidth || !paneHeight) return null;

    let timeModel = null;
    try {
      timeModel = buildTVTimeModel(chartApi, candles, paneWidth, timeframeSec);
    } catch (_) {}

    let priceToY = null;
    try {
      // 2. Try TradingView visible price range API across all main/right/left price scales
      let pr = null;
      let isLogScale = false;
      if (typeof chartApi.getPanes === 'function') {
        const panes = chartApi.getPanes();
        if (panes && panes[0]) {
          const scales = [];
          try {
            if (typeof panes[0].getMainSourcePriceScale === 'function') {
              const ms = panes[0].getMainSourcePriceScale();
              if (ms) scales.push(ms);
            }
            if (typeof panes[0].getRightPriceScales === 'function') {
              const rs = panes[0].getRightPriceScales();
              if (Array.isArray(rs)) scales.push(...rs);
            }
            if (typeof panes[0].getLeftPriceScales === 'function') {
              const ls = panes[0].getLeftPriceScales();
              if (Array.isArray(ls)) scales.push(...ls);
            }
          } catch (_) {}
          for (const sc of scales) {
            if (!sc || typeof sc.getVisiblePriceRange !== 'function') continue;
            try {
              const candidate = sc.getVisiblePriceRange();
              if (candidate && Number.isFinite(candidate.from) && Number.isFinite(candidate.to) && candidate.to > candidate.from) {
                pr = candidate;
                if (typeof sc.isLog === 'function') isLogScale = Boolean(sc.isLog());
                break;
              }
            } catch (_) {}
          }
        }
      }
      if (!pr && typeof chartApi.getVisiblePriceRange === 'function') {
        const candidate = chartApi.getVisiblePriceRange();
        if (candidate && Number.isFinite(candidate.from) && Number.isFinite(candidate.to) && candidate.to > candidate.from) {
          pr = candidate;
        }
      }

      if (pr && Number.isFinite(pr.from) && Number.isFinite(pr.to) && pr.to > pr.from) {
        if (isLogScale && pr.from > 0 && pr.to > 0) {
          const logFrom = Math.log(pr.from);
          const logTo = Math.log(pr.to);
          priceToY = (price) => ((logTo - Math.log(Math.max(price, 1e-9))) / (logTo - logFrom)) * paneHeight;
        } else {
          priceToY = (price) => ((pr.to - price) / (pr.to - pr.from)) * paneHeight;
        }
      }
    } catch (_) {
      // Ignore API incompatibilities and fall back smoothly to axis observation
    }

    if (!priceToY && !timeModel) return null;
    return { source: 'tv-api', priceToY, ...timeModel };
  }

  /**
   * Browser-side passive Canvas 2D observer that listens to TradingView's price & time axis
   * canvas text renders to maintain a real-time pixel-accurate coordinate projector.
   */
  class AxisCalibrator {
    constructor() {
      this.installed = false;
      this.hookedWindows = new WeakSet();
      this.mainCanvas = null;
      this.priceSamplesByCanvas = new WeakMap();
      this.timeSamplesByCanvas = new WeakMap();
      this.recentPriceSamples = [];
      this.recentTimeSamples = [];
      this.priceModel = null;
      this.timeModel = null;
      this.lastCalibrationTs = 0;
      this.lastCanvasScanTs = 0;
      this.lastRepaintNudgeTs = 0;
      this.observedCanvases = new Set();
    }

    /**
     * Collect current document + all accessible same-origin iframe documents
     * (so top-frame script can seamlessly calibrate & overlay Vest's TradingView iframe!).
     */
    _getAccessibleDocs() {
      const docs = [];
      if (typeof document !== 'undefined') docs.push(document);
      try {
        const iframes = document.querySelectorAll('iframe');
        for (let i = 0; i < iframes.length; i++) {
          try {
            const cw = iframes[i].contentWindow;
            const cd = iframes[i].contentDocument || (cw && cw.document);
            if (cd) {
              docs.push(cd);
              if (cw) this._hookWindow(cw);
            }
          } catch (_) {
            // Cross-origin iframe — skip safely
          }
        }
      } catch (_) {}
      return docs;
    }

    _hookWindow(win) {
      if (!win || this.hookedWindows.has(win)) return;
      try {
        const Ctx = win.CanvasRenderingContext2D;
        if (!Ctx || !Ctx.prototype) return;
        this.hookedWindows.add(win);

        const self = this;
        const origFillText = Ctx.prototype.fillText;
        const origClearRect = Ctx.prototype.clearRect;

        Ctx.prototype.clearRect = function (x, y, w, h) {
          try {
            const canvas = this.canvas;
            if (canvas && w >= canvas.width * 0.5 && h >= canvas.height * 0.5) {
              const pState = self.priceSamplesByCanvas.get(canvas);
              if (pState) {
                pState.pending = [];
                pState.lastTs = 0;
              }
              const tState = self.timeSamplesByCanvas.get(canvas);
              if (tState) {
                tState.pending = [];
                tState.lastTs = 0;
              }
            }
          } catch (_) {}
          return origClearRect.apply(this, arguments);
        };

        Ctx.prototype.fillText = function (text, x, y) {
          try {
            const canvas = this.canvas;
            if (canvas && canvas.dataset && !canvas.dataset.vestNqOverlay) {
              self._observeText(this, canvas, text, x, y);
            }
          } catch (_) {}
          return origFillText.apply(this, arguments);
        };
      } catch (_) {}
    }

    /**
     * When injected onto an already-loaded closed-market chart, gently trigger a harmless
     * resize / hover repaint inside the chart's own window so TradingView redraws its axes.
     */
    triggerAxisRepaint() {
      const now = Date.now();
      if (now - this.lastRepaintNudgeTs < 2500) return;
      this.lastRepaintNudgeTs = now;
      try {
        const pane = this.findChartPane();
        const targetWin =
          (pane && pane.canvas && pane.canvas.ownerDocument && pane.canvas.ownerDocument.defaultView) ||
          window;
        this._hookWindow(targetWin);
        targetWin.dispatchEvent(new targetWin.Event('resize'));
        if (pane && pane.canvas) {
          const r = pane.rect;
          const cx = Math.round(r.left + r.width * 0.5);
          const cy = Math.round(r.top + r.height * 0.5);
          const ME = targetWin.MouseEvent || MouseEvent;
          pane.canvas.dispatchEvent(new ME('mousemove', { bubbles: true, clientX: cx, clientY: cy }));
          setTimeout(() => {
            try {
              pane.canvas.dispatchEvent(
                new ME('mousemove', { bubbles: true, clientX: cx + 3, clientY: cy + 3 })
              );
            } catch (_) {}
          }, 110);
        }
      } catch (_) {}
    }

    install() {
      if (this.installed) return;
      this.installed = true;
      if (typeof window !== 'undefined') this._hookWindow(window);
      this._getAccessibleDocs();
    }

    _observeText(ctx, canvas, text, x, y) {
      if (typeof text !== 'string' || text.length === 0 || text.length > 24) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 20 || rect.height < 16) return;

      // Convert canvas drawing coordinates into CSS coordinates using current transform + DPR
      let tx = x;
      let ty = y;
      try {
        const m = ctx.getTransform ? ctx.getTransform() : null;
        const scaleX = canvas.width > 0 ? rect.width / canvas.width : 1;
        const scaleY = canvas.height > 0 ? rect.height / canvas.height : 1;
        if (m) {
          const devX = m.a * x + m.c * y + m.e;
          const devY = m.b * x + m.d * y + m.f;
          tx = devX * scaleX;
          ty = devY * scaleY;
        } else {
          tx = x * scaleX;
          ty = y * scaleY;
        }
      } catch (_) {}

      const now = Date.now();

      // Helper: append into current paint batch; if >80ms elapsed since last draw on this axis,
      // collect into `pending` and ONLY promote to `samples` once `minRotate` labels arrive in a burst
      // (prevents 1-2 crosshair hover price pills from wiping out all 15 price-axis ticks!).
      const pushBatchSample = (map, item, minRotate) => {
        let state = map.get(canvas);
        if (!state) {
          state = { samples: [], pending: [], lastTs: 0 };
          map.set(canvas, state);
        }
        if (state.lastTs > 0 && now - state.lastTs > 80) {
          state.pending = [item];
          // Bootstrap immediately if we have no full sample set yet
          if (state.samples.length === 0) state.samples = [item];
        } else if (state.pending.length > 0) {
          state.pending.push(item);
          const threshold = state.samples.length >= minRotate ? minRotate : Math.min(2, minRotate);
          if (state.pending.length >= threshold) {
            state.samples = state.pending;
            state.pending = [];
          }
        } else {
          if (state.samples.length > 60) state.samples.shift();
          state.samples.push(item);
        }
        state.lastTs = now;
      };

      // Heuristic 1: Vertical price-axis strip (narrow width 24..220px, tall height > 100px)
      if (rect.width >= 24 && rect.width <= 220 && rect.height >= 100) {
        const price = parseAxisPrice(text);
        if (price !== null) {
          pushBatchSample(this.priceSamplesByCanvas, { y: ty, price, ts: now, canvasRect: rect }, 4);
          this.observedCanvases.add(canvas);
        }
        return;
      }

      // Heuristic 2: Horizontal time-axis strip (wide width > 200px, short height 14..70px)
      if (rect.width >= 200 && rect.height >= 14 && rect.height <= 70) {
        const cleaned = text.trim();
        if (parseTimeTickLabel(cleaned)) {
          pushBatchSample(this.timeSamplesByCanvas, { x: tx, text: cleaned, ts: now, canvasRect: rect }, 2);
          this.observedCanvases.add(canvas);
        }
      }
    }

    /**
     * Find the primary TradingView chart pane canvas across current doc and same-origin iframes.
     */
    findChartPane() {
      const now = Date.now();
      if (
        this.mainCanvas &&
        this.mainCanvas.isConnected &&
        now - this.lastCanvasScanTs < 1500
      ) {
        const r = this.mainCanvas.getBoundingClientRect();
        if (r.width > 260 && r.height > 160) return { canvas: this.mainCanvas, rect: r };
      }
      this.lastCanvasScanTs = now;

      const docs = this._getAccessibleDocs();

      // Priority 1: TradingView's explicit pane canvas selector in any accessible doc/iframe
      for (let d = 0; d < docs.length; d++) {
        const doc = docs[d];
        const tvExplicit = doc.querySelector(
          '.chart-gui-wrapper canvas, .chart-markup-table td:first-child canvas, canvas[data-name="pane-top-canvas"]'
        );
        if (tvExplicit && !tvExplicit.dataset.vestNqOverlay) {
          const r = tvExplicit.getBoundingClientRect();
          if (r.width > 260 && r.height > 160) {
            this.mainCanvas = tvExplicit;
            return { canvas: tvExplicit, rect: r };
          }
        }
      }

      // Priority 2: Largest visible non-overlay canvas across all accessible docs/iframes
      let best = null;
      let bestArea = 0;
      for (let d = 0; d < docs.length; d++) {
        const canvases = docs[d].querySelectorAll('canvas');
        for (let i = 0; i < canvases.length; i++) {
          const c = canvases[i];
          if (c.dataset && c.dataset.vestNqOverlay) continue;
          const r = c.getBoundingClientRect();
          if (r.width < 260 || r.height < 160) continue;
          const area = r.width * r.height;
          if (area > bestArea) {
            bestArea = area;
            best = { canvas: c, rect: r };
          }
        }
      }
      this.mainCanvas = best ? best.canvas : null;
      return best;
    }

    /**
     * Compute the active coordinate projector combining TV API (if present) + observed axis ticks.
     */
    getProjector(candles, chartApi = null, timeframeSec = 60) {
      const pane = this.findChartPane();
      if (!pane) return null;

      const paneRect = pane.rect;
      const now = Date.now();

      // Determine expected price range from candles for outlier filtering
      let expectedRange = null;
      if (candles && candles.length > 0) {
        let min = Infinity;
        let max = -Infinity;
        const start = Math.max(0, candles.length - 250);
        for (let i = start; i < candles.length; i++) {
          if (candles[i].low < min) min = candles[i].low;
          if (candles[i].high > max) max = candles[i].high;
        }
        if (Number.isFinite(min) && Number.isFinite(max)) expectedRange = { min, max };
      }

      // Collect fresh price-axis samples from the axis canvas aligned with the main pane
      const priceSamples = [];
      const timeSamples = [];

      const paneDoc = pane.canvas.ownerDocument;
      for (const c of this.observedCanvases) {
        if (!c.isConnected) {
          this.observedCanvases.delete(c);
          continue;
        }
        // Only compare coordinates against axis canvases in the same document/iframe as the chart pane
        if (paneDoc && c.ownerDocument !== paneDoc) continue;
        const r = c.getBoundingClientRect();
        // Check if this canvas sits directly right (or left) of main pane with matching top edge
        const pState = this.priceSamplesByCanvas.get(c);
        const pArr = pState ? pState.samples : null;
        if (
          pArr &&
          pArr.length > 0 &&
          Math.abs(r.top - paneRect.top) < 45 &&
          r.height >= paneRect.height - 50
        ) {
          const yOffset = r.top - paneRect.top;
          for (let i = 0; i < pArr.length; i++) {
            priceSamples.push({ y: pArr[i].y + yOffset, price: pArr[i].price });
          }
        }

        // Check if this canvas sits directly below main pane with matching horizontal span
        const tState = this.timeSamplesByCanvas.get(c);
        const tArr = tState ? tState.samples : null;
        if (
          tArr &&
          tArr.length > 0 &&
          Math.abs(r.left - paneRect.left) < 55 &&
          r.width >= paneRect.width - 80
        ) {
          const xOffset = r.left - paneRect.left;
          for (let i = 0; i < tArr.length; i++) {
            timeSamples.push({ x: tArr[i].x + xOffset, text: tArr[i].text });
          }
        }
      }

      const tvProj = buildFromTVApi(chartApi, candles, paneRect.width, paneRect.height, timeframeSec);
      const axisPriceModel = fitPriceAxis(priceSamples, expectedRange);
      const axisTimeModel = tvProj?.native ? null : fitTimeAxis(timeSamples, candles, timeframeSec);

      if (axisPriceModel) this.priceModel = axisPriceModel;

      const preferAxisPrice = Boolean(axisPriceModel && axisPriceModel.inlierCount >= 4 && axisPriceModel.rmse <= 2.0);
      const priceToY =
        (preferAxisPrice && axisPriceModel.priceToY) ||
        (tvProj && tvProj.priceToY) ||
        (axisPriceModel && axisPriceModel.priceToY) ||
        (this.priceModel && this.priceModel.priceToY) ||
        null;

      // Treat timestamp-to-pixel mapping and spacing as one model. When native
      // coordinates are unavailable, only trust a label fit near the visible range.
      const lastIndex = (candles?.length || 1) - 1;
      const timeFitAgrees = axisTimeModel && (
        !tvProj?.indexToX ||
        (Math.abs(axisTimeModel.indexToX(lastIndex) - tvProj.indexToX(lastIndex)) <=
          Math.max(tvProj.barSpacing * 3, paneRect.width * 0.07) &&
          Math.abs(axisTimeModel.barSpacing - tvProj.barSpacing) <= tvProj.barSpacing * 0.25)
      );
      const currentTimeModel = (timeFitAgrees && axisTimeModel) || (tvProj?.indexToX && tvProj);
      if (currentTimeModel) this.timeModel = currentTimeModel;
      const timeModel = currentTimeModel || this.timeModel;
      const timeToX = timeModel?.timeToX;
      const indexToX = timeModel?.indexToX;
      const barSpacing = timeModel?.barSpacing || 8;

      if (!priceToY || !timeToX) {
        return {
          locked: false,
          pane,
          hasPriceAxis: Boolean(priceToY),
          hasTimeAxis: Boolean(timeToX),
          source: tvProj ? 'tv-api-partial' : 'calibrating',
        };
      }

      this.lastCalibrationTs = now;
      return {
        locked: true,
        pane,
        width: paneRect.width,
        height: paneRect.height,
        barSpacing,
        source: tvProj && tvProj.priceToY && tvProj.timeToX ? 'tv-api' : axisPriceModel ? 'axis-lock' : 'hybrid',
        priceToY,
        timeToX,
        indexToX:
          indexToX ||
          ((idx) => (candles && candles[idx] ? timeToX(candles[idx].time) : null)),
      };
    }
  }

  const exported = {
    parseAxisPrice,
    parseTimeTickLabel,
    fitPriceAxis,
    fitTimeAxis,
    buildFromTVApi,
    AxisCalibrator,
  };

  ns.AxisCalibratorLib = exported;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
