// ============================================================================
// VIM MODE - monaco-vim, Settings › Editor › Vim Mode
// ============================================================================
// The keymap is vendor/monaco/vim.js (a second entry of the Monaco bundle, see
// scripts/build-monaco.js), imported on first use so the editor starts without it.
// While Vim Mode is on, shortcuts come from the Vim keyboard profile (Keymaps.VIM in
// renderer/keymaps.js), which leaves the Ctrl keys Vim needs to Vim.

let vimBundle = null;            // promise of window.MonacoVim
let VimStatusBar = null;         // monaco-vim's status bar, minus the "<Esc>" it leaves in the key buffer
const vimEditors = new Map();    // editor -> { adapter, node, focusListener }

function isVimModeOn() {
    return App.settings?.editor?.vimMode === true;
}

function loadVimBundle() {
    if (!vimBundle) {
        vimBundle = import(new URL('vendor/monaco/vim.js', document.baseURI).href)
            .then(() => {
                const { StatusBar, VimMode } = window.MonacoVim;
                VimStatusBar = class extends StatusBar {
                    setKeyBuffer(keys) { super.setKeyBuffer(keys.replace(/<Esc>/g, '')); }
                };
                defineVimExCommands(VimMode.Vim);
                defineVimKeys(VimMode.Vim);
                fixVimBundle(VimMode);
                return window.MonacoVim;
            })
            .catch(err => {
                vimBundle = null;   // let the next attempt retry
                throw err;
            });
    }
    return vimBundle;
}

// The commands that reach into the app. All of Vim's are listed for the user in Keymaps.VIM_COMMANDS.
// :w saves, :q closes the tab, :wq / :x do both, all on the focused pane's tab.
function defineVimExCommands(Vim) {
    const saveThenClose = async () => {
        await ACTION_HANDLERS.save();
        ACTION_HANDLERS.closeTab();
    };
    // The prompt gives the focus back to its editor when it closes, so what takes the focus runs after.
    const ex = (name, prefix, run) => Vim.defineEx(name, prefix, (cm, params) => { setTimeout(run, 0, params.args?.join(' ') || ''); });
    Vim.defineEx('write', 'w', () => { ACTION_HANDLERS.save(); });
    Vim.defineEx('quit', 'q', () => ACTION_HANDLERS.closeTab());
    Vim.defineEx('wq', 'wq', saveThenClose);
    Vim.defineEx('xit', 'x', saveThenClose);
    ex('wall', 'wa', saveAllTabs);
    ex('qall', 'qa', closeAllTabs);
    ex('wqall', 'wqa', async () => { await saveAllTabs(); await closeAllTabs(); });
    ex('edit', 'e', name => (name ? vimOpen(name) : QuickOpen.open()));
    ex('tabnew', 'tabnew', () => newFile());
    ex('tabnext', 'tabn', () => vimTab(1));
    ex('tabprevious', 'tabp', () => vimTab(-1));
    ex('bnext', 'bn', () => vimTab(1));
    ex('bprevious', 'bp', () => vimTab(-1));
    ex('split', 'sp', name => vimSplit('column', name));
    ex('vsplit', 'vs', name => vimSplit('row', name));
    ex('make', 'mak', () => ACTION_HANDLERS.compile());
}

function defineVimKeys(Vim) {
    const map = (keys, run, context = 'normal') => {
        const name = `app ${context} ${keys}`;
        Vim.defineAction(name, run);
        Vim.mapCommand(keys, 'action', name, {}, { context });
    };
    const action = id => () => { getActiveEditor()?.getAction(id)?.run(); };
    map('gd', ACTION_HANDLERS.goToDefinition);
    map('gr', ACTION_HANDLERS.findAllReferences);
    map('K', action('editor.action.showHover'));
    map(']d', action('editor.action.marker.next'));
    map('[d', action('editor.action.marker.prev'));
    map('za', action('editor.toggleFold'));
    map('zR', action('editor.unfoldAll'));
    map('zM', action('editor.foldAll'));
    map('gcc', ACTION_HANDLERS.commentLine);
    map('gc', cm => { ACTION_HANDLERS.commentLine(); Vim.exitVisualMode(cm); }, 'visual');
    map('gt', () => vimTab(1));
    map('gT', () => vimTab(-1));

    // monaco-vim swallows Ctrl+W alone, which left the key after it to act by itself.
    Vim.unmap('<C-w>', 'normal');
    const pane = n => { if (App.isSplit) { focusEditorPane(n); getActiveEditor().focus(); } };
    const win = (keys, run) => { for (const key of keys) map('<C-w>' + key, run); };
    win(['s'], () => vimSplit('column'));
    win(['v'], () => vimSplit('row'));
    win(['w', '<C-w>'], () => pane(App.activeEditor === 2 ? 1 : 2));
    win(['h'], () => { if (App.splitDirection === 'row') pane(1); });
    win(['l'], () => { if (App.splitDirection === 'row') pane(2); });
    win(['k'], () => { if (App.splitDirection === 'column') pane(1); });
    win(['j'], () => { if (App.splitDirection === 'column') pane(2); });
    win(['c', 'q'], () => { closeSplit({ keep: App.activeEditor === 2 ? 1 : 2 }); App.editor.focus(); });
    win(['o'], () => { closeSplit(); App.editor.focus(); });
    win(['x'], swapSplitEditors);
    win(['='], () => { if (App.isSplit) { setSplitRatio(0.5); refreshEditorLayout(); scheduleSessionSave(); } });
}

/** Faults of monaco-vim 0.4.4. */
function fixVimBundle(VimMode) {
    // zz, zt and zb did nothing: it hands a number to a function that takes these names.
    VimMode.Vim.defineAction('scrollToCursor', (cm, { position }) => {
        const { editor } = cm;
        const { lineNumber } = editor.getPosition();
        const top = editor.getTopForLineNumber(lineNumber);
        const room = editor.getLayoutInfo().height - (editor.getBottomForLineNumber(lineNumber) - top);
        editor.setScrollTop(Math.max(0, top - { top: 0, center: room / 2, bottom: room }[position]));
    });
    // H, M and L found no lines in the window; a count is lines from its edge.
    const inWindow = pick => (cm, head, { repeat = 1 }) => {
        const [first, last] = cm.editor.getVisibleRanges().reduce(([from, to], range) => [Math.min(from, range.startLineNumber), Math.max(to, range.endLineNumber)], [Infinity, 1]);
        const line = Math.max(first, Math.min(last, pick(first, last, repeat - 1)));
        return { line: line - 1, ch: Math.max(0, cm.editor.getModel().getLineFirstNonWhitespaceColumn(line) - 1) };
    };
    VimMode.Vim.defineMotion('moveToTopLine', inWindow((first, last, n) => first + n));
    VimMode.Vim.defineMotion('moveToMiddleLine', inWindow((first, last) => Math.floor((first + last) / 2)));
    VimMode.Vim.defineMotion('moveToBottomLine', inWindow((first, last, n) => last - n));
    // cc on the first line goes to the line above and opens one below that: here that is the next line.
    const { setCursor } = VimMode.prototype;
    const { newlineAndIndent } = VimMode.commands;
    let aboveFirst = false;
    VimMode.prototype.setCursor = function (position, ...rest) {
        aboveFirst = position?.line < 0;
        return setCursor.call(this, position, ...rest);
    };
    VimMode.commands.newlineAndIndent = cm => (aboveFirst ? cm.triggerEditorAction('editor.action.insertLineBefore') : newlineAndIndent(cm));
}

function vimTab(step) {
    cycleTab(step);
    getActiveEditor()?.focus();
}

/** Opens a file named from the folder of the current one, in the focused pane or at `target` (see placeTab). */
async function vimOpen(name, target) {
    const current = tabById(getPreferredTabId())?.path;
    const folder = current ? current.replace(/[\\/][^\\/]*$/, '') : window.FileExplorer?.currentFolder;
    const absolute = /^([a-z]:)?[\\/]/i.test(name);
    if (!absolute && !folder) { setStatus('Save this file first: it has no folder yet', 'error'); return; }
    const filePath = absolute ? name : `${folder}/${name}`;
    const was = panesNow();
    await openFileFromPath(filePath);
    const tab = App.tabs.find(t => t.path && pathKey(t.path) === pathKey(filePath));
    if (!tab) return;   // openFileFromPath said why
    if (target || was.second) placeTab(tab.id, target || { pane: was.focus }, was);
    else App.editor.focus();
}

/** Vim's split: the same file in both panes, or `name` in the new one. */
function vimSplit(direction, name) {
    if (name) { vimOpen(name, { side: direction === 'column' ? 'bottom' : 'right' }); return; }
    if (App.isSplit) {
        setSplitDirection(direction);
        renderTabs();
        refreshEditorLayout();
        scheduleSessionSave();
    } else {
        openSplit({ tabId: App.activeTabId, direction });
    }
    getActiveEditor()?.focus();
}

/**
 * Attaches or detaches Vim on every editor to match the setting. `editor` is one being created
 * right now, before createEditor's caller has stored it in App.editor / App.editor2.
 */
async function applyVimMode(editor) {
    const editors = [App.editor, App.editor2, editor].filter(Boolean);
    if (!isVimModeOn()) {
        for (const ed of [...vimEditors.keys()]) detachVim(ed);
        showVimStatusFor(null);
        return;
    }
    let MonacoVim;
    try {
        MonacoVim = await loadVimBundle();
    } catch (err) {
        console.error('Vim Mode: could not load vendor/monaco/vim.js', err);
        if (typeof showToast === 'function') showToast('Vim Mode could not be loaded', 'error');
        return;
    }
    if (!isVimModeOn()) return;   // turned off while the bundle loaded
    for (const ed of editors) {
        if (!vimEditors.has(ed)) attachVim(ed, MonacoVim);
    }
    showVimStatusFor(getActiveEditor());
}

function attachVim(editor, MonacoVim) {
    const container = document.getElementById('vim-status');
    const node = document.createElement('span');
    node.className = 'vim-status-pane';
    if (container) container.appendChild(node);
    const adapter = MonacoVim.initVimMode(editor, node, VimStatusBar);
    const focusListener = editor.onDidFocusEditorText(() => showVimStatusFor(editor));
    vimEditors.set(editor, { adapter, node, focusListener });
}

function detachVim(editor) {
    const entry = vimEditors.get(editor);
    if (!entry) return;
    vimEditors.delete(editor);
    entry.focusListener.dispose();
    try {
        entry.adapter.dispose();   // gives the keys back to Monaco
    } catch (err) {
        console.warn('Vim Mode: dispose failed', err);
    }
    // monaco-vim leaves its insert-mode cursor (a flat "blink"); restore the app's.
    editor.updateOptions({ cursorWidth: 0, ...cursorOptions() });
    entry.node.remove();
}

// One status line per editor; only the focused pane's is shown (the left one when none is).
// monaco-vim sets an inline display on its node, so visibility is set the same way.
function showVimStatusFor(editor) {
    const container = document.getElementById('vim-status');
    if (container) container.classList.toggle('hidden', vimEditors.size === 0);
    const shown = vimEditors.has(editor) ? editor : App.editor;
    for (const [ed, entry] of vimEditors) {
        entry.node.style.display = ed === shown ? '' : 'none';
    }
}
