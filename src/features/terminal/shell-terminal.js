/**
 * Sameko Dev C++ IDE - renderer: interactive shell tabs in the TERMINAL panel.
 *
 * The panel keeps its OUTPUT page (program stdout/stderr plus the stdin box of
 * terminal-input.js) and gains any number of real, PTY-backed shell pages. Each
 * shell is one session of app/services/terminal/pty-service.js reached through
 * window.electronAPI — the renderer never sees Node or the PTY handle.
 *
 * Loaded by index.html after terminal-input.js, so its globals are available.
 */

const ShellTerminal = (() => {
    const OUTPUT_ID = 'output';
    const MAX_SESSIONS = 8;

    const sessions = new Map();     // id -> { id, page, tab, mount, handle, alive, seq }
    let activeId = OUTPUT_ID;
    let seq = 0;
    let initialized = false;
    let fontSize = 13;
    let shellPath = '';
    let cwdMode = 'file';
    let scrollback = 5000;
    let resizeObserver = null;
    let fitFrame = 0;
    let unsubscribeData = null;
    let unsubscribeExit = null;

    const $ = id => document.getElementById(id);
    const api = () => window.electronAPI;

    // ---------------------------------------------------------------- theme

    let colorCtx = null;

    /** Any CSS colour as "rgba(r, g, b, a)", the form xterm parses. */
    function cssColorToRgba(color) {
        colorCtx = colorCtx || document.createElement('canvas').getContext('2d');
        colorCtx.fillStyle = '#000';
        colorCtx.fillStyle = color;
        const v = colorCtx.fillStyle;
        if (v[0] !== '#') return v.replace(/^rgb\(([^)]+)\)$/, 'rgba($1, 1)');
        return `rgba(${parseInt(v.slice(1, 3), 16)}, ${parseInt(v.slice(3, 5), 16)}, ${parseInt(v.slice(5, 7), 16)}, 1)`;
    }

    /** xterm theme taken from the active app theme's CSS variables. */
    function themeFromDocument() {
        const cs = getComputedStyle(document.documentElement);
        // --terminal-text, not --text-primary: a light theme with a dark terminal has
        // dark UI text, which would make shell output unreadable.
        const bg = (cs.getPropertyValue('--terminal-bg') || '#1e2933').trim() || '#1e2933';
        const fg = (cs.getPropertyValue('--terminal-text') || cs.getPropertyValue('--text-primary') || '#e0f0ff').trim() || '#e0f0ff';
        const token = (name, fallback) => cssColorToRgba(cs.getPropertyValue(name).trim() || fallback);
        return {
            background: bg,
            foreground: fg,
            cursor: fg,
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
        };
    }

    // ------------------------------------------------------------- settings

    function readSettings() {
        const terminal = App?.settings?.terminal || {};
        shellPath = typeof terminal.shellPath === 'string' ? terminal.shellPath.trim() : '';
        cwdMode = ['file', 'workspace', 'home'].includes(terminal.cwdMode) ? terminal.cwdMode : 'file';
        fontSize = Number(terminal.fontSize) || App?.settings?.execution?.panelFontSize || 13;
        scrollback = Number(terminal.scrollback) || 5000;
    }

    /** Directory of the focused file, else the open folder, else home (main). */
    function resolveCwd() {
        try {
            if (cwdMode === 'home') return '';
            if (cwdMode === 'workspace') return window.FileExplorer?.currentFolder || '';
            const tabs = App?.tabs || [];
            const tab = tabs.find(t => t.id === App?.activeTabId) || tabs[0];
            if (tab?.path) return String(tab.path).replace(/[\\/][^\\/]+$/, '');
            return window.FileExplorer?.currentFolder || '';
        } catch (_) {
            return '';
        }
    }

    // -------------------------------------------------------------- actions

    function notify(message) {
        try {
            if (typeof showToast === 'function') { showToast(message, 'error'); return; }
        } catch (_) { }
        if (window.TerminalManager?.writeMessage) TerminalManager.writeMessage('[Terminal] ' + message, null, false);
    }

    /** Fit whichever page is on screen and tell the PTY its new size. */
    function fitActive() {
        if (fitFrame) return;
        fitFrame = requestAnimationFrame(() => {
            fitFrame = 0;
            if (activeId === OUTPUT_ID) {
                if (window.TerminalManager) TerminalManager.fit();
                return;
            }
            const s = sessions.get(activeId);
            if (!s || !s.handle) return;
            if (s.page.clientWidth < 20 || s.page.clientHeight < 20) return;
            s.handle.fit();
            if (s.alive) api()?.shellResize?.(s.id, s.handle.term.cols, s.handle.term.rows);
        });
    }

    function buildTab(info) {
        const tabsEl = $('terminal-tabs');
        const tab = document.createElement('button');
        tab.type = 'button';
        tab.className = 'terminal-tab';
        tab.dataset.page = info.id;
        tab.title = info.shell ? `${info.shell}\n${info.cwd || ''}` : '';

        const label = document.createElement('span');
        label.className = 'terminal-tab-label';
        const n = ++seq;
        label.textContent = (typeof I18n !== 'undefined' && I18n.t) ? I18n.t('Shell {0}', n) : `Shell ${n}`;

        const close = document.createElement('span');
        close.className = 'terminal-tab-close';
        close.textContent = '×';
        close.title = (typeof I18n !== 'undefined' && I18n.t) ? I18n.t('Close Terminal') : 'Close Terminal';

        tab.append(label, close);
        const addBtn = $('btn-new-shell');
        tabsEl.insertBefore(tab, addBtn && addBtn.parentNode === tabsEl ? addBtn : null);
        return tab;
    }

    /** Build the xterm page for a session that the main process just created. */
    function addSession(info) {
        const pagesEl = $('terminal-pages');
        const page = document.createElement('div');
        page.className = 'terminal-page shell-page page-off';
        page.dataset.page = info.id;

        const mount = document.createElement('div');
        mount.className = 'shell-term';
        page.appendChild(mount);
        pagesEl.appendChild(page);

        const handle = window.TerminalManager.createInteractiveTerminal(mount, {
            fontSize,
            theme: themeFromDocument(),
            scrollback
        });
        if (!handle) {
            page.remove();
            return null;
        }

        const s = {
            id: info.id, page, mount, handle, tab: buildTab(info),
            alive: true, seq
        };
        sessions.set(info.id, s);

        // Keystrokes, including Ctrl+C, Ctrl+D and bracketed paste, reach the shell.
        handle.term.onData(data => api()?.shellWrite?.(info.id, data));

        // Ctrl+Shift+C copies the selection; an unselected Ctrl+C stays with the shell.
        mount.addEventListener('keydown', (e) => {
            if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'c') {
                const text = handle.term.getSelection?.();
                if (text) {
                    try {
                        if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text);
                    } catch (_) { }
                    e.preventDefault();
                    e.stopPropagation();
                }
            }
        }, true);

        // Right-click pastes the clipboard, like a real console.
        mount.addEventListener('contextmenu', async (e) => {
            e.preventDefault();
            if (!s.alive) return;
            try {
                const text = await navigator.clipboard.readText();
                if (text) api()?.shellWrite?.(info.id, text);
            } catch (err) {
                console.warn('Paste failed:', err);
            }
        });

        return s;
    }

    function activate(id) {
        if (id !== OUTPUT_ID && !sessions.has(id)) id = OUTPUT_ID;
        activeId = id;

        const outPage = $('terminal-view');
        if (outPage) outPage.classList.toggle('page-off', id !== OUTPUT_ID);
        for (const [sid, s] of sessions) {
            s.page.classList.toggle('page-off', sid !== id);
            s.tab.classList.toggle('active', sid === id);
        }

        const tabsEl = $('terminal-tabs');
        if (tabsEl) {
            for (const tab of tabsEl.querySelectorAll('.terminal-tab')) {
                tab.classList.toggle('active', tab.dataset.page === id);
            }
        }

        syncClearButtons();
        fitActive();
        if (id !== OUTPUT_ID) {
            const s = sessions.get(id);
            if (s) requestAnimationFrame(() => { try { s.handle.term.focus(); } catch (_) { } });
        }
    }

    /** Open a new real terminal as one more tab. */
    async function newTerminal() {
        if (!api()?.shellCreate) return;
        if (sessions.size >= MAX_SESSIONS) {
            notify((typeof I18n !== 'undefined' && I18n.t)
                ? I18n.t('At most {0} terminals can be open at once.', MAX_SESSIONS)
                : `At most ${MAX_SESSIONS} terminals can be open at once.`);
            return;
        }

        if (window.Dock?.show) Dock.show('terminal');

        try {
            await window.TerminalManager.ensureXterm();
        } catch (err) {
            notify('Could not load xterm.js: ' + (err?.message || err));
            return;
        }

        readSettings();
        const info = await api().shellCreate({
            shellPath,
            cwd: resolveCwd(),
            cols: 80,
            rows: 24
        });
        if (!info || !info.ok) {
            notify(info?.error || 'Could not start a terminal.');
            return;
        }

        const s = addSession(info);
        if (!s) {
            try { api().shellKill(info.id); } catch (_) { }
            notify('Could not create the terminal view.');
            return;
        }
        activate(info.id);
    }

    function closeSession(id) {
        const s = sessions.get(id);
        if (!s) return;
        sessions.delete(id);
        try { api()?.shellKill?.(id); } catch (_) { }
        try { s.handle?.dispose(); } catch (_) { }
        s.page.remove();
        s.tab.remove();
        if (activeId === id) activate(OUTPUT_ID);
    }

    /**
     * Clear the program's log on the OUTPUT page.
     *
     * Shell tabs have no Clear on purpose: a shell owns its screen and its
     * scrollback, and wiping xterm under it left the two out of step. The Clear
     * buttons are disabled while a shell tab is in front (see syncClearButtons),
     * so this only ever runs for the OUTPUT page.
     */
    function clearActive() {
        if (activeId !== OUTPUT_ID) return;
        if (window.TerminalManager) TerminalManager.clear();
    }

    /** Clear only has anything to do on the OUTPUT page, so the buttons say so. */
    function syncClearButtons() {
        const canClear = activeId === OUTPUT_ID;
        for (const buttonId of ['clear-term', 'btn-terminal-clear']) {
            const button = $(buttonId);
            if (button) button.disabled = !canClear;
        }
    }

    /**
     * Bring the OUTPUT page forward. The program's log lands there, so a run must
     * not leave it sitting behind a shell tab. Does not open the panel.
     */
    function showOutput() {
        if (!initialized) return;
        activate(OUTPUT_ID);
    }

    /**
     * The shell tab's screen as [{ text }], read from xterm's buffer when called.
     * For probes and tests, as TerminalManager.getLines() is for the OUTPUT page.
     * @param {string} [id] session id, or the one in front by default
     */
    function getLines(id = activeId) {
        const s = sessions.get(id);
        if (!s || !s.handle) return [];
        const buffer = s.handle.term.buffer.active;
        const lines = [];
        for (let i = 0; i < buffer.length; i++) {
            const line = buffer.getLine(i);
            lines.push({ text: line ? line.translateToString(true) : '' });
        }
        return lines;
    }

    // ------------------------------------------------------------ live sync

    function applyTheme() {
        const theme = themeFromDocument();
        for (const s of sessions.values()) {
            if (!s.handle) continue;
            try { s.handle.term.options.theme = theme; } catch (_) { }
        }
    }

    function setFontSize(size) {
        const n = Number(size);
        if (!n) return;
        fontSize = n;
        for (const s of sessions.values()) {
            if (!s.handle) continue;
            try { s.handle.term.options.fontSize = n; } catch (_) { }
        }
        fitActive();
    }

    /** Settings were saved: re-read them and refresh the live terminals. */
    function applySettings() {
        readSettings();
        setFontSize(fontSize);
        applyTheme();
    }

    // ----------------------------------------------------------------- init

    function init() {
        if (initialized) return;
        initialized = true;

        const tabsEl = $('terminal-tabs');
        const pagesEl = $('terminal-pages');
        if (!tabsEl || !pagesEl) return;      // markup missing: nothing to drive

        readSettings();

        $('btn-new-shell')?.addEventListener('click', () => { newTerminal(); });
        $('btn-terminal-clear')?.addEventListener('click', clearActive);
        syncClearButtons();

        tabsEl.addEventListener('click', (e) => {
            const target = e.target;
            if (!target || typeof target.closest !== 'function') return;
            const close = target.closest('.terminal-tab-close');
            if (close) {
                e.preventDefault();
                e.stopPropagation();
                const id = close.closest('.terminal-tab')?.dataset.page;
                if (id && id !== OUTPUT_ID) closeSession(id);
                return;
            }
            const tab = target.closest('.terminal-tab');
            if (tab?.dataset.page) activate(tab.dataset.page);
        });

        unsubscribeData = api()?.onShellData?.(payload => {
            if (!payload || typeof payload !== 'object') return;
            const s = sessions.get(payload.id);
            if (s && s.handle && typeof payload.data === 'string') s.handle.term.write(payload.data);
        });

        unsubscribeExit = api()?.onShellExit?.(payload => {
            if (!payload || typeof payload !== 'object') return;
            const s = sessions.get(payload.id);
            if (!s) return;
            s.alive = false;
            s.tab?.classList.add('ended');
            const reason = payload.signal
                ? `signal ${payload.signal}`
                : `code ${payload.exitCode ?? 0}`;
            try {
                s.handle?.term.writeln(`\r\n[process exited with ${reason}]`);
            } catch (_) { }
        });

        if (typeof ResizeObserver !== 'undefined') {
            resizeObserver = new ResizeObserver(() => fitActive());
            resizeObserver.observe(pagesEl);
        }
        window.addEventListener('resize', fitActive);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    return {
        init,
        newTerminal,
        activate,
        showOutput,
        closeSession,
        clearActive,
        getLines,
        fitActive,
        applyTheme,
        setFontSize,
        applySettings,
        get activeId() { return activeId; },
        get sessionCount() { return sessions.size; }
    };
})();

if (typeof window !== 'undefined') window.ShellTerminal = ShellTerminal;
