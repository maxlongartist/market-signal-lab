const lighterCatalog = globalThis.VestNQ.LighterCatalog;
const venue = globalThis.VestNQ.LighterVenue;
let listingPromise;
let listings;
let pauseUntil = 0;
const candleCache = new Map();

async function publicData(path, params = {}) {
  if (Date.now() < pauseUntil) throw Error('Rate limited');
  const url = new URL('/api/v1/' + path, venue.api);
  url.search = new URLSearchParams(params);
  const res = await fetch(url, {signal: AbortSignal.timeout(9000), credentials: 'omit'});
  if (res.status === 429) pauseUntil = Date.now() + Math.max(10, Number(res.headers.get('Retry-After')) || 30) * 1000;
  if (!res.ok) throw Error('Lighter feed HTTP ' + res.status);
  const data = await res.json();
  if (data.code !== 200) throw Error('Lighter feed unavailable');
  return data;
}

async function refreshListings() {
  const saved = listings || (await chrome.storage.local.get('lighterCatalog')).lighterCatalog;
  if (saved) { listings = saved; lighterCatalog.install(saved.rows); }
  if (saved && Date.now() - saved.ts < 3600000) return saved.rows;
  try {
    const [details, metadata] = await Promise.all([publicData('orderBookDetails'), publicData('tokenlist')]);
    const rows = lighterCatalog.marketsFrom(details, metadata);
    if (!rows.length) throw Error('Empty market catalog');
    listings = {rows, ts: Date.now()};
    lighterCatalog.install(rows);
    await chrome.storage.local.set({lighterCatalog: listings});
    return rows;
  } catch (error) {
    if (saved) return saved.rows;
    throw error;
  }
}
function listedMarkets() {
  if (listings && Date.now() - listings.ts < 3600000) return Promise.resolve(listings.rows);
  if (!listingPromise) listingPromise = refreshListings().finally(() => { listingPromise = null; });
  return listingPromise;
}
function candlesFor(p, sec) {
  const key = p.marketId + ':' + sec;
  const old = candleCache.get(key);
  if (old && Date.now() - old.ts < 16000) return old.request;
  const resolutions = {60:'1m',300:'5m',900:'15m',1800:'30m',3600:'1h',14400:'4h',86400:'1d'};
  if (!Number.isInteger(sec) || sec < 60 || sec > 86400 * 7 || sec % 60) throw Error('Unsupported chart interval');
  const baseSec = Object.keys(resolutions).map(Number).reverse().find(value => sec % value === 0);
  const resolution = resolutions[baseSec];
  const end = Date.now();
  const request = publicData('candles', {market_id:p.marketId,resolution,start_timestamp:end-500*baseSec*1000,
    end_timestamp:end,count_back:500}).then(data => {
    const unique = new Map();
    for (const c of data.c || []) {
      const bar = {time:Math.floor(Number(c.t)/1000),open:+c.o,high:+c.h,low:+c.l,close:+c.c,volume:+c.v};
      if (Object.values(bar).every(Number.isFinite) && bar.low > 0 && bar.time <= end/1000 &&
          bar.low <= Math.min(bar.open,bar.close) && bar.high >= Math.max(bar.open,bar.close)) unique.set(bar.time,bar);
    }
    const sorted = [...unique.values()].sort((a,b)=>a.time-b.time);
    return sec === baseSec ? sorted : resampleCandlesLocal(sorted,sec);
  });
  candleCache.set(key,{ts:end,request});
  return request;
}

// The comparison feed expresses rates on an eight-hour basis. The strategy uses an hourly fraction.
let fundingSnapshot;
function hourlyFunding(profile) {
  if (profile.kind !== 'perp' || profile.pack !== 'crypto') return null;
  if (!fundingSnapshot || Date.now() - fundingSnapshot.ts > 60000) {
    fundingSnapshot = { ts:Date.now(), request:publicData('funding-rates').then(data =>
      new Map(data.funding_rates.filter(r => r.exchange === 'lighter').map(r => [r.market_id, r]))
    ).catch(() => new Map()) };
  }
  return fundingSnapshot.request.then(rates => {
    const row = rates.get(profile.marketId);
    return row?.symbol === profile.symbol && Number.isFinite(row.rate) ? {rate:row.rate / 8} : null;
  });
}

async function lighterAnalysis(p, sec, settings, comparisons = false) {
  const peer = lighterCatalog.profile(p.peerDisplayName);
  const [bars, peerCandles, fundingInfo] = await Promise.all([candlesFor(p,sec), peer ? candlesFor(peer,sec).catch(()=>null) : null, hourlyFunding(p)]);
  const options = {symbol:p.displayName,timeframeSec:sec,peerSymbol:peer?.displayName,peerCandles,fundingInfo};
  const engine = globalThis.VestNQ.SignalEngine;
  const analysis = engine.analyze(bars,settings,{...options,compareStrategies:comparisons,strictCrypto:!comparisons});
  if (comparisons && p.nq && analysis.ready) {
    analysis.presetSignals = {};
    for (const preset of Config.NQ_PRESETS.filter(item=>item.playbook)) {
      const result = !settings.elliottEnabled && preset.id === analysis.nqPreset ? analysis : engine.analyze(bars,{...settings,elliottEnabled:false,nqPreset:preset.id},options);
      if (!result.nqPresetNotice) analysis.presetSignals[preset.id] = result.signals;
    }
  }
  return {bars,analysis};
}

async function lighterScan(journal) {
  const rows = (await listedMarkets()).slice().sort((a,b)=>a.marketId-b.marketId);
  const saved = await chrome.storage.local.get('lighterScanCursor');
  const start = rows.findIndex(r=>r.marketId > (saved.lighterScanCursor ?? -1));
  const offset = Math.max(0,start);
  const rotated = rows.slice(offset).concat(rows.slice(0,offset));
  const batch = rotated.slice(0, Math.ceil(rows.length / 4));
  const open = new Set(journal.trades.filter(t=>t.mode==='LIVE' && t.status!=='CLOSED').map(t=>t.symbol));
  for (const book of [journal.experiment?.original, journal.experiment?.opposite]) {
    for (const trade of book?.trades || []) if (trade.status !== 'CLOSED') open.add(trade.symbol);
  }
  if (Object.values(journal.presetJournals || {}).some(book=>book.trades.some(t=>t.status!=='CLOSED'))) open.add('US100');
  const work = [...new Set([...rows.filter(r=>open.has(r.symbol) && !batch.includes(r)), ...batch])];
  let scanned = 0, stale = 0, errors = 0;
  for (let i=0;i<work.length;i+=3) {
    if (!cachedSettings.enabled || !cachedSettings.shadow.enabled || Date.now()<pauseUntil) break;
    await Promise.all(work.slice(i,i+3).map(async row=>{
      try {
        const settings = cachedSettings;
        const p = lighterCatalog.profile(row.symbol);
        const {analysis,bars} = await lighterAnalysis(p,300,settings,true);
        const age = Date.now()/1000 - bars.at(-1)?.time;
        if (!analysis.ready || !(age >= 0 && age < 300)) { stale++; return; }
        if (cachedSettings !== settings) return;
        if (!(bars.at(-1).volume > 0)) {
          analysis.signals = [];
          analysis.strictSignals = [];
          for (const key of Object.keys(analysis.presetSignals || {})) analysis.presetSignals[key] = [];
        }
        analysis.feedSource = 'Background 5m';
        const updated = ShadowTrader.processScanner(journal,analysis,bars,settings);
        const compared = ShadowTrader.updatePresetJournals(journal,analysis,bars,settings);
        if (updated.changed || compared) persistJournal();
        scanned++;
      } catch (_) { errors++; }
    }));
    const progressed = work.slice(i,i+3).filter(r=>batch.includes(r));
    if (progressed.length && Date.now() >= pauseUntil) await chrome.storage.local.set({lighterScanCursor:progressed.at(-1).marketId});
  }
  await chrome.storage.local.set({vestNqScanStatus:{ts:Date.now(),results:{Listed:rows.length,Scanned:scanned,Stale:stale,Errors:errors,...(Date.now()<pauseUntil ? {Feed:"Rate limited · retry on next alarm"} : {})}}});
  broadcastShadowSummaryToVestTabs();
}

chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
  if (msg.type !== 'LIGHTER_CHART' || !sender.tab || !sender.url?.startsWith(venue.site+'/')) return;
  (async()=>{
    await listedMarkets();
    const symbol = lighterCatalog.resolve(msg.slug);
    if (!symbol) throw Error('Select a listed spot or perpetual market');
    const p = lighterCatalog.profile(symbol);
    const journal = await ensureJournalLoaded();
    const {bars,analysis} = await lighterAnalysis(p,msg.sec,cachedSettings);
    analysis.renderSource = 'Lighter ' + msg.sec / 60 + 'm';
    const age = Date.now()/1000 - bars.at(-1)?.time;
    if (analysis.ready && !(age >= 0 && age < msg.sec)) {
      analysis.activeSignal = analysis.pendingSignal = null;
      analysis.renderSource += ' · delayed';
    }
    tabStateCache.set(sender.tab.id,{injected:true,marketSlug:msg.slug,candles:bars,analysis:{...analysis,allSignals:analysis.signals}});
    updateBadge(sender.tab.id,analysis);
    const chart = analysis.renderSource.endsWith(' · delayed') ? {...analysis,ready:false,reason:'Latest candle is delayed. Waiting for fresh market data.'} : analysis;
    reply({ok:true,analysis:chart,bars,profile:listings.rows.find(r=>r.marketId===p.marketId),
      settings:cachedSettings,summary:buildShadowSummary(journal,cachedSettings)});
  })().catch(e=>reply({ok:false,error:e.message}));
  return true;
});
