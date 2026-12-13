'use strict';
const DAY = 86400000,
  WEEK = 7 * DAY;
function shortlist(rows, broad = false) {
  const eligible = rows
    .filter((r) => /^0x[0-9a-f]{40}$/i.test(r.ethAddress) && +r.accountValue >= 10000)
    .map((r) => ({ ...r, perf: Object.fromEntries(r.windowPerformances) }))
    .filter((r) => +r.perf.month?.vlm >= 50000 && +r.perf.allTime?.pnl > 0);
  const selected = new Map();
  for (const [window, metric] of [
    ['allTime', 'pnl'],
    ['month', 'pnl'],
    ['allTime', 'roi'],
    ['month', 'roi'],
  ]) {
    const sorted = eligible.slice().sort((a, b) => b.perf[window][metric] - a.perf[window][metric]);
    for (const r of sorted.slice(0, 32))
      selected.set(r.ethAddress.toLowerCase(), {
        address: r.ethAddress.toLowerCase(),
        name: r.displayName || '', accountValue: +r.accountValue, monthlyVolume: +r.perf.month.vlm,
      });
  }
  // Include seasoned accounts whose recent results are positive at multiple horizons.
  const consistent = eligible.filter(
    (r) =>
      ['day', 'week', 'month'].every((k) => +r.perf[k]?.pnl > 0) && +r.perf.allTime.pnl > +r.perf.month.pnl,
  );
  consistent.sort((a, b) => b.perf.allTime.pnl - a.perf.allTime.pnl);
  for (const r of consistent.slice(0, 120))
    selected.set(r.ethAddress.toLowerCase(), {
      address: r.ethAddress.toLowerCase(),
      name: r.displayName || '', accountValue: +r.accountValue, monthlyVolume: +r.perf.month.vlm,
    });
  if (broad)
    for (const r of eligible)
      selected.set(r.ethAddress.toLowerCase(), {
        address: r.ethAddress.toLowerCase(),
        name: r.displayName || '', accountValue: +r.accountValue, monthlyVolume: +r.perf.month.vlm,
      });
  return [...selected.values()];
}
// Interpolate only between observed endpoints. Never extrapolate missing history.
function score(portfolio, end) {
  const book = new Map(portfolio).get('perpAllTime');
  if (!book) return null;
  const equity = new Map(book.accountValueHistory.map(([t, v]) => [t, +v]));
  const series = book.pnlHistory
    .map(([t, p]) => ({ t, p: +p, e: equity.get(t) }))
    .filter((v) => Number.isFinite(v.e) && Number.isFinite(v.p))
    .sort((a, b) => a.t - b.t);
  const from = end - 26 * WEEK;
  if (!series.length || series[0].t > from || series.at(-1).t < end) return null;
  const observations = series.filter((v) => v.t >= from - WEEK && v.t <= end + WEEK);
  if (observations.length < 13) return null;
  let growth = 1,
    peak = 1,
    dd = 0,
    periodReturns = [],
    periodStart = 1,
    previous,
    first,
    last;
  const boundaries = Array.from({ length: 14 }, (_, i) => from + i * 2 * WEEK);
  const times = [
    ...new Set([...observations.map((v) => v.t).filter((t) => t > from && t < end), ...boundaries]),
  ].sort((a, b) => a - b);
  let j = 0;
  for (const t of times) {
    while (j + 1 < series.length && series[j + 1].t < t) j++;
    const a = series[j],
      b = series[j + 1];
    if (!b || b.t - a.t > 15 * DAY || b.t <= a.t) return null;
    const w = (t - a.t) / (b.t - a.t),
      e = a.e + (b.e - a.e) * w,
      p = a.p + (b.p - a.p) * w;
    if (e < 10000) return null;
    if (previous) {
      // Positive/negative capital flows are equity changes unexplained by trading P&L.
      const pnl = p - previous.p,
        flow = e - previous.e - pnl;
      if (Math.abs(flow) > previous.e) return null;
      growth *= 1 + pnl / (previous.e + flow / 2);
      if (!Number.isFinite(growth) || growth <= 0) return null;
      peak = Math.max(peak, growth);
      dd = Math.max(dd, 1 - growth / peak);
    } else first = p;
    if (t > from && (t - from) % (2 * WEEK) === 0) {
      periodReturns.push(growth / periodStart - 1);
      periodStart = growth;
    }
    previous = { p, e };
    last = p;
  }
  if (periodReturns.filter((r) => Math.abs(r) > 0.0001).length < 7 || last <= first || growth <= 1)
    return null;
  const mean = periodReturns.reduce((a, b) => a + b, 0) / 13;
  const sd = Math.sqrt(periodReturns.reduce((sum, r) => sum + (r - mean) ** 2, 0) / 12);
  if (sd <= 1e-8) return null;
  // Compare cumulative trading P&L at six monthly boundaries, clamped to month end.
  const d = new Date(end);
  const months = Array.from({ length: 7 }, (_, i) => {
    const month = d.getUTCMonth() - 6 + i, year = d.getUTCFullYear();
    const day = Math.min(d.getUTCDate(), new Date(Date.UTC(year, month + 1, 0)).getUTCDate());
    const t = Date.UTC(year, month, day);
    const k = series.findIndex(x => x.t >= t);
    if (k < 0) return null;
    const a = series[k-1], b = series[k];
    if (b.t === t) return b.p;
    if (!a || b.t - a.t > 15 * DAY) return null;
    return a.p + (b.p - a.p) * (t - a.t) / (b.t - a.t);
  });
  const goodMonths = months.includes(null) ? null : months.filter((v,i) => i && v > months[i-1]).length;
  return { goodMonths, sharpe: (mean / sd) * Math.sqrt(26), dd, pnl: last - first, ret: growth - 1 };
}
function rank(rows) {
  const keys = ['sharpe', 'dd', 'ret'];
  const ranked = rows.filter(qualified).map((r) => ({ ...r, ...tier(r), score: r.goodMonths >= 4 ? 10 : 0 }));
  for (const key of keys) {
    ranked.sort((a, b) => (key === 'dd' ? b.dd - a.dd : a[key] - b[key]));
    for (let i = 0; i < ranked.length; i++) {
      const first = i;
      while (i + 1 < ranked.length && ranked[i + 1][key] === ranked[first][key]) i++;
      for (let k = first; k <= i; k++)
        ranked[k].score +=
          (ranked.length === 1 ? 1 : (first + i) / 2 / (ranked.length - 1)) *
          { sharpe: 40, dd: 30, ret: 20 }[key];
    }
  }
  return ranked.sort((a, b) => b.score - a.score || b.sharpe - a.sharpe).slice(0, 50);
}
function marketFor(slug, catalog) {
  const raw = slug
    .toUpperCase()
    .replace(/(?:[-_]USD)?[-_]PERP$/, '')
    .split(/[/_]/)[0];
  const aliases = {
    NQ: 'xyz:XYZ100',
    NAS100: 'xyz:XYZ100',
    NDX: 'xyz:XYZ100',
    US100: 'xyz:XYZ100',
    ES: 'xyz:SP500',
    US500: 'xyz:SP500',
    GC: 'xyz:GOLD',
    XAU: 'xyz:GOLD',
    SI: 'xyz:SILVER',
    XAG: 'xyz:SILVER',
  };
  const match = aliases[raw] || [raw, 'xyz:' + raw].find((x) => catalog.includes(x));
  return catalog.includes(match) ? match : null;
}
if (typeof module !== 'undefined') module.exports = { shortlist, score, rank, marketFor, stopTriggers, qualified, hedgeRisk, fillRisk, snapshot, usable, tier, marketStats, marketRank, positionChanges };
function chartSlug(url) {
  try {
    const u = new URL(url);
    const slug = decodeURIComponent(
      u.pathname.match(/^\/trade\/(.+?)\/?$/i)?.[1] ||
        u.searchParams.get('symbol') ||
        u.searchParams.get('ticker') ||
        '',
    );
    return slug.toUpperCase();
  } catch {
    return '';
  }
}
function snapshot(state, coin) {
  const { ranking, positions } = state;
  if (!positions || ranking?.policy !== 4 || Date.now() - ranking.end > 3 * DAY)
    return null;
  const covered = new Set(ranking.leaders.filter(w => usable(positions, w.address)).map(w => w.address));
  const rows = positions.rows.filter(x => x.coin === coin && covered.has(x.address));
  const weights = new Map(ranking.leaders.map(w => [w.address, w.weight]));
  const points = sign => rows.reduce((n,x) => n + (Math.sign(x.size) === sign ? weights.get(x.address) : 0), 0);
  const longPoints = points(1), shortPoints = points(-1);
  return {
    longPoints, shortPoints,
    consensus: rows.length < 3 ? 'No consensus' : longPoints === shortPoints ? 'Balanced' :
      longPoints > shortPoints ? 'Long lean' : 'Short lean',
    rows,
    long: rows.filter((x) => x.size > 0).length,
    short: rows.filter((x) => x.size < 0).length,
    covered: covered.size,
    total: ranking.leaders.length,
  };
}

// Ignore take profits, pending child orders and stops that could open exposure.
function stopTriggers(orders, row) {
  const closingSide = row.size > 0 ? 'A' : 'B';
  const triggers = orders.filter((o) =>
    o?.coin === row.coin && o.side === closingSide && o.isTrigger === true &&
    o.reduceOnly === true && ['Stop Market', 'Stop Limit'].includes(o.orderType) &&
    Number.isFinite(+o.triggerPx) && +o.triggerPx > 0
  ).map((o) => +o.triggerPx);
  return [...new Set(triggers)].sort((a, b) => row.size > 0 ? b - a : a - b);
}

function qualified(w) {
  return !!tier(w);
}
function usable(positions, address) {
  const check = positions?.checks?.[address];
  return !!check && !check.reason && Date.now() - check.ts < 7 * 60000;
}
function underlying(coin) {
  const name = coin.split(':').at(-1);
  return ({ UBTC: 'BTC', UETH: 'ETH', USOL: 'SOL', UENA: 'ENA', UXRP: 'XRP',
    XAUT0: 'GOLD', XAU: 'GOLD', XAG: 'SILVER', NAS100: 'XYZ100', US500: 'SP500' })[name] || name;
}
// Conservative exclusion rules. Similar dollar exposures do not establish equal beta.
function hedgeRisk(rows, balances, staked = 0) {
  const spot = new Map([['HYPE', staked]]);
  for (const b of balances) {
    if (!Number.isFinite(+b.total)) return 'Incomplete spot data';
    const key = underlying(b.coin);
    spot.set(key, (spot.get(key) || 0) + +b.total);
  }
  let longs = 0, shorts = 0;
  const indices = new Set(['XYZ100', 'SP500', 'USA500', 'US100', 'NDX', 'SPX']);
  for (const x of rows) {
    const key = underlying(x.coin);
    if (x.size < 0 && (spot.get(key) || 0) >= -x.size * 0.25) return 'Spot or staking offset';
    if (x.size > 0) longs += x.usd;
    else shorts += x.usd;
    for (const y of rows) {
      if (x.size * y.size >= 0) continue;
      const other = underlying(y.coin);
      if (key === other) return 'Opposite perp legs';
      if (indices.has(key) && indices.has(other)) return 'Index spread';
    }
  }
  if (longs + shorts && Math.min(longs, shorts) >= 0.25 * (longs + shorts)) return 'Mixed long/short book';
  return '';
}
// Repeated opposite trades close in time can indicate a spread even if the wallet is flat now.
function pairedFills(fills) {
  const pending = new Map();
  let pairs = 0;
  for (const f of fills.slice().sort((a,b) => a.time - b.time)) {
    if (!Number.isFinite(f.time) || f.coin.startsWith('@') || f.coin.includes('/')) continue;
    const key = underlying(f.coin);
    const group = ['XYZ100','SP500'].includes(key) ? 'US-INDEX' : key;
    const prev = pending.get(group);
    const usd = +f.sz * +f.px;
    if (prev && f.coin !== prev.coin && f.side !== prev.side && f.time - prev.time <= 120000 &&
        Math.min(usd, prev.usd) >= 0.65 * Math.max(usd, prev.usd)) {
      pending.delete(group);
      if (++pairs >= 3) return true;
    } else pending.set(group, { coin: f.coin, time: f.time, side: f.side, usd });
  }
  return false;
}
function fillRisk(fills) {
  const flows = new Map();
  let gross = 0, maker = 0, count = 0;
  for (const f of fills) {
    if (f.coin.startsWith('@') || f.coin.includes('/')) continue;
    const value = +f.sz * +f.px;
    if (!(value > 0) || !Number.isFinite(value) || !['A','B'].includes(f.side) ||
        typeof f.crossed !== 'boolean') return 'Incomplete fills';
    count++;
    gross += value;
    if (!f.crossed) maker += value;
    flows.set(f.coin, (flows.get(f.coin) || 0) + (f.side === 'B' ? value : -value));
  }
  if (count < 20) return 'Insufficient perp fills';
  if (pairedFills(fills)) return 'Repeated paired trades';
  const matched = 1 - [...flows.values()].reduce((sum, n) => sum + Math.abs(n), 0) / gross;
  if (maker / gross >= 0.8 && matched >= 0.8) return 'Two-sided maker activity';
  return '';
}

const TIERS = [
  { tier: 'Elite', weight: 3, sharpe: 2, dd: 0.15, ret: 0.15, capital: 50000, volume: 100000 },
  { tier: 'Proven', weight: 2, sharpe: 1.25, dd: 0.20, ret: 0.08, capital: 20000, volume: 75000 },
  { tier: 'Watchlist', weight: 1, sharpe: 0.75, dd: 0.25, ret: 0.04, capital: 10000, volume: 50000 },
];
function tier(w) {
  if (!(w.pnl > 0)) return null;
  const match = TIERS.find(t => w.sharpe >= t.sharpe && w.dd <= t.dd && w.ret >= t.ret &&
    w.accountValue >= t.capital && w.monthlyVolume >= t.volume);
  return match ? { tier: match.tier, weight: match.weight } : null;
}

// Contract-level realized trading P&L per dollar traded. Group partial closes by order.
function marketStats(fills, end) {
  const stats = new Map();
  for (const f of fills) {
    if (!(f.time >= end - 26 * WEEK && f.time < end) || f.coin.startsWith('@') || f.coin.includes('/')) continue;
    if (!stats.has(f.coin)) stats.set(f.coin,{ pnl:0, volume:0, closes:new Set(), first:f.time });
    const s = stats.get(f.coin);
    const volume = +f.sz * +f.px;
    if (!Number.isFinite(+f.closedPnl) || !Number.isFinite(+f.fee) || !(volume > 0) ||
        !Number.isFinite(volume) || !['USDC','USDT','USDH','USDE'].includes(f.feeToken)) {
      s.invalid = true;
      continue;
    }
    s.first = Math.min(s.first, f.time);
    s.volume += volume;
    s.pnl += +f.closedPnl - +f.fee;
    if (f.oid != null && (/Close| > /.test(f.dir) || +f.closedPnl !== 0)) s.closes.add(f.oid);
  }
  return Object.fromEntries([...stats].filter(([,s])=>!s.invalid && s.volume).map(([coin,s]) =>
    [coin, { pnl:s.pnl, bps:10000*s.pnl/s.volume, closes:s.closes.size, first:s.first }]));
}
function marketRank(leaders, coin) {
  const value = w => {
    const s = w.stats?.[coin];
    return s?.closes >= 5 ? s.bps : -Infinity;
  };
  return [...leaders].sort((a,b) => value(b)-value(a) || b.score-a.score);
}
function positionChanges(previous, current) {
  const old = new Map(previous.map(x=>[x.coin,x.size]));
  const changes = {};
  for (const {coin,size} of current) {
    const before = old.get(coin);
    old.delete(coin);
    if (before === size) continue;
    changes[coin] = !before ? 'Opened' : before*size < 0 ? 'Reversed' :
      Math.abs(size) > Math.abs(before) ? 'Added' : 'Reduced';
  }
  for (const [coin,size] of old) changes[coin] = size > 0 ? 'Exited long' : 'Exited short';
  return changes;
}
