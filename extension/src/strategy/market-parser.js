(function (root) {
  'use strict';

  const ns = (root.VestNQ = root.VestNQ || {});

  const INTERVAL_TO_SECONDS = {
    '1s': 1,
    '5s': 5,
    '15s': 15,
    '30s': 30,
    '1': 60,
    '1m': 60,
    '3': 180,
    '3m': 180,
    '5': 300,
    '5m': 300,
    '15': 900,
    '15m': 900,
    '30': 1800,
    '30m': 1800,
    '60': 3600,
    '1h': 3600,
    '1H': 3600,
    '120': 7200,
    '2h': 7200,
    '240': 14400,
    '4h': 14400,
    '4H': 14400,
    '1D': 86400,
    '1d': 86400,
    D: 86400,
  };

  function normalizeTimestampSec(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return null;
    // Detect milliseconds vs seconds (> 1e11 means ms)
    return n > 1e11 ? Math.floor(n / 1000) : Math.floor(n);
  }

  function intervalToSeconds(interval) {
    if (typeof interval === 'number' && interval > 0) {
      return interval <= 240 ? interval * 60 : interval;
    }
    if (!interval || typeof interval !== 'string') return 60;
    const trimmed = interval.trim();
    if (INTERVAL_TO_SECONDS[trimmed]) return INTERVAL_TO_SECONDS[trimmed];
    const m = trimmed.match(/^(\d+)([smhdwSMHDW]?)$/);
    if (!m) return 60;
    const val = Number(m[1]);
    const unit = (m[2] || 'm').toLowerCase();
    if (unit === 's') return val;
    if (unit === 'm') return val * 60;
    if (unit === 'h') return val * 3600;
    if (unit === 'd') return val * 86400;
    if (unit === 'w') return val * 604800;
    return 60;
  }

  function secondsToVestInterval(sec) {
    if (sec <= 60) return '1m';
    if (sec <= 180) return '3m';
    if (sec <= 300) return '5m';
    if (sec <= 900) return '15m';
    if (sec <= 1800) return '30m';
    if (sec <= 3600) return '1h';
    if (sec <= 14400) return '4h';
    return '1d';
  }

  function normalizeCandle(item) {
    if (!item) return null;

    // Binance / Vest array format: [openTime, open, high, low, close, volume, ...]
    if (Array.isArray(item) && item.length >= 5) {
      const time = normalizeTimestampSec(item[0]);
      const open = Number(item[1]);
      const high = Number(item[2]);
      const low = Number(item[3]);
      const close = Number(item[4]);
      const volume = item.length >= 6 ? Number(item[5]) : 0;
      if (
        time === null ||
        !Number.isFinite(open) ||
        !Number.isFinite(high) ||
        !Number.isFinite(low) ||
        !Number.isFinite(close)
      ) {
        return null;
      }
      return {
        time,
        open,
        high: Math.max(high, open, close),
        low: Math.min(low, open, close),
        close,
        volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
      };
    }

    // Object format: { time/t/openTime/timestamp, open/o, high/h, low/l, close/c, volume/v }
    if (typeof item === 'object') {
      const rawT =
        item.time ?? item.t ?? item.openTime ?? item.open_time ?? item.timestamp ?? item.startTime;
      const time = normalizeTimestampSec(rawT);
      const open = Number(item.open ?? item.o);
      const high = Number(item.high ?? item.h);
      const low = Number(item.low ?? item.l);
      const close = Number(item.close ?? item.c);
      const volume = Number(item.volume ?? item.v ?? item.vol ?? 0);
      if (
        time === null ||
        !Number.isFinite(open) ||
        !Number.isFinite(high) ||
        !Number.isFinite(low) ||
        !Number.isFinite(close)
      ) {
        return null;
      }
      const out = {
        time,
        open,
        high: Math.max(high, open, close),
        low: Math.min(low, open, close),
        close,
        volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
      };
      if (item.closed !== undefined) out.closed = Boolean(item.closed);
      if (item.x !== undefined) out.closed = Boolean(item.x);
      return out;
    }

    return null;
  }

  /**
   * Parse REST responses from Vest /v2/klines, TradingView UDF /history, or generic candle endpoints.
   */
  function parseKlinesPayload(payload) {
    if (!payload) return [];

    // Unwrap common envelope keys
    const body =
      payload.data && (Array.isArray(payload.data) || payload.data.t || payload.data.klines)
        ? payload.data
        : payload.klines || payload.candles || payload.bars || payload;

    // TradingView UDF columnar format: { s: 'ok', t: [...], o: [...], h: [...], l: [...], c: [...], v: [...] }
    if (body && !Array.isArray(body) && Array.isArray(body.t) && Array.isArray(body.c)) {
      const out = [];
      const len = Math.min(body.t.length, body.o?.length ?? 0, body.h?.length ?? 0, body.l?.length ?? 0, body.c.length);
      for (let i = 0; i < len; i++) {
        const c = normalizeCandle({
          t: body.t[i],
          o: body.o[i],
          h: body.h[i],
          l: body.l[i],
          c: body.c[i],
          v: body.v ? body.v[i] : 0,
        });
        if (c) out.push(c);
      }
      return deduplicateAndSort(out);
    }

    if (Array.isArray(body)) {
      const out = [];
      for (let i = 0; i < body.length; i++) {
        const c = normalizeCandle(body[i]);
        if (c) out.push(c);
      }
      return deduplicateAndSort(out);
    }

    return [];
  }

  /**
   * Parse WebSocket messages from Vest / TradingView / Binance-like streams.
   * Returns { type: 'kline'|'trade'|'ticker', symbol?, intervalSec?, candle?, price?, size?, side? } or null.
   */
  function parseWebSocketMessage(rawData) {
    let msg = rawData;
    if (typeof rawData === 'string') {
      if (rawData.length === 0 || (rawData[0] !== '{' && rawData[0] !== '[')) return null;
      try {
        msg = JSON.parse(rawData);
      } catch (_) {
        return null;
      }
    }
    if (!msg || typeof msg !== 'object') return null;

    // Pattern 1: Vest / Binance-style channel envelope { channel: "NDX-USD-PERP@kline_1m", data: [...] }
    const channel = typeof msg.channel === 'string' ? msg.channel : typeof msg.stream === 'string' ? msg.stream : '';
    const payload = msg.data !== undefined ? msg.data : msg.k !== undefined ? msg.k : msg;

    if (channel) {
      const klineMatch = channel.match(/^([^@]+)@kline[_-]?([a-zA-Z0-9]+)$/i);
      if (klineMatch) {
        const candle = normalizeCandle(Array.isArray(payload) && Array.isArray(payload[0]) ? payload[0] : payload);
        if (candle) {
          return {
            type: 'kline',
            symbol: klineMatch[1],
            intervalSec: intervalToSeconds(klineMatch[2]),
            candle,
          };
        }
      }

      const tradeMatch = channel.match(/^([^@]+)@(?:trades?|aggTrade)$/i);
      if (tradeMatch) {
        const list = Array.isArray(payload) ? payload : [payload];
        const trades = [];
        for (const t of list) {
          if (!t || typeof t !== 'object') continue;
          const price = Number(t.price ?? t.p ?? t.px);
          const size = Number(t.qty ?? t.q ?? t.size ?? t.sz ?? t.amount ?? 1);
          const time = normalizeTimestampSec(t.time ?? t.T ?? t.ts ?? Date.now());
          const side =
            t.side === 'BUY' || t.side === 'buy' || t.m === false
              ? 'buy'
              : t.side === 'SELL' || t.side === 'sell' || t.m === true
                ? 'sell'
                : 'unknown';
          if (Number.isFinite(price) && price > 0) {
            trades.push({ price, size: Number.isFinite(size) ? size : 1, time, side });
          }
        }
        if (trades.length > 0) {
          return { type: 'trade', symbol: tradeMatch[1], trades };
        }
      }

      if (/ticker/i.test(channel)) {
        const items = Array.isArray(payload) ? payload : [payload];
        const tickers = [];
        for (const it of items) {
          if (!it || typeof it !== 'object') continue;
          const sym = it.symbol || it.s || channel.split('@')[0];
          const price = Number(it.markPrice ?? it.lastPrice ?? it.indexPrice ?? it.price ?? it.c);
          if (sym && Number.isFinite(price) && price > 0) {
            tickers.push({ symbol: sym, price, time: Math.floor(Date.now() / 1000) });
          }
        }
        if (tickers.length > 0) return { type: 'ticker', tickers };
      }
    }

    // Pattern 2: Direct kline event { e: 'kline', s: 'NDX-USD-PERP', k: { t, o, h, l, c, v, i, x } }
    if (msg.e === 'kline' && msg.k) {
      const candle = normalizeCandle(msg.k);
      if (candle) {
        return {
          type: 'kline',
          symbol: msg.s || msg.k.s || null,
          intervalSec: intervalToSeconds(msg.k.i || msg.interval || '1m'),
          candle,
        };
      }
    }

    // Pattern 3: Generic kline array or object with explicit type/topic
    if (msg.type === 'kline' || msg.topic === 'kline' || msg.event === 'kline') {
      const candle = normalizeCandle(msg.kline || msg.candle || msg.data || msg);
      if (candle) {
        return {
          type: 'kline',
          symbol: msg.symbol || msg.s || null,
          intervalSec: intervalToSeconds(msg.interval || msg.resolution || '1m'),
          candle,
        };
      }
    }

    return null;
  }

  function deduplicateAndSort(candles) {
    if (!candles || candles.length === 0) return [];
    const byTime = new Map();
    for (let i = 0; i < candles.length; i++) {
      byTime.set(candles[i].time, candles[i]);
    }
    return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
  }

  /**
   * Merge a live kline or trade tick into an existing sorted candle array (immutably/cleanly).
   */
  function upsertCandle(candles, incoming, maxBars = 800) {
    if (!incoming || !Number.isFinite(incoming.time)) return candles;
    const out = candles.slice();
    const n = out.length;
    if (n === 0) return [incoming];

    const last = out[n - 1];
    if (incoming.time === last.time) {
      // Preserve live accumulated tape delta if present
      const preservedDelta = Number.isFinite(last.delta) && !Number.isFinite(incoming.delta)
        ? last.delta
        : incoming.delta;
      out[n - 1] = Object.assign({}, incoming, preservedDelta !== undefined ? { delta: preservedDelta } : {});
    } else if (incoming.time > last.time) {
      out.push(incoming);
    } else {
      // Historical out-of-order bar
      const idx = out.findIndex((c) => c.time === incoming.time);
      if (idx >= 0) out[idx] = incoming;
      else {
        out.push(incoming);
        out.sort((a, b) => a.time - b.time);
      }
    }

    return out.length > maxBars ? out.slice(out.length - maxBars) : out;
  }

  function applyLiveTick(candles, price, size, side, timeSec, intervalSec = 60, maxBars = 800) {
    if (!Number.isFinite(price) || price <= 0 || !candles || candles.length === 0) return candles;
    const bucket = Math.floor(timeSec / intervalSec) * intervalSec;
    const out = candles.slice();
    const last = out[out.length - 1];
    const signedVol = side === 'buy' ? size : side === 'sell' ? -size : 0;

    if (bucket === last.time) {
      out[out.length - 1] = {
        time: last.time,
        open: last.open,
        high: Math.max(last.high, price),
        low: Math.min(last.low, price),
        close: price,
        volume: (last.volume || 0) + (size || 0),
        delta: (Number.isFinite(last.delta) ? last.delta : 0) + signedVol,
      };
    } else if (bucket > last.time) {
      out.push({
        time: bucket,
        open: price,
        high: price,
        low: price,
        close: price,
        volume: size || 0,
        delta: signedVol,
      });
    }
    return out.length > maxBars ? out.slice(out.length - maxBars) : out;
  }

  /**
   * Extract symbol & interval hints from a URL (e.g., next.vestmarkets.com/trade/NDX-USD-PERP or /klines?symbol=...)
   */
  function parseUrlHints(urlStr) {
    if (!urlStr || typeof urlStr !== 'string') return {};
    try {
      const u = new URL(urlStr, 'https://next.vestmarkets.com');
      const symbolParam = u.searchParams.get('symbol') || u.searchParams.get('ticker');
      const intervalParam =
        u.searchParams.get('interval') || u.searchParams.get('resolution') || u.searchParams.get('tf');

      let pathSymbol = null;
      const tradePath = u.pathname.match(/\/trade\/([A-Za-z0-9._-]+)/i);
      if (tradePath) pathSymbol = decodeURIComponent(tradePath[1]);

      return {
        symbol: symbolParam || pathSymbol || null,
        intervalSec: intervalParam ? intervalToSeconds(intervalParam) : null,
        intervalRaw: intervalParam || null,
        isKlinesEndpoint: /\/(klines|candles|history|bars|ohlc)/i.test(u.pathname),
      };
    } catch (_) {
      return {};
    }
  }

  const exported = {
    INTERVAL_TO_SECONDS,
    normalizeTimestampSec,
    intervalToSeconds,
    secondsToVestInterval,
    normalizeCandle,
    parseKlinesPayload,
    parseWebSocketMessage,
    deduplicateAndSort,
    upsertCandle,
    applyLiveTick,
    parseUrlHints,
  };

  ns.MarketParser = exported;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
