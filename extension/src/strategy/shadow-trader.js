(function (root) {
  'use strict';

  const ns = (root.VestNQ = root.VestNQ || {});
  const Config =
    ns.Config || (typeof require === 'function' ? require('../shared/config') : null);
  const TimeSessions =
    ns.TimeSessions || (typeof require === 'function' ? require('../shared/time-sessions') : null);

  const MAX_TRADES_STORED = 400;
  const MAX_LOGS_STORED = 600;

  function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
  }

  function formatEtStamp(tsSec) {
    if (!tsSec || !TimeSessions) return '--:-- ET';
    const p = TimeSessions.toNYParts(tsSec);
    return `${String(p.month).padStart(2, '0')}/${String(p.day).padStart(2, '0')} ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')} ET`;
  }

  /**
   * Vest Markets DLL day boundary rolls daily at 20:00 ET.
   */
  function getVestDllDayKey(tsSec) {
    if (!TimeSessions || !tsSec) return 'unknown';
    const p = TimeSessions.toNYParts(tsSec);
    if (p.hour >= 20) {
      const next = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
      return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`;
    }
    return p.dateKey;
  }

  function createEmptyJournal(startingBalance = 50000) {
    return {
      version: 1,
      nextTradeSeq: 1,
      startingBalance: Number(startingBalance) || 50000,
      trades: [], // newest first or chronological — we keep chronological and sort in UI
      logs: [], // chronological audit trail
      seenSignalIds: {}, // signalId -> true (prevents duplicate shadow opens on same signal)
      updatedAt: Date.now(),
    };
  }

  function appendLog(journal, level, tag, message, tsSec, tradeSeq = null) {
    const entry = {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      ts: tsSec || Math.floor(Date.now() / 1000),
      timeEt: formatEtStamp(tsSec || Math.floor(Date.now() / 1000)),
      level, // 'info' | 'open' | 'win' | 'loss' | 'warn' | 'skip'
      tag, // 'OPEN' | 'PARTIAL' | 'CLOSE' | 'SKIP' | 'SIGNAL' | 'SYSTEM'
      tradeSeq,
      message,
    };
    journal.logs.push(entry);
    if (journal.logs.length > MAX_LOGS_STORED) {
      journal.logs = journal.logs.slice(journal.logs.length - MAX_LOGS_STORED);
    }
    return entry;
  }

  function computeFees(notionalUSD, feeBps, legs = 1) {
    if (!notionalUSD || !feeBps || feeBps <= 0) return 0;
    return (notionalUSD * (feeBps / 10000)) * legs;
  }

  function roundForAsset(n, profile) {
    if (!Number.isFinite(Number(n))) return 0;
    if (Config && typeof Config.roundToTick === 'function' && profile) {
      return Config.roundToTick(Number(n), profile);
    }
    return round2(n);
  }

  /**
   * Open a new shadow trade from a confirmed strategy signal.
   */
  function openShadowTrade(journal, signal, settings, mode = 'LIVE') {
    const shadowCfg = Object.assign({}, Config.DEFAULT_SETTINGS.shadow, settings.shadow || {});
    const propCfg = Object.assign({}, Config.DEFAULT_SETTINGS.propRisk, settings.propRisk || {});
    const minScore = Config.gradeMinScore(shadowCfg.minGrade || 'A');
    const profile = Config.getAssetProfile(signal.symbol || 'NQ-PERP');

    if (profile.kind === 'spot' && signal.direction !== 'long') return { opened:false, reason:'spot-long-only' };
    if (Number.isFinite(profile.feeBps)) shadowCfg.feeBps = Math.max(profile.feeBps, shadowCfg.feeBps || 0);
    const sigKey = `${mode}:${signal.id}`;
    if (journal.seenSignalIds[sigKey]) {
      return { opened: false, reason: 'already-seen' };
    }
    journal.seenSignalIds[sigKey] = true;

    if (signal.score < minScore) {
      if (mode === 'LIVE') {
        appendLog(
          journal,
          'skip',
          'SKIP',
          `[${profile.displayName}] ${signal.direction.toUpperCase()} ${signal.grade} (${signal.score}) ${signal.shortTag} @ ${signal.entry} — Below shadow filter (${shadowCfg.minGrade})`,
          signal.time
        );
      }
      return { opened: false, reason: 'below-grade' };
    }

    const isLong = signal.direction === 'long';
    const slip = Config.resolveSlippage(shadowCfg, profile);
    const quote = signal.observedPrice ?? signal.entry;
    const fillEntry = roundForAsset(isLong ? quote + slip : quote - slip, profile);

    const rawStopPoints = Math.abs(fillEntry - signal.sl);

    if (signal.observedPrice != null) {
      const quality = Config.entryQuality(signal, fillEntry, profile, shadowCfg);
      if (!quality || quality.stale) {
        appendLog(journal, 'skip', 'SKIP', `[${profile.displayName}] ${signal.shortTag} · ${quality?.label || 'Invalid quote'} at ${fillEntry} · TP1 ${signal.tp1}, SL ${signal.sl}${quality?.r != null ? ` · ${quality.r.toFixed(2)}R to TP1${quality.afterCosts ? ' after costs' : ''}` : ''}`, signal.time);
        return { opened: false, reason: 'stale-entry' };
      }
    }

    if (!(rawStopPoints > 0)) return { opened: false, reason: 'invalid-stop' };

    const sameAsset = (trade) => (trade.assetId || Config.getAssetProfile(trade.symbol).id) === profile.id;
    const openSameMode = journal.trades.filter(
      (t) => t.mode === mode && (t.status === 'OPEN' || t.status === 'PARTIAL_TP1') &&
        (mode !== 'REPLAY' || sameAsset(t))
    );

    const scanning = mode === 'LIVE' && signal.feedSource === 'Background 5m';
    const assetOpen = openSameMode.filter(sameAsset);
    const limit = scanning ? shadowCfg.scannerPositionLimit : shadowCfg.maxConcurrentTrades || 1;
    if (openSameMode.length >= limit || (scanning && assetOpen.length)) {
      const firstOpen = assetOpen[0];
      if (
        shadowCfg.allowOppositeFlip && assetOpen.length === 1 && (scanning || openSameMode.length === 1) &&
        firstOpen.direction !== signal.direction && signal.score >= 82
      ) {
        closeTradeAtPrice(journal, firstOpen, quote, signal.time, 'FLIP', shadowCfg);
      } else {
        if (mode === 'LIVE') {
          appendLog(
            journal,
            'skip',
            'SKIP',
            `[${profile.displayName}] ${signal.direction.toUpperCase()} ${signal.grade} (${signal.score}) ${signal.shortTag} — ${scanning && assetOpen.length ? 'Market already has a shadow position' : `Max concurrent shadow trades (${limit}) already open`}`,
            signal.time
          );
        }
        return { opened: false, reason: 'max-concurrent' };
      }
    }

    const acctBase = Number(propCfg.accountSize) || Number(shadowCfg.startingBalance) || 50000;
    const riskPct = Number(propCfg.riskPerTradePct) || 0.5;
    const riskDollars = round2((acctBase * riskPct) / 100);
    const dollarsPerPoint = riskDollars / rawStopPoints;
    const notionalUSD = Math.round((riskDollars * fillEntry) / rawStopPoints);
    const entryFee = round2(computeFees(notionalUSD, shadowCfg.feeBps || 0, 1));
    const dec = profile.decimals !== undefined ? profile.decimals : 2;

    const seq = journal.nextTradeSeq++;
    const trade = {
      id: `SH_${mode}_${seq}_${signal.time}`,
      seq,
      signalId: signal.id,
      mode,
      symbol: signal.symbol || profile.displayName,
      assetId: profile.id,
      ...(profile.pillar ? { feeBps: shadowCfg.feeBps, pillar: profile.pillar, marketId: profile.marketId, kind: profile.kind } : {}),
      nqPreset: signal.nqPreset || null,
      strategyPack: signal.strategyPack || profile.strategyPack || 'indices',
      hasSMT: Boolean(signal.hasSMT),
      locationTag: signal.locationTag || '',
      decimals: dec,
      timeframeSec: signal.timeframeSec || 60,
      direction: signal.direction,
      playbookId: signal.playbookId,
      playbookName: signal.playbookName,
      shortTag: signal.shortTag,
      grade: signal.grade,
      score: signal.score,
      session: signal.session || '--',
      reasons: Array.isArray(signal.reasons) ? signal.reasons.slice() : [],
      breakdown: signal.breakdown || null,
      scaleOutMode: shadowCfg.scaleOutMode || 'partial_be',

      openedAt: signal.time,
      openedEt: formatEtStamp(signal.time),
      dllDayKey: getVestDllDayKey(signal.time),
      closedAt: null,
      closedEt: null,
      durationSec: 0,

      plannedEntry: signal.entry,
      signalTime: signal.signalTime ?? signal.time,
      feedSource: signal.feedSource || null,
      observedPrice: signal.observedPrice ?? null,
      barCursor: signal.barCursor ?? null,
      fillEntry,
      initialSl: signal.sl,
      currentSl: signal.sl,
      tp1: signal.tp1,
      tp2: signal.tp2,
      stopPoints: Number(rawStopPoints.toFixed(dec)),
      rr1: signal.rr1,
      rr2: signal.rr2,

      notionalUSD,
      riskDollars,
      dollarsPerPoint: round2(dollarsPerPoint),
      remainingFraction: 1.0,
      realizedGrossPnl: 0,
      totalFees: entryFee,
      netPnl: round2(-entryFee),
      unrealizedPnl: 0,
      unrealizedR: 0,
      rMultiple: 0,
      lastPrice: fillEntry,

      mfePoints: 0,
      maePoints: 0,
      exitPrice: null,
      exitReason: null,
      status: 'OPEN',
      notes: '',
      events: [
        {
          ts: signal.time,
          timeEt: formatEtStamp(signal.time),
          type: 'OPEN',
          text: `${signal.feedSource ? signal.feedSource + ' · ' : ''}Opened ${signal.direction.toUpperCase()} ${signal.symbol || profile.displayName} @ ${fillEntry} (Plan ${signal.entry}, Slip ${slip}) | SL ${signal.sl} (-${Number(rawStopPoints.toFixed(dec))}) | TP1 ${signal.tp1} | TP2 ${signal.tp2} | Size $${notionalUSD.toLocaleString()}`,
        },
      ],
    };

    journal.trades.push(trade);
    if (!ns.LighterVenue && !journal.experiment && !journal.comparison && journal.trades.length > MAX_TRADES_STORED) {
      journal.trades = journal.trades.slice(journal.trades.length - MAX_TRADES_STORED);
    }

    appendLog(
      journal,
      'open',
      mode === 'REPLAY' ? 'REPLAY' : 'OPEN',
      `#${seq} [${trade.symbol}] ${signal.direction.toUpperCase()} ${signal.grade} (${signal.score}) ${signal.shortTag} @ ${fillEntry} | SL ${signal.sl} | TP1 ${signal.tp1} | Risk $${riskDollars}`,
      signal.time,
      seq
    );

    journal.updatedAt = Date.now();
    return { opened: true, trade };
  }

  function closeTradeAtPrice(journal, trade, rawExitPrice, tsSec, exitReason, shadowCfg) {
    if (!trade || trade.status === 'CLOSED') return trade;
    const profile = Config.getAssetProfile(trade.symbol || 'NQ-PERP');
    const isLong = trade.direction === 'long';
    const slip =
      exitReason === 'TP1' || exitReason === 'TP2'
        ? 0
        : Config.resolveSlippage(shadowCfg, profile);
    const fillExit = roundForAsset(isLong ? rawExitPrice - slip : rawExitPrice + slip, profile);

    const ptsMove = isLong ? fillExit - trade.fillEntry : trade.fillEntry - fillExit;
    const legGross = ptsMove * trade.dollarsPerPoint * trade.remainingFraction;
    const exitFee = computeFees(trade.notionalUSD * trade.remainingFraction, trade.feeBps ?? (shadowCfg.feeBps || 0), 1);

    trade.realizedGrossPnl = round2(trade.realizedGrossPnl + legGross);
    trade.totalFees = round2(trade.totalFees + exitFee);
    trade.netPnl = round2(trade.realizedGrossPnl - trade.totalFees);
    trade.rMultiple = trade.riskDollars > 0 ? round2(trade.netPnl / trade.riskDollars) : 0;
    trade.unrealizedPnl = 0;
    trade.unrealizedR = 0;
    trade.remainingFraction = 0;
    trade.exitPrice = fillExit;
    trade.exitReason = exitReason;
    trade.status = 'CLOSED';
    trade.closedAt = tsSec;
    trade.closedEt = formatEtStamp(tsSec);
    trade.durationSec = Math.max(0, (tsSec || trade.openedAt) - trade.openedAt);
    trade.lastPrice = fillExit;

    const sign = trade.netPnl >= 0 ? '+' : '';
    const rSign = trade.rMultiple >= 0 ? '+' : '';
    trade.events.push({
      ts: tsSec,
      timeEt: formatEtStamp(tsSec),
      type: 'CLOSE',
      text: `Closed (${exitReason}) @ ${fillExit} | Net ${sign}$${trade.netPnl} (${rSign}${trade.rMultiple}R) | MFE +${trade.mfePoints} / MAE -${trade.maePoints}`,
    });

    appendLog(
      journal,
      trade.netPnl >= 0 ? 'win' : 'loss',
      'CLOSE',
      `#${trade.seq} [${trade.symbol}] ${exitReason} @ ${fillExit} | Net ${sign}$${trade.netPnl} (${rSign}${trade.rMultiple}R)`,
      tsSec,
      trade.seq
    );

    journal.updatedAt = Date.now();
    return trade;
  }

  /**
   * Process a single OHLC candle against all OPEN / PARTIAL_TP1 shadow trades of the given mode.
   * Uses strict conservative fill precedence: if a candle hits BOTH SL and TP in the same bar,
   * assumes SL was hit first (prevents optimistic backtest inflation).
   */
  function updateOpenTradesWithBar(journal, bar, settings, mode = 'LIVE', activeSymbol = null) {
    if (!bar || !journal || !journal.trades) return false;
    const shadowCfg = Object.assign({}, Config.DEFAULT_SETTINGS.shadow, settings.shadow || {});
    const activeAssetId = activeSymbol ? Config.getAssetProfile(activeSymbol).id : null;
    let mutated = false;

    for (let i = 0; i < journal.trades.length; i++) {
      const t = journal.trades[i];
      if (t.mode !== mode || t.status === 'CLOSED') continue;
      let update = bar;
      if (mode === 'LIVE') {
        const cursor = t.barCursor;
        // Legacy partials already moved their stop on the partial event's candle.
        const lastEvent = t.events?.[t.events.length - 1];
        const changedInterval = cursor && bar.timeframeSec && bar.timeframeSec !== (cursor.timeframeSec || t.timeframeSec);
        if (changedInterval) {
          // A differently sized candle can contain prices from before the last fill or stop change.
          const cutoff = Math.max(t.openedAt, cursor.observedAt || cursor.time);
          if (bar.observedAt <= cutoff) continue;
          if (bar.time <= cutoff) update = { ...bar, high: bar.close, low: bar.close };
        }
        if (cursor ? !changedInterval && bar.time < cursor.time : bar.time <= Math.max(t.openedAt, lastEvent?.ts || 0)) continue;
        if (bar.observedAt && cursor?.observedAt > bar.observedAt) continue;
        if (cursor && !changedInterval && bar.time === cursor.time) {
          if (bar.high < cursor.high || bar.low > cursor.low) continue;
          if (bar.high === cursor.high && bar.low === cursor.low && bar.close === cursor.close) continue;
          // An unchanged wick predates this observation, possibly even the fill.
          update = { ...bar, high: bar.high > cursor.high ? bar.high : bar.close,
            low: bar.low < cursor.low ? bar.low : bar.close };
        }
      } else if (bar.time <= t.openedAt) continue;
      // Only update trades belonging to the same asset when a multi-asset feed updates
      if (activeAssetId) {
        const tradeAssetId = t.assetId || Config.getAssetProfile(t.symbol || 'NQ-PERP').id;
        if (tradeAssetId !== activeAssetId) continue;
      }

      if (mode === 'LIVE') {
        t.barCursor = { time: bar.time, timeframeSec: bar.timeframeSec || t.timeframeSec, high: bar.high, low: bar.low, close: bar.close, observedAt: bar.observedAt || bar.time };
        mutated = true;
      }
      const eventTime = Math.max(t.openedAt, update.observedAt || update.time);
      const dec = t.decimals !== undefined ? t.decimals : 2;
      const isLong = t.direction === 'long';
      const favPts = Math.max(0, isLong ? update.high - t.fillEntry : t.fillEntry - update.low);
      const advPts = Math.max(0, isLong ? t.fillEntry - update.low : update.high - t.fillEntry);
      if (favPts > t.mfePoints) {
        t.mfePoints = Number(favPts.toFixed(dec));
        mutated = true;
      }
      if (advPts > t.maePoints) {
        t.maePoints = Number(advPts.toFixed(dec));
        mutated = true;
      }

      const hitSl = isLong ? update.low <= t.currentSl : update.high >= t.currentSl;
      const hitTp1 = isLong ? update.high >= t.tp1 : update.low <= t.tp1;
      const hitTp2 = isLong ? update.high >= t.tp2 : update.low <= t.tp2;

      // 1. Conservative SL priority
      if (hitSl) {
        const reason = t.status === 'PARTIAL_TP1' ? 'TP1+BE' : 'SL';
        closeTradeAtPrice(journal, t, t.currentSl, eventTime, reason, shadowCfg);
        mutated = true;
        continue;
      }

      // 2. TP1 handling depending on configured scaleOutMode
      if (t.status === 'OPEN' && hitTp1) {
        if (t.scaleOutMode === 'tp1_full') {
          closeTradeAtPrice(journal, t, t.tp1, eventTime, 'TP1', shadowCfg);
          mutated = true;
          continue;
        }
        if (t.scaleOutMode === 'partial_be') {
          const halfPts = isLong ? t.tp1 - t.fillEntry : t.fillEntry - t.tp1;
          const partialGross = halfPts * t.dollarsPerPoint * 0.5;
          const partialFee = computeFees(t.notionalUSD * 0.5, t.feeBps ?? (shadowCfg.feeBps || 0), 1);
          t.realizedGrossPnl = round2(t.realizedGrossPnl + partialGross);
          t.totalFees = round2(t.totalFees + partialFee);
          t.remainingFraction = 0.5;
          t.currentSl = t.fillEntry; // Move remaining 50% stop to Breakeven!
          t.status = 'PARTIAL_TP1';
          t.events.push({
            ts: eventTime,
            timeEt: formatEtStamp(eventTime),
            type: 'PARTIAL',
            text: `TP1 hit @ ${t.tp1} (+${round2(halfPts)}pt) — Scaled 50% (+$${round2(partialGross - partialFee)}), SL moved to BE (${t.fillEntry})`,
          });
          appendLog(
            journal,
            'win',
            'PARTIAL',
            `#${t.seq} TP1 @ ${t.tp1} — Took 50% (+$${round2(partialGross - partialFee)}), SL -> BE ${t.fillEntry}`,
            eventTime,
            t.seq
          );
          mutated = true;
        }
      }

      // 3. TP2 full close (both partial_be runner and tp2_full)
      if (t.status !== 'CLOSED' && hitTp2) {
        closeTradeAtPrice(journal, t, t.tp2, eventTime, 'TP2', shadowCfg);
        mutated = true;
        continue;
      }

      // Once TP1 traded, the bar's closing observation is known to follow its high/low.
      if (t.status === 'PARTIAL_TP1' && (isLong ? bar.close <= t.currentSl : bar.close >= t.currentSl)) {
        closeTradeAtPrice(journal, t, t.currentSl, eventTime, 'TP1+BE', shadowCfg);
        mutated = true;
        continue;
      }

      // 4. Mark-to-market live floating PnL
      const markPts = isLong ? bar.close - t.fillEntry : t.fillEntry - bar.close;
      const openGross = markPts * t.dollarsPerPoint * t.remainingFraction;
      const totalFloatNet = round2(t.realizedGrossPnl + openGross - t.totalFees);
      if (t.lastPrice !== bar.close || t.unrealizedPnl !== totalFloatNet) {
        t.lastPrice = bar.close;
        t.unrealizedPnl = totalFloatNet;
        t.unrealizedR = t.riskDollars > 0 ? round2(totalFloatNet / t.riskDollars) : 0;
        t.durationSec = Math.max(0, eventTime - t.openedAt);
        mutated = true;
      }
    }

    if (mutated) journal.updatedAt = Date.now();
    return mutated;
  }

  /**
   * Forward-only Live Shadow Processor:
   * - Updates open LIVE shadow trades across recent bars up to the latest tick.
   * - Only opens NEW LIVE shadow trades for fresh signals (within last 2 closed bars),
   *   preventing historical backlog candles from polluting live forward-test stats!
   */
  function scannerBlock(journal, signal, settings) {
    const profile = Config.getAssetProfile(signal.symbol);
    const side = signal.direction === 'long' ? 1 : -1;
    const fill = Config.roundToTick(signal.observedPrice + side * Config.resolveSlippage(settings.shadow,profile), profile);
    const risk = side * (fill - signal.sl);
    const reward = side * (signal.tp1 - fill);
    const fees = 2 * fill * Math.max(profile.feeBps || 0, settings.shadow.feeBps || 0) / 10000;
    if (signal.time - signal.signalTime - signal.timeframeSec > 120) return 'More than 120s after confirmation';
    if (Math.abs(fill - signal.entry) > 0.3 * Math.abs(signal.entry - signal.sl)) return 'Entry moved over 0.3R';
    if (!(risk > 0 && reward - fees >= risk + fees + Config.resolveSlippage(settings.shadow,profile)
        && side * (signal.tp2 - signal.tp1) > 0 && Math.min(signal.sl,signal.tp1,signal.tp2) > 0)) return 'Insufficient net reward or invalid targets';

    const day = getVestDllDayKey(signal.time);
    const {accountSize,riskPerTradePct,dailyLossLimitPct,maxDrawdownPct} = settings.propRisk;
    let daily = 0, total = 0, committed = 0, cryptoSide = 0;
    const losses = [];
    for (const trade of journal.trades) {
      if (trade.mode !== 'LIVE') continue;
      if (trade.status !== 'CLOSED') {
        committed += trade.riskDollars;
        if (trade.direction === signal.direction && Config.getAssetProfile(trade.symbol).marketClass === 'crypto') cryptoSide++;
      } else if (trade.guarded) {
        total += trade.netPnl;
        if (getVestDllDayKey(trade.closedAt) === day) daily += trade.netPnl;
        if (trade.closedAt > signal.time - 3600 && trade.netPnl < -1) losses.push(trade);
      }
    }
    if (profile.marketClass === 'crypto' && cryptoSide >= 2) return 'Two crypto positions already open in this direction';
    if (losses.length >= 3) return 'Three losses in the last hour';
    const exposure = committed + accountSize * riskPerTradePct / 100;
    if (exposure - daily > accountSize * dailyLossLimitPct / 100) return 'Daily risk budget exhausted';
    if (exposure - total > accountSize * maxDrawdownPct / 100) return 'Static drawdown budget exhausted';
    return null;
  }

  // Evaluate both sides of the same setup. Their mean is the expected result
  // of a fair random direction, without sampling noise or independent slot limits.
  function openOpposite(book, signal, trade, settings) {
    const profile = Config.getAssetProfile(signal.symbol);
    if (profile.kind === 'spot') return;
    const reflect = price => Config.roundToTick(2 * signal.observedPrice - price, profile);
    const mirror = {...signal, direction: signal.direction === 'long' ? 'short' : 'long',
      sl:reflect(signal.sl), tp1:reflect(signal.tp1), tp2:reflect(signal.tp2)};
    if (Math.min(mirror.sl,mirror.tp1,mirror.tp2) <= 0) return;
    const isolated = createEmptyJournal(book.startingBalance);
    const result = openShadowTrade(isolated,mirror,settings);
    if (!result.opened) return;
    result.trade.pairId = trade.id;
    book.trades.push(result.trade);
  }

  function directionBenchmark(journal, symbol = 'ALL') {
    const mirrors = new Map();
    for (const t of journal.experiment?.opposite.trades || []) {
      if (t.status === 'CLOSED') mirrors.set(t.pairId, t.rMultiple);
    }
    let count = 0, actual = 0, coin = 0;
    for (const t of journal.trades) {
      if (!t.guarded || t.status !== 'CLOSED' || !mirrors.has(t.id)) continue;
      if (symbol !== 'ALL' && symbol !== t.assetId && symbol !== t.symbol) continue;
      actual += t.rMultiple;
      coin += (t.rMultiple + mirrors.get(t.id)) / 2;
      count++;
    }
    return count ? {count, actual:actual/count, coin:coin/count} : {count:0};
  }

  function processScanner(journal, analysis, bars, settings) {
    if (!analysis?.ready || !bars || bars.length < 30) return {changed:false};
    const cap = Number(settings.shadow.riskCapPct) || 0.1;
    const propRisk = {...settings.propRisk,riskPerTradePct:Math.min(settings.propRisk.riskPerTradePct,cap)};
    const paper = {...settings,propRisk};
    const first = !journal.experiment;
    journal.experiment ||= {since:analysis.observedAt ?? Math.floor(Date.now()/1000),
      original:{...createEmptyJournal(journal.startingBalance),comparison:true},
      opposite:createEmptyJournal(journal.startingBalance)};
    const {original,opposite} = journal.experiment;
    const baseline = processLiveUpdate(original,analysis,bars,paper);
    const mirrors = processLiveUpdate(opposite,{...analysis,signals:[]},bars,paper);
    const revised = processLiveUpdate(journal,{...analysis,signals:analysis.strictSignals ?? analysis.signals},bars,paper,true);
    return {changed:first || baseline.changed || mirrors.changed || revised.changed};
  }

  function processLiveUpdate(journal, analysis, candles, settings, guarded = false) {
    if (!journal || !analysis || !analysis.ready || !candles || candles.length < 30) {
      return { changed: false };
    }
    const shadowCfg = Object.assign({}, Config.DEFAULT_SETTINGS.shadow, settings.shadow || {});
    let changed = false;

    // 1. Update any existing open LIVE shadow trades for THIS symbol using recent bars
    const curSymbol = analysis.symbol || 'NQ-PERP';
    const curAssetId = Config.getAssetProfile(curSymbol).id;
    const openLive = journal.trades.filter((t) => {
      if (t.mode !== 'LIVE' || t.status === 'CLOSED') return false;
      const tid = t.assetId || Config.getAssetProfile(t.symbol || 'NQ-PERP').id;
      return tid === curAssetId;
    });
    const latest = candles[candles.length - 1];
    const timeframeSec = analysis.timeframeSec || 60;
    const observedAt = analysis.observedAt ?? Math.floor(Date.now() / 1000);
    if (openLive.length) {
      const earliest = Math.min(...openLive.map((trade) => trade.barCursor?.time ?? trade.openedAt));
      for (const bar of candles) {
        if (bar.time + timeframeSec <= earliest) continue;
        const observation = { ...bar, timeframeSec, observedAt: bar === latest ? observedAt : bar.time + timeframeSec - 1 };
        if (updateOpenTradesWithBar(journal, observation, settings, 'LIVE', curSymbol)) changed = true;
      }
    }
    // A delayed historical snapshot cannot supply a current forward fill.
    if (observedAt < latest.time || observedAt >= latest.time + timeframeSec) return { changed };

    // 2. If shadow auto-trading is enabled, check fresh newly-closed signals (last 2 closed bars)
    const selectedPreset = Config.getNqPreset(settings.nqPreset).id;
    const isNq = curAssetId === 'NQ';
    const matchingPreset = !isNq || (analysis.nqPreset || 'custom') === selectedPreset;
    const presetSince = isNq ? Number(settings.nqPresetSince) || 0 : 0;
    if (shadowCfg.enabled && matchingPreset && Array.isArray(analysis.signals)) {
      const recentlyClosed = candles.slice(-3, -1).map((bar) => bar.time);
      for (let i = 0; i < analysis.signals.length; i++) {
        const sig = analysis.signals[i];
        const confirmedAt = sig.time + timeframeSec;
        if (recentlyClosed.includes(sig.time) && confirmedAt <= observedAt && confirmedAt > presetSince) {
          const enriched = Object.assign({}, sig, {
            feedSource: analysis.feedSource, signalTime: sig.time, time: observedAt, observedPrice: latest.close,
            barCursor: { time: latest.time, timeframeSec, observedAt, high: latest.high, low: latest.low, close: latest.close },
            symbol: curSymbol,
            nqPreset: isNq ? selectedPreset : null,
            timeframeSec,
          });
          if (guarded && !journal.seenSignalIds['LIVE:' + sig.id]) {
            const reason = scannerBlock(journal,enriched,settings);
            if (reason) {
              journal.seenSignalIds['LIVE:' + sig.id] = true;
              appendLog(journal,'skip','SKIP','[' + curSymbol + '] ' + reason,observedAt);
              changed = true;
              continue;
            }
          }
          const res = openShadowTrade(journal, enriched, settings, 'LIVE');
          if (guarded && res.opened) {
            res.trade.guarded = true;
            if (journal.experiment) openOpposite(journal.experiment.opposite,enriched,res.trade,settings);
          }
          if (res.reason !== 'already-seen') changed = true;
        }
      }
    }

    return { changed };
  }

  function updatePresetJournals(journal, analysis, bars, settings) {
    if (Config.getAssetProfile(analysis.symbol).id !== 'NQ' || !analysis.presetSignals) return false;
    let changed = false;
    for (const preset of Config.NQ_PRESETS.filter((item) => item.playbook)) {
      const signals = analysis.presetSignals[preset.id];
      if (!Array.isArray(signals)) continue;
      const key = `${analysis.timeframeSec}:${preset.id}`;
      journal.presetJournals ||= {};
      if (!journal.presetJournals[key]) {
        if (!settings.shadow.enabled) continue;
        journal.presetJournals[key] = createEmptyJournal(journal.startingBalance);
        changed = true;
      }
      const book = journal.presetJournals[key];
      const result = processLiveUpdate(book, { ...analysis, nqPreset: preset.id, signals }, bars,
        { ...settings, nqPreset: preset.id, nqPresetSince: 0 });
      if (result.changed) changed = true;
    }
    return changed;
  }

  /**
   * Run a realistic bar-by-bar Session Replay Audit over loaded chart candles (tagged mode='REPLAY')
   * so traders can inspect exact Shadow Trader execution, journal metrics, and MFE/MAE even on weekends!
   */
  function runSessionReplay(journal, analysis, candles, settings) {
    if (!journal || !analysis || !analysis.ready || !candles || candles.length < 30) {
      return { openedCount: 0 };
    }

    const curSymbol = analysis.symbol || 'NQ-PERP';
    const curAssetId = Config.getAssetProfile(curSymbol).id;

    // Clear previous REPLAY trades for THIS asset while preserving LIVE trades & other assets' replays!
    journal.trades = journal.trades.filter((t) => {
      if (t.mode !== 'REPLAY') return true;
      const tid = t.assetId || Config.getAssetProfile(t.symbol || '').id;
      return tid !== curAssetId;
    });
    for (const k of Object.keys(journal.seenSignalIds)) {
      if (k.startsWith(`REPLAY:${curAssetId}_`) || k.startsWith('REPLAY:sig_')) {
        delete journal.seenSignalIds[k];
      }
    }

    const signalsByBar = new Map();
    for (const sig of analysis.signals || []) {
      signalsByBar.set(sig.index, sig);
    }

    let openedCount = 0;
    for (let i = 0; i < candles.length; i++) {
      const bar = candles[i];
      updateOpenTradesWithBar(journal, bar, settings, 'REPLAY', curSymbol);

      const sig = signalsByBar.get(i);
      if (sig) {
        const enriched = Object.assign({}, sig, {
          symbol: curSymbol,
          nqPreset: analysis.nqPreset || null,
          timeframeSec: analysis.timeframeSec || 60,
        });
        const res = openShadowTrade(journal, enriched, settings, 'REPLAY');
        if (res.opened) openedCount++;
      }
    }

    appendLog(
      journal,
      'info',
      'SYSTEM',
      `Session Replay audited ${candles.length} bars on ${analysis.symbol} (${Math.round((analysis.timeframeSec || 60) / 60)}m) — ${openedCount} shadow trades simulated`,
      candles[candles.length - 1].time
    );

    journal.updatedAt = Date.now();
    return { openedCount };
  }

  /**
   * Compute full Prop-Firm Performance Analytics (Win Rate, Profit Factor, Expectancy,
   * Equity Curve, Worst Daily Loss vs Vest DLL, Max Static Drawdown vs Vest Floor,
   * MFE/MAE averages, and Breakdown by Playbook, Grade, and NY Session).
   */
  function computeJournalStats(journal, settings, modeFilter = 'ALL', symbolFilter = 'ALL') {
    const propCfg = Object.assign({}, Config.DEFAULT_SETTINGS.propRisk, (settings && settings.propRisk) || {});
    const startBal = Number(propCfg.accountSize) || (journal && journal.startingBalance) || 50000;
    const dllDollars = (startBal * (propCfg.dailyLossLimitPct || 3.0)) / 100;
    const maxDdDollars = (startBal * (propCfg.maxDrawdownPct || 6.0)) / 100;

    const allTrades = (journal && Array.isArray(journal.trades) ? journal.trades : []).filter((t) => {
      if (modeFilter !== 'ALL' && t.mode !== modeFilter) return false;
      if (symbolFilter !== 'ALL') {
        const aid = t.assetId || Config.getAssetProfile(t.symbol || '').id;
        if (aid !== symbolFilter && t.symbol !== symbolFilter) return false;
      }
      return true;
    });

    const openTrades = allTrades.filter((t) => t.status !== 'CLOSED');
    const closedTrades = allTrades
      .filter((t) => t.status === 'CLOSED')
      .sort((a, b) => (a.closedAt || a.openedAt) - (b.closedAt || b.openedAt));

    let equity = startBal;
    let peakEquity = startBal;
    let maxDrawdownFromStart = 0; // Vest Static Drawdown (floor below starting balance!)
    let maxPeakToTroughDd = 0;

    let wins = 0;
    let losses = 0;
    let breakevens = 0;
    let grossWins = 0;
    let grossLosses = 0;
    let totalNetPnl = 0;
    let totalR = 0;
    let totalFees = 0;
    let mfeSum = 0;
    let maeSum = 0;
    let curStreak = 0;
    let bestWinStreak = 0;
    let worstLossStreak = 0;

    const dailyPnlMap = new Map(); // dllDayKey -> netPnl
    const equityCurve = [{ idx: 0, ts: null, equity: round2(startBal), pnl: 0, label: 'Start' }];

    const byPlaybook = {};
    const byGrade = {};
    const bySession = {};
    const bySymbol = {};
    const byConfluence = {};
    const byPreset = {};

    const addGroup = (map, key, trade) => {
      if (!map[key]) {
        map[key] = { key, count: 0, wins: 0, losses: 0, netPnl: 0, grossWin: 0, grossLoss: 0, totalR: 0 };
      }
      const g = map[key];
      g.count++;
      g.netPnl = round2(g.netPnl + trade.netPnl);
      g.totalR = round2(g.totalR + trade.rMultiple);
      if (trade.netPnl > 1) {
        g.wins++;
        g.grossWin += trade.netPnl;
      } else if (trade.netPnl < -1) {
        g.losses++;
        g.grossLoss += Math.abs(trade.netPnl);
      }
    };

    for (let i = 0; i < closedTrades.length; i++) {
      const t = closedTrades[i];
      totalNetPnl += t.netPnl;
      totalR += t.rMultiple;
      totalFees += t.totalFees || 0;
      mfeSum += t.mfePoints || 0;
      maeSum += t.maePoints || 0;

      if (t.netPnl > 1) {
        wins++;
        grossWins += t.netPnl;
        curStreak = curStreak >= 0 ? curStreak + 1 : 1;
        if (curStreak > bestWinStreak) bestWinStreak = curStreak;
      } else if (t.netPnl < -1) {
        losses++;
        grossLosses += Math.abs(t.netPnl);
        curStreak = curStreak <= 0 ? curStreak - 1 : -1;
        if (Math.abs(curStreak) > worstLossStreak) worstLossStreak = Math.abs(curStreak);
      } else {
        breakevens++;
      }

      equity += t.netPnl;
      if (equity > peakEquity) peakEquity = equity;
      const ddFromStart = Math.max(0, startBal - equity);
      const ddFromPeak = Math.max(0, peakEquity - equity);
      if (ddFromStart > maxDrawdownFromStart) maxDrawdownFromStart = ddFromStart;
      if (ddFromPeak > maxPeakToTroughDd) maxPeakToTroughDd = ddFromPeak;

      const dayKey = t.dllDayKey || 'unknown';
      dailyPnlMap.set(dayKey, round2((dailyPnlMap.get(dayKey) || 0) + t.netPnl));

      equityCurve.push({
        idx: i + 1,
        ts: t.closedAt || t.openedAt,
        equity: round2(equity),
        pnl: t.netPnl,
        r: t.rMultiple,
        label: `#${t.seq} ${t.shortTag}`,
      });

      addGroup(byPlaybook, t.playbookName || t.shortTag, t);
      addGroup(byGrade, t.grade || '?', t);
      addGroup(bySession, t.session || 'OFF', t);
      addGroup(bySymbol, t.symbol || t.assetId || 'NQ-PERP', t);
      addGroup(byConfluence, t.hasSMT ? '⚡ SMT Confirmed' : 'Standard Setup', t);
      if ((t.assetId || Config.getAssetProfile(t.symbol).id) === 'NQ') {
        addGroup(byPreset, t.nqPreset ? Config.getNqPreset(t.nqPreset).label : 'Earlier NQ trades', t);
      }
    }

    const floatingPnl = round2(openTrades.reduce((acc, t) => acc + (t.unrealizedPnl || 0), 0));
    const currentEquity = round2(equity + floatingPnl);

    let worstDayLoss = 0;
    for (const val of dailyPnlMap.values()) {
      if (val < 0 && Math.abs(val) > worstDayLoss) worstDayLoss = Math.abs(val);
    }

    const closedCount = closedTrades.length;
    const winRate = closedCount > 0 ? round2((wins / closedCount) * 100) : null;
    const profitFactor =
      grossLosses > 0 ? round2(grossWins / grossLosses) : grossWins > 0 ? 99.9 : 0;
    const avgR = closedCount > 0 ? round2(totalR / closedCount) : 0;
    const avgMfe = closedCount > 0 ? round2(mfeSum / closedCount) : 0;
    const avgMae = closedCount > 0 ? round2(maeSum / closedCount) : 0;

    const finalizeGroups = (map) =>
      Object.values(map)
        .map((g) => ({
          key: g.key,
          count: g.count,
          wins: g.wins,
          losses: g.losses,
          winRate: g.count > 0 ? round2((g.wins / g.count) * 100) : 0,
          profitFactor: g.grossLoss > 0 ? round2(g.grossWin / g.grossLoss) : g.grossWin > 0 ? 99.9 : 0,
          avgR: g.count > 0 ? round2(g.totalR / g.count) : 0,
          totalR: g.totalR,
          netPnl: g.netPnl,
        }))
        .sort((a, b) => b.netPnl - a.netPnl);

    const dllBreached = worstDayLoss >= dllDollars;
    const maxDdBreached = maxDrawdownFromStart >= maxDdDollars;
    let propStatus = 'SAFE';
    if (dllBreached || maxDdBreached) propStatus = 'BREACH';
    else if (worstDayLoss >= dllDollars * 0.7 || maxDrawdownFromStart >= maxDdDollars * 0.7) {
      propStatus = 'CAUTION';
    }

    return {
      startingBalance: startBal,
      realizedEquity: round2(equity),
      currentEquity,
      floatingPnl,
      netPnl: round2(totalNetPnl),
      netPnlPct: round2((totalNetPnl / startBal) * 100),
      totalR: round2(totalR),
      avgR,
      totalFees: round2(totalFees),
      openCount: openTrades.length,
      closedCount,
      wins,
      losses,
      breakevens,
      winRate,
      profitFactor,
      avgMfe,
      avgMae,
      curStreak,
      bestWinStreak,
      worstLossStreak,
      worstDayLoss: round2(worstDayLoss),
      dllDollars: round2(dllDollars),
      maxStaticDrawdown: round2(maxDrawdownFromStart),
      maxPeakDrawdown: round2(maxPeakToTroughDd),
      maxDdDollars: round2(maxDdDollars),
      propStatus,
      equityCurve,
      byPlaybook: finalizeGroups(byPlaybook),
      byGrade: finalizeGroups(byGrade),
      bySession: finalizeGroups(bySession),
      bySymbol: finalizeGroups(bySymbol),
      byConfluence: finalizeGroups(byConfluence),
      byPreset: finalizeGroups(byPreset),
    };
  }

  function exportTradesToCSV(trades) {
    const headers = [
      'Seq',
      'Mode',
      'Symbol',
      'Timeframe',
      'OpenedET',
      'ClosedET',
      'Direction',
      'StrategyPack',
      'Playbook',
      'HasSMT',
      'Location',
      'Grade',
      'Score',
      'Session',
      'Status',
      'ExitReason',
      'FillEntry',
      'InitialSL',
      'TP1',
      'TP2',
      'ExitPrice',
      'StopPts',
      'MFE_Pts',
      'MAE_Pts',
      'NotionalUSD',
      'RiskUSD',
      'FeesUSD',
      'NetPnL_USD',
      'R_Multiple',
      'Reasons',
      'Notes',
      'NQPreset',
    ];
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [headers.join(',')];
    for (const t of trades || []) {
      rows.push(
        [
          t.seq,
          t.mode,
          t.symbol,
          `${Math.round((t.timeframeSec || 60) / 60)}m`,
          t.openedEt,
          t.closedEt || '',
          t.direction,
          t.strategyPack || '',
          t.playbookName,
          t.hasSMT ? 'YES' : 'NO',
          t.locationTag || '',
          t.grade,
          t.score,
          t.session,
          t.status,
          t.exitReason || '',
          t.fillEntry,
          t.initialSl,
          t.tp1,
          t.tp2,
          t.exitPrice ?? '',
          t.stopPoints,
          t.mfePoints,
          t.maePoints,
          t.notionalUSD,
          t.riskDollars,
          t.totalFees,
          t.status === 'CLOSED' ? t.netPnl : t.unrealizedPnl,
          t.status === 'CLOSED' ? t.rMultiple : t.unrealizedR,
          (t.reasons || []).join(' | '),
          t.notes || '',
          t.nqPreset ? Config.getNqPreset(t.nqPreset).label : '',
        ]
          .map(esc)
          .join(',')
      );
    }
    return rows.join('\n');
  }

  const exported = {
    createEmptyJournal,
    appendLog,
    openShadowTrade,
    closeTradeAtPrice,
    updateOpenTradesWithBar,
    processLiveUpdate,
    processScanner,
    directionBenchmark,
    scannerBlock,
    updatePresetJournals,
    runSessionReplay,
    computeJournalStats,
    exportTradesToCSV,
    getVestDllDayKey,
  };

  ns.ShadowTrader = exported;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
