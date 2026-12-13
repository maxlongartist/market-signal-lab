// Build independent unpacked extensions so each network has its own journal and alarms.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const source = path.join(root, 'extension');
const variants = [
  {slug:'lighter-core',name:'Lighter Core',site:'https://app.lighter.xyz',api:'https://mainnet.zklighter.elliot.ai'},
  {slug:'lighter-robinhood',name:'Lighter Robinhood Chain',site:'https://robinhoodchain.lighter.xyz',api:'https://api.rh.lighter.xyz'}
];
for (const venue of variants) {
  const dest = path.join(root,'ports',venue.slug);
  const copy = f => fs.cpSync(path.join(source,f),path.join(dest,f),{recursive:true});
  const edit = (f,fn) => {const p=path.join(dest,f);fs.writeFileSync(p,fn(fs.readFileSync(p,'utf8')));};
  const read = f => fs.readFileSync(path.join(root,'lighter',f),'utf8');
  const shared = ['src/shared/config.js','src/shared/time-sessions.js'];
  const overlay = [...shared,'src/strategy/market-parser.js',...['axis-calibrator','canvas-renderer','tv-renderer'].map(n=>'src/injected/'+n+'.js'),'lighter/overlay.js'];
  for (const f of ['icons','src/shared','src/background','src/popup','src/journal','src/strategy','src/content/hud.js',...overlay.filter(f=>f.includes('/injected/'))]) copy(f);
  fs.cpSync(path.join(root,'lighter'),path.join(dest,'lighter'),{recursive:true});
  const manifest = JSON.parse(fs.readFileSync(path.join(source,'manifest.json')));
  manifest.name = venue.name + ' Shadow Scalper';
  manifest.description = 'Chart signals, background paper trading and a three-pillar journal for all active '+venue.name+' markets.';
  manifest.action.default_title = manifest.name;
  manifest.permissions = ['storage','alarms','tabs','unlimitedStorage'];
  const matches = [venue.site+'/*'];
  manifest.host_permissions = [...matches,venue.api+'/*'];
  manifest.content_scripts = [
    {matches,js:overlay,world:'MAIN',run_at:'document_start'},
    {matches,js:[...shared,'src/content/hud.js','lighter/chart.js'],run_at:'document_idle'}
  ];
  fs.writeFileSync(path.join(dest,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
  edit(shared[0],s=>s+'\nglobalThis.VestNQ.LighterVenue = '+JSON.stringify(venue)+';\nglobalThis.VestNQ.Config.DEFAULT_SETTINGS.hudLayout = "horizontal";\nglobalThis.VestNQ.Config.DEFAULT_SETTINGS.shadow.feeBps = 0;\n'+read('catalog.js'));
  edit('src/background/service-worker.js',s=>s+"\nimportScripts('../../lighter/provider.js');\n");
  const brand = s=>s.replaceAll('Vest NQ Scalper Pro',manifest.name).replaceAll('VEST SCALPER PRO',manifest.name.toUpperCase())
    .replaceAll('VEST SCALPER',venue.slug==='lighter-core'?'CORE SCALPER':'RH SCALPER')
    .replaceAll('Vest Markets',venue.name).replaceAll('Vest NQ',venue.name).replaceAll('Vest Prop','Paper Risk').replaceAll('Vest DLL','Paper DLL');
  edit('src/content/hud.js',brand);
  edit('src/journal/journal.html',s=>brand(s).replace(/Multi-Asset Forward Test \(.*?Audit/,'Spot and perpetual markets · Simulated fills')
    .replace(/(<select id="filterSymbol">)[\s\S]*?<\/select>/,'$1<option value="ALL">All Markets</option></select>'));
  edit('src/popup/popup.html',s=>brand(s).replace('v2.0','v'+manifest.version)
    .replace(/<div class="market-links">[\s\S]*?<\/div>/,'')
    .replace(/Equities · ES, NQ<br>.*?SOL/,'All active books · Equities, Commodities and Crypto')
    .replace('6 Core Markets Only','Listed markets only').replace('max="8" step="1"','step="1"')
    .replaceAll('https://next.vestmarkets.com/trade/NQ-PERP',venue.site+'/trade')
    .replace('Open next.vestmarkets.com/trade','Open '+new URL(venue.site).host+'/trade')
    .replace('Fee (bps / side)','Minimum simulated fee (bps / side)').replace('Slippage (NQ pts)','Slippage (price units)'));
  edit('src/popup/popup.js',s=>brand(s).replaceAll('/vestmarkets\\.com|vest\\.exchange/i.test(', 'isVenue(')
    .replace('  let current', '  const isVenue = url => url?.startsWith('+JSON.stringify(venue.site+'/')+');\n  let current')
    .replace('Math.min(Config.SUPPORTED_ASSET_IDS.length, Math.max(1, Math.trunc(Number($(\'shadowSlots\').value) || 1)))',"Math.max(1, Math.trunc(Number($('shadowSlots').value) || 1))")
    .replaceAll('vestmarkets.com/trade/NQ-PERP',new URL(venue.site).host+'/trade'));
  console.log(dest);
}
