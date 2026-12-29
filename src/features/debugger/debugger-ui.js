/**
 * Sameko Dev C++ IDE - Debugger UI (renderer)
 *
 * Self-contained GDB/MI debug front-end. Talks to main ONLY through
 * window.electronAPI.debug* (defined in preload.js). Renders its own panel and
 * toolbar, manages Monaco breakpoint glyphs + the current-line marker, and
 * builds the Variables / Watch trees.
 *
 * Design principle ("nothing left to remove"): Locals, Watch and Hover are the
 * SAME mechanism — GDB variable objects / evaluate — surfaced from three input
 * points. There is one tree renderer, one value pipeline.
 *
 * Dual-export (renderer module convention). No require('electron') here.
 *
 * @module src/features/debugger/debugger-ui
 */

(function () {
    'use strict';

    const api = () => window.electronAPI;
    // Monaco's AMD loader exposes `monaco` as a lexical global that is NOT
    // necessarily a window property. Reference the bare identifier (resolves up
    // the shared global scope) and fall back to window.monaco. Using
    // `window.monaco` alone silently returned undefined -> handlers never fired.
    let _mon = null;
    function mon() {
        if (_mon) return _mon;
        try { if (typeof monaco !== 'undefined' && monaco) return (_mon = monaco); } catch (_) { }
        if (window.monaco) return (_mon = window.monaco);
        return null;
    }

    // ---- state -------------------------------------------------------------
    let state = 'idle';                 // idle | starting | running | stopped
    let startGen = 0;                   // bumped by Stop: a start still compiling gives up
    let inited = false;
    const bpByFile = new Map();         // normPath -> Map(line -> {condition, id})
    const realPathByKey = new Map();    // normPath -> original-case path (survives tab close)
    // Breakpoint dots, the paused-line arrow, the hover ghost and the replay
    // arrow are drawn per editor pane: decoration ids only exist on the model
    // they were created on, and the two panes of split view show different files.
    const paneState = new Map();        // editor -> { model, bp, bpLines, bpKey, cur, hover, hoverLine, hist }
    const wiredEditors = new WeakSet();
    const stoppedCtxKeys = [];          // one Monaco context key per editor: true only while stopped
    const liveCtxKeys = [];             // and one that is true during a whole session
    let hoverProviderReg = null;
    let varSeq = 0;
    // Registry of live GDB variable objects, keyed by varobj name. Each record
    // maps a varobj to its DOM value cell so `-var-update` can patch the exact
    // node in place (and flag it 'changed') instead of tearing the whole tree
    // down every stop. See applyVarUpdate().
    //   node = { row, name, exp, valEl, numchild, depth, expanded,
    //            childRows:[DOM], childNodes:[record], kind:'local'|'watch'|'child' }
    const varNodes = new Map();
    // Watch/expr rows with no backing varobj (not addressable). Re-evaluated on
    // every stop so they stay fresh — they just never get the yellow highlight.
    const evalNodes = [];               // [{ valEl, expr }]
    let lastFrameKey = null;            // identity of the frame being looked at
    let treesFrame = null;              // the frame the trees show in full; null while they are incomplete
    const shownLocals = new Set();      // names with a row in Variables
    const watches = [];                 // array of expression strings
    const watchpoints = new Map();
    const pendingWatchpoints = new Map();
    const watchArrays = new Map();
    const WATCH_ARRAY_LIMIT = 200;
    let stopNumber = 0;
    let stopFrames = [];
    let stopDepth = 0;                  // the real stack depth; stopFrames holds the top 200
    let stopThreads = [];               // threads running the user's code
    let stopThreadId = null;
    let selectedFrame = 0;
    let lastRawEndedNL = true;           // did the last program-output chunk end with '\n'?

    // Bold, thick-stroke toolbar icons (matches the app's filled/thick icon style
    // rather than thin unicode glyphs). All 24×24, currentColor, sized via CSS.
    const SW = 'fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"';
    const DOT = '<circle cx="12" cy="18.6" r="1.8" fill="currentColor" stroke="none"/>';
    const ICONS = {
        play: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M8 5.4v13.2l10.6-6.6z"/></svg>',
        pause: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M7 5h3.2v14H7zm6.8 0H17v14h-3.2z"/></svg>',
        stop: '<svg viewBox="0 0 24 24"><rect x="6.5" y="6.5" width="11" height="11" rx="2.2" fill="currentColor"/></svg>',
        stepOver: `<svg viewBox="0 0 24 24" ${SW}><path d="M6 13.5a6 6 0 1 1 12 0"/><path d="M15.3 10.8 18 13.5l2.7-2.7"/>${DOT}</svg>`,
        stepInto: `<svg viewBox="0 0 24 24" ${SW}><path d="M12 4v9"/><path d="M8.2 9.3 12 13l3.8-3.7"/>${DOT}</svg>`,
        stepOut: `<svg viewBox="0 0 24 24" ${SW}><path d="M12 13V4"/><path d="M8.2 7.7 12 4l3.8 3.7"/>${DOT}</svg>`,
        close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
        help: `<svg viewBox="0 0 24 24" ${SW}><circle cx="12" cy="12" r="9"/><path d="M9.4 9.2a2.7 2.7 0 1 1 3.4 2.6c-.6.2-.8.7-.8 1.3v.4"/><circle cx="12" cy="17" r="1.2" fill="currentColor" stroke="none"/></svg>`,
        // Auto dry run: three "code lines" with an arrow walking down them.
        auto: `<svg viewBox="0 0 24 24" ${SW}><path d="M10.5 5.5H21M10.5 12H21M10.5 18.5H21"/><path d="M4.5 4.5v12.5"/><path d="M1.9 14.4 4.5 17l2.6-2.6"/></svg>`,
        // Back = the mirror of stepOver, so "hop back one line" reads as the
        // opposite of "hop forward one line" at a glance.
        back: `<svg viewBox="0 0 24 24" ${SW}><path d="M18 13.5a6 6 0 1 0-12 0"/><path d="M8.7 10.8 6 13.5l-2.7-2.7"/>${DOT}</svg>`,
        more: '<svg viewBox="0 0 24 24"><g fill="currentColor"><circle cx="5.5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="18.5" cy="12" r="2"/></g></svg>',
        restart: `<svg viewBox="0 0 24 24" ${SW}><path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20.3 3.6v4.6h-4.6"/></svg>`,
        picture: `<svg viewBox="0 0 24 24" ${SW} aria-hidden="true"><circle cx="6" cy="17.5" r="2.8"/><circle cx="12" cy="6" r="2.8"/><circle cx="18" cy="17.5" r="2.8"/><path d="M10.6 8.5 7.4 15M13.4 8.5l3.2 6.5"/></svg>`,
        eye: `<svg viewBox="0 0 24 24" ${SW}><path d="M2.5 12S6 5.8 12 5.8 21.5 12 21.5 12 18 18.2 12 18.2 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/></svg>`,
        pencil: `<svg viewBox="0 0 24 24" ${SW}><path d="M4 20l1-4.5L16.2 4.3a2.1 2.1 0 0 1 3 3L8 18.5z"/></svg>`,
        hash: `<svg viewBox="0 0 24 24" ${SW}><path d="M9.5 4 7.5 20M16.5 4l-2 16M4.5 9h16M3.5 15h16"/></svg>`,
        watchpoint: `<svg viewBox="0 0 24 24" ${SW}><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.2" fill="currentColor"/></svg>`,
        cursor: `<svg viewBox="0 0 24 24" ${SW}><path d="M4 5.5h9M4 12h5M4 18.5h9"/><path d="M20 12h-7.5M15.6 8.6 12.2 12l3.4 3.4"/></svg>`,
        threads: `<svg viewBox="0 0 24 24" ${SW}><path d="M7 4v6a4 4 0 0 0 4 4h2a4 4 0 0 1 4 4v2M17 4v4M7 14v6"/></svg>`,
        bug: `<svg viewBox="0 0 24 24" ${SW}><rect x="8" y="7" width="8" height="12" rx="4"/><path d="M8 11H4m16 0h-4M8 16H4.6m15.4 0h-3.4M9.2 7.4 7.6 4.6m7.2 2.8 1.6-2.8"/></svg>`,
    };

    // Gutter marks, as data-URIs so the SAME image can be drawn in Monaco's glyph
    // margin AND in the legend inside the help popover — the legend can never
    // drift from what the editor actually shows.
    //   bp   solid red dot      = execution will pause here
    //   hit  red dot + arrow    = paused ON a breakpoint (line has NOT run yet)
    //   cur  yellow arrow       = paused here, no breakpoint
    const SVG = (body) => "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20viewBox='0%200%2024%2024'%3E" + body + '%3C/svg%3E';
    const GLYPH = {
        bp: SVG("%3Ccircle%20cx='12'%20cy='12'%20r='6.5'%20fill='%23e51400'/%3E"),
        cond: SVG("%3Ccircle%20cx='12'%20cy='12'%20r='6.5'%20fill='%23ff9e2c'/%3E"),
        pending: SVG("%3Ccircle%20cx='12'%20cy='12'%20r='6.5'%20fill='none'%20stroke='%238aa0b0'%20stroke-width='2.6'/%3E"),
        off: SVG("%3Ccircle%20cx='12'%20cy='12'%20r='6.5'%20fill='none'%20stroke='%237990a0'%20stroke-width='2.4'/%3E"),
        cur: SVG("%3Cpath%20d='M7%204.6v14.8L18.4%2012z'%20fill='%23ffcf5e'/%3E"),
        hit: SVG("%3Ccircle%20cx='12'%20cy='12'%20r='8.6'%20fill='%23e51400'/%3E%3Cpath%20d='M9.5%207.6v8.8L16.2%2012z'%20fill='%23ffcf5e'/%3E"),
        // Hollow arrow = a recorded step being replayed; the program is NOT here.
        hist: SVG("%3Cpath%20d='M8%205.6v12.8L17.2%2012z'%20fill='none'%20stroke='%23ffcf5e'%20stroke-width='2.1'%20stroke-linejoin='round'/%3E"),
    };

    // ---- path helpers ------------------------------------------------------
    function norm(p) { return p ? String(p).replace(/\\/g, '/').toLowerCase() : ''; }
    function activeTab() {
        if (!window.App || typeof getPreferredTabId !== 'function') return null;
        const id = getPreferredTabId();
        return (window.App.tabs || []).find(t => t.id === id) || null;
    }
    function activePath() { const t = activeTab(); return t ? t.path : null; }

    /** Every editor pane that exists (the right one once split view has been opened). */
    function editors() {
        const A = window.App;
        return A ? [A.editor, A.editor2].filter(Boolean) : [];
    }
    /** Path of the file a pane shows; null for the empty placeholder model. */
    function pathIn(ed) {
        const model = ed && ed.getModel ? ed.getModel() : null;
        if (!model) return null;
        const t = ((window.App && window.App.tabs) || []).find(x => x.model === model);
        return t ? t.path : null;
    }
    function blankPane(model) {
        return { model, bp: [], bpLines: [], bpKey: '', cur: [], hover: [], hoverLine: 0, hist: [], inline: [] };
    }
    /**
     * Decoration state of one pane, for the model it shows NOW. When the pane
     * has moved to another file since we last drew, our marks are removed from
     * the file it left (they would reappear when that file is shown again).
     */
    function paneOf(ed) {
        const model = ed.getModel();
        let s = paneState.get(ed);
        if (!s) { s = blankPane(model); paneState.set(ed, s); }
        if (s.model !== model) {
            const ids = s.bp.concat(s.cur, s.hover, s.hist, s.inline);
            if (ids.length && s.model && !s.model.isDisposed()) {
                try { s.model.deltaDecorations(ids, []); } catch (_) { }
            }
            s = blankPane(model);
            paneState.set(ed, s);
        }
        return s;
    }

    // ---- terminal routing --------------------------------------------------
    function toTerminalRaw(text) {
        if (!text) return;
        if (window.TerminalManager && window.TerminalManager.writeProgram) {
            window.TerminalManager.writeProgram(text, null, true);
        } else if (typeof window.log === 'function') {
            window.log(text, '');
        }
        lastRawEndedNL = /\n$/.test(text);
    }
    function sys(msg, type) { if (typeof window.log === 'function') window.log(msg, type || 'system'); }
    /** Ensure a following system line starts on its own row (program output may lack a trailing newline). */
    function freshLine() { if (!lastRawEndedNL) { toTerminalRaw('\n'); } }

    // ========================================================================
    // INIT
    // ========================================================================
    function init() {
        if (inited) return;
        inited = true;
        const step = (name, fn) => { try { fn(); } catch (e) { console.error('[Debugger] init step failed:', name, e); } };
        step('injectStyles', injectStyles);
        step('buildPanel', buildPanel);
        step('wireToolbar', wireToolbar);
        step('wireEditor', () => { for (const ed of editors()) wireEditor(ed); });
        step('wireEvents', wireEvents);
        step('wireHover', wireHover);
    }

    function injectStyles() {
        if (document.getElementById('sameko-debug-styles')) return;
        const MONO = "'Cascadia Code','JetBrains Mono',Consolas,monospace";
        const css = `
        /* One outline for the whole panel; everything inside is separated by
           hairlines and whitespace instead of nested boxes. */
        /* A panel of the dock (renderer/app/panel-layout.js), which places and sizes it. */
        #sameko-debug-panel{position:relative;min-height:0;
          background:var(--bg-glass-heavy,rgba(26,37,48,.97));color:var(--text-primary,#e0f0ff);
          border:1.5px solid var(--border-strong,var(--accent,#88c9ea));border-radius:var(--radius,20px);
          z-index:1;display:none;flex-direction:column;font-family:'Nunito','Segoe UI',sans-serif;
          font-size:12.5px;box-shadow:var(--shadow-soft,0 12px 44px rgba(0,0,0,.4));overflow:hidden}
        #sameko-debug-panel.open{display:flex}
        /* Row 1: what the session is doing + the two window-ish buttons. */
        .sdbg-head-bar{display:flex;align-items:center;gap:6px;padding:7px 9px 4px;flex:0 0 auto}
        .sdbg-title{font-size:9.5px;font-weight:800;text-transform:uppercase;letter-spacing:.09em;
          color:var(--text-muted,#7990a0);flex:0 0 auto}
        /* Row 2: transport. Every button is flex:1 over a shared row, so the set
           always spans the panel exactly — it can never wrap or overflow, at any
           panel width, and each target stays finger-sized. */
        .sdbg-toolbar{position:relative;z-index:5;display:flex;flex-wrap:nowrap;gap:4px;padding:0 9px 8px;align-items:stretch;flex:0 0 auto;
          border-bottom:1px solid var(--border,#3a6075);container-type:inline-size}
        /* Nothing to step through and nothing recorded: the Start button below is all there is. */
        .sdbg-toolbar[hidden]{display:none}
        /* Next line has its name and takes the room; the others are icons, named by their tooltips. */
        .sdbg-toolbar .sdbg-btn{flex:0 0 38px;height:36px}
        .sdbg-toolbar .sdbg-btn svg{width:20px;height:20px}
        .sdbg-toolbar .sdbg-btn.primary{flex:1 1 auto;gap:7px;max-width:220px}
        .sdbg-t{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;font-weight:800;line-height:1.2;
          font-family:'Nunito','Segoe UI',sans-serif;pointer-events:none}
        .sdbg-toolbar>.sdbg-btn:not(.primary)>.sdbg-t{display:none}
        /* The buttons a beginner can do without: a menu, or in the row where the panel is wide. */
        .sdbg-tools{position:absolute;top:calc(100% - 4px);right:9px;display:none;flex-direction:column;gap:2px;min-width:230px;padding:6px;
          border:1px solid var(--border-strong,var(--accent,#88c9ea));border-radius:14px;box-shadow:var(--shadow-soft,0 12px 44px rgba(0,0,0,.4));
          background:rgb(from var(--bg-glass-heavy,#1a2530) r g b / 1)}
        .sdbg-tools.open{display:flex}
        .sdbg-tools .sdbg-btn{flex:none;justify-content:flex-start;gap:10px;height:34px;padding:0 10px;background:transparent}
        .sdbg-tools .sdbg-t{font-size:12.5px;font-weight:700}
        .sdbg-tools .sdbg-chips{margin-left:auto;pointer-events:none}
        @container (min-width:480px){
          .sdbg-toolbar [data-act="more"]{display:none}
          .sdbg-tools,.sdbg-tools.open{display:contents}
          .sdbg-tools .sdbg-btn{flex:0 0 38px;justify-content:center;height:36px;padding:0;background:var(--bg-button,rgba(136,201,234,.10))}
          .sdbg-tools .sdbg-t{display:none}
          .sdbg-tools .sdbg-chips{display:none}
        }
        /* The first stops only: a bubble at Next line, over the panel instead of a row in it. */
        .sdbg-tip{position:absolute;top:calc(100% + 3px);z-index:1;max-width:230px;padding:8px 11px;border-radius:11px;pointer-events:none;
          font-size:12px;font-weight:700;line-height:1.35;background:var(--btn-primary-bg,var(--accent,#88c9ea));
          color:var(--btn-primary-text,#11212e);box-shadow:var(--shadow-soft,0 12px 44px rgba(0,0,0,.4));animation:sdbg-pop-in .18s cubic-bezier(.25,1,.5,1)}
        .sdbg-tip::before{content:'';position:absolute;top:-4px;left:28px;width:10px;height:10px;border-radius:2px;background:inherit;transform:rotate(45deg)}
        .sdbg-tip[hidden]{display:none}
        .sdbg-tools{z-index:2}
        .sdbg-note{display:flex;align-items:center;gap:10px;padding:8px 12px;flex:0 0 auto;font-size:12px;line-height:1.4;
          color:var(--text-primary,#e0f0ff);background:color-mix(in srgb,var(--warning,#ffb74d) 14%,transparent);
          border-bottom:1px solid var(--border,#3a6075)}
        .sdbg-note[hidden]{display:none}
        .sdbg-note>span{flex:1 1 auto;min-width:0}
        .sdbg-btn{background:var(--bg-button,rgba(136,201,234,.10));border:none;color:var(--text-secondary,#a9c2d4);
          border-radius:9px;flex:1 1 0;min-width:0;height:34px;cursor:pointer;font-size:12px;line-height:1;
          display:inline-flex;align-items:center;justify-content:center;padding:0;
          transition:background-color .12s,color .12s,opacity .12s}
        .sdbg-btn svg{width:18px;height:18px;display:block;pointer-events:none}
        /* The header-row buttons stay small and chromeless. */
        .sdbg-btn.sm{flex:0 0 auto;width:24px;height:24px;background:transparent;border-radius:7px}
        .sdbg-btn.sm svg{width:14px;height:14px}
        .sdbg-btn:hover:not(:disabled){background:var(--bg-button,rgba(136,201,234,.16));
          color:var(--accent,#88c9ea)}
        .sdbg-btn:disabled{opacity:.28;cursor:default}
        /* Next line is filled with the accent: the one button to press again and again. */
        .sdbg-btn.primary{background:var(--btn-primary-bg,var(--accent,#88c9ea));color:var(--btn-primary-text,#11212e);font-weight:800}
        .sdbg-btn.primary:hover:not(:disabled){background:var(--btn-primary-bg,var(--accent,#88c9ea));
          color:var(--btn-primary-text,#11212e);filter:brightness(1.06)}
        .sdbg-btn.primary:disabled{opacity:.45}
        .sdbg-btn.stop:hover:not(:disabled){background:rgba(255,107,129,.18);color:var(--error,#ff6b81)}
        /* A toggle that is currently ON (Auto dry run) stays filled. */
        .sdbg-btn.active,.sdbg-btn.active:hover:not(:disabled){background:var(--accent,#88c9ea);color:#11212e}
        /* Auto dry run strip — only visible while auto-stepping. */
        .sdbg-auto{display:none;align-items:center;gap:9px;padding:7px 11px;flex:0 0 auto;
          border-bottom:1px solid var(--border,#3a6075);background:var(--bg-button,rgba(136,201,234,.09))}
        .sdbg-auto.on{display:flex}
        .sdbg-auto .lbl{font-size:9.5px;font-weight:800;text-transform:uppercase;letter-spacing:.07em;
          color:var(--accent,#88c9ea);flex:0 0 auto}
        .sdbg-auto input[type=range]{flex:1 1 auto;min-width:0;height:3px;cursor:pointer;
          accent-color:var(--accent,#88c9ea)}
        .sdbg-auto .spd{flex:0 0 auto;font-family:${MONO};font-size:10px;
          color:var(--text-secondary,#a9c2d4);min-width:62px;text-align:right}
        /* A pause target inside the strip: while lines are flying past, the last
           thing a user should have to do is re-find a 34px icon in the toolbar. */
        .sdbg-auto-stop{flex:0 0 auto;border:none;cursor:pointer;border-radius:8px;
          background:var(--accent,#88c9ea);color:#11212e;font-weight:800;font-size:10px;
          text-transform:uppercase;letter-spacing:.05em;padding:5px 11px;
          font-family:'Nunito','Segoe UI',sans-serif}
        .sdbg-auto-stop:hover{filter:brightness(1.08)}
        /* Time-travel strip: shown only while browsing recorded history. */
        .sdbg-hist{display:none;align-items:center;gap:9px;padding:7px 11px;flex:0 0 auto;
          border-bottom:1px solid var(--border,#3a6075);background:rgba(255,207,94,.10)}
        .sdbg-hist.on{display:flex}
        .sdbg-hist .lbl{font-size:9.5px;font-weight:800;text-transform:uppercase;letter-spacing:.07em;
          color:#ffcf5e;flex:0 0 auto}
        .sdbg-hist-pos{flex:1 1 auto;min-width:0;font-family:${MONO};font-size:10.5px;
          color:var(--text-secondary,#a9c2d4);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .sdbg-hist-live{flex:0 0 auto;border:none;cursor:pointer;border-radius:8px;background:#ffcf5e;
          color:#241300;font-weight:800;font-size:10px;padding:5px 11px;
          font-family:'Nunito','Segoe UI',sans-serif}
        .sdbg-hist-live:hover{filter:brightness(1.08)}
        /* Rows shown from a recording are not live values — say so quietly. */
        .sdbg-body.replay .sdbg-val{color:var(--text-secondary,#a9c2d4)}
        .sdbg-close:hover:not(:disabled){background:rgba(255,107,129,.18);color:var(--error,#ff6b81)}
        /* Status as a coloured dot + word: readable at a glance, no pill chrome. */
        .sdbg-status{margin-left:auto;flex:0 1 auto;min-width:0;display:flex;align-items:center;gap:6px;
          font-weight:800;font-size:9.5px;color:var(--text-muted,#7990a0);
          text-transform:uppercase;letter-spacing:.07em;padding:0 7px 0 4px;
          white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .sdbg-dot{width:7px;height:7px;border-radius:50%;flex:0 0 7px;background:var(--text-muted,#7990a0)}
        .sdbg-status[data-s="starting"]{color:var(--accent,#88c9ea)}
        .sdbg-status[data-s="starting"] .sdbg-dot{background:var(--accent,#88c9ea);animation:sdbg-pulse 1s ease-in-out infinite}
        .sdbg-status[data-s="running"]{color:#7fe0a8}
        .sdbg-status[data-s="running"] .sdbg-dot{background:#7fe0a8;animation:sdbg-pulse 1.1s ease-in-out infinite}
        .sdbg-status[data-s="stopped"]{color:#ffcf5e}
        .sdbg-status[data-s="stopped"] .sdbg-dot{background:#ffcf5e}
        [data-theme-variant="light"] .sdbg-status:is([data-s="starting"],[data-s="running"],[data-s="stopped"]){color:var(--text-primary)}
        @keyframes sdbg-pulse{0%,100%{opacity:1}50%{opacity:.3}}
        /* The body is a flex column of sections. Each open section scrolls on its
           own, so Watch and Call Stack stay reachable no matter how many locals
           there are (the old single-scroll body pushed them off-screen). */
        .sdbg-body{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;overflow:hidden auto}
        /* Before the first stop there is no data at all — show ONE centred hint
           instead of three sections each saying "—". */
        .sdbg-body.empty>.sdbg-sec{display:none}
        .sdbg-body:not(.empty)>.sdbg-idle{display:none}
        .sdbg-idle{margin:auto;padding:20px 24px;text-align:center;color:var(--text-muted,#7990a0);
          font-size:12px;line-height:1.65}
        .sdbg-idle svg{width:30px;height:30px;opacity:.3;margin-bottom:11px}
        .sdbg-idle b{display:block;color:var(--text-secondary,#a9c2d4);font-weight:800;
          font-size:12.5px;margin-bottom:4px}
        /* The "how to start" hint is noise while a run is already in flight. */
        .sdbg-idle.busy>:is(span,button),.sdbg-idle>:empty{display:none}
        .sdbg-go,.sdbg-walk,.sdbg-note>button{border:none;cursor:pointer;font-family:inherit;font-weight:800;border-radius:999px}
        .sdbg-go{display:flex;align-items:center;justify-content:center;gap:8px;margin:14px auto 0;padding:10px 20px;font-size:13px;
          background:var(--btn-primary-bg,var(--accent,#88c9ea));color:var(--btn-primary-text,#11212e)}
        .sdbg-go:hover{filter:brightness(1.08)}
        .sdbg-go kbd{all:unset;font-size:11px;opacity:.7}
        .sdbg-walk{display:block;margin:6px auto 0;padding:7px 14px;font-size:12px;background:transparent;color:var(--accent,#88c9ea)}
        .sdbg-walk:hover{background:var(--bg-button,rgba(136,201,234,.10))}
        .sdbg-note>button{flex:none;padding:6px 12px;font-size:11.5px;background:var(--btn-primary-bg,var(--accent,#88c9ea));color:var(--btn-primary-text,#11212e)}
        .sdbg-sec{display:flex;flex-direction:column;min-height:0;flex:0 0 auto;
          border-top:1px solid var(--border,#3a6075)}
        .sdbg-sec:first-of-type{border-top:none}
        /* Open sections size to their content and stack from the top, so slack
           collects in ONE place at the bottom instead of three gaps. When the
           content does overflow they shrink proportionally (Variables, being the
           tallest, keeps the largest share) and each scrolls on its own. */
        .sdbg-sec.open{flex:0 1 auto;min-height:66px}
        /* The input takes that height by itself: room for a watched value too. In a panel too
           short for every section's least height the whole body scrolls. */
        .sdbg-sec.open[data-sec="watch"]:has(.sdbg-row){min-height:118px}
        .sdbg-head{display:flex;align-items:center;gap:7px;padding:8px 11px;flex:0 0 auto;
          cursor:pointer;user-select:none;
          font-weight:800;text-transform:uppercase;letter-spacing:.08em;font-size:10px;
          color:var(--text-muted,#7990a0);transition:color .12s}
        .sdbg-head:hover{color:var(--accent,#88c9ea)}
        .sdbg-sec.open>.sdbg-head{color:var(--accent,#88c9ea)}
        .sdbg-caret{width:8px;height:8px;flex:0 0 8px;transition:transform .15s;
          border-left:4.5px solid currentColor;border-top:3.5px solid transparent;
          border-bottom:3.5px solid transparent;opacity:.85}
        .sdbg-sec.open>.sdbg-head .sdbg-caret{transform:rotate(90deg)}
        .sdbg-count{margin-left:auto;font-size:9.5px;font-weight:800;letter-spacing:.02em;
          color:var(--text-secondary,#a9c2d4);background:var(--bg-button,rgba(136,201,234,.16));
          border-radius:9px;padding:1px 7px;min-width:17px;text-align:center}
        .sdbg-count:empty{display:none}
        .sdbg-secbody{overflow:auto;min-height:0;flex:1 1 auto;padding-bottom:5px}
        .sdbg-sec:not(.open)>.sdbg-secbody,.sdbg-sec:not(.open)>.sdbg-watchin{display:none}
        .sdbg-row{display:flex;align-items:flex-start;padding:2px 10px;
          font-family:${MONO};cursor:default;line-height:1.55;border-radius:7px;margin:0 6px}
        .sdbg-row:hover{background:var(--bg-button,rgba(136,201,234,.14))}
        .sdbg-tw{width:15px;flex:0 0 15px;text-align:center;cursor:pointer;user-select:none;
          color:var(--text-muted,#7990a0)}
        .sdbg-name{color:var(--accent,#88c9ea);font-weight:700}
        .sdbg-eq{color:var(--text-muted,#7990a0);padding:0 5px;opacity:.65}
        .sdbg-val{color:var(--text-primary,#e0f0ff);white-space:pre-wrap;word-break:break-word}
        .sdbg-val.summary{color:var(--text-secondary,#a9c2d4)}
        .sdbg-val.changed{color:#ffcf5e;font-weight:700}
        .sdbg-frame{display:flex;align-items:center;gap:6px;padding:3.5px 11px;cursor:pointer;
          margin:0 6px;border-radius:7px}
        .sdbg-frame:hover{background:var(--bg-button,rgba(136,201,234,.14))}
        .sdbg-frame.sel{background:var(--bg-button,rgba(136,201,234,.22));font-weight:800}
        .sdbg-frame .tick{width:12px;flex:0 0 12px;color:var(--accent,#88c9ea);font-weight:900;font-size:12px}
        .sdbg-frame .fn{color:#7fe0a8;font-family:${MONO}}
        .sdbg-frame .loc{color:var(--text-muted,#7990a0);font-size:11px;margin-left:auto}
        /* Watch input: a quiet line that only lights up on focus. */
        .sdbg-watchin{width:calc(100% - 22px);margin:0 11px 5px;background:var(--bg-input,rgba(26,42,58,.55));
          border:1px solid transparent;color:var(--text-primary,#e0f0ff);border-radius:8px;
          padding:5px 9px;font-family:${MONO};font-size:11.5px;outline:none;flex:0 0 auto}
        .sdbg-watchin::placeholder{color:var(--text-muted,#7990a0);opacity:.75}
        .sdbg-watchin:focus{border-color:var(--accent,#88c9ea);background:var(--bg-input,#1a2a3a)}
        .sdbg-more{padding:3px 12px 5px 28px;color:var(--accent,#88c9ea);cursor:pointer;font-size:11px;font-weight:700}
        .sdbg-empty{color:var(--text-muted,#7990a0);padding:4px 17px;font-style:italic;font-size:11.5px}
        /* Remove-watch ×: dim until the row is hovered, red on target. */
        .sdbg-del{margin-left:auto;padding:0 3px;cursor:pointer;opacity:.3;font-weight:800;
          color:var(--text-muted,#7990a0);transition:opacity .12s,color .12s}
        .sdbg-row:hover .sdbg-del{opacity:.7}
        .sdbg-del:hover{opacity:1;color:var(--error,#ff6b81)}
        .sdbg-watchpoint{display:grid;place-items:center;flex:none;width:24px;min-height:24px;margin-left:auto;padding:1px;
          color:var(--text-secondary);background:transparent;border:1px solid transparent;border-radius:4px;cursor:pointer}
        .sdbg-watchpoint:hover,.sdbg-watchpoint[aria-pressed="true"]{color:var(--accent);border-color:currentColor}
        .sdbg-watchpoint:disabled{opacity:.45;cursor:default}
        .sdbg-watchpoint svg{width:14px;height:14px}
        .sdbg-watchpoint+.sdbg-del{margin-left:0}
        /* Watchpoint hit: a card above Variables, "expr  old → new". */
        .sdbg-watchpoint-hit{margin:6px 10px 2px;padding:7px 10px;border-radius:10px;
          background:color-mix(in srgb,var(--accent) 12%,transparent);color:var(--text-primary);overflow-wrap:anywhere}
        .sdbg-wph-title{display:flex;align-items:center;gap:6px;font-size:10.5px;font-weight:800;letter-spacing:.06em;
          text-transform:uppercase;color:var(--accent)}
        .sdbg-wph-title code{font-family:${MONO};font-size:12px;letter-spacing:0;text-transform:none;color:var(--text-primary)}
        .sdbg-wph-vals{display:flex;align-items:baseline;flex-wrap:wrap;gap:6px;margin-top:3px;font-family:${MONO};font-size:12px}
        .sdbg-wph-vals .old{color:var(--text-muted);text-decoration:line-through}
        .sdbg-wph-vals .new{color:var(--accent);font-weight:700}
        .sdbg-wph-vals .arrow{color:var(--text-muted)}
        .sdbg-body.replay>.sdbg-watchpoint-hit{display:none}
        .sdbg-sec[hidden]{display:none}
        .sdbg-map-key.changed{color:#ffcf5e;font-weight:700}
        .sdbg-crash{margin:6px 10px 2px;padding:8px 10px;border-radius:10px;
            border:1px solid color-mix(in srgb,var(--error,#e5484d) 55%,transparent);
            background:color-mix(in srgb,var(--error,#e5484d) 13%,transparent);color:var(--text-primary)}
        .sdbg-crash-title{color:var(--error,#e5484d);font-size:12.5px;font-weight:700}
        .sdbg-crash-where{margin-top:3px;font-family:${MONO};font-size:11.5px;overflow-wrap:anywhere}
        .sdbg-crash-hint{margin-top:4px;color:var(--text-secondary);font-size:11.5px;line-height:1.4}
        .sdbg-body.replay>.sdbg-crash{display:none}
        .sdbg-array{padding:4px 10px 6px 22px;font-family:${MONO};font-size:11px;color:var(--text-secondary)}
        .sdbg-array-cells{display:flex;gap:3px;overflow-x:auto}
        .sdbg-array-cells{padding-bottom:3px}
        .sdbg-array-cell{flex:none;display:grid;gap:1px;min-width:26px;text-align:center;padding:3px 6px;border-radius:7px;
          background:color-mix(in srgb,var(--text-primary) 7%,transparent);color:var(--text-primary)}
        .sdbg-array-cell>span:first-child{font-size:9.5px;color:var(--text-muted)}
        .sdbg-array-cell.changed{background:color-mix(in srgb,var(--accent) 22%,transparent);color:var(--accent);font-weight:700}
        .sdbg-array-cell.changed>span:first-child{color:var(--accent)}
        /* The guide on the ? button: a sheet over the panel, so the panel spends its height on data.
           Cards side by side where the panel is wide (under the editor). */
        .sdbg-pop{position:absolute;inset:0;z-index:6;display:none;box-sizing:border-box;overflow-y:auto;
          /* Always opaque, whatever the theme: the panel's text must not show through. */
          background:rgb(from var(--bg-glass-heavy,#1a2530) r g b / 1);
          border-top:1px solid var(--border,#3a6075);padding:10px;
          color:var(--text-secondary,#a9c2d4);font-size:12px;line-height:1.35;container-type:inline-size}
        .sdbg-pop.open{display:block;animation:sdbg-pop-in .16s cubic-bezier(.25,1,.5,1)}
        @keyframes sdbg-pop-in{from{opacity:0;transform:translateY(-6px)}}
        @media (prefers-reduced-motion:reduce){.sdbg-pop.open,.sdbg-tip{animation:none}}
        .sdbg-pop-in{columns:260px auto;column-gap:10px}
        .sdbg-help-btn.active{background:color-mix(in srgb,var(--accent,#88c9ea) 22%,transparent);color:var(--accent,#88c9ea)}
        .sdbg-card{break-inside:avoid;margin:0 0 10px;padding:11px 12px;border-radius:14px;
          background:color-mix(in srgb,var(--text-primary,#e0f0ff) 5%,transparent)}
        .sdbg-card-h{margin:0 0 9px;font-size:11px;font-weight:800;letter-spacing:.04em;
          color:color-mix(in srgb,var(--accent,#88c9ea) 60%,var(--text-primary,#e0f0ff))}
        .sdbg-card-rows{display:grid;gap:8px}
        .sdbg-help-row{display:grid;grid-template-columns:26px minmax(0,1fr) auto;align-items:center;gap:10px;min-height:26px}
        .sdbg-help-row b{display:block;color:var(--text-primary,#e0f0ff);font-size:12.5px;font-weight:700}
        .sdbg-help-row small{display:block;font-size:11px;color:var(--text-secondary,#a9c2d4)}
        /* The very icons of the toolbar and of the gutter. */
        .sdbg-tile{display:grid;place-items:center;width:26px;height:26px;border-radius:8px;
          background:color-mix(in srgb,var(--accent,#88c9ea) 18%,transparent);
          color:color-mix(in srgb,var(--accent,#88c9ea) 55%,var(--text-primary,#e0f0ff))}
        .sdbg-tile svg{width:16px;height:16px;display:block}
        .sdbg-tile.primary{background:var(--btn-primary-bg,var(--accent,#88c9ea));color:var(--btn-primary-text,#11212e)}
        .sdbg-tile.stop{background:color-mix(in srgb,var(--error,#ff6b81) 16%,transparent);
          color:color-mix(in srgb,var(--error,#ff6b81) 75%,var(--text-primary,#e0f0ff))}
        .sdbg-tile.mark{background:color-mix(in srgb,var(--text-primary,#e0f0ff) 7%,transparent)}
        .sdbg-steps{display:grid;gap:8px;margin:0;padding:0;list-style:none;counter-reset:step}
        .sdbg-steps>li{display:grid;grid-template-columns:26px minmax(0,1fr) auto;align-items:center;gap:10px;min-height:26px;
          color:var(--text-primary,#e0f0ff);font-size:12.5px;font-weight:600;counter-increment:step}
        .sdbg-steps>li::before{content:counter(step);display:grid;place-items:center;width:26px;height:26px;border-radius:50%;
          background:var(--btn-primary-bg,var(--accent,#88c9ea));color:var(--btn-primary-text,#11212e);font-size:12px;font-weight:900}
        .sdbg-chips{display:inline-flex;flex:none;align-items:center;gap:3px;white-space:nowrap}
        .sdbg-marks{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
        .sdbg-marks>span{display:inline-flex;align-items:center;gap:5px;padding:3px 9px 3px 6px;border-radius:999px;
          background:color-mix(in srgb,var(--text-primary,#e0f0ff) 7%,transparent);font-size:11px;font-weight:600;
          color:var(--text-primary,#e0f0ff);white-space:nowrap}
        /* Marks reuse the very images Monaco draws in the gutter. */
        .sdbg-lg{width:16px;height:16px;flex:0 0 16px;background:center/14px no-repeat}
        .sdbg-lg.bp{background-image:url("${GLYPH.bp}")}
        .sdbg-lg.hit{background-image:url("${GLYPH.hit}")}
        .sdbg-lg.cur{background-image:url("${GLYPH.cur}")}
        .sdbg-lg.cond{background-image:url("${GLYPH.cond}")}
        .sdbg-lg.off{background-image:url("${GLYPH.off}")}
        .sdbg-lg.hist{background-image:url("${GLYPH.hist}")}
        .sdbg-pop kbd,.sdbg-tools kbd{background:color-mix(in srgb,var(--text-primary,#e0f0ff) 8%,transparent);
          border:1px solid color-mix(in srgb,var(--text-primary,#e0f0ff) 22%,transparent);border-bottom-width:2px;
          border-radius:6px;padding:1px 6px;font-family:${MONO};font-size:10px;font-weight:700;
          color:var(--text-primary,#e0f0ff);min-width:16px;text-align:center;line-height:1.5}
        /* ---- gutter marks (see GLYPH above for what each one means) --------- */
        /* The line number itself becomes a solid badge so a breakpoint stays
           obvious even when the line-highlight sits on top of the gutter dot. */
        .sameko-bp-linenum{color:#fff!important;font-weight:800!important;background:#e51400;border-radius:5px}
        .sameko-bp-linenum-cond{color:#241300!important;font-weight:800!important;background:#ff9e2c;border-radius:5px}
        .sameko-bp-glyph{cursor:pointer;background:center/13px no-repeat url("${GLYPH.bp}")!important}
        .sameko-bp-cond{cursor:pointer;background:center/13px no-repeat url("${GLYPH.cond}")!important}
        /* Red-tinted whole line for an armed breakpoint (Dev-C++ feel). */
        .sameko-bp-line{background:rgba(229,20,0,.13)}
        /* Unresolved / pending breakpoint: a hollow, dim gray ring. */
        .sameko-bp-pending{cursor:pointer;opacity:.6;background:center/13px no-repeat url("${GLYPH.pending}")!important}
        .sameko-bp-linenum-pending{color:#11212e!important;font-weight:800!important;background:#8aa0b0;border-radius:5px}
        /* Disabled breakpoint: kept in place but off — hollow gray ring. */
        .sameko-bp-disabled{cursor:pointer;opacity:.5;background:center/13px no-repeat url("${GLYPH.off}")!important}
        .sameko-bp-linenum-disabled{color:#cfe0ea!important;font-weight:700!important;background:#5a6b78;border-radius:5px;opacity:.75}
        /* Hover affordance: a faint red dot under the cursor telling you "click
           here to set a breakpoint". Only on lines without a bp. */
        .sameko-bp-hover{cursor:pointer;opacity:.3;background:center/13px no-repeat url("${GLYPH.bp}")!important}
        .sameko-curline{background:rgba(255,207,94,.28)}
        /* Where execution is paused. On a plain line it's a yellow arrow; ON a
           breakpoint the arrow sits INSIDE the red dot, so "the program stopped
           here" is never confused with "a breakpoint lives here". */
        .sameko-arrow{background:center/15px no-repeat url("${GLYPH.cur}")!important}
        .sameko-arrow-bp{background:center/17px no-repeat url("${GLYPH.hit}")!important}
        /* The paused line's number turns yellow — the same "you are here" colour
           as the arrow and the line highlight. */
        .sameko-curline-num{color:#241300!important;font-weight:800!important;background:#ffcf5e;border-radius:5px}
        /* Replaying a recorded step: same colour family, hollow instead of solid,
           because the program is not actually sitting on this line. */
        .sameko-histline{background:rgba(255,207,94,.12)}
        .sameko-hist-arrow{background:center/15px no-repeat url("${GLYPH.hist}")!important}
        /* Values at the end of a line: what it uses, and what the line that ran changed. */
        .sameko-inline{margin-left:2.5em;color:var(--text-muted,#7990a0);font-style:italic;opacity:.9}
        .sameko-inline-changed{margin-left:2.5em;padding:0 6px;border-radius:5px;font-weight:700;color:var(--text-primary,#e0f0ff);
          background:color-mix(in srgb,var(--warning,#ffb74d) 26%,transparent)}
        /* Text prompt (Electron has no window.prompt) — used for conditional
           breakpoints. Same card language as the coach-mark guide. */
        #sameko-debug-prompt{position:fixed;inset:0;z-index:var(--z-dialog,20000);display:flex;align-items:flex-start;
          justify-content:center;padding-top:120px;background:rgba(6,12,18,.5);
          font-family:'Nunito','Segoe UI',sans-serif}
        .sdbg-prompt-card{background:var(--bg-glass-heavy,rgba(26,37,48,.98));color:var(--text-primary,#e0f0ff);
          border:2px solid var(--accent,#88c9ea);border-radius:var(--radius-sm,14px);padding:16px 18px;
          width:min(420px,90vw);box-shadow:var(--shadow-soft,0 18px 60px rgba(0,0,0,.5))}
        .sdbg-prompt-h{color:var(--accent,#88c9ea);font-weight:800;font-size:12px;text-transform:uppercase;
          letter-spacing:.05em;margin-bottom:10px}
        .sdbg-prompt-in{width:100%;background:var(--bg-input,#1a2a3a);color:var(--text-primary,#e0f0ff);
          border:1.5px solid var(--border,#3a6075);border-radius:10px;padding:8px 11px;
          font-family:${MONO};font-size:13px;outline:none}
        .sdbg-prompt-in:focus{border-color:var(--accent,#88c9ea)}
        .sdbg-prompt-row{display:flex;justify-content:flex-end;gap:8px;margin-top:12px}
        .sdbg-prompt-row button{border:none;border-radius:9px;padding:7px 16px;font-weight:800;
          font-size:12px;cursor:pointer;font-family:'Nunito','Segoe UI',sans-serif}
        .sdbg-prompt-cancel{background:var(--btn-bg,#2a4050);color:var(--text-primary,#e0f0ff)}
        .sdbg-prompt-ok{background:var(--accent,#88c9ea);color:#11212e}
        .sdbg-prompt-ok:hover,.sdbg-prompt-cancel:hover{filter:brightness(1.08)}`;
        const style = document.createElement('style');
        style.id = 'sameko-debug-styles';
        style.textContent = css;
        document.head.appendChild(style);
    }

    let els = {};

    // ---- section (accordion) state -----------------------------------------
    // Which sections are expanded, persisted so the panel returns the way it was
    // left. Call Stack starts collapsed: with a single frame it is pure noise.
    const SEC_KEY = 'sameko-debug-sections';
    const secOpen = { locals: true, watch: true, pictures: true, stack: false, threads: false };
    const secTouched = new Set();      // sections the user opened/closed by hand
    try {
        const saved = JSON.parse(localStorage.getItem(SEC_KEY) || 'null');
        if (saved) for (const k of Object.keys(secOpen)) if (typeof saved[k] === 'boolean') secOpen[k] = saved[k];
    } catch (_) { }

    /** One collapsible section: clickable header + count badge + scrolling body. */
    function sectionHtml(id, label, extra) {
        return `
            <div class="sdbg-sec${secOpen[id] ? ' open' : ''}" data-sec="${id}">
              <div class="sdbg-head"><span class="sdbg-caret"></span>${label}<span class="sdbg-count" id="sdbg-n-${id}"></span></div>
              ${extra || ''}
              <div class="sdbg-secbody" id="sdbg-${id}"></div>
            </div>`;
    }

    /** Expand/collapse a section; `auto` = a suggestion the user's choice overrides. */
    function setSection(id, open, auto) {
        if (auto && secTouched.has(id)) return;
        const sec = els.panel && els.panel.querySelector(`.sdbg-sec[data-sec="${id}"]`);
        if (!sec) return;
        secOpen[id] = open;
        sec.classList.toggle('open', open);
        if (!auto) { try { localStorage.setItem(SEC_KEY, JSON.stringify(secOpen)); } catch (_) { } }
    }

    /** Count badge next to a section title (blank when 0 — an empty badge hides). */
    function setCount(id, n) {
        const el = els.panel && els.panel.querySelector('#sdbg-n-' + id);
        if (el) el.textContent = n ? String(n) : '';
    }

    // ---- auto dry run ------------------------------------------------------
    // A "dry run" the way it is taught on paper: the debugger walks the program
    // one line at a time on a timer while the Variables tree updates, so a
    // learner can WATCH values change instead of pressing F10 a hundred times.
    const AUTO_TITLE = 'Auto dry run — walk through the program line by line, hands off';
    const AUTO_KEY = 'sameko-debug-auto-delay';
    let autoRunning = false;
    let autoTimer = null;
    let autoSteps = 0;
    // Default deliberately unhurried: at 0.6s a short program was over before a
    // user could read a line, let alone reach for the stop button.
    let autoDelay = 1000;                    // ms between lines
    try {
        const v = parseInt(localStorage.getItem(AUTO_KEY), 10);
        if (v >= 150 && v <= 3000) autoDelay = v;
    } catch (_) { }

    // 1000 -> "1s / line", 600 -> "0.6s / line" (no trailing ".0" or ".50").
    function autoLabel() { return (autoDelay / 1000).toFixed(2).replace(/\.?0+$/, '') + 's / line'; }

    function updateAutoUI() {
        if (!els.panel) return;
        const strip = els.panel.querySelector('.sdbg-auto');
        if (strip) strip.classList.toggle('on', autoRunning);
        const btn = els.panel.querySelector('[data-act="auto"]');
        if (btn) {
            btn.classList.toggle('active', autoRunning);
            paintTips();
        }
        if (els.autoSpd) els.autoSpd.textContent = autoLabel();
    }

    async function toggleAuto() {
        if (autoRunning) { stopAuto('Auto dry run stopped after ' + autoSteps + ' line(s).'); return; }
        if (state === 'running' || state === 'starting') return;
        autoRunning = true;
        autoSteps = 0;
        updateAutoUI();
        if (state === 'stopped') { scheduleAutoStep(); return; }
        // Nothing running yet — start a session that pauses on main(), so the dry
        // run has a first line even when no breakpoint is set.
        sys('Auto dry run: starting at main(), one line every ' + autoLabel().replace(' / line', '') + '.', 'system');
        await start({ breakAtMain: true });
        if (state === 'idle') stopAuto(null);   // start() bailed out (no file / build failed)
    }

    function stopAuto(msg) {
        if (!autoRunning) return;
        autoRunning = false;
        if (autoTimer) { clearTimeout(autoTimer); autoTimer = null; }
        updateAutoUI();
        if (msg) sys(msg, 'system');
    }

    /**
     * Queue the next line. Re-armed from onStopped, so one step = one stop.
     *
     * Uses Step INTO, not Step Over: a dry run is supposed to walk every line the
     * program executes, including the bodies of the user's own functions (Step
     * Over would skip `solve()` entirely and the run would be over in five
     * lines). The gdbinit skip rules keep this out of libstdc++.
     */
    function scheduleAutoStep() {
        if (autoTimer) clearTimeout(autoTimer);
        autoTimer = setTimeout(() => {
            autoTimer = null;
            if (!autoRunning || state !== 'stopped') return;
            autoSteps++;
            stepInto();
        }, autoDelay);
    }

    // ---- recorded history ("Back") -----------------------------------------
    // GDB on Windows/MinGW cannot execute backwards (reverse execution needs
    // Linux process-record), so Back replays a RECORDING instead: every stop
    // appends a snapshot of where the program was and what the locals held.
    // Browsing it is a read-only view — the program itself never moves.
    const HIST_MAX = 800;
    const HIST_CHARS = 4 * 1024 * 1024;  // of values, all steps together
    const history = [];
    let histChars = 0;
    let histIndex = -1;                 // -1 = live, otherwise an index into history

    function recordStep(d) {
        history.push({
            file: stopFile,
            line: stopLine,
            func: (stopFrames[0] && stopFrames[0].func) || (d.frame && d.frame.func) || '',
            locals: (d.locals || []).map(l => ({ name: l.name, value: l.value })),
            marks: [],
        });
        histChars += charsOf(history[history.length - 1]);
        while (history.length > HIST_MAX || (histChars > HIST_CHARS && history.length > 1)) {
            const gone = history.shift();
            histChars -= charsOf(gone);
            pictureChars -= gone.pictures?.length || 0;
        }
    }

    // What the pictures showed, by step. It has a limit of its own (a table is far larger than the
    // locals), and the oldest steps lose their pictures first, not their place in the history.
    const PICTURE_CHARS = 24 * 1024 * 1024;
    let pictures = null;                // DebugPictures, once the panel is built
    let pictureChars = 0;
    let pictureStop = 0;                // the stop the pictures were last read at

    /** The call being looked at: its depth from main, and its function. A deeper call is another `path`. */
    function pictureFrame() {
        return { depth: stopDepth - selectedFrame, func: stopFrames[selectedFrame]?.func || '' };
    }

    /** Read the pictures again and keep what they show with the step the program is at. */
    async function refreshPictures(token) {
        if (!pictures?.size) return;
        const step = history[history.length - 1];
        const live = selectedFrame;
        const recorded = await pictures.refresh(() => token !== stopToken || state !== 'stopped' || isReplaying(), pictureStop !== stopNumber, pictureFrame());
        if (!recorded) return;
        pictureStop = stopNumber;
        if (!step || live !== selectedFrame) return;
        pictureChars -= step.pictures?.length || 0;
        step.pictures = JSON.stringify(recorded);
        pictureChars += step.pictures.length;
        for (const old of history) {
            if (pictureChars <= PICTURE_CHARS || old === step) break;
            pictureChars -= old.pictures?.length || 0;
            old.pictures = null;
        }
    }

    const recordedPictures = (i) => (history[i]?.pictures ? JSON.parse(history[i].pictures) : null);

    function onPicturesChanged() {
        const sec = els.panel.querySelector('.sdbg-sec[data-sec="pictures"]');
        sec.hidden = !pictures.size;
        setCount('pictures', pictures.size);
        if (pictures.size) setSection('pictures', true, true);
        els.panel.querySelectorAll('.sdbg-picture').forEach(syncPictureButton);
        if (isReplaying()) pictures.showRecorded(recordedPictures(histIndex), recordedPictures(histIndex - 1));
        else if (state === 'stopped') queueTreeRefresh(refreshPictures);
    }

    function syncPictureButton(button) {
        const on = pictures.has(button.dataset.expr);
        button.setAttribute('aria-pressed', String(on));
        button.title = on ? 'Close picture' : 'View as picture';
    }

    function addPictureButton(row, expr) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'sdbg-picture';
        button.dataset.expr = expr;
        button.innerHTML = ICONS.picture;
        syncPictureButton(button);
        button.addEventListener('click', () => pictures.toggle(expr));
        row.querySelector('.sdbg-val').after(button);
    }

    const charsOf = step => step.locals.reduce((sum, l) => sum + (l.value?.length || 0), 0);

    function isReplaying() { return histIndex >= 0; }

    /** Show recorded step `i` (editor line + the locals as they were then). */
    function showHistory(i) {
        const h = history[i];
        if (!h) return;
        histIndex = i;
        if (els.body) els.body.classList.add('replay');
        const strip = els.panel && els.panel.querySelector('.sdbg-hist');
        if (strip) strip.classList.add('on');
        if (els.histPos) {
            const where = [h.func ? h.func + '()' : '', h.line ? I18n.t('line {0}', h.line) : '']
                .filter(Boolean).join(' ');
            els.histPos.textContent = I18n.t('step {0} / {1}', i + 1, history.length)
                + (where ? ' · ' + where : '');
        }
        setCount('locals', h.locals.length);
        els.locals.innerHTML = '';
        for (const l of h.locals) els.locals.appendChild(makeRow(l.name, l.value, 0, false, false));
        showTrees();
        if (pictures.size) pictures.showRecorded(recordedPictures(i), recordedPictures(i - 1));
        renderHistoryLine(h);
        renderInline(h.marks);
        setStatus(state);               // re-applies the transport rules for replay
    }

    /** Highlight the recorded line in the editor (distinct from the live arrow). */
    function renderHistoryLine(h, reveal = true) {
        const monaco = mon();
        if (!monaco) return;
        for (const ed of editors()) {
            const s = paneOf(ed);
            const path = pathIn(ed);
            let decos = [];
            if (h && h.line && path && norm(h.file) === norm(path)) {
                decos = [{
                    range: new monaco.Range(h.line, 1, h.line, 1),
                    options: {
                        isWholeLine: true,
                        className: 'sameko-histline',
                        glyphMarginClassName: 'sameko-hist-arrow',
                        glyphMarginHoverMessage: { value: I18n.t('Recorded step — the program is not here right now') },
                    },
                }];
                if (reveal) ed.revealLineInCenterIfOutsideViewport(h.line);
            }
            s.hist = ed.deltaDecorations(s.hist, decos);
        }
    }

    /** One step back through the recording. */
    function stepBack() {
        stopAuto(null);
        if (!history.length) { sys('Nothing recorded yet — run the program first.', 'system'); return; }
        const cur = isReplaying() ? histIndex : history.length - 1;
        if (cur <= 0) { sys('Already at the first recorded line.', 'system'); return; }
        showHistory(cur - 1);
    }

    /**
     * The middle button does double duty: while replaying it walks FORWARD
     * through the recording (and hands control back at the end); live, it is the
     * normal one-line step.
     */
    function forwardOrStep() {
        if (isReplaying()) {
            if (histIndex >= history.length - 1) { backToLive(); return; }
            showHistory(histIndex + 1);
            return;
        }
        stopAuto(null);
        stepOver();
    }

    /** Leave the recording and show the program where it actually is. */
    async function backToLive() {
        if (!isReplaying()) return;
        histIndex = -1;
        if (els.body) els.body.classList.remove('replay');
        const strip = els.panel && els.panel.querySelector('.sdbg-hist');
        if (strip) strip.classList.remove('on');
        renderHistoryLine(null);
        renderInline(state === 'stopped' ? history[history.length - 1]?.marks : null);
        if (state === 'stopped') await refreshTrees();
        else setTreesPlaceholder('The program has finished', 'Back shows the steps you took.');
        setStatus(state);
    }

    /** Stop whatever is running and start the whole program over. */
    async function restart() {
        stopAuto(null);
        await backToLive();
        sys('Restarting…', 'system');
        if (isSessionLive()) {
            try { await api().debugStop(); } catch (_) { }
            endSession('Restarting…');
            // Give gdb a moment to release the .exe before the rebuild relinks it.
            await new Promise((r) => setTimeout(r, 350));
        }
        await start();
    }

    // ---- the guide ---------------------------------------------------------
    /** An action's keys, filled in from the keyboard profile each time the guide opens (paintKeys). */
    const keysOf = (...actions) => `<span class="sdbg-chips" data-keys="${actions.join(' ')}" translate="no"></span>`;
    const chips = (...names) => `<span class="sdbg-chips">${names.map(name => `<kbd>${name}</kbd>`).join('')}</span>`;

    function paintKeys(root) {
        const keys = getEffectiveKeybindings();
        for (const box of root.querySelectorAll('[data-keys]')) {
            const combos = [...new Set(box.dataset.keys.split(' ').map(action => keys[action]).filter(Boolean))];
            box.replaceChildren(...combos.flatMap((combo, i) => [
                ...(i ? ['/'] : []),
                ...combo.split(/[+ ](?=.)/).map(cap => Object.assign(document.createElement('kbd'), { textContent: cap }))
            ]));
        }
    }

    function stepsHtml() {
        return `<ol class="sdbg-steps">
            <li><span>Start: it stops at the first line</span>${keysOf('debugStart')}</li>
            <li><span>Go on line by line</span>${keysOf('debugStepOver')}</li>
            <li><span>To stop elsewhere, click beside a line number</span><span class="sdbg-tile mark"><i class="sdbg-lg bp"></i></span></li>
          </ol>`;
    }

    function guideHtml() {
        const card = (title, body) => `<section class="sdbg-card"><h4 class="sdbg-card-h">${title}</h4>${body}</section>`;
        const rows = list => `<div class="sdbg-card-rows">${list.map(([tile, name, text, end = '', fixed]) =>
            `<div class="sdbg-help-row">${tile}<span><b${fixed ? ' translate="no"' : ''}>${name}</b>${text ? `<small>${text}</small>` : ''}</span>${end}</div>`).join('')}</div>`;
        const tile = (icon, kind = '') => `<span class="sdbg-tile ${kind}">${icon}</span>`;
        const mark = name => tile(`<i class="sdbg-lg ${name}"></i>`, 'mark');
        const legend = (name, text) => `<span><i class="sdbg-lg ${name}"></i><span>${text}</span></span>`;
        return card('Debugging in 3 steps', stepsHtml())
            + card('Buttons', rows([
                [tile(ICONS.play), 'Continue', 'To the next breakpoint', keysOf('debugStart', 'debugContinue')],
                [tile(ICONS.stepOver, 'primary'), 'Next line', 'Runs this line, calls included', keysOf('debugStepOver')],
                [tile(ICONS.stepInto), 'Go into function', 'Into the function on this line', keysOf('debugStepInto')],
                [tile(ICONS.stepOut), 'Leave function', 'To the end of this function', keysOf('debugStepOut')],
                [tile(ICONS.back), 'Back', 'Replays the steps you already took'],
                [tile(ICONS.auto), 'Walk by itself', 'Steps through the program by itself'],
                [tile(ICONS.restart), 'Start over', 'Runs again from the start'],
                [tile(ICONS.stop, 'stop'), 'Stop', 'Ends the session', keysOf('stop')]
            ]))
            + card('Breakpoints', rows([
                [mark('bp'), 'Add or remove', '', chips('Click')],
                [mark('cond'), 'Conditional', '', chips('Alt', 'Click')],
                [mark('off'), 'Turn off / on', '', chips('Ctrl', 'Click')]
            ]) + `<div class="sdbg-marks">${legend('cur', 'Next line')}${legend('hit', 'Stopped here')}${legend('hist', 'History')}</div>`)
            + card('Values', rows([
                [tile(ICONS.eye), 'Show the value', '', chips('Hover')],
                [tile(ICONS.pencil), 'Change the value', '', chips('Alt', 'Click')],
                [tile(ICONS.hash), 'Decimal / hex / binary', '', chips('Double-click')],
                [tile(ICONS.watchpoint), 'Stop when a value changes', 'The button beside a watch']
            ]))
            + card('More', rows([
                [tile(ICONS.cursor), 'Start Debugging Here', 'Right-click a line'],
                [tile(ICONS.cursor), 'Run to Cursor', 'Right-click a line while paused'],
                [tile(ICONS.threads), 'Threads', 'Click one to inspect it']
            ]));
    }

    /** What a button does, for its tooltip; the key comes from the keyboard profile (paintTips). */
    const TIPS = {
        back: ['Shows the previous step again'],
        stepOver: ['Runs this line and stops at the next one', 'debugStepOver'],
        stepInto: ['Goes inside the function called on this line', 'debugStepInto'],
        stepOut: ['Runs to the end of this function', 'debugStepOut'],
        auto: [AUTO_TITLE],
        restart: ['Builds and runs the program again from the top'],
        stop: ['Ends the debug session', 'stop'],
    };

    function paintTips() {
        const keys = getEffectiveKeybindings();
        const primary = state === 'running' ? ['Stops the program where it is now']
            : ['Runs to the next breakpoint, or to the end', 'debugStart'];
        for (const [act, [text, action]] of Object.entries({ ...TIPS, primary })) {
            const tip = act === 'auto' && autoRunning ? 'Stop auto dry run' : text;
            const b = els.panel.querySelector(`.sdbg-toolbar [data-act="${act}"]`);
            const name = I18n.t(b.querySelector('.sdbg-t').dataset.name) + (keys[action] ? ` (${keys[action]})` : '');
            b.title = `${name}\n${I18n.t(tip)}`;
            b.setAttribute('aria-label', name);
        }
        els.panel.querySelector('.sdbg-go kbd').textContent = keys.debugStart || '';
    }

    const button = (act, icon, label, kind = '', action = '') => `<button class="sdbg-btn ${kind}" data-act="${act}">${ICONS[icon]}<span class="sdbg-t" data-name="${label}">${label}</span>${action ? keysOf(action) : ''}</button>`;

    /** The menu behind ⋯. */
    function showTools(show) {
        const more = els.panel.querySelector('[data-act="more"]');
        els.panel.querySelector('.sdbg-tools').classList.toggle('open', show);
        more.setAttribute('aria-expanded', String(show));
        if (show) paintKeys(els.panel.querySelector('.sdbg-tools'));
    }

    function buildPanel() {
        if (document.getElementById('sameko-debug-panel')) return;
        const p = document.createElement('div');
        p.id = 'sameko-debug-panel';
        p.innerHTML = `
          <div class="sdbg-head-bar">
            <span class="sdbg-title">Debugger</span>
            <span class="sdbg-status" id="sdbg-status" data-s="idle"><span class="sdbg-dot"></span><span class="sdbg-status-t">idle</span></span>
            <button class="sdbg-btn sm sdbg-help-btn" id="sdbg-help" data-act="help" title="Shortcuts &amp; tips">${ICONS.help}</button>
            <button class="sdbg-btn sm sdbg-close" data-act="close" title="Close this panel">${ICONS.close}</button>
          </div>
          <div class="sdbg-toolbar">
            ${button('back', 'back', 'Back')}
            ${button('stepOver', 'stepOver', 'Next line', 'primary')}
            ${button('primary', 'play', 'Continue')}
            ${button('stop', 'stop', 'Stop', 'stop')}
            <button class="sdbg-btn" data-act="more" title="More" aria-label="More" aria-expanded="false">${ICONS.more}</button>
            <div class="sdbg-tools">
              ${button('stepInto', 'stepInto', 'Go into function', '', 'debugStepInto')}
              ${button('stepOut', 'stepOut', 'Leave function', '', 'debugStepOut')}
              ${button('auto', 'auto', 'Walk by itself')}
              ${button('restart', 'restart', 'Start over')}
            </div>
            <div class="sdbg-tip" role="status" hidden></div>
          </div>
          <div class="sdbg-note" hidden><span></span><button type="button"></button></div>
          <div class="sdbg-hist">
            <span class="lbl">History</span>
            <span class="sdbg-hist-pos"></span>
            <button class="sdbg-hist-live">Back to live</button>
          </div>
          <div class="sdbg-pop" role="dialog" aria-label="Debugging guide"><div class="sdbg-pop-in">${guideHtml()}</div></div>
          <div class="sdbg-auto">
            <span class="lbl">Auto</span>
            <input type="range" class="sdbg-speed" min="150" max="3000" step="50" />
            <span class="spd"></span>
            <button class="sdbg-auto-stop">Pause</button>
          </div>
          <div class="sdbg-body empty">
            <div class="sdbg-idle">
              ${ICONS.bug}
              <b class="sdbg-idle-t"></b>
              <span class="sdbg-idle-hint"></span>
              <button type="button" class="sdbg-go"><span>Start debugging</span><kbd translate="no"></kbd></button>
              <button type="button" class="sdbg-walk">Let it walk by itself</button>
            </div>
            ${sectionHtml('locals', 'Variables')}
            ${sectionHtml('watch', 'Watch', '<input class="sdbg-watchin" id="sdbg-watchin" placeholder="+ expression, Enter…" />')}
            ${sectionHtml('pictures', 'Pictures')}
            ${sectionHtml('stack', 'Call Stack')}
            ${sectionHtml('threads', 'Threads')}
          </div>`;
        document.getElementById('dock-parking').appendChild(p);
        els = {
            panel: p,
            status: p.querySelector('.sdbg-status'),
            statusText: p.querySelector('.sdbg-status-t'),
            body: p.querySelector('.sdbg-body'),
            idleText: p.querySelector('.sdbg-idle-t'),
            idleHint: p.querySelector('.sdbg-idle-hint'),
            toolbar: p.querySelector('.sdbg-toolbar'),
            tip: p.querySelector('.sdbg-tip'),
            note: p.querySelector('.sdbg-note'),
            pop: p.querySelector('.sdbg-pop'),
            autoSpd: p.querySelector('.sdbg-auto .spd'),
            autoSpeed: p.querySelector('.sdbg-speed'),
            histPos: p.querySelector('.sdbg-hist-pos'),
            stack: p.querySelector('#sdbg-stack'),
            locals: p.querySelector('#sdbg-locals'),
            watch: p.querySelector('#sdbg-watch'),
            watchIn: p.querySelector('#sdbg-watchin'),
        };
        p.querySelector('.sdbg-sec[data-sec="pictures"]').hidden = true;
        const saved = App.settings.debugger ||= {};
        if (typeof saved.pictureColors !== 'object' || !saved.pictureColors) saved.pictureColors = {};
        pictures = DebugPictures.create({
            colors: saved.pictureColors,
            onColors: () => { (App.settings.debugger ||= {}).pictureColors = saved.pictureColors; saveSettingsSoon(); },
            host: p.querySelector('#sdbg-pictures'),
            read: (expr) => api().debugReadTree(expr).catch(err => ({ ok: false, error: err.message })),
            onChange: onPicturesChanged,
            pointers: () => [...varNodes.values()].filter(node => node.depth === 0 && /\*(?: const)?$/.test(node.type || ''))
                .map(node => [node.exp, /^0x[0-9a-f]+/.exec(node.valEl?.textContent || '')?.[0]])
                .filter(([, address]) => address && !/^0x0+$/.test(address)),
        });
        p.querySelectorAll('.sdbg-btn').forEach(b => {
            b.addEventListener('click', () => {
                const a = b.dataset.act;
                showTools(a === 'more' && !p.querySelector('.sdbg-tools').classList.contains('open'));
                // Any manual transport command takes the wheel back from auto.
                if (a === 'primary') { stopAuto(null); primaryAction(); }
                else if (a === 'close') { showPanel(false); if (isSessionLive()) stop(); }
                else if (a === 'back') stepBack();
                else if (a === 'stepOver') forwardOrStep();
                else if (a === 'stepInto') { stopAuto(null); stepInto(); }
                else if (a === 'stepOut') { stopAuto(null); stepOut(); }
                else if (a === 'restart') restart();
                else if (a === 'stop') stop();
                else if (a === 'auto') toggleAuto();
                else if (a === 'help') showPop(!els.pop.classList.contains('open'));
            });
        });
        p.querySelector('.sdbg-go').addEventListener('click', () => { stopAuto(null); start(); });
        p.querySelector('.sdbg-walk').addEventListener('click', toggleAuto);
        els.note.querySelector('button').addEventListener('click', onInputNote);
        document.getElementById('input-area')?.addEventListener('input', () => { if (!els.note.hidden) showInputNote(); });
        // Section headers toggle their body. A manual toggle wins over the
        // automatic open/close rules for the rest of the session.
        p.querySelectorAll('.sdbg-sec').forEach(sec => {
            const id = sec.dataset.sec;
            sec.querySelector('.sdbg-head').addEventListener('click', () => {
                secTouched.add(id);
                setSection(id, !sec.classList.contains('open'), false);
            });
        });
        // Dismiss the shortcuts popover on any click outside it (except the ?
        // button itself, which toggles) and on Escape.
        document.addEventListener('mousedown', (e) => { if (!e.target.closest?.('.sdbg-tools, [data-act="more"]')) showTools(false); }, true);
        p.addEventListener('mousedown', (e) => {
            if (!els.pop.classList.contains('open')) return;
            if (els.pop.contains(e.target) || e.target.closest('.sdbg-help-btn')) return;
            showPop(false);
        }, true);
        p.addEventListener('keydown', (e) => { if (e.key === 'Escape') { showPop(false); showTools(false); } });
        // Big, unmissable pause target while lines are flying past.
        const autoStopBtn = p.querySelector('.sdbg-auto-stop');
        if (autoStopBtn) autoStopBtn.addEventListener('click', () => stopAuto('Auto dry run paused after ' + autoSteps + ' line(s).'));
        const liveBtn = p.querySelector('.sdbg-hist-live');
        if (liveBtn) liveBtn.addEventListener('click', () => backToLive());
        // Escape is the universal "make it stop". Bound on the document because
        // the panel never holds focus; the conditions are narrow enough that it
        // cannot swallow anyone else's Escape.
        document.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape') return;
            if (!els.panel || !els.panel.classList.contains('open')) return;
            if (autoRunning) { e.preventDefault(); stopAuto('Auto dry run paused after ' + autoSteps + ' line(s).'); }
            else if (isReplaying()) { e.preventDefault(); backToLive(); }
        });
        // Speed slider — takes effect on the very next line, mid-run.
        els.autoSpeed.value = String(autoDelay);
        els.autoSpeed.addEventListener('input', () => {
            autoDelay = parseInt(els.autoSpeed.value, 10) || 600;
            try { localStorage.setItem(AUTO_KEY, String(autoDelay)); } catch (_) { }
            updateAutoUI();
        });
        els.watchIn.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && els.watchIn.value.trim()) {
                const expr = els.watchIn.value.trim();
                if (!watches.includes(expr)) watches.push(expr);
                els.watchIn.value = '';
                setCount('watch', watches.length);
                if (state === 'stopped') refreshTrees();
            }
        });
        Dock.register('debug', p, { onShow: () => onDockChange(true), onHide: () => onDockChange(false), launch: togglePanel });
        // Friendly empty state before the first run (panel opened via the bug icon).
        setTreesPlaceholder(WELCOME, WELCOME_HINT);
        // Reflect the idle state immediately so Step/Stop aren't shown as clickable
        // before a session exists.
        setStatus('idle');
        updateAutoUI();
    }

    function wireToolbar() {
        const btn = document.getElementById('btn-debug');
        // The toolbar bug icon just SHOWS/HIDES the debug sidebar — it does not
        // start a run. Runs begin with F5 or the ▶| button inside the panel.
        if (btn) btn.addEventListener('click', () => togglePanel());
    }

    function togglePanel() {
        if (Dock.isShown('debug')) { showPanel(false); return; }
        showPanel(true);
    }

    function showPanel(show) {
        if (!els.panel) return;
        if (show) Dock.show('debug');
        else Dock.leave('debug');
    }

    /** The dock put the panel on screen or took it off (also by its own tabs and buttons). */
    function onDockChange(show) {
        els.panel.classList.toggle('open', show);
        document.getElementById('btn-debug')?.classList.toggle('active', show);
        if (!show) showPop(false);
    }
    /** Show/hide the shortcuts popover. */
    function showPop(show) {
        if (!els.pop) return;
        if (show) {
            paintKeys(els.pop);
            // Under the title row; inside a tabbed card that row is not there.
            els.pop.style.top = els.panel.querySelector('.sdbg-head-bar').offsetHeight + 'px';
            els.pop.scrollTop = 0;
        }
        els.pop.classList.toggle('open', !!show);
        document.getElementById('sdbg-help')?.classList.toggle('active', !!show);
    }
    const STATUS = { idle: 'Ready', starting: 'Starting', running: 'Running', stopped: 'Paused' };
    function setStatus(s) {
        state = s;
        window.IconToolbar?.refresh();
        syncWatchpointButtons();
        if (els.statusText) els.statusText.textContent = STATUS[s];
        if (els.status) els.status.dataset.s = s;
        for (const key of stoppedCtxKeys) { try { key.set(s === 'stopped'); } catch (_) { } }
        const live = (s === 'running' || s === 'stopped' || s === 'starting');
        for (const key of liveCtxKeys) key.set(live);
        // This button follows the run: Start, Pause, Continue.
        const prim = els.panel && els.panel.querySelector('[data-act="primary"]');
        if (prim) {
            const pause = s === 'running';
            prim.querySelector('svg').outerHTML = pause ? ICONS.pause : ICONS.play;
            const word = prim.querySelector('.sdbg-t');
            word.textContent = word.dataset.name = pause ? 'Pause' : live ? 'Continue' : 'Start';
            prim.disabled = s === 'starting';
            els.toolbar.hidden = !live && !history.length;
            if (s !== 'stopped') { els.tip.hidden = true; els.status.title = ''; }
            paintTips();
        }
        // While auto-stepping, the session flickers stopped→running→stopped many
        // times a second. Treating those blips as "paused" keeps the buttons from
        // strobing — and keeps a click from landing in a disabled millisecond.
        const eff = (autoRunning && s === 'running') ? 'stopped' : s;
        els.panel && els.panel.querySelectorAll('[data-act]').forEach(b => {
            const act = b.dataset.act;
            if (act === 'primary') return;                             // handled above
            if (act === 'close' || act === 'help' || act === 'more') { b.disabled = false; return; }  // always available
            if (act === 'stop') { b.disabled = !live; return; }        // stop only when a session exists
            // Auto dry run can START from idle (it launches its own session) or
            // from a pause, and must stay clickable while running so it can be
            // switched off mid-flight.
            if (act === 'auto') { b.disabled = autoRunning ? false : (s === 'running' || s === 'starting'); return; }
            // Back reads the recording, so it works even after the program ended.
            if (act === 'back') { b.disabled = history.length === 0 || histIndex === 0; return; }
            if (act === 'restart') { b.disabled = (eff === 'running' || eff === 'starting'); return; }
            b.disabled = (eff !== 'stopped');                          // steps only while paused
        });
        // While browsing the recording nothing may move the program forward —
        // only Back / Forward / Back-to-live / Stop stay usable.
        if (els.panel && isReplaying()) {
            for (const a of ['primary', 'stepInto', 'stepOut', 'auto', 'restart']) {
                const b = els.panel.querySelector(`[data-act="${a}"]`);
                if (b) b.disabled = true;
            }
            const nx = els.panel.querySelector('[data-act="stepOver"]');
            if (nx) nx.disabled = false;      // forward through history
        }
    }

    // ========================================================================
    // BREAKPOINTS (Monaco glyph margin)
    // ========================================================================
    function wireEditor(ed) {
        const monaco = mon();
        if (!ed || !monaco) { console.warn('[Debugger] editor/monaco unavailable at init'); return; }
        if (wiredEditors.has(ed)) return;
        wiredEditors.add(ed);
        const MT = monaco.editor.MouseTargetType;
        // Accept any click in the left gutter (glyph margin, line numbers, or the
        // line-decorations strip) so the breakpoint target is easy to hit.
        const GUTTER = new Set([MT.GUTTER_GLYPH_MARGIN, MT.GUTTER_LINE_NUMBERS, MT.GUTTER_LINE_DECORATIONS]);
        ed.onMouseDown((e) => {
            const t = e.target && e.target.type;
            if (!GUTTER.has(t)) return;
            const ev = e.event;
            // Left button only — right/middle click in the gutter must not drop a
            // breakpoint (it opens the context menu / does nothing).
            if (ev && ev.leftButton === false) return;
            const line = e.target.position && e.target.position.lineNumber;
            if (!line) return;
            // The file of the pane that was clicked: the click lands before the
            // pane takes focus, so the focused tab may still be the other one.
            const path = pathIn(ed);
            if (ev && ev.altKey) addConditionalBreakpoint(line, path);
            else if (ev && (ev.ctrlKey || ev.metaKey)) toggleEnableBreakpoint(line, path);
            else toggleBreakpoint(line, path);
        });

        // Hover affordance: show a faint breakpoint under the cursor while it is
        // over the gutter so it's obvious where to click.
        ed.onMouseMove((e) => {
            const t = e.target && e.target.type;
            const line = (GUTTER.has(t) && e.target.position) ? e.target.position.lineNumber : 0;
            const s = paneOf(ed);
            if (line === s.hoverLine) return;
            s.hoverLine = line;
            renderHoverGlyph(ed);
        });
        ed.onMouseLeave(() => {
            const s = paneOf(ed);
            if (s.hoverLine) { s.hoverLine = 0; renderHoverGlyph(ed); }
        });

        ed.onDidChangeModelContent(() => trackBreakpointMoves(ed));

        // The pane now shows another file: draw that file's marks. paneOf()
        // removes the old ones from the file the pane left.
        ed.onDidChangeModel(() => renderPane(ed));

        // Run to Cursor — context-menu action, visible only while stopped (via a
        // context key) instead of always showing and no-oping.
        try {
            const stoppedKey = ed.createContextKey ? ed.createContextKey('samekoDebugStopped', state === 'stopped') : null;
            if (stoppedKey) stoppedCtxKeys.push(stoppedKey);
            ed.addAction({
                id: 'sameko-run-to-cursor',
                label: 'Debug: Run to Cursor',
                contextMenuGroupId: 'debug',
                contextMenuOrder: 1.5,
                precondition: stoppedKey ? 'samekoDebugStopped' : undefined,
                run: (edi) => {
                    if (state !== 'stopped') return;
                    const path = pathIn(edi);
                    const pos = edi.getPosition && edi.getPosition();
                    if (path && pos) { try { api().debugRunToLine(path, pos.lineNumber); } catch (_) { } }
                },
            });
            liveCtxKeys.push(ed.createContextKey('samekoDebugLive', isSessionLive()));
            ed.addAction({
                id: 'sameko-debug-here',
                label: I18n.t('Start Debugging Here'),
                contextMenuGroupId: 'debug',
                contextMenuOrder: 1,
                precondition: '!samekoDebugLive && editorLangId =~ /^c(pp)?$/',
                run: (edi) => {
                    const tab = window.App.tabs.find(t => t.model === edi.getModel());
                    if (tab && !isSessionLive()) start({ tab, stopLine: edi.getPosition().lineNumber });
                },
            });
        } catch (_) { /* older Monaco without addAction — skip */ }
        renderPane(ed);
    }

    /**
     * Breakpoints are kept by line number. Monaco moves their glyphs as lines are
     * added or removed above them; copy those moves back so the next redraw and
     * the next debug run use the line the code is on now. When both panes show
     * the same file only the first one does this, then the other is redrawn.
     */
    function trackBreakpointMoves(ed) {
        const model = ed.getModel();
        if (!model || editors().find(x => x.getModel() === model) !== ed) return;
        const s = paneOf(ed);
        const m = bpByFile.get(s.bpKey);
        if (!m || !s.bp.length) return;
        let moved = false;
        const next = new Map();
        s.bp.forEach((id, i) => {
            const bp = m.get(s.bpLines[i]);
            const r = model.getDecorationRange(id);
            if (!bp || !r) return;
            if (r.startLineNumber !== s.bpLines[i]) moved = true;
            if (!next.has(r.startLineNumber)) next.set(r.startLineNumber, bp);
            // Deleting the lines between two breakpoints merges them into one.
            else if (next.get(r.startLineNumber) !== bp) {
                for (const oldId of [bp.id, bp.staleId]) {
                    if (oldId != null) Promise.resolve().then(() => api().debugRemoveBreakpoint(oldId)).catch(() => { });
                }
            }
        });
        if (!moved) return;
        m.clear();
        for (const [line, bp] of next) m.set(line, bp);
        s.bpLines = s.bp.map(id => (model.getDecorationRange(id) || { startLineNumber: 0 }).startLineNumber);
        for (const other of editors()) {
            if (other !== ed && other.getModel() === model) renderPaneBreakpoints(other);
        }
    }

    /** Draw/clear the faint hover breakpoint (skipped on lines that already have one). */
    function renderHoverGlyph(ed) {
        const monaco = mon();
        if (!ed || !monaco) return;
        const s = paneOf(ed);
        let decos = [];
        const path = pathIn(ed);
        const m = path ? bpByFile.get(norm(path)) : null;
        if (s.hoverLine && !(m && m.has(s.hoverLine))) {
            decos = [{
                range: new monaco.Range(s.hoverLine, 1, s.hoverLine, 1),
                options: { glyphMarginClassName: 'sameko-bp-hover' },
            }];
        }
        s.hover = ed.deltaDecorations(s.hover, decos);
    }

    /** Ctrl/Cmd+click a breakpoint to toggle enabled/disabled (keeps the entry). */
    async function toggleEnableBreakpoint(line, path = activePath()) {
        if (!path) return;
        const m = bpByFile.get(norm(path));
        const bp = m && m.get(line);
        if (!bp) { toggleBreakpoint(line, path); return; }   // nothing there → fall back to add
        bp.enabled = bp.enabled === false;             // flip (undefined/true -> false, false -> true)
        renderBreakpoints();
        if (bp.id != null && isSessionLive()) {
            try {
                if (bp.enabled) await api().debugEnableBreakpoint(bp.id);
                else await api().debugDisableBreakpoint(bp.id);
            } catch (_) { }
        }
    }

    function fileMap(path) {
        const k = norm(path);
        if (path) realPathByKey.set(k, path);   // remember original-case path
        let m = bpByFile.get(k);
        if (!m) { m = new Map(); bpByFile.set(k, m); }
        return m;
    }

    async function toggleBreakpoint(line, path = activePath()) {
        if (!path) { sys('Save the file before setting breakpoints.', 'warning'); return; }
        const m = fileMap(path);
        if (m.has(line)) {
            const bp = m.get(line);
            m.delete(line);
            renderBreakpoints();            // instant visual feedback, before the gdb round-trip
            for (const oldId of [bp.id, bp.staleId]) {
                if (oldId != null) { try { await api().debugRemoveBreakpoint(oldId); } catch (_) { } }
            }
        } else {
            const bp = { condition: null, id: null, enabled: true };
            m.set(line, bp);
            renderBreakpoints();            // instant visual feedback, before the gdb round-trip
            // Only insert immediately when stopped. In all-stop mode gdb may not
            // accept -break-insert while the inferior is running, so defer to the
            // next stop (syncPendingBreakpoints picks up id==null entries).
            if (state === 'stopped') {
                const r = await api().debugSetBreakpoint({ file: path, line });
                if (r && r.ok) {
                    bp.id = r.id;
                    if (r.line && r.line !== line) { m.delete(line); m.set(r.line, bp); renderBreakpoints(); }
                }
            } else if (state === 'running' || state === 'starting') {
                sys('Breakpoint will apply on next pause.', 'system');
            }
        }
    }

    // Promise-based text prompt. Electron does NOT implement window.prompt(), so
    // we roll our own modal (styled like the rest of the debugger). Resolves to
    // the entered string, or null if cancelled.
    function promptText({ title, placeholder, initial }) {
        return new Promise((resolve) => {
            const ov = document.createElement('div');
            ov.id = 'sameko-debug-prompt';
            ov.innerHTML = `
              <div class="sdbg-prompt-card">
                <div class="sdbg-prompt-h">${escHtml(title || 'Input')}</div>
                <input class="sdbg-prompt-in" type="text" placeholder="${escHtml(placeholder || '')}" />
                <div class="sdbg-prompt-row">
                  <button class="sdbg-prompt-cancel">Cancel</button>
                  <button class="sdbg-prompt-ok">OK</button>
                </div>
              </div>`;
            document.body.appendChild(ov);
            const input = ov.querySelector('.sdbg-prompt-in');
            input.value = initial || '';
            let done = false;
            const finish = (val) => { if (done) return; done = true; try { ov.remove(); } catch (_) { } resolve(val); };
            ov.querySelector('.sdbg-prompt-ok').addEventListener('click', () => finish(input.value));
            ov.querySelector('.sdbg-prompt-cancel').addEventListener('click', () => finish(null));
            ov.addEventListener('click', (e) => { if (e.target === ov) finish(null); });
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') { e.preventDefault(); finish(input.value); }
                else if (e.key === 'Escape') { e.preventDefault(); finish(null); }
            });
            setTimeout(() => { try { input.focus(); input.select(); } catch (_) { } }, 30);
        });
    }

    async function addConditionalBreakpoint(line, path = activePath()) {
        if (!path) { sys('Save the file before setting breakpoints.', 'warning'); return; }
        const m = fileMap(path);
        const existing = m.get(line);
        const cond = await promptText({
            title: 'Conditional breakpoint',
            placeholder: 'e.g. i == n-1   (blank = always break)',
            initial: (existing && existing.condition) || '',
        });
        if (cond === null) return;   // cancelled
        const bp = existing || { condition: null, id: null, enabled: true };
        bp.condition = cond.trim() || null;
        m.set(line, bp);
        if (state === 'stopped') {
            for (const oldId of [bp.id, bp.staleId]) {
                if (oldId != null) { try { await api().debugRemoveBreakpoint(oldId); } catch (_) { } }
            }
            bp.id = null;
            bp.staleId = null;
            const r = await api().debugSetBreakpoint({ file: path, line, condition: bp.condition });
            if (r && r.ok) {
                bp.id = r.id;
                if (r.line && r.line !== line) { m.delete(line); m.set(r.line, bp); }
            }
        } else if (state === 'running' || state === 'starting') {
            // gdb still has the old condition. With async MI it accepts a new one
            // while the program runs; if it refuses, syncPendingBreakpoints()
            // replaces the breakpoint on the next pause.
            let applied = false;
            if (bp.id != null && typeof api().debugSetBreakpointCondition === 'function') {
                try {
                    const r = await api().debugSetBreakpointCondition(bp.id, bp.condition || '');
                    applied = !!(r && r.ok);
                } catch (_) { }
            }
            if (applied) {
                sys('Breakpoint condition updated.', 'system');
            } else {
                if (bp.id != null) { bp.staleId = bp.id; bp.id = null; }
                sys('Breakpoint will apply on next pause.', 'system');
            }
        }
        renderBreakpoints();
    }

    function renderBreakpoints() {
        for (const ed of editors()) renderPaneBreakpoints(ed);
        // Adding/removing a breakpoint ON the paused line flips its mark between
        // the plain arrow and the dot+arrow, so the paused mark is redrawn too.
        renderCurrentLine(false);
    }

    /** Every mark of one pane, e.g. after it switched to another file. */
    function renderPane(ed) {
        renderPaneBreakpoints(ed);
        renderCurrentLine(false);
        renderHistoryLine(isReplaying() ? history[histIndex] : null, false);
        renderPaneInline(ed);
    }

    function renderPaneBreakpoints(ed) {
        const monaco = mon();
        if (!ed || !monaco) return;
        const s = paneOf(ed);
        const path = pathIn(ed);
        const m = path ? bpByFile.get(norm(path)) : null;
        const decos = [];
        if (m) {
            // Line the program is paused on, if it is in this file. Its glyph is
            // drawn by renderCurrentLine() as a red dot WITH the arrow inside, so
            // the breakpoint here must not paint a plain dot over the top of it.
            const pausedHere = (state === 'stopped' && stopLine && norm(stopFile) === norm(path)) ? stopLine : 0;
            for (const [line, bp] of m.entries()) {
                const disabled = bp.enabled === false;
                // Tint the whole line red only for an armed (enabled, resolved)
                // breakpoint — disabled/pending ones just get the gutter ring.
                const armed = !disabled && !bp.pending;
                const isPaused = line === pausedHere;
                decos.push({
                    range: new monaco.Range(line, 1, line, 1),
                    options: {
                        isWholeLine: armed ? true : undefined,
                        className: armed ? 'sameko-bp-line' : undefined,
                        lineNumberClassName: isPaused ? 'sameko-curline-num'
                            : disabled ? 'sameko-bp-linenum-disabled'
                                : bp.pending ? 'sameko-bp-linenum-pending'
                                    : bp.condition ? 'sameko-bp-linenum-cond' : 'sameko-bp-linenum',
                        glyphMarginClassName: isPaused ? undefined
                            : disabled ? 'sameko-bp-disabled'
                                : bp.pending ? 'sameko-bp-pending'
                                    : bp.condition ? 'sameko-bp-cond' : 'sameko-bp-glyph',
                        glyphMarginHoverMessage: {
                            value: isPaused ? I18n.t('Paused on this breakpoint — this line has not run yet')
                                : disabled ? I18n.t('Breakpoint (disabled — Ctrl+click to enable)')
                                    : bp.pending ? I18n.t('Unresolved breakpoint')
                                        : bp.condition ? I18n.t('Breakpoint if `{0}`', bp.condition) : I18n.t('Breakpoint'),
                        },
                        stickiness: 1, // NeverGrowsWhenTypingAtEdges
                    },
                });
            }
        }
        s.bp = ed.deltaDecorations(s.bp, decos);
        s.bpLines = decos.map(d => d.range.startLineNumber);
        s.bpKey = norm(path);
        renderHoverGlyph(ed);   // keep the hover ghost consistent with real breakpoints
    }

    /**
     * An editor is about to show another file. Panes clean up after themselves
     * when their model changes (paneOf), so this only drops the hover ghost.
     */
    function onFileHidden() {
        for (const ed of editors()) {
            const s = paneOf(ed);
            s.hoverLine = 0;
            s.hover = ed.deltaDecorations(s.hover, []);
        }
    }

    /** Re-render decorations when the visible file changes (each tab has its own model). */
    function onFileShown() {
        for (const ed of editors()) wireEditor(ed);
        renderBreakpoints();
        renderCurrentLine(true);
        renderInline(inlineMarks);
    }

    // ========================================================================
    // CURRENT LINE MARKER
    // ========================================================================
    let stopFile = null, stopLine = null;
    /**
     * @param {boolean} [reveal] Scroll to and select the paused line. Only true
     *   when the pause itself moved (a stop / a file switch) — redrawing marks
     *   after a gutter click must NOT yank the caret away from the user.
     */
    function renderCurrentLine(reveal) {
        const monaco = mon();
        if (!monaco) return;
        for (const ed of editors()) renderPaneCurrentLine(ed, monaco, reveal);
    }

    function renderPaneCurrentLine(ed, monaco, reveal) {
        const s = paneOf(ed);
        const path = pathIn(ed);
        let decos = [];
        if (state === 'stopped' && stopLine && path && norm(stopFile) === norm(path)) {
            // On a breakpoint the mark becomes the red dot with the arrow inside,
            // so "paused here" and "breakpoint here" stay tellable apart.
            const m = bpByFile.get(norm(stopFile));
            const bp = m && m.get(stopLine);
            const onBp = !!(bp && bp.enabled !== false && !bp.pending);
            decos = [{
                range: new monaco.Range(stopLine, 1, stopLine, 1),
                options: {
                    isWholeLine: true,
                    className: 'sameko-curline',
                    glyphMarginClassName: onBp ? 'sameko-arrow-bp' : 'sameko-arrow',
                    glyphMarginHoverMessage: {
                        value: I18n.t(onBp
                            ? 'Paused on this breakpoint — this line has not run yet'
                            : 'Paused here — this line has not run yet'),
                    },
                    lineNumberClassName: onBp ? undefined : 'sameko-curline-num',
                },
            }];
            if (reveal) {
                ed.revealLineInCenterIfOutsideViewport(stopLine);
                ed.setPosition({ lineNumber: stopLine, column: 1 });
            }
        }
        s.cur = ed.deltaDecorations(s.cur, decos);
    }

    // ========================================================================
    // SESSION CONTROL
    // ========================================================================
    function isSessionLive() { return state === 'running' || state === 'stopped' || state === 'starting'; }

    async function start(opts) {
        // `breakAtMain` makes the run pause on the program's first line although there are
        // breakpoints: Auto dry run needs somewhere to begin.
        if (isSessionLive()) { return continueExec(); }
        // Compiling stops the compile and program of a running test or stress run.
        if (typeof isBatchTesting !== 'undefined' && isBatchTesting) {
            sys('Tests are running. Wait for them or stop them first.', 'warning');
            return;
        }
        // Stop pressed while saving or compiling bumps startGen: this start
        // then gives up instead of launching gdb afterwards.
        const gen = ++startGen;
        const cancelled = () => gen !== startGen;
        const tab = opts?.tab || activeTab();
        if (!tab) { sys('⚠ Open a C++ file before debugging.', 'error'); return; }
        if (typeof isCppTab === 'function' && !isCppTab(tab)) {
            const other = typeof otherLanguageName === 'function' ? otherLanguageName(tab) : null;
            sys(other
                ? `⚠ The debugger is for C/C++ only. Run ${tab.name} with Build & Run (F11) instead.`
                : `⚠ ${tab.name} is not a C/C++ file. Switch to the solution's tab to debug it.`, 'error');
            return;
        }
        if (!tab.path) {
            sys('⚠ Please save the file first (Ctrl+S) — the debugger needs a file on disk. Opening Save…', 'error');
            try { if (typeof saveAs === 'function') await saveAs(tab.id); } catch (_) { }
            if (!tab.path || !window.App.tabs.includes(tab)) { sys('Debug cancelled: file not saved.', 'warning'); return; }
        }
        // The focused tab may be the right pane's: read its own model, never
        // whichever file the left editor happens to show.
        if (tab.model && !tab.model.isDisposed()) tab.content = tab.model.getValue();
        const text = tab.content;
        let saved = null;
        try { saved = await api().saveFile({ path: tab.path, content: text }); }
        catch (e) { saved = { success: false, error: e && e.message ? e.message : String(e) }; }
        if (cancelled() || !window.App.tabs.includes(tab)) return;
        if (!saved || saved.success === false) {
            sys('Could not save ' + tab.name + ': ' + ((saved && saved.error) || 'unknown error') + '. Debugging needs the file on disk.', 'error');
            return;
        }
        if (typeof markTabSaved === 'function') markTabSaved(tab, text);

        showPanel(true);
        // A fresh run means a fresh recording.
        history.length = 0;
        histChars = pictureChars = 0;
        pictures.reset();
        histIndex = -1;
        setStatus('starting');
        setTreesPlaceholder('Compiling…');
        lastRawEndedNL = true;
        // With nothing to stop it the program would run to its end before anything could be seen.
        const stopLine = opts?.stopLine ? { file: tab.path, line: opts.stopLine } : null;
        const breakAtMain = opts?.breakAtMain === true || (!stopLine && !canStop(tab.path));
        startedAtLine = !!stopLine;
        startedAtMain = breakAtMain;
        lastMove = 'run';
        frameSteps.clear();
        sys('Compiling with -g …', 'info');

        const flags = debugCompileFlags();
        const r = await api().compile({
            filePath: tab.path, content: tab.content, flags,
            singleFileMode: (window.App.settings?.compiler?.singleFileMode !== false),
            // The PCH is keyed by every relevant flag (incl. -g), so a debug
            // build gets its own and no longer has to parse bits/stdc++.h.
            useLLD: false, realtimeOutput: false,
            variant: opts?.stdin === undefined ? '' : 'debug-test',
        });
        if (cancelled()) return;
        if (!r || !r.success) {
            sys('Debug build failed.', 'error');
            if (r && r.error) sys(r.error, 'error');
            setStatus('idle');
            setTreesPlaceholder('The program did not compile', 'The errors are in the terminal. Fix them, then start again.');
            return;
        }

        // An input file attached to the tab is read by gdb in place.
        const stdinPath = opts?.stdinPath || (opts?.stdin === undefined
            ? ((typeof getTabInputFile === 'function' && getTabInputFile(tab.id)) || null)
            : null);
        const stdin = opts?.stdinPath ? '' : (opts?.stdin ?? (stdinPath ? '' : (document.getElementById('input-area')?.value || '')));
        els.note.hidden = true;
        if (!stdinPath && !stdin.trim() && DebugInline.readsInput(DebugInline.blank(text))) showInputNote();
        const bps = collectBreakpoints();
        // A file-based test runs in a folder holding its input file (test-manager.js).
        const dir = opts?.cwd || tab.path.replace(/[\\/][^\\/]*$/, '');
        const res = await api().debugStart({ exePath: r.outputPath, cwd: dir, breakpoints: bps, stdin, stdinPath, breakAtMain, stopLine });
        if (cancelled()) {
            // Stopped while gdb was starting: end the session it just began.
            if (res && res.ok) { try { await api().debugStop(); } catch (_) { } }
            return;
        }
        if (!res || !res.ok) {
            sys('Debugger failed to start: ' + ((res && res.error) || 'unknown'), 'error');
            setStatus('idle');
            setTreesPlaceholder('Couldn’t start — see terminal.');
            return;
        }
        // adopt gdb-assigned breakpoint ids, relocating the glyph when gdb moved
        // the breakpoint to the next executable line.
        if (res.breakpoints) {
            for (const b of res.breakpoints) {
                const m = bpByFile.get(norm(b.file));
                if (!m || !m.has(b.line)) continue;
                const bp = m.get(b.line);
                bp.id = b.id;
                if (b.resolvedLine && b.resolvedLine !== b.line) {
                    m.delete(b.line);
                    m.set(b.resolvedLine, bp);
                }
                // Toggled while gdb was starting (it had no id to send then).
                const want = bp.enabled !== false;
                if (b.enabled !== undefined && want !== b.enabled) {
                    try { await (want ? api().debugEnableBreakpoint(bp.id) : api().debugDisableBreakpoint(bp.id)); } catch (_) { }
                }
            }
            renderBreakpoints();
        }
        sys('Debug session started.', 'success');
    }

    /**
     * The build's own settings (standard, -D/-I/-l, extra flags) with debug
     * information and no optimisation: a source needing -DLOCAL failed under F5.
     */
    function debugCompileFlags() {
        const base = typeof buildCompileFlags === 'function' ? buildCompileFlags() : '';
        const kept = base.split(/\s+/).filter((f) => f && !/^-(O|g)/.test(f) && f !== '-s' && !/^-flto/.test(f));
        return ['-g', '-O0', ...kept].join(' ');
    }

    function collectBreakpoints() {
        const out = [];
        // resolve normalized keys back to a usable path via active tab set
        for (const [key, m] of bpByFile.entries()) {
            const realPath = resolveRealPath(key);
            for (const [line, bp] of m.entries()) {
                out.push({ file: realPath || key, line, condition: bp.condition, enabled: bp.enabled !== false });
            }
        }
        return out;
    }
    /** A file was renamed on disk (tab or Explorer): its breakpoints move with it. */
    function onFileRenamed(oldPath, newPath) {
        const from = norm(oldPath), to = norm(newPath);
        const m = bpByFile.get(from);
        realPathByKey.delete(from);
        if (!m || from === to) return;
        bpByFile.delete(from);
        bpByFile.set(to, m);
        realPathByKey.set(to, newPath);
        for (const s of paneState.values()) if (s.bpKey === from) s.bpKey = to;
        renderBreakpoints();
    }

    function resolveRealPath(normKey) {
        const tabs = (window.App && window.App.tabs) || [];
        const t = tabs.find(x => norm(x.path) === normKey);
        // Prefer a live tab; fall back to the original-case path we recorded when
        // the breakpoint was created (so a closed tab's bp still resolves in gdb).
        return (t && t.path) || realPathByKey.get(normKey) || null;
    }

    // Insert any breakpoints that were added/edited while the program was running
    // (they were deferred with id==null). Called on each stop. Already-inserted
    // breakpoints (id != null) are skipped.
    async function syncPendingBreakpoints() {
        let moved = false;
        for (const [key, m] of bpByFile.entries()) {
            const realPath = resolveRealPath(key) || key;
            for (const [line, bp] of Array.from(m.entries())) {
                if (bp.id != null) continue;
                if (bp.staleId != null) {
                    const oldId = bp.staleId;
                    bp.staleId = null;
                    try { await api().debugRemoveBreakpoint(oldId); } catch (_) { }
                }
                try {
                    const r = await api().debugSetBreakpoint({ file: realPath, line, condition: bp.condition });
                    if (r && r.ok) {
                        bp.id = r.id;
                        if (r.line && r.line !== line) { m.delete(line); m.set(r.line, bp); moved = true; }
                        if (bp.enabled === false) { try { await api().debugDisableBreakpoint(bp.id); } catch (_) { } }
                    }
                } catch (_) { }
            }
        }
        if (moved) renderBreakpoints();
    }

    // Keep the trees (and their varobjs) intact across a continue so the next
    // stop can diff incrementally via -var-update. The values simply show the
    // last-known state while the program runs.
    // One primary button drives the whole run lifecycle, like a media play/pause:
    //   idle/ended → start a fresh run   ·   stopped → continue   ·   running → pause
    // so the user never needs to reach for F5.
    function primaryAction() {
        if (state === 'running') return pauseExec();
        if (state === 'stopped') return continueExec();
        return start();
    }
    async function continueExec() { if (state === 'stopped') { lastMove = 'run'; await api().debugContinue(); } }
    // Interrupt a running inferior (-exec-interrupt) so the user can inspect
    // state mid-run. gdb replies with a *stopped(reason="signal-received").
    async function pauseExec() { if (state === 'running') { try { await api().debugInterrupt(); } catch (_) { } } }
    async function stepOver() { if (state === 'stopped') { localStorage.setItem(STEPPED_KEY, '1'); lastMove = 'step'; await api().debugStepOver(); } }
    async function stepInto() { if (state === 'stopped') { lastMove = 'step'; await api().debugStepInto(); } }
    async function stepOut() { if (state === 'stopped') { lastMove = 'step'; await api().debugStepOut(); } }

    async function stop() {
        startGen++;   // a start still saving/compiling gives up
        try { await api().debugStop(); } catch (_) { }
        endSession(undefined, true);
    }

    /**
     * @param {string} [reason] Message left in the panel's idle state.
     * @param {boolean} [force] Allow ending a session that is still starting.
     *   Only an explicit Stop passes this: a late `terminated`/`exited` event
     *   from the PREVIOUS gdb can land after the next session has begun starting
     *   (Stop then immediately Run again), and it must not tear the new one down
     *   — that race was silently cancelling Auto dry run.
     */
    function endSession(reason, force, hint = '') {
        if (state === 'idle') return;    // idempotent — programExited + terminated may both fire
        if (state === 'starting' && !force) return;
        stopAuto(autoRunning ? 'Auto dry run finished after ' + autoSteps + ' line(s).' : null);
        setStatus('idle');
        stopToken++;
        watchpoints.clear();
        pendingWatchpoints.clear();
        watchArrays.clear();
        showWatchpointHit(null);
        showCrash(null);
        stopThreads = [];
        stopThreadId = null;
        renderThreads();
        stopFile = stopLine = null;
        renderCurrentLine();
        renderInline(null);
        els.note.hidden = true;
        // gdb is gone — the varobjs died with it; just drop our registry.
        varNodes.clear();
        evalNodes.length = 0;
        lastFrameKey = treesFrame = null;
        // Keep the panel OPEN with an idle message. Yanking it away the instant a
        // program finishes looked like a crash — the user closes it via ✕.
        if (reason) setTreesPlaceholder(reason, hint);
        else setTreesPlaceholder(WELCOME, WELCOME_HINT);
        // keep breakpoints, but their gdb ids + pending flags are now stale.
        for (const m of bpByFile.values()) for (const bp of m.values()) { bp.id = null; bp.staleId = null; bp.pending = false; }
        renderBreakpoints();
    }

    // ========================================================================
    // EVENTS FROM MAIN
    // ========================================================================
    function wireEvents() {
        const a = api();
        a.onDebugRunning(() => {
            stopToken++;
            setStatus('running');
            showWatchpointHit(null);
            showCrash(null);
            stopFile = stopLine = null;
            renderCurrentLine();
            renderInline(null);
            // Never hit a breakpoint yet: say what is happening instead of
            // leaving "Compiling…" on screen for the whole run.
            if (els.body && els.body.classList.contains('empty')) setTreesPlaceholder('Running…');
        });
        a.onDebugStopped((d) => onStopped(d));
        a.onDebugOutput((d) => { if (d && d.text) toTerminalRaw(d.text); });
        a.onDebugConsole((d) => { /* gdb chatter: keep quiet unless it's an error */ });
        a.onDebugProgramExited((d) => {
            freshLine();
            const code = d && d.code != null ? d.code : '?';
            if (d && d.crash) {
                const name = I18n.t(d.crash.name);
                sys(I18n.t('Program crashed: {0}', name), 'error');
                if (d.crash.hint) sys(I18n.t(d.crash.hint), 'warning');
                endSession(I18n.t('Program crashed: {0}', name), false, d.crash.hint || '');
                return;
            }
            sys('Program exited (code ' + code + ').', 'system');
            endSession('The program has finished', false, history.length ? 'Back shows the steps you took.' : startedAtLine ? 'It never came to that line.' : 'It never came to a line with a red dot.');
        });
        a.onDebugTerminated(() => { freshLine(); endSession('The session has ended'); });
        a.onDebugError((d) => { if (d && d.message) sys('[gdb] ' + d.message, 'error'); });
        a.onDebugNotify((n) => onNotify(n));
    }

    /** Locate a tracked breakpoint by its gdb-assigned id. */
    function findBpById(id) {
        for (const [key, m] of bpByFile.entries())
            for (const [line, bp] of m.entries())
                if (bp.id === id) return { key, line, bp, map: m };
        return null;
    }

    // React to gdb breakpoint lifecycle events. gdb relocates a breakpoint to
    // the next executable line when you drop it on a blank/comment line, and
    // reports pending/unresolved ones — keep the glyph in sync with reality.
    function onNotify(n) {
        if (!n || !/^breakpoint-/.test(n.class || '')) return;
        if (n.class === 'breakpoint-deleted') forgetWatchpoint(Number(n.results?.id));
        const bkpt = n.results && n.results.bkpt;
        if (!bkpt || bkpt.number == null) return;
        const id = parseInt(bkpt.number, 10);

        if (n.class === 'breakpoint-deleted') {
            const hit = findBpById(id);
            if (hit) { hit.map.delete(hit.line); renderBreakpoints(); }
            return;
        }

        const hit = findBpById(id);
        if (!hit) return;                          // a breakpoint we don't own (race or gdb-internal)

        const newLine = bkpt.line ? parseInt(bkpt.line, 10) : hit.line;
        // Pending/unresolved: gdb reports a `pending` field and addr="<PENDING>".
        // (addr="<MULTIPLE>" is resolved — several locations — so not pending.)
        const wasPending = !!hit.bp.pending;
        hit.bp.pending = bkpt.pending != null || !bkpt.addr || /pending/i.test(String(bkpt.addr));

        if (newLine && newLine !== hit.line) {
            hit.map.delete(hit.line);
            hit.map.set(newLine, hit.bp);
            sys(`Breakpoint moved to line ${newLine}.`, 'system');
        }
        if (hit.bp.pending && !wasPending) sys('Unresolved breakpoint (pending).', 'warning');
        renderBreakpoints();
    }

    /** Frame identity used to decide "same place" (incremental) vs "rebuild". */
    /**
     * A frame's identity across stops. The stack depth tells two calls of the same
     * function apart (recursion): their variable objects are bound to one frame,
     * so f(1) must not reuse the trees built for f(2).
     */
    function frameKey(f, depth) { return f ? ((f.func || '') + '@' + (f.file || '') + '#' + (depth || 0) + '/' + (stopThreadId || '')) : ''; }

    /** glibc's own sources, named when its debug symbols are installed: `./csu/../sysdeps/…`, `/usr/src/debug/…`. */
    const isSystemSource = (file) => !/^(?:[A-Za-z]:)?[\\/]/.test(file) || file.startsWith('/usr/src/');

    let stopToken = 0;
    async function onStopped(d) {
        // A step past the end of main (or of a thread) lands in the system's own code: let it finish.
        if (lastMove === 'step' && !d.crash && !/signal/.test(d.reason || '') && d.frames?.length
            && !d.frames.some(f => f.func === 'main' || (f.file && !isSystemSource(f.file)))) {
            lastMove = 'run';
            await api().debugContinue();
            return;
        }
        const myToken = ++stopToken;   // supersede any older stop still mid-refresh
        stopNumber++;
        // The program just moved, so a recording view is no longer what's on
        // screen — drop back to live before rendering the new state.
        if (isReplaying()) {
            histIndex = -1;
            if (els.body) els.body.classList.remove('replay');
            const strip = els.panel && els.panel.querySelector('.sdbg-hist');
            if (strip) strip.classList.remove('on');
            renderHistoryLine(null);
        }
        stopFrames = d.frames || [];
        stopDepth = d.depth || stopFrames.length;
        stopThreads = d.threads || [];
        stopThreadId = d.threadId || null;
        selectedFrame = d.selectedLevel || 0;
        // Prefer the innermost frame that actually has a source file for the
        // arrow marker. gdb usually stops user code at frame 0, but a stop with
        // no source there (rare) shouldn't leave the marker nowhere.
        const chosen = stopFrames[selectedFrame];
        const srcFrame = (chosen && chosen.file) ? chosen
            : (d.frame && d.frame.file) ? d.frame : (stopFrames.find(f => f && f.file) || d.frame || null);
        stopFile = srcFrame ? srcFrame.file : null;
        stopLine = srcFrame ? srcFrame.line : null;
        const inline = lineUp(d);
        setStatus('stopped');
        showWhere(d);
        if (d.expiredWatchpointId) forgetWatchpoint(d.expiredWatchpointId);
        showWatchpointHit(d.watchpoint);
        showCrash(d.crash, srcFrame);
        // A pause (interrupt) is a signal stop too, but only a real crash carries `crash`.
        if (d.crash) {
            if (autoRunning) stopAuto(null);
            freshLine();
            sys(I18n.t('Program crashed: {0}', I18n.t(d.crash.name)), 'error');
            if (d.crash.hint) sys(I18n.t(d.crash.hint), 'warning');
        } else if (d.reason && /signal/.test(d.reason)) {
            sys('Paused.', 'system');
        }
        // Bring the stopped file into view (open it or switch tabs) so the arrow
        // is actually visible for multi-file programs.
        await revealFile(stopFile);
        if (myToken !== stopToken) return;   // a newer stop took over
        renderCurrentLine(true);
        // Breakpoint glyphs depend on where we are paused (the paused line shows
        // the combined dot+arrow mark), so they have to be redrawn on every stop.
        renderBreakpoints();
        renderStack();
        renderThreads();
        recordStep(d);
        showInline(inline, myToken);
        // Apply any breakpoints that were deferred while the program was running.
        await syncPendingBreakpoints();
        if (myToken !== stopToken) return;

        // Incremental refresh when we are still in the same frame (same function
        // + same set of locals) as the trees currently show. Otherwise the whole
        // scope changed, so rebuild. This preserves expanded subtrees and lets
        // -var-update highlight only the values that actually changed.
        const frame0 = stopFrames[selectedFrame] || d.frame || null;
        const key = frameKey(frame0, stopDepth - selectedFrame);
        lastFrameKey = key;
        await queueTreeRefresh(async token => {
            // A stop that came too soon after the last one leaves the trees behind: decide by what they show.
            const has = new Set((d.locals || []).map(l => l.name));
            if (treesFrame !== key) return rebuildTrees(d.locals, token);
            const gone = [...shownLocals].filter(name => !has.has(name));
            if (gone.length) dropLocals(gone);
            await applyVarUpdate();
            // Variables come and go with their blocks; what is open stays open.
            const born = (d.locals || []).filter(l => !shownLocals.has(l.name));
            if (born.length) await renderScope(els.locals, born.map(l => ({ label: l.name, expr: l.name, value: l.value })), 'local', token, shownLocals.size);
            await refreshPictures(token);
            await refreshWatchArrays(token);
        });

        // Auto dry run: the trees now show this line's state — queue the next one.
        // Re-arming here (rather than on a fixed interval) keeps exactly one step
        // in flight, so a slow stop can never stack up steps behind it.
        if (autoRunning && myToken === stopToken) scheduleAutoStep();
    }

    /** Open/switch to a file so its current-line arrow and breakpoints are visible. */
    async function revealFile(path) {
        if (!path) return;
        // Map gdb's path to an already-open tab (case/slash-insensitive) so we
        // switch to it rather than opening a duplicate tab.
        const tabs = (window.App && window.App.tabs) || [];
        const existing = tabs.find(t => t.path && norm(t.path) === norm(path));
        const target = existing ? existing.path : path;
        if (editors().some(ed => norm(pathIn(ed)) === norm(target))) return;
        const fn = (typeof openFileFromPath === 'function') ? openFileFromPath
            : (typeof window.openFileFromPath === 'function' ? window.openFileFromPath : null);
        if (fn) { try { await fn(target); } catch (_) { } }
    }

    function renderStack() {
        showTrees();
        setCount('stack', stopFrames.length);
        // One frame is just `main` — not worth the vertical space. Expand the
        // section by itself once execution is actually nested in calls (unless
        // the user has taken manual control of this section).
        setSection('stack', stopFrames.length > 1, true);
        els.stack.innerHTML = '';
        if (!stopFrames.length) { els.stack.innerHTML = '<div class="sdbg-empty">no frames</div>'; return; }
        stopFrames.forEach((f, i) => {
            const row = document.createElement('div');
            const sel = i === selectedFrame;
            row.className = 'sdbg-frame' + (sel ? ' sel' : '');
            const loc = (f.file ? f.file.split(/[\\/]/).pop() : '??') + (f.line ? ':' + f.line : '');
            row.innerHTML = `<span class="tick">${sel ? '✓' : ''}</span>`
                + `<span class="fn">${escHtml(f.func || '??')}</span> <span class="loc">${escHtml(loc)}</span>`;
            row.addEventListener('click', () => selectFrame(i));
            els.stack.appendChild(row);
        });
        if (stopDepth > stopFrames.length) {
            const more = document.createElement('div');
            more.className = 'sdbg-more';
            more.textContent = I18n.t('Showing the top {0} frames.', stopFrames.length);
            els.stack.appendChild(more);
        }
    }

    /** The Threads section: only when the program really runs more than one of its own threads. */
    function renderThreads() {
        const sec = els.panel && els.panel.querySelector('.sdbg-sec[data-sec="threads"]');
        if (!sec) return;
        const list = sec.querySelector('#sdbg-threads');
        const many = stopThreads.length > 1;
        sec.hidden = !many;
        setCount('threads', many ? stopThreads.length : 0);
        list.replaceChildren();
        if (!many) return;
        setSection('threads', true, true);
        for (const thread of stopThreads) {
            const row = document.createElement('div');
            row.className = 'sdbg-frame' + (thread.current ? ' sel' : '');
            row.dataset.thread = thread.id;
            const loc = (thread.file ? thread.file.split(/[\\/]/).pop() : '??') + (thread.line ? ':' + thread.line : '');
            row.innerHTML = `<span class="tick">${thread.current ? '✓' : ''}</span>`
                + `<span class="fn">#${escHtml(thread.id)} ${escHtml(thread.func || '??')}</span> <span class="loc">${escHtml(loc)}</span>`;
            row.addEventListener('click', () => selectThread(thread.id));
            list.appendChild(row);
        }
    }

    async function selectThread(id) {
        if (state !== 'stopped' || isReplaying()) return;
        if (stopThreads.find(thread => thread.id === id)?.current) return;
        const token = stopToken;
        const r = await api().debugSelectThread(id).catch(err => ({ ok: false, error: err.message }));
        if (token !== stopToken) return;
        if (!r || !r.ok) {
            sys(I18n.t('Could not switch to that thread.'), 'error');
            return;
        }
        stopThreads = stopThreads.map(thread => ({ ...thread, current: thread.id === id }));
        stopThreadId = id;
        stopFrames = r.frames || [];
        stopDepth = r.depth || stopFrames.length;
        selectedFrame = r.selectedLevel || 0;
        const frame = stopFrames[selectedFrame] || null;
        stopFile = frame ? frame.file : null;
        stopLine = frame ? frame.line : null;
        await revealFile(stopFile);
        if (token !== stopToken) return;
        renderCurrentLine(true);
        renderBreakpoints();
        renderStack();
        renderThreads();
        lastFrameKey = frameKey(frame, stopDepth - selectedFrame);
        const locals = created(r.locals, selectedFrame);
        await refreshTrees(locals);
    }

    /** The red notice above Variables: what crashed, where, and what usually causes it. */
    function showCrash(crash, frame) {
        els.crashNotice?.remove();
        els.crashNotice = null;
        if (!crash) return;
        const notice = document.createElement('div');
        notice.className = 'sdbg-crash';
        notice.setAttribute('role', 'alert');
        const title = document.createElement('div');
        title.className = 'sdbg-crash-title';
        title.textContent = I18n.t('Program crashed: {0}', I18n.t(crash.name));
        notice.append(title);
        if (frame && frame.file) {
            const where = document.createElement('div');
            where.className = 'sdbg-crash-where';
            where.setAttribute('translate', 'no');
            where.textContent = `${frame.func || '??'} · ${frame.file.split(/[\\/]/).pop()}:${frame.line || '?'}`;
            notice.append(where);
        }
        if (crash.hint) {
            const hint = document.createElement('div');
            hint.className = 'sdbg-crash-hint';
            hint.textContent = I18n.t(crash.hint);
            notice.append(hint);
        }
        els.locals.closest('.sdbg-sec').before(notice);
        els.crashNotice = notice;
    }

    async function selectFrame(i) {
        if (i === selectedFrame) return;
        selectedFrame = i;
        renderStack();
        const r = await api().debugSelectFrame(i);
        if (r && r.ok) {
            // Trees now reflect this frame; record its identity so the next stop
            // (which resets to frame 0) sees a mismatch and rebuilds correctly.
            lastFrameKey = frameKey(stopFrames[i], stopDepth - i);
            const locals = created(r.locals, i);
            await refreshTrees(locals);
        }
    }

    // ========================================================================
    // VARIABLE TREES (one mechanism: gdb variable objects)
    // ========================================================================
    let treeRefresh = Promise.resolve();

    function queueTreeRefresh(refresh) {
        const token = stopToken;
        const work = treeRefresh.then(() => {
            if (token === stopToken && state === 'stopped') return refresh(token);
        });
        treeRefresh = work.catch(() => {});
        return work;
    }

    function refreshTrees(localsMaybe) {
        return queueTreeRefresh(token => rebuildTrees(localsMaybe, token));
    }

    async function rebuildTrees(localsMaybe, token) {
        // Full rebuild: drop every existing varobj, then recreate from scratch.
        // Used on the first stop, on a frame change, and on watch add/remove —
        // cases where the whole variable set changed. gdb answers in order and the new ones
        // have other names, so there is no need to wait for the old ones to go.
        deleteAllVarobjs();
        treesFrame = null;
        const frame = lastFrameKey;

        let locals = localsMaybe;
        if (!locals) {
            try { const r = await api().debugSelectFrame(selectedFrame); locals = created(r && r.locals, selectedFrame); } catch (_) { }
        }
        if (token !== stopToken) return;
        await renderScope(els.locals, (locals || []).map(l => ({ label: l.name, expr: l.name, value: l.value })), 'local', token);
        if (token !== stopToken) return;
        await renderScope(els.watch, watches.map(w => ({ label: w, expr: w, value: null, watch: true })), 'watch', token);
        if (token !== stopToken) return;
        treesFrame = frame;
        await refreshPictures(token);
        await refreshWatchArrays(token);
    }

    /** Take variables whose block has ended off the list. */
    function dropLocals(names) {
        const nodes = [...varNodes.values()].filter(node => node.kind === 'local' && node.depth === 0 && names.includes(node.exp));
        for (const node of nodes) removeNode(node);
        for (const row of [...els.locals.querySelectorAll(':scope > .sdbg-row')]) if (names.includes(row.dataset.local)) row.remove();
        names.forEach(name => shownLocals.delete(name));
        setCount('locals', shownLocals.size);
        if (!shownLocals.size) els.locals.innerHTML = '';
        if (nodes.length) api().debugVarDeleteMany(nodes.map(node => node.name)).catch(() => {});
    }

    /** Delete every tracked varobj in gdb and empty the registry. */
    async function deleteAllVarobjs() {
        const names = Array.from(varNodes.keys());
        varNodes.clear();
        evalNodes.length = 0;
        if (!names.length) return;
        // One round trip for the whole set (was one per variable object).
        try { await api().debugVarDeleteMany(names); } catch (_) { }
    }

    /** Beginner-friendly empty state while there's nothing to show yet.
     *  With no session there is no data in ANY section, so hide all three and
     *  show a single centred message instead of three rows of dashes. */
    const WELCOME = 'Watch your program run, one line at a time';
    const WELCOME_HINT = 'It stops at the first line. To stop somewhere else, click beside that line\'s number.';
    function setTreesPlaceholder(msg, hint = '') {
        if (els.idleText) els.idleText.textContent = msg;
        if (els.idleHint) els.idleHint.textContent = hint;
        if (els.body) els.body.classList.add('empty');
        // Hide the "set a breakpoint" hint while compiling/running — it only
        // applies when the user is the one who has to act next.
        const idle = els.panel && els.panel.querySelector('.sdbg-idle');
        if (idle) idle.classList.toggle('busy', state === 'starting' || state === 'running');
        if (els.stack) els.stack.innerHTML = '';
        if (els.locals) els.locals.innerHTML = '';
        if (els.watch) els.watch.innerHTML = '';
        setCount('locals', 0);
        setCount('stack', 0);
        setCount('watch', watches.length);
    }

    /** Live data arrived — swap the idle message back out for the sections. */
    function showTrees() { if (els.body) els.body.classList.remove('empty'); }

    /** Whether a run of this file can stop at one of its breakpoints: those of other solutions cannot. */
    function canStop(path) {
        const alone = window.App.settings?.compiler?.singleFileMode !== false;
        for (const [key, m] of bpByFile) {
            if (alone && key !== norm(path) && !/\.(?:h|hh|hpp|hxx|inc|ipp|tpp)$/.test(key)) continue;
            if ([...m.values()].some(bp => bp.enabled !== false)) return true;
        }
        return false;
    }

    /** The program asks for input and has none: it would go on with wrong values, silently. */
    function showInputNote() {
        const filled = !!document.getElementById('input-area')?.value.trim();
        els.note.hidden = false;
        els.note.querySelector('span').textContent = filled ? 'Start over to use the new input.'
            : 'This program reads input, but the Input box is empty.';
        els.note.querySelector('button').textContent = filled ? 'Start over' : 'Add input';
        els.note.dataset.ready = filled ? '1' : '';
    }

    function onInputNote() {
        if (els.note.dataset.ready) { restart(); return; }
        Dock.show('io');
        document.getElementById('input-area')?.focus();
    }

    /** @param {number} [kept] rows already there, which the entries are added to */
    async function renderScope(container, entries, kind, token, kept = 0) {
        if (!kept) container.innerHTML = '';
        if (kind === 'local' && !kept) shownLocals.clear();
        setCount(kind === 'watch' ? 'watch' : 'locals', kept + entries.length);
        if (!entries.length) {
            return;
        }
        // Create every variable object of this scope in ONE round trip; a
        // frame change with N locals used to cost N renderer<->gdb round trips.
        const names = entries.map(() => 'v' + (++varSeq));
        let createdList = [];
        try {
            const r = await api().debugVarCreateMany(entries.map((e, i) => ({ name: names[i], expr: e.expr })));
            if (r && r.ok && Array.isArray(r.vars)) createdList = r.vars;
        } catch (_) { }
        for (let i = 0; i < entries.length; i++) {
            if (token !== stopToken) {
                await api().debugVarDeleteMany(names.slice(i)).catch(() => {});
                return;
            }
            const e = entries[i];
            const name = names[i];
            if (kind === 'local') shownLocals.add(e.label);
            const created = (createdList[i] && createdList[i].ok) ? createdList[i].var : null;
            if (!created) {
                // evaluate fallback (e.g. watch expr not addressable as a varobj)
                let val = e.value;
                if (val == null) { try { const ev = await api().debugEvaluate(e.expr); val = ev && ev.ok ? ev.value : '<error>'; } catch (_) { val = '<error>'; } }
                if (token !== stopToken) continue;
                const row = makeRow(e.label, val, 0, false, e.watch);
                if (kind === 'local') row.dataset.local = e.label;
                container.appendChild(row);
                // Track eval-only rows so they can be re-evaluated on each stop.
                if (e.watch) evalNodes.push({ valEl: row.querySelector('.sdbg-val'), expr: e.expr });
                continue;
            }
            const numchild = parseInt(created.numchild || '0', 10);
            const arrayView = e.watch && isNumericSequence(created);
            const expandable = !arrayView && isExpandable(created);
            const row = makeRow(e.label, created.value, 0, expandable, e.watch);
            container.appendChild(row);
            if (kind === 'local') row.dataset.local = e.label;
            if (kept) row.querySelector('.sdbg-val').classList.add('changed');
            const node = {
                row, name, exp: e.expr, type: created.type, valEl: row.querySelector('.sdbg-val'),
                numchild, expandable, arrayView, depth: 0, expanded: false, childRows: [], childNodes: [], kind,
                noEdit: created.displayhint === 'string',
            };
            varNodes.set(name, node);
            if (DebugPictures.canShow(created)) addPictureButton(row, e.expr);
            attachFormatToggle(node);
            if (expandable) attachExpander(node);
        }
    }

    // A varobj is expandable if it has children directly, OR it is a dynamic
    // (pretty-printed) container — those report numchild="0" with dynamic="1"/
    // has_more="1" and only materialize children via -var-list-children.
    function isExpandable(rec) {
        if (!rec || rec.displayhint === 'string') return false;
        return parseInt(rec.numchild || '0', 10) > 0 || rec.has_more === '1' || rec.dynamic === '1';
    }

    // ---- values at the end of the line (debug-inline.js) -------------------
    let startedAtLine = false;          // this run was started for one line (Start Debugging Here)
    let startedAtMain = false;          // this run stops at main because nothing else would stop it
    let lastMove = 'run';               // 'step' when the last command ran a line, 'run' when it ran on
    let inlineMarks = null;             // [{ file, line, text, changed }] on screen
    const frameSteps = new Map();       // frameKey -> { line, file, values, read, seen }: the last stop in each call
    const sources = new WeakMap();      // model -> { version, text, lines }, blanked

    function sourceOf(file) {
        const model = file && ((window.App && window.App.tabs) || []).find(t => t.path && norm(t.path) === norm(file))?.model;
        if (!model || model.isDisposed()) return null;
        let known = sources.get(model);
        if (known?.version !== model.getVersionId()) {
            const text = DebugInline.blank(model.getValue().replace(/\r\n/g, '\n'));
            sources.set(model, known = { version: model.getVersionId(), text, lines: text.split('\n') });
        }
        return known;
    }

    /** The variables that exist: until its line has run, one only holds what was in memory. */
    function created(locals, level) {
        const frame = stopFrames[level];
        const source = frame && sourceOf(frame.file);
        if (!locals || !source) return locals;
        const seen = frameSteps.get(frameKey(frame, stopDepth - level))?.seen;
        // In a loop the line creates its variables anew; a `for` keeps its own from round to round.
        const text = source.lines[frame.line - 1] || '';
        const anew = new Set(/^\s*for\b/.test(text) ? [] : DebugInline.declaredIn(text));
        const not = new Set(DebugInline.notCreated(source.text, frame.line, locals.map(l => l.name).filter(name => !seen?.has(name) || anew.has(name))));
        // `int n;` with nothing done to it yet: the number in it is an accident.
        const numbers = locals.filter(l => /^(?:-?[\d.]|true$|false$)/.test(l.value || '') && !seen?.has(l.name)).map(l => l.name);
        for (const name of DebugInline.notSet(source.text, frame.line, numbers)) not.add(name);
        return locals.filter(l => !not.has(l.name));
    }

    /** Compare this stop with the last one in the same call; d.locals keeps the variables that exist. */
    function lineUp(d) {
        const frame = stopFrames[selectedFrame] || d.frame;
        const source = sourceOf(stopFile);
        const key = frameKey(frame, stopDepth - selectedFrame);
        const before = frameSteps.get(key);
        // What the line that ran declared exists now, even when the program is back on that line.
        if (before && source) for (const name of DebugInline.declaredIn(source.lines[before.line - 1] || '')) before.seen.add(name);
        d.locals = created(d.locals, selectedFrame);
        const values = Object.fromEntries((d.locals || []).map(l => [l.name, l.value]));
        const text = source?.lines[stopLine - 1] || '';
        // The line gives these their value; a loop's own variables are used by it too.
        const hidden = new Set(DebugInline.declaredIn(text).filter(name => !(name in values) || !/^\s*for\b/.test(text)));
        const wanted = (DebugInline.readsInput(text) ? [] : DebugInline.valuesIn(text))
            .filter(expr => expr.match(/[A-Za-z_]\w*/g).every(name => !hidden.has(name)) && (expr in values || !/^[A-Z][A-Z0-9_]*$/.test(expr)));
        const now = { file: stopFile, line: stopLine, values, read: {}, seen: new Set(Object.keys(values)) };
        // Calls that have returned; another call may come to the same depth.
        for (const [other, step] of frameSteps) if (step.depth > stopDepth - selectedFrame) frameSteps.delete(other);
        now.depth = stopDepth - selectedFrame;
        frameSteps.set(key, now);
        const step = lastMove === 'step';
        // What a variable held before it was read in says nothing.
        const input = step && !!before && !!source && DebugInline.readsInput(source.lines[before.line - 1] || '');
        return { before, now, wanted, step, input };
    }

    /** The locals are known at once; globals and elements are asked for, then written too. */
    async function showInline({ before, now, wanted, step, input }, token) {
        const record = history[history.length - 1];
        const draw = (readAfter) => {
            const used = Object.fromEntries(wanted.map(expr => [expr, expr in now.values ? now.values[expr] : now.read[expr]]));
            const changed = before ? DebugInline.changes(before.values, now.values, before.read, readAfter).map(([label, was, value]) => [label, input ? null : was, value]) : [];
            // After a step it is known which line did it; after a longer run only that it happened.
            const at = step && before ? before.line : now.line;
            if (at === now.line) for (const [label] of changed) delete used[label];
            const marks = [
                { file: now.file, line: at, text: DebugInline.changeText(changed), changed: true },
                { file: now.file, line: now.line, text: DebugInline.valueText(used), changed: false },
            ].filter(mark => mark.text);
            if (record) record.marks = marks;
            if (!isReplaying()) renderInline(marks);
        };
        draw({});
        const old = Object.keys(before?.read || {});
        const ask = [...new Set([...wanted.filter(expr => !(expr in now.values)), ...old])];
        if (!ask.length) return;
        const r = await api().debugReadInline(ask).catch(() => null);
        if (token !== stopToken || state !== 'stopped' || !r?.ok) return;
        for (const expr of wanted) if (expr in r.values) now.read[expr] = r.values[expr];
        draw(r.values);
    }

    function renderInline(marks) {
        inlineMarks = marks || null;
        for (const ed of editors()) renderPaneInline(ed);
    }

    function renderPaneInline(ed) {
        const monaco = mon();
        const model = ed.getModel();
        if (!monaco || !model) return;
        const path = pathIn(ed);
        const s = paneOf(ed);
        s.inline = ed.deltaDecorations(s.inline, (inlineMarks || []).filter(mark => path && norm(mark.file) === norm(path) && mark.line <= model.getLineCount()).map(mark => {
            const column = model.getLineMaxColumn(mark.line);
            return {
                range: new monaco.Range(mark.line, column, mark.line, column),
                options: {
                    showIfCollapsed: true, stickiness: 1,
                    after: { content: mark.text, inlineClassName: mark.changed ? 'sameko-inline-changed' : 'sameko-inline', cursorStops: monaco.editor.InjectedTextCursorStops.None },
                },
            };
        }));
    }

    const STEPPED_KEY = 'sameko-debug-stepped';

    /** Where the program is, on the status word; until someone has stepped once, also what to press. */
    function showWhere(d) {
        els.status.title = stopLine ? `Line ${stopLine} runs next.` : '';
        if (d.crash || autoRunning || history.length || !stopLine || !els.note.hidden || localStorage.getItem(STEPPED_KEY)) return;
        els.tip.textContent = startedAtMain ? 'This is the first line. Press Next line to run it.'
            : 'This line has not run yet. Press Next line to run it.';
        els.tip.hidden = false;
        els.tip.style.left = Math.max(9, els.toolbar.querySelector('[data-act="stepOver"]').offsetLeft) + 'px';
    }

    // ---- incremental value refresh (-var-update) ---------------------------
    // On a stop in the same frame, diff instead of rebuild: ask gdb which
    // varobjs changed, patch only those value cells, and paint them yellow.
    async function applyVarUpdate() {
        let changed = [];
        try { const r = await api().debugVarUpdate(); changed = (r && r.changed) || []; } catch (_) { }
        // reset last step's highlights
        for (const n of varNodes.values()) { if (n.valEl) n.valEl.classList.remove('changed'); }

        for (const c of changed) {
            const node = varNodes.get(c.name);
            if (!node) continue;                       // not currently rendered (e.g. collapsed subtree)
            const scope = c.in_scope;
            if (scope === 'invalid' || c.type_changed === 'true' || c.type_changed === true) {
                node.arrayUnavailable = true;
                // Type changed or the object is gone. Leave it; the next frame
                // change rebuilds cleanly. Keep this minimal by design.
                continue;
            }
            if (scope === 'false' || scope === false) {
                node.arrayUnavailable = true;
                if (node.valEl) node.valEl.textContent = '<out of scope>';
                continue;
            }
            if (scope === 'true' || scope === true) node.arrayUnavailable = false;
            if (c.value !== undefined && node.valEl) {
                setValueText(node.valEl, shownValue(node, c.value));
                node.valEl.classList.add('changed');
            }
            const ncc = c.new_num_children != null ? parseInt(c.new_num_children, 10) : null;
            if (ncc != null) node.numchild = ncc;
            // Only re-list children when the child COUNT actually changed (a
            // dynamic container grew/shrank). Same-size content changes surface
            // as individual child entries in the changelist and are patched
            // above, so re-listing then would needlessly collapse subtrees.
            if (ncc != null && node.expanded) {
                await reloadChildren(node);
            }
        }

        // Watches without a varobj don't appear in the changelist — refresh them.
        for (const en of evalNodes) {
            if (!en.valEl) continue;
            try {
                const ev = await api().debugEvaluate(en.expr);
                const val = ev && ev.ok ? DebugPictures.shortValue(ev.value) : '<error>';
                const changedVal = en.valEl.textContent !== val;
                setValueText(en.valEl, val);
                en.valEl.classList.toggle('changed', changedVal);
            } catch (_) { }
        }
    }

    /** Write a value in its row; one that only gives a size is drawn quieter than a real value. */
    function setValueText(valEl, text) {
        valEl.textContent = text;
        valEl.classList.toggle('summary', DebugPictures.isSummary(text));
    }

    function makeRow(label, value, depth, expandable, watch) {
        const row = document.createElement('div');
        row.className = 'sdbg-row';
        row.style.paddingLeft = (8 + depth * 14) + 'px';
        const tw = expandable ? '<span class="sdbg-tw">&#9654;</span>' : '<span class="sdbg-tw"></span>';
        row.innerHTML = `${tw}<span class="sdbg-name">${escHtml(label)}</span>`
            + `<span class="sdbg-eq">=</span><span class="sdbg-val"></span>`;
        setValueText(row.querySelector('.sdbg-val'), DebugPictures.shortValue(value));
        if (watch) {
            const watchpoint = document.createElement('button');
            watchpoint.type = 'button';
            watchpoint.className = 'sdbg-watchpoint';
            watchpoint.dataset.expr = label;
            watchpoint.innerHTML = `<svg viewBox="0 0 24 24" ${SW} aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3"/></svg>`;
            syncWatchpointButton(watchpoint);
            watchpoint.addEventListener('click', () => changeWatchpoint(label, !watchpoints.has(label)));
            row.appendChild(watchpoint);
            const del = document.createElement('span');
            del.className = 'sdbg-del';
            del.textContent = '×';
            del.title = 'Remove watch';
            del.addEventListener('click', async (ev) => {
                ev.stopPropagation();
                if (state !== 'stopped' || pendingWatchpoints.has(label)) return;
                if (watchpoints.has(label) && !await changeWatchpoint(label, false)) return;
                const idx = watches.indexOf(label);
                if (idx >= 0) {
                    watches.splice(idx, 1);
                    watchArrays.delete(label);
                    if (state === 'stopped') refreshTrees();
                }
            });
            row.appendChild(del);
        }
        return row;
    }

    function syncWatchpointButton(button) {
        const expr = button.dataset.expr;
        const active = watchpoints.has(expr);
        const label = active ? 'Remove watchpoint' : 'Break when value changes';
        if (button.dataset.label !== label) {
            button.dataset.label = label;
            button.title = label;
            button.setAttribute('aria-label', label);
        }
        button.setAttribute('aria-pressed', String(active));
        button.disabled = state !== 'stopped' || isReplaying() || pendingWatchpoints.has(expr);
    }

    function syncWatchpointButtons() {
        els.watch?.querySelectorAll('.sdbg-watchpoint').forEach(syncWatchpointButton);
    }

    async function changeWatchpoint(expr, add) {
        if (state !== 'stopped' || isReplaying() || pendingWatchpoints.has(expr)) return false;
        const request = {};
        pendingWatchpoints.set(expr, request);
        syncWatchpointButtons();
        try {
            const r = add ? await api().debugSetWatchpoint(expr) : await api().debugRemoveBreakpoint(watchpoints.get(expr));
            if (pendingWatchpoints.get(expr) !== request) return false;
            if (!r?.ok) throw new Error(r?.error);
            if (add) watchpoints.set(expr, r.id);
            else watchpoints.delete(expr);
            return true;
        } catch (err) {
            sys(I18n.t('Could not update the watchpoint.'), 'error');
            if (err.message) sys(I18n.t(err.message), 'error');
            return false;
        } finally {
            if (pendingWatchpoints.get(expr) === request) pendingWatchpoints.delete(expr);
            syncWatchpointButtons();
        }
    }

    function forgetWatchpoint(id) {
        for (const [expr, watchpointId] of watchpoints) {
            if (watchpointId === id) watchpoints.delete(expr);
        }
        syncWatchpointButtons();
    }

    function showWatchpointHit(hit) {
        els.watchpointHit?.remove();
        els.watchpointHit = null;
        if (!hit) return;
        const notice = document.createElement('div');
        notice.className = 'sdbg-watchpoint-hit';
        notice.setAttribute('role', 'status');
        els.locals.closest('.sdbg-sec').before(notice);
        els.watchpointHit = notice;
        const title = document.createElement('div');
        title.className = 'sdbg-wph-title';
        const expr = document.createElement('code');
        expr.textContent = hit.expr;
        title.append(document.createTextNode(I18n.t('Watchpoint hit')), expr);
        const values = document.createElement('div');
        values.className = 'sdbg-wph-vals';
        const value = (cls, label, text) => {
            const code = document.createElement('code');
            code.className = cls;
            code.title = I18n.t(label);
            code.textContent = text ?? '—';
            return code;
        };
        const arrow = document.createElement('span');
        arrow.className = 'arrow';
        arrow.setAttribute('aria-hidden', 'true');
        arrow.textContent = '→';
        values.append(value('old', 'Old value', hit.oldValue), arrow, value('new', 'New value', hit.newValue));
        notice.append(title, values);
    }

    function isNumericSequence(variable) {
        const type = variable.type || '';
        const array = /^(.*?)\s*\[\d+\]$/.exec(type);
        const vector = /^(?:std::(?:__debug::)?vector)\s*<\s*([^,>]+)/.exec(type);
        const element = (array?.[1] || vector?.[1] || '').trim();
        const numeric = /^(?:(?:signed|unsigned|short|long)\s+)*(?:bool|char|short|int|long|float|double|__int128|(?:std::)?(?:u?int(?:8|16|32|64)_t|size_t|ptrdiff_t))$/;
        return numeric.test(element.replace(/\b(?:const|volatile)\b/g, '').trim()) && (!vector || variable.dynamic === '1');
    }

    /**
     * The first elements of a watched array. Listing the children of `int par[100005]` makes gdb
     * create a variable object for each of them and update them all at every step (~3 s), so a large
     * array is read as a value instead.
     */
    async function readWatchArray(node) {
        const length = Number(/\[(\d+)\]$/.exec(node.type || '')?.[1] || 0);
        if (length > 1000) {
            // One read gives 100 elements; gdb's a@n is an array of n from a on.
            const parts = await Promise.all([node.exp, `(${node.exp})[100]@${WATCH_ARRAY_LIMIT - 100}`]
                .map(expr => api().debugReadTree(expr).catch(() => null)));
            const items = parts.flatMap(r => (r?.ok && r.tree?.k === 'seq' ? r.tree.items : [null]));
            if (items.length === WATCH_ARRAY_LIMIT && items.every(item => typeof item === 'string')) {
                return { ok: true, children: items.map(value => ({ value })), hasMore: items.length < length, numchild: length };
            }
        }
        return api().debugVarChildren(node.name, 0, WATCH_ARRAY_LIMIT).catch(() => null);
    }

    async function refreshWatchArrays(token) {
        if (token !== stopToken || state !== 'stopped') return;
        const frame = lastFrameKey;
        const stop = stopNumber;
        await Promise.all(Array.from(varNodes.values()).filter(node => node.arrayView).map(async node => {
            const known = watchArrays.get(node.exp);
            let snapshot = known?.frame === frame && known.stop === stop ? known : null;
            if (!snapshot && !node.arrayUnavailable) {
                const r = await readWatchArray(node);
                if (token !== stopToken || frame !== lastFrameKey || varNodes.get(node.name) !== node || !node.row.isConnected) return;
                if (r?.ok) {
                    const previous = known?.frame === frame && known.stop === stop - 1 ? known.values : [];
                    snapshot = {
                        frame, stop, previous,
                        values: r.children.slice(0, WATCH_ARRAY_LIMIT).map(child => child.value),
                        hasMore: r.hasMore || r.numchild > WATCH_ARRAY_LIMIT,
                    };
                    watchArrays.set(node.exp, snapshot);
                }
            }
            if (node.arrayUnavailable) snapshot = null;
            renderWatchArray(node, snapshot);
        }));
    }

    function renderWatchArray(node, snapshot) {
        const scroll = node.arrayRow?.firstElementChild?.scrollLeft || 0;
        node.arrayRow?.remove();
        if (!snapshot) return;
        const row = document.createElement('div');
        row.className = 'sdbg-array';
        if (snapshot.values.length) {
            const cells = document.createElement('div');
            cells.className = 'sdbg-array-cells';
            cells.tabIndex = 0;
            cells.setAttribute('aria-label', 'Array elements');
            for (const [i, value] of snapshot.values.entries()) {
                const cell = document.createElement('div');
                cell.className = 'sdbg-array-cell';
                cell.translate = false;
                const index = document.createElement('span');
                index.textContent = `[${i}]`;
                const text = document.createElement('span');
                text.textContent = value ?? '—';
                if (i < snapshot.previous.length && snapshot.previous[i] !== value) {
                    cell.classList.add('changed');
                    cell.title = I18n.t('Previous value: {0}', snapshot.previous[i] ?? '—');
                }
                cell.append(index, text);
                cells.appendChild(cell);
            }
            row.appendChild(cells);
        } else {
            row.append(I18n.t('No elements'));
        }
        if (snapshot.hasMore) row.append(I18n.t('Showing the first {0} elements', WATCH_ARRAY_LIMIT));
        node.row.after(row);
        if (row.firstElementChild) row.firstElementChild.scrollLeft = scroll;
        node.arrayRow = row;
    }

    /**
     * A value as shown in its row. gdb and lldb give binary as bare digits ("101"), which reads as a
     * decimal number, so a row in binary shows it as "0b101", on the double-click and on every later stop.
     */
    function shownValue(node, value) {
        const text = DebugPictures.shortValue(value);
        return node.fmt === 'bin' && /^-?[01]+$/.test(text) ? text.replace(/^(-?)/, '$10b') : text;
    }

    /** Double-click a value to cycle decimal / hexadecimal / binary display (gdb -var-set-format). */
    function attachFormatToggle(node) {
        if (!node.valEl) return;
        node.valEl.title = node.expandable || node.noEdit ? 'Double-click: cycle dec / hex / bin' : 'Double-click: cycle dec / hex / bin. Alt+click: change value';
        node.valEl.addEventListener('click', (ev) => {
            if (!ev.altKey || node.expandable || node.noEdit || state !== 'stopped' || isReplaying()) return;
            ev.preventDefault();
            ev.stopPropagation();
            editNodeValue(node);
        });
        node.valEl.addEventListener('dblclick', async (ev) => {
            if (node.valEl.querySelector('input')) return;
            ev.preventDefault(); ev.stopPropagation();
            if (state !== 'stopped') return;
            const cur = String(node.valEl.textContent || '').trim();
            // dec -> hex -> bin -> dec; a value that is not an integer never reaches binary.
            let next = node.fmt === 'hex' ? 'binary' : node.fmt === 'bin' ? 'decimal' : 'hexadecimal';
            if (next === 'binary' && !/^-?(0x[0-9a-f]+|\d+)(\s|$)/i.test(cur)) next = 'decimal';
            try {
                const r = await api().debugVarSetFormat(node.name, next);
                if (r && r.ok && r.value != null) {
                    node.fmt = next === 'hexadecimal' ? 'hex' : next === 'binary' ? 'bin' : 'dec';
                    setValueText(node.valEl, shownValue(node, r.value));
                }
            } catch (_) { }
        });
    }

    /** Alt+click on a value: an inline field. Enter assigns it in the program, Esc cancels. */
    function editNodeValue(node) {
        if (node.valEl.querySelector('input')) return;
        const original = node.valEl.textContent;
        const field = document.createElement('input');
        field.className = 'sdbg-val-edit';
        field.value = original;
        field.spellcheck = false;
        field.setAttribute('aria-label', 'New value');
        node.valEl.replaceChildren(field);
        field.focus();
        field.select();
        let done = false;
        const finish = (text) => {
            if (done) return;
            done = true;
            node.valEl.textContent = text;
        };
        field.addEventListener('click', ev => ev.stopPropagation());
        field.addEventListener('dblclick', ev => ev.stopPropagation());
        field.addEventListener('blur', () => finish(original));
        field.addEventListener('keydown', async (ev) => {
            ev.stopPropagation();
            if (ev.key === 'Escape') { ev.preventDefault(); finish(original); return; }
            if (ev.key !== 'Enter') return;
            ev.preventDefault();
            const expr = field.value.trim();
            if (!expr || expr === original) { finish(original); return; }
            field.disabled = true;
            const r = await api().debugVarAssign(node.name, expr).catch(err => ({ ok: false, error: err.message }));
            if (!r?.ok) {
                finish(original);
                sys(I18n.t('Could not change the value.'), 'error');
                if (r?.error) sys(I18n.t(r.error), 'error');
                return;
            }
            finish(String(r.value));
            node.valEl.classList.add('changed');
            if (state === 'stopped') {
                await queueTreeRefresh(async token => {
                    await applyVarUpdate();
                    await refreshPictures(token);
                    await refreshWatchArrays(token);
                });
            }
        });
    }

    function attachExpander(node) {
        const tw = node.row.querySelector('.sdbg-tw');
        if (!tw || !node.expandable) return;
        tw.addEventListener('click', async () => {
            if (node.expanded) { collapseChildren(node); tw.innerHTML = '&#9654;'; }
            else { tw.innerHTML = '&#9660;'; node.expanded = true; await loadChildren(node); }
        });
    }

    /** Fetch and render a node's children, registering each child varobj. */
    async function loadChildren(node) {
        // Dynamic containers report numchild=0; request a full window regardless.
        const to = node.numchild > 0 ? Math.min(node.numchild, 200) : 200;
        const r = await api().debugVarChildren(node.name, 0, to);
        const kids = (r && r.children) || [];
        const isMap = !!r && r.hint === 'map';
        let anchor = node.row;
        for (let i = 0; i < kids.length; i += isMap ? 2 : 1) {
            const c = isMap ? kids[i + 1] : kids[i];
            if (!c) break;
            const mapKey = isMap ? kids[i] : null;
            const keyIsPlain = !!mapKey && mapKey.value != null && mapKey.value !== '{...}';
            const keyText = !mapKey ? '' : keyIsPlain ? mapKey.value : await mapKeySummary(mapKey);
            if (!node.expanded || !node.row.parentNode) return;      // collapsed, or the list was rebuilt, while this was read
            const cn = parseInt(c.numchild || '0', 10);
            const cExpandable = isExpandable(c);
            const cr = makeRow(mapKey ? `[${keyText}]` : (c.exp || '?'), c.value, node.depth + 1, cExpandable, false);
            node.row.parentNode.insertBefore(cr, anchor.nextSibling);
            anchor = cr;
            node.childRows.push(cr);
            if (keyIsPlain && mapKey.name) {
                // The key is a live varobj too: its text follows -var-update.
                const keyEl = document.createElement('span');
                keyEl.className = 'sdbg-map-key';
                keyEl.textContent = keyText;
                cr.querySelector('.sdbg-name').replaceChildren('[', keyEl, ']');
                const keyNode = {
                    row: cr, name: mapKey.name, exp: mapKey.exp, valEl: keyEl, numchild: 0, expandable: false,
                    depth: node.depth + 1, expanded: false, childRows: [], childNodes: [], kind: 'child',
                };
                varNodes.set(mapKey.name, keyNode);
                node.childNodes.push(keyNode);
            }
            if (c.name) {
                const child = {
                    row: cr, name: c.name, exp: c.exp, valEl: cr.querySelector('.sdbg-val'),
                    numchild: cn, expandable: cExpandable, depth: node.depth + 1, expanded: false,
                    noEdit: c.displayhint === 'string',
                    childRows: [], childNodes: [], kind: 'child',
                };
                varNodes.set(c.name, child);
                node.childNodes.push(child);
                attachFormatToggle(child);
                if (cExpandable) attachExpander(child);
            }
        }
        if (r && r.hasMore && node.row.parentNode) {
            const more = document.createElement('div');
            more.className = 'sdbg-more';
            more.textContent = isMap ? '… more entries (showing first 100)' : '… more elements (showing first 200)';
            node.row.parentNode.insertBefore(more, anchor.nextSibling);
            node.childRows.push(more);
        }
    }

    /** A pair or struct used as a map key, as "(1, 2)". */
    async function mapKeySummary(key) {
        const parts = await compositeValues(key.name, 0);
        return parts.length ? `(${parts.join(', ')})` : String(key.value ?? '?');
    }

    async function compositeValues(name, depth) {
        if (!name || depth > 3) return [];
        const r = await api().debugVarChildren(name, 0, 12).catch(() => null);
        const parts = [];
        for (const c of (r && r.children) || []) {
            if (c.value == null || c.value === '{...}') parts.push(...await compositeValues(c.name, depth + 1));
            else parts.push(c.value);
        }
        return parts;
    }

    /** Collapse a node: remove its child DOM rows and unregister the subtree. */
    function collapseChildren(node) {
        for (const child of node.childNodes) removeNode(child);
        node.childNodes = [];
        for (const cr of node.childRows) cr.remove();
        node.childRows = [];
        node.expanded = false;
    }

    /** Recursively drop a node's descendants from the DOM and the registry. */
    function removeNode(node) {
        for (const child of node.childNodes) removeNode(child);
        node.childNodes = [];
        for (const cr of node.childRows) cr.remove();
        node.childRows = [];
        if (node.name) varNodes.delete(node.name);
    }

    /** Re-list children in place (keeps the node expanded) after a size change. */
    async function reloadChildren(node) {
        collapseChildren(node);
        node.expanded = true;
        await loadChildren(node);
    }

    // ========================================================================
    // HOVER EVALUATE
    // ========================================================================
    async function provideHover(model, position) {
        if (state !== 'stopped') return null;
        let expr = null;
        const sel = editors().filter(ed => ed.getModel() === model).map(ed => ed.getSelection())
            .find(s => s && !s.isEmpty() && s.containsPosition(position));
        if (sel) {
            expr = model.getValueInRange(sel);
        } else {
            const w = model.getWordAtPosition(position);
            if (w) expr = w.word;
        }
        if (!expr) return null;
        try {
            const r = await api().debugEvaluate(expr);
            if (r && r.ok && r.value != null) {
                return { contents: [{ value: '**' + expr + '** = `' + DebugPictures.shortValue(r.value) + '`' }] };
            }
        } catch (_) { }
        return null;
    }

    function wireHover() {
        const monaco = mon();
        if (!monaco || hoverProviderReg) return;
        // Register for both C++ and C so hover-to-evaluate works on .c files too.
        for (const lang of ['cpp', 'c']) {
            monaco.languages.registerHoverProvider(lang, { provideHover });
        }
        hoverProviderReg = true;
    }

    // ---- util --------------------------------------------------------------
    // ---- public api --------------------------------------------------------
    // Keyboard shortcuts land here. A manual command means the user has taken
    // over, so it cancels Auto dry run just like clicking the toolbar does.
    const Debugger = {
        init,
        start: () => start(),                       // never forward an event object as opts
        startTest: (tab, stdin, extra = {}) => {
            if (isSessionLive()) {
                showToast(I18n.t('Stop the current debug session first.'), 'warning');
                return;
            }
            return start({ ...extra, tab, stdin, breakAtMain: true });
        },
        continue: () => { stopAuto(null); return continueExec(); },
        stepOver: () => { stopAuto(null); return stepOver(); },
        stepInto: () => { stopAuto(null); return stepInto(); },
        stepOut: () => { stopAuto(null); return stepOut(); },
        stop: () => { stopAuto(null); return stop(); },
        toggleAutoDryRun: toggleAuto,
        toggleBreakpointAtCursor: () => {
            const line = getActiveEditor()?.getPosition()?.lineNumber;
            if (line) toggleBreakpoint(line);
        },
        onFileShown,
        onFileHidden,
        onFileRenamed,
        /** Called when the split view creates its editor. */
        attachEditor: (ed) => { if (inited) wireEditor(ed); },
        isActive: () => isSessionLive(),
    };

    if (typeof module !== 'undefined' && module.exports) module.exports = Debugger;
    if (typeof window !== 'undefined') window.Debugger = Debugger;
})();
