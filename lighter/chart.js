(() => {
  const ns = globalThis.VestNQ;
  let settings = ns.Config.deepMergeSettings(ns.Config.DEFAULT_SETTINGS, {});
  let interval = 300, identity = '', nextRefresh = 0, sequence = 0, lastAlert = '';
  const rpc = (type, data = {}) => chrome.runtime.sendMessage({type, ...data});
  const hud = new ns.ScalperHUD({
    settings,
    onSettingsChange: async patch => {
      settings = ns.Config.deepMergeSettings(settings, patch);
      hud.updateSettings(settings);
      await chrome.storage.local.set({vestNqSettings:settings});
      nextRefresh = 0;
    },
    onRunReplay: cb => rpc('RUN_SHADOW_REPLAY').then(cb),
    onOpenJournal: () => rpc('OPEN_JOURNAL_TAB'),
    onRecalibrate: () => { nextRefresh = 0; }
  });
  function overlay(data) {
    window.postMessage({channel:'lighter-scalper-overlay',path:location.pathname,data},location.origin);
  }
  window.addEventListener('message', e => {
    if (e.source === window && e.origin === location.origin && e.data?.channel === 'lighter-scalper-interval' &&
        e.data.path === location.pathname && Number.isSafeInteger(e.data.sec)) interval = e.data.sec;
  });
  async function tick() {
    const path = location.pathname;
    const key = path + ':' + interval;
    const slug = /^\/trade\/(.+?)\/?$/.exec(path)?.[1];
    if (key !== identity) {
      identity = key; sequence++; nextRefresh = 0; lastAlert = '';
      overlay(null);
      if (slug) { hud.mount(); hud.updateAnalysis({ready:false,symbol:decodeURIComponent(slug),reason:'Loading market data'}); }
      else hud.host?.remove();
    }
    if (!slug || Date.now() < nextRefresh) return;
    const ticket = ++sequence;
    nextRefresh = Date.now() + 20000;
    try {
      const result = await rpc('LIGHTER_CHART',{slug:decodeURIComponent(slug),sec:interval});
      if (ticket !== sequence || location.pathname !== path) return;
      if (!result?.ok) throw Error(result?.error || 'Market data unavailable');
      ns.LighterCatalog.install([result.profile]);
      settings = result.settings;
      hud.updateSettings(settings);
      const analysis = {...result.analysis,shadowSummary:result.summary};
      hud.updateAnalysis(analysis);
      const signal = analysis.activeSignal;
      if (signal && lastAlert && signal.id !== lastAlert && settings.enabled) hud.notifyNewSignal(signal);
      lastAlert = signal?.id || 'waiting';
      analysis.activeShadowTrade = result.summary?.openTrades.find(t => t.symbol === analysis.symbol && t.mode === 'LIVE');
      overlay({analysis,bars:result.bars,settings,profile:result.profile,interval});
    } catch (e) {
      if (ticket !== sequence) return;
      overlay(null);
      hud.updateAnalysis({ready:false,symbol:decodeURIComponent(slug),reason:e.message});
    }
  }
  chrome.runtime.onMessage.addListener(msg => {
    if (msg.type === 'SHADOW_SUMMARY_UPDATE') hud.updateShadowSummary(msg.payload);
    if (['FORCE_RECALIBRATE','APPLY_SETTINGS'].includes(msg.type)) nextRefresh = 0;
  });
  setInterval(tick,500); tick();
})();
