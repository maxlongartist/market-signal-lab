const test = require('node:test');
const assert = require('node:assert/strict');
const { stopTriggers } = require('../trader-confluence/model.js');
const stop = { coin: 'HYPE', side: 'B', orderType: 'Stop Market', triggerPx: '73.0',
  limitPx: '80.3', isTrigger: true, reduceOnly: true, isPositionTpsl: true, sz: '0.0' };
test('shows short stop triggers, including position-wide stops and distinct partial levels', () => {
  assert.deepEqual(stopTriggers([stop, stop, { ...stop, orderType: 'Stop Limit', triggerPx: '74' }],
    { coin: 'HYPE', size: -2000 }), [73, 74]);
});
test('excludes TP, pending children, other contracts, opening orders and invalid prices', () => {
  const orders = [{ orderType: 'Take Profit Market' }, { isTrigger: false, children: [stop] },
    { coin: 'xyz:HYPE' }, { reduceOnly: false }, { triggerPx: null }, { side: 'A' }];
  assert.deepEqual(stopTriggers(orders.map(o => ({ ...stop, ...o })), { coin: 'HYPE', size: -1 }), []);
  assert.deepEqual(stopTriggers([{ ...stop, side: 'A', triggerPx: '0.000012345' }, stop],
    { coin: 'HYPE', size: 1 }), [0.000012345]);
});
