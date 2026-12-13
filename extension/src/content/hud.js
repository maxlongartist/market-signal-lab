(function (root) {
  'use strict';

  const ns = (root.VestNQ = root.VestNQ || {});

  const HUD_CSS = `
    :host {
      all: initial;
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
      color: #e2e8f0;
      font-size: 12px;
      line-height: 1.35;
    }
    * { box-sizing: border-box; }
    .hud-shell {
      position: fixed;
      top: 138px;
      right: 306px;
      width: 308px;
      z-index: 2147483647;
      pointer-events: auto;
      background: rgba(9, 13, 24, 0.93);
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
      border: 1px solid rgba(56, 224, 245, 0.25);
      border-radius: 12px;
      box-shadow: 0 14px 36px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.05);
      overflow: hidden;
      user-select: none;
      transition: border-color 0.2s ease;
    }
    .hud-shell.collapsed {
      width: auto;
      min-width: 210px;
    }
    .hud-shell { max-width: calc(100vw - 16px); }
    .wave-readout { display: flex; flex-wrap: wrap; align-items: baseline; gap: 1px 7px; color: #b6bfd1; font: 10px/1.25 monospace; }
    .wave-readout span { white-space: nowrap; }
    .wave-readout strong { color: #c7a6ff; }
    .horizontal .wave-readout { grid-column: 1 / -1; }
    .horizontal-summary { display: none; }
    .hud-shell.horizontal:not(.collapsed) {
      width: min(560px, calc(100vw - 16px));
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      max-height: calc(100vh - 16px);
      overflow-y: auto;
    }
    .horizontal:not(.collapsed) .preset-controls:not([hidden]) { padding: 3px 8px; }
    .horizontal:not(.collapsed) .preset-controls select { width: 108px; }
    .horizontal .hud-body-panel { grid-column: 1 / -1; min-width: 0; }
    .horizontal:not(.collapsed) .horizontal-summary {
      display: flex; gap: 6px; align-items: center; flex-wrap: wrap; padding: 3px 6px;
    }
    .horizontal-summary .setup { flex: 1 1 110px; }
    .horizontal-summary button { white-space: nowrap; }
    .horizontal:not(.details-open) .hud-body { display: none; }
    .horizontal.details-open:not(.collapsed) .hud-body {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(min(255px, 100%), 1fr));
      align-items: center; padding: 4px 6px; gap: 3px 7px; max-height: 55vh; overflow-y: auto;
    }
    .horizontal .hud-header { padding: 3px 6px; gap: 4px; }
    .horizontal .header-actions { gap: 2px; }
    .horizontal .horizontal-summary .shadow-btn { flex: none; }
    .horizontal .preset-controls:not([hidden]) { gap: 3px; }
    .horizontal .metrics-grid, .horizontal .empty-state, .horizontal .signal-card,
    .horizontal .shadow-bar, .horizontal .toggles-grid, .horizontal .footer { grid-column: 1 / -1; }
    .horizontal .metrics-grid {
      display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 12px;
      border-block: 1px solid rgba(148,163,184,.14); padding: 3px 0;
    }
    .horizontal .metric { display: inline-flex; align-items: baseline; gap: 4px; padding: 0; background: none; border: 0; }
    .horizontal .metric-val { margin: 0; }
    .horizontal .empty-state { padding: 2px 0; text-align: left; background: none; border: 0; }
    .horizontal .history { display: inline; margin-left: 6px; }
    .horizontal .shadow-bar { flex-direction: row; flex-wrap: wrap; align-items: center; padding: 3px 5px; }
    .horizontal .shadow-top { flex: 1 1 auto; justify-content: flex-start; gap: 7px; }
    .horizontal .shadow-actions .shadow-btn { flex: none; }
    .horizontal .shadow-actions { align-items: center; }
    .horizontal .shadow-actions button { padding: 2px 5px; }
    .horizontal .toggles-grid { gap: 3px; }
    .horizontal .signal-card { padding: 4px 6px; gap: 3px; }
    .horizontal .levels-grid { grid-template-columns: repeat(auto-fit, minmax(115px, 1fr)); }
    .horizontal .context-strip, .horizontal .mtf-bar { padding: 3px 5px; }
    @media (min-width: 810px) {
      .hud-shell.horizontal.details-open:not(.collapsed) {
        width: 790px;
        grid-template-columns: repeat(24, minmax(0, 1fr));
        align-items: center;
        padding: 2px 5px;
        gap: 2px 0;
      }
      .horizontal.details-open:not(.collapsed) .hud-body-panel,
      .horizontal.details-open:not(.collapsed) .hud-body { display: contents; }
      .horizontal.details-open > :first-child { grid-area: 1 / 1 / 2 / 13; }
      .horizontal.details-open:has(.preset-controls[hidden]):has(.wave-readout) > :first-child { grid-column: 1 / 9; }
      .horizontal.details-open:has(.preset-controls[hidden]) .wave-readout { grid-area: 1 / 9 / 2 / 19; padding-inline: 4px; }
      .horizontal.details-open .preset-controls { grid-area: 1 / 13 / 2 / 19; }
      .horizontal.details-open .footer { grid-area: 1 / 19 / 2 / 25; border: 0; padding: 0 2px; }
      .horizontal.details-open .hud-body > .row:first-child { grid-area: 2 / 1 / 3 / 7; }
      .horizontal.details-open .hud-body > .row + .row { grid-area: 2 / 7 / 3 / 14; }
      .horizontal.details-open .metrics-grid { grid-area: 2 / 14 / 3 / 25; gap: 2px 6px; }
      .horizontal.details-open .mtf-bar { grid-area: 3 / 1 / 4 / 8; }
      .horizontal.details-open .context-strip { grid-area: 3 / 8 / 4 / 15; }
      .horizontal.details-open .empty-state { grid-area: 3 / 15 / 4 / 25; }
      .horizontal.details-open .toggles-grid { grid-area: 4 / 1 / 5 / 12; }
      .horizontal.details-open .shadow-bar { grid-area: 4 / 12 / 5 / 25; }
      .horizontal.details-open .signal-card { grid-area: 5 / 1 / 6 / 25; }
      .horizontal.details-open .hud-body > * { margin-inline: 2px; min-width: 0; }
      .horizontal.details-open .row, .horizontal.details-open .ctx-row { flex-wrap: wrap; }
      .horizontal.details-open .hud-header { border-radius: 6px; }
      .horizontal.details-open .badge { padding: 1px 4px; letter-spacing: 0; }
      .horizontal.details-open .row { gap: 2px; }
      .horizontal.details-open .metrics-grid { gap: 2px 5px; padding: 1px 0; border: 0; }
      .horizontal.details-open .metric { gap: 2px; }
      .horizontal.details-open .toggles-grid { gap: 2px; }
      .horizontal.details-open .toggle-chip { padding: 2px 4px; }
      .horizontal.details-open .shadow-top { flex: 0 1 auto; gap: 4px; }
      .horizontal.details-open .shadow-actions { gap: 2px; }
      .horizontal.details-open .shadow-bar { padding: 2px; gap: 3px; justify-content: space-between; }
      .horizontal.details-open .ctx-row { gap: 2px; }
      .horizontal.details-open .context-strip { gap: 1px; padding-block: 1px; }
    }
    @media (min-width: 895px) {
      .hud-shell.horizontal.details-open:not(.collapsed) { width: 878px; }
      .horizontal.details-open:has(.signal-card) .hud-header { padding-block: 2px; }
      .horizontal.details-open:has(.signal-card) .hud-body > .row:first-child { grid-area: 2 / 1 / 3 / 7; }
      .horizontal.details-open:has(.signal-card) .hud-body > .row + .row { grid-area: 2 / 7 / 3 / 15; }
      .horizontal.details-open:has(.signal-card) .mtf-bar { grid-area: 3 / 1 / 4 / 7; }
      .horizontal.details-open:has(.signal-card) .context-strip { grid-area: 3 / 7 / 4 / 15; }
      .horizontal.details-open:has(.signal-card) .metrics-grid { grid-area: 4 / 1 / 5 / 15; }
      .horizontal.details-open:has(.signal-card) .toggles-grid { grid-area: 5 / 1 / 6 / 15; }
      .horizontal.details-open:has(.signal-card) .shadow-bar { grid-area: 6 / 1 / 7 / 15; }
      .horizontal.details-open .signal-card {
        grid-area: 2 / 15 / 7 / 25; align-self: stretch; justify-content: center;
        gap: 2px; padding: 3px 5px;
      }
      .horizontal.details-open .signal-card .levels-grid { grid-template-columns: 1fr 1fr; gap: 1px 8px; }
      .horizontal.details-open .signal-card .prop-box { padding: 2px 3px; flex-wrap: wrap; }
      .horizontal.details-open .signal-card .reasons { gap: 2px; }
      .horizontal.details-open .signal-card .reason-chip { padding: 0 3px; }
    }
    @media (max-width: 590px) {
      .hud-shell.horizontal:not(.collapsed) { grid-template-columns: minmax(0, 1fr); }
    }
    .hud-shell.flash-long { border-color: #10e89e; box-shadow: 0 0 24px rgba(16, 232, 158, 0.35); }
    .hud-shell.flash-short { border-color: #fb3f64; box-shadow: 0 0 24px rgba(251, 63, 100, 0.35); }

    .hud-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 10px;
      background: linear-gradient(90deg, rgba(16, 232, 158, 0.12), rgba(56, 224, 245, 0.08));
      border-bottom: 1px solid rgba(148, 163, 184, 0.14);
      cursor: grab;
    }
    .hud-header:active { cursor: grabbing; }
    .brand {
      display: flex;
      align-items: center;
      gap: 6px;
      font-weight: 700;
      font-size: 11.5px;
      letter-spacing: 0.03em;
      color: #f8fafc;
    }
    .dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #64748b;
      flex-shrink: 0;
    }
    .dot.live { background: #10e89e; box-shadow: 0 0 8px #10e89e; }
    .dot.warn { background: #f59e0b; box-shadow: 0 0 8px #f59e0b; }

    .header-actions { display: flex; align-items: center; gap: 4px; }
    .icon-btn {
      background: rgba(30, 41, 59, 0.8);
      border: 1px solid rgba(148, 163, 184, 0.2);
      color: #cbd5e1;
      border-radius: 6px;
      width: 22px;
      height: 22px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      font-size: 11px;
      padding: 0;
    }
    .icon-btn:hover { background: rgba(51, 65, 85, 0.95); color: #fff; }
    .icon-btn.active { border-color: #10e89e; color: #10e89e; }

    .hud-body { padding: 9px 10px 10px; display: flex; flex-direction: column; gap: 8px; }
    .hud-shell.collapsed .hud-body { display: none; }

    .row { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 7px;
      border-radius: 999px;
      font-weight: 700;
      font-size: 10px;
      letter-spacing: 0.03em;
      background: rgba(30, 41, 59, 0.9);
      border: 1px solid rgba(148, 163, 184, 0.22);
      color: #e2e8f0;
    }
    .badge.bull { color: #10e89e; border-color: rgba(16, 232, 158, 0.45); background: rgba(16, 232, 158, 0.12); }
    .badge.bear { color: #fb3f64; border-color: rgba(251, 63, 100, 0.45); background: rgba(251, 63, 100, 0.12); }
    .badge.warn { color: #fbbf24; border-color: rgba(251, 191, 36, 0.45); background: rgba(251, 191, 36, 0.12); }
    .badge.danger { color: #f87171; border-color: rgba(248, 113, 113, 0.55); background: rgba(239, 68, 68, 0.16); }
    .badge.prime { color: #38e0f5; border-color: rgba(56, 224, 245, 0.45); background: rgba(56, 224, 245, 0.12); }
    .badge.pack { color: #c4b5fd; border-color: rgba(167, 139, 250, 0.45); background: rgba(139, 92, 246, 0.14); font-size: 9px; padding: 1.5px 6px; }
    .badge.smt { color: #22d3ee; border-color: rgba(34, 211, 238, 0.55); background: rgba(34, 211, 238, 0.15); font-size: 9px; padding: 1.5px 6px; }

    .context-strip {
      background: rgba(15, 23, 42, 0.82);
      border: 1px solid rgba(139, 92, 246, 0.24);
      border-radius: 7px;
      padding: 5px 7px;
      display: flex;
      flex-direction: column;
      gap: 4px;
      font-size: 9.8px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    .ctx-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .ctx-k { color: #94a3b8; font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif; font-weight: 600; font-size: 9px; text-transform: uppercase; letter-spacing: 0.03em; }
    .purple-txt { color: #c4b5fd; }

    .metrics-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 5px;
    }
    .metric {
      background: rgba(15, 23, 42, 0.85);
      border: 1px solid rgba(148, 163, 184, 0.12);
      border-radius: 7px;
      padding: 4px 5px;
      text-align: center;
    }
    .metric-label { font-size: 9px; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.04em; }
    .metric-val { font-size: 11px; font-weight: 700; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; margin-top: 1px; }
    .bull-txt { color: #10e89e; }
    .bear-txt { color: #fb3f64; }
    .cyan-txt { color: #38e0f5; }
    .amber-txt { color: #fbbf24; }

    .mtf-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 5px 7px;
      background: rgba(15, 23, 42, 0.78);
      border: 1px solid rgba(148, 163, 184, 0.12);
      border-radius: 7px;
      font-size: 10px;
    }
    .mtf-pills { display: flex; gap: 4px; }
    .mtf-pill {
      padding: 1px 6px;
      border-radius: 4px;
      font-weight: 700;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 9.5px;
      background: rgba(51, 65, 85, 0.6);
      color: #cbd5e1;
    }
    .mtf-pill.bull { background: rgba(16, 232, 158, 0.18); color: #10e89e; }
    .mtf-pill.bear { background: rgba(251, 63, 100, 0.18); color: #fb3f64; }

    .signal-card {
      background: rgba(15, 23, 42, 0.92);
      border: 1px solid rgba(148, 163, 184, 0.18);
      border-left: 3px solid #38e0f5;
      border-radius: 8px;
      padding: 8px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .signal-card.long { border-left-color: #10e89e; }
    .signal-card.short { border-left-color: #fb3f64; }
    .signal-card.forming { border-left-color: #f59e0b; border-style: dashed; border-left-style: solid; }

    .sig-title {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-weight: 800;
      font-size: 12px;
    }
    .levels-grid {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 4px 8px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 10.5px;
    }
    .lvl-row { display: flex; justify-content: space-between; }
    .lvl-k { color: #94a3b8; }

    .prop-box {
      display: flex;
      justify-content: space-between;
      align-items: center;
      background: rgba(30, 41, 59, 0.55);
      border-radius: 6px;
      padding: 4px 7px;
      font-size: 10px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      color: #cbd5e1;
    }
    .reasons { display: flex; flex-wrap: wrap; gap: 3px; }
    .reason-chip {
      font-size: 9px;
      padding: 1px 5px;
      border-radius: 4px;
      background: rgba(56, 224, 245, 0.11);
      border: 1px solid rgba(56, 224, 245, 0.25);
      color: #bae6fd;
    }

    .preset-controls:not([hidden]) {
      display: flex;
      gap: 6px;
      align-items: center;
      padding: 8px 10px 0;
    }
    .hud-shell.collapsed .preset-controls:not([hidden]) { display: none; }
    .preset-controls select {
      flex: 1;
      min-width: 0;
      padding: 4px 6px;
      color: #e0f2fe;
      background: #0f172a;
      border: 1px solid rgba(148, 163, 184, 0.3);
      border-radius: 5px;
      color-scheme: dark;
      font: inherit;
      cursor: pointer;
    }
    .preset-controls .toggle-chip { padding: 5px 7px; white-space: nowrap; }

    .toggles-grid {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
    }
    .toggle-chip {
      font-size: 9.5px;
      font-weight: 600;
      padding: 3px 6px;
      border-radius: 5px;
      border: 1px solid rgba(148, 163, 184, 0.2);
      background: rgba(15, 23, 42, 0.75);
      color: #94a3b8;
      cursor: pointer;
    }
    .toggle-chip.on {
      border-color: rgba(56, 224, 245, 0.55);
      background: rgba(56, 224, 245, 0.14);
      color: #e0f2fe;
    }

    .footer {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 9.5px;
      color: #64748b;
      padding-top: 2px;
      border-top: 1px solid rgba(148, 163, 184, 0.1);
    }
    .history { margin-top:5px; padding-top:4px; border-top:1px solid rgba(148,163,184,.14); font:9.5px monospace; color:#94a3b8; }
    .horizontal .history { padding:0; border:0; }
    .empty-state {
      text-align: center;
      padding: 10px 6px;
      color: #94a3b8;
      font-size: 11px;
      background: rgba(15, 23, 42, 0.65);
      border-radius: 8px;
      border: 1px dashed rgba(148, 163, 184, 0.2);
    }
    .shadow-bar {
      background: rgba(15, 23, 42, 0.88);
      border: 1px solid rgba(168, 85, 247, 0.32);
      border-radius: 8px;
      padding: 6px 8px;
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .shadow-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      font-size: 10px;
    }
    .shadow-pill {
      padding: 2px 6px;
      border-radius: 999px;
      font-weight: 800;
      font-size: 9.5px;
      cursor: pointer;
      border: 1px solid rgba(168, 85, 247, 0.55);
      background: rgba(168, 85, 247, 0.16);
      color: #e9d5ff;
    }
    .shadow-pill.off {
      border-color: rgba(148, 163, 184, 0.25);
      background: rgba(30, 41, 59, 0.7);
      color: #94a3b8;
    }
    .shadow-actions {
      display: flex;
      gap: 5px;
    }
    .shadow-btn {
      flex: 1;
      background: rgba(30, 41, 59, 0.85);
      border: 1px solid rgba(148, 163, 184, 0.25);
      color: #e2e8f0;
      border-radius: 5px;
      padding: 3px 6px;
      font-size: 10px;
      font-weight: 700;
      cursor: pointer;
    }
    .shadow-btn:hover { border-color: #38e0f5; color: #38e0f5; }
    .shadow-btn.journal {
      background: rgba(56, 224, 245, 0.14);
      border-color: rgba(56, 224, 245, 0.45);
      color: #e0f2fe;
    }
  `;

  function playAlertTone(direction, volume = 0.45) {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const freqs = direction === 'long' ? [660, 880, 1175] : [660, 494, 370];
      freqs.forEach((f, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.value = f;
        const start = ctx.currentTime + idx * 0.085;
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.exponentialRampToValueAtTime(Math.max(0.02, volume * 0.3), start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.16);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.18);
      });
      setTimeout(() => ctx.close().catch(() => {}), 700);
    } catch (_) {}
  }

  function escapeHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  class ScalperHUD {
    constructor({ settings, onSettingsChange, onRecalibrate, onOpenJournal, onRunReplay }) {
      this.settings = settings;
      this.onSettingsChange = onSettingsChange;
      this.onRecalibrate = onRecalibrate;
      this.onOpenJournal = onOpenJournal || (() => {});
      this.onRunReplay = onRunReplay || (() => {});
      this.analysis = null;
      this.shadowSummary = null;
      this.replayFeedback = null;
      this.host = null;
      this.shadow = null;
      this.shell = null;
      this.dragState = null;
    }

    mount() {
      if (this.host && this.host.isConnected) return;
      this.host = document.createElement('div');
      this.host.id = 'vest-nq-scalper-hud-host';
      this.host.style.cssText =
        'position:fixed !important;inset:0 !important;pointer-events:none !important;z-index:2147483647 !important;display:block !important;';
      this.shadow = this.host.attachShadow({ mode: 'open' });

      const style = document.createElement('style');
      style.textContent = HUD_CSS;
      this.shadow.appendChild(style);

      this.shell = document.createElement('div');
      this.shell.className = 'hud-shell' + (this.settings.hudCollapsed ? ' collapsed' : '');
      this.headerPanel = document.createElement('div');
      this.presetControls = document.createElement('div');
      this.bodyPanel = document.createElement('div');
      this.bodyPanel.className = 'hud-body-panel';
      this.presetControls.className = 'preset-controls';
      this.presetControls.hidden = true;
      this.presetControls.innerHTML = `
        <select aria-label="NQ strategy preset" title="Choose the NQ playbook used for signals and shadow entries">
          ${ns.Config.NQ_PRESETS.map((preset) => `<option value="${preset.id}">${preset.label}</option>`).join('')}
        </select>
        <button type="button" class="toggle-chip" aria-pressed="false" title="Show essential chart levels for the selected NQ strategy">Clean chart</button>
      `;
      this.presetSelect = this.presetControls.querySelector('select');
      this.cleanButton = this.presetControls.querySelector('button');
      this.presetSelect?.addEventListener('change', () => {
        this.onSettingsChange({ nqPreset: this.presetSelect.value, nqPresetSince: Date.now() / 1000 });
      });
      this.cleanButton?.addEventListener('click', () => {
        this.onSettingsChange({ nqCleanChart: !this.settings.nqCleanChart });
      });
      this.shell.appendChild(this.headerPanel);
      this.shell.appendChild(this.presetControls);
      this.shell.appendChild(this.bodyPanel);
      this.shadow.appendChild(this.shell);
      const rootNode = document.body || document.documentElement;
      if (rootNode) rootNode.appendChild(this.host);
      this.render();
      this.restorePosition();
      window.addEventListener('resize', () => this.restorePosition());

      if (!this._keepAliveTimer) {
        this._keepAliveTimer = setInterval(() => {
          const target = document.body || document.documentElement;
          if (this.host && !this.host.isConnected && target) {
            target.appendChild(this.host);
          }
        }, 1200);
      }
    }

    updateSettings(settings) {
      const previous = this.settings;
      this.settings = settings;
      if (this.shell) {
        this.shell.classList.toggle('collapsed', Boolean(settings.hudCollapsed));
      }
      this.render();
      const key = this.positionKey();
      if (this.shell && (previous.hudLayout !== settings.hudLayout ||
          previous.hudCollapsed !== settings.hudCollapsed ||
          previous[key]?.left !== settings[key]?.left || previous[key]?.top !== settings[key]?.top)) {
        this.restorePosition();
      }
    }

    positionKey() {
      return this.settings.hudLayout === 'horizontal' ? 'hudHorizontalPosition' : 'hudPosition';
    }

    restorePosition() {
      if (this.dragState) return;
      const saved = this.settings[this.positionKey()];
      const horizontal = this.settings.hudLayout === 'horizontal';
      const rect = this.shell.getBoundingClientRect();
      const left = saved?.left ?? (window.innerWidth - rect.width - (horizontal ? window.innerWidth * 0.23 : 306));
      this.place(left, saved?.top ?? (horizontal ? 70 : 138));
    }

    place(left, top) {
      const rect = this.shell.getBoundingClientRect();
      this.shell.style.left = `${Math.max(8, Math.min(window.innerWidth - rect.width - 8, left))}px`;
      this.shell.style.top = `${Math.max(8, Math.min(window.innerHeight - rect.height - 8, top))}px`;
      this.shell.style.right = 'auto';
    }

    updateAnalysis(analysis) {
      if (!analysis) return;
      // Preserve active chart pane sync status when top frame sends non-pane update
      if (this.analysis && this.analysis.hasChartPane && !analysis.hasChartPane) {
        analysis = Object.assign({}, analysis, {
          hasChartPane: true,
          renderSource: this.analysis.renderSource,
          hasTvApi: this.analysis.hasTvApi || analysis.hasTvApi,
        });
      }
      if (analysis.shadowSummary) this.shadowSummary = analysis.shadowSummary;
      this.analysis = analysis;
      this.render();
    }

    updateShadowSummary(summary) {
      this.shadowSummary = summary;
      this.render();
    }

    notifyNewSignal(signal) {
      if (!signal) return;
      if (this.settings.soundEnabled) {
        playAlertTone(signal.direction, this.settings.soundVolume);
      }
      if (this.shell) {
        const cls = signal.direction === 'long' ? 'flash-long' : 'flash-short';
        this.shell.classList.add(cls);
        setTimeout(() => this.shell && this.shell.classList.remove(cls), 2200);
      }
    }

    _attachHeaderDrag(headerEl) {
      headerEl.addEventListener('mousedown', (e) => {
        if (e.target.closest('button')) return;
        const rect = this.shell.getBoundingClientRect();
        this.dragState = {
          offsetX: e.clientX - rect.left,
          offsetY: e.clientY - rect.top,
        };
        const onMove = (ev) => {
          if (!this.dragState) return;
          this.place(ev.clientX - this.dragState.offsetX, ev.clientY - this.dragState.offsetY);
        };
        const onUp = () => {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          if (this.dragState) {
            const finalRect = this.shell.getBoundingClientRect();
            this.dragState = null;
            this.onSettingsChange({
              [this.positionKey()]: { left: Math.round(finalRect.left), top: Math.round(finalRect.top) },
            });
          }
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      });
    }

    render() {
      if (!this.shell) return;
      const a = this.analysis;
      const s = this.settings;
      const horizontal = s.hudLayout === 'horizontal';
      this.shell.classList.toggle('horizontal', horizontal);
      this.shell.classList.toggle('details-open', Boolean(this.detailsOpen));
      const isLive = Boolean(a && a.ready);
      const sym = (a && a.symbol) || 'NQ-PERP';
      const isNq = Boolean(a && a.symbol && ns.Config.isNQSymbol(sym));
      const cleanChart = isNq && s.nqCleanChart;
      this.presetControls.hidden = !isNq;
      const presetId = ns.Config.getNqPreset(s.nqPreset).id;
      if (this.presetSelect && this.presetSelect.value !== presetId) this.presetSelect.value = presetId;
      if (this.cleanButton) {
        this.cleanButton.classList.toggle('on', cleanChart);
        this.cleanButton.setAttribute('aria-pressed', String(Boolean(cleanChart)));
      }
      const dotClass = !s.enabled ? '' : isLive ? 'live' : 'warn';

      const reg = a && a.regime;
      const sess = a && a.session;
      const mtf = a && a.mtf;
      const stats = a && a.stats;
      // Only show FRESH live/actionable signals as an Entry Card — NEVER disguise a stale/closed historical trade as a live entry!
      const liveSig = (a && a.pendingSignal) || (a && a.activeSignal) || null;
      const staleSig = !liveSig && a && a.latestSignal ? a.latestSignal : null;
      const livePriceStr =
        a && Number.isFinite(a.lastPrice)
          ? ns.Config && ns.Config.formatAssetPrice
            ? ns.Config.formatAssetPrice(a.lastPrice, sym)
            : a.lastPrice.toFixed(2)
          : null;

      let signalHtml = '';
      if (!s.enabled) {
        signalHtml = `<div class="empty-state">Signals paused. Click ⏻ to re-enable on-chart signals.</div>`;
      } else if (a && a.nqPresetNotice) {
        signalHtml = `<div class="empty-state">${escapeHtml(a.nqPresetNotice)}</div>`;
      } else if (!isLive) {
        signalHtml = `<div class="empty-state">${escapeHtml((a && a.reason) || 'Connecting to Vest Markets chart feed...')}</div>`;
      } else if (liveSig) {
        const isLong = liveSig.direction === 'long';
        const isForming = Boolean(liveSig.forming);
        const dirLabel = isLong ? '▲ LONG' : '▼ SHORT';
        const dirClass = isLong ? 'bull-txt' : 'bear-txt';
        const cardClass = isForming ? 'forming' : isLong ? 'long' : 'short';
        const sizing = liveSig.sizing || {};
        const profile = ns.Config.getAssetProfile(sym);
        const slip = ns.Config.resolveSlippage(s.shadow, profile);
        const estimatedFill = ns.Config.roundToTick(a.lastPrice + (isLong ? slip : -slip), profile);
        const quality = !isForming && Number.isFinite(a.lastPrice) && ns.Config.entryQuality(liveSig, estimatedFill, profile, s.shadow);
        const entryReadout = quality ? `<div class="${quality.stale ? 'bear-txt' : 'cyan-txt'}">${quality.label}${quality.r != null ? ` · ${quality.r.toFixed(2)}R to TP1${quality.afterCosts ? ' after costs' : ''}` : ''}</div>` : '';
        const reasonsHtml = (liveSig.reasons || [])
          .map((r) => `<span class="reason-chip">${escapeHtml(r)}</span>`)
          .join('');
        const ageLabel = isForming
          ? 'WAIT FOR BAR CLOSE'
          : `${liveSig.timeEt || ''} • ${liveSig.barsAgo === 0 ? 'JUST CLOSED' : `${liveSig.barsAgo} bar${liveSig.barsAgo === 1 ? '' : 's'} ago`}${liveSig.locationTag ? ` • ${liveSig.locationTag}` : ''}`;

        signalHtml = `
          <div class="signal-card ${cardClass}">
            <div class="sig-title">
              <span class="${dirClass}">${dirLabel} • ${escapeHtml(liveSig.shortTag)}${liveSig.hasSMT ? ' <span class="badge smt">⚡ SMT</span>' : ''}</span>
              <span class="badge ${isForming ? 'warn' : isLong ? 'bull' : 'bear'}">
                ${isForming ? 'FORMING' : `${escapeHtml(liveSig.grade)} (${liveSig.score})`}
              </span>
            </div>
            <div style="font-size:9.5px;color:#94a3b8;font-family:monospace;margin-top:-3px;">${escapeHtml(ageLabel)}</div>
            ${entryReadout}
            <div class="levels-grid">
              <div class="lvl-row"><span class="lvl-k">Entry</span><span class="cyan-txt">${liveSig.entry}</span></div>
              <div class="lvl-row"><span class="lvl-k">SL (${sizing.stopPoints}pt)</span><span class="bear-txt">${liveSig.sl}</span></div>
              <div class="lvl-row"><span class="lvl-k">TP1 (${liveSig.rr1}R)</span><span class="bull-txt">${liveSig.tp1}</span></div>
              <div class="lvl-row"><span class="lvl-k">TP2 (${liveSig.rr2}R)</span><span class="cyan-txt">${liveSig.tp2}</span></div>
            </div>
            <div class="prop-box" title="Chart sizing. The 5m shadow scanner applies a separate paper risk cap.">
              <span>Size: <b>$${Number(sizing.notionalUSD || 0).toLocaleString()}</b></span>
              <span>Chart risk: <b>$${sizing.riskDollars || 0}</b> (${sizing.dllUsagePct || 0}% DLL)</span>
            </div>
            <div class="reasons">${reasonsHtml}</div>
          </div>
        `;
      } else {
        const histNote = staleSig
          ? `<div class="history">Last historical: ${staleSig.direction.toUpperCase()} ${escapeHtml(staleSig.grade)} @ ${staleSig.entry} (${escapeHtml(staleSig.status)} • ${escapeHtml(staleSig.timeEt || `${staleSig.barsAgo} bars ago`)})</div>`
          : '';
        signalHtml = `<div class="empty-state">Scanning live <b>${escapeHtml(sym)}</b>${livePriceStr ? ` @ <span class="cyan-txt">${escapeHtml(livePriceStr)}</span>` : ''} (Min: <b>${escapeHtml(s.minGrade)}</b>)${histNote}</div>`;
      }

      let waveHtml = '';
      if (s.enabled && s.elliottEnabled && isLive) {
        const wave = a.elliott?.wave;
        const parts = wave
          ? [`${wave.sign === 1 ? 'Bull' : 'Bear'} ${wave.points.map((_, i) => i).join('–')}`, wave.phase]
          : ['Waiting for confirmed pivots'];
        if (wave?.points.length === 3) {
          for (const [label, value] of [['Trigger', wave.trigger], ['T1', wave.tp1], ['T2', wave.tp2]]) {
            parts.push(`${label} ${ns.Config.formatAssetPrice(value, sym)}`);
          }
        }
        waveHtml = `<div class="wave-readout"><strong>EW</strong>${parts.map(part => `<span>${escapeHtml(part)}</span>`).join('')}</div>`;
      }
      const layerDefs = [
        ['signals', 'Signals'],
        ['tradeBoxes', 'SL/TP'],
        ['volumeProfile', 'VP'],
        ['smt', 'SMT'],
        ['fvg', 'FVG'],
        ['orb', 'ORB'],
        ['vwap', 'VWAP'],
        ['liquidity', 'Liq'],
        ['emaRibbon', 'EMA'],
        ['orderBlocks', 'OB'],
      ];
      if (a && a.strategyPack === 'crypto') {
        layerDefs.splice(4, 0, ['squeeze', 'Sqz']);
      }
      const waveButtons = `<button class="toggle-chip ${s.elliottEnabled ? 'on' : ''}" data-action="elliott" aria-pressed="${Boolean(s.elliottEnabled)}" title="Elliott Wave strategy">EW</button>
        <button class="toggle-chip ${s.layers.fibonacci ? 'on' : ''}" data-layer="fibonacci" aria-pressed="${Boolean(s.layers.fibonacci)}" title="Fibonacci retracements">Fib</button>`;
      const togglesHtml = layerDefs
        .map(
          ([key, label]) =>
            `<button class="toggle-chip ${s.layers[key] ? 'on' : ''}" data-layer="${key}">${label}</button>`
        )
        .join('');

      const ctxData = a && a.context ? a.context : null;
      let contextStripHtml = '';
      if (isLive && ctxData) {
        const loc = ctxData.location || { label: 'No Profile', isKeyLevel: false };
        const locCls = loc.isKeyLevel ? 'cyan-txt' : loc.zone === 'IN_VALUE' ? 'amber-txt' : 'purple-txt';

        const peer = ctxData.peer;
        let peerHtml = '<span style="color:#64748b;">Peer syncing...</span>';
        if (peer && peer.symbol) {
          const pShort = peer.symbol.replace(/-PERP|-USD-PERP/i, '');
          if (peer.smt) {
            const smtCls = peer.smt.direction === 'bullish' ? 'bull-txt' : 'bear-txt';
            peerHtml = `<span class="${smtCls}" style="font-weight:800;">⚡ ${peer.smt.direction === 'bullish' ? 'BULL' : 'BEAR'} SMT (${escapeHtml(pShort)})</span>`;
          } else if (peer.available) {
            const pCls = peer.bias === 'bullish' ? 'bull-txt' : peer.bias === 'bearish' ? 'bear-txt' : '';
            const pArrow = peer.bias === 'bullish' ? '↑' : peer.bias === 'bearish' ? '↓' : '•';
            const rsStr = Number.isFinite(peer.rsPct) ? ` RS ${peer.rsPct >= 0 ? '+' : ''}${peer.rsPct}%` : '';
            peerHtml = `<span class="${pCls}">${escapeHtml(pShort)}${pArrow}</span><span style="color:#94a3b8;">${escapeHtml(rsStr)}</span>`;
          }
        } else if (a.strategyPack === 'metals') {
          peerHtml = `<span class="amber-txt">COMEX Session</span>`;
        }

        const fund = ctxData.funding;
        const fundBit =
          fund && Number.isFinite(fund.rate)
            ? ` • Fund ${(fund.rate * 100).toFixed(3)}%`
            : ctxData.squeezeActive
              ? ` • COIL ${ctxData.squeezeBars}b`
              : '';

        const magAbove = ctxData.magnets && ctxData.magnets.above;
        const magBelow = ctxData.magnets && ctxData.magnets.below;
        const magAboveStr = magAbove ? `▲ ${magAbove.label} +${magAbove.dist}` : '▲ --';
        const magBelowStr = magBelow ? `▼ ${magBelow.label} -${magBelow.dist}` : '▼ --';

        contextStripHtml = `
          <div class="context-strip">
            <div class="ctx-row">
              <span><span class="ctx-k">LOC</span> <b class="${locCls}">${escapeHtml(loc.label)}</b></span>
              <span>${peerHtml}<span style="color:#94a3b8;">${escapeHtml(fundBit)}</span></span>
            </div>
            <div class="ctx-row" style="border-top:1px solid rgba(148,163,184,0.1);padding-top:3px;font-size:9.3px;">
              <span class="amber-txt">${escapeHtml(magAboveStr)}</span>
              <span style="color:#60a5fa;">${escapeHtml(magBelowStr)}</span>
            </div>
          </div>
        `;
      }

      const mtfPill = (label, biasObj) => {
        const b = biasObj ? biasObj.bias : 'neutral';
        const cls = b === 'bullish' ? 'bull' : b === 'bearish' ? 'bear' : '';
        const arrow = b === 'bullish' ? '↑' : b === 'bearish' ? '↓' : '•';
        return `<span class="mtf-pill ${cls}">${escapeHtml(label)}${arrow}</span>`;
      };

      const winRateStr =
        stats && stats.winRate !== null ? `${stats.winRate}% (${stats.netR >= 0 ? '+' : ''}${stats.netR}R)` : '--';
      const dllResetStr =
        sess && ns.TimeSessions
          ? ns.TimeSessions.formatMinutesDuration(sess.minutesToDllReset)
          : '--';

      const shCfg = s.shadow || { enabled: true, minGrade: 'A' };
      const shSum = this.shadowSummary;
      const shLive = shSum && shSum.live;
      const shAll = shSum && shSum.all;
      const shActive = shSum && shSum.activeTrade;
      let shadowMetaHtml = `<span style="color:#94a3b8;font-family:monospace;">0 trades logged</span>`;
      if (shActive) {
        const fp = Number(shActive.unrealizedPnl) || 0;
        const cls = fp >= 0 ? 'bull-txt' : 'bear-txt';
        shadowMetaHtml = `<span class="${cls}" style="font-family:monospace;font-weight:700;">${shActive.mode === 'REPLAY' ? 'REPLAY' : 'LIVE'} ${escapeHtml((shActive.symbol || shActive.assetId || 'NQ').replace(/-PERP$/i, ''))} #${shActive.seq} ${shActive.direction === 'long' ? 'L' : 'S'} ${fp >= 0 ? '+' : '-'}$${Math.abs(fp).toFixed(0)}</span>`;
      } else if (shLive && shLive.closedCount > 0) {
        const cls = shLive.netPnl >= 0 ? 'bull-txt' : 'bear-txt';
        shadowMetaHtml = `<span class="${cls}" style="font-family:monospace;font-weight:700;">LIVE ${shLive.wins}W-${shLive.losses}L • ${shLive.netPnl >= 0 ? '+' : '-'}$${Math.abs(shLive.netPnl).toFixed(0)}</span>`;
      } else if (shAll && shAll.closedCount > 0) {
        const cls = shAll.netPnl >= 0 ? 'bull-txt' : 'bear-txt';
        shadowMetaHtml = `<span class="${cls}" style="font-family:monospace;font-weight:700;">ALL ${shAll.wins}W-${shAll.losses}L (${shAll.winRate ?? 0}%) ${shAll.netPnl >= 0 ? '+' : '-'}$${Math.abs(shAll.netPnl).toFixed(0)}</span>`;
      }

      this.headerPanel.innerHTML = `
        <div class="hud-header" data-role="drag-handle">
          <div class="brand">
            <span class="dot ${dotClass}"></span>
            <span>VEST SCALPER</span>
            <span style="color:#38e0f5;font-family:monospace;font-size:10px;">${escapeHtml(sym)}${livePriceStr ? ` ${escapeHtml(livePriceStr)}` : ''}</span>
          </div>
          <div class="header-actions">
            <button class="icon-btn ${s.soundEnabled ? 'active' : ''}" data-action="sound" title="Toggle Sound Alerts">${s.soundEnabled ? '🔊' : '🔇'}</button>
            <button class="icon-btn" data-action="recalibrate" title="Sync & Recalibrate Chart Axis">⟳</button>
            <button class="icon-btn ${s.enabled ? 'active' : ''}" data-action="power" title="Enable/Pause Signals">⏻</button>
            <button class="icon-btn" data-action="layout" aria-label="Horizontal HUD" aria-pressed="${horizontal}" title="Switch to ${horizontal ? 'vertical' : 'horizontal'} HUD">${horizontal ? '↕' : '↔'}</button>
            <button class="icon-btn" data-action="collapse" title="Collapse/Expand HUD">${s.hudCollapsed ? '＋' : '－'}</button>
          </div>
        </div>
      `;
      const setup = !s.enabled ? 'Signals paused' : !isLive ? 'Connecting…' : a.nqPresetNotice ||
        (liveSig ? `${liveSig.forming ? 'Forming' : 'Confirmed'} · ${liveSig.direction.toUpperCase()} ${liveSig.grade} · ${liveSig.shortTag}` : 'Scanning');
      const detailsButton = horizontal ? `<button class="toggle-chip" data-action="details" aria-expanded="${Boolean(this.detailsOpen)}">Details ${this.detailsOpen ? '▴' : '▾'}</button>` : '';
      this.bodyPanel.innerHTML = `
        ${horizontal && !this.detailsOpen ? `<div class="horizontal-summary">
          <span class="badge ${reg ? reg.tone : ''}">${escapeHtml(reg?.label || 'INITIALIZING')}</span>
          <span class="setup">${escapeHtml(setup)}</span>
          <button class="shadow-pill ${shCfg.enabled ? '' : 'off'}" data-action="toggle-shadow" title="Toggle shadow paper trading">Shadow ${shCfg.enabled ? 'ON' : 'OFF'}</button>
          <button class="shadow-btn journal" data-action="open-journal">Journal</button>
          ${detailsButton}

        </div>` : ''}
        <div class="hud-body">
          <div class="row">
            <span class="badge ${reg ? reg.tone : ''}">${escapeHtml(reg ? reg.label : 'INITIALIZING')}</span>
            <span class="badge ${sess ? sess.quality : ''}">${escapeHtml(sess ? `${sess.shortName} • ${sess.clockStr}` : '--')}</span>
          </div>

          ${a && a.strategyPackLabel ? `<div class="row" style="margin-top:-3px;"><span class="badge pack">${escapeHtml(a.strategyPackLabel)}</span><span style="font-size:9.2px;color:#94a3b8;font-family:monospace;">${a.isSwingTf ? 'SWING 15m+' : 'INTRADAY'} • Min ${escapeHtml(s.minGrade)}</span></div>` : ''}

          <div class="mtf-bar">
            <span style="color:#94a3b8;font-weight:600;">MTF BIAS</span>
            <div class="mtf-pills">
              ${mtf ? mtfPill(mtf.baseLabel, mtf.base) + mtfPill(mtf.htf1Label, mtf.htf1) + mtfPill(mtf.htf2Label, mtf.htf2) : '<span class="mtf-pill">--</span>'}
            </div>
            <span class="${reg && reg.cvdBullish ? 'bull-txt' : 'bear-txt'}" style="font-weight:700;font-family:monospace;">
              CVD ${reg ? (reg.cvdBullish ? '▲' : '▼') : '•'}
            </span>
          </div>

          ${contextStripHtml}

          <div class="metrics-grid">
            <div class="metric">
              <div class="metric-label">ATR</div>
              <div class="metric-val cyan-txt">${reg ? reg.atr : '--'}</div>
            </div>
            <div class="metric">
              <div class="metric-label">ADX</div>
              <div class="metric-val ${reg && reg.adx >= 22 ? 'bull-txt' : 'amber-txt'}">${reg ? reg.adx : '--'}</div>
            </div>
            <div class="metric">
              <div class="metric-label">RVOL</div>
              <div class="metric-val ${reg && reg.rvol >= 1.25 ? 'bull-txt' : ''}">${reg ? `${reg.rvol}x` : '--'}</div>
            </div>
            <div class="metric">
              <div class="metric-label" title="Closed signals in the scanned chart history using the selected exit mode. R is before fees and slippage. The journal measures shadow fills after costs.">${horizontal ? 'Sample' : 'Chart sample'}${Number.isInteger(stats?.closed) ? ` · ${stats.closed}` : ''}</div>
              <div class="metric-val ${stats && stats.netR >= 0 ? 'bull-txt' : 'bear-txt'}">${escapeHtml(winRateStr)}</div>
            </div>
          </div>

          ${signalHtml}
          ${waveHtml}

          <div class="shadow-bar">
            <div class="shadow-top">
              <button class="shadow-pill ${shCfg.enabled ? '' : 'off'}" data-action="toggle-shadow" title="Toggle Auto Shadow Paper-Trading">
                SHADOW ${shCfg.enabled ? 'ON' : 'OFF'} (Min ${escapeHtml(shCfg.minGrade || 'A')})
              </button>
              ${shadowMetaHtml}
            </div>
            <div class="shadow-actions">
              <button class="shadow-btn" data-action="run-replay" title="Replay this chart and replace the previous replay for this market">${escapeHtml(this.replayFeedback || (horizontal ? '▶ Replay' : '▶ Replay Session'))}</button>
              <button class="shadow-btn journal" data-action="open-journal" title="Open journal and logs">${horizontal ? 'Journal' : '📓 Journal &amp; Logs'}</button>
              ${this.detailsOpen ? detailsButton : ''}
            </div>
          </div>

          <div class="toggles-grid">${cleanChart ? '' : togglesHtml}${waveButtons}</div>

          <div class="footer">
            <span>${escapeHtml((a && a.renderSource) || 'syncing')} • ${a ? a.barCount || 0 : 0} bars</span>
            <span>DLL Reset: ${escapeHtml(dllResetStr)}</span>
          </div>
        </div>
      `;

      const headerEl = this.shell.querySelector('[data-role="drag-handle"]');
      if (headerEl) this._attachHeaderDrag(headerEl);

      this.shell.querySelectorAll('[data-action]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const act = btn.dataset.action;
          if (act === 'elliott') {
            this.onSettingsChange({elliottEnabled: !s.elliottEnabled});
          } else if (act === 'layout') {
            this.onSettingsChange({ hudLayout: horizontal ? 'vertical' : 'horizontal' });
          } else if (act === 'details') {
            this.detailsOpen = !this.detailsOpen;
            this.render();
            this.restorePosition();
          } else if (act === 'collapse') {
            this.onSettingsChange({ hudCollapsed: !this.settings.hudCollapsed });
          } else if (act === 'power') {
            this.onSettingsChange({ enabled: !this.settings.enabled });
          } else if (act === 'sound') {
            this.onSettingsChange({ soundEnabled: !this.settings.soundEnabled });
          } else if (act === 'recalibrate') {
            this.onRecalibrate();
          } else if (act === 'toggle-shadow') {
            const curSh = this.settings.shadow || { enabled: true };
            this.onSettingsChange({ shadow: { enabled: !curSh.enabled } });
          } else if (act === 'open-journal') {
            this.onOpenJournal();
          } else if (act === 'run-replay') {
            this.replayFeedback = '⟳ Running...';
            this.render();
            this.onRunReplay((res) => {
              this.replayFeedback = res && res.ok ? `✓ ${res.openedCount} trades` : (res && res.error) || 'Replay unavailable';
              this.render();
              setTimeout(() => {
                this.replayFeedback = null;
                this.render();
              }, 2400);
            });
          }
        });
      });

      this.shell.querySelectorAll('[data-layer]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const key = btn.dataset.layer;
          this.onSettingsChange({
            layers: { [key]: !this.settings.layers[key] },
          });
        });
      });
    }
  }

  ns.ScalperHUD = ScalperHUD;
})(typeof globalThis !== 'undefined' ? globalThis : window);
