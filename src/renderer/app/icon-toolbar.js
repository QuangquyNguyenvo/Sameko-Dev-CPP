/**
 * Sameko Dev C++ IDE - renderer: the icon buttons that Code::Blocks and Dev-C++ have (Layouts ›
 * Toolbar): in the header beside the menus, or in a row under it where the header has no room.
 * Built the first time a layout asks for it; Dock calls sync().
 *
 * One of the plain <script> files sharing one global scope, loaded by index.html in a fixed order
 * (see CODEBASE.md); nothing here may run at load time that needs a function from a later file.
 */
const IconToolbar = (() => {
    // What each IDE shows, in its order, for everything Sameko has too ('|': a separator). Sources:
    // main_toolbar.xrc, compiler_toolbar.xrc and debugger_toolbar.xrc; Dev-C++'s main.dfm.
    const SETS = {
        codeblocks: 'newFile openFile save saveAll | undo redo | cut copy paste | find replace | compile run buildRun stop'
            + ' | debugStart debugStepOver debugStepInto debugStepOut toggleBreakpoint',
        devcpp: 'newFile openFile save saveAll closeTab closeAllTabs | undo redo | find replace goToSymbol goToLine'
            + ' | compile run buildRun debugStart stop'
    };

    const inEditor = id => () => {
        const editor = getActiveEditor();
        editor?.focus();
        editor?.trigger('toolbar', id);
    };

    // icon, needs: a condition of MENU_CONDITIONS, tone: a colour. An item that is an action of the
    // shortcut table (ACTION_HANDLERS) has its name, its handler and its key from there.
    const ITEMS = {
        newFile: { icon: 'file-plus-duo', tone: 'info' },
        openFile: { icon: 'folder-open-duo', tone: 'folder' },
        save: { icon: 'floppy-disk-duo', needs: 'file', tone: 'info' },
        saveAll: { icon: 'saveAll', needs: 'file', tone: 'info', label: 'Save All', run: () => saveAllTabs() },
        closeTab: { icon: 'x-square-duo', needs: 'file' },
        closeAllTabs: { icon: 'x-circle-duo', needs: 'file' },
        undo: { icon: 'arrow-u-up-left', needs: 'editor', label: 'Undo', key: 'Ctrl+Z', run: inEditor('undo') },
        redo: { icon: 'arrow-u-up-right', needs: 'editor', label: 'Redo', key: 'Ctrl+Y', run: inEditor('redo') },
        cut: { icon: 'scissors', needs: 'editor', label: 'Cut', key: 'Ctrl+X', run: inEditor('editor.action.clipboardCutAction') },
        copy: { icon: 'copy-duo', needs: 'editor', label: 'Copy', key: 'Ctrl+C', run: inEditor('editor.action.clipboardCopyAction') },
        paste: { icon: 'clipboard-text-duo', needs: 'editor', label: 'Paste', key: 'Ctrl+V', run: inEditor('editor.action.clipboardPasteAction') },
        find: { icon: 'magnifying-glass-duo', needs: 'editor', label: 'Find', key: 'Ctrl+F', run: inEditor('actions.find') },
        replace: { icon: 'swap', needs: 'editor', label: 'Replace', key: 'Ctrl+H', run: inEditor('editor.action.startFindReplaceAction') },
        goToSymbol: { icon: 'function', needs: 'editor' },
        goToLine: { icon: 'hash', needs: 'editor', label: 'Go to Line', key: 'Ctrl+G', run: inEditor('editor.action.gotoLine') },
        compile: { icon: 'gear-six-duo', needs: 'file', tone: 'build' },
        run: { icon: 'play-fill', needs: 'file', tone: 'run' },
        buildRun: { icon: 'gearPlay', needs: 'file', tone: 'run' },
        stop: { icon: 'x-circle-duo', needs: 'running', tone: 'stop' },
        debugStart: { icon: 'bug-beetle-duo', needs: 'debuggable', tone: 'debug', label: () => MENU_LABELS.debugstart() },
        debugStepOver: { icon: 'arrow-arc-right', needs: 'debugging', tone: 'info' },
        debugStepInto: { icon: 'arrow-line-down', needs: 'debugging', tone: 'info' },
        debugStepOut: { icon: 'arrow-line-up', needs: 'debugging', tone: 'info' },
        toggleBreakpoint: { icon: 'breakpoint', needs: 'editor', tone: 'stop' }
    };

    // ---- Pictures the icon set does not have, drawn on 20 x 20. A front one is cut out of the one behind
    // it (a mask), so that the two stay apart at this size.
    const at = (x, y, size) => `x="${x}" y="${y}" width="${size}" height="${size}"`;
    const use = (icon, tone, place) => `<use class="tone-${tone}" href="#i-${icon}" ${place}/>`;
    const square = (tone, x, y, size) => `<rect class="tone-${tone}" ${at(x, y, size)} rx="2"/>`;
    const draw = content => `<svg class="ico drawn" viewBox="0 0 20 20" aria-hidden="true">${content}</svg>`;
    const behind = (id, back, hole, front) => draw(`<mask id="tool-${id}"><rect ${at(-2, -2, 24)} fill="#fff"/>${hole}</mask><g mask="url(#tool-${id})">${back}</g>${front}`);
    const squares = [['stop', 1, 1], ['run', 10.8, 1], ['info', 1, 10.8], ['build', 10.8, 10.8]].map(([tone, x, y]) => square(tone, x, y, 8.2));
    const DRAWN = {
        saveAll: draw(use('floppy-disk-duo', 'own', at(-1.6, 4.6, 16.6)) + '<path d="M6 1.2h9.1a1 1 0 0 1 .7.3l3 3a1 1 0 0 1 .3.7V14a1 1 0 0 1-1 1h-.7V5.6L14.7 3H6a.9.9 0 0 1 0-1.8z"/>'),
        gearPlay: behind('gear-play', use('gear-six-duo', 'build', at(-1.4, -1.4, 17.4)), '<circle cx="15" cy="14.6" r="5.9" fill="#000"/>', use('play-fill', 'run', at(9.2, 8.8, 11.6))),
        squares: draw(squares.join('')),
        squaresWindow: behind('squares-window', squares.slice(0, 3).join(''), `<rect ${at(8.3, 8.3, 14)} rx="3.4" fill="#000"/>`, use('app-window-duo', 'run', at(8.3, 8.3, 12.6))),
        breakpoint: draw('<circle class="tone-own" cx="10" cy="10" r="8.6" opacity="0.22"/><circle class="tone-own" cx="10" cy="10" r="5.4"/>')
    };

    // Where an IDE is known by other pictures.
    const ART = {
        codeblocks: {},
        devcpp: { compile: 'squares', run: 'app-window-duo', buildRun: 'squaresWindow', debugStart: 'check-fat-duo', stop: 'x' }
    };

    // Besides the tools: the header's gaps, the line before the tools, and a bit to drag the window by.
    const SLACK = 40;

    let shown = 'off';
    let headerFree = false;      // nothing else is in the middle of the header
    let buttons = new Map();     // item id -> its button
    let watcher = null;

    function labelOf(id) {
        const { label } = ITEMS[id];
        return I18n.t(typeof label === 'function' ? label() : label || KEYBINDING_LABELS[id]);
    }

    function keyOf(id) {
        return ITEMS[id].key || getEffectiveKeybindings()[id] || '';
    }

    function makeButton(id) {
        const { icon, tone, run } = ITEMS[id];
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'icon-tool';
        button.dataset.tool = id;
        button.setAttribute('translate', 'no');
        if (tone) button.dataset.tone = tone;
        const art = ART[shown][id] || icon;
        button.innerHTML = DRAWN[art] || `<svg class="ico" aria-hidden="true"><use href="#i-${art}"/></svg>`;
        // The editor keeps the focus and its selection.
        button.addEventListener('mousedown', event => event.preventDefault());
        button.addEventListener('click', () => (run || ACTION_HANDLERS[id])());
        return button;
    }

    function build(set) {
        buttons = new Map();
        const groups = SETS[set].split(' | ').map(ids => {
            const group = document.createElement('div');
            group.className = 'icon-tools';
            for (const id of ids.split(' ')) {
                buttons.set(id, makeButton(id));
                group.append(buttons.get(id));
            }
            return group;
        });
        document.getElementById('icon-toolbar').replaceChildren(...groups);
        name();
    }

    /** Names and keys as they are now: the keyboard profile and the language may have changed. */
    function name() {
        for (const [id, button] of buttons) {
            const label = labelOf(id);
            const key = keyOf(id);
            button.setAttribute('aria-label', label);
            button.title = key ? `${label} (${key})` : label;
        }
    }

    /** Dims what cannot be used now. */
    function refresh() {
        if (shown === 'off') return;
        for (const [id, button] of buttons) {
            const { needs } = ITEMS[id];
            if (needs) button.disabled = !MENU_CONDITIONS[needs]();
        }
    }

    /** Moves the toolbar to where it fits. Runs after a layout and before the paint (watch), so nothing jumps. */
    function place() {
        const bar = document.getElementById('icon-toolbar');
        const header = document.querySelector('.header-bar');
        const inHeader = shown !== 'off' && headerFree && fits(bar, header);
        document.body.classList.toggle('toolbar-in-header', inHeader);
        if (inHeader === (bar.parentNode === header)) return;
        if (inHeader) header.querySelector('.header-right').before(bar);
        else header.after(bar);
        refreshEditorLayout();
    }

    /** The tools are as wide in either place, so the answer does not depend on where they are now. */
    function fits(bar, header) {
        const { paddingLeft, paddingRight } = getComputedStyle(header);
        const { firstElementChild: first, lastElementChild: last } = bar;
        const tools = last.offsetLeft + last.offsetWidth - first.offsetLeft;
        const ends = document.getElementById('island-nav').offsetWidth + header.querySelector('.header-right').offsetWidth;
        return ends + tools + SLACK <= header.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
    }

    /** Looks again whenever the header or what is at its ends changes size, and once now. */
    function watch() {
        watcher ||= new ResizeObserver(place);
        watcher.disconnect();
        if (shown === 'off' || !headerFree) return place();
        for (const selector of ['.header-bar', '#island-nav', '.header-right']) watcher.observe(document.querySelector(selector));
    }

    /** Shows the toolbar of a layout ('off': none); `free`: its header has room for it in the middle. */
    function sync(set, free) {
        const bar = document.getElementById('icon-toolbar');
        const moves = set !== shown || free !== headerFree;
        headerFree = free;
        if (set !== shown) {
            const first = !bar.childElementCount;
            shown = set;
            bar.hidden = set === 'off';
            if (set !== 'off') build(set);
            if (first && set !== 'off') {
                bar.addEventListener('pointerenter', name);
                I18n.onChange(name);
            }
        }
        if (moves) watch();
        refresh();
    }

    return { sync, refresh, SETS, ITEMS };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = IconToolbar; else window.IconToolbar = IconToolbar;
