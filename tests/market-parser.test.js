'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const MarketParser = require('../extension/src/strategy/market-parser');

test('parseKlinesPayload handles Vest / Binance array klines and ms timestamps', () => {
  const payload = [
    [1781097000000, '21400.25', '21412.50', '21398.00', '21410.00', '1250.5'],
    [1781097060000, '21410.00', '21420.00', '21408.25', '21418.75', '980.0'],
  ];
  const parsed = MarketParser.parseKlinesPayload(payload);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].time, 1781097000);
  assert.equal(parsed[0].open, 21400.25);
  assert.equal(parsed[1].close, 21418.75);
  assert.equal(parsed[1].volume, 980);
});

test('parseKlinesPayload handles TradingView UDF columnar history payload', () => {
  const udf = {
    s: 'ok',
    t: [1781097000, 1781097060],
    o: [21400, 21410],
    h: [21415, 21425],
    l: [21395, 21405],
    c: [21410, 21422],
    v: [700, 950],
  };
  const parsed = MarketParser.parseKlinesPayload(udf);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].high, 21415);
  assert.equal(parsed[1].close, 21422);
});

test('parseWebSocketMessage decodes Vest kline and trade streams', () => {
  const klineMsg = JSON.stringify({
    channel: 'NDX-USD-PERP@kline_1m',
    data: [1781097120000, '21422.0', '21435.0', '21420.0', '21431.5', '1420'],
  });
  const parsedKline = MarketParser.parseWebSocketMessage(klineMsg);
  assert.equal(parsedKline.type, 'kline');
  assert.equal(parsedKline.symbol, 'NDX-USD-PERP');
  assert.equal(parsedKline.intervalSec, 60);
  assert.equal(parsedKline.candle.close, 21431.5);

  const tradeMsg = JSON.stringify({
    channel: 'NDX-USD-PERP@trades',
    data: [{ price: '21433.25', qty: '15', side: 'BUY', time: 1781097125000 }],
  });
  const parsedTrade = MarketParser.parseWebSocketMessage(tradeMsg);
  assert.equal(parsedTrade.type, 'trade');
  assert.equal(parsedTrade.trades[0].price, 21433.25);
  assert.equal(parsedTrade.trades[0].side, 'buy');
});

test('parseUrlHints extracts symbol and timeframe from Vest URLs', () => {
  const tradeHints = MarketParser.parseUrlHints('https://next.vestmarkets.com/trade/NDX-USD-PERP');
  assert.equal(tradeHints.symbol, 'NDX-USD-PERP');

  const apiHints = MarketParser.parseUrlHints(
    'https://server-prod.hz.vestmarkets.com/v2/klines?symbol=NDX-USD-PERP&interval=5m&limit=500'
  );
  assert.equal(apiHints.symbol, 'NDX-USD-PERP');
  assert.equal(apiHints.intervalSec, 300);
  assert.equal(apiHints.isKlinesEndpoint, true);
});
