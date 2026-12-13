const test = require('node:test');
const assert = require('node:assert/strict');
const {rank,qualified,hedgeRisk,fillRisk,snapshot,tier,marketStats,marketRank,positionChanges} = require('../trader-confluence/model');
const base = { sharpe: 0.75, ret: 0.04, dd: 0.25, pnl: 5000, accountValue:10000, monthlyVolume:100000 };
test('hard gates, up to 50, no dollar-size preference', () => {
  for (const bad of [{sharpe:0.749},{dd:0.251},{ret:0.039},{pnl:-1},{accountValue:9999}])
    assert.equal(qualified({...base,...bad}),false);
  assert.equal(rank([base]).length,1);
  assert.equal(rank(Array.from({length:62},(_,i)=>({...base,address:i,sharpe:i+2}))).length,50);
  const [a,b] = rank([base,{...base,pnl:9e8}]);
  assert.equal(a.score,b.score);
});
test('reject offsetting spot, stake, DEX legs, index spreads and balanced books', () => {
  const pos=(coin,size,usd=100)=>({coin,size,usd});
  assert.ok(hedgeRisk([pos('BTC',-1)],[{coin:'UBTC',total:0.3}]));
  assert.ok(hedgeRisk([pos('HYPE',-20)],[],20));
  assert.ok(hedgeRisk([pos('BTC',1),pos('xyz:BTC',-1,5)],[]));
  assert.ok(hedgeRisk([pos('xyz:XYZ100',1),pos('xyz:SP500',-1,10)],[]));
  assert.ok(hedgeRisk([pos('BTC',1),pos('ETH',-1)],[]));
  assert.equal(hedgeRisk([pos('xyz:XYZ100',1),pos('xyz:SP500',1)],[]),'');
});
test('passive round trips and insufficient history fail', () => {
  const fills=Array.from({length:40},(_,i)=>({coin:'ETH',sz:'1',px:'100',side:i%2?'B':'A',crossed:false}));
  assert.ok(fillRisk(fills));
  assert.ok(fillRisk([]));
  assert.equal(fillRisk(fills.map(x=>({...x,side:'B'}))),'');
});
test('stale, hedged, missing and removed wallets never vote', () => {
  const ts=Date.now();
  const ranking={policy:4,end:ts,leaders:['a','b','c','d'].map(address=>({address,weight:1}))};
  const positions={checks:{a:{ts},b:{ts,reason:'Index spread'},c:{ts:ts-430000},e:{ts}},
    rows:['a','b','c','d','e'].map(address=>({address,coin:'BTC',size:1}))};
  const s=snapshot({ranking,positions},'BTC');
  assert.equal(s.covered,1);assert.equal(s.long,1);
});

const vm = require('node:vm');
const fs = require('node:fs');
function worker(state, getJSON) {
  const event = { addListener() {} };
  const ctx=vm.createContext({importScripts(){},chrome:{
    storage:{local:{get:async()=>structuredClone(state),set:async v=>Object.assign(state,structuredClone(v))}},
    runtime:{onInstalled:event,onStartup:event,onMessage:event},
    alarms:{get:async()=>true,onAlarm:event}
  }});
  vm.runInContext(['model','audit','worker'].map(f=>fs.readFileSync(require.resolve('../trader-confluence/'+f+'.js'),'utf8')).join('\n'),ctx);
  if (getJSON) ctx.getJSON=getJSON;
  return ctx;
}
test('rotation checks all 50 and removes a newly hedged wallet',async()=>{
  const state={};
  let hedge=false;
  const ctx=worker(state,async (_,q)=>q.type==='spotClearinghouseState'
    ? {balances:hedge?[{coin:'UBTC',total:1}]:[]}
    : {assetPositions:[{position:{coin:'BTC',szi:-1,positionValue:45000}}]});
  const ranking={policy:4,published:1,end:Date.now(),leaders:Array.from({length:50},(_,i)=>({address:'w'+i,weight:1,audited:1,staked:0}))};
  for(let i=0;i<5;i++) await ctx.refreshPositions(ranking,{dexs:['']},false);
  assert.equal(snapshot({...state,ranking},'BTC').short,50);
  state.positions.checks.w0.ts-=120000;
  hedge=true;
  await ctx.refreshPositions(ranking,{dexs:['']},false);
  assert.equal(snapshot({...state,ranking},'BTC').short,49);
  assert.equal(state.positions.checks.w0.reason,'Spot or staking offset');
});
test('broad scan publishes before completion and resumes after rate limiting',async()=>{
  const state={wide:true};
  const leaderboardRows=Array.from({length:19},(_,i)=>({ethAddress:'0x'+String(i).padStart(40,'0'),
    accountValue:200000,windowPerformances:['allTime','month','week','day'].map(k=>[k,{pnl:123,roi:1,vlm:200000}])}));
  let retry=true;
  const ctx=worker(state,async (_,q)=>{
    if(!q)return {leaderboardRows};
    if(q.user===leaderboardRows[7].ethAddress&&retry){retry=false;throw Error('Hyperliquid HTTP 429')}
    return [];
  });
  ctx.score=()=>({...base});
  ctx.audit=async()=>({reason:'',audited:1,staked:0});
  const seed={policy:4,end:Date.now(),leaders:[]};
  for(let i=0;i<7;i++)await ctx.screen(state.ranking||seed,{dexs:['']});
  assert.equal(state.ranking.leaders.length,7);
  await assert.rejects(ctx.screen(state.ranking,{dexs:['']}),/429/);
  assert.equal(state.job.index,7);
  for(let i=7;i<19;i++)await ctx.screen(state.ranking,{dexs:['']});
  assert.equal(state.ranking.complete,true);
  assert.equal(state.ranking.leaders.length,19);
  assert.equal(state.job,null);
});
test('repeated paired index executions flag a spread even after exits',()=>{
  const fills=Array.from({length:20},(_,i)=>({coin:i%2?'xyz:XYZ100':'xyz:SP500',sz:1,
    px:100,side:i%2?'A':'B',time:1000*i,crossed:true}));
  assert.equal(fillRisk(fills),'Repeated paired trades');
  assert.equal(fillRisk(fills.map(x=>({...x,side:'B'}))),'');
});
test('highest qualifying tier, 4/6 bonus and three distinct wallet minimum',()=>{
  const elite={...base,accountValue:50000,sharpe:2,ret:.15,dd:.15};
  assert.equal(tier(elite).weight,3);
  assert.equal(tier({...elite,accountValue:25000}).weight,2);
  assert.equal(tier({...elite,dd:.21}).weight,1);
  const [a,b]=rank([{...elite,goodMonths:3},{...elite,goodMonths:4}]);
  assert.equal(a.score-b.score,10);
  const ts=Date.now(), ranking={policy:4,end:ts,leaders:[3,1,1].map((weight,address)=>({address,weight}))};
  const positions={checks:[{ts},{ts},{ts}],rows:[{address:0,coin:'BTC',size:2}]};
  assert.equal(snapshot({ranking,positions},'BTC').consensus,'No consensus');
  positions.rows.push({address:1,coin:'BTC',size:-10},{address:2,coin:'BTC',size:-20});
  const snap=snapshot({ranking,positions},'BTC');
  assert.equal(snap.consensus,'Long lean'); assert.equal(snap.shortPoints,2);
});
test('market ranks count distinct close orders, apply fees and exclude out-of-window fills',()=>{
  const end=Date.now();
  const fills=Array.from({length:6},(_,i)=>({coin:'BTC',feeToken:'USDC',time:end-100,
    oid:Math.min(4,i),sz:'2',px:'500',fee:1,closedPnl:2,dir:'Close Long'}));
  const stats=marketStats([...fills,{...fills[0],time:end,closedPnl:999}],end);
  assert.equal(stats.BTC.closes,5);assert.equal(stats.BTC.pnl,6);assert.equal(stats.BTC.bps,10);
  assert.equal(marketRank([{score:90},{stats,score:25}],'BTC')[0].score,25);
});
test('book changes compare signed quantities including exits and reversals',()=>{
  const rows=sizes=>sizes.map((size,i)=>({coin:'x'+i,size})).filter(x=>x.size);
  assert.deepEqual(positionChanges(rows([1,-2,0,1,-1]),rows([2,-1,-1,-1,0])),
    {x0:'Added',x1:'Reduced',x2:'Opened',x3:'Reversed',x4:'Exited short'});
});
test('same-side subaccounts pass without extra votes, opposing subaccounts fail',async()=>{
  const ctx=worker({},()=>{});
  const position=szi=>({position:{coin:'BTC',szi,positionValue:100}});
  const req=async q=>q.type==='spotClearinghouseState'?{balances:[]}:{assetPositions:[position(1)]};
  const book=size=>ctx.inspectBook('w',[''],0,req,[{spotState:{balances:[]},
    clearinghouseState:{assetPositions:[position(size)]}}]);
  assert.equal((await book(1)).reason,'');assert.equal((await book(1)).rows.length,1);
  assert.equal((await book(-1)).reason,'Opposite perp legs');
});
test('six rolling month comparisons ignore deposits and count profitable months',()=>{
  const end=Date.UTC(2026,11,6), day=86400000, accountValueHistory=[],pnlHistory=[];
  let pnl=0;
  for(let i=190;i>=0;i--){
    const t=end-i*day;
    pnl+=i%9===0?2:1;
    accountValueHistory.push([t,20000+pnl+(i<90?2000:0)]);
    pnlHistory.push([t,pnl]);
  }
  const result=require('../trader-confluence/model').score([['perpAllTime',{accountValueHistory,pnlHistory}]],end);
  assert.equal(result.goodMonths,6);
  assert.ok(result.pnl<300);
});
test('relaxed tiers enforce volume, capital and unchanged drawdown limits',()=>{
  const proven={...base,sharpe:1.25,ret:.08,dd:.20,accountValue:20000,monthlyVolume:75000};
  assert.equal(tier(proven).tier,'Proven');
  for(const patch of [{sharpe:1.249},{ret:.079},{dd:.201},{accountValue:19999},{monthlyVolume:74999}])
    assert.equal(tier({...proven,...patch}).tier,'Watchlist');
  assert.equal(tier({...base,monthlyVolume:50000}).tier,'Watchlist');
  assert.equal(tier({...base,monthlyVolume:49999}),null);
  assert.equal(tier({...proven,sharpe:2,dd:.15,ret:.15,accountValue:50000,monthlyVolume:99999}).tier,'Proven');
});
test('large leaderboard gets a longer download deadline than wallet requests',async()=>{
  const ctx=worker({});
  const deadlines=[];
  ctx.AbortSignal={timeout:ms=>deadlines.push(ms)};
  ctx.fetch=async()=>({ok:true,json:async()=>({})});
  await ctx.getJSON('https://stats-data.hyperliquid.xyz/Mainnet/leaderboard');
  await ctx.getJSON('https://api.hyperliquid.xyz/info',{type:'portfolio'});
  assert.deepEqual(deadlines,[60000,12000]);
});
test('position refresh preserves failed scan warning until screening succeeds',async()=>{
  const state={ranking:{policy:4,leaders:[]},markets:{ts:Date.now(),dexs:[]}};
  const ctx=worker(state,async()=>{throw Error('timeout')});
  ctx.chrome.storage.local.remove=async key=>{delete state[key]};
  await ctx.update();
  assert.match(state.feedError,/Leaderboard download failed/);
  await ctx.update(true);
  assert.match(state.feedError,/Leaderboard download failed/);
  ctx.screen=async()=>{};
  await ctx.update();
  assert.equal(state.feedError,undefined);
});
