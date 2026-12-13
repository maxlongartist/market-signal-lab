'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Config = require('../extension/src/shared/config');
const engine = require('../extension/src/strategy/signal-engine');
const tr = require('../extension/src/strategy/shadow-trader');

function fixture() {
  const settings = Config.deepMergeSettings(Config.DEFAULT_SETTINGS, {
    shadow:{useAssetSlippage:false,slippagePoints:0,feeBps:0}
  });
  const bars = Array.from({length:35}, (_,i) => ({time:1796000100+i*300,open:50000,
    high:50000,low:50000,close:50000,volume:10}));
  const sig = {time:bars.at(-2).time,id:'btc1',direction:'long',score:90,grade:'A+',
    entry:50000,sl:49900,tp1:50150,tp2:50280,shortTag:'test'};
  const data = {ready:true,symbol:'BTC-PERP',timeframeSec:300,feedSource:'Background 5m',
    observedAt:bars.at(-1).time+30,signals:[sig],strictSignals:[sig]};
  const journal = tr.createEmptyJournal();
  return {settings,bars,data,journal,scan:()=>tr.processScanner(journal,data,bars,settings)};
}

test('scanner caps paper risk, deduplicates, and benchmarks only completed pairs',()=>{
  const {journal:j,scan,bars,data} = fixture();
  scan(); scan();
  assert.equal(j.trades.length,1);
  assert.equal(j.trades[0].riskDollars,50);
  assert.equal(j.experiment.original.trades.length,1);
  assert.equal(j.experiment.opposite.trades.length,1);
  assert.equal(tr.directionBenchmark(j).count,0);
  bars.push({...bars.at(-1),time:bars.at(-1).time+300,high:50300,close:50300});
  data.observedAt += 300;
  scan();
  const b = tr.directionBenchmark(j,'BTC');
  assert.equal(b.count,1);
  assert.ok(b.actual > 2);
  assert.equal(b.coin,(b.actual-1)/2);
  assert.equal(tr.directionBenchmark(j,'ETH').count,0);
});

test('original book retains signals rejected by freshness, price or stricter crypto rules',()=>{
  for(const edit of [f=>f.data.observedAt+=91,f=>f.bars.at(-1).close-=31,f=>f.data.strictSignals=[]]){
    const f=fixture(); edit(f); f.scan();
    assert.equal(f.journal.trades.length,0);
    assert.equal(f.journal.experiment.original.trades.length,1);
  }
});

test('rolling cooldown expires and open risk counts against the daily limit',()=>{
  const {journal:j,settings,data} = fixture();
  const sig={...data.signals[0],symbol:data.symbol,observedPrice:50000,signalTime:data.signals[0].time,
    time:data.observedAt,timeframeSec:300};
  const block=()=>tr.scannerBlock(j,sig,settings);
  j.trades=Array.from({length:3},()=>({mode:'LIVE',status:'CLOSED',guarded:true,netPnl:-51,closedAt:sig.time-30}));
  assert.match(block(),/Three losses/);
  sig.time+=3600; sig.signalTime+=3600;
  assert.equal(block(),null);
  j.trades.push({mode:'LIVE',status:'OPEN',riskDollars:1500});
  assert.match(block(),/Daily risk/);
});

test('SMT correlation requires synchronized consecutive returns',()=>{
  const bars=Array.from({length:49},(_,i)=>({time:i*300,close:100+i%7}));
  const peer=new Map(bars.map(b=>[b.time,2*b.close]));
  assert.ok(engine.peerCorrelation(bars,peer,48,300)>0.99);
  peer.delete(300);
  assert.equal(engine.peerCorrelation(bars,peer,48,300),null);
});
