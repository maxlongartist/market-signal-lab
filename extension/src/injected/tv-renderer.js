(function (root) {
  'use strict';

  const ns = (root.VestNQ = root.VestNQ || {});

  /**
   * Native TradingView Charting Library Drawing API Renderer.
   * Draws signals, FVG/ORB boxes, and Entry/SL/TP levels directly into TradingView's
   * entity graph using `disableSave: true` so user layouts are never polluted.
   */
  class TVNativeRenderer {
    constructor() {
      this.managedIds = new Set();
      this.lastSignature = '';
      this.chartApi = null;
      this.generation = 0;
    }

    setChartApi(api) {
      this.chartApi = api || null;
    }

    isReady() {
      return Boolean(
        this.chartApi &&
          typeof this.chartApi.createShape === 'function' &&
          typeof this.chartApi.removeEntity === 'function'
      );
    }

    clear() {
      this.generation++;
      if (!this.chartApi || typeof this.chartApi.removeEntity !== 'function') {
        this.managedIds.clear();
        this.lastSignature = '';
        return;
      }
      for (const id of this.managedIds) {
        try {
          this.chartApi.removeEntity(id);
        } catch (_) {}
      }
      this.managedIds.clear();
      this.lastSignature = '';
    }

    async _safeCreateShape(point, options, generation) {
      const api = this.chartApi;
      if (generation !== this.generation) return null;
      if (!this.chartApi || typeof this.chartApi.createShape !== 'function') return null;
      try {
        const res = await this.chartApi.createShape(point, options);
        if (res != null) {
          if (generation === this.generation && api === this.chartApi) this.managedIds.add(res);
          else api.removeEntity(res);
        }
        return res;
      } catch (_) {
        return null;
      }
    }

    async _safeCreateMultipoint(points, options, generation) {
      const api = this.chartApi;
      if (generation !== this.generation) return null;
      if (!this.chartApi || typeof this.chartApi.createMultipointShape !== 'function') return null;
      try {
        const res = await this.chartApi.createMultipointShape(points, options);
        if (res != null) {
          if (generation === this.generation && api === this.chartApi) this.managedIds.add(res);
          else api.removeEntity(res);
        }
        return res;
      } catch (_) {
        return null;
      }
    }

    async render(analysis, candles, settings) {
      if (!this.isReady() || !analysis || !analysis.ready || !candles || candles.length === 0) {
        return false;
      }

      const clean = analysis.assetId === 'NQ' && settings.nqCleanChart;
      const layers = clean
        ? { signals: true, tradeBoxes: true, orb: ns.Config.getNqPreset(settings.nqPreset).chartLevels === 'orb' }
        : settings.layers || {};
      const latestSignal = clean ? analysis.activeSignal : analysis.latestSignal;
      const signals = clean ? (latestSignal ? [latestSignal] : []) : (analysis.signals || []).slice(-15);
      const lastTime = candles[candles.length - 1].time;
      const sigIds = signals.map((s) => `${s.id}:${s.status}`).join('|');
      const signature = `${analysis.symbol}:${lastTime}:${sigIds}:${JSON.stringify(layers)}:${JSON.stringify(analysis.elliott || null)}`;
      if (signature === this.lastSignature) return true;

      this.clear();
      this.lastSignature = signature;

      const generation = this.generation;
      const drawPoint = (point,opts) => this._safeCreateShape(point,opts,generation);
      const drawLine = (points,opts) => this._safeCreateMultipoint(points,opts,generation);
      const tf = analysis.timeframeSec || 60;
      const extendTime = lastTime + tf * 18;

      if (analysis.elliott) {
        const opts = {lock:true,disableSave:true,disableSelection:true,disableUndo:true};
        const points = analysis.elliott.wave?.points || [];
        for (const [number,p] of points.entries()) {
          await drawPoint({time:p.time,price:p.price},{...opts,shape:'text',text:'('+number+')',overrides:{color:'#c7a6ff'}});
        }
        for (const level of analysis.elliott.levels) {
          await drawLine([{time:level.time,price:level.price},{time:extendTime,price:level.price}],
            {...opts,shape:'trend_line',text:level.label+' '+level.price,overrides:{linecolor:'#c7a6ff',linestyle:2,showLabel:true}});
        }
      }

      // 1. Render Confirmed Signals directly as native TradingView shapes
      if (layers.signals) {
        for (const sig of signals) {
          const bar = candles[sig.index];
          if (!bar) continue;
          const isLong = sig.direction === 'long';
          const pad = Math.max(1.5, (sig.atr || 8) * 0.35);
          await drawPoint(
            { time: sig.time, price: isLong ? bar.low - pad : bar.high + pad },
            {
              shape: isLong ? 'arrow_up' : 'arrow_down',
              text: `${isLong ? 'LONG' : 'SHORT'} ${sig.grade} [${sig.score}] ${sig.shortTag}`,
              lock: true,
              disableSelection: true,
              disableSave: true,
              disableUndo: true,
              overrides: {
                color: isLong ? '#10e89e' : '#fb3f64',
                textcolor: '#ffffff',
                fontsize: 11,
                bold: true,
              },
            }
          );
        }
      }

      // 2. Render Latest Signal Entry / SL / TP1 / TP2 levels
      if (layers.tradeBoxes && latestSignal) {
        const s = latestSignal;
        const endT = extendTime;
        const drawLevel = (price, color, label) =>
          drawLine(
            [
              { time: s.time, price },
              { time: endT, price },
            ],
            {
              shape: 'trend_line',
              text: label,
              lock: true,
              disableSelection: true,
              disableSave: true,
              disableUndo: true,
              overrides: {
                linecolor: color,
                textcolor: color,
                linewidth: 2,
                linestyle: 2,
                showLabel: true,
                fontsize: 10,
              },
            }
          );

        await drawLevel(s.entry, '#38bdf8', `ENTRY ${s.entry}`);
        await drawLevel(s.sl, '#fb3f64', `SL ${s.sl} (-${s.sizing.stopPoints}pt)`);
        await drawLevel(s.tp1, '#10e89e', `TP1 ${s.tp1} (${s.rr1}R)`);
        await drawLevel(s.tp2, '#22d3ee', `TP2 ${s.tp2} (${s.rr2}R)`);
      }

      // 3. Render Unmitigated FVGs
      if (layers.fvg && analysis.structure && analysis.structure.fvgs) {
        const fvgs = analysis.structure.fvgs.slice(-6);
        for (const f of fvgs) {
          const isBull = f.direction === 'bullish';
          await drawLine(
            [
              { time: f.time, price: f.top },
              { time: extendTime, price: f.bottom },
            ],
            {
              shape: 'rectangle',
              lock: true,
              disableSelection: true,
              disableSave: true,
              disableUndo: true,
              overrides: {
                color: isBull ? 'rgba(16, 232, 158, 0.5)' : 'rgba(251, 63, 100, 0.5)',
                backgroundColor: isBull ? 'rgba(16, 232, 158, 0.14)' : 'rgba(251, 63, 100, 0.14)',
                fillBackground: true,
                transparency: 85,
              },
            }
          );
        }
      }

      // 4. Render NY Opening Range Box
      if (layers.orb && analysis.structure && analysis.structure.orb) {
        const orb = analysis.structure.orb;
        await drawLine(
          [
            { time: orb.startTime, price: orb.high },
            { time: extendTime, price: orb.low },
          ],
          {
            shape: 'rectangle',
            lock: true,
            disableSelection: true,
            disableSave: true,
            disableUndo: true,
            overrides: {
              color: '#f59e0b',
              backgroundColor: 'rgba(245, 158, 11, 0.08)',
              fillBackground: true,
              transparency: 90,
            },
          }
        );
      }

      return true;
    }
  }

  ns.TVNativeRenderer = TVNativeRenderer;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { TVNativeRenderer };
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
