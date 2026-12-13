(function (root) {
  'use strict';

  const ns = (root.VestNQ = root.VestNQ || {});

  const COLORS = {
    bull: '#10e89e',
    bullSoft: 'rgba(16, 232, 158, 0.14)',
    bullBorder: 'rgba(16, 232, 158, 0.55)',
    bear: '#fb3f64',
    bearSoft: 'rgba(251, 63, 100, 0.14)',
    bearBorder: 'rgba(251, 63, 100, 0.55)',
    vwap: '#38e0f5',
    vwapBand1: 'rgba(56, 224, 245, 0.42)',
    vwapBand2: 'rgba(129, 140, 248, 0.36)',
    vwapFill: 'rgba(56, 224, 245, 0.045)',
    ema9: '#34d399',
    ema21: '#fb923c',
    orbBorder: '#f59e0b',
    orbFill: 'rgba(245, 158, 11, 0.09)',
    liqBsl: '#facc15',
    liqSsl: '#60a5fa',
    obBullFill: 'rgba(45, 212, 191, 0.10)',
    obBullBorder: 'rgba(45, 212, 191, 0.48)',
    obBearFill: 'rgba(244, 114, 182, 0.10)',
    obBearBorder: 'rgba(244, 114, 182, 0.48)',
    vpVaFill: 'rgba(139, 92, 246, 0.055)',
    vpVahVal: '#a78bfa',
    vpPoc: '#fbbf24',
    vpDpoc: '#22d3ee',
    smtBull: '#22d3ee',
    smtBear: '#c084fc',
    squeezeDot: '#f97316',
    entry: '#38bdf8',
    forming: '#f59e0b',
    pillBg: 'rgba(10, 15, 26, 0.90)',
    textLight: '#f8fafc',
    textMuted: '#94a3b8',
  };

  function drawRoundedRect(ctx, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }

  function formatPrice(p, decimals = null) {
    if (!Number.isFinite(p)) return '';
    if (decimals !== null && decimals !== undefined) return p.toFixed(decimals);
    if (p >= 10000) return p.toFixed(1);
    if (p >= 500) return p.toFixed(2);
    if (p >= 10) return p.toFixed(3);
    return p.toFixed(4);
  }

  /**
   * HiDPI Transparent Chart Overlay Renderer.
   * Renders directly onto a pointer-events:none canvas synchronized to TradingView's chart pane
   * (and is also used directly by preview/simulator.html).
   */
  class CanvasOverlayRenderer {
    constructor() {
      this.canvas = null;
      this.ctx = null;
      this.mountedParent = null;
    }

    ensureMounted(targetCanvas) {
      if (!targetCanvas || !targetCanvas.parentElement) return null;
      const parent = targetCanvas.parentElement;
      const doc = targetCanvas.ownerDocument || document;
      const win = doc.defaultView || window;

      if (!this.canvas || !this.canvas.isConnected || this.mountedParent !== parent) {
        if (this.canvas && this.canvas.parentElement) {
          this.canvas.remove();
        }
        const computed = win.getComputedStyle(parent);
        if (computed.position === 'static') {
          parent.style.position = 'relative';
        }
        const overlay = doc.createElement('canvas');
        overlay.dataset.vestNqOverlay = '1';
        overlay.style.cssText =
          'position:absolute;top:0;left:0;pointer-events:none;z-index:50;background:transparent;';
        parent.appendChild(overlay);
        this.canvas = overlay;
        this.ctx = overlay.getContext('2d');
        this.mountedParent = parent;
      }

      const targetRect = targetCanvas.getBoundingClientRect();
      const parentRect = parent.getBoundingClientRect();
      const left = targetRect.left - parentRect.left;
      const top = targetRect.top - parentRect.top;
      const w = Math.max(1, Math.round(targetRect.width));
      const h = Math.max(1, Math.round(targetRect.height));
      const dpr = win.devicePixelRatio || 1;

      this.canvas.style.left = `${left}px`;
      this.canvas.style.top = `${top}px`;
      this.canvas.style.width = `${w}px`;
      this.canvas.style.height = `${h}px`;

      const targetW = Math.round(w * dpr);
      const targetH = Math.round(h * dpr);
      if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
        this.canvas.width = targetW;
        this.canvas.height = targetH;
      }

      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { ctx: this.ctx, width: w, height: h };
    }

    clear() {
      if (this.ctx && this.canvas) {
        this.ctx.save();
        this.ctx.setTransform(1, 0, 0, 1, 0, 0);
        this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
        this.ctx.restore();
      }
    }

    destroy() {
      if (this.canvas && this.canvas.parentElement) {
        this.canvas.remove();
      }
      this.canvas = null;
      this.ctx = null;
      this.mountedParent = null;
    }

    /**
     * Render all enabled institutional NQ layers directly onto the provided 2D context.
     */
    renderToContext(ctx, width, height, analysis, candles, projector, settings) {
      if (!ctx || !analysis || !analysis.ready || !candles || candles.length === 0 || !projector || !projector.locked) {
        return;
      }

      const clean = analysis.assetId === 'NQ' && settings.nqCleanChart;
      const chartLevels = clean ? ns.Config.getNqPreset(settings.nqPreset).chartLevels : null;
      const layers = clean
        ? { signals: true, tradeBoxes: true, orb: chartLevels === 'orb', vwap: chartLevels?.startsWith('vwap'), volumeProfile: false, smt: false, squeeze: false }
        : settings.layers || {};
      const { priceToY, indexToX, timeToX, barSpacing } = projector;
      const n = candles.length;
      const decimals = analysis.decimals !== undefined ? analysis.decimals : null;

      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, width, height);
      ctx.clip();

      // 0. Institutional Volume Profile (Prior-Day VAH / POC / VAL + Developing POC)
      if (layers.volumeProfile !== false && analysis.structure && analysis.structure.volumeProfile) {
        this._drawVolumeProfileLevels(
          ctx,
          width,
          height,
          analysis.structure.volumeProfile,
          priceToY,
          decimals
        );
      }

      // 1. EMA 9 / 21 Dynamic Trend Ribbon
      if (layers.emaRibbon && analysis.indicators) {
        this._drawEmaRibbon(ctx, width, analysis.indicators.ema9, analysis.indicators.ema21, indexToX, priceToY, n);
      }

      // 2. Session VWAP + ±1σ / ±2σ Institutional Bands
      if (layers.vwap && analysis.indicators && analysis.indicators.vwap) {
        this._drawVwapBands(ctx, width, height, analysis.indicators.vwap, indexToX, priceToY, n, decimals, chartLevels);
      }

      // 3. Opening Range (ORB) Box & Extension Lines (Indices & Metals only; skip on 24/7 Crypto)
      if (layers.orb && analysis.strategyPack !== 'crypto' && analysis.structure && analysis.structure.orb) {
        this._drawOrb(ctx, width, analysis.structure.orb, timeToX, priceToY, decimals);
      }

      // 4. Institutional Order Blocks (Unmitigated)
      if (layers.orderBlocks && analysis.structure && analysis.structure.orderBlocks) {
        this._drawOrderBlocks(ctx, width, analysis.structure.orderBlocks, timeToX, priceToY);
      }

      // 5. Fair Value Gaps (Unmitigated FVGs + 50% CE midline)
      if ((clean || layers.fvg) && analysis.nqPreset === 'inverse-fvg') {
        const zone = analysis.structure?.inverseFvgZone || analysis.activeSignal?.zoneRef;
        if (zone) this._drawFVGs(ctx, width, [zone], timeToX, priceToY);
      } else if (layers.fvg && analysis.structure && analysis.structure.fvgs) {
        this._drawFVGs(ctx, width, analysis.structure.fvgs, timeToX, priceToY);
      }

      // 6. Key Liquidity Pools (PDH/PDL, Asia H/L, London H/L, EQH/EQL)
      if (layers.liquidity && analysis.structure && analysis.structure.liquidityLevels) {
        this._drawLiquidityLevels(ctx, width, analysis.structure.liquidityLevels, timeToX, priceToY, decimals);
      }

      // 6b. Cross-Asset SMT Divergence Beacons (NQ<->ES, BTC<->ETH/HYPE)
      if (layers.smt !== false && analysis.structure && analysis.structure.smtEvents) {
        this._drawSMTBeacons(ctx, width, height, analysis.structure.smtEvents, candles, indexToX, priceToY);
      }

      // 6c. Crypto Volatility Squeeze Compression Dots (BB inside KC)
      if (layers.squeeze !== false && analysis.indicators && analysis.indicators.squeeze) {
        this._drawSqueezeDots(ctx, width, height, analysis.indicators.squeeze, indexToX, n);
      }

      // 7. Active Trade Risk/Reward Box (only for fresh/recent signals within 35 bars)
      const activeBoxSig = clean ? analysis.activeSignal : (
        analysis.latestSignal &&
        candles.length - 1 - analysis.latestSignal.index <= 35 &&
        (analysis.latestSignal.status === 'OPEN' ||
          analysis.latestSignal.status === 'TP1+' ||
          candles.length - 1 - analysis.latestSignal.index <= 12)
          ? analysis.latestSignal
          : null);
      if (layers.tradeBoxes && activeBoxSig) {
        this._drawTradeBox(ctx, width, activeBoxSig, indexToX, priceToY, barSpacing, decimals, n - 1);
      }

      // 8. Confirmed On-Chart Signals (Arrows + Grade Badges + Outcome Chips)
      if (layers.signals && analysis.signals) {
        const signals = clean ? (activeBoxSig ? [activeBoxSig] : []) : analysis.signals;
        this._drawSignals(ctx, width, height, signals, candles, indexToX, priceToY, barSpacing);
      }

      if (analysis.elliott) {
        ctx.save();
        ctx.font = 'bold 11px monospace';
        ctx.fillStyle = ctx.strokeStyle = '#c7a6ff';
        const points = settings.elliottEnabled && analysis.elliott.wave?.points;
        if (points) {
          ctx.beginPath();
          points.forEach((point,i) => {
            const x = indexToX(point.index), y = priceToY(point.price);
            if (i===0) ctx.moveTo(x,y); else ctx.lineTo(x,y);
            ctx.fillText('('+i+')',x+2,y+(point.side==='low'?14:-5));
          });
          ctx.stroke();
        }
        for (const level of analysis.elliott.levels) {
          const y = priceToY(level.price), x = Math.max(0,timeToX(level.time));
          ctx.setLineDash([3,4]); ctx.beginPath(); ctx.moveTo(x,y); ctx.lineTo(width,y); ctx.stroke();
          ctx.textAlign='right'; ctx.fillText(level.label+' '+formatPrice(level.price,decimals),width-5,y-3);
        }
        ctx.restore();
      }

      // 9. Live Forming Setup Preview Badge
      if (!clean && layers.signals && settings.showFormingPreview && analysis.pendingSignal) {
        this._drawFormingPreview(ctx, width, height, analysis.pendingSignal, candles, indexToX, priceToY);
      }

      // 10. Active Shadow Position Marker (when paper-trading forward test has an open position)
      if (analysis.activeShadowTrade && analysis.activeShadowTrade.status !== 'CLOSED') {
        this._drawActiveShadowPosition(ctx, width, analysis.activeShadowTrade, priceToY, decimals);
      }

      ctx.restore();
    }

    _drawVolumeProfileLevels(ctx, width, height, vp, priceToY, decimals) {
      if (!vp) return;
      const prior = vp.prior;
      const dev = vp.developing;
      ctx.save();

      if (prior && Number.isFinite(prior.vah) && Number.isFinite(prior.val) && Number.isFinite(prior.poc)) {
        const yVah = priceToY(prior.vah);
        const yVal = priceToY(prior.val);
        const yPoc = priceToY(prior.poc);

        if (Number.isFinite(yVah) && Number.isFinite(yVal)) {
          const top = Math.min(yVah, yVal);
          const bandH = Math.abs(yVal - yVah);
          if (bandH > 2) {
            ctx.fillStyle = COLORS.vpVaFill;
            ctx.fillRect(0, top, width, bandH);
          }

          ctx.setLineDash([6, 4]);
          ctx.strokeStyle = 'rgba(167, 139, 250, 0.72)';
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          if (yVah >= 4 && yVah <= height - 4) {
            ctx.moveTo(0, yVah);
            ctx.lineTo(width - 6, yVah);
          }
          if (yVal >= 4 && yVal <= height - 4) {
            ctx.moveTo(0, yVal);
            ctx.lineTo(width - 6, yVal);
          }
          ctx.stroke();
          ctx.setLineDash([]);

          if (yVah >= 10 && yVah <= height - 10) {
            this._drawEdgeTag(ctx, width - 6, yVah, `pdVAH ${formatPrice(prior.vah, decimals)}`, COLORS.vpVahVal, true);
          }
          if (yVal >= 10 && yVal <= height - 10) {
            this._drawEdgeTag(ctx, width - 6, yVal, `pdVAL ${formatPrice(prior.val, decimals)}`, COLORS.vpVahVal, true);
          }
        }

        if (Number.isFinite(yPoc) && yPoc >= 6 && yPoc <= height - 6) {
          ctx.strokeStyle = COLORS.vpPoc;
          ctx.lineWidth = 1.75;
          ctx.shadowColor = 'rgba(251, 191, 36, 0.45)';
          ctx.shadowBlur = 4;
          ctx.beginPath();
          ctx.moveTo(0, yPoc);
          ctx.lineTo(width - 6, yPoc);
          ctx.stroke();
          ctx.shadowBlur = 0;
          this._drawEdgeTag(ctx, width - 6, yPoc, `pdPOC ${formatPrice(prior.poc, decimals)}`, COLORS.vpPoc, true);
        }
      }

      if (dev && Number.isFinite(dev.poc)) {
        const yDpoc = priceToY(dev.poc);
        if (Number.isFinite(yDpoc) && yDpoc >= 8 && yDpoc <= height - 8) {
          const nearPriorPoc =
            prior && Number.isFinite(prior.poc) && Math.abs(priceToY(prior.poc) - yDpoc) < 16;
          ctx.setLineDash([2, 4]);
          ctx.strokeStyle = 'rgba(34, 211, 238, 0.65)';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(0, yDpoc);
          ctx.lineTo(width - 6, yDpoc);
          ctx.stroke();
          ctx.setLineDash([]);
          this._drawEdgeTag(
            ctx,
            nearPriorPoc ? width - 118 : width - 6,
            yDpoc,
            `dPOC ${formatPrice(dev.poc, decimals)}`,
            COLORS.vpDpoc,
            true
          );
        }
      }

      ctx.restore();
    }

    _drawSMTBeacons(ctx, width, height, smtEvents, candles, indexToX, priceToY) {
      if (!Array.isArray(smtEvents) || smtEvents.length === 0) return;
      ctx.save();
      for (const ev of smtEvents) {
        const x = indexToX(ev.index);
        if (x === null || x < -20 || x > width + 20) continue;
        const isBull = ev.direction === 'bullish';
        const y = priceToY(ev.primaryPrice);
        if (!Number.isFinite(y) || y < 8 || y > height - 8) continue;

        const col = isBull ? COLORS.smtBull : COLORS.smtBear;

        // Dotted divergence connector line from prior swing to current SMT bar
        const refX = indexToX(ev.refSwingIndex);
        const refY = priceToY(ev.refSwingPrice);
        if (refX !== null && Number.isFinite(refY)) {
          ctx.setLineDash([3, 3]);
          ctx.strokeStyle = isBull ? 'rgba(34, 211, 238, 0.65)' : 'rgba(192, 132, 252, 0.65)';
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.moveTo(Math.max(0, refX), refY);
          ctx.lineTo(x, y);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // Glowing diamond marker + compact ⚡ SMT pill
        const dy = isBull ? y + 10 : y - 10;
        ctx.shadowColor = col;
        ctx.shadowBlur = 7;
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.moveTo(x, dy - 4.5);
        ctx.lineTo(x + 4.5, dy);
        ctx.lineTo(x, dy + 4.5);
        ctx.lineTo(x - 4.5, dy);
        ctx.closePath();
        ctx.fill();
        ctx.shadowBlur = 0;

        const peerShort = String(ev.peerSymbol || '').replace(/-PERP|-USD-PERP/i, '');
        const text = `⚡ SMT ${peerShort}`;
        ctx.font = '700 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        const tw = ctx.measureText(text).width;
        const pw = tw + 10;
        const ph = 15;
        const px = Math.max(4, Math.min(width - pw - 4, x - pw / 2));
        const py = Math.max(4, Math.min(height - ph - 4, isBull ? dy + 7 : dy - ph - 7));

        drawRoundedRect(ctx, px, py, pw, ph, 4);
        ctx.fillStyle = 'rgba(10, 15, 26, 0.90)';
        ctx.fill();
        ctx.strokeStyle = col;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = col;
        ctx.fillText(text, px + 5, py + 10.5);
      }
      ctx.restore();
    }

    _drawSqueezeDots(ctx, width, height, squeeze, indexToX, n) {
      if (!squeeze || !Array.isArray(squeeze.squeezeOn) || squeeze.squeezeOn.length === 0) return;
      ctx.save();
      const y = height - 10;
      for (let i = 0; i < n; i++) {
        const isOn = squeeze.squeezeOn[i];
        const fired = squeeze.squeezeFired && squeeze.squeezeFired[i];
        if (!isOn && !fired) continue;
        const x = indexToX(i);
        if (x === null || x < 4 || x > width - 4) continue;

        if (isOn) {
          ctx.fillStyle = COLORS.squeezeDot;
          ctx.beginPath();
          ctx.arc(x, y, 2.5, 0, Math.PI * 2);
          ctx.fill();
        } else if (fired) {
          const col = fired === 'bullish' ? COLORS.bull : COLORS.bear;
          ctx.strokeStyle = col;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(x, y, 3.8, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    _drawActiveShadowPosition(ctx, width, trade, priceToY, decimals = null) {
      const yEntry = priceToY(trade.fillEntry);
      const ySl = priceToY(trade.currentSl);
      if (!Number.isFinite(yEntry)) return;

      ctx.save();
      const isLong = trade.direction === 'long';
      const pnl = Number(trade.unrealizedPnl) || 0;
      const rVal = Number(trade.unrealizedR) || 0;
      const sign = pnl >= 0 ? '+' : '';
      const col = pnl >= 0 ? COLORS.bull : COLORS.bear;

      // Dashed shadow entry line across left half of chart
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(0, yEntry);
      ctx.lineTo(width - 6, yEntry);
      ctx.stroke();

      const label = `SHADOW #${trade.seq} ${isLong ? 'LONG' : 'SHORT'} ${sign}$${pnl.toFixed(0)} (${rVal >= 0 ? '+' : ''}${rVal.toFixed(2)}R)`;
      this._drawEdgeTag(ctx, 14, yEntry, label, col, false);

      if (Number.isFinite(ySl) && trade.status === 'PARTIAL_TP1') {
        ctx.strokeStyle = '#38e0f5';
        ctx.beginPath();
        ctx.moveTo(0, ySl);
        ctx.lineTo(width - 6, ySl);
        ctx.stroke();
        this._drawEdgeTag(ctx, 14, ySl - 16, `SHADOW SL -> BE ${formatPrice(trade.currentSl, decimals)}`, '#38e0f5', false);
      }

      ctx.setLineDash([]);
      ctx.restore();
    }

    _drawLineSeries(ctx, arr, indexToX, priceToY, n, width, color, lineWidth, dash = []) {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < n; i++) {
        const v = arr[i];
        if (v === null || v === undefined) {
          started = false;
          continue;
        }
        const x = indexToX(i);
        if (x === null || x < -40 || x > width + 40) {
          if (x > width + 40) break;
          continue;
        }
        const y = priceToY(v);
        if (!Number.isFinite(y)) continue;
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    _drawEmaRibbon(ctx, width, ema9, ema21, indexToX, priceToY, n) {
      // Shaded micro-segments between EMA 9 and EMA 21
      ctx.save();
      for (let i = 1; i < n; i++) {
        if (ema9[i] === null || ema21[i] === null || ema9[i - 1] === null || ema21[i - 1] === null) {
          continue;
        }
        const x0 = indexToX(i - 1);
        const x1 = indexToX(i);
        if (x1 < -10 || x0 > width + 10) continue;

        const y9a = priceToY(ema9[i - 1]);
        const y9b = priceToY(ema9[i]);
        const y21a = priceToY(ema21[i - 1]);
        const y21b = priceToY(ema21[i]);
        const bull = ema9[i] >= ema21[i];

        ctx.fillStyle = bull ? 'rgba(16, 232, 158, 0.065)' : 'rgba(251, 63, 100, 0.065)';
        ctx.beginPath();
        ctx.moveTo(x0, y9a);
        ctx.lineTo(x1, y9b);
        ctx.lineTo(x1, y21b);
        ctx.lineTo(x0, y21a);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();

      this._drawLineSeries(ctx, ema9, indexToX, priceToY, n, width, 'rgba(52, 211, 153, 0.72)', 1.25);
      this._drawLineSeries(ctx, ema21, indexToX, priceToY, n, width, 'rgba(251, 146, 60, 0.65)', 1.25);
    }

    _drawVwapBands(ctx, width, height, vwapData, indexToX, priceToY, n, decimals = null, chartLevels = null) {
      const { vwap, upper1, lower1, upper2, lower2 } = vwapData;

      if (!chartLevels) this._drawVwapFill(ctx, width, upper1, lower1, indexToX, priceToY, n);
      if (!chartLevels || chartLevels === 'vwap-reversion') {
        this._drawLineSeries(ctx, upper2, indexToX, priceToY, n, width, COLORS.vwapBand2, 1, [2, 4]);
        this._drawLineSeries(ctx, lower2, indexToX, priceToY, n, width, COLORS.vwapBand2, 1, [2, 4]);
      }
      if (!chartLevels) {
        this._drawLineSeries(ctx, upper1, indexToX, priceToY, n, width, COLORS.vwapBand1, 1, [5, 4]);
        this._drawLineSeries(ctx, lower1, indexToX, priceToY, n, width, COLORS.vwapBand1, 1, [5, 4]);
      }
      this._drawLineSeries(ctx, vwap, indexToX, priceToY, n, width, COLORS.vwap, 2.0);

      const lastV = vwap[n - 1];
      if (lastV !== null) {
        const ly = priceToY(lastV);
        if (ly > 14 && ly < height - 14) {
          this._drawEdgeTag(ctx, width - 6, ly, `VWAP ${formatPrice(lastV, decimals)}`, COLORS.vwap, true);
        }
      }
    }

    _drawVwapFill(ctx, width, upper1, lower1, indexToX, priceToY, n) {
      // Subtle fill between +1σ and -1σ
      ctx.save();
      const ptsTop = [];
      const ptsBot = [];
      for (let i = 0; i < n; i++) {
        if (upper1[i] === null || lower1[i] === null) continue;
        const x = indexToX(i);
        if (x === null || x < -30 || x > width + 30) continue;
        ptsTop.push({ x, y: priceToY(upper1[i]) });
        ptsBot.push({ x, y: priceToY(lower1[i]) });
      }
      if (ptsTop.length >= 2) {
        ctx.fillStyle = COLORS.vwapFill;
        ctx.beginPath();
        ctx.moveTo(ptsTop[0].x, ptsTop[0].y);
        for (let i = 1; i < ptsTop.length; i++) ctx.lineTo(ptsTop[i].x, ptsTop[i].y);
        for (let i = ptsBot.length - 1; i >= 0; i--) ctx.lineTo(ptsBot[i].x, ptsBot[i].y);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }

    _drawOrb(ctx, width, orb, timeToX, priceToY, decimals = null) {
      const xStart = Math.max(0, timeToX(orb.startTime) ?? 0);
      const xEnd = Math.min(width, Math.max(xStart + 20, timeToX(orb.endTime) ?? xStart + 40));
      const yHigh = priceToY(orb.high);
      const yLow = priceToY(orb.low);
      const yMid = priceToY(orb.mid);
      if (!Number.isFinite(yHigh) || !Number.isFinite(yLow)) return;

      ctx.save();
      // Shaded Opening Range window box
      ctx.fillStyle = COLORS.orbFill;
      ctx.fillRect(xStart, yHigh, Math.max(8, xEnd - xStart), yLow - yHigh);
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.55)';
      ctx.lineWidth = 1;
      ctx.strokeRect(xStart, yHigh, Math.max(8, xEnd - xStart), yLow - yHigh);

      // Extended ORH / ORM / ORL levels
      const extEnd = width - 4;
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = COLORS.orbBorder;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(xStart, yHigh);
      ctx.lineTo(extEnd, yHigh);
      ctx.moveTo(xStart, yLow);
      ctx.lineTo(extEnd, yLow);
      ctx.stroke();

      ctx.setLineDash([2, 4]);
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.45)';
      ctx.beginPath();
      ctx.moveTo(xStart, yMid);
      ctx.lineTo(extEnd, yMid);
      ctx.stroke();

      ctx.setLineDash([]);
      this._drawEdgeTag(ctx, extEnd - 2, yHigh, `ORH ${formatPrice(orb.high, decimals)}`, COLORS.orbBorder, true);
      this._drawEdgeTag(ctx, extEnd - 2, yLow, `ORL ${formatPrice(orb.low, decimals)}`, COLORS.orbBorder, true);
      ctx.restore();
    }

    _drawFVGs(ctx, width, fvgs, timeToX, priceToY) {
      ctx.save();
      const recent = fvgs.slice(-8);
      for (const f of recent) {
        const x1 = timeToX(f.time);
        if (x1 === null || x1 > width) continue;
        const xLeft = Math.max(0, x1);
        const yTop = priceToY(f.top);
        const yBot = priceToY(f.bottom);
        const yCe = priceToY(f.ce);
        const boxH = Math.max(2, yBot - yTop);
        const isBull = f.direction === 'bullish';

        ctx.fillStyle = isBull ? COLORS.bullSoft : COLORS.bearSoft;
        ctx.fillRect(xLeft, yTop, width - xLeft, boxH);

        ctx.strokeStyle = isBull ? COLORS.bullBorder : COLORS.bearBorder;
        ctx.lineWidth = 1;
        ctx.strokeRect(xLeft, yTop, width - xLeft, boxH);

        // 50% Consequent Encroachment (CE) dotted line
        if (boxH >= 8) {
          ctx.setLineDash([3, 3]);
          ctx.strokeStyle = isBull ? 'rgba(16, 232, 158, 0.4)' : 'rgba(251, 63, 100, 0.4)';
          ctx.beginPath();
          ctx.moveTo(xLeft, yCe);
          ctx.lineTo(width, yCe);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // Compact label on left corner of zone
        if (boxH >= 10) {
          ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.fillStyle = isBull ? COLORS.bull : COLORS.bear;
          ctx.fillText((isBull ? '+' : '-') + (f.invertedAt != null ? 'IFVG' : 'FVG'), xLeft + 5, yTop + 10);
        }
      }
      ctx.restore();
    }

    _drawOrderBlocks(ctx, width, orderBlocks, timeToX, priceToY) {
      ctx.save();
      const recent = orderBlocks.slice(-5);
      for (const ob of recent) {
        const x1 = timeToX(ob.time);
        if (x1 === null || x1 > width) continue;
        const xLeft = Math.max(0, x1);
        const yTop = priceToY(ob.top);
        const yBot = priceToY(ob.bottom);
        const boxH = Math.max(2, yBot - yTop);
        const isBull = ob.direction === 'bullish';

        ctx.fillStyle = isBull ? COLORS.obBullFill : COLORS.obBearFill;
        ctx.fillRect(xLeft, yTop, width - xLeft, boxH);

        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = isBull ? COLORS.obBullBorder : COLORS.obBearBorder;
        ctx.lineWidth = 1;
        ctx.strokeRect(xLeft, yTop, width - xLeft, boxH);
        ctx.setLineDash([]);

        if (boxH >= 11) {
          ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.fillStyle = isBull ? '#2dd4bf' : '#f472b6';
          ctx.fillText(isBull ? 'Bull OB' : 'Bear OB', xLeft + 5, yBot - 3);
        }
      }
      ctx.restore();
    }

    _drawLiquidityLevels(ctx, width, levels, timeToX, priceToY, decimals = null) {
      ctx.save();
      for (const lvl of levels) {
        const y = priceToY(lvl.price);
        if (!Number.isFinite(y) || y < 8) continue;
        const rawX = lvl.startTime ? timeToX(lvl.startTime) : 0;
        const xStart = Math.max(0, rawX !== null ? rawX : 0);
        if (xStart > width - 20) continue;

        const color = lvl.type === 'BSL' ? COLORS.liqBsl : COLORS.liqSsl;
        ctx.setLineDash([2, 4]);
        ctx.strokeStyle = lvl.type === 'BSL' ? 'rgba(250, 204, 21, 0.55)' : 'rgba(96, 165, 250, 0.55)';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(xStart, y);
        ctx.lineTo(width - 4, y);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        const label = `${lvl.label} ${formatPrice(lvl.price, decimals)}`;
        const tw = ctx.measureText(label).width;
        const lx = Math.max(xStart + 4, width - tw - 16);
        drawRoundedRect(ctx, lx - 4, y - 13, tw + 8, 13, 3);
        ctx.fillStyle = 'rgba(10, 15, 26, 0.78)';
        ctx.fill();
        ctx.fillStyle = color;
        ctx.fillText(label, lx, y - 3);
      }
      ctx.restore();
    }

    _drawTradeBox(ctx, width, sig, indexToX, priceToY, barSpacing, decimals = null, lastIndex = sig.index) {
      const anchorX = indexToX(sig.index);
      if (!Number.isFinite(anchorX)) return;
      let endX = anchorX + Math.max(115, barSpacing * 18);
      if (sig.status === 'OPEN' || sig.status === 'TP1+') {
        const latestX = indexToX(lastIndex);
        if (Number.isFinite(latestX)) endX = Math.max(endX, latestX + barSpacing);
      }
      const xStart = Math.max(0, anchorX);
      const boxW = Math.min(width, endX) - xStart;
      if (boxW <= 0) return;

      const yEntry = priceToY(sig.entry);
      const ySl = priceToY(sig.sl);
      const yTp1 = priceToY(sig.tp1);
      const yTp2 = priceToY(sig.tp2);
      if (!Number.isFinite(yEntry) || !Number.isFinite(ySl) || !Number.isFinite(yTp2)) return;

      ctx.save();
      // Risk zone (Entry -> SL)
      const riskTop = Math.min(yEntry, ySl);
      const riskH = Math.abs(ySl - yEntry);
      ctx.fillStyle = 'rgba(251, 63, 100, 0.13)';
      ctx.fillRect(xStart, riskTop, boxW, riskH);

      // Reward zone (Entry -> TP2)
      const rewTop = Math.min(yEntry, yTp2);
      const rewH = Math.abs(yTp2 - yEntry);
      ctx.fillStyle = 'rgba(16, 232, 158, 0.11)';
      ctx.fillRect(xStart, rewTop, boxW, rewH);

      // Horizontal lines + crisp pills
      const drawLine = (y, color, text, dash = []) => {
        ctx.setLineDash(dash);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(xStart, y);
        ctx.lineTo(xStart + boxW, y);
        ctx.stroke();
        ctx.setLineDash([]);
        if (boxW >= 24) this._drawEdgeTag(ctx, xStart + boxW, y, text, color, true);
      };

      drawLine(yEntry, COLORS.entry, `ENTRY ${formatPrice(sig.entry, decimals)}`);
      drawLine(ySl, COLORS.bear, `SL ${formatPrice(sig.sl, decimals)} (-${sig.sizing.stopPoints}pt)`, [4, 3]);
      drawLine(yTp1, COLORS.bull, `TP1 ${formatPrice(sig.tp1, decimals)} (${sig.rr1}R)`, [4, 3]);
      drawLine(yTp2, '#22d3ee', `TP2 ${formatPrice(sig.tp2, decimals)} (${sig.rr2}R)`);
      ctx.restore();
    }

    _drawSignals(ctx, width, height, signals, candles, indexToX, priceToY, barSpacing) {
      ctx.save();
      const placedBoxes = [];

      for (let i = 0; i < signals.length; i++) {
        const sig = signals[i];
        const bar = candles[sig.index];
        if (!bar) continue;
        const x = indexToX(sig.index);
        if (x === null || x < -40 || x > width + 40) continue;

        const isLong = sig.direction === 'long';
        const anchorY = isLong ? priceToY(bar.low) : priceToY(bar.high);
        if (!Number.isFinite(anchorY)) continue;

        const color = isLong ? COLORS.bull : COLORS.bear;
        const dirSign = isLong ? 1 : -1;

        // 1. Crisp directional triangle marker anchored right off the candle wick
        const triTipY = anchorY + dirSign * 6;
        const triBaseY = anchorY + dirSign * 16;
        const triHalf = Math.max(5.5, Math.min(8, barSpacing * 0.6));

        ctx.shadowColor = color;
        ctx.shadowBlur = sig.grade === 'A+' ? 10 : 5;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(x, triTipY);
        ctx.lineTo(x - triHalf, triBaseY);
        ctx.lineTo(x + triHalf, triBaseY);
        ctx.closePath();
        ctx.fill();
        ctx.shadowBlur = 0;

        // 2. Compact pill badge with Direction + Grade + Playbook + Outcome
        const statusSuffix =
          sig.status === 'TP2'
            ? ' ✓TP2'
            : sig.status === 'TP1' || sig.status === 'TP1+'
              ? ' ✓TP1'
              : sig.status === 'SL'
                ? ' ✗SL'
                : '';
        const text = `${isLong ? 'L' : 'S'} ${sig.grade} ${sig.shortTag}${statusSuffix}`;

        ctx.font = '700 10px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
        const tw = ctx.measureText(text).width;
        const pw = tw + 12;
        const ph = 18;
        let px = Math.max(4, Math.min(width - pw - 4, x - pw / 2));
        let py = isLong ? triBaseY + 4 : triBaseY - ph - 4;

        // Simple collision avoidance so nearby signal pills never overlap
        for (let attempt = 0; attempt < 3; attempt++) {
          const overlaps = placedBoxes.some(
            (b) => px < b.x + b.w + 4 && px + pw + 4 > b.x && py < b.y + b.h + 2 && py + ph + 2 > b.y
          );
          if (!overlaps) break;
          py += dirSign * (ph + 4);
        }
        py = Math.max(4, Math.min(height - ph - 4, py));
        placedBoxes.push({ x: px, y: py, w: pw, h: ph });

        drawRoundedRect(ctx, px, py, pw, ph, 5);
        ctx.fillStyle = COLORS.pillBg;
        ctx.fill();
        ctx.strokeStyle = color;
        ctx.lineWidth = sig.grade === 'A+' ? 1.5 : 1.0;
        ctx.stroke();

        ctx.fillStyle = color;
        ctx.fillText(text, px + 6, py + 12.5);
      }
      ctx.restore();
    }

    _drawFormingPreview(ctx, width, height, pending, candles, indexToX, priceToY) {
      const bar = candles[pending.index];
      if (!bar) return;
      const x = indexToX(pending.index);
      if (x === null || x < 0 || x > width) return;

      const isLong = pending.direction === 'long';
      const anchorY = isLong ? priceToY(bar.low) : priceToY(bar.high);
      if (!Number.isFinite(anchorY)) return;

      ctx.save();
      const text = `◌ FORMING ${isLong ? 'LONG' : 'SHORT'} ${pending.grade} • WAIT CLOSE`;
      ctx.font = '700 10px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
      const tw = ctx.measureText(text).width;
      const pw = tw + 14;
      const ph = 19;
      const px = Math.max(6, Math.min(width - pw - 6, x - pw / 2));
      const py = Math.max(6, Math.min(height - ph - 6, isLong ? anchorY + 12 : anchorY - ph - 12));

      ctx.setLineDash([3, 2]);
      drawRoundedRect(ctx, px, py, pw, ph, 5);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
      ctx.fill();
      ctx.strokeStyle = COLORS.forming;
      ctx.lineWidth = 1.25;
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = COLORS.forming;
      ctx.fillText(text, px + 7, py + 13);
      ctx.restore();
    }

    _drawEdgeTag(ctx, rightX, y, text, color, alignRight = true) {
      ctx.save();
      ctx.font = '700 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      const tw = ctx.measureText(text).width;
      const pw = tw + 10;
      const ph = 15;
      const x = alignRight ? rightX - pw : rightX;
      const top = y - ph / 2;

      drawRoundedRect(ctx, x, top, pw, ph, 3);
      ctx.fillStyle = 'rgba(10, 15, 26, 0.92)';
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = color;
      ctx.fillText(text, x + 5, top + 10.5);
      ctx.restore();
    }
  }

  ns.CanvasOverlayRenderer = CanvasOverlayRenderer;
  ns.ChartColors = COLORS;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { CanvasOverlayRenderer, COLORS };
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
