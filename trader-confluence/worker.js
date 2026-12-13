importScripts('model.js', 'audit.js');
const api = 'https://api.hyperliquid.xyz/info';
async function getJSON(url, body) {
  const res = await fetch(url, {
    method: body ? 'POST' : 'GET',
    credentials: 'omit',
    cache: 'no-store',
    // The public leaderboard can exceed 35 MB. Keep small wallet lookups bounded.
    signal: AbortSignal.timeout(body ? 12000 : 60000),
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) throw Error('Hyperliquid HTTP ' + res.status);
  return res.json();
}
const request = body => getJSON(api, body);
async function ensureRank() {
  const { ranking } = await chrome.storage.local.get('ranking');
  if (ranking?.policy === 4) return ranking;
  const seed = await (await fetch(chrome.runtime.getURL('seed.json'))).json();
  // Previously admitted wallets met stricter requirements. Keep a larger, current
  // roster visible while the expanded universe is rechecked under the new policy.
  const keep = ranking?.policy === 3 && ranking.leaders.length > seed.leaders.length &&
    Date.now() - ranking.end < 2 * DAY;
  const next = keep ? { ...ranking, policy: 4, complete: true, broad: null } : seed;
  await chrome.storage.local.set({ ranking: next, job: null, positions: null });
  return next;
}
async function screen(ranking, markets) {
  let { job, wide = true } = await chrome.storage.local.get(['job', 'wide']);
  const end = Math.floor(Date.now() / DAY) * DAY;
  if (!job && ranking.complete && ranking.end === end && ranking.broad === wide) return;
  if (!job || job.wide !== wide || end - job.end >= 2 * DAY) {
    const { leaderboardRows } = await getJSON('https://stats-data.hyperliquid.xyz/Mainnet/leaderboard')
      .catch(error => {
        throw Error('Leaderboard download failed. Automatic retry next minute. ' + error.message);
      });
    const list = shortlist(leaderboardRows, wide);
    if (!list.length) throw Error('Leaderboard unavailable');
    const resume = wide && ranking.end === end && ranking.seen;
    const seen = new Set(resume || []);
    job = { wide, board: leaderboardRows.length, list: list.filter(w => !seen.has(w.address)),
      index: 0, rows: resume ? ranking.leaders : [], end, errors: 0, prior: seen.size,
      rejected: resume ? ranking.rejected : {}, initial: !ranking.complete || end - ranking.end >= 2 * DAY };
  }
  // Limit expensive history and account calls per alarm. Preserve progress across worker restarts.
  const stop = Math.min(job.index + 16, job.list.length);
  let audited = false;
  while (job.index < stop && !audited) {
    const wallet = job.list[job.index];
    try {
      const v = score(await request({ type: 'portfolio', user: wallet.address }), job.end);
      if (v && qualified({ ...wallet, ...v })) {
        audited = true;
        const a = await audit(wallet.address, markets.dexs, request, job.end);
        if (a.reason) job.rejected[a.reason] = (job.rejected[a.reason] || 0) + 1;
        else job.rows.push({ ...wallet, ...v, ...a });
      }
    } catch (e) {
      if (/HTTP 429/.test(e.message)) {
        if (((await chrome.storage.local.get('wide')).wide ?? true) === wide)
          await chrome.storage.local.set({ job });
        throw e;
      }
      job.errors++;
    }
    job.index++;
  }
  if (((await chrome.storage.local.get('wide')).wide ?? true) !== wide) return;
  const complete = job.index === job.list.length;
  const changes = { job: complete ? null : job };
  if (complete || job.initial) {
    changes.ranking = { policy: 4, complete, broad: wide, end: job.end, published: Date.now(),
      board: job.board, candidates: job.prior + job.index - job.errors, eligible: job.rows.length,
      rejected: job.rejected, errors: job.errors, leaders: rank(job.rows) };
  }
  await chrome.storage.local.set(changes);
}
async function catalog() {
  let { markets } = await chrome.storage.local.get('markets');
  if (markets && Date.now() - markets.ts < DAY) return markets;
  const dexs = ['', ...(await getJSON(api, { type: 'perpDexs' })).filter(Boolean).map((x) => x.name)];
  const coins = [];
  for (const dex of dexs) {
    const meta = await getJSON(api, { type: 'meta', dex });
    coins.push(...meta.universe.filter((x) => !x.isDelisted).map((x) => x.name));
  }
  markets = { ts: Date.now(), dexs, coins };
  await chrome.storage.local.set({ markets });
  return markets;
}
async function refreshPositions(ranking, markets, force) {
  const { positions: old } = await chrome.storage.local.get('positions');
  const checks = {}, rows = [];
  const queue = [];
  for (const w of ranking.leaders) {
    const last = old?.checks?.[w.address];
    if (last?.audited === w.audited) checks[w.address] = last;
    if (!checks[w.address] || Date.now() - last.ts > (force ? 30000 : 90000)) queue.push(w);
  }
  // Rotate oldest books first. Fifty wallets across eleven DEXs exceed a minute's REST budget.
  queue.sort((a,b) => (checks[a.address]?.ts || 0) - (checks[b.address]?.ts || 0));
  const batch = queue.slice(0, 10);
  if (!batch.length && old?.rankTime === ranking.published) return;
  const changed = new Set(batch.map(w => w.address));
  for (const x of old?.rows || []) if (checks[x.address] && !changed.has(x.address)) rows.push(x);
  for (let i = 0; i < batch.length; i += 2) {
    await Promise.all(batch.slice(i, i + 2).map(async w => {
      try {
        const subs = w.hasSubs ? await request({ type: 'subAccounts', user:w.address }) : [];
        if (subs !== null && !Array.isArray(subs)) throw Error('Missing subaccounts');
        const b = await inspectBook(w.address, markets.dexs, w.staked, request, subs);
        const previous = old?.checks?.[w.address];
        const changes = !b.reason && previous?.audited === w.audited && usable(old,w.address)
          ? positionChanges(old.rows.filter(x=>x.address===w.address), b.rows) : {};
        checks[w.address] = { ts: b.ts, reason: b.reason, audited: w.audited, changes };
        if (!b.reason) rows.push(...b.rows);
      } catch (e) {
        checks[w.address] = { ts: Date.now(), reason: e.message, audited: w.audited };
      }
    }));
  }
  await chrome.storage.local.set({ positions: { ts: Date.now(), rankTime: ranking.published, rows, checks } });
}
let running;
function update(force = false) {
  if (!running)
    running = (async () => {
      const ranking = await ensureRank();
      const markets = await catalog();
      await refreshPositions(ranking, markets, force === true);
      if (force !== true) {
        await screen(ranking, markets);
        await chrome.storage.local.remove('feedError');
      }
    })()
      .catch((e) => chrome.storage.local.set({ feedError: e.message }))
      .finally(() => {
        running = null;
      });
  return running;
}
chrome.alarms.onAlarm.addListener(update);
chrome.runtime.onInstalled.addListener(update);
chrome.runtime.onStartup.addListener(update);
chrome.alarms.get('confluence').then((a) => {
  if (!a) chrome.alarms.create('confluence', { periodInMinutes: 1 });
});
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.type === 'open') {
    chrome.action
      .openPopup()
      .catch(() =>
        chrome.tabs.create({
          url: chrome.runtime.getURL('popup.html') + '?symbol=' + encodeURIComponent(chartSlug(sender.url)),
        }),
      );
    return;
  }
  if (msg.type === 'refresh') {
    update(true).then(() => reply(true));
    return true;
  }
});
