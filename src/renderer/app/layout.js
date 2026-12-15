/**
 * Sameko Dev C++ IDE - renderer: header buttons, the I/O panel's controls, editor and terminal re-measuring, Discord presence.
 *
 * One of the files that used to be the single renderer/app.js. They are plain
 * <script> files sharing one global scope and are loaded by index.html in a
 * fixed order (see CODEBASE.md); nothing here may run at load time that needs
 * a function from a later file.
 */

// ============================================================================
// UI UPDATE
// ============================================================================
function updateUI() {
    const hasTabs = App.tabs.length > 0;
    document.getElementById('welcome').style.display = hasTabs ? 'none' : 'flex';
    document.getElementById('editor-section').style.display = hasTabs ? 'flex' : 'none';
    Dock.sync();
    IconToolbar.refresh();
}

// ============================================================================
// HEADER
// ============================================================================
function initHeader() {
    document.getElementById('btn-new-tab').onclick = () => newFile();
    document.getElementById('btn-new-tab').oncontextmenu = e => { e.preventDefault(); showNewFileMenu(e); };
    document.getElementById('btn-close-split').onclick = () => { closeSplit(); App.editor.focus(); };
    document.getElementById('btn-buildrun').onclick = buildRun;
    document.getElementById('btn-run-only').onclick = run;
    document.getElementById('btn-stop').onclick = stop;
    document.getElementById('btn-toggle-io').onclick = () => Dock.toggle('io');
    document.getElementById('btn-toggle-term').onclick = () => Dock.toggle('terminal');
    document.getElementById('btn-toggle-problems').onclick = () => Dock.toggle('problems');
    document.getElementById('btn-layout').onclick = e => { e.stopPropagation(); closeMenus(); showLayoutPicker(); };
    document.getElementById('btn-toggle-bottom').onclick = () => Dock.toggleBottom();
    document.getElementById('btn-header-search').onclick = () => QuickOpen.open();
    document.getElementById('btn-header-find').onclick = () => QuickOpen.open();
    document.getElementById('btn-editor-run').onclick = buildRun;
    document.getElementById('btn-editor-stop').onclick = stop;
    const runMenu = document.getElementById('btn-editor-run-menu');
    runMenu.onclick = event => { event.stopPropagation(); toggleMenu('menu-runbtn', runMenu); };
    const project = document.getElementById('btn-header-project');
    project.onclick = event => { event.stopPropagation(); closeMenus(); FileExplorer.showFolderMenu(project); };

    document.getElementById('welcome-new').onclick = newFile;
    document.getElementById('welcome-open').onclick = openFile;

    document.getElementById('btn-close').onclick = () => window.electronAPI?.closeWindow?.();
    document.getElementById('btn-min').onclick = () => window.electronAPI?.minimizeWindow?.();
    document.getElementById('btn-max').onclick = () => window.electronAPI?.maximizeWindow?.();

    document.getElementById('tabs-container').onmousedown = e => {
        if (e.button === 1) {
            const tab = e.target.closest('.tab');
            if (tab) closeTab(tab.dataset.id);
        }
    };


    const hamburgerBtn = document.getElementById('btn-hamburger');
    const menuGroup = document.getElementById('menu-group');
    if (hamburgerBtn && menuGroup) {
        hamburgerBtn.onclick = (e) => {
            e.stopPropagation();
            closeMenus();
            hamburgerBtn.classList.toggle('active');
            menuGroup.classList.toggle('show');
        };


        document.addEventListener('click', (e) => {
            if (!menuGroup.contains(e.target) && !hamburgerBtn.contains(e.target)) {
                hamburgerBtn.classList.remove('active');
                menuGroup.classList.remove('show');
            }
        });


        menuGroup.querySelectorAll('.menu-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                // Unfolded in the header (Layouts: CLion) the menus stay until a click elsewhere.
                if (document.body.dataset.dockMenu === 'button' && innerWidth > 1100) return;
                hamburgerBtn.classList.remove('active');
                menuGroup.classList.remove('show');
            });
        });
    }

    setupSplitResizer();

    // The page itself never scrolls. Monaco keeps a 50000px-wide measuring element in
    // <body>, so a focus() or scrollIntoView() inside a side panel could scroll the whole
    // window sideways and leave only a sliver of the app on screen.
    window.addEventListener('scroll', () => {
        if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
    });
}

// ============================================================================
// PANELS
// ============================================================================
function initPanels() {

    const clearInput = document.getElementById('clear-input');
    const clearOutput = document.getElementById('clear-output');

    if (clearInput) {
        clearInput.onclick = () => { document.getElementById('input-area').value = ''; };
    }
    if (clearOutput) {
        clearOutput.onclick = () => {
            document.getElementById('expected-area').value = '';
            document.getElementById('expected-area').style.display = 'block';
            document.getElementById('expected-diff').style.display = 'none';
            document.getElementById('expected-diff').innerHTML = '';
        };
    }

    document.getElementById('clear-term').onclick = clearTerm;
    document.getElementById('btn-send').onclick = sendInput;

    // Input from a file (#49): the button, its clear button, or a file dropped on the Input card.
    document.getElementById('btn-input-file').onclick = () => chooseInputFile();
    document.getElementById('btn-input-file-clear').onclick = () => setInputFile(null);
    bindInputGraphButton(document.getElementById('btn-input-graph'));
    const inputCard = document.querySelector('.io-panel-input');
    if (inputCard) {
        inputCard.addEventListener('dragover', (e) => {
            if (!e.dataTransfer?.types?.includes('Files')) return;
            e.preventDefault();
            e.stopPropagation();
            inputCard.classList.add('drop-target');
        });
        inputCard.addEventListener('dragleave', (e) => {
            if (!inputCard.contains(e.relatedTarget)) inputCard.classList.remove('drop-target');
        });
        inputCard.addEventListener('drop', (e) => {
            inputCard.classList.remove('drop-target');
            const file = e.dataTransfer?.files?.[0];
            if (!file) return;
            e.preventDefault();
            e.stopPropagation();
            const filePath = window.electronAPI?.getPathForFile?.(file) || '';
            if (filePath) setInputFile(filePath);
        });
    }




    document.getElementById('expected-diff').onclick = switchToExpectedEdit;


    const setupRightClickPaste = (element) => {
        if (!element) return;
        element.addEventListener('contextmenu', async (e) => {
            e.preventDefault();
            try {
                const text = await navigator.clipboard.readText();
                const start = element.selectionStart;
                const end = element.selectionEnd;
                element.value = element.value.slice(0, start) + text + element.value.slice(end);
                element.selectionStart = element.selectionEnd = start + text.length;
            } catch (err) {
                console.log('Clipboard access denied:', err);
            }
        });
    };

    setupRightClickPaste(document.getElementById('input-area'));
    setupRightClickPaste(document.getElementById('expected-area'));
    // NOTE: #terminal-in is handled by initTerminalUX()'s document-level handler
    // (right-click anywhere in the terminal pastes). Registering it here too
    // would paste the clipboard twice.

    Dock.init();
}

function bindInputGraphButton(button) {
    if (!button || !window.TestRowTools?.bindGraphButton) return;
    TestRowTools.bindGraphButton(button, () => TestRowTools.showInputGraph());
}

let pendingEditorLayout = 0;

function refreshEditorLayout() {
    if (pendingEditorLayout) return;
    pendingEditorLayout = requestAnimationFrame(() => {
        pendingEditorLayout = 0;
        if (App.editor) App.editor.layout();
        if (App.editor2) App.editor2.layout();
    });
}

// Re-fit the xterm terminal after a layout change (dock/undock/switch/show).
// Panel geometry is immediate; coalesce repeated requests before the next paint.
let pendingTerminalFit = 0;

function fitTerminal() {
    if (pendingTerminalFit) return;
    pendingTerminalFit = requestAnimationFrame(() => {
        pendingTerminalFit = 0;
        if (window.TerminalManager) TerminalManager.fit();
        if (window.ShellTerminal?.fitActive) ShellTerminal.fitActive();
    });
}


// ============================================================================
// RESIZERS
// ============================================================================
/**
 * Shared by every divider of the dock (#80). While a drag runs, body gets `panel-resizing`:
 * the terminal then refits a few times a second instead of every frame (an xterm refit
 * reflows its whole scrollback), and the final refit happens on release. `apply` runs at
 * most once per frame with the latest pointer position.
 */
function trackPanelDrag(resizer, cursor, apply, done) {
    let latest = null;
    let frame = 0;
    const flush = () => { frame = 0; if (latest) apply(latest); };
    const move = e => {
        // The button came up where no mouseup reached the page: end here, as on release.
        if ((e.buttons & 1) === 0) { end(); return; }
        latest = e;
        if (!frame) frame = requestAnimationFrame(flush);
    };
    function end() {
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', end);
        window.removeEventListener('blur', end);
        if (frame) cancelAnimationFrame(frame);
        flush();
        resizer.classList.remove('dragging');
        document.body.classList.remove('panel-resizing');
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        done();
        fitTerminal();
    }
    resizer.classList.add('dragging');
    document.body.classList.add('panel-resizing');
    document.body.style.cursor = cursor;
    document.body.style.userSelect = 'none';
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', end);
    window.addEventListener('blur', end);
}

// ============================================================================
// DISCORD RICH PRESENCE
// ============================================================================

let _discordCursorTimer = null;
let _discordLastPos = { line: 1, col: 1 };

function updateDiscordPresence(tab, line, col) {
    // Respect the enabled setting
    if (App.settings?.discord?.enabled === false) return;
    if (!window.electronAPI?.discordUpdatePresence) return;

    const fileName = tab?.name || null;
    let workspaceName = null;
    if (tab?.path) {
        const parts = tab.path.replace(/\\/g, '/').split('/');
        if (parts.length >= 2) workspaceName = parts[parts.length - 2];
    }

    const ln = line || _discordLastPos.line;
    const cl = col || _discordLastPos.col;

    window.electronAPI.discordUpdatePresence({ fileName, workspaceName, line: ln, col: cl }).catch(() => { });
}

/**
 * Called on cursor move — throttled to avoid spamming the RPC socket
 */
function scheduleDiscordCursorUpdate(line, col) {
    if (App.settings?.discord?.enabled === false) return;
    _discordLastPos = { line, col };
    if (_discordCursorTimer) return; // already scheduled
    _discordCursorTimer = setTimeout(() => {
        _discordCursorTimer = null;
        const activeTab = App.tabs.find(t => t.id === App.activeTabId) || null;
        updateDiscordPresence(activeTab, _discordLastPos.line, _discordLastPos.col);
    }, 5000); // update presence every 5 s at most on cursor movement
}

// Discord's small image is the file type; the card shows it as a badge on the app icon.
const DISCORD_BADGES = { cpp: 'C++', cc: 'C++', cxx: 'C++', c: 'C', h: 'H', hpp: 'H++', md: 'MD', json: 'JSON' };
let _discordPreviewTimer = null;

/** Elapsed time on the preview card, ticking once a second while Settings is open. */
function tickDiscordPreview() {
    const timeEl = document.getElementById('discord-preview-time');
    const open = document.getElementById('settings-overlay')?.classList.contains('show');
    if (!timeEl || !open) {
        clearInterval(_discordPreviewTimer);
        _discordPreviewTimer = null;
        return;
    }
    const seconds = Math.max(0, Math.floor((Date.now() - performance.timeOrigin) / 1000));
    const pad = n => String(n).padStart(2, '0');
    const h = Math.floor(seconds / 3600);
    timeEl.textContent = (h ? h + ':' : '') + pad(Math.floor(seconds / 60) % 60) + ':' + pad(seconds % 60) + ' elapsed';
}

/**
 * Update the Discord preview card inside settings panel
 */
function updateDiscordPreview() {
    const detailsEl = document.getElementById('discord-preview-details');
    const stateEl = document.getElementById('discord-preview-state');
    if (!detailsEl || !stateEl) return;
    const card = document.getElementById('discord-rpc-preview');
    const enabled = document.getElementById('set-discordEnabled')?.checked !== false;
    card?.classList.toggle('is-off', !enabled);
    const activeTab = App.tabs.find(t => t.id === App.activeTabId);
    const badge = document.getElementById('discord-preview-badge');
    if (badge) {
        const ext = fileExtension(activeTab?.name);
        badge.textContent = activeTab ? DISCORD_BADGES[ext] || 'TXT' : 'C++';
    }
    tickDiscordPreview();
    if (!_discordPreviewTimer) _discordPreviewTimer = setInterval(tickDiscordPreview, 1000);
    if (activeTab?.name) {
        detailsEl.textContent = `Working on ${activeTab.name}`;
        const folder = activeTab.path
            ? activeTab.path.replace(/\\/g, '/').split('/').slice(-2, -1)[0]
            : null;
        stateEl.textContent = folder
            ? `In ${folder} - Ln ${_discordLastPos.line}, Col ${_discordLastPos.col}`
            : `Sameko Dev C++ - Ln ${_discordLastPos.line}, Col ${_discordLastPos.col}`;
    } else {
        detailsEl.textContent = 'Idle';
        stateEl.textContent = 'Sameko Dev C++';
    }
}
