(function (root) {
  'use strict';

  const ns = (root.VestNQ = root.VestNQ || {});
  const TimeSessions =
    ns.TimeSessions || (typeof require === 'function' ? require('../shared/time-sessions') : null);

  /**
   * Extract institutional key liquidity levels & Opening Range (ORB)
   * per trading day with zero lookahead (each level includes `availableAt` bar index).
   * Supports custom `orbStartMin` (e.g. 09:30 ET for NQ/ES/Crypto, 08:20 ET for COMEX GC).
   */
  function extractSessionLevels(candles, orbMinutes = 15, orbStartMin = 9 * 60 + 30) {
    const n = candles.length;
    if (n === 0 || !TimeSessions) {
      return { levels: [], orb: null, allOrbs: [], sessions: [] };
    }

    const dayBuckets = new Map();
    const dayOrder = [];
    const allOrbs = [];
    let currentOrb = null;

    for (let i = 0; i < n; i++) {
      const c = candles[i];
      const p = TimeSessions.toNYParts(c.time);
      const dayKey = p.tradingDayKey;
      const m = p.minuteOfDay;

      if (!dayBuckets.has(dayKey)) {
        dayBuckets.set(dayKey, {
          dayKey,
          dateKey: p.dateKey,
          dayHigh: -Infinity,
          dayLow: Infinity,
          dayHighIdx: i,
          dayLowIdx: i,
          lastIdx: i,
          asiaHigh: -Infinity,
          asiaLow: Infinity,
          asiaEndIdx: -1,
          asiaStartTime: null,
          londonHigh: -Infinity,
          londonLow: Infinity,
          londonEndIdx: -1,
          londonStartTime: null,
          preNyHigh: -Infinity,
          preNyLow: Infinity,
          preNyEndIdx: -1,
        });
        dayOrder.push(dayKey);
      }

      const b = dayBuckets.get(dayKey);
      b.lastIdx = i;
      if (c.high > b.dayHigh) {
        b.dayHigh = c.high;
        b.dayHighIdx = i;
      }
      if (c.low < b.dayLow) {
        b.dayLow = c.low;
        b.dayLowIdx = i;
      }

      // Asia Range: 18:00 - 00:00 ET
      if (m >= 18 * 60 || m === 0) {
        if (b.asiaStartTime === null) b.asiaStartTime = c.time;
        if (c.high > b.asiaHigh) b.asiaHigh = c.high;
        if (c.low < b.asiaLow) b.asiaLow = c.low;
        b.asiaEndIdx = i;
      }

      // London Session: 02:00 - 05:00 ET
      if (m >= 2 * 60 && m < 5 * 60) {
        if (b.londonStartTime === null) b.londonStartTime = c.time;
        if (c.high > b.londonHigh) b.londonHigh = c.high;
        if (c.low < b.londonLow) b.londonLow = c.low;
        b.londonEndIdx = i;
      }

      // Pre-Market: 08:00 - 09:30 ET
      if (m >= 8 * 60 && m < 9 * 60 + 30) {
        if (c.high > b.preNyHigh) b.preNyHigh = c.high;
        if (c.low < b.preNyLow) b.preNyLow = c.low;
        b.preNyEndIdx = i;
      }

      // Opening Range window (09:30 ET default, 08:20 ET for Gold/COMEX)
      const orbEndMin = orbStartMin + orbMinutes;
      if (m >= orbStartMin && m < orbEndMin) {
        if (!currentOrb || currentOrb.dateKey !== p.dateKey) {
          currentOrb = {
            dateKey: p.dateKey,
            dayKey,
            startTime: c.time,
            endTime: c.time,
            startIndex: i,
            endIndex: i,
            high: c.high,
            low: c.low,
            mid: (c.high + c.low) / 2,
            range: c.high - c.low,
            locked: false,
            lockedAt: -1,
            orbMinutes,
          };
          allOrbs.push(currentOrb);
        } else {
          if (c.high > currentOrb.high) currentOrb.high = c.high;
          if (c.low < currentOrb.low) currentOrb.low = c.low;
          currentOrb.mid = (currentOrb.high + currentOrb.low) / 2;
          currentOrb.range = currentOrb.high - currentOrb.low;
          currentOrb.endTime = c.time;
          currentOrb.endIndex = i;
        }
      } else if (currentOrb && currentOrb.dateKey === p.dateKey && !currentOrb.locked && m >= orbEndMin) {
        currentOrb.locked = true;
        currentOrb.lockedAt = i;
      }
    }

    const levels = [];
    const latestDayKey = dayOrder[dayOrder.length - 1];
    const latestDay = dayBuckets.get(latestDayKey);
    const prevDay = dayOrder.length >= 2 ? dayBuckets.get(dayOrder[dayOrder.length - 2]) : null;

    if (prevDay && Number.isFinite(prevDay.dayHigh)) {
      const avail = Math.min(n - 1, prevDay.lastIdx + 1);
      levels.push({
        id: `PDH_${prevDay.dayKey}`,
        label: 'PDH',
        type: 'BSL',
        price: prevDay.dayHigh,
        startTime: candles[prevDay.dayHighIdx].time,
        availableAt: avail,
        priority: 3,
      });
      levels.push({
        id: `PDL_${prevDay.dayKey}`,
        label: 'PDL',
        type: 'SSL',
        price: prevDay.dayLow,
        startTime: candles[prevDay.dayLowIdx].time,
        availableAt: avail,
        priority: 3,
      });
    }

    const relevantDays = dayOrder.slice(-2);
    for (const dk of relevantDays) {
      const d = dayBuckets.get(dk);
      const isCurrent = dk === latestDayKey;
      const suffix = isCurrent ? '' : ' (Prev)';

      if (d.asiaEndIdx >= 0 && Number.isFinite(d.asiaHigh)) {
        const avail = Math.min(n - 1, d.asiaEndIdx + 1);
        levels.push({
          id: `ASIA_H_${dk}`,
          label: `Asia H${suffix}`,
          type: 'BSL',
          price: d.asiaHigh,
          startTime: d.asiaStartTime || candles[d.asiaEndIdx].time,
          availableAt: avail,
          priority: isCurrent ? 2 : 1,
        });
        levels.push({
          id: `ASIA_L_${dk}`,
          label: `Asia L${suffix}`,
          type: 'SSL',
          price: d.asiaLow,
          startTime: d.asiaStartTime || candles[d.asiaEndIdx].time,
          availableAt: avail,
          priority: isCurrent ? 2 : 1,
        });
      }

      if (d.londonEndIdx >= 0 && Number.isFinite(d.londonHigh)) {
        const avail = Math.min(n - 1, d.londonEndIdx + 1);
        levels.push({
          id: `LDN_H_${dk}`,
          label: `Lon H${suffix}`,
          type: 'BSL',
          price: d.londonHigh,
          startTime: d.londonStartTime || candles[d.londonEndIdx].time,
          availableAt: avail,
          priority: isCurrent ? 3 : 1,
        });
        levels.push({
          id: `LDN_L_${dk}`,
          label: `Lon L${suffix}`,
          type: 'SSL',
          price: d.londonLow,
          startTime: d.londonStartTime || candles[d.londonEndIdx].time,
          availableAt: avail,
          priority: isCurrent ? 3 : 1,
        });
      }
    }

    const latestOrb = allOrbs.length > 0 ? allOrbs[allOrbs.length - 1] : null;
    if (latestOrb && latestOrb.locked) {
      levels.push({
        id: `ORH_${latestOrb.dateKey}`,
        label: `ORH (${orbMinutes}m)`,
        type: 'BSL',
        price: latestOrb.high,
        startTime: latestOrb.startTime,
        availableAt: latestOrb.lockedAt,
        priority: 3,
      });
      levels.push({
        id: `ORL_${latestOrb.dateKey}`,
        label: `ORL (${orbMinutes}m)`,
        type: 'SSL',
        price: latestOrb.low,
        startTime: latestOrb.startTime,
        availableAt: latestOrb.lockedAt,
        priority: 3,
      });
    }

    // Price-scale-aware deduplication (works cleanly from $20 HYPE to $90,000 BTC!)
    const uniqueLevels = [];
    for (const lvl of levels) {
      const eps = Math.max(1e-5, Math.abs(lvl.price) * 0.00003);
      const dup = uniqueLevels.find(
        (u) => u.type === lvl.type && Math.abs(u.price - lvl.price) <= eps
      );
      if (!dup) uniqueLevels.push(lvl);
      else if (lvl.priority > dup.priority) {
        dup.label = `${lvl.label}/${dup.label}`;
        dup.priority = lvl.priority;
      }
    }

    return {
      levels: uniqueLevels,
      orb: latestOrb,
      allOrbs,
      latestDay,
    };
  }

  /**
   * Detect Equal Highs (EQH) & Equal Lows (EQL) liquidity clusters using purely ATR-relative tolerance.
   */
  function detectEqualLevels(swings, atr, maxLookbackSwings = 14) {
    const pools = [];
    const toleranceAt = (idx, price) => {
      const a = atr[idx];
      if (a && a > 0) return a * 0.18;
      return Math.max(1e-5, Math.abs(price) * 0.0004);
    };

    const recentHighs = swings.highs.slice(-maxLookbackSwings);
    for (let i = 1; i < recentHighs.length; i++) {
      const cur = recentHighs[i];
      for (let j = i - 1; j >= Math.max(0, i - 5); j--) {
        const prev = recentHighs[j];
        if (cur.index - prev.index < 4) continue;
        if (Math.abs(cur.price - prev.price) <= toleranceAt(cur.index, cur.price)) {
          pools.push({
            id: `EQH_${prev.index}_${cur.index}`,
            label: 'EQH $$$',
            type: 'BSL',
            price: Math.max(cur.price, prev.price),
            startTime: prev.time,
            availableAt: cur.confirmedAt,
            priority: 2,
          });
          break;
        }
      }
    }

    const recentLows = swings.lows.slice(-maxLookbackSwings);
    for (let i = 1; i < recentLows.length; i++) {
      const cur = recentLows[i];
      for (let j = i - 1; j >= Math.max(0, i - 5); j--) {
        const prev = recentLows[j];
        if (cur.index - prev.index < 4) continue;
        if (Math.abs(cur.price - prev.price) <= toleranceAt(cur.index, cur.price)) {
          pools.push({
            id: `EQL_${prev.index}_${cur.index}`,
            label: 'EQL $$$',
            type: 'SSL',
            price: Math.min(cur.price, prev.price),
            startTime: prev.time,
            availableAt: cur.confirmedAt,
            priority: 2,
          });
          break;
        }
      }
    }

    return pools;
  }

  /**
   * Detect 3-candle institutional Fair Value Gaps (FVG / Imbalances) using purely ATR-scaled thresholds
   * so HYPE ($25-$65), GC ($2700), ETH ($3000), ES ($6000), NQ ($25000), and BTC ($65000) all work natively!
   */
  function detectFVGs(candles, atr, minAtrRatio = 0.3) {
    const fvgs = [];
    const n = candles.length;
    if (n < 3) return fvgs;

    for (let i = 2; i < n; i++) {
      const c0 = candles[i - 2];
      const c1 = candles[i - 1];
      const c2 = candles[i];
      const curAtr = atr[i - 1] || atr[i] || Math.max(1e-5, c1.close * 0.0005);
      const minGap = curAtr * minAtrRatio;

      if (c2.low > c0.high && c1.close > c1.open) {
        const gapSize = c2.low - c0.high;
        if (gapSize >= minGap) {
          fvgs.push({
            id: `FVG_BULL_${i}`,
            direction: 'bullish',
            createdAt: i,
            time: c1.time,
            endTime: c2.time,
            top: c2.low,
            bottom: c0.high,
            ce: (c2.low + c0.high) / 2,
            size: gapSize,
            sizeAtr: curAtr > 0 ? gapSize / curAtr : 1,
            mitigated: false,
            partiallyFilled: false,
            mitigatedAt: null,
          });
        }
      }

      if (c2.high < c0.low && c1.close < c1.open) {
        const gapSize = c0.low - c2.high;
        if (gapSize >= minGap) {
          fvgs.push({
            id: `FVG_BEAR_${i}`,
            direction: 'bearish',
            createdAt: i,
            time: c1.time,
            endTime: c2.time,
            top: c0.low,
            bottom: c2.high,
            ce: (c0.low + c2.high) / 2,
            size: gapSize,
            sizeAtr: curAtr > 0 ? gapSize / curAtr : 1,
            mitigated: false,
            partiallyFilled: false,
            mitigatedAt: null,
          });
        }
      }
    }

    for (let f = 0; f < fvgs.length; f++) {
      const zone = fvgs[f];
      for (let j = zone.createdAt + 1; j < n; j++) {
        const bar = candles[j];
        if (zone.direction === 'bullish') {
          if (bar.low <= zone.top) zone.partiallyFilled = true;
          if (bar.close < zone.bottom || bar.low < zone.bottom) {
            zone.mitigated = true;
            zone.mitigatedAt = j;
            break;
          }
        } else {
          if (bar.high >= zone.bottom) zone.partiallyFilled = true;
          if (bar.close > zone.top || bar.high > zone.top) {
            zone.mitigated = true;
            zone.mitigatedAt = j;
            break;
          }
        }
      }
    }

    return fvgs;
  }

  /**
   * Detect Institutional Order Blocks (last opposing candle before strong displacement).
   */
  function detectOrderBlocks(candles, atr, swings) {
    const obs = [];
    const n = candles.length;
    if (n < 10) return obs;

    for (let i = 4; i < n; i++) {
      const c = candles[i];
      const curAtr = atr[i] || Math.max(1e-5, c.close * 0.0005);
      const body = Math.abs(c.close - c.open);
      const range = c.high - c.low;
      if (range <= 0 || body < curAtr * 1.15 || body / range < 0.58) continue;

      if (c.close > c.open) {
        for (let k = i - 1; k >= Math.max(0, i - 3); k--) {
          if (candles[k].close < candles[k].open) {
            const obCandle = candles[k];
            const zone = {
              id: `OB_BULL_${k}`,
              direction: 'bullish',
              createdAt: i,
              candleIndex: k,
              time: obCandle.time,
              top: obCandle.open,
              bottom: obCandle.low,
              mid: (obCandle.open + obCandle.low) / 2,
              mitigated: false,
              mitigatedAt: null,
            };
            for (let j = i + 1; j < n; j++) {
              if (candles[j].close < zone.bottom) {
                zone.mitigated = true;
                zone.mitigatedAt = j;
                break;
              }
            }
            if (!obs.some((o) => o.candleIndex === k && o.direction === 'bullish')) {
              obs.push(zone);
            }
            break;
          }
        }
      } else {
        for (let k = i - 1; k >= Math.max(0, i - 3); k--) {
          if (candles[k].close > candles[k].open) {
            const obCandle = candles[k];
            const zone = {
              id: `OB_BEAR_${k}`,
              direction: 'bearish',
              createdAt: i,
              candleIndex: k,
              time: obCandle.time,
              top: obCandle.high,
              bottom: obCandle.open,
              mid: (obCandle.high + obCandle.open) / 2,
              mitigated: false,
              mitigatedAt: null,
            };
            for (let j = i + 1; j < n; j++) {
              if (candles[j].close > zone.top) {
                zone.mitigated = true;
                zone.mitigatedAt = j;
                break;
              }
            }
            if (!obs.some((o) => o.candleIndex === k && o.direction === 'bearish')) {
              obs.push(zone);
            }
            break;
          }
        }
      }
    }

    return obs;
  }

  /**
   * Detect Liquidity Sweeps (stop-runs above BSL / below SSL with rejection close back inside).
   */
  function detectSweepsAndMSS(candles, pools, swings, atr) {
    const sweeps = [];
    const n = candles.length;
    if (n < 10) return { sweeps };

    for (let i = 5; i < n; i++) {
      const c = candles[i];
      const curAtr = atr[i] || Math.max(1e-5, c.close * 0.0005);
      const range = c.high - c.low;
      if (range <= 0) continue;

      const activeSSL = [];
      const activeBSL = [];

      for (let p = 0; p < pools.length; p++) {
        const pool = pools[p];
        if (pool.availableAt <= i) {
          if (pool.type === 'SSL') activeSSL.push(pool);
          else activeBSL.push(pool);
        }
      }

      // Include recent confirmed swings (at least 6 bars old so we skip meaningless 2-bar micro-noise)
      for (let s = swings.lows.length - 1; s >= 0; s--) {
        const sw = swings.lows[s];
        if (sw.confirmedAt <= i && i - sw.index <= 75 && i - sw.index >= 6) {
          activeSSL.push({
            id: `SWL_${sw.index}`,
            label: 'Swing Low',
            type: 'SSL',
            price: sw.price,
            availableAt: sw.confirmedAt,
            priority: 1,
          });
          if (activeSSL.length > 10) break;
        }
      }
      for (let s = swings.highs.length - 1; s >= 0; s--) {
        const sw = swings.highs[s];
        if (sw.confirmedAt <= i && i - sw.index <= 75 && i - sw.index >= 6) {
          activeBSL.push({
            id: `SWH_${sw.index}`,
            label: 'Swing High',
            type: 'BSL',
            price: sw.price,
            availableAt: sw.confirmedAt,
            priority: 1,
          });
          if (activeBSL.length > 10) break;
        }
      }

      let bestBullPool = null;
      for (let k = 0; k < activeSSL.length; k++) {
        const pool = activeSSL[k];
        const pierce = pool.price - c.low;
        if (pierce > curAtr * 0.05 && pierce <= curAtr * 2.2 && c.close > pool.price) {
          const recentlySwept = sweeps.some(
            (sw) => sw.poolId === pool.id && i - sw.sweepIndex <= 10
          );
          if (!recentlySwept && (!bestBullPool || pool.priority > bestBullPool.priority)) {
            bestBullPool = pool;
          }
        }
      }
      if (bestBullPool) {
        const lowerWick = Math.min(c.open, c.close) - c.low;
        sweeps.push({
          direction: 'bullish',
          poolId: bestBullPool.id,
          poolLabel: bestBullPool.label,
          poolPrice: bestBullPool.price,
          poolPriority: bestBullPool.priority,
          sweepIndex: i,
          sweepTime: c.time,
          extremePrice: c.low,
          wickRatio: lowerWick / range,
        });
      }

      let bestBearPool = null;
      for (let k = 0; k < activeBSL.length; k++) {
        const pool = activeBSL[k];
        const pierce = c.high - pool.price;
        if (pierce > curAtr * 0.05 && pierce <= curAtr * 2.2 && c.close < pool.price) {
          const recentlySwept = sweeps.some(
            (sw) => sw.poolId === pool.id && i - sw.sweepIndex <= 10
          );
          if (!recentlySwept && (!bestBearPool || pool.priority > bestBearPool.priority)) {
            bestBearPool = pool;
          }
        }
      }
      if (bestBearPool) {
        const upperWick = c.high - Math.max(c.open, c.close);
        sweeps.push({
          direction: 'bearish',
          poolId: bestBearPool.id,
          poolLabel: bestBearPool.label,
          poolPrice: bestBearPool.price,
          poolPriority: bestBearPool.priority,
          sweepIndex: i,
          sweepTime: c.time,
          extremePrice: c.high,
          wickRatio: upperWick / range,
        });
      }
    }

    return { sweeps };
  }

  // Record events at the bar where they occur. The original FVG's final
  // mitigation flag includes later prices and is irrelevant to inversion.
  function findInverseFvgRetests(candles, fvgs, baseSec, lastClosed) {
    const retests = new Map();
    let waitingZone = null;
    for (const gap of fvgs) {
      const bullish = gap.direction === 'bearish';
      const edge = bullish ? gap.top : gap.bottom;
      let zone = null;
      if (candles[gap.createdAt].time - candles[gap.createdAt - 2].time !== 2 * baseSec) continue;
      for (let i = gap.createdAt + 1; i < candles.length; i++) {
        const bar = candles[i];
        if (bar.time - candles[i - 1].time !== baseSec) break;
        const outside = bullish ? bar.close > edge : bar.close < edge;
        if (!zone) {
          if (outside && i <= lastClosed) {
            zone = { top: gap.top, bottom: gap.bottom, ce: gap.ce, time: bar.time,
              createdAt: gap.createdAt, invertedAt: i, direction: bullish ? 'bullish' : 'bearish' };
          }
        } else {
          const touched = bullish ? bar.low <= edge : bar.high >= edge;
          if (touched) {
            const rejected = bullish ? bar.close > bar.open : bar.close < bar.open;
            if (outside && rejected) {
              if (!retests.has(i)) retests.set(i, []);
              retests.get(i).push(zone);
            }
            if (i <= lastClosed) break;
          }
        }
        if (zone && i === candles.length - 1 && (!waitingZone || zone.time >= waitingZone.time)) waitingZone = zone;
      }
    }
    return { retests, waitingZone };
  }

  // Process each pivot only when its right-hand confirmation bars have closed.
  function elliottImpulse(candles, swings, lastClosed, profile, settings) {
    const confirmations = new Map();
    for (const [side, list] of [['high', swings.highs], ['low', swings.lows]]) {
      for (const pivot of list) {
        const group = confirmations.get(pivot.confirmedAt) || [];
        group.push({...pivot, side});
        confirmations.set(pivot.confirmedAt, group);
      }
    }
    const pivots = [], entries = new Map(), used = new Set();
    const round = price => ns.Config.roundToTick(price, profile);
    let wave = null;
    function count() {
      for (let length = Math.min(6, pivots.length); length >= 3; length--) {
        const points = pivots.slice(-length);
        const sign = points[0].side === 'low' ? 1 : -1;
        const [a,b,c,d,e,f] = points.map(p => sign * p.price);
        const leg = b - a;
        const retrace = (b - c) / leg;
        if (!(leg > 0 && retrace >= 0.382 && retrace <= 0.786)) continue;
        if (length >= 4 && d <= b) continue;
        if (length >= 5 && !(e > b && e < d)) continue;
        if (length === 6 && (f <= d || d-c < Math.min(leg,f-e))) continue;
        const tp1 = round(sign*(c + 1.618*leg)), tp2 = round(sign*(c + 2.618*leg));
        if (Math.min(tp1,tp2) <= 0) continue;
        return {points, sign, tp1, tp2, trigger:points[1].price, stop:round(points[2].price - sign*profile.tickSize),
          key:points.slice(0,3).map(p=>p.index).join('/'), phase:length===3?'Watching W3':length===6?'Five waves complete':'W'+(length-1)+' confirmed'};
      }
      return null;
    }
    for (let i=0; i<=lastClosed; i++) {
      const bar = candles[i], group = confirmations.get(i);
      // A double pivot on one candle has no observable high/low ordering.
      if (group?.length === 1) {
        const p = group[0], prev = pivots.at(-1);
        const same = prev?.side === p.side;
        if (!same || (p.side==='high' ? p.price > prev.price : p.price < prev.price)) {
          if (same) pivots.pop();
          pivots.push(p);
          if (pivots.length > 6) pivots.shift();
          wave = count();
        }
      }
      if (!wave) continue;
      const {points,sign,trigger,key} = wave;
      const adverse = sign===1 ? bar.low : bar.high;
      const floor = points.length>=4 ? points[1].price : points[2].price;
      if (points.length<6 && sign*(adverse-floor) < 0) { wave=null; continue; }
      if (points.length!==3) continue;
      if (used.has(key)) { wave.phase='W3 breakout'; continue; }
      if (sign*(bar.close-trigger) <= 0) continue;
      used.add(key);
      wave.phase='W3 breakout';
      if (i>0 && sign*(candles[i-1].close-trigger)<=0) entries.set(i,{...wave});
    }
    const levels = [];
    if (settings.layers.fibonacci && pivots.length>=2) {
      const [a,b] = settings.elliottEnabled && wave ? wave.points : pivots.slice(-2);
      for (const ratio of [0.382,0.5,0.618,0.786]) {
        levels.push({time:b.time,price:round(b.price-(b.price-a.price)*ratio),label:'Fib '+(ratio*100).toFixed(1)+'%'});
      }
    }
    if (settings.elliottEnabled && wave?.points.length===3) {
      for (const [label,price] of [['EW trigger',wave.trigger],['EW T1',wave.tp1],['EW T2',wave.tp2]]) {
        levels.push({time:wave.points[2].time,price,label});
      }
    }
    return {entries,display:{wave:settings.elliottEnabled ? wave : null,levels}};
  }

  const exported = {
    elliottImpulse,
    extractSessionLevels,
    detectEqualLevels,
    detectFVGs,
    findInverseFvgRetests,
    detectOrderBlocks,
    detectSweepsAndMSS,
  };

  ns.Structure = exported;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
