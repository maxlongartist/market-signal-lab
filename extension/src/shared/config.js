(function (root) {
  'use strict';

  const ns = (root.VestNQ = root.VestNQ || {});

  const MESSAGE_SOURCE = 'VEST_NQ_SCALPER_PRO';

  const VEST_API_BASES = [
    'https://server-prod.hz.vestmarkets.com/v2',
    'https://api-gateway.hz.vestmarkets.com/v2',
  ];

  // Multi-asset institutional profiles with Split Strategy Packs & Cross-Asset SMT peers
  const ASSET_PROFILES = {
    NQ: {
      id: 'NQ',
      displayName: 'NQ-PERP',
      strategyPack: 'indices', // Indices Pack: NQ<->ES SMT + Volume Profile 80% + HTF Sweep/FVG + IB/ORB
      strategyPackLabel: 'INDICES (NQ↔ES SMT + VP)',
      peerAssetId: 'ES',
      peerDisplayName: 'ES-PERP',
      marketClass: 'equity_index',
      is24x7: false,
      tickSize: 0.25,
      decimals: 2,
      defaultSlippage: 0.5,
      minStopAtr: 1.15,
      maxStopAtr: 2.8,
      minStopPct: 0.0004,
      maxStopPct: 0.012, // Allows clean 15m-1h NQ swing invalidations (sized via risk$)
      orbStartMin: 9 * 60 + 30,
      vwapDefaultAnchor: 'globex',
      apiAliases: ['NQ-PERP', 'NDX-USD-PERP', 'NQ-USD-PERP', 'NDX-PERP', 'NAS100-USD-PERP'],
      patterns: [
        /^NQ[-_/]?PERP$/i,
        /^NQ[-_/]?USD[-_/]?PERP$/i,
        /^NDX[-_/]?USD[-_/]?PERP$/i,
        /^NDX[-_/]?PERP$/i,
        /^NAS100/i,
        /^USTEC/i,
        /^US100/i,
        /^NQ1!?$/i,
        /^MNQ/i,
        /^NQ[FGHJKMNQUVXZ]\d{1,4}$/i,
      ],
    },
    ES: {
      id: 'ES',
      displayName: 'ES-PERP',
      strategyPack: 'indices',
      strategyPackLabel: 'INDICES (ES↔NQ SMT + VP)',
      peerAssetId: 'NQ',
      peerDisplayName: 'NQ-PERP',
      marketClass: 'equity_index',
      is24x7: false,
      tickSize: 0.25,
      decimals: 2,
      defaultSlippage: 0.25,
      minStopAtr: 1.15,
      maxStopAtr: 2.6,
      minStopPct: 0.00035,
      maxStopPct: 0.01,
      orbStartMin: 9 * 60 + 30,
      vwapDefaultAnchor: 'globex',
      apiAliases: ['ES-PERP', 'SPX-USD-PERP', 'ES-USD-PERP', 'SP500-USD-PERP', 'US500-PERP'],
      patterns: [
        /^ES[-_/]?PERP$/i,
        /^ES[-_/]?USD[-_/]?PERP$/i,
        /^SPX[-_/]?USD[-_/]?PERP$/i,
        /^SPX[-_/]?PERP$/i,
        /^SP500/i,
        /^US500/i,
        /^MES/i,
        /^ES1!?$/i,
        /^ES[FGHJKMNQUVXZ]\d{1,4}$/i,
      ],
    },
    GC: {
      id: 'GC',
      displayName: 'GC-PERP',
      strategyPack: 'metals', // Metals Pack: London/COMEX Judas Sweep + VP Reclaim + HTF Trend
      strategyPackLabel: 'METALS (COMEX + VP)',
      peerAssetId: null,
      peerDisplayName: null,
      marketClass: 'metals',
      is24x7: false,
      tickSize: 0.1,
      decimals: 2,
      defaultSlippage: 0.2,
      minStopAtr: 1.15,
      maxStopAtr: 2.8,
      minStopPct: 0.0005,
      maxStopPct: 0.015,
      orbStartMin: 8 * 60 + 20, // 08:20 ET COMEX NY Gold Open
      vwapDefaultAnchor: 'globex',
      apiAliases: ['GC-PERP', 'XAU-USD-PERP', 'GOLD-PERP', 'GC-USD-PERP', 'XAU-PERP'],
      patterns: [
        /^GC[-_/]?PERP$/i,
        /^GC[-_/]?USD[-_/]?PERP$/i,
        /^XAU[-_/]?USD[-_/]?PERP$/i,
        /^XAU[-_/]?PERP$/i,
        /^XAUUSD/i,
        /^GOLD[-_/]?PERP$/i,
        /^GOLD$/i,
        /^MGC/i,
        /^GC1!?$/i,
      ],
    },
    BTC: {
      id: 'BTC',
      displayName: 'BTC-PERP',
      strategyPack: 'crypto', // Crypto Pack: BTC<->ETH SMT + Volatility Squeeze + VP Reclaim + Funding
      strategyPackLabel: 'CRYPTO (BTC↔ETH SMT + SQZ)',
      peerAssetId: 'ETH',
      peerDisplayName: 'ETH-PERP',
      marketClass: 'crypto',
      is24x7: true,
      tickSize: 0.1,
      decimals: 1,
      defaultSlippage: 5.0,
      minStopAtr: 1.25,
      maxStopAtr: 3.0,
      minStopPct: 0.0008,
      maxStopPct: 0.03, // Room for clean 15m-1h BTC swings
      orbStartMin: 9 * 60 + 30,
      vwapDefaultAnchor: 'utc_day',
      apiAliases: ['BTC-PERP', 'BTC-USD-PERP', 'BTCUSDT', 'BTCUSD'],
      patterns: [/^BTC([-_/]?USD[T]?)?([-_/]?PERP)?$/i, /^XBT/i],
    },
    ETH: {
      id: 'ETH',
      displayName: 'ETH-PERP',
      strategyPack: 'crypto',
      strategyPackLabel: 'CRYPTO (BTC LEADER + SQZ)',
      peerAssetId: 'BTC',
      peerDisplayName: 'BTC-PERP',
      marketClass: 'crypto',
      is24x7: true,
      tickSize: 0.01,
      decimals: 2,
      defaultSlippage: 0.35,
      minStopAtr: 1.25,
      maxStopAtr: 3.0,
      minStopPct: 0.001,
      maxStopPct: 0.035,
      orbStartMin: 9 * 60 + 30,
      vwapDefaultAnchor: 'utc_day',
      apiAliases: ['ETH-PERP', 'ETH-USD-PERP', 'ETHUSDT', 'ETHUSD'],
      patterns: [/^ETH([-_/]?USD[T]?)?([-_/]?PERP)?$/i],
    },
    HYPE: {
      id: 'HYPE',
      displayName: 'HYPE-PERP',
      strategyPack: 'crypto',
      strategyPackLabel: 'CRYPTO (BTC LEADER + SQZ)',
      peerAssetId: 'BTC',
      peerDisplayName: 'BTC-PERP',
      marketClass: 'crypto',
      is24x7: true,
      tickSize: 0.001,
      decimals: 3,
      defaultSlippage: 0.006,
      minStopAtr: 1.35,
      maxStopAtr: 3.2,
      minStopPct: 0.0018,
      maxStopPct: 0.05, // Altcoin 15m-1h swing room
      orbStartMin: 9 * 60 + 30,
      vwapDefaultAnchor: 'utc_day',
      apiAliases: ['HYPE-PERP', 'HYPE-USD-PERP', 'HYPEUSDT', 'HYPEUSD'],
      patterns: [/^HYPE([-_/]?USD[T]?)?([-_/]?PERP)?$/i],
    },
  };

  ASSET_PROFILES.SI = {
    ...ASSET_PROFILES.GC, id: 'SI', displayName: 'SI-PERP', tickSize: 0.005, decimals: 3,
    defaultSlippage: 0.01, orbStartMin: 8 * 60 + 25,
    apiAliases: ['SI-PERP', 'SILVER-PERP', 'XAG-USD-PERP'],
    patterns: [/^(SI|SILVER|XAG)([-_/]?USD)?([-_/]?PERP)?$/i, /^SI1!?$/i],
  };
  ASSET_PROFILES.SOL = {
    ...ASSET_PROFILES.ETH, id: 'SOL', displayName: 'SOL-PERP', tickSize: 0.0001, decimals: 4,
    defaultSlippage: 0.01, apiAliases: ['SOL-PERP', 'SOL-USD-PERP'],
    patterns: [/^SOL([-_/]?USD[T]?)?([-_/]?PERP)?$/i],
  };

  const GENERIC_PROFILE = {
    id: 'GENERIC',
    displayName: 'PERP',
    strategyPack: 'crypto',
    strategyPackLabel: 'CRYPTO (VP + SQZ)',
    peerAssetId: 'BTC',
    peerDisplayName: 'BTC-PERP',
    marketClass: 'crypto',
    is24x7: true,
    tickSize: 0.01,
    decimals: 2,
    defaultSlippage: 0,
    minStopAtr: 1.2,
    maxStopAtr: 3.0,
    minStopPct: 0.0006,
    maxStopPct: 0.03,
    orbStartMin: 9 * 60 + 30,
    vwapDefaultAnchor: 'utc_day',
    apiAliases: [],
    patterns: [],
  };

  const SUPPORTED_ASSET_IDS = Object.keys(ASSET_PROFILES);

  function getAssetProfile(symbol) {
    if (ns.LighterCatalog) return ns.LighterCatalog.profile(symbol) || { ...GENERIC_PROFILE, displayName: String(symbol || '') };
    if (!symbol || typeof symbol !== 'string') return ASSET_PROFILES.NQ;
    const clean = symbol.trim().replace(/^.*:/, '');
    for (const id of SUPPORTED_ASSET_IDS) {
      const prof = ASSET_PROFILES[id];
      if (clean.toUpperCase() === id) return prof;
      if (prof.patterns.some((re) => re.test(clean))) return prof;
    }
    return Object.assign({}, GENERIC_PROFILE, { displayName: clean.toUpperCase() });
  }

  function isSupportedSymbol(symbol) {
    if (!symbol || typeof symbol !== 'string') return false;
    return getAssetProfile(symbol).id !== 'GENERIC';
  }

  function isNQSymbol(symbol) {
    return getAssetProfile(symbol).id === 'NQ';
  }

  function formatAssetPrice(price, symbolOrProfile) {
    if (!Number.isFinite(price)) return '--';
    const prof =
      typeof symbolOrProfile === 'object' && symbolOrProfile && symbolOrProfile.decimals !== undefined
        ? symbolOrProfile
        : getAssetProfile(symbolOrProfile);
    if (prof.id !== 'GENERIC') {
      return price.toFixed(prof.decimals);
    }
    if (price >= 1000) return price.toFixed(2);
    if (price >= 10) return price.toFixed(3);
    return price.toFixed(4);
  }

  function roundToTick(price, symbolOrProfile) {
    if (!Number.isFinite(price)) return price;
    const prof =
      typeof symbolOrProfile === 'object' && symbolOrProfile && symbolOrProfile.tickSize
        ? symbolOrProfile
        : getAssetProfile(symbolOrProfile);
    const tick = prof.tickSize || (price > 1000 ? 0.25 : price > 10 ? 0.01 : 0.001);
    const rounded = Math.round(price / tick) * tick;
    const dec = prof.decimals !== undefined ? prof.decimals : 2;
    return Number(rounded.toFixed(dec));
  }

  const NQ_SYMBOL_PATTERNS = ASSET_PROFILES.NQ.patterns;
  const NQ_PRESETS = [
    { id: 'custom', label: 'Custom', chartLevels: 'vwap' },
    { id: 'ny-orb', label: 'NY 15m ORB', playbook: 'nyOrb', chartLevels: 'orb' },
    { id: 'ny-orb-retest', label: 'NY ORB First Retest', playbook: 'nyOrb', chartLevels: 'orb' },
    { id: 'vwap-pullback', label: 'VWAP Pullback', playbook: 'vwapPullback', chartLevels: 'vwap' },
    { id: 'inverse-fvg', label: 'Inverse FVG Retest', playbook: 'inverseFvg', chartLevels: 'inverse-fvg' },
    { id: 'vwap-reversion', label: 'VWAP Reversion', playbook: 'extremeRevert', chartLevels: 'vwap-reversion' },
  ];

  function resolveSlippage(shadowCfg, profile) {
    if (shadowCfg.useAssetSlippage !== false && profile && profile.id !== 'GENERIC') {
      return Math.max(0, Number(profile.defaultSlippage) || 0);
    }
    return Math.max(0, Number(shadowCfg.slippagePoints) || 0);
  }

  // Reward to the first exit relative to the distance to the original stop.
  function entryQuality(signal, price, profile, shadowCfg) {
    if (![price, signal.sl, signal.tp1].every(Number.isFinite)) return null;
    if (signal.status && !['OPEN', 'FORMING'].includes(signal.status)) {
      return { label: signal.status === 'SL' ? 'Stop already touched' : 'Target already touched', stale: true, r: null };
    }
    const side = signal.direction === 'long' ? 1 : -1;
    const risk = side * (price - signal.sl);
    const reward = side * (signal.tp1 - price);
    if (risk <= 0) return { label: 'Stop passed', stale: true, r: null };
    if (reward <= 0) return { label: 'TP1 passed', stale: true, r: 0 };
    if (profile?.id === 'NQ' && shadowCfg) {
      // The shadow ledger charges both legs against entry notional.
      const fees = 2 * price * Math.max(profile.feeBps || 0, Number(shadowCfg.feeBps) || 0) / 10000;
      const stopSlip = resolveSlippage(shadowCfg, profile);
      const r = (reward - fees) / (risk + fees + stopSlip);
      const label = reward < risk ? 'Entry late' : r < 1 ? 'Below 1R after costs' : 'Entry available';
      return { label, stale: r < 1, r, afterCosts: true };
    }
    const r = reward / risk;
    return { label: r < 1 ? 'Entry late' : 'Entry available', stale: r < 1, r };
  }

  function getNqPreset(id) {
    return NQ_PRESETS.find((preset) => preset.id === id) || NQ_PRESETS[0];
  }

  // v2.0 Defaults: Calibrated for 15m-1h Higher-Timeframe Swings (very few, high-conviction setups only!)
  const DEFAULT_SETTINGS = {
    enabled: true,
    tradingStyle: 'swing', // 'swing' (15m-1h high conviction) | 'intraday' (3m-5m)
    onlySupportedAssets: false,
    onlyNQ: false,
    nqPreset: 'custom',
    nqPresetSince: 0, // Unix seconds when the current preset was selected
    nqCleanChart: false,
    minGrade: 'A', // High-conviction default (75+) for very few, trusted setups!
    requireKeyLocation: true, // Location-First filter: blocks mid-range no-man's-land signals!
    renderMode: 'auto',
    vwapAnchor: 'auto', // 'auto' (Globex for NQ/ES/GC, UTC Daily for BTC/ETH/HYPE)
    orbMinutes: 15,
    cooldownBars: 10, // Selective swing spacing
    maxSignalsOnChart: 20,
    showFormingPreview: true,
    avoidLunchChop: true,
    soundEnabled: true,
    soundVolume: 0.45,
    hudCollapsed: false,
    hudPosition: null,
    hudLayout: 'vertical',
    hudHorizontalPosition: null,

    elliottEnabled: false,
    playbooks: {
      smtSweep: true, // Cross-Asset SMT Divergence + Key Level Sweep (NQ<->ES, BTC<->ETH)
      vpReclaim: true, // Volume Profile 80% Rule & VAH/POC/VAL Reclaim
      volSqueeze: true, // Crypto Volatility Squeeze Breakout (BB inside KC + RVOL + BTC Leader)
      sweepFvg: true, // Major Institutional Liquidity Sweep + MSS + FVG
      inverseFvg: false, // Enabled by the NQ inverse FVG preset
      nyOrb: true, // Indices/COMEX Opening Range Break & Retest
      vwapPullback: true, // HTF-Aligned Trend Pullback to POC / VWAP / EMA 21
      extremeRevert: false, // Off by default for swing trading (avoids fading HTF trends)
    },

    layers: {
      fibonacci: false,
      signals: true,
      tradeBoxes: true,
      volumeProfile: true, // Prior-Day VAH / POC / VAL + Developing POC directly on chart!
      smt: true, // Live Cross-Asset SMT Divergence beacons on chart!
      squeeze: true, // Crypto Volatility Squeeze compression dots
      fvg: true,
      orderBlocks: false, // Less chart clutter by default for cleaner 15m/1h swing view
      orb: true,
      vwap: true,
      emaRibbon: true,
      liquidity: true,
      sessions: true,
    },

    propRisk: {
      accountSize: 50000,
      riskPerTradePct: 0.5,
      dailyLossLimitPct: 3.0,
      maxDrawdownPct: 6.0,
      tp1R: 1.5, // Swing TP1 partial (moves SL -> BE)
      tp2R: 2.8, // Higher-timeframe swing runner target!
      maxStopPoints: 180, // Higher cap for 15m-1h NQ swings (notional automatically scales down!)
      minStopPoints: 8,
    },

    shadow: {
      enabled: true,
      minGrade: 'A', // High-conviction shadow test default (75+, configurable to B+ / A+)
      maxConcurrentTrades: 1,
      riskCapPct: 0.1,
      scannerPositionLimit: SUPPORTED_ASSET_IDS.length,
      allowOppositeFlip: false,
      scaleOutMode: 'partial_be',
      useAssetSlippage: true,
      slippagePoints: 0.5,
      feeBps: 2,
      startingBalance: 50000,
    },
  };

  const GRADE_THRESHOLDS = {
    'A+': 85,
    A: 75,
    'B+': 65,
    B: 55,
    C: 0,
  };

  function scoreToGrade(score) {
    if (score >= 85) return 'A+';
    if (score >= 75) return 'A';
    if (score >= 65) return 'B+';
    if (score >= 55) return 'B';
    return 'C';
  }

  function gradeMinScore(grade) {
    return Object.prototype.hasOwnProperty.call(GRADE_THRESHOLDS, grade)
      ? GRADE_THRESHOLDS[grade]
      : 75;
  }

  function deepMergeSettings(base, override) {
    const out = Object.assign({}, base);
    if (!override || typeof override !== 'object') return out;
    for (const key of Object.keys(override)) {
      const val = override[key];
      if (val && typeof val === 'object' && !Array.isArray(val) && base[key] && typeof base[key] === 'object') {
        out[key] = deepMergeSettings(base[key], val);
      } else if (val !== undefined) {
        out[key] = val;
      }
    }
    return out;
  }

  const exported = {
    MESSAGE_SOURCE,
    VEST_API_BASES,
    ASSET_PROFILES,
    GENERIC_PROFILE,
    SUPPORTED_ASSET_IDS,
    NQ_SYMBOL_PATTERNS,
    NQ_PRESETS,
    getNqPreset,
    entryQuality,
    resolveSlippage,
    DEFAULT_SETTINGS,
    GRADE_THRESHOLDS,
    getAssetProfile,
    isSupportedSymbol,
    isNQSymbol,
    formatAssetPrice,
    roundToTick,
    scoreToGrade,
    gradeMinScore,
    deepMergeSettings,
  };

  ns.Config = exported;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
