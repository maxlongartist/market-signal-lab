(function () {
  'use strict';

  const { Config, ShadowTrader } = window.VestNQ;

  let settings = Config.deepMergeSettings(Config.DEFAULT_SETTINGS, {});
  let journal = ShadowTrader.createEmptyJournal(settings.propRisk.accountSize);
  let activeMode = 'ALL'; // 'ALL' | 'LIVE' | 'REPLAY'
  let activeBreakdown = 'symbol'; // 'symbol' | 'playbook' | 'grade' | 'session'
  let expandedTradeIds = new Set();

  const $ = (id) => document.getElementById(id);

  const journalBodies = new Map();
  for (const column of $('journalColumns').children) {
    const table = $('journalTableTemplate').content.cloneNode(true);
    table.firstElementChild.setAttribute('aria-labelledby', column.getAttribute('aria-labelledby'));
    journalBodies.set(column.dataset.marketClass, table.querySelector('tbody'));
    column.append(table);
  }

  function esc(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtUsd(val, showSign = false) {
    const n = Number(val) || 0;
    const sign = showSign ? (n > 0 ? '+' : n < 0 ? '-' : '') : n < 0 ? '-' : '';
    return `${sign}$${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  function fmtR(val) {
    const n = Number(val) || 0;
    return `${n >= 0 ? '+' : ''}${n.toFixed(2)}R`;
  }

  function loadAll() {
    chrome.storage.local.get(['vestNqSettings', 'vestNqShadowJournal', 'lighterCatalog'], (res) => {
      if (window.VestNQ.LighterCatalog) {
        const rows = res.lighterCatalog?.rows || [];
        window.VestNQ.LighterCatalog.install(rows);
        const select = $('filterSymbol');
        const selected = select.value;
        const options = new Map((res.vestNqShadowJournal?.trades || []).map(t => [t.assetId, t.symbol]));
        rows.forEach(r => options.set(Config.getAssetProfile(r.symbol).id, r.symbol));
        select.replaceChildren(new Option('All Markets', 'ALL'), ...Array.from(options).sort((a,b) => a[1].localeCompare(b[1])).map(([id,sym]) => new Option(sym,id)));
        select.value = options.has(selected) ? selected : 'ALL';
      }
      settings = Config.deepMergeSettings(
        Config.DEFAULT_SETTINGS,
        res && res.vestNqSettings ? res.vestNqSettings : {}
      );
      journal =
        res && res.vestNqShadowJournal && Array.isArray(res.vestNqShadowJournal.trades)
          ? res.vestNqShadowJournal
          : ShadowTrader.createEmptyJournal(settings.propRisk.accountSize);
      renderControls();
      renderAll();
    });
  }

  function saveSettingsPatch(patch) {
    settings = Config.deepMergeSettings(settings, patch);
    chrome.storage.local.set({ vestNqSettings: settings });
    chrome.runtime.sendMessage({ type: 'SETTINGS_UPDATED', payload: settings }).catch(() => {});
    renderControls();
  }

  function renderControls() {
    const sh = settings.shadow || Config.DEFAULT_SETTINGS.shadow;
    $('shadowEnabled').checked = Boolean(sh.enabled);
    $('shadowStatusText').textContent = sh.enabled ? 'Shadow Mode: ON' : 'Shadow Mode: PAUSED';
    $('shadowEnabled').closest('.pill-toggle').classList.toggle('off', !sh.enabled);
    $('shadowMinGrade').value = sh.minGrade || 'A';
    $('shadowScaleMode').value = sh.scaleOutMode || 'partial_be';
  }

  function drawEquityCurve(stats) {
    const canvas = $('equityCanvas');
    const wrap = canvas.parentElement;
    const rect = wrap.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(300, Math.round(rect.width));
    const h = Math.max(180, Math.round(rect.height));
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = '#070c17';
    ctx.fillRect(0, 0, w, h);

    const pts = stats.equityCurve || [];
    const startBal = stats.startingBalance;
    const floor = startBal - stats.maxDdDollars;

    const values = pts.map((p) => p.equity);
    values.push(startBal);
    if (pts.length > 1) values.push(Math.max(floor, Math.min(...values) - 100));

    let minV = Math.min(...values);
    let maxV = Math.max(...values);
    if (maxV - minV < 200) {
      minV -= 150;
      maxV += 150;
    } else {
      const pad = (maxV - minV) * 0.14;
      minV -= pad;
      maxV += pad;
    }

    const padL = 68;
    const padR = 16;
    const padT = 16;
    const padB = 24;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const yOf = (v) => padT + ((maxV - v) / (maxV - minV)) * plotH;
    const xOf = (idx) =>
      pts.length <= 1 ? padL + plotW * 0.5 : padL + (idx / (pts.length - 1)) * plotW;

    // Grid lines
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
    ctx.lineWidth = 1;
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = '#64748b';
    for (let g = 0; g <= 4; g++) {
      const val = minV + ((maxV - minV) * g) / 4;
      const y = yOf(val);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
      ctx.fillText(`$${Math.round(val).toLocaleString()}`, 6, y + 3);
    }

    // Starting balance dashed baseline
    const yStart = yOf(startBal);
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.4)';
    ctx.beginPath();
    ctx.moveTo(padL, yStart);
    ctx.lineTo(w - padR, yStart);
    ctx.stroke();

    // Vest static drawdown floor if in view
    if (floor >= minV && floor <= maxV) {
      const yFloor = yOf(floor);
      ctx.strokeStyle = 'rgba(251, 63, 100, 0.55)';
      ctx.beginPath();
      ctx.moveTo(padL, yFloor);
      ctx.lineTo(w - padR, yFloor);
      ctx.stroke();
      ctx.fillStyle = '#fb3f64';
      ctx.fillText(`Static DD Floor ($${Math.round(floor).toLocaleString()})`, padL + 6, yFloor - 4);
    }
    ctx.setLineDash([]);

    if (pts.length < 2) {
      ctx.fillStyle = '#94a3b8';
      ctx.font = '12px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText('No closed shadow trades yet — enable Shadow Mode or click "▶ Replay Loaded Session".', padL + 16, h / 2);
      return;
    }

    const finalEq = pts[pts.length - 1].equity;
    const isUp = finalEq >= startBal;
    const strokeCol = isUp ? '#10e89e' : '#fb3f64';

    // Gradient fill under curve
    const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
    grad.addColorStop(0, isUp ? 'rgba(16, 232, 158, 0.25)' : 'rgba(251, 63, 100, 0.22)');
    grad.addColorStop(1, 'rgba(7, 12, 23, 0.02)');
    ctx.beginPath();
    ctx.moveTo(xOf(0), yOf(pts[0].equity));
    for (let i = 1; i < pts.length; i++) ctx.lineTo(xOf(i), yOf(pts[i].equity));
    ctx.lineTo(xOf(pts.length - 1), padT + plotH);
    ctx.lineTo(xOf(0), padT + plotH);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    // Equity line
    ctx.strokeStyle = strokeCol;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(xOf(0), yOf(pts[0].equity));
    for (let i = 1; i < pts.length; i++) ctx.lineTo(xOf(i), yOf(pts[i].equity));
    ctx.stroke();

    // Trade dots
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i];
      ctx.fillStyle = p.pnl >= 0 ? '#10e89e' : '#fb3f64';
      ctx.beginPath();
      ctx.arc(xOf(i), yOf(p.equity), 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function renderPresetResults() {
    const books = Object.entries(journal.presetJournals || {});
    const logs = [];
    $('presetResults').innerHTML = books.map(([key, book]) => {
      const [seconds, preset] = key.split(':');
      const label = Config.getNqPreset(preset).label;
      const stats = ShadowTrader.computeJournalStats(book, settings, 'LIVE');
      const tf = Number(seconds) / 60;
      for (const log of book.logs) logs.push({ ...log, group: `${label} · ${tf}m` });
      return `<tr><td>${esc(label)}</td><td>${tf}m</td><td>${stats.openCount}</td><td>${stats.closedCount}</td><td>${stats.closedCount ? fmtR(stats.avgR) : '—'}</td><td>${stats.closedCount ? fmtUsd(stats.maxPeakDrawdown) : '—'}</td></tr>`;
    }).join('') || '<tr><td colspan="6">Waiting for an NQ chart with Shadow Mode on.</td></tr>';
    $('presetLogs').innerHTML = logs.sort((a, b) => b.ts - a.ts).slice(0, 100).map((l) =>
      `<div class="log-line">${esc(l.timeEt)} · ${esc(l.group)} · ${esc(l.message)}</div>`).join('');
  }

  function renderScannerComparison(symbol) {
    const run = journal.experiment;
    $('scannerComparison').hidden = activeMode === 'REPLAY' || !run;
    if (!run || activeMode === 'REPLAY') return;
    const cap = Math.min(settings.propRisk.riskPerTradePct, settings.shadow.riskCapPct || 0.1);
    $('scannerPeriod').textContent = `Since ${new Date(run.since*1000).toLocaleString()} · Both use the same paper sizing (currently ${cap}% before costs). Earlier trades stay in account totals. Guarded limits use new results and all open risk.`;
    const rows = [['Guarded', journal.trades.filter(t => t.guarded)], ['Original', run.original.trades]];
    $('scannerRows').innerHTML = rows.map(([name, trades]) => {
      const s = ShadowTrader.computeJournalStats({trades}, settings, 'LIVE', symbol);
      const cells = [name, s.closedCount, s.openCount, s.closedCount ? s.winRate + '%' : '—',
        s.closedCount ? fmtUsd(s.netPnl,true) : '—', s.openCount ? fmtUsd(s.floatingPnl,true) : '—',
        s.closedCount ? fmtR(s.avgR) : '—', s.closedCount ? fmtUsd(s.maxPeakDrawdown) : '—'];
      return '<tr>' + cells.map(value => `<td>${value}</td>`).join('') + '</tr>';
    }).join('');
    const b = ShadowTrader.directionBenchmark(journal,symbol);
    $('scannerCoin').textContent = b.count
      ? `Guarded ${fmtR(b.actual)} vs random direction ${fmtR(b.coin)} per trade · ${b.count} closed pair${b.count === 1 ? "" : "s"}. Same entries, mirrored exits and modeled costs. Spot excluded.`
      : 'Waiting for both directions of a perpetual trade to close before comparing with random direction.';
  }

  function renderAll() {
    const fSym = $('filterSymbol') ? $('filterSymbol').value : 'ALL';
    renderScannerComparison(fSym);
    const stats = ShadowTrader.computeJournalStats(journal, settings, activeMode, fSym);

    const showPresets = (!window.VestNQ.LighterCatalog || Config.isNQSymbol('US100')) && activeMode !== 'REPLAY' && (fSym === 'ALL' || fSym === 'NQ');
    $('presetSection').style.display = showPresets ? '' : 'none';
    if (showPresets) renderPresetResults();

    // 1. Prop Status Banner
    const propBadge = $('propStatusBadge');
    propBadge.textContent = stats.propStatus;
    propBadge.className = `prop-badge ${stats.propStatus.toLowerCase()}`;
    $('propStatusDetail').textContent =
      `Worst Day Loss: ${fmtUsd(stats.worstDayLoss)} / ${fmtUsd(stats.dllDollars)} DLL  •  Max Static DD: ${fmtUsd(stats.maxStaticDrawdown)} / ${fmtUsd(stats.maxDdDollars)}`;

    // 2. KPI Cards
    $('kpiEquity').textContent = fmtUsd(stats.currentEquity);
    $('kpiEquity').className = `kpi-val ${stats.netPnl >= 0 ? 'bull' : 'bear'}`;
    $('kpiNetPnl').textContent = `${fmtUsd(stats.netPnl, true)} (${stats.netPnlPct >= 0 ? '+' : ''}${stats.netPnlPct}%)`;

    $('kpiWinRate').textContent = stats.winRate !== null ? `${stats.winRate}%` : '--';
    $('kpiWinRate').className = `kpi-val ${stats.winRate >= 50 ? 'bull' : stats.winRate !== null ? 'amber' : ''}`;
    $('kpiWlCounts').textContent = `${stats.wins}W • ${stats.losses}L • ${stats.breakevens}BE`;

    $('kpiPf').textContent = stats.profitFactor ? stats.profitFactor.toFixed(2) : '0.00';
    $('kpiPf').className = `kpi-val ${stats.profitFactor >= 1.5 ? 'bull' : stats.profitFactor >= 1.0 ? 'cyan' : stats.closedCount > 0 ? 'bear' : ''}`;
    $('kpiFees').textContent = `Est. Fees: ${fmtUsd(stats.totalFees)}`;

    $('kpiTotalR').textContent = fmtR(stats.totalR);
    $('kpiTotalR').className = `kpi-val ${stats.totalR >= 0 ? 'bull' : 'bear'}`;
    $('kpiAvgR').textContent = `Expectancy: ${fmtR(stats.avgR)} / trade`;

    $('kpiMfeMae').textContent = `+${stats.avgMfe} / -${stats.avgMae} pt`;
    $('kpiStreaks').textContent = `Best: ${stats.bestWinStreak}W • Worst: ${stats.worstLossStreak}L`;

    $('kpiOpenCount').textContent = String(stats.openCount);
    $('kpiFloating').textContent = `Floating: ${fmtUsd(stats.floatingPnl, true)}`;

    // 3. Equity Curve
    drawEquityCurve(stats);

    // 4. Breakdown Table
    const rows =
      activeBreakdown === 'symbol'
        ? stats.bySymbol
        : activeBreakdown === 'confluence'
          ? stats.byConfluence
          : activeBreakdown === 'grade'
            ? stats.byGrade
            : activeBreakdown === 'session'
              ? stats.bySession
              : activeBreakdown === 'preset'
                ? stats.byPreset
                : stats.byPlaybook;
    const bdBody = $('breakdownBody');
    if (!rows || rows.length === 0) {
      bdBody.innerHTML = `<tr><td colspan="6" class="empty-cell">No closed trades in this view yet.</td></tr>`;
    } else {
      bdBody.innerHTML = rows
        .map(
          (r) => `
          <tr>
            <td style="font-family:inherit;font-weight:700;color:#f8fafc;">${esc(r.key)}</td>
            <td>${r.count} (${r.wins}W/${r.losses}L)</td>
            <td class="${r.winRate >= 50 ? 'bull' : 'amber'}">${r.winRate}%</td>
            <td>${r.profitFactor.toFixed(2)}</td>
            <td class="${r.avgR >= 0 ? 'bull' : 'bear'}">${fmtR(r.avgR)}</td>
            <td class="${r.netPnl >= 0 ? 'bull' : 'bear'}">${fmtUsd(r.netPnl, true)}</td>
          </tr>
        `
        )
        .join('');
    }

    // 5. Open Positions Cards
    const openTrades = (journal.trades || []).filter(
      (t) => (activeMode === 'ALL' || t.mode === activeMode) && t.status !== 'CLOSED' &&
        (fSym === 'ALL' || (t.assetId || Config.getAssetProfile(t.symbol).id) === fSym)
    );
    const openSec = $('openSection');
    if (openTrades.length === 0) {
      openSec.style.display = 'none';
    } else {
      openSec.style.display = 'flex';
      $('openGrid').innerHTML = openTrades
        .map(
          (t) => `
          <div class="open-card">
            <div class="open-top">
              <div>
                <span class="pill ${t.direction}">${t.direction.toUpperCase()}</span>
                <span class="pill ${t.mode.toLowerCase()}">${t.mode}</span>
                <b>${esc(t.symbol || t.assetId || 'NQ-PERP')} #${t.seq} ${esc(t.grade)} ${esc(t.shortTag)}</b>
              </div>
              <button class="btn-xs" data-close-id="${esc(t.id)}">Close @ Mkt</button>
            </div>
            <div style="font-family:monospace;font-size:11.5px;display:flex;justify-content:space-between;">
              <span>Entry: <b>${t.fillEntry}</b></span>
              <span>SL: <b class="bear">${t.currentSl}</b>${t.status === 'PARTIAL_TP1' ? ' (BE)' : ''}</span>
              <span>TP1: <b class="bull">${t.tp1}</b></span>
              <span>TP2: <b class="cyan">${t.tp2}</b></span>
            </div>
            <div style="font-family:monospace;font-size:12px;display:flex;justify-content:space-between;">
              <span class="${t.unrealizedPnl >= 0 ? 'bull' : 'bear'}"><b>Float: ${fmtUsd(t.unrealizedPnl, true)} (${fmtR(t.unrealizedR)})</b></span>
              <span style="color:#94a3b8;">MFE +${t.mfePoints}pt / MAE -${t.maePoints}pt</span>
            </div>
          </div>
        `
        )
        .join('');

      $('openGrid').querySelectorAll('[data-close-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          chrome.runtime.sendMessage({ type: 'MANUAL_CLOSE_SHADOW', tradeId: btn.dataset.closeId });
        });
      });
    }

    // 6. Trade Journal Tables
    renderJournalTrades(fSym);

    // 7. Execution Log Console
    const logFilter = $('filterLogLevel').value;
    const logs = (journal.logs || [])
      .filter((l) => logFilter === 'ALL' || l.level === logFilter)
      .slice()
      .reverse();
    const logEl = $('logConsole');
    if (logs.length === 0) {
      logEl.innerHTML = `<div style="color:#64748b;padding:12px;text-align:center;">No execution logs yet.</div>`;
    } else {
      logEl.innerHTML = logs
        .map(
          (l) => `
          <div class="log-line">
            <span class="log-ts">[${esc(l.timeEt)}]</span>
            <span class="log-tag ${esc(l.level)}">[${esc(l.tag)}]</span>
            <span class="log-msg">${esc(l.message)}</span>
          </div>
        `
        )
        .join('');
    }
  }

  function renderJournalTrades(fSym) {
    const fGrade = $('filterGrade').value;
    const fDir = $('filterDir').value;
    const fOut = $('filterOutcome').value;

    const filteredTrades = (journal.trades || [])
      .filter((t) => {
        if (activeMode !== 'ALL' && t.mode !== activeMode) return false;
        if (fSym !== 'ALL' && (t.assetId || Config.getAssetProfile(t.symbol).id) !== fSym) return false;
        if (fGrade !== 'ALL' && t.grade !== fGrade) return false;
        if (fDir !== 'ALL' && t.direction !== fDir) return false;
        if (fOut === 'WIN' && !(t.status === 'CLOSED' && t.netPnl > 1)) return false;
        if (fOut === 'LOSS' && !(t.status === 'CLOSED' && t.netPnl < -1)) return false;
        if (fOut === 'OPEN' && t.status === 'CLOSED') return false;
        return true;
      })
      .reverse();

    const tradesByMarket = new Map(Array.from(journalBodies.keys(), (key) => [key, []]));
    for (const trade of filteredTrades) {
      const profile = Config.ASSET_PROFILES[trade.assetId] || Config.getAssetProfile(trade.symbol);
      tradesByMarket.get(trade.pillar || profile.pillar || profile.marketClass).push(trade);
    }
    for (const [marketClass, body] of journalBodies) {
      renderJournalTable(body, tradesByMarket.get(marketClass));
    }
  }

  function renderJournalTable(jBody, trades) {
    if (trades.length === 0) {
      jBody.innerHTML = `<tr><td colspan="4" class="empty-cell">No trades match this view.</td></tr>`;
    } else {
      const html = [];
      for (const t of trades) {
        const isClosed = t.status === 'CLOSED';
        const pnl = isClosed ? t.netPnl : t.unrealizedPnl;
        const rVal = isClosed ? t.rMultiple : t.unrealizedR;
        const outClass = !isClosed ? 'open' : pnl > 1 ? 'win' : pnl < -1 ? 'loss' : 'live';
        const outText = isClosed ? t.exitReason || 'CLOSED' : t.status;
        const isExpanded = expandedTradeIds.has(t.id);

        html.push(`
          <tr class="trade-row" data-trade-id="${esc(t.id)}">
            <td>
              <b class="cyan">${esc(t.symbol || 'NQ-PERP')}</b>
              <div class="trade-meta">#${t.seq} <span class="pill ${t.mode.toLowerCase()}">${t.mode}</span></div>
              <div class="trade-meta">${esc(t.openedEt)}</div>
              <div class="trade-meta">${esc(t.session)}</div>
            </td>
            <td>
              <span class="pill ${t.direction}">${t.direction.toUpperCase()}</span>
              <b>${esc(t.grade)}</b> (${t.score})
              <div class="trade-playbook">${esc(t.playbookName)}</div>
              ${t.hasSMT ? '<span class="pill live">⚡ SMT</span>' : ''}
            </td>
            <td>
              ${t.fillEntry} &rarr; <wbr>${t.exitPrice ?? t.lastPrice}
              <div class="trade-meta">SL &minus;${t.stopPoints}</div>
              <div class="trade-meta">MFE <span class="bull">+${t.mfePoints}</span></div>
              <div class="trade-meta">MAE <span class="bear">&minus;${t.maePoints}</span></div>
            </td>
            <td>
              <span class="pill ${outClass}">${esc(outText)}</span>
              <div class="${pnl >= 0 ? 'bull' : 'bear'}"><b>${fmtUsd(pnl, true)}</b></div>
              <div class="${rVal >= 0 ? 'bull' : 'bear'}">${fmtR(rVal)}</div>
            </td>
          </tr>
        `);

        if (isExpanded) {
          const reasonsHtml = (t.reasons || [])
            .map((r) => `<span class="r-chip">${esc(r)}</span>`)
            .join('');
          const tlHtml = (t.events || [])
            .map((e) => `<div class="tl-item">[${esc(e.timeEt)}] <b>${esc(e.type)}</b>: ${esc(e.text)}</div>`)
            .join('');
          html.push(`
            <tr class="detail-row">
              <td colspan="4">
                <div class="detail-box">
                  <div>
                    <div class="reasons-list">${reasonsHtml}</div>
                    <div style="font-size:11px;color:#94a3b8;margin-bottom:6px;">
                      Pack: <b>${esc(String(t.strategyPack || 'indices').toUpperCase())}</b> &bull;
                      ${t.nqPreset ? `Preset: <b>${esc(Config.getNqPreset(t.nqPreset).label)}</b> &bull; ` : ''}
                      ${t.locationTag ? `Location: <b style="color:#c4b5fd;">${esc(t.locationTag)}</b> &bull; ` : ''}
                      Size: <b>$${Number(t.notionalUSD || 0).toLocaleString()}</b> &bull;
                      Risk: <b>$${t.riskDollars}</b> ($${t.dollarsPerPoint}/pt) &bull;
                      Fees: <b>$${t.totalFees}</b> &bull;
                      Scale Mode: <b>${esc(t.scaleOutMode)}</b>
                    </div>
                    <div class="timeline">${tlHtml}</div>
                  </div>
                  <div class="note-box">
                    <label style="font-size:11px;font-weight:700;color:#94a3b8;">Personal Trade Review / Journal Notes</label>
                    <textarea data-note-id="${esc(t.id)}" placeholder="Add execution observations, confluence quality, or mistakes to review...">${esc(t.notes || '')}</textarea>
                    <button class="btn-xs" style="align-self:flex-end;" data-save-note="${esc(t.id)}">Save Note</button>
                  </div>
                </div>
              </td>
            </tr>
          `);
        }
      }
      jBody.innerHTML = html.join('');

      jBody.querySelectorAll('tr.trade-row').forEach((tr) => {
        tr.addEventListener('click', () => {
          const id = tr.dataset.tradeId;
          if (expandedTradeIds.has(id)) expandedTradeIds.delete(id);
          else expandedTradeIds.add(id);
          renderAll();
        });
      });

      jBody.querySelectorAll('[data-save-note]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const id = btn.dataset.saveNote;
          const ta = jBody.querySelector(`textarea[data-note-id="${CSS.escape(id)}"]`);
          chrome.runtime.sendMessage({
            type: 'UPDATE_SHADOW_NOTE',
            tradeId: id,
            notes: ta ? ta.value : '',
          });
          btn.textContent = '✓ Saved';
          setTimeout(() => (btn.textContent = 'Save Note'), 1200);
        });
      });
    }

  }

  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // Wire controls
  $('shadowEnabled').addEventListener('change', () => {
    saveSettingsPatch({ shadow: { enabled: $('shadowEnabled').checked } });
  });
  $('shadowMinGrade').addEventListener('change', () => {
    saveSettingsPatch({ shadow: { minGrade: $('shadowMinGrade').value } });
  });
  $('shadowScaleMode').addEventListener('change', () => {
    saveSettingsPatch({ shadow: { scaleOutMode: $('shadowScaleMode').value } });
  });

  $('modeTabs').querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeMode = btn.dataset.mode;
      $('modeTabs').querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b === btn));
      renderAll();
    });
  });

  $('breakdownTabs').querySelectorAll('.mini-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeBreakdown = btn.dataset.bd;
      $('breakdownTabs').querySelectorAll('.mini-tab').forEach((b) => b.classList.toggle('active', b === btn));
      renderAll();
    });
  });

  ['filterSymbol', 'filterGrade', 'filterDir', 'filterOutcome', 'filterLogLevel'].forEach((id) => {
    if ($(id)) $(id).addEventListener('change', renderAll);
  });

  $('replayBtn').addEventListener('click', () => {
    $('replayBtn').textContent = '⟳ Running Replay...';
    chrome.runtime.sendMessage({ type: 'RUN_SHADOW_REPLAY' }, (res) => {
      if (res && res.ok) {
        $('replayBtn').textContent = `✓ Replayed (${res.openedCount} trades)`;
      } else {
        $('replayBtn').textContent = (res && res.error) || 'Open Vest NQ Tab First';
      }
      setTimeout(() => ($('replayBtn').textContent = '▶ Replay Loaded Session'), 2400);
      loadAll();
    });
  });

  $('exportCsvBtn').addEventListener('click', () => {
    const trades = (journal.trades || []).filter((t) => activeMode === 'ALL' || t.mode === activeMode);
    downloadFile(`vest-nq-shadow-journal-${activeMode.toLowerCase()}.csv`, ShadowTrader.exportTradesToCSV(trades), 'text/csv');
  });

  $('exportJsonBtn').addEventListener('click', () => {
    downloadFile('vest-nq-shadow-journal.json', JSON.stringify(journal, null, 2), 'application/json');
  });

  $('clearReplayBtn').addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'CLEAR_SHADOW_REPLAY' }, () => loadAll());
  });

  $('resetLiveBtn').addEventListener('click', () => {
    if (!confirm('Reset all LIVE shadow trades, NQ preset comparisons, and logs? This cannot be undone.')) return;
    chrome.runtime.sendMessage({ type: 'RESET_SHADOW_LIVE' }, () => loadAll());
  });

  $('clearLogsBtn').addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'CLEAR_SHADOW_LOGS' }, () => loadAll());
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.lighterCatalog || changes.vestNqShadowJournal || changes.vestNqSettings) loadAll();
  });

  window.addEventListener('resize', renderAll);
  loadAll();
})();
