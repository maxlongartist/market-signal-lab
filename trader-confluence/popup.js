const $ = (id) => document.getElementById(id);
const usd = (n) =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    notation: 'compact',
    maximumFractionDigits: 2,
  }).format(n);
const pct = (n) => (n * 100).toFixed(1) + '%';
const date = (ms) =>
  new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const short = (a) => a.slice(0, 6) + '…' + a.slice(-4);
let state = {},
  slug = '',
  selected;
function el(tag, text = '', cls = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = cls;
  return node;
}
function render() {
  const { ranking: r, positions: p, markets, feedError, job } = state;
  $('error').textContent = feedError || '';
  if (r?.policy !== 4 || !markets) {
    $('summary').textContent = 'Loading the public market catalog…';
    return;
  }
  const coin = selected || marketFor(slug, markets.coins);
  const menu = $('market');
  const options = markets.coins.slice().sort();
  menu.replaceChildren(...options.map((x) => new Option(x, x)));
  if (!coin) menu.prepend(new Option(slug ? 'No contract match · ' + slug : 'Choose a contract', ''));
  menu.value = coin || '';
  const snap = coin && snapshot(state, coin);
  const fresh = p?.checks && Date.now() - r.end <= 3 * DAY;
  $('time').textContent = fresh ? 'Rolling updates · 7 min expiry' : 'Waiting for current data';
  const summary = $('summary');
  summary.replaceChildren();
  if (!coin) summary.append(el('p', 'Select a Hyperliquid perpetual to inspect its positioning.'));
  else if (!r.leaders.length) summary.append(el('p', 'No qualified wallets yet. No consensus.'));
  else if (!snap)
    summary.append(el('p', 'Waiting for a current snapshot. Position counts are unavailable.'));
  else {
    const { long, short, rows, covered, total } = snap;
    summary.append(el('p', snap.consensus + ' · ' + snap.longPoints + ' long pts / ' +
      snap.shortPoints + ' short pts' + (long + short < 3 ? ' · Need 3 wallets' : ''), 'verdict'));
    const exposure = el('div', '', 'exposure');
    const side = (sign) =>
      usd(rows.filter((x) => Math.sign(x.size) === sign).reduce((sum, x) => sum + x.usd, 0));
    exposure.append(
      el('span', long + ' long · ' + side(1), 'long'),
      el('span', short + ' short · ' + side(-1), 'short'),
    );
    if (long + short) {
      const bar = el('div', '', 'bar'),
        fill = el('div');
      fill.style.width = pct(snap.longPoints / (snap.longPoints + snap.shortPoints));
      bar.append(fill);
      summary.append(exposure, bar);
    }
    summary.append(
      el(
        'p',
        (!covered
          ? 'No coverage'
          : long + short
            ? covered - long - short + ' flat'
            : 'No open positions reported') +
          ' · ' +
          covered +
          '/' +
          total +
          ' wallets checked' +
          (slug ? ' · Chart ' + slug : ''),
      ),
    );
  }
  $('dates').textContent = date(r.end - 26 * WEEK) + ' – ' + date(r.end) + ' UTC';
  $('coverage').textContent =
    r.board.toLocaleString() +
    ' listed · ' +
    r.candidates +
    ' screened · ' +
    r.eligible +
    ' qualified · ' + r.leaders.length + '/50 tracked' +
    (r.errors ? ' · ' + r.errors + ' unavailable' : '') +
    (Date.now() - r.end > 2 * DAY ? ' · Ranking overdue' : '');
  $('tierCounts').replaceChildren(...TIERS.map(t => {
    const group = r.leaders.filter(w => w.tier === t.tier);
    const active = snap ? snap.rows.filter(x => group.some(w => w.address === x.address)).length : null;
    const checked = group.filter(w => fresh && usable(p, w.address)).length;
    const cell = el('div');
    cell.append(el('strong', t.tier + ' · ' + group.length),
      el('div', active == null ? '—' : active + ' active · ' + (checked-active) + ' flat' +
        (checked < group.length ? ' · ' + (group.length-checked) + ' pending' : '')));
    return cell;
  }));
  const exclusions = Object.entries(r.rejected || {});
  const rejected = exclusions.reduce((sum, [, n]) => sum + n, 0);
  $('auditSummary').textContent = (r.eligible + rejected) + ' passed performance filters · ' +
    rejected + ' excluded by account checks';
  $('auditReasons').replaceChildren(
    ...TIERS.map(t => el('p', t.tier + ' ' + t.weight + '× · Sharpe ≥ ' + t.sharpe +
      ' · DD ≤ ' + Math.round(100*t.dd) + '% · Return ≥ ' + Math.round(100*t.ret) +
      '% · $' + t.capital/1000 + 'k equity · $' + t.volume/1000 + 'k vol.')),
    el('p', (r.candidates - r.eligible - rejected).toLocaleString() + ' outside limits or insufficient history'),
    ...exclusions.map(([reason, n]) => el('p', reason + ' · ' + n)),
  );
  $('wide').checked = state.wide !== false;
  $('progress').textContent = job
    ? 'Scanning · ' +
      (job.prior + job.index).toLocaleString() +
      ' / ' +
      (job.prior + job.list.length).toLocaleString() +
      ' checked · ' +
      job.rows.length +
      ' qualified'
    : r.complete && r.broad === $('wide').checked
      ? 'Scan complete · Daily refresh while the browser is open'
      : $('wide').checked
      ? 'Runs in batches while the browser is open. A full scan can take several hours.'
      : 'Daily shortlist only';
  const table = $('table'),
    open = new Set(Array.from(table.querySelectorAll('details[open]'), (d) => d.dataset.key));
  const head = el('div', '', 'grid head');
  for (const label of ['Wallet', 'Sharpe', 'Max DD', 'P&L', 'Position']) head.append(el('span', label));
  visible.disconnect();
  table.replaceChildren(head);
  const leaders = coin ? marketRank(r.leaders, coin) : r.leaders;
  for (const [i, w] of leaders.entries()) {
    const detail = el('details');
    detail.dataset.key = w.address;
    detail.open = open.has(w.address);
    const header = el('summary', '', 'grid');
    const row = snap?.rows.find((x) => x.address === w.address);
    const check = p?.checks?.[w.address];
    const missed = !fresh || !usable(p, w.address);
    const label = row ? (row.size > 0 ? 'L ' : 'S ') + usd(row.usd) : !snap || missed ? '—' : 'Flat';
    header.append(
      el('span', i + 1 + ' ' + short(w.address)),
      el('span', w.sharpe.toFixed(2)),
      el('span', pct(w.dd)),
      el('span', usd(w.pnl)),
      el('span', label, row ? (row.size > 0 ? 'long' : 'short') : ''),
    );
    const meta = el('div', '', 'walletMeta');
    meta.append(el('span', w.tier + ' ' + w.weight + '×', 'tier ' + w.tier));
    const stats = w.stats?.[coin];
    if (coin) meta.append(el('span', stats ? coin + ' · ' + usd(stats.pnl) + ' · ' +
      stats.closes + ' close orders · ' + (stats.closes >= 5 ? stats.bps.toFixed(1) + ' bp' : 'Unranked') :
      coin + ' · No fill sample'));
    const change = !missed && check.changes?.[coin];
    if (change) meta.append(el('strong', change, 'change'));
    header.append(meta);
    if (row) header.append(levels(row, check.ts));
    if (missed) header.append(el('small', check?.reason || 'Awaiting fresh check', 'excluded'));
    const wallet = el('div', '', 'wallet'),
      link = el('a', w.address + ' ↗');
    link.href = 'https://app.hyperliquid.xyz/explorer/address/' + w.address;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    wallet.append(
      link,
      el(
        'p',
        (w.name ? w.name + ' · ' : '') +
          'Rank score ' +
          w.score.toFixed(1) +
          ' / 100 · Return ' +
          pct(w.ret) + ' · ' + (w.goodMonths == null ? 'Monthly history incomplete' :
            w.goodMonths + '/6 profitable months' + (w.goodMonths >= 4 ? ' (+10)' : '')),
      ),
    );
    if (stats) wallet.append(el('p', coin + ' · Fills from ' + date(stats.first) +
      ' · Realized P&L less trading fees, excluding funding'));
    if (!missed) {
      const rows = p.rows.filter((x) => x.address === w.address).sort((a, b) => b.usd - a.usd);
      wallet.append(el('p', 'Book checked ' + new Date(check.ts).toLocaleTimeString()));
      for (const [symbol, change] of Object.entries(check.changes || {}))
        if (change.startsWith('Exited')) wallet.append(el('p', symbol + ' · ' + change, 'change'));
      if (!rows.length) wallet.append(el('p', 'No open perpetual positions'));
      for (const x of rows) {
        const line = el('div', '', 'position');
        line.append(
          el('span', x.coin + (check.changes?.[x.coin] ? ' · ' + check.changes[x.coin] : '')),
          el('span', (x.size > 0 ? 'Long ' : 'Short ') + usd(x.usd), x.size > 0 ? 'long' : 'short'),
          levels(x, check.ts, detail),
        );
        wallet.append(line);
      }
    }
    detail.append(header, wallet);
    table.append(detail);
  }
}
const orderCache = new Map();
const visible = new IntersectionObserver(entries => {
  for (const e of entries) if (e.isIntersecting && e.target.isConnected) {
    visible.unobserve(e.target);
    e.target.check();
  }
});
const price = (v, precision = 15) => Number.isFinite(v) && v > 0
  ? v.toLocaleString('en-US', { maximumSignificantDigits: precision }) : '—';

// Only query wallets on the selected contract or in an expanded portfolio.
function visibleOrders(address, dex, ts) {
  const key = address + '/' + dex;
  const cached = orderCache.get(key);
  if (cached?.ts === ts && Date.now() - cached.time < 60000) return cached.promise;
  const promise = fetch('https://api.hyperliquid.xyz/info', {
    method: 'POST', credentials: 'omit', cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'frontendOpenOrders', user: address, dex }),
    signal: AbortSignal.timeout(10000),
  }).then(async (res) => {
    if (!res.ok) return null;
    const orders = await res.json();
    return Array.isArray(orders) ? orders : null;
  }).catch(() => null);
  orderCache.set(key, { ts, time: Date.now(), promise });
  return promise;
}

function levels(row, ts, detail) {
  const strip = el('div', '', 'levels');
  const stop = el('strong', 'Checking…');
  for (const [label, value] of [['Entry', price(row.entry)], ['Stop loss', stop], ['Liq.', price(row.liquidation, 7)]]) {
    const cell = el('span');
    cell.append(label + ' ', value === stop ? stop : el('strong', value));
    strip.append(cell);
  }
  async function check() {
    if (detail && (!detail.open || !detail.isConnected)) return;
    const dex = row.coin.includes(':') ? row.coin.split(':')[0] : '';
    const orders = await visibleOrders(row.address, dex, ts);
    stop.textContent = orders ? stopTriggers(orders, row).map((value) => price(value)).join(' / ') || 'None visible' : 'Unavailable';
  }
  strip.check = check;
  visible.observe(strip);
  return strip;
}

async function load() {
  state = await chrome.storage.local.get(['ranking', 'markets', 'positions', 'feedError', 'job', 'wide']);
  render();
}
$('wide').onchange = async () => {
  await chrome.storage.local.set({ wide: $('wide').checked, job: null });
  await load();
};
$('market').onchange = () => {
  selected = $('market').value;
  render();
};
$('sync').onclick = async () => {
  $('sync').disabled = true;
  $('sync').textContent = 'Checking…';
  try {
    await chrome.runtime.sendMessage({ type: 'refresh' });
    orderCache.clear();
    await load();
  } finally {
    $('sync').disabled = false;
    $('sync').textContent = 'Refresh';
  }
};
chrome.storage.onChanged.addListener((changes) => {
  if (changes.positions || changes.ranking || changes.markets || changes.feedError) load();
});
chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
  slug = chartSlug(location.href) || chartSlug(tab?.url);
  if (!slug && tab?.url && /^\/trade\/?$/.test(new URL(tab.url).pathname))
    slug = tab.title?.match(/\b[A-Z0-9]{2,15}-PERP\b/i)?.[0] || '';
  load();
});
setInterval(() => {
  if (!document.activeElement.matches('select')) load();
}, 15000);
