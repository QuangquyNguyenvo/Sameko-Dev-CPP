/**
 * Keyboard profiles: the app's own shortcuts and the ones of other IDEs, as plain data (tested in
 * Node by test/unit/keymaps.js). shortcuts.js dispatches them, keybindings.js edits them.
 *
 * A profile lists only what differs from DEFAULT; '' means the profile leaves that action without a
 * key. Keys are written as normalizeKeyCombo() builds them: Ctrl+Shift+Alt+Key, 'Ctrl+K Ctrl+O' for
 * a chord. Sources: VS Code, Visual Studio and CLion's Windows defaults; the Code::Blocks wiki and
 * its 20.03 menus; Dev-C++'s action list (Source/main.dfm).
 */
const Keymaps = (() => {
    const DEFAULT = {
        compile: 'F9',
        buildRun: 'F11',
        run: 'F10',
        stop: 'Shift+F5',
        runAllTests: 'Ctrl+Shift+F11',
        nextTest: '',
        prevTest: '',
        getTests: '',
        debugStart: 'F5',
        debugContinue: '',
        debugStepOver: 'F10',
        debugStepInto: 'F11',
        debugStepOut: 'Shift+F11',
        toggleBreakpoint: '',
        save: 'Ctrl+S',
        saveAs: 'Ctrl+Shift+S',
        newFile: 'Ctrl+N',
        openFile: 'Ctrl+O',
        newTab: 'Ctrl+T',
        closeTab: 'Ctrl+W',
        nextTab: 'Ctrl+Tab',
        prevTab: 'Ctrl+Shift+Tab',
        toggleProblems: 'Ctrl+J',
        settings: 'Ctrl+,',
        toggleSplit: 'Ctrl+\\',
        formatCode: 'Ctrl+Shift+A',
        markdownPreview: 'Ctrl+Shift+V',
        toggleExplorer: 'Ctrl+E',
        findInFiles: 'Ctrl+Shift+F',
        goToDefinition: 'F12',
        findAllReferences: 'Shift+F12',
        quickFix: 'Ctrl+.',
        commentLine: 'Ctrl+/',
        deleteLine: 'Ctrl+Shift+K',
        selectNextOccurrence: 'Ctrl+D',
        selectAllOccurrences: 'Ctrl+Shift+L',
        moveLineUp: 'Alt+Up',
        moveLineDown: 'Alt+Down',
        copyLineUp: 'Shift+Alt+Up',
        copyLineDown: 'Shift+Alt+Down',
        uiZoomIn: 'Ctrl+=',
        uiZoomOut: 'Ctrl+-',
        uiZoomReset: 'Ctrl+0',
        submitToOJ: 'Ctrl+Alt+S',
        openFolder: 'Ctrl+K Ctrl+O',
        quickOpen: 'Ctrl+P',
        commandPalette: 'Ctrl+Shift+P',
        goToSymbol: 'Ctrl+Shift+O',
        renameSymbol: 'F2',
        reopenClosedTab: 'Ctrl+Shift+T',
        closeAllTabs: 'Ctrl+K Ctrl+W',
        toggleSidebar: 'Ctrl+B',
        toggleTerminal: 'Ctrl+`',
        newTerminal: 'Ctrl+Shift+`',
        nextTerminal: 'Ctrl+PageDown',
        prevTerminal: 'Ctrl+PageUp',
        toggleAllPanels: 'Ctrl+Shift+F12',
        toggleWordWrap: 'Alt+Z'
    };

    // Vim Mode: the Ctrl shortcuts Vim needs itself (Ctrl+D half page, Ctrl+O jump back, Ctrl+W
    // window, Ctrl+E scroll, Ctrl+T, Ctrl+J, Ctrl+K digraphs, Ctrl+B page up) move to Ctrl+Shift and
    // Ctrl+Alt so Vim receives them. Open File is Ctrl+Alt+O: Ctrl+Shift+O is Go to Symbol.
    const VIM = {
        openFile: 'Ctrl+Alt+O',
        newTab: 'Ctrl+Shift+T',
        closeTab: 'Ctrl+Shift+W',
        toggleProblems: 'Ctrl+Shift+J',
        toggleExplorer: 'Ctrl+Shift+E',
        selectNextOccurrence: 'Ctrl+Shift+D',
        openFolder: 'Ctrl+Alt+F',
        closeAllTabs: 'Ctrl+Alt+W',
        reopenClosedTab: 'Ctrl+Alt+T',
        toggleSidebar: 'Ctrl+Alt+B'
    };

    // What Vim itself answers to, to look up in Settings › Keybindings: [keys, what they do]. Most are
    // monaco-vim's; those that reach into the app are in vim-mode.js.
    const VIM_COMMANDS = {
        'Vim: moving': [
            ['h j k l', 'Left, down, up, right'],
            ['w b e', 'Next word, previous word, end of word'],
            ['0 ^ $', 'Start of the line, first character, end'],
            ['gg G 42G', 'First line, last line, line 42'],
            ['fx tx ; ,', 'To x in the line, before it, again, back'],
            ['%', 'Matching bracket'],
            ['{ }', 'Previous, next blank line'],
            ['H M L', 'Top, middle, bottom of the window'],
            ['Ctrl+D Ctrl+U', 'Half a page down, up'],
            ['Ctrl+F Ctrl+B', 'A page down, up'],
            ['zz zt zb', 'This line to the middle, top, bottom'],
            ['Ctrl+O Ctrl+I', 'Jump back, forward'],
            ['ma `a', 'Set mark a, go to it']
        ],
        'Vim: editing': [
            ['i a I A', 'Insert before, after, at the start, end of the line'],
            ['o O', 'New line below, above'],
            ['Esc Ctrl+[', 'Back to Normal mode'],
            ['x rx ~', 'Delete a character, replace it, switch its case'],
            ['d c y', 'Delete, change, copy a motion (dw, y$)'],
            ['dd cc yy', 'Delete, change, copy the line'],
            ['iw i( i" ip', 'Inside a word, brackets, quotes, paragraph (ciw)'],
            ['p P', 'Paste after, before'],
            ['u Ctrl+R', 'Undo, redo'],
            ['.', 'Repeat the last change'],
            ['>> << ==', 'Indent, outdent, align the line'],
            ['J', 'Join with the next line'],
            ['Ctrl+A Ctrl+X', 'Add, subtract one from a number'],
            ['gcc gc', 'Comment the line, the selection'],
            ['v V Ctrl+V', 'Select characters, lines, a block'],
            ['"ayy "ap', 'Copy the line to register a, paste it'],
            ['qa @a', 'Record macro a (q stops), play it']
        ],
        'Vim: searching and code': [
            ['/x ?x', 'Search forward, backward'],
            ['n N', 'Next, previous match'],
            ['* #', 'This word further down, up'],
            [':%s/a/b/g', 'Replace a with b in the whole file'],
            [':noh', 'Clear the search highlight'],
            ['gd gr', 'Go to definition, find references'],
            ['K', 'Information about the symbol'],
            [']d [d', 'Next, previous problem'],
            ['za zR zM', 'Toggle the fold, open all, close all'],
            [':make', 'Compile']
        ],
        'Vim: files and panes': [
            [':w :wa', 'Save the file, all files'],
            [':q :qa', 'Close the file, all files'],
            [':wq :x :wqa', 'Save and close the file, all files'],
            [':e name', 'Open a file of this folder; no name: Go to File'],
            [':tabnew', 'New File'],
            ['gt gT :bn :bp', 'Next, previous tab'],
            [':sp :vs', 'Split down, right; with a name: that file'],
            ['Ctrl+W s v', 'Split down, right'],
            ['Ctrl+W w', 'The other pane'],
            ['Ctrl+W h j k l', 'The pane on that side'],
            ['Ctrl+W c o', 'Close this pane, the other one'],
            ['Ctrl+W x =', 'Swap the panes, make them equal']
        ]
    };

    const PROFILES = {
        default: { name: 'Sameko', keys: {} },
        vscode: {
            name: 'VS Code',
            keys: {
                compile: 'Ctrl+Shift+B', buildRun: 'Ctrl+F5', run: 'Ctrl+Alt+N', toggleBreakpoint: 'F9',
                newTab: '', toggleExplorer: 'Ctrl+Shift+E', formatCode: 'Shift+Alt+F', toggleAllPanels: 'Ctrl+K Z'
            }
        },
        visualstudio: {
            name: 'Visual Studio',
            keys: {
                compile: 'Ctrl+Shift+B', buildRun: 'Ctrl+F5', run: '', toggleBreakpoint: 'F9',
                newTab: '', closeTab: 'Ctrl+F4', quickOpen: 'Ctrl+T', commandPalette: 'Ctrl+Q', goToSymbol: 'Alt+\\',
                formatCode: 'Ctrl+K Ctrl+D', commentLine: 'Ctrl+K Ctrl+C', copyLineDown: 'Ctrl+D', copyLineUp: '',
                deleteLine: 'Ctrl+Shift+L', selectAllOccurrences: '', selectNextOccurrence: 'Shift+Alt+>',
                toggleExplorer: 'Ctrl+Alt+L', toggleAllPanels: 'Shift+Alt+Enter'
            }
        },
        clion: {
            name: 'CLion',
            keys: {
                compile: 'Ctrl+F9', buildRun: 'Shift+F10', run: '', stop: 'Ctrl+F2',
                debugStart: 'Shift+F9', debugContinue: 'F9', debugStepOver: 'F8', debugStepInto: 'F7', debugStepOut: 'Shift+F8',
                toggleBreakpoint: 'Ctrl+F8',
                newFile: 'Alt+Insert', newTab: '', closeTab: 'Ctrl+F4', nextTab: 'Alt+Right', prevTab: 'Alt+Left',
                settings: 'Ctrl+Alt+S', submitToOJ: 'Ctrl+Alt+U', formatCode: 'Ctrl+Alt+L',
                goToDefinition: 'Ctrl+B', findAllReferences: 'Alt+F7', quickFix: 'Alt+Enter', renameSymbol: 'Shift+F6',
                quickOpen: 'Ctrl+Shift+N', commandPalette: 'Ctrl+Shift+A', goToSymbol: 'Ctrl+F12',
                deleteLine: 'Ctrl+Y', copyLineDown: 'Ctrl+D', copyLineUp: '', moveLineUp: 'Shift+Alt+Up', moveLineDown: 'Shift+Alt+Down',
                selectNextOccurrence: 'Alt+J', selectAllOccurrences: 'Ctrl+Shift+Alt+J',
                toggleExplorer: 'Alt+1', toggleSidebar: '', toggleProblems: 'Alt+6', toggleTerminal: 'Alt+F12'
            }
        },
        codeblocks: {
            name: 'Code::Blocks',
            keys: {
                compile: 'Ctrl+F9', buildRun: 'F9', run: 'Ctrl+F10', stop: 'Shift+F8',
                debugStart: 'F8', debugStepOver: 'F7', debugStepInto: 'Shift+F7', debugStepOut: 'Ctrl+Shift+F7', toggleBreakpoint: 'F5',
                newTab: '', closeAllTabs: 'Ctrl+Shift+W', commentLine: 'Ctrl+Shift+C', copyLineDown: 'Ctrl+D', copyLineUp: '',
                selectNextOccurrence: '', goToDefinition: 'Ctrl+.', quickFix: 'Alt+Enter', goToSymbol: 'Ctrl+Alt+G', quickOpen: 'Alt+G',
                renameSymbol: 'Alt+N', toggleProblems: 'F2', toggleExplorer: 'Shift+F2'
            }
        },
        devcpp: {
            name: 'Dev-C++',
            keys: {
                stop: 'F6', debugStepOver: 'F7', debugStepInto: 'F8', toggleBreakpoint: 'F4',
                newTab: '', closeAllTabs: 'Ctrl+Shift+W', copyLineDown: 'Ctrl+E', copyLineUp: '', deleteLine: 'Ctrl+D',
                selectNextOccurrence: '', moveLineUp: 'Ctrl+Shift+Up', moveLineDown: 'Ctrl+Shift+Down',
                goToSymbol: 'Ctrl+Shift+G', toggleExplorer: 'Ctrl+Shift+E', toggleAllPanels: 'Ctrl+F11'
            }
        }
    };

    // These keys do something only during a debug session, and then come before every other action:
    // F10 runs the program, and steps over a line while one is being debugged.
    const DEBUG_ONLY = ['debugContinue', 'debugStepOver', 'debugStepInto', 'debugStepOut'];

    const GROUPS = {
        'Build and run': ['compile', 'buildRun', 'run', 'stop', 'submitToOJ'],
        'Tests': ['runAllTests', 'nextTest', 'prevTest', 'getTests'],
        'Debugging': ['debugStart', 'debugContinue', 'debugStepOver', 'debugStepInto', 'debugStepOut', 'toggleBreakpoint'],
        'Files and tabs': ['newFile', 'openFile', 'openFolder', 'quickOpen', 'save', 'saveAs', 'newTab', 'closeTab', 'closeAllTabs', 'reopenClosedTab', 'nextTab', 'prevTab'],
        'Editing': ['formatCode', 'commentLine', 'deleteLine', 'moveLineUp', 'moveLineDown', 'copyLineUp', 'copyLineDown', 'selectNextOccurrence', 'selectAllOccurrences', 'renameSymbol', 'quickFix'],
        'Navigation': ['goToDefinition', 'findAllReferences', 'goToSymbol', 'findInFiles', 'commandPalette'],
        'Window': ['toggleExplorer', 'toggleSidebar', 'toggleProblems', 'toggleTerminal', 'newTerminal', 'nextTerminal', 'prevTerminal', 'toggleAllPanels', 'toggleSplit', 'toggleWordWrap', 'markdownPreview', 'settings', 'uiZoomIn', 'uiZoomOut', 'uiZoomReset']
    };

    /** A profile's own keys, complete. 'vim' is the profile of Vim Mode. */
    function keysOf(id) {
        return { ...DEFAULT, ...(id === 'vim' ? VIM : PROFILES[id]?.keys) };
    }

    /** Actions that share a key in the same situation: [[combo, [action, ...]], ...]. */
    function conflicts(keys) {
        const used = new Map();
        for (const [action, combo] of Object.entries(keys)) {
            if (!combo) continue;
            const key = (DEBUG_ONLY.includes(action) ? 'debug ' : '') + combo;
            used.set(key, [...(used.get(key) || []), action]);
        }
        return [...used].filter(([, actions]) => actions.length > 1).map(([key, actions]) => [key.replace('debug ', ''), actions]);
    }

    return { DEFAULT, VIM, VIM_COMMANDS, PROFILES, DEBUG_ONLY, GROUPS, keysOf, conflicts };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = Keymaps; else window.Keymaps = Keymaps;
