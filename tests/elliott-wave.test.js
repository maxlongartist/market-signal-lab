const test = require('node:test');
const assert = require('node:assert/strict');
const Config = require('../extension/src/shared/config');
const {elliottImpulse} = require('../extension/src/strategy/structure');
const profile = Config.getAssetProfile('NQ-PERP');
const settings = Config.deepMergeSettings(Config.DEFAULT_SETTINGS,{elliottEnabled:true,layers:{fibonacci:true}});

function fixture(mirror = false) {
  const prices = [102,100,103,106,110,108,107,105,106,108,111,116,122,119,117,115,117,119,124,127,125,124];
  const bars = prices.map((p,i) => ({time:1000+i*60,open:p,close:p,high:p+0.25,low:p-0.25}));
  if (mirror) for (const bar of bars) {
    [bar.open,bar.close,bar.high,bar.low] = [200-bar.open,200-bar.close,200-bar.low,200-bar.high];
  }
  const swings = {highs:[],lows:[]};
  for (const [n,index] of [1,4,7,12,15,19].entries()) {
    const high = Boolean(n%2) !== mirror;
    swings[high?'highs':'lows'].push({index,confirmedAt:index+2,time:bars[index].time,price:bars[index][high?'high':'low']});
  }
  return {bars,swings};
}
for (const mirror of [false,true]) test('confirmed wave counts and first breakout '+(mirror?'short':'long'),()=>{
  const {bars,swings}=fixture(mirror);
  const at = i=>elliottImpulse(bars,swings,i,profile,settings);
  assert.equal(at(8).display.wave,null);
  assert.equal(at(9).display.wave.phase,'Watching W3');
  assert.equal(at(9).entries.size,0);
  const {entries,display}=at(10);
  assert.deepEqual([...entries.keys()],[10]);
  const w=display.wave;
  assert.equal(w.sign,mirror?-1:1);
  assert.equal(w.tp1,Config.roundToTick(w.points[2].price+w.sign*10.5*1.618,profile));
  assert.equal(w.tp2,Config.roundToTick(w.points[2].price+w.sign*10.5*2.618,profile));
  assert.deepEqual(at(21).entries.get(10),entries.get(10));
  assert.equal(at(21).display.wave.points.length,6);
  assert.equal(at(21).entries.size,1);
});
test('fib alone follows the last confirmed leg and wave invalidation cancels a setup',()=>{
  const {bars,swings}=fixture();
  const fib=elliottImpulse(bars,swings,9,profile,{...settings,elliottEnabled:false}).display;
  assert.equal(fib.wave,null);
  assert.deepEqual(fib.levels.map(l=>l.label),['Fib 38.2%','Fib 50.0%','Fib 61.8%','Fib 78.6%']);
  const waveOnly=elliottImpulse(bars,swings,9,profile,{...settings,layers:{fibonacci:false}}).display;
  assert.deepEqual(waveOnly.levels.map(l=>l.label),['EW trigger','EW T1','EW T2']);
  bars[10].low=98;
  const broken=elliottImpulse(bars,swings,10,profile,settings);
  assert.equal(broken.display.wave,null);
  assert.equal(broken.entries.size,0);
});

test('strategy-off suppresses wave entries while the Fibonacci display stays independent',()=>{
  const engine=require('../extension/src/strategy/signal-engine');
  let seed=10, price=20000;
  const random=()=>((seed=(Math.imul(1664525,seed)+1013904223)>>>0)/4294967296);
  const bars=Array.from({length:500},(_,i)=>{
    const open=price;
    price+=(random()-0.49)*15;
    return {time:1781010000+i*300,open,close:price,high:Math.max(price,open)+random()*3,
      low:Math.min(price,open)-random()*3,volume:400+random()*400};
  });
  const options={symbol:'NQ-PERP',timeframeSec:300};
  const config={...settings,minGrade:'C',playbooks:Object.fromEntries(Object.keys(settings.playbooks).map(id=>[id,false]))};
  const signals=engine.analyze(bars,config,options).signals;
  assert.ok(signals.length>0);
  assert.ok(signals.every(s=>s.playbookId==='elliottWave'));
  const clean=engine.analyze(bars,{...config,layers:{fibonacci:false}},options);
  assert.deepEqual(clean.signals,signals);
  const fibOnly=engine.analyze(bars,{...config,elliottEnabled:false},options);
  assert.equal(fibOnly.signals.length,0);
  assert.equal(fibOnly.elliott.levels.length,4);
});
