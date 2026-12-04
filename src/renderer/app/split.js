/**
 * Sameko Dev C++ IDE - renderer: the split editor (two panes, side by side or stacked) and its divider.
 *
 * One of the files that used to be the single renderer/app.js. They are plain
 * <script> files sharing one global scope and are loaded by index.html in a
 * fixed order (see CODEBASE.md); nothing here may run at load time that needs
 * a function from a later file.
 */

// ============================================================================
// SPLIT EDITOR
// ============================================================================
let cancelSplitResize = null;

function toggleSplit() {
    if (App.isSplit) {
        closeSplit();
    } else {
        openSplit();
    }
}

const tabById = id => App.tabs.find(t => t.id === id) || null;

/** What a second pane shows next to `id`: the file used before it, else its neighbour, else itself. */
function tabBeside(id) {
    if (App.previousTabId !== id && tabById(App.previousTabId)) return App.previousTabId;
    const i = App.tabs.findIndex(t => t.id === id);
    return (App.tabs[i - 1] || App.tabs[i + 1] || App.tabs[i])?.id ?? null;
}

/** @param {{tabId?: string, direction?: 'row'|'column', ratio?: number}} [options] tabId: what the new pane shows */
function openSplit({ tabId = tabBeside(App.activeTabId), direction = 'row', ratio = 0.5 } = {}) {
    if (App.isSplit || !App.editor || !tabById(tabId)) return;
    showSplitPane(direction, ratio);
    assignPanes(App.activeTabId, tabId, 1);
}

/** Shows the second pane; assignPanes() says what is in it. */
function showSplitPane(direction, ratio = 0.5) {
    App.isSplit = true;
    document.body.classList.add('split-active');
    document.getElementById('editor-pane-2').style.display = 'flex';
    document.getElementById('resizer-split').style.display = 'block';
    setSplitDirection(direction, ratio);

    if (!App.editor2) {
        App.editor2 = createEditor('editor-container-2');
        document.getElementById('editor-container-2').addEventListener('mousedown', () => focusEditorPane(2));
        // Breakpoints and the paused-line arrow work in this pane too.
        if (window.Debugger && typeof window.Debugger.attachEditor === 'function') {
            try { window.Debugger.attachEditor(App.editor2); } catch (_) { }
        }
    }
    App.editor.updateOptions({ minimap: { enabled: false } });
    App.editor2.updateOptions({ minimap: { enabled: false } });
    refreshEditorLayout();
}

/** 'row': side by side; 'column': one above the other. */
function setSplitDirection(direction, ratio = 0.5) {
    App.splitDirection = direction === 'column' ? 'column' : 'row';
    document.body.classList.toggle('split-column', App.isSplit && App.splitDirection === 'column');
    setSplitRatio(ratio);
}

/** The share of the first pane, 0-1. */
function setSplitRatio(ratio) {
    App.splitRatio = ratio > 0 && ratio < 1 ? ratio : 0.5;
    // Flex weights divide the space left after the divider, without overflow.
    document.getElementById('editor-pane-1').style.flex = `${App.splitRatio * 100} 1 0px`;
    document.getElementById('editor-pane-2').style.flex = `${(1 - App.splitRatio) * 100} 1 0px`;
}

/**
 * Puts a tab in each pane and the focus in one, in one step: every file keeps its cursor and
 * scrolling, and the Input/Expected boxes and tests follow the focused file.
 */
function assignPanes(firstId, secondId, focus) {
    const before = tabById(getPreferredTabId());
    if (before) { persistCurrentTabIO(); saveTestStateToTab(before); }

    const panes = [
        { editor: App.editor, from: App.activeTabId, to: firstId },
        { editor: App.editor2, from: App.splitTabId, to: secondId }
    ];
    for (const { editor, from, to } of panes) {
        const tab = from !== to && tabById(from);
        if (tab) tab.viewState = editor.saveViewState();
    }

    App.activeTabId = firstId;
    App.splitTabId = secondId;
    App.activeEditor = focus;

    clearEditorDecorationsBeforeSwitch();
    for (const { editor, from, to } of panes) {
        const tab = from !== to && tabById(to);
        if (!tab) continue;
        showTabInEditor(editor, tab);
        if (tab.viewState) editor.restoreViewState(tab.viewState);
    }
    if (window.Debugger) { try { window.Debugger.onFileShown(); } catch (_) { } }

    const after = tabById(getPreferredTabId());
    if (after && after !== before) {
        restoreTabIO(after.id);
        loadTestStateFromTab(after);
        if (after.path) window.FileExplorer?.handleFileOpened?.(after.path);
        updateDiscordPresence(after, 1, 1);
    }
    renderTabs();
    scheduleSessionSave();
}

/** What is in the panes now, to place a file against what was there before it was opened. */
function panesNow() {
    return { first: App.activeTabId, second: App.isSplit ? App.splitTabId : null, focus: App.activeEditor };
}

/**
 * Puts a tab at a place of the editor and focuses it.
 * @param {{side?: 'left'|'right'|'top'|'bottom', pane?: 1|2, whole?: boolean}} target side: that half,
 *   splitting or re-orienting as needed; pane: that pane, swapping the two when the file is in the
 *   other one; whole: the whole editor, closing the split
 * @param {object} [was] panesNow() from before the tab was opened
 */
function placeTab(tabId, target, was = panesNow()) {
    if (!tabById(tabId)) return;
    if (!App.editor || (!target.side && !App.isSplit)) { setActive(tabId); return; }
    if (target.whole) {
        const shown = [App.activeTabId, App.splitTabId];
        closeSplit({ keep: shown[App.activeEditor - 1] === tabId ? App.activeEditor : shown.indexOf(tabId) + 1 });
        App.editor.focus();
        return;
    }

    if (target.side) {
        const focused = was.focus === 2 && was.second ? was.second : was.first;
        const rest = focused === was.first ? was.second : was.first;
        const other = [focused, rest].find(id => id !== tabId && tabById(id)) || tabBeside(tabId);
        const direction = target.side === 'top' || target.side === 'bottom' ? 'column' : 'row';
        if (!App.isSplit) showSplitPane(direction);
        else if (App.splitDirection !== direction) setSplitDirection(direction);
        if (target.side === 'left' || target.side === 'top') assignPanes(tabId, other, 1);
        else assignPanes(other, tabId, 2);
    } else {
        const ids = [was.first, was.second].map(id => (tabById(id) ? id : tabId));
        const at = target.pane - 1;
        if (ids[1 - at] === tabId) ids[1 - at] = ids[at];
        ids[at] = tabId;
        assignPanes(ids[0], ids[1], target.pane);
    }
    refreshEditorLayout();
    (App.activeEditor === 2 ? App.editor2 : App.editor).focus();
}

/** Opens a file in the pane that is not focused, splitting first when there is one. */
async function openToTheSide(filePath) {
    const was = panesNow();
    await openFileFromPath(filePath);
    const tab = App.tabs.find(t => t.path && pathKey(t.path) === pathKey(filePath));
    if (!tab) return;
    await ensureMonaco();
    placeTab(tab.id, was.second ? { pane: was.focus === 2 ? 1 : 2 } : { side: 'right' }, was);
}

/** Which half of the editor shows a tab, for its mark in the tab strip; null when it is not shown. */
function tabHalf(id) {
    if (!App.isSplit) return null;
    const first = id === App.activeTabId;
    const second = id === App.splitTabId;
    if (first && second) return 'both';
    if (!first && !second) return null;
    if (App.splitDirection === 'column') return first ? 'top' : 'bottom';
    return first ? 'left' : 'right';
}

/**
 * Give keyboard focus to editor pane 1 or 2. The Input/Expected boxes and the
 * test cases describe the focused tab, so they are saved for the tab losing
 * focus and loaded for the one gaining it.
 */
function focusEditorPane(pane) {
    const target = pane === 2 && App.isSplit && App.splitTabId ? 2 : 1;
    if (App.activeEditor === target) return;
    const beforeId = getPreferredTabId();
    const beforeTab = App.tabs.find(t => t.id === beforeId) || null;
    if (beforeTab) {
        persistCurrentTabIO();
        saveTestStateToTab(beforeTab);
    }
    App.activeEditor = target;
    const afterId = getPreferredTabId();
    if (afterId !== beforeId) {
        restoreTabIO(afterId);
        loadTestStateFromTab(App.tabs.find(t => t.id === afterId) || null);
    }
    renderTabs();
}

/** Show a tab in the right pane, moving the panels with it when that pane has focus. */
function showInSplitPane(tab) {
    const focused = App.activeEditor === 2;
    const beforeTab = focused ? App.tabs.find(t => t.id === App.splitTabId) || null : null;
    const changing = !focused || !beforeTab || beforeTab.id !== tab.id;
    if (focused && beforeTab && changing) {
        persistCurrentTabIO();
        saveTestStateToTab(beforeTab);
    }
    App.splitTabId = tab.id;
    if (App.editor2) showTabInEditor(App.editor2, tab);
    if (focused && changing) {
        restoreTabIO(tab.id);
        loadTestStateFromTab(tab);
    }
    renderTabs();
}

/** @param {{keep?: 1|2}} [options] keep: the pane whose file stays, the focused one by default */
function closeSplit({ keep = App.activeEditor } = {}) {
    if (!App.isSplit) return;
    if (cancelSplitResize) cancelSplitResize();

    // The first pane is the one that remains, so the file that stays moves there.
    const typing = !!App.editor2?.hasTextFocus();
    if (keep === 2 && App.splitTabId !== App.activeTabId) assignPanes(App.splitTabId, App.activeTabId, 1);
    else if (keep === 2) App.editor.restoreViewState(App.editor2.saveViewState());

    if (App.splitTabId && App.editor2) {
        const tab = App.tabs.find(t => t.id === App.splitTabId);
        if (tab) {
            tab.content = App.editor2.getValue();
            if (tab.id !== App.activeTabId) tab.viewState = App.editor2.saveViewState();
        }
    }

    // Hand the panels back to the left tab before the right pane goes away.
    focusEditorPane(1);
    App.isSplit = false;
    App.splitTabId = null;
    App.activeEditor = 1;
    showEmptyModel(App.editor2);
    document.body.classList.remove('split-active');

    document.getElementById('editor-pane-2').style.display = 'none';
    document.getElementById('resizer-split').style.display = 'none';
    setSplitDirection('row');


    const minimapEnabled = App.settings?.editor?.minimap !== false
        && !App.settings?.appearance?.performanceMode;
    if (App.editor) App.editor.updateOptions({ minimap: { enabled: minimapEnabled } });


    // Clear both panes so reopening starts with a balanced split.
    for (const paneId of ['editor-pane-1', 'editor-pane-2']) {
        const pane = document.getElementById(paneId);
        if (!pane) continue;
        pane.style.flex = '1';
        pane.style.width = '';
        pane.style.maxWidth = '';
    }
    renderTabs();
    refreshEditorLayout();
    if (typing) App.editor.focus();
    scheduleSessionSave();
}

/** Swaps the files of the two panes. */
function swapSplitEditors() {
    if (!App.isSplit || !App.editor2) return;
    assignPanes(App.splitTabId, App.activeTabId, App.activeEditor);
}

function setupSplitResizer() {
    const resizer = document.getElementById('resizer-split');
    const pane1 = document.getElementById('editor-pane-1');
    const pane2 = document.getElementById('editor-pane-2');
    const areas = ['editor-container', 'editor-container-2'].map(id => document.getElementById(id));
    const MIN = { row: 200, column: 80 };
    let dragging = false;
    let start, first, total, latest, last;
    let rafId = null;
    let closing = 0;         // the pane a release now closes: the divider is pulled over most of it
    let preview = null;

    const along = e => (App.splitDirection === 'column' ? e.clientY : e.clientX);
    const layoutEditors = () => {
        // Both sizes are read before either editor draws, so a frame reflows once.
        const sizes = areas.map(area => ({ width: area.clientWidth, height: area.clientHeight }));
        App.editor?.layout(sizes[0]);
        App.editor2?.layout(sizes[1]);
    };

    /** Shows what a release does: the other pane takes the whole editor. */
    const setClosing = pane => {
        closing = pane;
        if (!pane === !preview) return;
        if (!pane) { preview.remove(); preview = null; return; }
        const { left, top, width, height } = document.getElementById('editors-container').getBoundingClientRect();
        preview = Object.assign(document.createElement('div'), { className: 'dock-preview' });
        preview.append(Object.assign(document.createElement('span'), { textContent: 'Close Split' }));
        Object.assign(preview.style, { left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px' });
        document.body.append(preview);
        void preview.offsetWidth;       // so that it fades in
        preview.classList.add('on');
    };

    const resize = () => {
        rafId = null;
        if (!dragging || !App.isSplit || total <= 0) return;
        const min = Math.min(MIN[App.splitDirection], total / 2);
        const wanted = first + latest - start;
        setClosing(wanted < min / 2 ? 1 : wanted > total - min / 2 ? 2 : 0);
        const size = Math.max(min, Math.min(total - min, wanted));
        if (size === last) return;
        last = size;
        setSplitRatio(size / total);
        layoutEditors();
    };

    cancelSplitResize = () => {
        if (rafId !== null) cancelAnimationFrame(rafId);
        rafId = null;
        if (!dragging) return;
        dragging = false;
        setClosing(0);
        resizer.classList.remove('dragging');
        document.body.style.cursor = '';
        scheduleSessionSave();
    };

    resizer.onmousedown = e => {
        if (e.button !== 0 || !App.isSplit) return;
        cancelSplitResize();
        dragging = true;
        const side = App.splitDirection === 'column' ? 'height' : 'width';
        start = latest = along(e);
        first = pane1.getBoundingClientRect()[side];
        total = first + pane2.getBoundingClientRect()[side];
        last = first;
        resizer.classList.add('dragging');
        document.body.style.cursor = side === 'height' ? 'row-resize' : 'col-resize';
        e.preventDefault();
    };

    resizer.ondblclick = () => {
        if (!App.isSplit) return;
        setSplitRatio(0.5);
        layoutEditors();
        scheduleSessionSave();
    };

    document.addEventListener('mousemove', e => {
        if (!dragging) return;
        latest = along(e);
        if (rafId === null) rafId = requestAnimationFrame(resize);
    });

    document.addEventListener('mouseup', e => {
        if (!dragging) return;
        latest = along(e);
        if (rafId !== null) cancelAnimationFrame(rafId);
        resize();
        const keep = closing && 3 - closing;
        cancelSplitResize();
        if (!keep) return;
        closeSplit({ keep });
        App.editor.focus();
    });
    window.addEventListener('blur', cancelSplitResize);
}
