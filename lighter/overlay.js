(() => {
  const ns = globalThis.VestNQ;
  const calibrator = new ns.AxisCalibratorLib.AxisCalibrator();
  const canvas = new ns.CanvasOverlayRenderer();
  const native = new ns.TVNativeRenderer();
  let snapshot, framePath, lastInterval;
  calibrator.install();
  window.addEventListener('message', e => {
    if (e.source !== window || e.origin !== location.origin || e.data?.channel !== 'lighter-scalper-overlay') return;
    snapshot = e.data.data;
    framePath = e.data.path;
    if (snapshot) ns.LighterCatalog.install([snapshot.profile]);
    else { canvas.clear(); native.clear(); }
  });
  setInterval(() => {
    if (!location.pathname.startsWith('/trade/')) { canvas.clear(); native.clear(); return; }
    const pane = calibrator.findChartPane();
    if (!pane) return;
    const doc = pane.canvas.ownerDocument;
    const w = doc.defaultView;
    const widget = window.tvWidget || window.tradingViewApi || w.tvWidget || w.tradingViewApi;
    const api = widget?.activeChart?.() || widget?.chart?.() || (widget?.resolution ? widget : null);
    const legend = doc.querySelector('[data-name="legend-series-item"],[data-name="legend-source-item"]')?.textContent;
    const raw = api?.resolution?.() || doc.querySelector('[data-name="legend-source-interval"]')?.textContent || legend?.match(/[·•]\s*(\d+[mhd]?|D|W)\s*[·•]/i)?.[1];
    const sec = raw ? ns.MarketParser.intervalToSeconds(String(raw)) : null;
    if (sec && (lastInterval !== sec || snapshot?.interval !== sec)) {
      window.postMessage({channel:'lighter-scalper-interval',path:location.pathname,sec},location.origin);
      lastInterval = sec;
    }
    if (!snapshot?.settings.enabled || framePath !== location.pathname || !snapshot.analysis.ready || !sec || snapshot.interval !== sec) {
      canvas.clear(); native.clear(); return;
    }
    const {settings,analysis,bars} = snapshot;
    native.setChartApi(api);
    const projector = calibrator.getProjector(bars,api,sec);
    if (settings.renderMode !== 'tv-native' && projector?.locked) {
      native.clear();
      const m = canvas.ensureMounted(pane.canvas);
      if (m) { canvas.clear(); canvas.renderToContext(m.ctx,m.width,m.height,analysis,bars,projector,settings); }
    } else {
      canvas.clear();
      if (settings.renderMode !== 'canvas' && native.isReady()) native.render(analysis,bars,settings);
    }
  },350);
})();
