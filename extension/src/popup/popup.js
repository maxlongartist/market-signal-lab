(function () {
  'use strict';

  const Config = window.VestNQ.Config;
  let current = Config.deepMergeSettings(Config.DEFAULT_SETTINGS, {});

  const $ = (id) => document.getElementById(id);

  function renderScanStatus(status) {
    $('scanStatus').textContent = status ? `${new Date(status.ts).toLocaleTimeString()} · ${Object.entries(status.results)
      .map(([id, state]) => `${id}: ${state}`).join(' · ')}` : 'Waiting for first scan';
  }
  chrome.storage.local.get('vestNqScanStatus', res => renderScanStatus(res.vestNqScanStatus));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.vestNqScanStatus) renderScanStatus(changes.vestNqScanStatus.newValue);
  });

  function renderForm() {
    $('layerFib').checked = current.layers.fibonacci;
    $('pbElliott').checked = current.elliottEnabled;
    $('enabled').checked = current.enabled;
    $('minGrade').value = current.minGrade;
    $('orbMinutes').value = String(current.orbMinutes);
    $('vwapAnchor').value = current.vwapAnchor;
    $('renderMode').value = current.renderMode;

    $('pbSmtSweep').checked = current.playbooks.smtSweep !== false;
    $('pbVpReclaim').checked = current.playbooks.vpReclaim !== false;
    $('pbVolSqueeze').checked = current.playbooks.volSqueeze !== false;
    $('pbSweepFvg').checked = current.playbooks.sweepFvg;
    $('pbNyOrb').checked = current.playbooks.nyOrb;
    $('pbVwapPb').checked = current.playbooks.vwapPullback;
    $('pbExtreme').checked = Boolean(current.playbooks.extremeRevert);

    $('requireKeyLocation').checked = current.requireKeyLocation !== false;
    $('avoidLunchChop').checked = current.avoidLunchChop;
    $('showFormingPreview').checked = current.showFormingPreview;
    $('onlySupportedAssets').checked = Boolean(current.onlySupportedAssets);
    $('soundEnabled').checked = current.soundEnabled;

    $('accountSize').value = current.propRisk.accountSize;
    $('riskPerTradePct').value = current.propRisk.riskPerTradePct;
    $('dailyLossLimitPct').value = current.propRisk.dailyLossLimitPct;
    $('maxStopPoints').value = current.propRisk.maxStopPoints;

    const sh = current.shadow || Config.DEFAULT_SETTINGS.shadow;
    $('shadowRiskCap').value = sh.riskCapPct;
    $('shadowSlots').value = sh.scannerPositionLimit;
    $('shadowEnabled').checked = Boolean(sh.enabled);
    $('shadowUseAssetSlip').checked = sh.useAssetSlippage !== false;
    $('shadowAllowFlip').checked = Boolean(sh.allowOppositeFlip);
    $('shadowMinGrade').value = sh.minGrade || 'A';
    $('shadowScaleMode').value = sh.scaleOutMode || 'partial_be';
    $('shadowSlippage').value = sh.slippagePoints ?? 0.5;
    $('shadowSlippage').disabled = sh.useAssetSlippage !== false;
    $('shadowFeeBps').value = sh.feeBps ?? 2;

    $('layerSignals').checked = current.layers.signals;
    $('layerTradeBoxes').checked = current.layers.tradeBoxes;
    $('layerVp').checked = current.layers.volumeProfile !== false;
    $('layerSmt').checked = current.layers.smt !== false;
    $('layerSqueeze').checked = current.layers.squeeze !== false;
    $('layerFvg').checked = current.layers.fvg;
    $('layerOb').checked = current.layers.orderBlocks;
    $('layerOrb').checked = current.layers.orb;
    $('layerVwap').checked = current.layers.vwap;
    $('layerEma').checked = current.layers.emaRibbon;
    $('layerLiq').checked = current.layers.liquidity;

    $('shadowSlippage').disabled = $('shadowUseAssetSlip').checked;
    updateRiskSummary();
  }

  function updateRiskSummary() {
    const acct = Number($('accountSize').value) || 50000;
    const riskPct = Number($('riskPerTradePct').value) || 0.5;
    const dllPct = Number($('dailyLossLimitPct').value) || 3.0;
    const riskUsd = Math.round((acct * riskPct) / 100);
    const dllUsd = Math.round((acct * dllPct) / 100);
    const shots = riskPct > 0 ? Math.floor(dllPct / riskPct) : 0;
    $('riskSummary').textContent = `Risk: $${riskUsd.toLocaleString()}/trade • DLL: $${dllUsd.toLocaleString()} (${shots} max losses/day)`;
  }

  function collectAndSave() {
    current = Config.deepMergeSettings(current, {
      enabled: $('enabled').checked,
      minGrade: $('minGrade').value,
      orbMinutes: Number($('orbMinutes').value) || 15,
      vwapAnchor: $('vwapAnchor').value,
      renderMode: $('renderMode').value,
      requireKeyLocation: $('requireKeyLocation').checked,
      avoidLunchChop: $('avoidLunchChop').checked,
      showFormingPreview: $('showFormingPreview').checked,
      onlySupportedAssets: $('onlySupportedAssets').checked,
      soundEnabled: $('soundEnabled').checked,
      elliottEnabled: $('pbElliott').checked,
      playbooks: {
        smtSweep: $('pbSmtSweep').checked,
        vpReclaim: $('pbVpReclaim').checked,
        volSqueeze: $('pbVolSqueeze').checked,
        sweepFvg: $('pbSweepFvg').checked,
        nyOrb: $('pbNyOrb').checked,
        vwapPullback: $('pbVwapPb').checked,
        extremeRevert: $('pbExtreme').checked,
      },
      propRisk: {
        accountSize: Number($('accountSize').value) || 50000,
        riskPerTradePct: Number($('riskPerTradePct').value) || 0.5,
        dailyLossLimitPct: Number($('dailyLossLimitPct').value) || 3.0,
        maxStopPoints: Number($('maxStopPoints').value) || 180,
      },
      shadow: {
        enabled: $('shadowEnabled').checked,
        riskCapPct: Math.max(0.01, Number($('shadowRiskCap').value) || 0.1),
        scannerPositionLimit: Math.min(Config.SUPPORTED_ASSET_IDS.length, Math.max(1, Math.trunc(Number($('shadowSlots').value) || 1))),
        useAssetSlippage: $('shadowUseAssetSlip').checked,
        allowOppositeFlip: $('shadowAllowFlip').checked,
        minGrade: $('shadowMinGrade').value,
        scaleOutMode: $('shadowScaleMode').value,
        slippagePoints: Math.max(0, Number($('shadowSlippage').value) || 0),
        feeBps: Math.max(0, Number($('shadowFeeBps').value) || 0),
      },
      layers: {
        fibonacci: $('layerFib').checked,
        signals: $('layerSignals').checked,
        tradeBoxes: $('layerTradeBoxes').checked,
        volumeProfile: $('layerVp').checked,
        smt: $('layerSmt').checked,
        squeeze: $('layerSqueeze').checked,
        fvg: $('layerFvg').checked,
        orderBlocks: $('layerOb').checked,
        orb: $('layerOrb').checked,
        vwap: $('layerVwap').checked,
        emaRibbon: $('layerEma').checked,
        liquidity: $('layerLiq').checked,
      },
    });
    $('shadowSlippage').disabled = $('shadowUseAssetSlip').checked;
    updateRiskSummary();
    chrome.storage.local.set({ vestNqSettings: current });
    chrome.runtime.sendMessage({ type: 'SETTINGS_UPDATED', payload: current }).catch(() => {});
  }

  function refreshLiveStatus() {
    chrome.runtime.sendMessage({ type: 'GET_TAB_STATE' }, (res) => {
      if (chrome.runtime.lastError || !res) return;
      const pill = $('statusPill');
      const meta = $('statusMeta');
      const a = res.analysis;
      const url = res.url || '';
      const isVestTab = /vestmarkets\.com|vest\.exchange/i.test(url);

      if (res.shadowSummary) {
        const sh = res.shadowSummary;
        const box = $('shadowSummaryBox');
        if (box) {
          const src = sh.live.closedCount > 0 || sh.live.openCount > 0 ? sh.live : sh.all;
          const tag = sh.live.closedCount > 0 || sh.live.openCount > 0 ? 'LIVE' : 'ALL';
          const pnlSign = src.netPnl >= 0 ? '+' : '-';
          box.textContent = `${tag}: ${src.wins}W-${src.losses}L (${src.winRate ?? '--'}%) • ${pnlSign}$${Math.abs(src.netPnl).toFixed(0)} (${src.totalR >= 0 ? '+' : ''}${src.totalR}R) • Open: ${src.openCount}`;
        }
      }

      if (a && a.ready) {
        pill.textContent = 'LIVE';
        pill.classList.add('live');
        const tfLabel = a.timeframeSec ? `${Math.round(a.timeframeSec / 60)}m` : '';
        meta.textContent = `${a.symbol} ${tfLabel} • ${a.barCount} bars • ${a.renderSource || 'syncing'}`;
      } else if (a) {
        pill.textContent = 'SYNCING';
        pill.classList.remove('live');
        meta.textContent = a.reason || res.lastFetchDiag || 'Loading chart candles...';
      } else if (res.injected) {
        pill.textContent = 'ATTACHED';
        pill.classList.remove('live');
        meta.textContent = res.lastFetchDiag || 'Attached — click Sync to pull candles';
      } else if (isVestTab) {
        pill.textContent = 'ATTACHING';
        pill.classList.remove('live');
        meta.textContent = 'Injecting into active Vest chart...';
      } else {
        pill.textContent = 'STANDBY';
        pill.classList.remove('live');
        meta.textContent = 'Open vestmarkets.com/trade/NQ-PERP';
      }
    });
  }

  function autoAttachIfVestTab() {
    chrome.runtime.sendMessage({ type: 'GET_TAB_STATE' }, (res) => {
      if (chrome.runtime.lastError || !res) return;
      const isVestTab = /vestmarkets\.com|vest\.exchange/i.test(res.url || '');
      if (isVestTab && (!res.injected || !res.analysis || !res.analysis.ready)) {
        chrome.runtime.sendMessage({ type: 'ENSURE_INJECTED' }, (inj) => {
          if (inj && !inj.ok && inj.error) {
            $('statusPill').textContent = 'ERR';
            $('statusMeta').textContent = inj.error;
          }
          setTimeout(refreshLiveStatus, 450);
          setTimeout(refreshLiveStatus, 1400);
          setTimeout(refreshLiveStatus, 2800);
        });
      }
    });
  }

  chrome.storage.local.get(['vestNqSettings'], (res) => {
    current = Config.deepMergeSettings(
      Config.DEFAULT_SETTINGS,
      res && res.vestNqSettings ? res.vestNqSettings : {}
    );
    renderForm();
    refreshLiveStatus();
    autoAttachIfVestTab();
  });

  document.querySelectorAll('input, select').forEach((el) => {
    el.addEventListener('change', collectAndSave);
  });

  $('recalibrateBtn').addEventListener('click', () => {
    $('recalibrateBtn').textContent = '⟳ ...';
    chrome.runtime.sendMessage({ type: 'ENSURE_INJECTED' }, (inj) => {
      if (inj && !inj.ok && inj.error) {
        $('statusPill').textContent = 'ERR';
        $('statusMeta').textContent = inj.error;
      }
      chrome.runtime.sendMessage({ type: 'RECALIBRATE_TAB' }).catch(() => {});
      setTimeout(() => {
        $('recalibrateBtn').textContent = '✓ Synced';
        refreshLiveStatus();
      }, 700);
      setTimeout(() => {
        $('recalibrateBtn').textContent = '⟳ Sync';
        refreshLiveStatus();
      }, 2200);
    });
  });

  $('openJournalBtn').addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'OPEN_JOURNAL_TAB' }).catch(() => {});
  });

  $('popupReplayBtn').addEventListener('click', () => {
    $('popupReplayBtn').textContent = '⟳ Running...';
    chrome.runtime.sendMessage({ type: 'RUN_SHADOW_REPLAY' }, (res) => {
      $('popupReplayBtn').textContent =
        res && res.ok ? `✓ ${res.openedCount} trades` : (res && res.error ? 'Sync chart first' : 'No signals');
      refreshLiveStatus();
      setTimeout(() => ($('popupReplayBtn').textContent = '▶ Replay Chart'), 2200);
    });
  });

  $('resetBtn').addEventListener('click', () => {
    current = Config.deepMergeSettings(Config.DEFAULT_SETTINGS, {});
    renderForm();
    chrome.storage.local.set({ vestNqSettings: current });
    chrome.runtime.sendMessage({ type: 'SETTINGS_UPDATED', payload: current }).catch(() => {});
  });
})();
