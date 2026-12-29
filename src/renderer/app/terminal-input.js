/**
 * Sameko Dev C++ IDE - renderer: Terminal input box and xterm setup.
 *
 * One of the files that used to be the single renderer/app.js. They are plain
 * <script> files sharing one global scope and are loaded by index.html in a
 * fixed order (see CODEBASE.md); nothing here may run at load time that needs
 * a function from a later file.
 */

// ============================================================================
// TERMINAL UX ENHANCEMENTS & LOGIC
// ============================================================================
let termHistory = [];
let termHistoryIndex = -1;
let termCurrentDraft = '';

// Read terminal colors from the active theme's CSS variables and push them to
// xterm so it matches the app theme. Called on init and whenever the theme
// changes.
function syncTerminalTheme() {
    if (!window.TerminalManager) return;
    const cs = getComputedStyle(document.documentElement);
    const bg = (cs.getPropertyValue('--terminal-bg') || '#1e2933').trim();
    // --terminal-text, not --text-primary: a light theme with a dark terminal (sakura) has
    // dark UI text, which made program output unreadable.
    const fg = (cs.getPropertyValue('--terminal-text') || cs.getPropertyValue('--text-primary') || '#e0f0ff').trim();
    const token = (name, fallback) => cssColorToRgba(cs.getPropertyValue(name).trim() || fallback);
    TerminalManager.applyTheme({
        background: cssColorToRgba(bg || '#1e2933'),
        foreground: cssColorToRgba(fg || '#e0f0ff'),
        cursor: cssColorToRgba(bg || '#1e2933'),
        // Selection and the ANSI colours programs print follow the theme too.
        selectionBackground: token('--accent', '#88c9ea').replace(/[\d.]+\)$/, '0.32)'),
        red: token('--error', '#ff6b6b'),
        brightRed: token('--error', '#ff6b6b'),
        green: token('--success', '#68d391'),
        brightGreen: token('--success', '#68d391'),
        yellow: token('--warning', '#f6c177'),
        brightYellow: token('--warning', '#f6c177'),
        blue: token('--accent', '#88c9ea'),
        brightBlue: token('--accent', '#88c9ea'),
        cyan: token('--accent', '#88c9ea'),
        brightCyan: token('--accent', '#88c9ea')
    });
}

// Any CSS colour as "rgba(r, g, b, a)", the form xterm parses. Theme tokens can be named colours
// or color-mix(), which xterm does not understand; the canvas resolves them.
let colorCanvasCtx = null;
function cssColorToRgba(color) {
    colorCanvasCtx = colorCanvasCtx || document.createElement('canvas').getContext('2d');
    colorCanvasCtx.fillStyle = '#000';
    colorCanvasCtx.fillStyle = color;
    const v = colorCanvasCtx.fillStyle;
    if (v[0] !== '#') return v.replace(/^rgb\(([^)]+)\)$/, 'rgba($1, 1)');
    return `rgba(${parseInt(v.slice(1, 3), 16)}, ${parseInt(v.slice(3, 5), 16)}, ${parseInt(v.slice(5, 7), 16)}, 1)`;
}

// Initialize the xterm.js terminal once, sized to the current panel font size
// and themed to match the active app theme. Re-fits on container resize.
function initXtermTerminal() {
    if (!window.TerminalManager) return;
    const fontSize = App.settings?.execution?.panelFontSize || 13;
    TerminalManager.initTerminal('terminal', { fontSize });
    syncTerminalTheme();

    document.getElementById('terminal-view').addEventListener('keydown', handleOutputCtrlC, true);
    document.querySelector('#terminal-tabs [data-page="output"]').addEventListener('keydown', handleOutputCtrlC, true);

    // Re-fit whenever the terminal container changes size (resizer drag, dock
    // toggle, window resize, panel show/hide). ResizeObserver coalesces these.
    const termEl = document.getElementById('terminal');
    if (termEl && typeof ResizeObserver !== 'undefined') {
        // Not while a panel divider is dragged: a refit reflows the whole scrollback, and
        // doing it each frame made the drag lag (#80). #terminal clips meanwhile, and
        // trackPanelDrag (layout.js) refits once on release.
        const ro = new ResizeObserver(() => {
            if (document.body.classList.contains('panel-resizing')) return;
            requestAnimationFrame(() => TerminalManager.fit());
        });
        ro.observe(termEl);
    }
}

// Capture on Output before xterm's helper textarea consumes the key. PTY
// sessions have their own input handling and keep the shell's Ctrl+C.
function handleOutputCtrlC(e) {
    if (e.defaultPrevented || e.isComposing || e.shiftKey || e.altKey || !(e.ctrlKey || e.metaKey)) return;
    if (e.code !== 'KeyC' && e.key.toLowerCase() !== 'c') return;

    // Chromium owns native selections, even text selected in a <pre> while
    // focus stays in the stdin box. xterm stores its selection separately.
    if (e.target.id === 'terminal-in' && e.target.selectionStart !== e.target.selectionEnd) return;
    if (window.getSelection()?.isCollapsed === false) return;
    const copied = TerminalManager.copySelection();
    if (!copied && (!e.ctrlKey || !App.isRunning)) return;

    e.preventDefault();
    e.stopPropagation();
    if (!copied && !e.repeat) {
        stop();
        log('^C', 'system');
    }
}

function initTerminalUX() {
    const termInput = document.getElementById('terminal-in');

    // Mount the xterm.js terminal into the #terminal element (output display only).
    initXtermTerminal();

    if (termInput) {

        // Auto-grow with the content so a pasted multi-line test case is fully
        // visible instead of being clipped to one row. The ceiling is dynamic:
        // never taller than TERM_INPUT_MAX_PX, and always leaving
        // TERM_OUTPUT_RESERVE_PX of the panel for the output above — otherwise a
        // short (or docked) panel would be swallowed whole by the input.
        // CSS keeps a static max-height as the fallback before this ever runs.
        const TERM_INPUT_MAX_PX = 220;
        const TERM_INPUT_MIN_PX = 88;
        const TERM_OUTPUT_RESERVE_PX = 120; // panel head + a few lines of output

        const handleResize = function () {
            if (this.value === '') {
                this.style.height = '';
                this.style.maxHeight = '';
                this.scrollTop = 0;
                return;
            }
            const panel = this.closest('.terminal-section, .problems-panel');
            const panelH = panel ? panel.clientHeight : 0;
            const cap = panelH
                ? Math.min(TERM_INPUT_MAX_PX, Math.max(TERM_INPUT_MIN_PX, panelH - TERM_OUTPUT_RESERVE_PX))
                : TERM_INPUT_MAX_PX;

            this.style.maxHeight = cap + 'px';
            this.style.height = 'auto'; // collapse first so scrollHeight is the real content height
            this.style.height = Math.min(this.scrollHeight, cap) + 'px';
            if (this.selectionStart === this.value.length) {
                this.scrollTop = this.scrollHeight;
            }
        };
        termInput.addEventListener('input', handleResize);
        termInput.addEventListener('paste', function () {
            setTimeout(() => handleResize.call(this), 10);
        });


        // End of input: Ctrl+D as on Linux, Ctrl+Z as on Windows (only with an empty box,
        // where there is nothing to undo). Caught on the window in the capture phase: a
        // window-level listener stops Ctrl+D before it reaches the box.
        window.addEventListener('keydown', (e) => {
            if (e.target !== termInput || !App.isRunning) return;
            if ((e.ctrlKey || primaryModifier(e)) && !e.shiftKey && !e.altKey
                && (e.key === 'd' || (e.key === 'z' && termInput.value === ''))) {
                e.preventDefault();
                e.stopPropagation();
                sendEof(e.key === 'z' ? '^Z' : '^D');
            }
        }, true);

        termInput.addEventListener('keydown', (e) => {

            if (e.key === 'ArrowUp') {
                if (termHistory.length > 0) {
                    e.preventDefault();
                    if (termHistoryIndex === -1) {
                        termCurrentDraft = termInput.value;
                        termHistoryIndex = termHistory.length - 1;
                    } else if (termHistoryIndex > 0) {
                        termHistoryIndex--;
                    }
                    termInput.value = termHistory[termHistoryIndex];
                    handleResize.call(termInput);
                }
            } else if (e.key === 'ArrowDown') {
                if (termHistoryIndex !== -1) {
                    e.preventDefault();
                    if (termHistoryIndex < termHistory.length - 1) {
                        termHistoryIndex++;
                        termInput.value = termHistory[termHistoryIndex];
                    } else {
                        termHistoryIndex = -1;
                        termInput.value = termCurrentDraft;
                    }
                    handleResize.call(termInput);
                }
            }


            if (e.key === 'Enter') {
                if (e.shiftKey) {
                    // Newline
                } else {
                    e.preventDefault();
                    const val = termInput.value.trim();
                    if (val) {

                        if (termHistory.length === 0 || termHistory[termHistory.length - 1] !== val) {
                            termHistory.push(val);
                            // Up/Down recall, not an archive: pasted test inputs can be
                            // megabytes each, so keep the last 100 or ~2 MB.
                            let chars = 0, keepFrom = 0;
                            for (let i = termHistory.length - 1; i >= 0; i--) {
                                chars += termHistory[i].length;
                                const newest = i === termHistory.length - 1;
                                if (termHistory.length - i > 100 || (chars > 2e6 && !newest)) {
                                    keepFrom = i + 1;
                                    break;
                                }
                            }
                            if (keepFrom > 0) termHistory.splice(0, keepFrom);
                        }
                        termHistoryIndex = -1;
                        termCurrentDraft = '';
                    }
                    sendInput();
                }
            }
        });


        // Right-click anywhere in the terminal — output area OR the input row —
        // pastes into the input, like a real console.
        // Bound on `document` (not #terminal-section) on purpose: xterm.js parks its
        // hidden helper <textarea> under the mouse on right-click, so the event
        // target inside the output area is often a TEXTAREA — we must not skip it.
        if (!document.body.dataset.termContextMenuInitialized) {
            document.body.dataset.termContextMenuInitialized = 'true';

            document.addEventListener('contextmenu', async (e) => {
                const target = e.target;
                if (!target || typeof target.closest !== 'function') return;
                // Only the terminal output body and the terminal input row.
                const inTerminal = target.closest('#terminal') ||
                    target.closest('.terminal-input')?.contains(termInput);
                if (!inTerminal) return;
                if (target.closest('button')) return;

                e.preventDefault();
                try {
                    const text = await navigator.clipboard.readText();
                    if (text && !termInput.disabled) {
                        const startPos = termInput.selectionStart;
                        const endPos = termInput.selectionEnd;
                        const currentValue = termInput.value;

                        termInput.value = currentValue.substring(0, startPos) + text + currentValue.substring(endPos);

                        termInput.focus();

                        const newPos = startPos + text.length;
                        termInput.setSelectionRange(newPos, newPos);

                        // after setSelectionRange, so the auto-grow can scroll to the caret
                        termInput.dispatchEvent(new Event('input'));
                    }
                } catch (err) {
                    console.warn('Paste failed:', err);
                }
            });
        }
    }
}


if (document.readyState !== 'complete') {
    document.addEventListener('DOMContentLoaded', initTerminalUX);
} else {
    initTerminalUX();
}
