const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function setup() {
  const runtime = vm.createContext({});
  function load(file) {
    vm.runInContext(fs.readFileSync(path.join(__dirname,'..',file),'utf8'),runtime);
  }
  load('extension/src/shared/config.js');
  load('extension/src/shared/time-sessions.js');
  load('extension/src/strategy/shadow-trader.js');
  load('lighter/catalog.js');
  return runtime.VestNQ;
}
function book(symbol, id, kind = 'perp') {
  return {symbol,market_id:id,market_type:kind,status:'active',supported_price_decimals:3,taker_fee:'0.02'};
}
function token(symbol, asset_type, ...categories) {
  return {symbol,asset_type,categories};
}

test('catalog separates spot routes, index presets, stocks and commodity exposure', () => {
  const ns = setup();
  const metadata = {tokens:[token('SPX','CRYPTO'),token('US100','RWA'),token('BE','RWA','COMPUTE','STOCK'),
    token('SLV','RWA','ETF','COMMODITIES'),token('EURUSD','RWA','FX'),
    {...token('SPY','RWA','ETF'),backend_symbol:'rhSPY'}]};
  const perps = ['SPX','US100','BE','SLV','EURUSD'].map((s,i)=>book(s,i));
  const spot = book('rhSPY/USDC',2051,'spot');
  const rows = ns.LighterCatalog.marketsFrom({order_book_details:perps,spot_order_book_details:[spot]},metadata);
  ns.LighterCatalog.install(rows);
  assert.equal(ns.Config.getAssetProfile('SPX').pillar,'crypto');
  assert.equal(ns.Config.getAssetProfile('BE').pillar,'equity_index');
  assert.equal(ns.Config.getAssetProfile('SLV').pillar,'metals');
  assert.equal(ns.Config.getAssetProfile('EURUSD').pillar,'metals');
  assert.equal(ns.Config.isNQSymbol('US100'),true);
  assert.equal(ns.LighterCatalog.resolve('SPY_USDC'),'rhSPY/USDC');
  assert.equal(ns.Config.getAssetProfile('rhSPY/USDC').id,'book-2051');
});

test('live paper fills use separate market IDs, reject spot shorts and retain venue fees', () => {
  const ns = setup();
  const spot = book('ETH/USDG',2070,'spot');
  const rows = ns.LighterCatalog.marketsFrom({order_book_details:[book('ETH',0)],spot_order_book_details:[spot]}, {tokens:[token('ETH','CRYPTO')]});
  ns.LighterCatalog.install(rows);
  const s = ns.Config.deepMergeSettings(ns.Config.DEFAULT_SETTINGS,{shadow:{feeBps:0}});
  const trader = ns.ShadowTrader, journal = trader.createEmptyJournal();
  function signal(symbol, direction) {
    return {id:symbol+direction,time:1700000000,score:88,grade:'A+',entry:100,sl:direction==='long'?96:104,tp1:110,tp2:118,
      symbol,direction,shortTag:'test',feedSource:'Background 5m',timeframeSec:300};
  }
  assert.equal(trader.openShadowTrade(journal,signal('ETH/USDG','short'),s).opened,false);
  for (const symbol of ['ETH','ETH/USDG']) assert.equal(trader.openShadowTrade(journal,signal(symbol,'long'),s).opened,true);
  assert.equal(journal.trades[0].marketId,0);
  const t = journal.trades[1];
  assert.equal(t.marketId,2070); assert.equal(t.pillar,'crypto'); assert.equal(t.feeBps,2);
  trader.closeTradeAtPrice(journal,t,101,1700001000,'MANUAL',{feeBps:0});
  assert.equal(t.status,'CLOSED'); assert.ok(t.totalFees > t.notionalUSD*0.0003);
  assert.equal(journal.trades[0].status,'OPEN');
});
