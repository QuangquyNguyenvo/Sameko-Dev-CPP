/**
 * Sameko Dev C++ IDE - Terminal Manager
 * Xterm.js terminal integration (output display only; input stays in the
 * dedicated textarea below the terminal).
 *
 * @module src/features/terminal/terminal-manager
 */

// ============================================================================
// TERMINAL STATE
// ============================================================================

let terminal = null;
let fitAddon = null;
let isProcessRunning = false;

// xterm.js costs ~140 ms of main-thread time to load and mount (more on a slow
// machine) and shows nothing until a program prints, so it is not part of
// startup: initTerminal() only records where it goes, and the library is
// loaded once the editor is up and the page is idle, or on the first write
// after start-up. Writes made before then are queued and replayed in order.
const XTERM_SCRIPTS = [
    '../node_modules/@xterm/xterm/lib/xterm.js',          // sets window.Terminal
    '../node_modules/@xterm/addon-fit/lib/addon-fit.js',  // sets window.FitAddon
];
let mountTarget = null;  // { el, opts } recorded by initTerminal
let queued = [];         // { write: (term, onWritten) => void, size, onWritten }: waiting to be shown
let queuedSize = 0;
let wasShown = false;    // the panel has had a width; before that xterm measures every letter again and again
const MAX_QUEUED = 5000;              // writes, about what the scrollback keeps
const MAX_QUEUED_CHARS = 4 * 1024 * 1024;
let xtermLoading = null;

// xterm's UMD bundles set window.Terminal / window.FitAddon (no AMD loader on the page).
function loadXterm() {
    if (window.Terminal) return Promise.resolve();
    if (!xtermLoading) {
        xtermLoading = Promise.all(XTERM_SCRIPTS.map((src) => loadScript(src))).catch((err) => {
            console.error('[Terminal] Failed to load xterm.js:', err && err.message ? err.message : err);
            xtermLoading = null;   // a later write may retry
        });
    }
    return xtermLoading;
}

/**
 * A second, independent xterm for an interactive shell. The display-only
 * terminal above stays a singleton; this returns a handle the caller owns.
 * Call ensureXterm() first (a fresh window has no `Terminal` yet).
 * @param {HTMLElement} containerEl
 * @param {Object} [opts] { fontSize, theme, scrollback }
 * @returns {{term: Object, fit: Function, dispose: Function}|null}
 */
function createInteractiveTerminal(containerEl, opts = {}) {
    if (!containerEl || !window.Terminal) return null;

    const term = new window.Terminal({
        cursorBlink: true,
        cursorStyle: 'bar',
        disableStdin: false,            // keystrokes go to the PTY
        fontSize: opts.fontSize || 13,
        fontFamily: "'JetBrains Mono', Consolas, monospace",
        lineHeight: 1.25,
        fontWeightBold: '700',
        theme: Object.assign({
            background: '#1e2933',
            foreground: '#e0f0ff',
            cursor: '#e0f0ff'
        }, opts.theme || {}),
        scrollback: opts.scrollback || 5000,
        rightClickSelectsWord: false,   // on by default on a Mac, where right-click then copied a word instead of pasting
        convertEol: false               // PTY output already carries CRLF
    });

    let addon = null;
    if (window.FitAddon) {
        addon = new window.FitAddon.FitAddon();
        term.loadAddon(addon);
    }
    term.open(containerEl);
    const fit = () => {
        if (addon) { try { addon.fit(); } catch (e) { /* hidden or zero-sized */ } }
    };
    fit();

    return {
        term,
        fit,
        dispose: () => { try { term.dispose(); } catch (e) { } }
    };
}

function mountNow() {
    if (terminal || !mountTarget) return Promise.resolve(terminal);
    return loadXterm().then(() => {
        if (!terminal && mountTarget) createTerminal(mountTarget.el, mountTarget.opts);
        if (terminal) showQueued();
        return terminal;
    });
}

/** True once the app has finished starting (the editor is up). */
function appStarted() {
    return typeof App === 'undefined' || App.ready === true;
}

/**
 * Run `fn(terminal)` now, or once the terminal has been mounted. Messages
 * written while the app is still starting only queue: the scheduled mount
 * replays them, so they do not pull xterm in ahead of the editor.
 */
function withTerminal(write, size = 0, onWritten = undefined) {
    if (terminal && wasShown) { write(terminal, onWritten); return; }
    if (!mountTarget) return;
    queued.push({ write, size, onWritten });
    queuedSize += size;
    if (terminal) releaseQueued();
    while (queued.length > MAX_QUEUED || (queuedSize > MAX_QUEUED_CHARS && queued.length > 1)) {
        const oldest = queued.shift();
        queuedSize -= oldest.size;
        oldest.onWritten?.();
    }
    if (!terminal && appStarted()) mountNow();
}

/** The program may print on: nobody has to draw what waits here. */
function releaseQueued() {
    for (const call of queued) {
        call.onWritten?.();
        call.onWritten = undefined;
    }
}

/** Writes what waited, once the panel has a width. @param {boolean} [force] even when it has none */
function showQueued(force = false) {
    if (!wasShown && !force && !(mountTarget?.el.clientWidth > 0)) { releaseQueued(); return; }
    wasShown = wasShown || !force;
    const calls = queued;
    queued = [];
    queuedSize = 0;
    if (!calls.length) return;
    fit();   // the width it was just given
    for (const call of calls) call.write(terminal, call.onWritten);
    // Written while the panel opens, the newest line would stay below the edge.
    terminal.write('', () => requestAnimationFrame(() => terminal?.scrollToBottom()));
}

/** Mount when the editor is up and the page is idle (at the latest after ~8 s). */
function scheduleMount() {
    const idle = typeof window.requestIdleCallback === 'function'
        ? (cb) => window.requestIdleCallback(cb, { timeout: 1000 })
        : (cb) => setTimeout(cb, 250);
    const deadline = Date.now() + 8000;
    const attempt = () => {
        if (terminal || !mountTarget) return;
        if (!appStarted() && Date.now() < deadline) { idle(attempt); return; }
        mountNow();
    };
    idle(attempt);
}

const ANSI_RE = /\x1b\[[0-9;]*m/g;

// ============================================================================
// TERMINAL FUNCTIONS
// ============================================================================

/**
 * Set up the terminal in `container`. The xterm instance itself is created when
 * the page is idle or on the first write (see loadXterm above).
 * @param {HTMLElement|string} container
 * @param {Object} [opts]
 * @param {number} [opts.fontSize]
 * @param {Object} [opts.theme] - xterm theme overrides
 */
function initTerminal(container, opts = {}) {
    const containerEl = typeof container === 'string'
        ? document.getElementById(container)
        : container;
    if (!containerEl) return;
    mountTarget = { el: containerEl, opts: Object.assign({}, opts) };
    scheduleMount();
}

function createTerminal(containerEl, opts) {
    if (!window.Terminal) {
        console.warn('[Terminal] Xterm.js not available');
        return null;
    }

    // Re-init safe: dispose any previous instance.
    if (terminal) {
        try { terminal.dispose(); } catch (e) { }
        terminal = null;
    }

    terminal = new window.Terminal({
        cursorBlink: false,
        disableStdin: true,            // display-only; input handled by textarea
        fontSize: opts.fontSize || 13,
        fontFamily: "'JetBrains Mono', Consolas, monospace",
        lineHeight: 1.25,
        fontWeightBold: '700',
        theme: Object.assign({
            background: '#1e2933',
            foreground: '#e0f0ff',
            cursor: '#1e2933'          // hide cursor (no stdin)
        }, opts.theme || {}),
        scrollback: 5000,
        convertEol: true               // lone \n -> \r\n
    });

    // Fit addon for auto-resize
    if (window.FitAddon) {
        fitAddon = new window.FitAddon.FitAddon();
        terminal.loadAddon(fitAddon);
    }

    terminal.open(containerEl);
    fit();
    if (typeof ResizeObserver === 'function') {
        const seen = new ResizeObserver(() => {
            if (!wasShown && terminal) showQueued();
            if (wasShown) seen.disconnect();
        });
        seen.observe(containerEl);
    }

    return terminal;
}

/**
 * Convert "#rrggbb" -> "r;g;b" for ANSI truecolor, or null if unparseable.
 * @param {string} hex
 * @returns {string|null}
 */
function hexToRgbParts(hex) {
    if (!hex || hex[0] !== '#' || hex.length < 7) return null;
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
    return `${r};${g};${b}`;
}

// --- write paths ------------------------------------------------------------

/**
 * Write raw program output (stdout/stderr) verbatim — the program controls its
 * own newlines, so nothing is appended. Optionally tints the whole chunk (used
 * for stderr) unless the chunk carries its own ANSI. Safe across flush splits.
 *
 * @param {string} rawData
 * @param {string|null} hexColor  tint color, or null for untinted stdout
 * @param {boolean} colorEnabled
 * @param {Function} [onWritten]  called once xterm has processed the chunk (output flow control)
 */
function writeProgram(rawData, hexColor, colorEnabled, onWritten) {
    if (!terminal && !mountTarget) { if (onWritten) onWritten(); return; }
    let text = String(rawData);
    const hasOwnAnsi = colorEnabled && text.includes('\x1b[');

    if (!colorEnabled) {
        text = text.replace(ANSI_RE, '');
    } else if (hexColor && !hasOwnAnsi) {
        const rgb = hexToRgbParts(hexColor);
        if (rgb) text = `\x1b[38;2;${rgb}m${text}\x1b[0m`;
    }

    withTerminal((t, done) => t.write(text, done), text.length, onWritten); // verbatim, no synthetic newline
}

/**
 * Write a discrete IDE status message as its own colored line.
 *
 * @param {string} msg
 * @param {string|null} hexColor
 * @param {boolean} colorEnabled
 */
function writeMessage(msg, hexColor, colorEnabled) {
    if (!terminal && !mountTarget) return;
    let text = String(msg);
    const hasOwnAnsi = colorEnabled && text.includes('\x1b[');

    if (!colorEnabled) {
        text = text.replace(ANSI_RE, '');
    } else if (hexColor && !hasOwnAnsi) {
        const rgb = hexToRgbParts(hexColor);
        if (rgb) text = `\x1b[38;2;${rgb}m${text}\x1b[0m`;
    }

    withTerminal((t) => t.write(text + '\r\n'), text.length);
}

/**
 * Write to terminal (raw passthrough)
 * @param {string} data
 */
function write(data) {
    withTerminal((t) => t.write(data), String(data).length);
}

/**
 * Write line to terminal
 * @param {string} line
 */
function writeLine(line) {
    withTerminal((t) => t.writeln(line), String(line).length);
}

/**
 * Copy the text currently selected in xterm. Returns true when a selection was
 * handled, so the caller can suppress the browser's default key action.
 *
 * xterm keeps its selection in the terminal buffer rather than the DOM, so a
 * normal Ctrl+C event does not reach the browser clipboard in display-only
 * mode (`disableStdin: true`).
 * @returns {boolean}
 */
function copySelection() {
    if (!terminal || !terminal.hasSelection?.()) return false;
    const text = terminal.getSelection?.();
    if (!text) return false;

    const fallback = () => {
        try {
            const textarea = document.createElement('textarea');
            textarea.value = text;
            textarea.style.position = 'fixed';
            textarea.style.left = '-9999px';
            document.body.appendChild(textarea);
            textarea.focus();
            textarea.select();
            document.execCommand('copy');
            textarea.remove();
        } catch (_) { }
    };

    try {
        if (navigator.clipboard?.writeText) {
            navigator.clipboard.writeText(text).catch(fallback);
        } else {
            fallback();
        }
    } catch (_) {
        fallback();
    }
    return true;
}

/**
 * Clear the terminal.
 *
 * xterm's clear() keeps the line the cursor sits on ("making the prompt line the
 * new first line"), and it returns without doing anything at all when the cursor
 * is already on the first line — so a one-line log looked untouched after Clear.
 * Dropping the scrollback and then erasing the display leaves the OUTPUT log
 * genuinely empty. Both go through the normal write path, so the terminal keeps
 * its fit addon, its theme and its options (a full reset() would rebuild it).
 */
function clear() {
    releaseQueued();   // nothing shown yet: drop what was waiting
    queued = [];
    queuedSize = 0;
    if (!terminal) return;
    terminal.clear();
    terminal.write('\x1b[2J\x1b[H\x1b[3J');
}

/**
 * Fit terminal to container
 */
function fit() {
    if (fitAddon) {
        try { fitAddon.fit(); } catch (e) { }
    }
}

/**
 * Apply a theme (background/foreground/etc.) to the live terminal.
 * @param {Object} theme - xterm ITheme partial
 */
function applyTheme(theme) {
    if (!theme) return;
    if (terminal) {
        try { terminal.options.theme = Object.assign({}, terminal.options.theme, theme); } catch (e) { }
    } else if (mountTarget) {
        mountTarget.opts.theme = Object.assign({}, mountTarget.opts.theme, theme);
    }
}

/**
 * Update font size on the live terminal.
 * @param {number} size
 */
function setFontSize(size) {
    if (!size) return;
    if (terminal) {
        try { terminal.options.fontSize = size; fit(); } catch (e) { }
    } else if (mountTarget) {
        mountTarget.opts.fontSize = size;
    }
}

/**
 * Dispose terminal
 */
function dispose() {
    releaseQueued();
    queued = [];
    queuedSize = 0;
    wasShown = false;
    mountTarget = null;
    if (terminal) {
        terminal.dispose();
        terminal = null;
    }
}

/**
 * Set process running state
 * @param {boolean} running
 */
function setProcessRunning(running) {
    isProcessRunning = running;
}

/**
 * Check if process is running
 * @returns {boolean}
 */
function isRunning() {
    return isProcessRunning;
}

/**
 * The terminal's lines (scrollback included) as [{ text }], read from xterm's
 * buffer when called, so nothing is copied while programs print. For probes
 * and tests; empty until xterm has loaded.
 * @returns {{text: string}[]}
 */
function getLines() {
    if (!terminal) return [];
    if (queued.length) showQueued(true);
    const buffer = terminal.buffer.active;
    const lines = [];
    for (let i = 0; i < buffer.length; i++) {
        const line = buffer.getLine(i);
        lines.push({ text: line ? line.translateToString(true) : '' });
    }
    return lines;
}

// ============================================================================
// EXPORTS
// ============================================================================

const api = {
    initTerminal, write, writeLine, writeProgram, writeMessage,
    clear, fit, applyTheme, setFontSize, dispose, setProcessRunning, isRunning, getLines,
    copySelection,
    // Shared with the interactive shell tabs (shell-terminal.js).
    ensureXterm: loadXterm,
    createInteractiveTerminal
};

if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
}

if (typeof window !== 'undefined') {
    window.TerminalManager = api;
}
