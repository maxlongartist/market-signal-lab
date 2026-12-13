(function (root) {
  'use strict';

  if (root.__VEST_NQ_CONTENT_LOADED__) return;
  root.__VEST_NQ_CONTENT_LOADED__ = true;

  const ns = (root.VestNQ = root.VestNQ || {});
  const Config = ns.Config;
  const SOURCE = Config.MESSAGE_SOURCE;
  const isTopFrame = root === root.top;

  let currentSettings = Config.deepMergeSettings(Config.DEFAULT_SETTINGS, {});
  let hud = null;
  let lastRestPollTs = 0;
  let contextInvalidated = false;
  let heartbeatTimer = null;
  const urlSymMatch =
    root.location && root.location.pathname
      ? root.location.pathname.match(/\/trade\/([A-Za-z0-9._-]+)/i)
      : null;
  let activeSymbol = urlSymMatch ? decodeURIComponent(urlSymMatch[1]) : 'NQ-PERP';
  let activeTimeframeSec = 900;

  function handleContextInvalidated() {
    if (contextInvalidated) return;
    contextInvalidated = true;
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (hud && isTopFrame) {
      hud.updateAnalysis({
        ready: false,
        symbol: activeSymbol,
        reason: 'Extension reloaded — refresh this tab (⌘R) to reconnect v2.0.',
      });
    }
  }

  function isExtensionAlive() {
    if (contextInvalidated) return false;
    try {
      if (typeof chrome === 'undefined' || !chrome.runtime) return false;
      if ('id' in chrome.runtime && !chrome.runtime.id) {
        handleContextInvalidated();
        return false;
      }
      return true;
    } catch (_) {
      handleContextInvalidated();
      return false;
    }
  }

  function safeSendMessage(message, callback) {
    if (!isExtensionAlive() || typeof chrome.runtime.sendMessage !== 'function') {
      if (typeof callback === 'function') callback(null);
      return;
    }
    try {
      if (typeof callback === 'function') {
        chrome.runtime.sendMessage(message, (res) => {
          try {
            if (chrome.runtime && chrome.runtime.lastError) {
              const msg = String(chrome.runtime.lastError.message || '');
              if (/invalidated/i.test(msg)) handleContextInvalidated();
              callback(null);
              return;
            }
          } catch (_) {
            handleContextInvalidated();
            callback(null);
            return;
          }
          callback(res);
        });
      } else {
        const ret = chrome.runtime.sendMessage(message);
        if (ret && typeof ret.catch === 'function') {
          ret.catch((err) => {
            if (err && /invalidated/i.test(String(err.message || err))) {
              handleContextInvalidated();
            }
          });
        }
      }
    } catch (err) {
      if (err && /invalidated/i.test(String(err.message || err))) {
        handleContextInvalidated();
      }
      if (typeof callback === 'function') callback(null);
    }
  }

  function safeStorageGet(keys, cb) {
    if (!isExtensionAlive() || !chrome.storage || !chrome.storage.local) {
      cb(null);
      return;
    }
    try {
      chrome.storage.local.get(keys, (res) => {
        try {
          if (chrome.runtime && chrome.runtime.lastError) {
            cb(null);
            return;
          }
        } catch (_) {
          handleContextInvalidated();
          cb(null);
          return;
        }
        cb(res || null);
      });
    } catch (err) {
      if (err && /invalidated/i.test(String(err.message || err))) {
        handleContextInvalidated();
      }
      cb(null);
    }
  }

  function safeStorageSet(obj) {
    if (!isExtensionAlive() || !chrome.storage || !chrome.storage.local) return;
    try {
      chrome.storage.local.set(obj);
    } catch (err) {
      if (err && /invalidated/i.test(String(err.message || err))) {
        handleContextInvalidated();
      }
    }
  }

  function sendToPage(type, payload) {
    try {
      root.postMessage(
        {
          source: SOURCE,
          direction: 'TO_PAGE',
          type,
          payload,
        },
        '*'
      );
    } catch (_) {}
  }

  function loadSettings() {
    if (!isExtensionAlive() || !chrome.storage || !chrome.storage.local) {
      sendToPage('SET_SETTINGS', currentSettings);
      return;
    }
    safeStorageGet(['vestNqSettings'], (res) => {
      currentSettings = Config.deepMergeSettings(
        Config.DEFAULT_SETTINGS,
        res && res.vestNqSettings ? res.vestNqSettings : {}
      );
      sendToPage('SET_SETTINGS', currentSettings);
      if (hud) hud.updateSettings(currentSettings);
    });
  }

  function saveSettings(partialOrFull) {
    currentSettings = Config.deepMergeSettings(currentSettings, partialOrFull);
    sendToPage('SET_SETTINGS', currentSettings);
    if (hud) hud.updateSettings(currentSettings);
    safeStorageSet({ vestNqSettings: currentSettings });
    safeSendMessage({ type: 'SETTINGS_UPDATED', payload: currentSettings });
  }

  // Listen for messages from MAIN-world page-bridge in THIS frame
  root.addEventListener('message', (ev) => {
    const msg = ev && ev.data;
    if (!msg || msg.source !== SOURCE || msg.direction !== 'TO_CONTENT') return;

    switch (msg.type) {
      case 'BRIDGE_READY': {
        if (msg.payload && msg.payload.symbol) activeSymbol = msg.payload.symbol;
        if (msg.payload && msg.payload.timeframeSec) activeTimeframeSec = msg.payload.timeframeSec;
        sendToPage('SET_SETTINGS', currentSettings);
        break;
      }
      case 'CANDLES_CAPTURED': {
        if (msg.payload && msg.payload.symbol) activeSymbol = msg.payload.symbol;
        if (msg.payload && msg.payload.timeframeSec) activeTimeframeSec = msg.payload.timeframeSec;
        safeSendMessage({ type: 'CANDLES_CAPTURED', payload: msg.payload });
        break;
      }
      case 'LIVE_KLINE': {
        safeSendMessage({ type: 'LIVE_KLINE', payload: msg.payload });
        break;
      }
      case 'REQUEST_REST_SYNC': {
        const now = Date.now();
        if (now - lastRestPollTs < 2000) break;
        lastRestPollTs = now;
        if (msg.payload && msg.payload.symbol) activeSymbol = msg.payload.symbol;
        if (msg.payload && msg.payload.timeframeSec) activeTimeframeSec = msg.payload.timeframeSec;
        safeSendMessage({ type: 'REQUEST_REST_SYNC', payload: msg.payload });
        break;
      }
      case 'REQUEST_PEER_SYNC': {
        if (msg.payload && msg.payload.symbol) activeSymbol = msg.payload.symbol;
        if (msg.payload && msg.payload.timeframeSec) activeTimeframeSec = msg.payload.timeframeSec;
        safeSendMessage({ type: 'REQUEST_PEER_SYNC', payload: msg.payload });
        break;
      }
      case 'ANALYSIS_UPDATE': {
        if (hud && isTopFrame && !contextInvalidated) hud.updateAnalysis(msg.payload);
        safeSendMessage({ type: 'ANALYSIS_UPDATE', payload: msg.payload });
        break;
      }
      case 'NEW_SIGNAL_ALERT': {
        if (hud && isTopFrame && msg.payload && msg.payload.signal) {
          hud.notifyNewSignal(msg.payload.signal);
        }
        break;
      }
    }
  });

  // Listen for cross-frame broadcasts from the MV3 background service worker
  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    try {
      chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
        if (!msg || typeof msg !== 'object') return;
        switch (msg.type) {
          case 'PING':
            if (isTopFrame) {
              if (!hud) mountHudIfTop();
              sendResponse({ pong: true, isTopFrame: true });
            }
            break;
          case 'HYDRATE_CANDLES':
            sendToPage('HYDRATE_CANDLES', msg.payload);
            break;
          case 'HYDRATE_CONTEXT':
            sendToPage('HYDRATE_CONTEXT', msg.payload);
            break;
          case 'HYDRATE_LIVE_KLINE':
            sendToPage('HYDRATE_LIVE_KLINE', msg.payload);
            break;
          case 'APPLY_SETTINGS':
            currentSettings = Config.deepMergeSettings(Config.DEFAULT_SETTINGS, msg.payload || {});
            sendToPage('SET_SETTINGS', currentSettings);
            if (hud) hud.updateSettings(currentSettings);
            break;
          case 'HUD_ANALYSIS_SYNC':
            if (hud && isTopFrame) hud.updateAnalysis(msg.payload);
            break;
          case 'SHADOW_SUMMARY_UPDATE':
            sendToPage('SHADOW_SUMMARY_UPDATE', msg.payload);
            if (hud && isTopFrame) hud.updateShadowSummary(msg.payload);
            break;
          case 'FORCE_RECALIBRATE':
            sendToPage('FORCE_RECALIBRATE', {});
            break;
        }
      });
    } catch (_) {}
  }

  // Mount the Floating Shadow-DOM NQ Scalper HUD ONLY in the top window
  function mountHudIfTop() {
    if (!isTopFrame || !ns.ScalperHUD) return;
    hud = new ns.ScalperHUD({
      settings: currentSettings,
      onSettingsChange: (patch) => saveSettings(patch),
      onRecalibrate: () => {
        sendToPage('FORCE_RECALIBRATE', {});
        safeSendMessage({
          type: 'REQUEST_REST_SYNC',
          payload: { symbol: activeSymbol, timeframeSec: activeTimeframeSec },
        });
      },
      onOpenJournal: () => {
        safeSendMessage({ type: 'OPEN_JOURNAL_TAB' });
      },
      onRunReplay: (cb) => {
        safeSendMessage({ type: 'RUN_SHADOW_REPLAY' }, (res) => {
          if (typeof cb === 'function') cb(res);
        });
      },
    });
    hud.mount();
  }

  // Periodic background REST refresh heartbeat (every 20s) in case WS ticks pause
  if (isTopFrame) {
    heartbeatTimer = setInterval(() => {
      if (!isExtensionAlive()) return;
      if (!currentSettings.enabled) return;
      if (document.visibilityState !== 'visible') return;
      safeSendMessage({
        type: 'REQUEST_REST_SYNC',
        payload: { symbol: activeSymbol, timeframeSec: activeTimeframeSec },
      });
    }, 20000);
  }

  loadSettings();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountHudIfTop, { once: true });
  } else {
    mountHudIfTop();
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
