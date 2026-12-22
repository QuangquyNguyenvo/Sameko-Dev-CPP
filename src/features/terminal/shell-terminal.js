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

    /** English text with {0}… filled in, translated when I18n is loaded. */
    function tr(template, ...args) {
        if (typeof I18n !== 'undefined' && I18n.t) return I18n.t(template, ...args);
        return template.replace(/\{(\d+)\}/g, (m, i) => String(args[i]));
    }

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

    /** A sprite icon (`#i-<name>`), or null where there is no SVG DOM (unit tests). */
    function icon(name, className) {
        if (typeof document.createElementNS !== 'function') return null;
        const NS = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(NS, 'svg');
        svg.setAttribute('class', `ico ${className}`);
        svg.setAttribute('width', '13');
        svg.setAttribute('height', '13');
        svg.setAttribute('aria-hidden', 'true');
        const use = document.createElementNS(NS, 'use');
        use.setAttribute('href', `#i-${name}`);
        svg.appendChild(use);
        return svg;
    }

    // How people write these shells' names; anything else gets a capital first letter.
    const SHELL_NAMES = {
        powershell: 'PowerShell', pwsh: 'PowerShell', cmd: 'Command Prompt',
        bash: 'Bash', zsh: 'Zsh', fish: 'Fish', sh: 'sh', nu: 'Nushell', wsl: 'WSL'
    };

    /** "PowerShell", "Command Prompt", "Bash"…, numbered when the same shell is open twice. */
    function tabName(shell) {
        const exe = String(shell || '').split(/[\\/]/).pop().replace(/\.exe$/i, '').toLowerCase();
        const base = SHELL_NAMES[exe] || (exe ? exe[0].toUpperCase() + exe.slice(1) : 'Shell');
        const taken = new Set([...sessions.values()].map(s => s.name));
        if (!taken.has(base)) return base;
        let n = 2;
        while (taken.has(`${base} ${n}`)) n++;
        return `${base} ${n}`;
    }

    function buildTab(info, name) {
        const tabsEl = $('terminal-tabs');
        const tab = document.createElement('button');
        tab.type = 'button';
        tab.className = 'terminal-tab';
        tab.dataset.page = info.id;
        tab.title = info.shell ? `${info.shell}\n${info.cwd || ''}` : '';
        ++seq;

        const label = document.createElement('span');
        label.className = 'terminal-tab-label';
        label.setAttribute?.('translate', 'no');
        label.textContent = name;

        const close = document.createElement('span');
        close.className = 'terminal-tab-close';
        close.title = (typeof I18n !== 'undefined' && I18n.t) ? I18n.t('Close Terminal') : 'Close Terminal';
        const x = icon('x', 'terminal-tab-close-icon');
        if (x) close.appendChild(x); else close.textContent = '×';

        const glyph = icon('terminal-window-duo', 'terminal-tab-icon');
        if (glyph) tab.appendChild(glyph);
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

        const name = tabName(info.shell);
        const s = {
            id: info.id, page, mount, handle, name, tab: buildTab(info, name),
            alive: true, seq
        };
        sessions.set(info.id, s);

        // Keystrokes, including Ctrl+C, Ctrl+D and bracketed paste, reach the shell.
        handle.term.onData(data => api()?.shellWrite?.(info.id, data));

        // Copy the selection and clear it, so the next Ctrl+C interrupts again.
        const copySelection = () => {
            const text = handle.term.getSelection?.();
            if (!text) return false;
            try {
                if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text);
            } catch (_) { }
            handle.term.clearSelection?.();
            return true;
        };

        // Through xterm: line ends become Enter, and a shell that knows bracketed paste gets it whole.
        const paste = async () => {
            if (!s.alive) return;
            try {
                const text = await navigator.clipboard.readText();
                if (text) handle.term.paste(text);
            } catch (err) {
                console.warn('Paste failed:', err);
            }
        };

        // Ctrl+C with a selection copies, as in Windows Terminal and on the Output page; without one
        // it stays with the shell. Ctrl+Shift+C only ever copies.
        mount.addEventListener('keydown', (e) => {
            if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.code === 'KeyC' || e.key.toLowerCase() === 'c')) {
                if ((e.shiftKey || handle.term.hasSelection?.()) && copySelection()) {
                    e.preventDefault();
                    e.stopPropagation();
                }
            }
            // cmd and bash do nothing useful with ^V. On macOS Cmd+V pastes by the menu.
            const mac = typeof IS_MAC_UI !== 'undefined' && IS_MAC_UI;
            if (!mac && e.ctrlKey && !e.altKey && !e.metaKey && (e.code === 'KeyV' || e.key.toLowerCase() === 'v')) {
                e.preventDefault();
                e.stopPropagation();
                paste();
            }
        }, true);

        // Right-click copies a selection, and otherwise pastes the clipboard, like a real console.
        mount.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            if (!copySelection()) paste();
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
            if (s) requestAnimationFrame(() => {
                if (activeId !== id) return;
                try { s.handle.term.focus(); } catch (_) { }
            });
        }
    }

    function cycleSession(step) {
        const ids = [...sessions.keys()];
        if (!ids.length) return;
        const index = ids.indexOf(activeId);
        // From Output, enter the shell list at the first or last session.
        const next = index < 0 ? (step > 0 ? 0 : ids.length - 1)
            : (index + step + ids.length) % ids.length;
        activate(ids[next]);
    }

    /** Open a new real terminal as one more tab. */
    async function newTerminal() {
        if (!api()?.shellCreate) return;
        if (sessions.size >= MAX_SESSIONS) {
            notify(tr('At most {0} terminals can be open at once.', MAX_SESSIONS));
            return;
        }

        // The welcome screen has no panels: a shell opened there would run unseen.
        if (App?.tabs && !App.tabs.length) {
            notify(tr('Open or create a file first: the terminal is shown next to it.'));
            return;
        }

        // `Dock` is a top-level const in panel-layout.js: a global, but not a property of window.
        if (typeof Dock !== 'undefined') Dock.show('terminal');

        try {
            await window.TerminalManager.ensureXterm();
        } catch (err) {
            notify(tr('Could not load xterm.js: {0}', err?.message || err));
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
            notify(info?.template ? tr(info.template, ...(info.args || [])) : (info?.error || tr('Could not start a terminal.')));
            return;
        }

        const s = addSession(info);
        if (!s) {
            try { api().shellKill(info.id); } catch (_) { }
            notify(tr('Could not create the terminal view.'));
            return;
        }
        activate(info.id);
    }

    function closeSession(id) {
        const s = sessions.get(id);
        if (!s) return;
        // Sessions are inserted in tab order. Prefer the right neighbour, then the left.
        const ids = [...sessions.keys()];
        const index = ids.indexOf(id);
        sessions.delete(id);
        try { api()?.shellKill?.(id); } catch (_) { }
        try { s.handle?.dispose(); } catch (_) { }
        s.page.remove();
        s.tab.remove();
        if (activeId === id) activate(ids[index + 1] ?? ids[index - 1] ?? OUTPUT_ID);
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

    /** Clear only has anything to do on the OUTPUT page, so the button says so. */
    function syncClearButtons() {
        const button = $('clear-term');
        if (button) button.disabled = activeId !== OUTPUT_ID;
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
            if (s && s.handle && typeof payload.data === 'string') s.handle.term.write(payload.data, () => api()?.shellAck?.(payload.id, payload.data.length));
        });

        unsubscribeExit = api()?.onShellExit?.(payload => {
            if (!payload || typeof payload !== 'object') return;
            const s = sessions.get(payload.id);
            if (!s) return;
            s.alive = false;
            s.tab?.classList.add('ended');
            try {
                s.handle?.term.writeln('\r\n' + (payload.signal
                    ? tr('[process ended by signal {0}]', payload.signal)
                    : tr('[process exited with code {0}]', payload.exitCode ?? 0)));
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
        cycleSession,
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
