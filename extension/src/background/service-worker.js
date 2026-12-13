'use strict';

importScripts('../shared/config.js', '../shared/time-sessions.js', '../strategy/indicators.js',
  '../strategy/structure.js', '../strategy/volume-profile.js', '../strategy/cross-asset.js',
  '../strategy/signal-engine.js', '../strategy/shadow-trader.js');

const { Config, ShadowTrader } = globalThis.VestNQ;

// Manifest V3 Background Service Worker
// Handles Arc/Chrome cross-window Vest tab discovery, programmatic injection,
// CORS-safe Vest Markets public market data catch-up (/v2/exchangeInfo & /v2/klines),
// persistent Shadow Paper-Trading & Journal execution, and toolbar badge updates.

const lighterVenue = globalThis.VestNQ.LighterVenue;
const VEST_URL_PATTERNS = lighterVenue ? [lighterVenue.site + '/*'] : [
  'https://*.vestmarkets.com/*',
  'https://vestmarkets.com/*',
  'https://*.vest.exchange/*',
];

const VEST_API_BASES = [
  'https://server-prod.hz.vestmarkets.com/v2',
  'https://api-gateway.hz.vestmarkets.com/v2',
];

const NQ_CANDIDATE_SYMBOLS = ['NQ-PERP', 'NDX-USD-PERP', 'NQ-USD-PERP', 'NDX-PERP', 'NAS100-USD-PERP'];

const MAIN_WORLD_FILES = ['dist/main-bundle.js'];
const ISOLATED_WORLD_FILES = ['dist/isolated-bundle.js'];

const tabStateCache = new Map(); // tabId -> { symbol, timeframeSec, candles, analysis, lastFetchDiag, injected }
let cachedNqSymbol = null;
let cachedSettings = Config.deepMergeSettings(Config.DEFAULT_SETTINGS, {});
let cachedJournal = null;
let journalReadyPromise = null;

const SCAN_ALARM = 'shadow-background-scan';
const scanTimeframe = 300;
let scanRunning = false;
async function scanMarket(assetId, journal) {
  const profile = Config.ASSET_PROFILES[assetId];
  const symbol = profile.displayName;
  const settings = cachedSettings;
  const now = Math.floor(Date.now() / 1000);
  if (!profile.is24x7 && globalThis.VestNQ.TimeSessions.getSessionInfo(now, profile.marketClass).isWeekendClosed) return 'Market closed';
  const result = await fetchVestKlines(symbol, '5m', 500, scanTimeframe);
  const bars = result.candles;
  const last = bars[bars.length - 1];
  const fresh = () => {
    const age = Math.floor(Date.now() / 1000) - last.time;
    return age >= 0 && age < scanTimeframe;
  };
  if (bars.length < 30 || !last || !fresh()) return 'Waiting for fresh bars';
  const context = await fetchPeerAndContext(symbol, scanTimeframe);
  if (settings !== cachedSettings || !fresh()) return 'Retry next scan';
  const options = { symbol, timeframeSec: scanTimeframe, externalHtf: context.htfCandles,
    peerCandles: context.peerCandles, peerSymbol: context.peerSymbol, fundingInfo: context.fundingInfo };
  const engine = globalThis.VestNQ.SignalEngine;
  const analysis = engine.analyze(bars, settings, {...options, compareStrategies:true});
  if (!analysis.ready) return 'Waiting for context';
  analysis.observedAt = Math.floor(Date.now() / 1000);
  analysis.feedSource = 'Background 5m';
  if (assetId === 'NQ') {
    analysis.presetSignals = {};
    for (const preset of Config.NQ_PRESETS.filter(item => item.playbook)) {
      const comparison = !settings.elliottEnabled && preset.id === analysis.nqPreset ? analysis :
        engine.analyze(bars, { ...settings, elliottEnabled: false, nqPreset: preset.id }, options);
      if (comparison.ready && !comparison.nqPresetNotice) analysis.presetSignals[preset.id] = comparison.signals;
    }
  }
  const live = ShadowTrader.processScanner(journal, analysis, bars, settings);
  const comparisonChanged = ShadowTrader.updatePresetJournals(journal, analysis, bars, settings);
  if (live.changed || comparisonChanged) {
    persistJournal();
    broadcastShadowSummaryToVestTabs();
  }
  return 'Scanned';
}

async function scanBackgroundMarkets() {
  if (scanRunning) return;
  scanRunning = true;
  try {
    const journal = await ensureJournalLoaded();
    if (!cachedSettings.enabled || !cachedSettings.shadow.enabled) return;
    if (lighterVenue) {
      try { await lighterScan(journal); }
      catch (err) { await chrome.storage.local.set({vestNqScanStatus:{ts:Date.now(), results:{Feed:err.message}}}); }
      return;
    }
    const markets = Config.SUPPORTED_ASSET_IDS;
    const results = {};
    for (let i = 0; i < markets.length; i += 2) {
      await Promise.all(markets.slice(i, i + 2).map(async id => {
        if (!cachedSettings.enabled || !cachedSettings.shadow.enabled) return;
        try { results[id] = await scanMarket(id, journal); }
        catch (_) { results[id] = 'Feed unavailable'; }
      }));
    }
    chrome.storage.local.set({ vestNqScanStatus: { ts: Date.now(), results } });
  } finally {
    scanRunning = false;
  }
}

if (chrome.alarms) {
  chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === SCAN_ALARM) return scanBackgroundMarkets();
  });
  chrome.alarms.get(SCAN_ALARM).then(alarm => {
    if (!alarm) chrome.alarms.create(SCAN_ALARM, { delayInMinutes: 0.1, periodInMinutes: 1 });
  });
}

function ensureJournalLoaded() {
  if (cachedJournal) return Promise.resolve(cachedJournal);
  if (journalReadyPromise) return journalReadyPromise;
  journalReadyPromise = new Promise((resolve) => {
    chrome.storage.local.get(['vestNqSettings', 'vestNqShadowJournal', 'lighterCatalog'], (res) => {
      if (lighterVenue && res.lighterCatalog) globalThis.VestNQ.LighterCatalog.install(res.lighterCatalog.rows);
      if (res && res.vestNqSettings) {
        cachedSettings = Config.deepMergeSettings(Config.DEFAULT_SETTINGS, res.vestNqSettings);
      }
      if (res && res.vestNqShadowJournal && Array.isArray(res.vestNqShadowJournal.trades)) {
        cachedJournal = res.vestNqShadowJournal;
        let migrated = false;
        for (const trade of cachedJournal.trades) {
          if (trade.assetId !== 'GENERIC' || !trade.symbol) continue;
          const profile = Config.getAssetProfile(trade.symbol);
          if (profile.id === 'SI' || profile.id === 'SOL') {
            trade.assetId = profile.id;
            migrated = true;
          }
        }
        if (migrated) persistJournal();
      } else {
        cachedJournal = ShadowTrader.createEmptyJournal(cachedSettings.propRisk.accountSize);
      }
      resolve(cachedJournal);
    });
  });
  return journalReadyPromise;
}

function persistJournal() {
  if (!cachedJournal) return;
  chrome.storage.local.set({ vestNqShadowJournal: cachedJournal });
}

function buildShadowSummary(journal, settings) {
  if (!journal) return null;
  const liveStats = ShadowTrader.computeJournalStats(journal, settings, 'LIVE');
  const allStats = ShadowTrader.computeJournalStats(journal, settings, 'ALL');
  const openTrades = (journal.trades || []).filter((t) => t.status !== 'CLOSED');
  const openLive = openTrades.filter((t) => t.mode === 'LIVE');
  return {
    enabled: Boolean(settings.shadow && settings.shadow.enabled),
    minGrade: (settings.shadow && settings.shadow.minGrade) || 'A',
    scaleOutMode: (settings.shadow && settings.shadow.scaleOutMode) || 'partial_be',
    live: {
      closedCount: liveStats.closedCount,
      wins: liveStats.wins,
      losses: liveStats.losses,
      winRate: liveStats.winRate,
      netPnl: liveStats.netPnl,
      totalR: liveStats.totalR,
      floatingPnl: liveStats.floatingPnl,
      openCount: liveStats.openCount,
      propStatus: liveStats.propStatus,
    },
    all: {
      closedCount: allStats.closedCount,
      wins: allStats.wins,
      losses: allStats.losses,
      winRate: allStats.winRate,
      netPnl: allStats.netPnl,
      totalR: allStats.totalR,
      openCount: allStats.openCount,
    },
    activeTrade: openLive[0] || openTrades[0] || null,
    openTrades: openTrades.slice(0, 10),
  };
}

function broadcastShadowSummaryToVestTabs() {
  if (!cachedJournal) return;
  const summary = buildShadowSummary(cachedJournal, cachedSettings);
  chrome.tabs.query({ url: VEST_URL_PATTERNS }, (tabs) => {
    for (const t of tabs) {
      if (t.id) {
        broadcastToTab(t.id, { type: 'SHADOW_SUMMARY_UPDATE', payload: summary });
      }
    }
  });
}

function isVestUrl(url) {
  if (lighterVenue) return url?.startsWith(lighterVenue.site + '/');
  return typeof url === 'string' && /https?:\/\/([^/]+\.)?(vestmarkets\.com|vest\.exchange)(\/|$)/i.test(url);
}

async function findTargetVestTab(preferredTabId = null) {
  if (preferredTabId) {
    try {
      const t = await chrome.tabs.get(preferredTabId);
      if (t && isVestUrl(t.url)) return t;
    } catch (_) {}
  }

  const vestTabs = await chrome.tabs.query({ url: VEST_URL_PATTERNS });
  if (vestTabs.length > 0) {
    const activeTrade = vestTabs.find((t) => t.active && /\/trade\//i.test(t.url || ''));
    if (activeTrade) return activeTrade;
    const activeAny = vestTabs.find((t) => t.active);
    if (activeAny) return activeAny;
    const tradeAny = vestTabs.find((t) => /\/trade\//i.test(t.url || ''));
    return tradeAny || vestTabs[0];
  }

  const focused = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return focused[0] || null;
}

function secondsToInterval(sec) {
  if (sec <= 60) return '1m';
  if (sec <= 180) return '3m';
  if (sec <= 300) return '5m';
  if (sec <= 900) return '15m';
  if (sec <= 1800) return '30m';
  if (sec <= 3600) return '1h';
  if (sec <= 7200) return '2h';
  if (sec <= 14400) return '4h';
  return '1d';
}

const peerKlinesCache = new Map(); // `${peerSym}:${intervalStr}` -> { ts, symbol, candles }
const fundingCache = new Map(); // assetId -> { ts, info }

async function fetchVestFunding(symbol, profile) {
  if (!profile || profile.strategyPack !== 'crypto') return null;
  const cached = fundingCache.get(profile.id);
  if (cached && Date.now() - cached.ts < 25000) return cached.info;

  const aliases = Array.from(
    new Set([symbol, profile.displayName].concat(profile.apiAliases || []).filter(Boolean))
  ).map((s) => String(s).toUpperCase());

  const parseItem = (item) => {
    if (!item || typeof item !== 'object') return null;
    const rateRaw =
      item.oneHrFundingRate ??
      item.fundingRate ??
      item.funding_rate ??
      item.lastFundingRate ??
      item.predictedFundingRate;
    const rate = Number(rateRaw);
    const oi = Number(item.openInterest ?? item.oi ?? item.open_interest ?? NaN);
    const mark = Number(item.markPrice ?? item.mark_price ?? item.price ?? NaN);
    const index = Number(item.indexPrice ?? item.index_price ?? NaN);
    if (!Number.isFinite(rate) && !Number.isFinite(oi)) return null;
    return {
      rate: Number.isFinite(rate) ? rate : null,
      openInterest: Number.isFinite(oi) ? oi : null,
      markPrice: Number.isFinite(mark) ? mark : null,
      indexPrice: Number.isFinite(index) ? index : null,
      fetchedAt: Date.now(),
    };
  };

  for (const base of VEST_API_BASES) {
    for (const hdrs of [{}, { xrestservermm: 'restserver0' }]) {
      const res = await fetchJsonWithTimeout(`${base}/ticker/latest`, hdrs, 4500);
      if (!res.ok || !res.data) continue;
      const list = Array.isArray(res.data)
        ? res.data
        : Array.isArray(res.data.tickers)
          ? res.data.tickers
          : Array.isArray(res.data.data)
            ? res.data.data
            : null;
      if (list) {
        const found = list.find((it) => {
          const nm = String(it.symbol || it.market || it.name || '').toUpperCase();
          return aliases.includes(nm) || profile.patterns.some((re) => re.test(nm));
        });
        const info = parseItem(found);
        if (info) {
          fundingCache.set(profile.id, { ts: Date.now(), info });
          return info;
        }
      }
    }
  }
  fundingCache.set(profile.id, { ts: Date.now(), info: null });
  return null;
}

async function fetchPeerAndContext(primarySymbol, tfSec) {
  const profile = Config.getAssetProfile(primarySymbol || 'NQ-PERP');
  const intervalStr = secondsToInterval(tfSec);
  const htfCandles = {};

  // Match SignalEngine.getHTFLadder exactly (15m -> 1h/4h, 1h -> 4h/1D, 5m -> 15m/1h, etc.)
  let htfSpecs = [];
  if (tfSec <= 60) {
    htfSpecs = [
      { key: '5m', api: '5m', sec: 300, limit: 150 },
      { key: '15m', api: '15m', sec: 900, limit: 100 },
    ];
  } else if (tfSec <= 300) {
    htfSpecs = [
      { key: '15m', api: '15m', sec: 900, limit: 140 },
      { key: '1h', api: '1h', sec: 3600, limit: 120 },
    ];
  } else if (tfSec <= 900) {
    htfSpecs = [
      { key: '1h', api: '1h', sec: 3600, limit: 160 },
      { key: '4h', api: '4h', sec: 14400, limit: 120 },
    ];
  } else if (tfSec <= 1800) {
    htfSpecs = [
      { key: '2h', api: '2h', sec: 7200, limit: 140 },
      { key: '4h', api: '4h', sec: 14400, limit: 120 },
    ];
  } else if (tfSec <= 3600) {
    htfSpecs = [
      { key: '4h', api: '4h', sec: 14400, limit: 160 },
      { key: '1D', api: '1d', sec: 86400, limit: 100 },
    ];
  }

  const htfPromises = htfSpecs.map((spec) =>
    fetchVestKlines(primarySymbol, spec.api, spec.limit, spec.sec).then((r) => ({ spec, r }))
  );

  // Parallel Peer-Asset Klines fetch for live Cross-Asset SMT (NQ<->ES, BTC<->ETH, ETH/HYPE<-BTC)
  const peerSym = profile.peerDisplayName || null;
  let peerPromise = Promise.resolve(null);
  if (peerSym) {
    const cacheKey = `${peerSym}:${intervalStr}`;
    const cachedPeer = peerKlinesCache.get(cacheKey);
    if (cachedPeer && Date.now() - cachedPeer.ts < 18000 && cachedPeer.candles.length >= 25) {
      peerPromise = Promise.resolve({ symbol: cachedPeer.symbol, candles: cachedPeer.candles });
    } else {
      peerPromise = fetchVestKlines(peerSym, intervalStr, 420, tfSec).then((pr) => {
        if (pr && pr.candles && pr.candles.length >= 25) {
          peerKlinesCache.set(cacheKey, { ts: Date.now(), symbol: pr.symbol, candles: pr.candles });
          return { symbol: pr.symbol, candles: pr.candles };
        }
        return null;
      });
    }
  }

  const fundingPromise = fetchVestFunding(primarySymbol, profile);

  const [htfResults, peerRes, fundingInfo] = await Promise.all([
    Promise.all(htfPromises),
    peerPromise,
    fundingPromise,
  ]);

  for (const { spec, r } of htfResults) {
    if (r && r.candles && r.candles.length >= 20) {
      htfCandles[spec.key] = r.candles;
    }
  }

  return {
    htfCandles,
    peerSymbol: peerRes ? peerRes.symbol : peerSym,
    peerCandles: peerRes ? peerRes.candles : null,
    fundingInfo: fundingInfo || null,
  };
}

async function fetchJsonWithTimeout(url, extraHeaders = {}, timeoutMs = 6000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: Object.assign({ Accept: 'application/json' }, extraHeaders),
      signal: ctrl.signal,
    });
    if (!res.ok) return { ok: false, status: res.status, data: null };
    const data = await res.json();
    return { ok: true, status: res.status, data };
  } catch (err) {
    return { ok: false, status: err && err.name === 'AbortError' ? 'timeout' : 'net-err', data: null };
  } finally {
    clearTimeout(timer);
  }
}

const discoveredAssetSymbols = new Map(); // assetId -> apiSymbol

async function discoverVestApiSymbol(assetProfile) {
  if (!assetProfile || assetProfile.id === 'GENERIC') return null;
  if (discoveredAssetSymbols.has(assetProfile.id)) {
    return discoveredAssetSymbols.get(assetProfile.id);
  }
  for (const base of VEST_API_BASES) {
    for (const hdrs of [{}, { xrestservermm: 'restserver0' }]) {
      const res = await fetchJsonWithTimeout(`${base}/exchangeInfo`, hdrs, 5000);
      if (!res.ok || !res.data) continue;
      const info = res.data;
      const symbols = info && (info.symbols || info.data || (Array.isArray(info) ? info : null));
      if (Array.isArray(symbols)) {
        const found = symbols.find((s) => {
          const name = String(s.symbol || s.displayName || s.name || '');
          return assetProfile.patterns.some((re) => re.test(name));
        });
        if (found && (found.symbol || found.name)) {
          const sym = found.symbol || found.name;
          discoveredAssetSymbols.set(assetProfile.id, sym);
          return sym;
        }
      }
    }
  }
  return assetProfile.displayName;
}

function normalizeRawKlines(payload) {
  const arr = Array.isArray(payload)
    ? payload
    : payload && Array.isArray(payload.data)
      ? payload.data
      : payload && Array.isArray(payload.klines)
        ? payload.klines
        : null;
  if (!arr) return [];
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    const item = arr[i];
    let t, o, h, l, c, v;
    if (Array.isArray(item) && item.length >= 5) {
      t = Number(item[0]);
      o = Number(item[1]);
      h = Number(item[2]);
      l = Number(item[3]);
      c = Number(item[4]);
      v = Number(item[5] || 0);
    } else if (item && typeof item === 'object') {
      t = Number(item.time ?? item.t ?? item.openTime);
      o = Number(item.open ?? item.o);
      h = Number(item.high ?? item.h);
      l = Number(item.low ?? item.l);
      c = Number(item.close ?? item.c);
      v = Number(item.volume ?? item.v ?? 0);
    } else {
      continue;
    }
    if (!Number.isFinite(t) || !Number.isFinite(c)) continue;
    const tsSec = t > 1e11 ? Math.floor(t / 1000) : Math.floor(t);
    out.push({
      time: tsSec,
      open: o,
      high: Math.max(h, o, c),
      low: Math.min(l, o, c),
      close: c,
      volume: Number.isFinite(v) ? v : 0,
    });
  }
  return out.sort((a, b) => a.time - b.time);
}

function resampleCandlesLocal(candles, targetSec) {
  if (!candles || candles.length === 0 || !targetSec) return [];
  const out = [];
  let cur = null;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const bucket = Math.floor(c.time / targetSec) * targetSec;
    if (!cur || cur.time !== bucket) {
      cur = { time: bucket, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume || 0 };
      out.push(cur);
    } else {
      if (c.high > cur.high) cur.high = c.high;
      if (c.low < cur.low) cur.low = c.low;
      cur.close = c.close;
      cur.volume += c.volume || 0;
    }
  }
  return out;
}

function stripDeadWeekendBars(candles, profile) {
  if (!candles || candles.length === 0) return [];
  // 24/7 crypto markets (BTC, ETH, HYPE) never have weekend closures — keep all real bars!
  if (profile && profile.is24x7) return candles;
  const minRange = profile && profile.tickSize ? profile.tickSize * 0.2 : 0.05;
  const nonFlat = candles.filter((c) => Math.abs(c.high - c.low) >= minRange || c.volume > 0);
  return candles.length - nonFlat.length >= 15 ? nonFlat : candles;
}

async function fetchPaginatedKlines(base, sym, intervalStr, hdrs, limit = 500, targetSec = 60, profile = null) {
  let collected = [];
  let endTimeMs = null;
  let lastStatus = 'no-data';
  const maxPages = profile && profile.is24x7 ? 1 : 6;

  for (let page = 0; page < maxPages; page++) {
    const endParam = endTimeMs ? `&endTime=${endTimeMs}` : '';
    const reqLimit = page === 0 ? Math.max(limit, 500) : 500;
    const url = `${base}/klines?symbol=${encodeURIComponent(sym)}&interval=${encodeURIComponent(intervalStr)}&limit=${reqLimit}${endParam}`;
    const res = await fetchJsonWithTimeout(url, hdrs, 6000);
    lastStatus = `${sym} ${intervalStr}: ${res.status}`;

    if (!res.ok || !res.data) {
      if (page === 0 && intervalStr === '3m' && res.status === 400) {
        const fb = await fetchPaginatedKlines(base, sym, '1m', hdrs, 1000, 60, profile);
        if (fb.candles.length >= 60) {
          return { candles: resampleCandlesLocal(fb.candles, targetSec || 180), status: '1m->3m' };
        }
      }
      break;
    }

    const parsed = normalizeRawKlines(res.data);
    if (parsed.length === 0) break;

    const earliestMs = parsed[0].time * 1000;
    collected = parsed.concat(collected);

    const byTime = new Map();
    for (let i = 0; i < collected.length; i++) byTime.set(collected[i].time, collected[i]);
    const sorted = Array.from(byTime.values()).sort((a, b) => a.time - b.time);
    const active = stripDeadWeekendBars(sorted, profile);

    if (active.length >= 260) {
      return { candles: active.slice(-500), status: '200' };
    }

    if (endTimeMs !== null && earliestMs >= endTimeMs) break;
    endTimeMs = earliestMs - 1;
  }

  const byTime = new Map();
  for (let i = 0; i < collected.length; i++) byTime.set(collected[i].time, collected[i]);
  const sorted = Array.from(byTime.values()).sort((a, b) => a.time - b.time);
  const active = stripDeadWeekendBars(sorted, profile);
  return { candles: active.slice(-500), status: lastStatus };
}

async function fetchVestKlines(symbol, intervalStr, limit = 500, targetSec = 60) {
  const profile = Config.getAssetProfile(symbol || 'NQ-PERP');
  const candidates = [];
  if (symbol) candidates.push(symbol);
  if (profile.id !== 'GENERIC') {
    for (const alias of profile.apiAliases || []) {
      if (!candidates.includes(alias)) candidates.push(alias);
    }
    const discovered = await discoverVestApiSymbol(profile);
    if (discovered) {
      const previous = candidates.indexOf(discovered);
      if (previous >= 0) candidates.splice(previous, 1);
      candidates.unshift(discovered);
    }
  } else if (symbol && !symbol.includes('-PERP')) {
    candidates.push(`${symbol}-PERP`, `${symbol}-USD-PERP`);
  }

  let lastStatus = 'no-data';

  for (const sym of candidates) {
    for (const base of VEST_API_BASES) {
      for (const hdrs of [{}, { xrestservermm: 'restserver0' }]) {
        const res = await fetchPaginatedKlines(base, sym, intervalStr, hdrs, limit, targetSec, profile);
        lastStatus = `${sym} ${intervalStr}: ${res.status}`;
        if (res.candles.length >= 25) {
          const outSym = symbol && /-PERP$/i.test(symbol) ? symbol.toUpperCase() : profile.id !== 'GENERIC' ? profile.displayName : sym;
          return {
            symbol: outSym,
            apiSymbol: sym,
            candles: res.candles,
            diag: `OK ${sym} ${intervalStr} (${res.candles.length})`,
          };
        }
      }
    }
  }
  return { symbol: symbol || 'NQ-PERP', candles: [], diag: `REST fail (${lastStatus})` };
}

async function ensureInjectedIntoTab(tabId) {
  if (!tabId) return { ok: false, error: 'No Vest tab found' };

  const alive = await new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, { type: 'PING' }, (res) => {
      if (chrome.runtime.lastError || !res || !res.pong) resolve(false);
      else resolve(true);
    });
  });

  if (alive) {
    const prev = tabStateCache.get(tabId) || {};
    prev.injected = true;
    tabStateCache.set(tabId, prev);
    return { ok: true, alreadyInjected: true };
  }

  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      world: 'MAIN',
      files: MAIN_WORLD_FILES,
    });
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      world: 'ISOLATED',
      files: ISOLATED_WORLD_FILES,
    });
    const prev = tabStateCache.get(tabId) || {};
    prev.injected = true;
    tabStateCache.set(tabId, prev);
    return { ok: true, injectedNow: true, scope: 'allFrames' };
  } catch (errAll) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId, allFrames: false },
        world: 'MAIN',
        files: MAIN_WORLD_FILES,
      });
      await chrome.scripting.executeScript({
        target: { tabId, allFrames: false },
        world: 'ISOLATED',
        files: ISOLATED_WORLD_FILES,
      });
      const prev = tabStateCache.get(tabId) || {};
      prev.injected = true;
      tabStateCache.set(tabId, prev);
      return { ok: true, injectedNow: true, scope: 'topFrame' };
    } catch (errTop) {
      return {
        ok: false,
        error: String((errTop && errTop.message) || (errAll && errAll.message) || 'Injection blocked'),
      };
    }
  }
}

function broadcastToTab(tabId, message) {
  if (!tabId) return;
  chrome.tabs.sendMessage(tabId, message).catch(() => {});
}

function updateBadge(tabId, analysis) {
  if (!tabId || !analysis) return;
  try {
    const actionable =
      analysis.activeSignal ||
      (analysis.latestSignal && analysis.latestSignal.isActionable ? analysis.latestSignal : null);
    if (actionable) {
      const isLong = actionable.direction === 'long';
      chrome.action.setBadgeText({ tabId, text: `${isLong ? 'L' : 'S'}${actionable.grade}` });
      chrome.action.setBadgeBackgroundColor({
        tabId,
        color: isLong ? '#059669' : '#e11d48',
      });
    } else if (analysis.ready) {
      chrome.action.setBadgeText({ tabId, text: 'ON' });
      chrome.action.setBadgeBackgroundColor({ tabId, color: '#0ea5e9' });
    } else {
      chrome.action.setBadgeText({ tabId, text: '' });
    }
  } catch (_) {}
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.vestNqSettings && changes.vestNqSettings.newValue) {
    cachedSettings = Config.deepMergeSettings(Config.DEFAULT_SETTINGS, changes.vestNqSettings.newValue);
    broadcastShadowSummaryToVestTabs();
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return;
  const senderTabId = sender && sender.tab ? sender.tab.id : msg.tabId;

  if (msg.type === 'CANDLES_CAPTURED' && senderTabId) {
    const prev = tabStateCache.get(senderTabId) || {};
    const symChanged = prev.symbol && msg.payload.symbol && prev.symbol !== msg.payload.symbol;
    const tfChanged = prev.timeframeSec && msg.payload.timeframeSec && prev.timeframeSec !== msg.payload.timeframeSec;
    const next = Object.assign({}, prev, {
      injected: true,
      symbol: msg.payload.symbol || prev.symbol,
      timeframeSec: msg.payload.timeframeSec || prev.timeframeSec || 900,
      candles: msg.payload.candles,
      htfCandles: symChanged || tfChanged ? {} : prev.htfCandles || {},
      peerCandles: symChanged || tfChanged ? null : prev.peerCandles || null,
      peerSymbol: symChanged || tfChanged ? null : prev.peerSymbol || null,
      fundingInfo: symChanged ? null : prev.fundingInfo || null,
      lastFetchDiag: `Captured ${msg.payload.candles.length} bars (${msg.payload.source || 'live'})`,
      updatedAt: Date.now(),
    });
    tabStateCache.set(senderTabId, next);
    broadcastToTab(senderTabId, {
      type: 'HYDRATE_CANDLES',
      payload: {
        symbol: next.symbol,
        timeframeSec: next.timeframeSec,
        candles: next.candles,
        htfCandles: next.htfCandles,
        peerSymbol: next.peerSymbol,
        peerCandles: next.peerCandles,
        fundingInfo: next.fundingInfo,
      },
    });
    // Ensure live peer-asset SMT + HTF + funding context hydrates right after network capture!
    if (!next.peerCandles || Object.keys(next.htfCandles || {}).length === 0) {
      fetchPeerAndContext(next.symbol, next.timeframeSec).then((ctxData) => {
        const cur = tabStateCache.get(senderTabId);
        if (!cur || cur.symbol !== next.symbol || cur.timeframeSec !== next.timeframeSec) return;
        cur.htfCandles = Object.assign({}, cur.htfCandles || {}, ctxData.htfCandles);
        cur.peerSymbol = ctxData.peerSymbol;
        cur.peerCandles = ctxData.peerCandles;
        cur.fundingInfo = ctxData.fundingInfo;
        broadcastToTab(senderTabId, {
          type: 'HYDRATE_CONTEXT',
          payload: {
            symbol: cur.symbol,
            timeframeSec: cur.timeframeSec,
            htfCandles: cur.htfCandles,
            peerSymbol: cur.peerSymbol,
            peerCandles: cur.peerCandles,
            fundingInfo: cur.fundingInfo,
          },
        });
      });
    }
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'LIVE_KLINE' && senderTabId) {
    broadcastToTab(senderTabId, {
      type: 'HYDRATE_LIVE_KLINE',
      payload: msg.payload,
    });
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'ANALYSIS_UPDATE' && senderTabId) {
    const prev = tabStateCache.get(senderTabId) || {};
    let merged = msg.payload;
    if (prev.analysis && prev.analysis.hasChartPane && merged && !merged.hasChartPane) {
      merged = Object.assign({}, merged, {
        hasChartPane: true,
        renderSource: prev.analysis.renderSource,
        hasTvApi: prev.analysis.hasTvApi || merged.hasTvApi,
      });
    }
    prev.injected = true;
    prev.analysis = merged;
    if (Array.isArray(merged.allCandles) && merged.allCandles.length >= 25) {
      prev.candles = merged.allCandles;
    }
    tabStateCache.set(senderTabId, prev);
    updateBadge(senderTabId, merged);

    // Run live forward-only Shadow Trader evaluation & persist on any open/partial/close/mark update
    (async () => {
      const journal = await ensureJournalLoaded();
      const bars = (prev.candles && prev.candles.length >= 30) ? prev.candles : merged.recentBars;
      if (merged && merged.ready && Array.isArray(bars) && bars.length >= 30) {
        const analysisForShadow = Object.assign({}, merged, {
          signals: Array.isArray(merged.allSignals) ? merged.allSignals : merged.recentSignals || [],
        });
        // The five-minute scanner owns the shared live account and 5m comparison books.
        // Other chart timeframes may still contribute to their own NQ preset comparisons.
        const comparisonsChanged = merged.timeframeSec !== scanTimeframe &&
          ShadowTrader.updatePresetJournals(journal, analysisForShadow, bars, cachedSettings);
        const legacyChanged = !Config.isSupportedSymbol(merged.symbol) &&
          ShadowTrader.processLiveUpdate(journal, { ...analysisForShadow, signals: [] }, bars, cachedSettings).changed;
        if (legacyChanged || comparisonsChanged) persistJournal();
      }
      const shadowSummary = buildShadowSummary(journal, cachedSettings);
      const hudPayload = Object.assign({}, merged, { shadowSummary });
      // Strip heavy arrays before forwarding to HUD
      delete hudPayload.allCandles;
      delete hudPayload.allSignals;
      delete hudPayload.presetSignals;
      delete hudPayload.recentBars;
      broadcastToTab(senderTabId, { type: 'HUD_ANALYSIS_SYNC', payload: hudPayload });
      broadcastToTab(senderTabId, { type: 'SHADOW_SUMMARY_UPDATE', payload: shadowSummary });
    })();

    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'REQUEST_PEER_SYNC' && senderTabId) {
    const reqSymbol = (msg.payload && msg.payload.symbol) || 'NQ-PERP';
    const tfSec = (msg.payload && msg.payload.timeframeSec) || 900;
    (async () => {
      const ctxData = await fetchPeerAndContext(reqSymbol, tfSec);
      const prev = tabStateCache.get(senderTabId) || {};
      tabStateCache.set(
        senderTabId,
        Object.assign({}, prev, {
          htfCandles: Object.assign({}, prev.htfCandles || {}, ctxData.htfCandles),
          peerSymbol: ctxData.peerSymbol,
          peerCandles: ctxData.peerCandles,
          fundingInfo: ctxData.fundingInfo,
          updatedAt: Date.now(),
        })
      );
      broadcastToTab(senderTabId, {
        type: 'HYDRATE_CONTEXT',
        payload: {
          symbol: reqSymbol,
          timeframeSec: tfSec,
          htfCandles: ctxData.htfCandles,
          peerSymbol: ctxData.peerSymbol,
          peerCandles: ctxData.peerCandles,
          fundingInfo: ctxData.fundingInfo,
        },
      });
      sendResponse({
        ok: true,
        peerBars: ctxData.peerCandles ? ctxData.peerCandles.length : 0,
        hasFunding: Boolean(ctxData.fundingInfo),
      });
    })();
    return true;
  }

  if (msg.type === 'REQUEST_REST_SYNC' && senderTabId) {
    const reqSymbol = (msg.payload && msg.payload.symbol) || 'NQ-PERP';
    const tfSec = (msg.payload && msg.payload.timeframeSec) || 900;
    const intervalStr = secondsToInterval(tfSec);

    (async () => {
      const [res, ctxData] = await Promise.all([
        fetchVestKlines(reqSymbol, intervalStr, 500, tfSec),
        fetchPeerAndContext(reqSymbol, tfSec),
      ]);
      const prev = tabStateCache.get(senderTabId) || {};
      prev.lastFetchDiag = res.diag;

      if (res && res.candles.length >= 20) {
        tabStateCache.set(
          senderTabId,
          Object.assign({}, prev, {
            symbol: res.symbol,
            timeframeSec: tfSec,
            candles: res.candles,
            htfCandles: ctxData.htfCandles,
            peerSymbol: ctxData.peerSymbol,
            peerCandles: ctxData.peerCandles,
            fundingInfo: ctxData.fundingInfo,
            updatedAt: Date.now(),
          })
        );

        broadcastToTab(senderTabId, {
          type: 'HYDRATE_CANDLES',
          payload: {
            symbol: res.symbol,
            timeframeSec: tfSec,
            candles: res.candles,
            htfCandles: ctxData.htfCandles,
            peerSymbol: ctxData.peerSymbol,
            peerCandles: ctxData.peerCandles,
            fundingInfo: ctxData.fundingInfo,
          },
        });
        sendResponse({ ok: true, count: res.candles.length, symbol: res.symbol, diag: res.diag });
      } else {
        tabStateCache.set(senderTabId, prev);
        sendResponse({ ok: false, diag: res.diag });
      }
    })();
    return true;
  }

  if (msg.type === 'OPEN_JOURNAL_TAB') {
    const journalUrl = chrome.runtime.getURL('src/journal/journal.html');
    chrome.tabs.query({ url: journalUrl }, (existing) => {
      if (existing && existing.length > 0 && existing[0].id) {
        chrome.tabs.update(existing[0].id, { active: true });
        if (existing[0].windowId) {
          chrome.windows.update(existing[0].windowId, { focused: true }).catch(() => {});
        }
      } else {
        chrome.tabs.create({ url: journalUrl });
      }
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg.type === 'RUN_SHADOW_REPLAY') {
    (async () => {
      const journal = await ensureJournalLoaded();
      const targetTab = await findTargetVestTab(senderTabId);
      const cached = targetTab && targetTab.id ? tabStateCache.get(targetTab.id) : null;

      if (lighterVenue && cached && cached.marketSlug !== decodeURIComponent(new URL(targetTab.url).pathname.replace(/^\/trade\//, '').replace(/\/$/, ''))) {
        sendResponse({ok:false,error:'Market changed. Wait for the chart to sync before replaying.'});
        return;
      }
      if (!cached || !cached.analysis || !cached.analysis.ready || !cached.candles || cached.candles.length < 30) {
        sendResponse({
          ok: false,
          error: 'No loaded Vest NQ candles yet — open Vest NQ tab and click Sync first.',
        });
        return;
      }

      if (
        Config.isNQSymbol(cached.analysis.symbol) &&
        (cached.analysis.nqPreset || 'custom') !== Config.getNqPreset(cachedSettings.nqPreset).id
      ) {
        sendResponse({ ok: false, error: 'NQ preset is still syncing. Try replay again.' });
        return;
      }

      if (cached.analysis.nqPresetNotice) {
        sendResponse({ ok: false, error: cached.analysis.nqPresetNotice });
        return;
      }

      const analysisForReplay = Object.assign({}, cached.analysis, {
        signals: Array.isArray(cached.analysis.allSignals)
          ? cached.analysis.allSignals
          : cached.analysis.recentSignals || [],
      });
      const res = ShadowTrader.runSessionReplay(journal, analysisForReplay, cached.candles, cachedSettings);
      persistJournal();
      broadcastShadowSummaryToVestTabs();
      sendResponse({ ok: true, openedCount: res.openedCount });
    })();
    return true;
  }

  if (msg.type === 'MANUAL_CLOSE_SHADOW') {
    (async () => {
      const journal = await ensureJournalLoaded();
      const trade = (journal.trades || []).find((t) => t.id === msg.tradeId && t.status !== 'CLOSED');
      if (trade) {
        const shadowCfg = Object.assign({}, Config.DEFAULT_SETTINGS.shadow, cachedSettings.shadow || {});
        ShadowTrader.closeTradeAtPrice(
          journal,
          trade,
          trade.lastPrice || trade.fillEntry,
          Math.floor(Date.now() / 1000),
          'MANUAL',
          shadowCfg
        );
        persistJournal();
        broadcastShadowSummaryToVestTabs();
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === 'UPDATE_SHADOW_NOTE') {
    (async () => {
      const journal = await ensureJournalLoaded();
      const trade = (journal.trades || []).find((t) => t.id === msg.tradeId);
      if (trade) {
        trade.notes = String(msg.notes || '');
        journal.updatedAt = Date.now();
        persistJournal();
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === 'CLEAR_SHADOW_REPLAY') {
    (async () => {
      const journal = await ensureJournalLoaded();
      journal.trades = (journal.trades || []).filter((t) => t.mode !== 'REPLAY');
      for (const k of Object.keys(journal.seenSignalIds || {})) {
        if (k.startsWith('REPLAY:')) delete journal.seenSignalIds[k];
      }
      journal.updatedAt = Date.now();
      persistJournal();
      broadcastShadowSummaryToVestTabs();
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === 'RESET_SHADOW_LIVE') {
    (async () => {
      const journal = await ensureJournalLoaded();
      journal.trades = (journal.trades || []).filter((t) => t.mode !== 'LIVE');
      for (const k of Object.keys(journal.seenSignalIds || {})) {
        if (k.startsWith('LIVE:')) delete journal.seenSignalIds[k];
      }
      delete journal.presetJournals;
      delete journal.experiment;
      journal.logs = [];
      ShadowTrader.appendLog(journal, 'info', 'SYSTEM', 'Live shadow forward-test account reset.');
      journal.updatedAt = Date.now();
      persistJournal();
      broadcastShadowSummaryToVestTabs();
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === 'CLEAR_SHADOW_LOGS') {
    (async () => {
      const journal = await ensureJournalLoaded();
      journal.logs = [];
      journal.updatedAt = Date.now();
      persistJournal();
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === 'ENSURE_INJECTED') {
    (async () => {
      const targetTab = await findTargetVestTab(senderTabId);
      if (!targetTab || !targetTab.id) {
        sendResponse({ ok: false, error: 'No Vest Markets tab found' });
        return;
      }
      if (!isVestUrl(targetTab.url)) {
        sendResponse({ ok: false, url: targetTab.url || '', error: 'Active tab is not Vest Markets' });
        return;
      }
      const res = lighterVenue ? {ok:true} : await ensureInjectedIntoTab(targetTab.id);
      if (res.ok) {
        broadcastToTab(targetTab.id, { type: 'FORCE_RECALIBRATE' });
      }
      sendResponse(Object.assign({ tabId: targetTab.id, url: targetTab.url || '' }, res));
    })();
    return true;
  }

  if (msg.type === 'GET_TAB_STATE') {
    (async () => {
      const journal = await ensureJournalLoaded();
      const targetTab = await findTargetVestTab(senderTabId);
      const targetTabId = targetTab ? targetTab.id : null;
      const cached = targetTabId ? tabStateCache.get(targetTabId) : null;
      sendResponse({
        ok: true,
        tabId: targetTabId,
        url: targetTab ? targetTab.url || '' : '',
        injected: Boolean(cached && cached.injected),
        lastFetchDiag: cached ? cached.lastFetchDiag || null : null,
        analysis: cached ? cached.analysis : null,
        shadowSummary: buildShadowSummary(journal, cachedSettings),
      });
    })();
    return true;
  }

  if (msg.type === 'SETTINGS_UPDATED') {
    cachedSettings = Config.deepMergeSettings(Config.DEFAULT_SETTINGS, msg.payload || {});
    chrome.tabs.query({ url: VEST_URL_PATTERNS }, (tabs) => {
      for (const t of tabs) {
        broadcastToTab(t.id, { type: 'APPLY_SETTINGS', payload: cachedSettings });
      }
    });
    broadcastShadowSummaryToVestTabs();
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'RECALIBRATE_TAB') {
    (async () => {
      const vestTabs = await chrome.tabs.query({ url: VEST_URL_PATTERNS });
      for (const t of vestTabs) {
        if (!t.id) continue;
        if (!lighterVenue) await ensureInjectedIntoTab(t.id);
        broadcastToTab(t.id, { type: 'FORCE_RECALIBRATE' });
      }
      sendResponse({ ok: true, count: vestTabs.length });
    })();
    return true;
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabStateCache.delete(tabId);
});
