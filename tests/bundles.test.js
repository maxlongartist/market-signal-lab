'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makeBrowserEnv(readyState = 'complete') {
  const appendedToBody = [];
  const docListeners = [];
  const winListeners = [];
  const runtimeListeners = [];
  const postedMessages = [];

  const bodyEl = { appendChild: (el) => { el.isConnected = true; appendedToBody.push(el); } };
  const docEl = { appendChild: (el) => { el.isConnected = true; appendedToBody.push(el); } };

  const sandbox = {
    console,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    Date, Math, Number, String, Boolean, Array, Object, Map, Set, WeakMap, JSON, RegExp, URL, Intl, Error, Promise,
    Event: function (t) { this.type = t; },
    MouseEvent: function (t, o) { this.type = t; Object.assign(this, o); },
    performance: { getEntriesByType: () => [] },
    document: {
      readyState,
      documentElement: docEl,
      body: readyState === 'loading' ? null : bodyEl,
      title: 'NQ-PERP | Vest Markets',
      visibilityState: 'visible',
      addEventListener: (ev, fn) => docListeners.push({ ev, fn }),
      createElement: (tag) => ({
        tag,
        id: '',
        className: '',
        innerHTML: '',
        textContent: '',
        style: { cssText: '' },
        dataset: {},
        classList: { add() {}, remove() {}, toggle() {} },
        attachShadow: () => ({ appendChild() {} }),
        querySelector: () => null,
        querySelectorAll: () => [],
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 300, height: 200 }),
        appendChild() {},
      }),
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    location: { href: 'https://next.vestmarkets.com/trade/NQ-PERP' },
    history: { pushState() {}, replaceState() {} },
    addEventListener: (ev, fn) => winListeners.push({ ev, fn }),
    postMessage: (m) => postedMessages.push(m),
    requestAnimationFrame: () => 1,
    chrome: {
      storage: { local: { get: (k, cb) => cb({}), set: () => {} } },
      runtime: {
        sendMessage: () => Promise.resolve({}),
        onMessage: { addListener: (fn) => runtimeListeners.push(fn) },
      },
    },
  };
  sandbox.window = sandbox;
  sandbox.top = sandbox;
  sandbox.globalThis = sandbox;
  return { sandbox, appendedToBody, docListeners, runtimeListeners, postedMessages, bodyEl };
}

test('dist/isolated-bundle.js executes cleanly, defines Config, mounts HUD, and answers PING', () => {
  const code = fs.readFileSync(path.join(__dirname, '../extension/dist/isolated-bundle.js'), 'utf8');
  const { sandbox, appendedToBody, runtimeListeners } = makeBrowserEnv('complete');
  const ctx = vm.createContext(sandbox);
  vm.runInContext(code, ctx, { filename: 'dist/isolated-bundle.js' });

  assert.ok(sandbox.VestNQ && sandbox.VestNQ.Config, 'VestNQ.Config must be defined');
  assert.equal(sandbox.VestNQ.Config.MESSAGE_SOURCE, 'VEST_NQ_SCALPER_PRO');
  assert.ok(appendedToBody.some((el) => el.id === 'vest-nq-scalper-hud-host'), 'HUD host should mount into DOM');

  let pongRes = null;
  for (const fn of runtimeListeners) {
    fn({ type: 'PING' }, {}, (res) => { pongRes = res; });
  }
  assert.ok(pongRes);
  assert.equal(pongRes.pong, true);
  assert.equal(pongRes.isTopFrame, true);
});

test('dist/main-bundle.js executes cleanly at document_start and posts BRIDGE_READY on DOMContentLoaded', () => {
  const code = fs.readFileSync(path.join(__dirname, '../extension/dist/main-bundle.js'), 'utf8');
  const { sandbox, docListeners, postedMessages, bodyEl } = makeBrowserEnv('loading');
  const ctx = vm.createContext(sandbox);
  vm.runInContext(code, ctx, { filename: 'dist/main-bundle.js' });

  assert.ok(sandbox.VestNQ && sandbox.VestNQ.SignalEngine, 'VestNQ.SignalEngine must be defined');
  sandbox.document.body = bodyEl;
  sandbox.document.readyState = 'interactive';
  for (const l of docListeners) {
    if (l.ev === 'DOMContentLoaded') l.fn();
  }
  assert.ok(
    postedMessages.some((m) => m && m.type === 'BRIDGE_READY' && m.payload.symbol === 'NQ-PERP'),
    'Should emit BRIDGE_READY with detected symbol NQ-PERP'
  );
});

test('dist/isolated-bundle.js handles Extension context invalidated synchronously without uncaught errors', () => {
  const code = fs.readFileSync(path.join(__dirname, '../extension/dist/isolated-bundle.js'), 'utf8');
  const intervals = [];
  const cleared = [];
  const { sandbox } = makeBrowserEnv('complete');
  sandbox.setInterval = (fn, ms) => {
    const id = intervals.length + 1;
    intervals.push({ id, fn, ms });
    return id;
  };
  sandbox.clearInterval = (id) => cleared.push(id);
  sandbox.chrome.runtime.id = 'test-ext-id';
  sandbox.chrome.storage.local.set = () => {
    throw new Error('Extension context invalidated.');
  };
  sandbox.chrome.runtime.sendMessage = () => {
    throw new Error('Extension context invalidated.');
  };

  const ctx = vm.createContext(sandbox);
  vm.runInContext(code, ctx, { filename: 'dist/isolated-bundle.js' });

  // Simulate heartbeat firing after extension reload (should catch cleanly & clear interval)
  assert.doesNotThrow(() => {
    for (const it of intervals) {
      if (it.ms === 20000) it.fn();
    }
  });
  assert.ok(cleared.length >= 1, 'Heartbeat interval should stop once extension context is invalidated');
});
