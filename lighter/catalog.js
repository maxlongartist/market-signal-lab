(function (ns) {
  const { Config, LighterVenue: venue } = ns;
  const profiles = new Map();
  const routes = new Map();
  const templates = { indices: Config.ASSET_PROFILES.ES, metals: Config.ASSET_PROFILES.GC,
    crypto: Config.ASSET_PROFILES.ETH, macro: Config.ASSET_PROFILES.ES };

  function marketsFrom(details, metadata) {
    const tokens = new Map(metadata.tokens.map(t => [t.backend_symbol || t.symbol, t]));
    const books = [...details.order_book_details, ...details.spot_order_book_details];
    return books.filter(b => b.status === 'active').map(b => {
      const base = b.symbol.split('/')[0];
      const token = tokens.get(base);
      const tags = token?.categories || [];
      const macro = tags.includes('FX') || tags.includes('BONDS');
      const commodity = tags.includes('COMMODITIES') || (tags.includes('COMPUTE') && !tags.includes('STOCK')) || base === 'XAUT';
      const equity = token?.asset_type === 'RWA' || tags.some(c => ['STOCK','ETF','PRE_IPO'].includes(c));
      const pack = macro ? 'macro' : commodity ? 'metals' : equity ? 'indices' : 'crypto';
      const pillar = macro ? 'metals' : commodity ? 'metals' : equity ? 'equity_index' : 'crypto';
      return { symbol: b.symbol, marketId: b.market_id, kind: b.market_type, pack, pillar,
        subtype: macro ? tags.find(c => ['FX','BONDS'].includes(c)) : null,
        alias: (token?.symbol || base) + b.symbol.slice(base.length),
        decimals: b.supported_price_decimals, nq: base === 'US100' && b.market_type === 'perp',
        feeBps: b.is_taker_fee_enabled === false ? 0 : Number(b.taker_fee) * 100 };
    });
  }

  function install(rows) {
    routes.clear();
    for (const row of rows) {
      const id = row.nq ? 'NQ' : 'book-' + row.marketId;
      const tick = 10 ** -row.decimals;
      const p = { ...templates[row.pack], ...row, id, displayName: row.symbol,
        strategyPack: row.pack, marketClass: row.pack === 'macro' ? 'equity_index' : row.pillar,
        strategyPackLabel: row.subtype || ({metals:'COMMODITIES',indices:'EQUITIES',crypto:'CRYPTO'})[row.pack],
        tickSize: tick, defaultSlippage: tick, is24x7: row.pack === 'crypto',
        peerDisplayName: row.nq ? 'US500' : row.symbol === 'US500' ? 'US100' :
          row.pack === 'crypto' ? (row.symbol.split('/')[0] === 'BTC' ? 'ETH' : 'BTC') :
          ({XAU:'XAG', XAG:'XAU', WTI:'BRENTOIL', BRENTOIL:'WTI'})[row.symbol] || null };
      Config.ASSET_PROFILES[id] = p;
      profiles.set(row.symbol.toUpperCase(), p);
      for (const name of [row.symbol, row.alias]) {
        for (const slug of [name, name.replace('/', '-'), name.replace('/', '_')]) routes.set(slug.toUpperCase(), row.symbol);
      }
    }
  }
  ns.LighterCatalog = { install, marketsFrom, profile: symbol => profiles.get(String(symbol).toUpperCase()),
    resolve: slug => routes.get(String(slug).toUpperCase()) };
})(globalThis.VestNQ);
