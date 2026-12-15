/**
 * Sameko Dev C++ IDE - renderer: Settings › Keybindings, the keyboard profiles and their editing.
 *
 * One of the files that used to be the single renderer/app.js. They are plain
 * <script> files sharing one global scope and are loaded by index.html in a
 * fixed order (see CODEBASE.md); nothing here may run at load time that needs
 * a function from a later file.
 *
 * Profiles are data in renderer/keymaps.js. What the user changed is kept apart per profile:
 * settings.keybindings (Sameko), settings.keybindingsVim (Vim Mode), settings.keymaps[<id>] (the others).
 */
const KEYBINDING_LABELS = {
    compile: 'Compile Only',
    buildRun: 'Compile & Run',
    run: 'Run Only',
    stop: 'Stop Process',
    runAllTests: 'Run All Tests',
    nextTest: 'Next test',
    prevTest: 'Previous test',
    getTests: 'Get test cases from Online Judge',
    debugStart: 'Start Debugging',
    debugContinue: 'Debug: Continue',
    debugStepOver: 'Debug: Step Over',
    debugStepInto: 'Debug: Step Into',
    debugStepOut: 'Debug: Step Out',
    toggleBreakpoint: 'Toggle Breakpoint',
    save: 'Save File',
    saveAs: 'Save File As',
    newFile: 'New File',
    openFile: 'Open File',
    newTab: 'New Tab',
    closeTab: 'Close Tab',
    nextTab: 'Next Tab',
    prevTab: 'Previous Tab',
    toggleProblems: 'Toggle Problems',
    settings: 'Open Settings',
    toggleSplit: 'Toggle Split',
    formatCode: 'Format Code',
    markdownPreview: 'Toggle Markdown Preview',
    toggleExplorer: 'Toggle Explorer',
    findInFiles: 'Find in Files',
    goToDefinition: 'Go to Definition',
    findAllReferences: 'Find All References',
    quickFix: 'Quick Fix',
    commentLine: 'Toggle Line Comment',
    deleteLine: 'Delete Line',
    selectNextOccurrence: 'Select Next Occurrence',
    selectAllOccurrences: 'Select All Occurrences',
    moveLineUp: 'Move Line Up',
    moveLineDown: 'Move Line Down',
    copyLineUp: 'Copy Line Up',
    copyLineDown: 'Copy Line Down',
    uiZoomIn: 'Interface Scale: Larger',
    uiZoomOut: 'Interface Scale: Smaller',
    uiZoomReset: 'Interface Scale: Auto',
    submitToOJ: 'Submit to Online Judge',
    openFolder: 'Open Folder',
    quickOpen: 'Go to File',
    commandPalette: 'Command Palette',
    goToSymbol: 'Go to Symbol in File',
    renameSymbol: 'Rename Symbol',
    reopenClosedTab: 'Reopen Closed Tab',
    closeAllTabs: 'Close All Tabs',
    toggleSidebar: 'Toggle Sidebar',
    toggleTerminal: 'Toggle Terminal',
    newTerminal: 'New Terminal',
    toggleAllPanels: 'Hide All Panels',
    toggleWordWrap: 'Toggle Word Wrap'
};

let editingKeybinding = null;

// ----------------------------------------------------------------- profiles
/** The profile in use: 'vim' while Vim Mode is on, else the one chosen in Settings. */
function activeKeymap() {
    if (App.settings.editor?.vimMode) return 'vim';
    return Keymaps.PROFILES[App.settings.keymap] ? App.settings.keymap : 'default';
}

/** What the user changed in a profile. */
function keymapEdits(id) {
    if (id === 'vim') return App.settings.keybindingsVim || {};
    if (id === 'default') return App.settings.keybindings || {};
    return App.settings.keymaps?.[id] || {};
}

function saveKeymapEdits(id, edits) {
    if (id === 'vim') App.settings.keybindingsVim = edits;
    else if (id === 'default') App.settings.keybindings = edits;
    else App.settings.keymaps = { ...App.settings.keymaps, [id]: edits };
    saveSettings();
    updateShortcutMap();
}

function getEffectiveKeybindings(id = activeKeymap()) {
    return { ...Keymaps.keysOf(id), ...keymapEdits(id) };
}

/** Switches profile at once. Vim is Vim Mode itself (Settings › Editor). */
function setKeymap(id) {
    const vim = id === 'vim';
    if (!vim) App.settings.keymap = id;
    const vimChanged = !!App.settings.editor.vimMode !== vim;
    App.settings.editor.vimMode = vim;
    const vimSwitch = document.getElementById('set-vimMode');
    if (vimSwitch) vimSwitch.checked = vim;
    if (vimChanged) applyVimMode();
    saveSettings();
    updateShortcutMap();
    renderKeybindings();
}

// ---------------------------------------------------------------- rendering
function renderKeybindings() {
    const container = document.getElementById('keybindings-list');
    if (!container) return;
    const id = activeKeymap();
    const keys = getEffectiveKeybindings(id);
    const own = Keymaps.keysOf(id);
    const shared = Keymaps.conflicts(keys);
    const clashes = new Map(shared.flatMap(([, actions]) =>
        actions.map(action => [action, actions.filter(other => other !== action)])));

    paintKeymapBar(id, Object.keys(own).some(action => keys[action] !== own[action]), shared.length);
    const vim = id === 'vim' ? Object.entries(Keymaps.VIM_COMMANDS).map(([title, commands]) =>
        keybindingSection(title, commands.map(([combo, label]) => vimCommandRow(combo, label)))) : [];
    container.replaceChildren(...vim, ...Object.entries(Keymaps.GROUPS).map(([title, actions]) =>
        keybindingSection(title, actions.map(action => keybindingRow(action, keys[action], own[action], clashes.get(action))))));
    filterKeybindings();
}

function keybindingSection(title, rows) {
    const group = document.createElement('section');
    group.className = 'keybinding-section';
    const heading = document.createElement('h4');
    heading.className = 'keybinding-group';
    heading.textContent = title;
    group.append(heading, ...rows);
    return group;
}

/** A command of Vim itself: to look up, not to change. */
function vimCommandRow(combo, label) {
    const row = document.createElement('div');
    row.className = 'keybinding-item fixed';
    row.dataset.label = label;
    row.dataset.combo = combo;
    const name = document.createElement('span');
    name.className = 'keybinding-name';
    name.textContent = label;
    const key = document.createElement('span');
    key.className = 'keybinding-key';
    key.setAttribute('translate', 'no');
    key.textContent = combo;
    row.append(name, key);
    return row;
}

function keybindingRow(action, combo, ownCombo, clash) {
    const label = KEYBINDING_LABELS[action] || action;
    const row = document.createElement('div');
    row.className = 'keybinding-item' + (combo !== ownCombo ? ' edited' : '') + (clash ? ' clash' : '');
    row.dataset.action = action;
    row.dataset.label = label;
    row.dataset.combo = combo;
    const name = document.createElement('span');
    name.className = 'keybinding-name';
    name.textContent = label;
    row.append(name);
    if (combo !== ownCombo) row.append(resetButton(action, ownCombo));
    if (clash) {
        const note = document.createElement('span');
        note.className = 'keybinding-clash';
        note.textContent = note.title = I18n.t('Also: {0}', clash.map(other => I18n.t(KEYBINDING_LABELS[other] || other)).join(', '));
        row.append(note);
    }
    const key = document.createElement('button');
    key.type = 'button';
    key.className = 'keybinding-key' + (combo ? '' : ' empty');
    key.dataset.action = action;
    key.setAttribute('aria-label', `${I18n.t(label)}: ${combo || '—'}`);
    paintKey(key, combo);
    key.addEventListener('click', startEditingKeybinding);
    key.addEventListener('blur', cancelEditingKeybinding);
    row.append(key);
    return row;
}

/** Beside the name of a shortcut the user changed, which it also marks; the keys stay on one edge. */
function resetButton(action, ownCombo) {
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'keybinding-reset';
    reset.title = ownCombo ? I18n.t('Back to {0}', ownCombo) : I18n.t('Back to no shortcut');
    reset.setAttribute('aria-label', reset.title);
    reset.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-arrows-clockwise"/></svg>';
    reset.addEventListener('click', () => {
        const edits = { ...keymapEdits(activeKeymap()) };
        delete edits[action];
        saveKeymapEdits(activeKeymap(), edits);
        renderKeybindings();
        focusKeybinding(action);
    });
    return reset;
}

function focusKeybinding(action) {
    document.querySelector(`.keybinding-key[data-action="${action}"]`)?.focus({ preventScroll: true });
}

function paintKey(button, combo) {
    button.setAttribute('translate', 'no');
    if (combo) button.textContent = combo;
    else button.innerHTML = '<span class="keybinding-unset">—</span><span class="keybinding-add"><svg class="ico" aria-hidden="true"><use href="#i-plus"/></svg></span>';
}

function keyCaps(part) {
    return part.split(/\+(?=.)/);
}

/** The profile menu and the line under it. */
function paintKeymapBar(active, edited, clashes) {
    const picker = document.getElementById('keymap-picker');
    if (!picker.options.length) {
        const profiles = [...Object.entries(Keymaps.PROFILES).map(([id, profile]) => [id, profile.name]), ['vim', 'Vim']];
        picker.append(...profiles.map(([id, name]) => {
            const option = new Option(name, id);
            option.setAttribute('translate', 'no');
            return option;
        }));
        picker.addEventListener('change', () => setKeymap(picker.value));
        document.getElementById('keybindings-filter').addEventListener('input', filterKeybindings);
        document.getElementById('btn-keybindings-clashes').addEventListener('click', event => {
            const button = event.currentTarget;
            button.setAttribute('aria-pressed', String(button.getAttribute('aria-pressed') !== 'true'));
            filterKeybindings();
        });
        I18n.onChange(renderKeybindings);
    }
    picker.value = active;
    picker.title = active === 'vim'
        ? 'Vim Mode is on. Ctrl+D, Ctrl+O, Ctrl+W, Ctrl+E, Ctrl+T and Ctrl+J are left to Vim.'
        : active === 'default' ? 'The shortcuts Sameko comes with.'
            : 'The shortcuts this IDE comes with, for everything Sameko has too. What you change is kept for this profile.';
    document.getElementById('btn-keybindings-reset').hidden = !edited;
    const toggle = document.getElementById('btn-keybindings-clashes');
    toggle.hidden = !clashes;
    toggle.textContent = clashes === 1 ? '1 clash' : I18n.t('{0} clashes', clashes);
    if (!clashes) toggle.setAttribute('aria-pressed', 'false');
}

// ------------------------------------------------------------------- filter
/** Lower case without accents: "luu" finds "Lưu". */
function foldText(text) {
    return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
}

/** A row matches by its name in either language, or by its keys: "ctrl d", "f11", "ctrl+k". */
function keybindingMatches(row, query) {
    const words = foldText(query).split(/\s+/).filter(Boolean);
    const { label } = row.dataset;
    const name = foldText(label + ' ' + I18n.t(label));
    if (words.every(word => name.includes(word))) return true;
    const caps = row.dataset.combo.toLowerCase().split(' ').flatMap(keyCaps);
    return query.toLowerCase().split(/[\s+]+/).filter(Boolean)
        .every(key => caps.some(cap => (key.length > 1 ? cap.startsWith(key) : cap === key)));
}

function filterKeybindings() {
    const query = document.getElementById('keybindings-filter').value.trim();
    const clashesOnly = document.getElementById('btn-keybindings-clashes').getAttribute('aria-pressed') === 'true';
    let any = false;
    for (const group of document.getElementById('keybindings-list').children) {
        let shown = false;
        for (const row of group.querySelectorAll('.keybinding-item')) {
            row.hidden = (clashesOnly && !row.classList.contains('clash')) || !keybindingMatches(row, query);
            if (!row.hidden) shown = true;
        }
        group.hidden = !shown;
        if (shown) any = true;
    }
    document.getElementById('keybindings-list').hidden = !any;
    document.getElementById('keybindings-none').hidden = any;
}

/** Empties the filter. Returns true when there was something to clear. */
function clearKeybindingFilter() {
    const input = document.getElementById('keybindings-filter');
    const toggle = document.getElementById('btn-keybindings-clashes');
    if (!input.value && toggle.getAttribute('aria-pressed') !== 'true') return false;
    input.value = '';
    toggle.setAttribute('aria-pressed', 'false');
    filterKeybindings();
    return true;
}

// ------------------------------------------------------------------ editing
function startEditingKeybinding(e) {
    if (editingKeybinding) cancelEditingKeybinding();
    const button = e.currentTarget;
    button.classList.add('editing');
    button.textContent = I18n.t('Press a key...');
    editingKeybinding = button.dataset.action;
    document.addEventListener('keydown', captureKeybinding);
}

function captureKeybinding(e) {
    e.preventDefault();
    e.stopPropagation();

    if (!editingKeybinding) return;

    if (e.key === 'Escape') {
        cancelEditingKeybinding();
        return;
    }
    // Backspace alone takes the shortcut away.
    if ((e.key === 'Backspace' || e.key === 'Delete') && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) {
        finishEditingKeybinding('');
        return;
    }

    const parts = [];
    if (primaryModifier(e) || (IS_MAC_UI && e.ctrlKey && e.key === 'Tab')) parts.push('Ctrl');
    if (e.shiftKey) parts.push('Shift');
    if (e.altKey) parts.push('Alt');

    let keyName = e.key;
    if (keyName === ' ') keyName = 'Space';
    else if (keyName.length === 1) keyName = keyName.toUpperCase();
    else if (keyName.startsWith('Arrow')) keyName = keyName.replace('Arrow', '');

    // Don't add modifier keys alone
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
    parts.push(keyName);
    finishEditingKeybinding(parts.join('+'));
}

function finishEditingKeybinding(combo) {
    const id = activeKeymap();
    const action = editingKeybinding;
    editingKeybinding = null;
    document.removeEventListener('keydown', captureKeybinding);
    saveKeymapEdits(id, { ...keymapEdits(id), [action]: combo });
    renderKeybindings();
    focusKeybinding(action);
}

function cancelEditingKeybinding() {
    if (!editingKeybinding) return;
    const button = document.querySelector(`.keybinding-key[data-action="${editingKeybinding}"]`);
    if (button) {
        paintKey(button, getEffectiveKeybindings()[editingKeybinding]);
        button.classList.remove('editing');
    }
    editingKeybinding = null;
    document.removeEventListener('keydown', captureKeybinding);
}

async function resetKeybindings() {
    const id = activeKeymap();
    const confirmed = await showConfirmDialog({
        title: 'Reset Keybindings',
        message: I18n.t('Reset the shortcuts of the {0} profile?', id === 'vim' ? 'Vim' : Keymaps.PROFILES[id].name),
        confirmText: 'Reset',
        danger: true
    });
    if (!confirmed) return;
    saveKeymapEdits(id, {});
    renderKeybindings();
    log('Keybindings reset to defaults', 'info');
}
