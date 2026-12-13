(() => {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:18px;bottom:58px;z-index:2147483645;max-width:96vw';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>
  div{display:flex;align-items:center;border:1px solid #385159;border-radius:9px;background:#101820f5;box-shadow:0 4px 16px #0005;color:#e9f4f5;font:600 12px system-ui}
  span{padding:7px;color:#8da6ad;cursor:move;touch-action:none}button{cursor:pointer;white-space:nowrap;background:none;color:inherit;border:none;font:inherit;padding:6px 9px 6px 0}
  b{color:#73e8d3}i{color:#ff92a4;font-style:normal}small{font:11px system-ui;color:#a7bbc5}</style>
  <div><span title="Drag to move">⠿</span><button></button></div>`;
  const button = root.querySelector('button');
  let state = {},
    last = '',
    drag;
  function draw() {
    const slug =
      chartSlug(location.href) ||
      (/^\/trade\/?$/.test(location.pathname) && document.title.match(/\b[A-Z0-9]{2,15}-PERP\b/i)?.[0]);
    host.hidden = !slug;
    if (!slug) return;
    const coin = marketFor(slug, state.markets?.coins || []);
    const data = coin && snapshot(state, coin);
    button.textContent =
      'HL · ' +
      (!state.markets
        ? 'Syncing…'
        : !coin
          ? 'No matching perp'
          : !data
            ? 'Awaiting fresh positions'
            : coin);
    if (data) {
      const counts = document.createElement('small');
      counts.textContent = ' · ' + data.consensus + ' · ' + data.covered + '/' + data.total + ' checked';
      button.insertAdjacentHTML('beforeend', '　<b>' + data.long + ' L (' + data.longPoints + ')</b>　<i>' + data.short + ' S (' + data.shortPoints + ')</i>');
      button.append(counts);
    }
    button.title =
      'Wallet counts (weighted points) · ' +
      (data ? new Date(state.positions.ts).toLocaleTimeString() : 'Open for coverage') +
      ' · View ranked wallets';
  }
  function move(x, y) {
    host.style.left = Math.max(0, Math.min(innerWidth - host.offsetWidth, x)) + 'px';
    host.style.top = Math.max(0, Math.min(innerHeight - host.offsetHeight, y)) + 'px';
    host.style.bottom = 'auto';
  }
  const grip = root.querySelector('span');
  grip.onpointerdown = (e) => {
    grip.setPointerCapture(e.pointerId);
    drag = [e.clientX - host.offsetLeft, e.clientY - host.offsetTop];
  };
  grip.onpointermove = (e) => {
    if (drag) move(e.clientX - drag[0], e.clientY - drag[1]);
  };
  grip.onpointerup = () => {
    drag = null;
    chrome.storage.local.set({ pill: [host.offsetLeft, host.offsetTop] });
  };
  grip.onpointercancel = () => {
    drag = null;
  };
  button.onclick = () => chrome.runtime.sendMessage({ type: 'open' });
  document.documentElement.append(host);
  async function load() {
    state = await chrome.storage.local.get(['markets', 'positions', 'ranking', 'pill']);
    draw();
    if (state.pill && !drag) move(...state.pill);
  }
  chrome.storage.onChanged.addListener((changes) => {
    if (changes.positions || changes.ranking || changes.markets) load();
  });
  load();
  setInterval(() => {
    const key = location.href + Math.floor(Date.now() / 10000);
    if (key !== last) {
      last = key;
      draw();
      if (state.pill && !drag) move(...state.pill);
    }
  }, 750);
})();
