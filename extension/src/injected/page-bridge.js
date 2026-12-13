(function (root) {
  'use strict';

  if (root.__VEST_NQ_BRIDGE_LOADED__) return;
  root.__VEST_NQ_BRIDGE_LOADED__ = true;

  const ns = (root.VestNQ = root.VestNQ || {});
  const Config = ns.Config;
  const MarketParser = ns.MarketParser;
  const SignalEngine = ns.SignalEngine;
  const AxisCalibratorLib = ns.AxisCalibratorLib;
  const CanvasOverlayRenderer = ns.CanvasOverlayRenderer;
  const TVNativeRenderer = ns.TVNativeRenderer;

  if (!Config || !MarketParser || !SignalEngine || !AxisCalibratorLib) return;

  const SOURCE = Config.MESSAGE_SOURCE;
  const isTopFrame = root === root.top;

  const calibrator = new AxisCalibratorLib.AxisCalibrator();
  calibrator.install();

  const canvasRenderer = new CanvasOverlayRenderer();
  const tvRenderer = new TVNativeRenderer();

  const state = {
    settings: Config.deepMergeSettings(Config.DEFAULT_SETTINGS, {}),
    symbol: null,
    timeframeSec: 900,
    candles: [],
    htfCandles: {}, // e.g. { '1h': [...], '4h': [...] }
    peerSymbol: null,
    peerCandles: null,
    fundingInfo: null,
    lastPeerSyncKey: '',
    analysis: null,
    chartApi: null,
    hasChartPane: false,
    hasEverCanvasLocked: false,
    lastGoodProjector: null,
    canvasFirstWaitTs: 0,
    renderSource: 'waiting',
    lastDataTs: 0,
    lastAnalyzeBarKey: '',
    lastRenderedKey: '',
    dirtyRender: true,
    lastStatusPostTs: 0,
    lastSignalAlertId: null,
    activeShadowTrade: null,
  };

  function postToContent(type, payload) {
    try {
      root.postMessage(
        {
          source: SOURCE,
          direction: 'TO_CONTENT',
          isTopFrame,
          type,
          payload,
        },
        '*'
      );
    } catch (_) {}
  }

  function detectSymbolFromPage() {
    const hints = MarketParser.parseUrlHints(root.location ? root.location.href : '');
    if (hints.symbol) return hints.symbol;

    if (state.chartApi) {
      try {
        if (typeof state.chartApi.symbol === 'function') {
          const s = state.chartApi.symbol();
          if (s) return String(s).replace(/^.*:/, '');
        }
      } catch (_) {}
    }

    // Fallback DOM title check on Vest Markets top frame
    if (isTopFrame && typeof document !== 'undefined' && document.title) {
      const m = document.title.match(/\b([A-Z0-9]{2,10}(?:[-/]USD)?[-/]PERP|NQ1!?|NDX|NAS100)\b/i);
      if (m) return m[1].toUpperCase();
    }
    return null;
  }

  function getAccessibleDocs() {
    const docs = [];
    if (typeof document !== 'undefined') docs.push(document);
    try {
      const iframes = document.querySelectorAll('iframe');
      for (let i = 0; i < iframes.length; i++) {
        try {
          const cd = iframes[i].contentDocument || (iframes[i].contentWindow && iframes[i].contentWindow.document);
          if (cd) docs.push(cd);
        } catch (_) {}
      }
    } catch (_) {}
    return docs;
  }

  function sanitizeClosedMarketCandles(candles, symbolHint) {
    if (!candles || candles.length === 0) return [];
    const profile = Config.getAssetProfile(symbolHint || state.symbol || detectSymbolFromPage() || 'NQ-PERP');
    // 24/7 crypto feeds (BTC, ETH, HYPE) are live on weekends — do NOT strip!
    if (profile && profile.is24x7) return candles;
    const minRange = profile && profile.tickSize ? profile.tickSize * 0.2 : 0.05;
    const nonFlat = candles.filter((c) => Math.abs(c.high - c.low) >= minRange || c.volume > 0);
    return candles.length - nonFlat.length >= 15 ? nonFlat : candles;
  }

  function secToHtfKey(sec) {
    if (sec < 60) return `${sec}s`;
    if (sec < 3600) return `${Math.round(sec / 60)}m`;
    if (sec < 86400) return `${Math.round(sec / 3600)}h`;
    return `${Math.round(sec / 86400)}D`;
  }

  function detectTimeframeFromChart() {
    if (state.chartApi) {
      try {
        if (typeof state.chartApi.resolution === 'function') {
          const r = state.chartApi.resolution();
          if (r) return MarketParser.intervalToSeconds(String(r));
        }
      } catch (_) {}
    }

    // Read TradingView's legend header DOM across current doc AND same-origin TradingView iframes
    const docs = getAccessibleDocs();
    for (let d = 0; d < docs.length; d++) {
      const doc = docs[d];
      try {
        const legendEls = doc.querySelectorAll(
          '[data-name="legend-source-item"], [data-name="legend-series-item"], [data-name="legend-source-title"], [class*="titleWrapper"], [class*="valuesWrapper"]'
        );
        for (let i = 0; i < legendEls.length; i++) {
          const txt = (legendEls[i].textContent || '').trim();
          const m = txt.match(/[·•\u00B7]\s*(\d+\s*[smhdSMHD]?)\s*[·•\u00B7]/);
          if (m) {
            const sec = MarketParser.intervalToSeconds(m[1].replace(/\s+/g, ''));
            if (sec >= 15 && sec <= 86400) return sec;
          }
        }
        const activeBtn = doc.querySelector(
          '[data-name="header-toolbar-intervals"] [aria-checked="true"], [data-name="header-toolbar-intervals"] [class*="isActive"]'
        );
        if (activeBtn && activeBtn.textContent) {
          const sec = MarketParser.intervalToSeconds(activeBtn.textContent.trim());
          if (sec >= 15 && sec <= 86400) return sec;
        }
      } catch (_) {}
    }
    return null;
  }

  // =========================================================================
  // 1. PASSIVE NETWORK INTERCEPTION (Read-Only Tap on Vest Fetch / XHR / WS)
  // =========================================================================
  function symbolsMatchAsset(a, b) {
    if (!a || !b) return true;
    const ua = String(a).toUpperCase();
    const ub = String(b).toUpperCase();
    if (ua === ub) return true;
    const pa = Config.getAssetProfile(ua);
    const pb = Config.getAssetProfile(ub);
    return pa.id !== 'GENERIC' && pa.id === pb.id;
  }

  function handleCapturedKlines(rawCandles, hints) {
    const urlSym = detectSymbolFromPage();
    const hintSym = hints && hints.symbol ? hints.symbol : null;
    // Ignore background fetches for unrelated sidebar watchlist symbols when we know the active trade symbol!
    if (urlSym && hintSym && !symbolsMatchAsset(urlSym, hintSym)) return;

    const detectedSym =
      urlSym && /-PERP$/i.test(urlSym)
        ? urlSym.toUpperCase()
        : hintSym || state.symbol || urlSym;

    const candles = sanitizeClosedMarketCandles(rawCandles, detectedSym);
    if (!candles || candles.length < 5) return;

    const inferredTf =
      (hints && hints.intervalSec) ||
      (ns.Indicators ? ns.Indicators.inferTimeframeSec(candles) : 60);

    // Prevent background multi-timeframe TradingView indicators (e.g. 1h/4h/1D studies)
    // from hijacking the user's active chart timeframe (e.g. 15m)! Stash them as HTF data instead.
    const chartTf = detectTimeframeFromChart();
    if (chartTf && inferredTf && Math.abs(inferredTf - chartTf) > 5) {
      if (inferredTf > chartTf && candles.length >= 20) {
        state.htfCandles[secToHtfKey(inferredTf)] = candles.slice(-300);
        if (state.candles.length >= 30) recomputeAnalysis(true);
      }
      return;
    }

    const isDifferentSymbol =
      state.symbol && detectedSym && !symbolsMatchAsset(state.symbol, detectedSym);
    const isDifferentTf = state.timeframeSec && inferredTf && state.timeframeSec !== inferredTf;

    if (candles.length >= 25 || state.candles.length === 0 || isDifferentSymbol) {
      if (isDifferentSymbol || isDifferentTf) {
        state.htfCandles = {};
        state.peerCandles = null;
        state.peerSymbol = null;
        if (isDifferentSymbol) state.fundingInfo = null;
        state.lastPeerSyncKey = '';
      }
      if (detectedSym) state.symbol = detectedSym;
      state.timeframeSec = inferredTf;
      state.candles = candles.slice(-800);
      state.lastDataTs = Date.now();
      recomputeAnalysis(true);

      postToContent('CANDLES_CAPTURED', {
        symbol: state.symbol,
        timeframeSec: state.timeframeSec,
        candles: state.candles,
        source: 'network-tap',
      });
    }
  }

  function handleWsMessage(rawData) {
    const parsed = MarketParser.parseWebSocketMessage(rawData);
    if (!parsed) return;

    const activeSym = (state.symbol || detectSymbolFromPage() || '').toUpperCase();
    const matchesActive = (sym) => symbolsMatchAsset(sym, activeSym);

    if (parsed.type === 'kline' && parsed.candle) {
      if (!matchesActive(parsed.symbol)) return;
      if (parsed.intervalSec && Math.abs(parsed.intervalSec - state.timeframeSec) > 1) return;
      if (state.candles.length === 0) return;

      state.candles = MarketParser.upsertCandle(state.candles, parsed.candle, 800);
      state.lastDataTs = Date.now();
      recomputeAnalysis(false);
      postToContent('LIVE_KLINE', {
        symbol: state.symbol,
        timeframeSec: state.timeframeSec,
        candle: parsed.candle,
      });
    } else if (parsed.type === 'trade' && parsed.trades) {
      if (!matchesActive(parsed.symbol) || state.candles.length === 0) return;
      let updated = state.candles;
      for (let i = 0; i < parsed.trades.length; i++) {
        const t = parsed.trades[i];
        updated = MarketParser.applyLiveTick(
          updated,
          t.price,
          t.size,
          t.side,
          t.time,
          state.timeframeSec,
          800
        );
      }
      state.candles = updated;
      state.lastDataTs = Date.now();
      recomputeAnalysis(false);
      postToContent('LIVE_KLINE', {
        symbol: state.symbol,
        timeframeSec: state.timeframeSec,
        candle: state.candles[state.candles.length - 1],
      });
    } else if (parsed.type === 'ticker' && parsed.tickers && state.candles.length > 0) {
      const match = parsed.tickers.find((t) => matchesActive(t.symbol));
      if (match) {
        state.candles = MarketParser.applyLiveTick(
          state.candles,
          match.price,
          0,
          'unknown',
          match.time,
          state.timeframeSec,
          800
        );
        state.lastDataTs = Date.now();
        recomputeAnalysis(false);
      }
    }
  }

  function installNetworkHooks() {
    // Wrap fetch passively
    if (typeof root.fetch === 'function' && !root.fetch.__vestNqWrapped) {
      const origFetch = root.fetch;
      const wrappedFetch = function (input, init) {
        const url = typeof input === 'string' ? input : input && input.url ? input.url : '';
        const hints = MarketParser.parseUrlHints(url);
        const promise = origFetch.apply(this, arguments);

        const isCandidate =
          hints.isKlinesEndpoint ||
          /(vestmarkets|vest\.exchange|tradingview|kline|candle|history|bars|ohlc|chart|udf)/i.test(url);

        if (isCandidate) {
          promise
            .then((res) => {
              if (!res || !res.ok) return;
              const ct = res.headers && res.headers.get ? res.headers.get('content-type') || '' : '';
              if (ct && !/json|text\/plain/i.test(ct)) return;
              const clone = res.clone();
              clone
                .json()
                .then((json) => {
                  const candles = MarketParser.parseKlinesPayload(json);
                  if (candles.length >= 10) handleCapturedKlines(candles, hints);
                })
                .catch(() => {});
            })
            .catch(() => {});
        }
        return promise;
      };
      wrappedFetch.__vestNqWrapped = true;
      root.fetch = wrappedFetch;
    }

    // Wrap XMLHttpRequest passively
    if (typeof root.XMLHttpRequest === 'function' && !root.XMLHttpRequest.prototype.__vestNqWrapped) {
      const origOpen = root.XMLHttpRequest.prototype.open;
      const origSend = root.XMLHttpRequest.prototype.send;

      root.XMLHttpRequest.prototype.open = function (method, url) {
        this.__vestNqUrl = typeof url === 'string' ? url : '';
        return origOpen.apply(this, arguments);
      };

      root.XMLHttpRequest.prototype.send = function () {
        const url = this.__vestNqUrl || '';
        const hints = MarketParser.parseUrlHints(url);
        const isCandidate =
          hints.isKlinesEndpoint ||
          /(vestmarkets|vest\.exchange|tradingview|kline|candle|history|bars|ohlc|chart|udf)/i.test(url);
        if (isCandidate) {
          this.addEventListener('load', function () {
            try {
              if (this.status >= 200 && this.status < 300 && this.responseText && this.responseText[0] && (this.responseText[0] === '[' || this.responseText[0] === '{')) {
                const json = JSON.parse(this.responseText);
                const candles = MarketParser.parseKlinesPayload(json);
                if (candles.length >= 10) handleCapturedKlines(candles, hints);
              }
            } catch (_) {}
          });
        }
        return origSend.apply(this, arguments);
      };
      root.XMLHttpRequest.prototype.__vestNqWrapped = true;
    }

    // Wrap WebSocket passively
    if (typeof root.WebSocket === 'function' && !root.WebSocket.__vestNqWrapped) {
      const OrigWS = root.WebSocket;
      const WrappedWS = function (url, protocols) {
        const ws = protocols !== undefined ? new OrigWS(url, protocols) : new OrigWS(url);
        try {
          ws.addEventListener('message', (ev) => {
            if (ev && typeof ev.data === 'string') {
              handleWsMessage(ev.data);
            }
          });
        } catch (_) {}
        return ws;
      };
      WrappedWS.prototype = OrigWS.prototype;
      WrappedWS.CONNECTING = OrigWS.CONNECTING;
      WrappedWS.OPEN = OrigWS.OPEN;
      WrappedWS.CLOSING = OrigWS.CLOSING;
      WrappedWS.CLOSED = OrigWS.CLOSED;
      WrappedWS.__vestNqWrapped = true;
      root.WebSocket = WrappedWS;
    }
  }

  // =========================================================================
  // 2. TRADINGVIEW CHARTING LIBRARY DISCOVERY
  // =========================================================================
  function extractChartApiFromWidget(widget) {
    if (!widget || typeof widget !== 'object') return null;
    try {
      if (typeof widget.activeChart === 'function') return widget.activeChart();
      if (typeof widget.chart === 'function') return widget.chart();
      if (typeof widget.createShape === 'function') return widget;
    } catch (_) {}
    return null;
  }

  function scanForTradingViewApi() {
    if (state.chartApi) return state.chartApi;

    const candidates = [
      root.tradingViewApi,
      root.tvWidget,
      root._tvWidget,
      root.tradingviewWidget,
      root.widget,
    ];

    for (let i = 0; i < candidates.length; i++) {
      const api = extractChartApiFromWidget(candidates[i]);
      if (api) {
        attachChartApi(api);
        return api;
      }
    }

    // Check accessible same-origin iframes (when running in top frame)
    if (typeof document !== 'undefined') {
      const iframes = document.querySelectorAll('iframe');
      for (let i = 0; i < iframes.length; i++) {
        try {
          const cw = iframes[i].contentWindow;
          if (!cw) continue;
          const api =
            extractChartApiFromWidget(cw.tradingViewApi) ||
            extractChartApiFromWidget(cw.tvWidget);
          if (api) {
            attachChartApi(api);
            return api;
          }
        } catch (_) {}
      }
    }

    return null;
  }

  function attachChartApi(api) {
    if (!api || state.chartApi === api) return;
    state.chartApi = api;
    tvRenderer.setChartApi(api);

    try {
      if (typeof api.onVisibleRangeChanged === 'function') {
        api.onVisibleRangeChanged().subscribe(null, () => {
          state.dirtyRender = true;
        });
      }
      if (typeof api.onIntervalChanged === 'function') {
        api.onIntervalChanged().subscribe(null, (interval) => {
          const sec = MarketParser.intervalToSeconds(String(interval));
          if (sec !== state.timeframeSec) {
            state.timeframeSec = sec;
            postToContent('REQUEST_REST_SYNC', {
              symbol: state.symbol || detectSymbolFromPage() || 'NDX-USD-PERP',
              timeframeSec: sec,
            });
          }
        });
      }
      if (typeof api.onSymbolChanged === 'function') {
        api.onSymbolChanged().subscribe(null, () => {
          const sym = detectSymbolFromPage();
          if (sym && sym !== state.symbol) {
            state.symbol = sym;
            postToContent('REQUEST_REST_SYNC', {
              symbol: sym,
              timeframeSec: state.timeframeSec,
            });
          }
        });
      }
    } catch (_) {}

    const tf = detectTimeframeFromChart();
    if (tf) state.timeframeSec = tf;
    const sym = detectSymbolFromPage();
    if (sym) state.symbol = sym;
    state.dirtyRender = true;

    // If TradingView exposes exportData(), grab the exact rendered OHLC bars directly!
    if (state.candles.length < 30 && typeof api.exportData === 'function') {
      try {
        api
          .exportData({ includeTime: true, includeSeries: true, includedStudies: [] })
          .then((exported) => {
            if (!exported || !Array.isArray(exported.data) || exported.data.length < 20) return;
            const bars = [];
            for (let i = 0; i < exported.data.length; i++) {
              const row = exported.data[i];
              if (!Array.isArray(row) || row.length < 5) continue;
              const c = MarketParser.normalizeCandle([row[0], row[1], row[2], row[3], row[4], row[5] || 0]);
              if (c) bars.push(c);
            }
            if (bars.length >= 20) {
              handleCapturedKlines(bars, {
                symbol: state.symbol || detectSymbolFromPage() || 'NQ-PERP',
                intervalSec: state.timeframeSec,
              });
            }
          })
          .catch(() => {});
      } catch (_) {}
    }
  }

  // =========================================================================
  // 3. STRATEGY RECOMPUTATION & SYNC
  // =========================================================================
  let comparisonBarKey = '';
  let comparisonSignals = null;
  function recomputeAnalysis(force) {
    if (!state.settings.enabled) {
      canvasRenderer.clear();
      tvRenderer.clear();
      return;
    }

    if (state.candles.length < 30) {
      state.analysis = SignalEngine.analyze(state.candles, state.settings, {
        symbol: state.symbol || detectSymbolFromPage() || 'NQ-PERP',
        timeframeSec: state.timeframeSec,
      });
      broadcastAnalysis();
      return;
    }

    const last = state.candles[state.candles.length - 1];
    const sym = state.symbol || detectSymbolFromPage() || 'NQ-PERP';
    const profile = Config.getAssetProfile(sym);
    const peerLen = Array.isArray(state.peerCandles) ? state.peerCandles.length : 0;
    const fundKey = state.fundingInfo && Number.isFinite(state.fundingInfo.rate) ? state.fundingInfo.rate.toFixed(6) : '';
    const barKey = `${sym}:${state.timeframeSec}:${state.candles.length}:${last.time}:${last.close.toFixed(profile.decimals)}:${last.high}:${last.low}:${peerLen}:${fundKey}`;
    if (!force && barKey === state.lastAnalyzeBarKey) return;
    state.lastAnalyzeBarKey = barKey;

    if (state.settings.onlySupportedAssets && !Config.isSupportedSymbol(sym)) {
      state.analysis = {
        ready: false,
        reason: `Supported-Markets-Only mode active (viewing ${sym})`,
        symbol: sym,
        isNQ: false,
        signals: [],
        activeSignal: null,
        pendingSignal: null,
      };
      canvasRenderer.clear();
      tvRenderer.clear();
      broadcastAnalysis();
      return;
    }

    const options = {
      symbol: sym,
      timeframeSec: state.timeframeSec,
      strictCrypto: true,
      externalHtf: state.htfCandles,
      peerCandles: state.peerCandles,
      peerSymbol: state.peerSymbol || profile.peerDisplayName,
      fundingInfo: state.fundingInfo,
    };
    state.analysis = SignalEngine.analyze(state.candles, state.settings, options);
    if (profile.id === 'NQ' && state.settings.shadow.enabled) {
      const key = `${sym}:${state.timeframeSec}:${last.time}`;
      if (force || key !== comparisonBarKey) {
        comparisonBarKey = key;
        comparisonSignals = {};
        for (const preset of Config.NQ_PRESETS.filter((item) => item.playbook)) {
          const result = !state.settings.elliottEnabled && preset.id === state.analysis.nqPreset ? state.analysis
            : SignalEngine.analyze(state.candles, { ...state.settings, elliottEnabled: false, nqPreset: preset.id }, options);
          if (result.ready && !result.nqPresetNotice) {
            comparisonSignals[preset.id] = result.signals.filter((signal) => signal.index >= state.candles.length - 3);
          }
        }
      }
      state.analysis.presetSignals = comparisonSignals;
    } else {
      comparisonBarKey = '';
      // Keep marking existing comparison positions when new entries are paused.
      if (profile.id === 'NQ') state.analysis.presetSignals = Object.fromEntries(
        Config.NQ_PRESETS.filter((item) => item.playbook).map((item) => [item.id, []]));
    }

    // Notify on brand-new confirmed signal (triggering sound alert in HUD)
    if (
      state.analysis.latestSignal &&
      state.analysis.latestSignal.id !== state.lastSignalAlertId &&
      state.analysis.latestSignal.index >= state.candles.length - 3
    ) {
      const isFreshNew = state.lastSignalAlertId !== null;
      state.lastSignalAlertId = state.analysis.latestSignal.id;
      if (isFreshNew) {
        postToContent('NEW_SIGNAL_ALERT', { signal: state.analysis.latestSignal });
      }
    }

    state.dirtyRender = true;
    broadcastAnalysis();
  }

  function broadcastAnalysis() {
    const now = Date.now();
    if (now - state.lastStatusPostTs < 250 && state.analysis && state.analysis.ready) return;
    state.lastStatusPostTs = now;

    if (!state.analysis) return;
    // Strip heavy full-length indicator arrays when messaging HUD/popup
    const compact = {
      ready: state.analysis.ready,
      reason: state.analysis.reason || null,
      symbol: state.analysis.symbol,
      assetId: state.analysis.assetId,
      nqPreset: state.analysis.nqPreset,
      nqPresetNotice: state.analysis.nqPresetNotice,
      observedAt: Math.floor(now / 1000),
      presetSignals: state.analysis.presetSignals,
      strategyPack: state.analysis.strategyPack,
      strategyPackLabel: state.analysis.strategyPackLabel,
      marketClass: state.analysis.marketClass,
      decimals: state.analysis.decimals,
      isNQ: state.analysis.isNQ,
      isSwingTf: state.analysis.isSwingTf,
      timeframeSec: state.analysis.timeframeSec,
      barCount: state.candles.length,
      lastPrice: state.analysis.lastPrice,
      lastTime: state.analysis.lastTime,
      elliott: state.analysis.elliott,
      regime: state.analysis.regime,
      context: state.analysis.context || null,
      session: state.analysis.session,
      mtf: state.analysis.mtf,
      orb: state.analysis.structure ? state.analysis.structure.orb : null,
      fvgCount: state.analysis.structure ? state.analysis.structure.fvgs.length : 0,
      latestSignal: state.analysis.latestSignal,
      activeSignal: state.analysis.activeSignal || null,
      pendingSignal: state.analysis.pendingSignal,
      recentSignals: (state.analysis.signals || []).slice(-10).reverse(),
      allSignals: state.analysis.signals || [],
      recentBars: state.candles.slice(-45),
      allCandles: state.candles.slice(-500),
      stats: state.analysis.stats,
      renderSource: state.renderSource,
      hasChartPane: state.hasChartPane,
      hasTvApi: Boolean(state.chartApi),
      lastDataTs: state.lastDataTs,
    };
    postToContent('ANALYSIS_UPDATE', compact);
  }

  // =========================================================================
  // 4. DIRECT ON-CHART RENDER LOOP (Canvas Overlay + TV Native Fallback)
  // =========================================================================
  let lastFrameTs = 0;

  function renderLoop(ts) {
    root.requestAnimationFrame(renderLoop);
    if (ts - lastFrameTs < 50) return; // Cap at ~20fps for ultra-low CPU overhead
    lastFrameTs = ts;

    if (!state.settings.enabled) {
      canvasRenderer.clear();
      return;
    }

    scanForTradingViewApi();

    const pane = calibrator.findChartPane();
    state.hasChartPane = Boolean(pane);
    if (!pane) {
      const iframeCount = typeof document !== 'undefined' ? document.querySelectorAll('iframe').length : 0;
      const nextSrc = `no-pane(if:${iframeCount})`;
      if (state.renderSource !== nextSrc) {
        state.renderSource = nextSrc;
        broadcastAnalysis();
      }
      return;
    }

    // Keep timeframe synced with TradingView's legend DOM (e.g. switching 1m -> 3m -> 5m)
    const domTf = detectTimeframeFromChart();
    if (domTf && domTf !== state.timeframeSec) {
      state.timeframeSec = domTf;
      postToContent('REQUEST_REST_SYNC', {
        symbol: state.symbol || detectSymbolFromPage() || 'NQ-PERP',
        timeframeSec: domTf,
      });
    }

    if (!state.analysis || !state.analysis.ready || state.candles.length < 30) {
      canvasRenderer.clear();
      return;
    }

    const mode = state.settings.renderMode || 'auto';
    const projector = calibrator.getProjector(state.candles, state.chartApi, state.timeframeSec);

    if (projector && !projector.locked && (!projector.hasPriceAxis || !projector.hasTimeAxis)) {
      // Closed-market / post-load injection: gently ask TradingView to paint axis ticks once
      calibrator.triggerAxisRepaint();
    }

      const prevSource = state.renderSource;

      // Determine active canvas projector: prefer fresh lock, otherwise hold last valid lock on same pane
      // so panning/mouse movement NEVER wipes the canvas overlay or drops into empty tv-native!
      let activeProj = projector && projector.locked ? projector : null;
      if (activeProj) {
        state.hasEverCanvasLocked = true;
        state.canvasFirstWaitTs = 0;
        state.lastGoodProjector = {
          projector: activeProj,
          canvas: pane.canvas,
          width: pane.rect.width,
          height: pane.rect.height,
        };
      } else if (
        state.lastGoodProjector &&
        state.lastGoodProjector.canvas === pane.canvas &&
        Math.abs(state.lastGoodProjector.width - pane.rect.width) < 6 &&
        Math.abs(state.lastGoodProjector.height - pane.rect.height) < 6
      ) {
        activeProj = state.lastGoodProjector.projector;
      }

      if (mode !== 'tv-native' && activeProj) {
        const mount = canvasRenderer.ensureMounted(pane.canvas);
        if (mount) {
          canvasRenderer.clear();
          const analysisToDraw = state.activeShadowTrade
            ? Object.assign({}, state.analysis, { activeShadowTrade: state.activeShadowTrade })
            : state.analysis;
          canvasRenderer.renderToContext(
            mount.ctx,
            mount.width,
            mount.height,
            analysisToDraw,
            state.candles,
            activeProj,
            state.settings
          );
          state.renderSource = `canvas:${activeProj.source}`;
        }
        // In auto mode when canvas is locked, clear TV shapes to avoid double-drawing
        if (mode === 'auto' && tvRenderer.managedIds.size > 0) {
          tvRenderer.clear();
        }
      } else if (
        tvRenderer.isReady() &&
        (mode === 'tv-native' ||
          (mode === 'auto' &&
            !state.hasEverCanvasLocked &&
            state.canvasFirstWaitTs > 0 &&
            Date.now() - state.canvasFirstWaitTs > 8000))
      ) {
        canvasRenderer.clear();
        tvRenderer.render(state.analysis, state.candles, state.settings);
        state.renderSource = 'tv-native';
      } else {
        if (!state.canvasFirstWaitTs) state.canvasFirstWaitTs = Date.now();
        state.renderSource = projector ? `calibrating(P:${projector.hasPriceAxis ? 'ok' : '..'} T:${projector.hasTimeAxis ? 'ok' : '..'})` : 'waiting-pane';
      }

      if (state.renderSource !== prevSource) {
        broadcastAnalysis();
      }
  }

  // =========================================================================
  // 5. MESSAGE & SPA NAVIGATION LISTENERS
  // =========================================================================
  root.addEventListener('message', (ev) => {
    const msg = ev && ev.data;
    if (!msg || msg.source !== SOURCE || msg.direction !== 'TO_PAGE') return;

    switch (msg.type) {
      case 'SET_SETTINGS': {
        const nextSettings = Config.deepMergeSettings(Config.DEFAULT_SETTINGS, msg.payload || {});
        if (Config.isNQSymbol(state.symbol) && nextSettings.nqPreset !== state.settings.nqPreset) {
          state.lastSignalAlertId = null;
        }
        state.settings = nextSettings;
        if (!state.settings.enabled) {
          canvasRenderer.clear();
          tvRenderer.clear();
        } else {
          recomputeAnalysis(true);
        }
        break;
      }
      case 'HYDRATE_CANDLES': {
        const p = msg.payload;
        if (!p || !Array.isArray(p.candles) || p.candles.length === 0) break;
        const chartTf = detectTimeframeFromChart();
        if (chartTf && p.timeframeSec && Math.abs(p.timeframeSec - chartTf) > 5) {
          if (p.timeframeSec > chartTf) {
            state.htfCandles[secToHtfKey(p.timeframeSec)] = MarketParser.deduplicateAndSort(p.candles).slice(-300);
          }
          break;
        }
        const urlSym = detectSymbolFromPage();
        const prevSym = state.symbol;
        const prevTf = state.timeframeSec;
        if (urlSym && /-PERP$/i.test(urlSym)) state.symbol = urlSym.toUpperCase();
        else if (p.symbol) state.symbol = p.symbol;
        if (p.timeframeSec) state.timeframeSec = p.timeframeSec;
        const switched =
          (prevSym && state.symbol && !symbolsMatchAsset(prevSym, state.symbol)) ||
          (prevTf && state.timeframeSec && prevTf !== state.timeframeSec);
        if (switched) {
          state.htfCandles = {};
          state.peerCandles = null;
          state.peerSymbol = null;
          state.fundingInfo = null;
          state.lastPeerSyncKey = '';
        }
        const cleaned = sanitizeClosedMarketCandles(MarketParser.deduplicateAndSort(p.candles), state.symbol);
        if (cleaned.length === 0) break;
        state.candles = cleaned.slice(-800);
        if (p.htfCandles) state.htfCandles = Object.assign({}, state.htfCandles, p.htfCandles);
        if (p.peerSymbol) state.peerSymbol = p.peerSymbol;
        if (Array.isArray(p.peerCandles) && p.peerCandles.length >= 20) {
          state.peerCandles = p.peerCandles.slice(-500);
          state.lastPeerSyncKey = `${state.symbol}:${state.timeframeSec}`;
        }
        if (p.fundingInfo !== undefined) state.fundingInfo = p.fundingInfo;
        state.lastDataTs = Date.now();
        recomputeAnalysis(true);

        const peerSyncKey = `${state.symbol}:${state.timeframeSec}`;
        if (isTopFrame && (!state.peerCandles || state.lastPeerSyncKey !== peerSyncKey)) {
          state.lastPeerSyncKey = peerSyncKey;
          postToContent('REQUEST_PEER_SYNC', {
            symbol: state.symbol || 'NQ-PERP',
            timeframeSec: state.timeframeSec,
          });
        }
        break;
      }
      case 'HYDRATE_CONTEXT': {
        const p = msg.payload;
        if (!p) break;
        if (p.symbol && state.symbol && !symbolsMatchAsset(p.symbol, state.symbol)) break;
        if (p.timeframeSec && Math.abs(p.timeframeSec - state.timeframeSec) > 1) break;
        if (p.htfCandles) state.htfCandles = Object.assign({}, state.htfCandles, p.htfCandles);
        if (p.peerSymbol) state.peerSymbol = p.peerSymbol;
        if (Array.isArray(p.peerCandles) && p.peerCandles.length >= 20) {
          state.peerCandles = p.peerCandles.slice(-500);
        }
        if (p.fundingInfo !== undefined) state.fundingInfo = p.fundingInfo;
        if (state.candles.length >= 30) recomputeAnalysis(true);
        break;
      }
      case 'HYDRATE_LIVE_KLINE': {
        const p = msg.payload;
        if (!p || !p.candle || state.candles.length === 0) break;
        if (p.timeframeSec && Math.abs(p.timeframeSec - state.timeframeSec) > 1) break;
        state.candles = MarketParser.upsertCandle(state.candles, p.candle, 800);
        state.lastDataTs = Date.now();
        recomputeAnalysis(false);
        break;
      }
      case 'SHADOW_SUMMARY_UPDATE': {
        const curSym = state.symbol || detectSymbolFromPage();
        const openList = msg.payload && Array.isArray(msg.payload.openTrades) ? msg.payload.openTrades : [];
        const match = openList.find((t) => symbolsMatchAsset(t.symbol, curSym));
        state.activeShadowTrade = match || null;
        state.dirtyRender = true;
        break;
      }
      case 'FORCE_RECALIBRATE': {
        calibrator.priceModel = null;
        calibrator.timeModel = null;
        calibrator.lastRepaintNudgeTs = 0;
        state.lastGoodProjector = null;
        tvRenderer.clear();
        state.dirtyRender = true;
        const domTf = detectTimeframeFromChart();
        if (domTf) state.timeframeSec = domTf;
        calibrator.triggerAxisRepaint();
        recomputeAnalysis(true);
        replayObservedKlinesFromPerformance().then((ok) => {
          if (!ok || state.candles.length < 30) {
            postToContent('REQUEST_REST_SYNC', {
              symbol: state.symbol || detectSymbolFromPage() || 'NQ-PERP',
              timeframeSec: state.timeframeSec,
            });
          }
        });
        break;
      }
    }
  });

  // Track SPA route changes on Next.js (next.vestmarkets.com/trade/...)
  if (isTopFrame && typeof history !== 'undefined') {
    let lastHref = root.location.href;
    const onUrlChange = () => {
      if (root.location.href === lastHref) return;
      lastHref = root.location.href;
      const sym = detectSymbolFromPage();
      if (sym && sym !== state.symbol) {
        state.symbol = sym;
        state.candles = [];
        state.htfCandles = {};
        state.peerCandles = null;
        state.peerSymbol = null;
        state.fundingInfo = null;
        state.lastPeerSyncKey = '';
        state.lastAnalyzeBarKey = '';
        state.lastGoodProjector = null;
        calibrator.priceModel = null;
        calibrator.timeModel = null;
        tvRenderer.clear();
        canvasRenderer.clear();
        postToContent('REQUEST_REST_SYNC', {
          symbol: sym,
          timeframeSec: state.timeframeSec,
        });
      }
    };
    const origPush = history.pushState;
    const origReplace = history.replaceState;
    history.pushState = function () {
      const r = origPush.apply(this, arguments);
      setTimeout(onUrlChange, 150);
      return r;
    };
    history.replaceState = function () {
      const r = origReplace.apply(this, arguments);
      setTimeout(onUrlChange, 150);
      return r;
    };
    root.addEventListener('popstate', () => setTimeout(onUrlChange, 150));
  }

  /**
   * When injected onto an already-loaded Vest Markets tab, inspect the browser's
   * Resource Timing buffer to find the EXACT klines URL Vest's chart already called,
   * and replay that exact GET request from inside Vest's own page origin!
   */
  async function replayObservedKlinesFromPerformance() {
    try {
      const entries = [];
      const wins = [root];
      try {
        const iframes = document.querySelectorAll('iframe');
        for (let i = 0; i < iframes.length; i++) {
          try {
            if (iframes[i].contentWindow) wins.push(iframes[i].contentWindow);
          } catch (_) {}
        }
      } catch (_) {}

      for (const w of wins) {
        try {
          if (w && w.performance && typeof w.performance.getEntriesByType === 'function') {
            const list = w.performance.getEntriesByType('resource') || [];
            for (let i = 0; i < list.length; i++) entries.push(list[i]);
          }
        } catch (_) {}
      }

      const klineUrls = [];
      for (let i = entries.length - 1; i >= 0; i--) {
        const name = entries[i] && entries[i].name;
        if (!name || typeof name !== 'string') continue;
        if (/\/(klines|candles|history|bars|ohlc)/i.test(name) || /klines\?/i.test(name)) {
          if (!klineUrls.includes(name)) klineUrls.push(name);
          if (klineUrls.length >= 8) break;
        }
      }

      const activeSym = (state.symbol || detectSymbolFromPage() || '').toUpperCase();
      klineUrls.sort((a, b) => {
        const aMatch = activeSym && a.toUpperCase().includes(activeSym) ? 1 : 0;
        const bMatch = activeSym && b.toUpperCase().includes(activeSym) ? 1 : 0;
        return bMatch - aMatch;
      });

      const chartTf = detectTimeframeFromChart();
      for (const url of klineUrls) {
        try {
          const hints = MarketParser.parseUrlHints(url);
          if (chartTf && hints && hints.intervalSec && Math.abs(hints.intervalSec - chartTf) > 5) {
            continue;
          }
          const res = await root.fetch(url, { method: 'GET' });
          if (!res || !res.ok) continue;
          const json = await res.json();
          const candles = sanitizeClosedMarketCandles(MarketParser.parseKlinesPayload(json));
          if (candles.length >= 25) {
            const prevLen = state.candles.length;
            handleCapturedKlines(candles, hints);
            if (state.candles.length >= 25 && (!chartTf || Math.abs(state.timeframeSec - chartTf) <= 5)) {
              return true;
            }
            void prevLen;
          }
        } catch (_) {}
      }
    } catch (_) {}
    return false;
  }

  // Boot hooks immediately at document_start
  installNetworkHooks();

  // Wait briefly after DOM ready; if no candles were captured from network yet,
  // replay exact observed klines URL from performance entries, then fall back to service-worker REST!
  const bootSync = () => {
    const sym = detectSymbolFromPage();
    if (sym) state.symbol = sym;
    const domTf = detectTimeframeFromChart();
    if (domTf) state.timeframeSec = domTf;
    postToContent('BRIDGE_READY', {
      symbol: state.symbol,
      timeframeSec: state.timeframeSec,
      isTopFrame,
    });
    // Emit immediate initial status so HUD & Popup leave STANDBY right away
    recomputeAnalysis(true);

    const delay = document.readyState === 'complete' ? 250 : 1600;
    setTimeout(async () => {
      const latestTf = detectTimeframeFromChart();
      if (latestTf) state.timeframeSec = latestTf;
      if (state.candles.length < 30) {
        const replayed = await replayObservedKlinesFromPerformance();
        if (!replayed && state.candles.length < 30) {
          postToContent('REQUEST_REST_SYNC', {
            symbol: state.symbol || detectSymbolFromPage() || 'NQ-PERP',
            timeframeSec: state.timeframeSec || 60,
          });
        }
      }
    }, delay);
  };

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', bootSync, { once: true });
    } else {
      bootSync();
    }
  }

  if (typeof root.requestAnimationFrame === 'function') {
    root.requestAnimationFrame(renderLoop);
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
