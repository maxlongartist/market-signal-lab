(function (root) {
  'use strict';

  const ns = (root.VestNQ = root.VestNQ || {});

  const nyFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  });

  const WEEKDAY_MAP = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const offsetCache = new Map();

  function getNYOffsetMinutes(tsSec) {
    const hourKey = Math.floor(tsSec / 3600);
    const cached = offsetCache.get(hourKey);
    if (cached !== undefined) return cached;

    const d = new Date(hourKey * 3600 * 1000);
    const parts = nyFormatter.formatToParts(d);
    const map = {};
    for (let i = 0; i < parts.length; i++) {
      map[parts[i].type] = parts[i].value;
    }
    const nyAsUtcMs = Date.UTC(
      Number(map.year),
      Number(map.month) - 1,
      Number(map.day),
      Number(map.hour),
      Number(map.minute),
      Number(map.second)
    );
    const offsetMin = Math.round((nyAsUtcMs - hourKey * 3600 * 1000) / 60000);
    if (offsetCache.size > 4000) offsetCache.clear();
    offsetCache.set(hourKey, offsetMin);
    return offsetMin;
  }

  function toNYParts(tsSec) {
    const offsetMin = getNYOffsetMinutes(tsSec);
    const shifted = new Date((tsSec + offsetMin * 60) * 1000);
    const year = shifted.getUTCFullYear();
    const month = shifted.getUTCMonth() + 1;
    const day = shifted.getUTCDate();
    const hour = shifted.getUTCHours();
    const minute = shifted.getUTCMinutes();
    const second = shifted.getUTCSeconds();
    const dow = shifted.getUTCDay();
    const minuteOfDay = hour * 60 + minute;
    const dateKey = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

    let tradingDayKey = dateKey;
    if (hour >= 18) {
      const next = new Date(Date.UTC(year, month - 1, day + 1));
      tradingDayKey = `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`;
    }

    return {
      year,
      month,
      day,
      hour,
      minute,
      second,
      dow,
      minuteOfDay,
      dateKey,
      tradingDayKey,
      offsetMin,
      isDST: offsetMin === -240,
    };
  }

  /**
   * Classify trading session & killzone tailored by marketClass:
   * - 'equity_index' (NQ, ES): CME Globex, NY Open 09:30, AM/PM Silver Bullets, Lunch Chop, Fri Cutoff
   * - 'metals' (GC / Gold): COMEX 08:20 Open, London Open 03:00-05:30, NY AM, Fri Cutoff
   * - 'crypto' (BTC, ETH, HYPE): 24/7 (NO weekend close penalty!), UTC Daily Open, Asia, London, US ETF Open
   */
  function getSessionInfo(tsSec, marketClass = 'equity_index') {
    const p = toNYParts(tsSec);
    const m = p.minuteOfDay;
    const utcDate = new Date(tsSec * 1000);
    const utcHour = utcDate.getUTCHours();

    let minutesToDllReset = 20 * 60 - m;
    if (minutesToDllReset <= 0) minutesToDllReset += 24 * 60;
    const clockStr = `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')} ET`;

    // === CRYPTO 24/7 SESSION MODEL (BTC, ETH, HYPE) ===
    if (marketClass === 'crypto') {
      const isUsOpen = m >= 9 * 60 + 30 && m < 12 * 60;
      const isLondonOpen = m >= 3 * 60 && m < 6 * 60;
      const isUtcDailyOpen = utcHour === 0 || utcHour === 1; // 19:00-21:00 EST / 20:00-22:00 EDT
      const isAsiaActive = m >= 20 * 60 || m < 1 * 60;
      const isNyPm = m >= 13 * 60 + 30 && m < 16 * 60;
      const isWeekend = p.dow === 6 || (p.dow === 0 && m < 18 * 60);

      let name = 'Crypto 24/7';
      let shortName = '24/7';
      let quality = 'good';
      let scoreBonus = 4;

      if (isUsOpen) {
        name = 'Crypto US Open Window';
        shortName = 'US OPEN';
        quality = 'prime';
        scoreBonus = 12;
      } else if (isUtcDailyOpen) {
        name = 'UTC Daily Open / Funding';
        shortName = 'UTC 00';
        quality = 'prime';
        scoreBonus = 11;
      } else if (isLondonOpen) {
        name = 'Crypto London Open';
        shortName = 'LDN';
        quality = 'prime';
        scoreBonus = 10;
      } else if (isNyPm) {
        name = 'Crypto US PM';
        shortName = 'US PM';
        quality = 'good';
        scoreBonus = 8;
      } else if (isAsiaActive) {
        name = 'Crypto Asia Active';
        shortName = 'ASIA';
        quality = 'good';
        scoreBonus = 7;
      } else if (isWeekend) {
        name = 'Crypto Weekend 24/7';
        shortName = 'WKND 24/7';
        quality = 'neutral';
        scoreBonus = 2; // Never penalized like closed CME futures!
      }

      return {
        parts: p,
        marketClass,
        name,
        shortName,
        quality,
        scoreBonus,
        isAsia: isAsiaActive,
        isLondonKZ: isLondonOpen,
        isNYPreMarket: false,
        isNYOpen: isUsOpen,
        isAMSilverBullet: isUsOpen,
        isNYAMKillzone: isUsOpen,
        isLunchChop: false,
        isPMSilverBullet: isNyPm,
        isNYPMKillzone: isNyPm,
        isPowerHour: false,
        isFridayCutoff: false,
        isWeekendClosed: false,
        isRTH: isUsOpen || isNyPm,
        minutesToDllReset,
        clockStr,
      };
    }

    // === CME / COMEX FUTURES MODEL (NQ, ES, GC) ===
    const isFridayCutoff = p.dow === 5 && m >= 15 * 60 + 45 && m < 17 * 60;
    const isWeekendClosed =
      (p.dow === 5 && m >= 17 * 60) ||
      p.dow === 6 ||
      (p.dow === 0 && m < 18 * 60);

    const isAsia = m >= 18 * 60 || m < 2 * 60;
    const isLondonKZ = m >= 2 * 60 && m < 5 * 60 + (marketClass === 'metals' ? 30 : 0);
    const isComexOpen = marketClass === 'metals' && m >= 8 * 60 + 20 && m < 10 * 60 + 30;
    const isNYPreMarket = m >= 8 * 60 && m < 9 * 60 + 30;
    const isNYOpen = m >= 9 * 60 + 30 && m < 10 * 60;
    const isAMSilverBullet = m >= 10 * 60 && m < 11 * 60;
    const isNYAMKillzone = m >= 9 * 60 + 30 && m < 11 * 60 + 30;
    const isLunchChop = m >= 12 * 60 && m < 13 * 60 + 30;
    const isPMSilverBullet = m >= 14 * 60 && m < 15 * 60;
    const isNYPMKillzone = m >= 13 * 60 + 30 && m < 16 * 60;
    const isPowerHour = m >= 15 * 60 && m < 16 * 60;

    let name = 'Off-Hours';
    let shortName = 'OFF';
    let quality = 'neutral';
    let scoreBonus = 0;

    if (isWeekendClosed) {
      name = 'Weekend / Futures Closed';
      shortName = 'WKND';
      quality = 'danger';
      scoreBonus = -18;
    } else if (isFridayCutoff) {
      name = 'Vest Fri Cutoff (16:10 ET)';
      shortName = 'FRI CUT';
      quality = 'danger';
      scoreBonus = -15;
    } else if (isComexOpen) {
      name = 'COMEX Gold Open (8:20 ET)';
      shortName = 'COMEX';
      quality = 'prime';
      scoreBonus = 14;
    } else if (isAMSilverBullet) {
      name = 'NY AM Silver Bullet';
      shortName = 'AM SB';
      quality = 'prime';
      scoreBonus = 14;
    } else if (isNYOpen) {
      name = 'NY Cash Open / ORB';
      shortName = 'NY OPEN';
      quality = 'prime';
      scoreBonus = 13;
    } else if (isNYAMKillzone) {
      name = 'NY AM Killzone';
      shortName = 'NY AM';
      quality = 'prime';
      scoreBonus = 11;
    } else if (isPMSilverBullet) {
      name = 'NY PM Silver Bullet';
      shortName = 'PM SB';
      quality = 'prime';
      scoreBonus = 12;
    } else if (isPowerHour) {
      name = 'NY Power Hour';
      shortName = 'PWR HR';
      quality = 'good';
      scoreBonus = 7;
    } else if (isNYPMKillzone) {
      name = 'NY PM Session';
      shortName = 'NY PM';
      quality = 'good';
      scoreBonus = 8;
    } else if (isNYPreMarket) {
      name = 'NY Pre-Market (8:30 Macro)';
      shortName = 'PRE-NY';
      quality = 'good';
      scoreBonus = 7;
    } else if (isLondonKZ) {
      name = marketClass === 'metals' ? 'London Gold Open' : 'London Killzone';
      shortName = 'LDN KZ';
      quality = marketClass === 'metals' ? 'prime' : 'good';
      scoreBonus = marketClass === 'metals' ? 11 : 8;
    } else if (isLunchChop) {
      name = 'NY Lunch Chop';
      shortName = 'LUNCH';
      quality = 'caution';
      scoreBonus = -14;
    } else if (isAsia) {
      name = 'Asia Range';
      shortName = 'ASIA';
      quality = 'neutral';
      scoreBonus = -4;
    }

    return {
      parts: p,
      marketClass,
      name,
      shortName,
      quality,
      scoreBonus,
      isAsia,
      isLondonKZ,
      isNYPreMarket,
      isNYOpen,
      isAMSilverBullet,
      isNYAMKillzone,
      isLunchChop,
      isPMSilverBullet,
      isNYPMKillzone,
      isPowerHour,
      isFridayCutoff,
      isWeekendClosed,
      isRTH: m >= 9 * 60 + 30 && m < 16 * 60,
      minutesToDllReset,
      clockStr,
    };
  }

  /**
   * Session anchor key for VWAP resets:
   * - 'globex': 18:00 ET daily (CME futures NQ/ES/GC)
   * - 'rth': 09:30 ET daily
   * - 'utc_day': 00:00 UTC daily (24/7 crypto BTC/ETH/HYPE)
   */
  function getVwapAnchorKey(tsSec, anchorMode) {
    if (anchorMode === 'utc_day') {
      const d = new Date(tsSec * 1000);
      return `utc:${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    }
    const p = toNYParts(tsSec);
    if (anchorMode === 'rth') {
      if (p.minuteOfDay < 9 * 60 + 30) {
        const prev = new Date(Date.UTC(p.year, p.month - 1, p.day - 1));
        return `rth:${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, '0')}-${String(prev.getUTCDate()).padStart(2, '0')}`;
      }
      return `rth:${p.dateKey}`;
    }
    return `globex:${p.tradingDayKey}`;
  }

  function formatMinutesDuration(totalMinutes) {
    const h = Math.floor(totalMinutes / 60);
    const m = Math.floor(totalMinutes % 60);
    return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`;
  }

  const exported = {
    WEEKDAY_MAP,
    getNYOffsetMinutes,
    toNYParts,
    getSessionInfo,
    getVwapAnchorKey,
    formatMinutesDuration,
  };

  ns.TimeSessions = exported;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
