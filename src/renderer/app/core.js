/**
 * C++ IDE - Renderer Process
 * 
 * Main application logic for the C++ IDE including:
 * - Monaco Editor integration with syntax highlighting
 * - Tab management and split editor support
 * - Build system integration (compile, run, stop)
 * - Settings management and theme system
 * - Terminal and I/O panel handling
 * 
 * @author Project IDE Team
 * @license MIT
 */

// ============================================================================
// DEFAULT SETTINGS
// ============================================================================
const DEFAULT_SETTINGS = {
    codeCheck: CodeCheckRules.preset(),
    editor: {
        fontSize: 14,
        lineHeight: 0,      // times the font size; 0 is Monaco's own spacing (DEFAULT_LINE_HEIGHT)
        fontFamily: "'JetBrains Mono', monospace",
        tabSize: 4,
        indentWithTabs: false, // New/empty files indent with tabs; other files keep their detected style
        scrollBeyondLastLine: false,
        vimMode: false,     // Vim keybindings (vim-mode.js); switches to the Vim keyboard profile
        minimap: true,
        wordWrap: false,
        cursorBlinking: 'smooth',   // blink | smooth | phase | expand | solid (#88)
        cursorStyle: 'line',        // line | line-thin | block | block-outline | underline | underline-thin
        cursorSmoothCaret: false,   // animate the caret's movement
        multiCursorModifier: 'ctrlCmd',
        colorScheme: 'auto',
        autoSave: true,
        autoSaveDelay: 30,  // seconds
        liveCheck: false,  // Real-time syntax checking
        liveCheckDelay: 1000,  // milliseconds
        snippets: true,  // Enable snippet suggestions
        keywords: true,  // Enable keyword suggestions
        intellisense: true,  // Clangd-backed completions + hover
        argumentPlaceholders: false, // Fill a picked function's arguments with placeholders
        formatStyle: 'google',  // AStyle preset (app/services/formatter/styles.js)
        formatOnSave: false     // Format C/C++ files on Ctrl+S (not on auto-save)
    },
    compiler: {
        cppStandard: '',
        optimization: '',
        warnings: false,
        useLLD: true,
        singleFileMode: true,
        largeStack: true,   // a 256 MB stack, as judges give (buildCompileFlags; Linux: run-launcher.js)
        extraFlags: ''
    },
    execution: {
        parallelTests: true,   // batch tests run on a small worker pool
        expandAllTests: false, // show all test cases expanded at once in the TESTS panel
        timeLimitEnabled: false,
        timeLimitSeconds: 3,
        memoryLimitMB: 256,    // Run All Tests; a Competitive Companion problem brings its own
        compareMode: 'tokens', // 'tokens' like Codeforces' checkers, 'nocase' (YES = yes) or 'lines' (strict)
        stressTests: 1000,     // stress test (stress-test.js): tests per run, and its time budget
        stressSeconds: 60,
        clearTerminal: true,
        showTerminalOnRun: true, // off: Build & Run leaves the panels as they are
        autoSendInput: true,
        useExternalTerminal: false,
        panelFontSize: 13,
        noBuildCache: false,
        realtimeOutput: true
    },
    appearance: {
        theme: 'monokai',
        bgOpacity: 50,
        bgUrl: '',
        performanceMode: true,
        animatedBackground: true,  // play a theme's background video (only while the window has focus)
        cursorTrail: true,         // Neovide-style cursor trail (independent of performance mode)
        reduceMotion: false,       // no UI animation, background video or cursor animation (as the OS setting does)
        uiScale: 'auto',  // 'auto' or a percentage; applied by the main process as the page zoom
        language: 'en'    // interface language (renderer/i18n.js): 'en', 'vi', 'zh-CN'
    },
    startup: {
        behavior: 'restore-previous-session'
    },
    terminal: {
        colorScheme: 'ansi-16'
    },
    panels: {
        saved: []   // layouts the user named: [{ name, layout }]; `layout` (dock-model.js) is added once there is one
    },
    oj: {
        verified: false,
        importTarget: 'new-tab',   // 'new-tab' | 'current-tab'
        importMerge: 'replace',    // 'replace' | 'append' (only used when importTarget = 'current-tab')
        afterImport: 'keep-input'  // 'keep-input' (no test selected) | 'first-test' (#93)
    },
    localHistory: {
        enabled: true,
        maxVersions: 20,
        maxAgeDays: 7,
        maxFileSizeKB: 1024
    },
    template: {
        code: `#include<bits/stdc++.h>
using namespace std;

int main() {
    cout << "hello gaialime";
    return 0;
}`,
        cCode: `#include <stdio.h>

int main() {

    return 0;
}
`,
        newFileType: 'cpp'   // what Ctrl+N and the + button create (tabs.js newFile)
    },
    // The shortcuts are in renderer/keymaps.js; only what the user changed is stored, per profile.
    keymap: 'default',       // a profile of Keymaps.PROFILES; Vim Mode has its own
    keymaps: {},             // { <profile>: { <action>: combo } }
    keybindings: {},         // the same, for the Sameko profile
    keybindingsVim: {},      // and for Vim Mode
    snippets: [
        { trigger: 'hello', name: 'Hello World', content: '#include <iostream>\nusing namespace std;\n\nint main() {\n\tcout << "Hello World!";\n\treturn 0;\n}', lang: 'cpp' },
    ],
    // Triggers of built-in snippets (window.BUILTIN_SNIPPETS) the user hid in Settings › Snippets.
    hiddenSnippets: [],
    discord: {
        enabled: true
    },
    updates: {
        prerelease: false
    }
};

// ============================================================================
// APPLICATION STATE
// ============================================================================
const App = {
    editor: null,
    editor2: null,
    activeEditor: 1,
    isSplit: false,
    splitDirection: 'row',      // 'row': side by side, 'column': stacked
    splitRatio: 0.5,            // share of the first pane
    tabs: [],
    activeTabId: null,
    previousTabId: null,        // the tab the focus came from
    splitTabId: null,
    exePath: null,
    isRunning: false,
    ready: false,
    problems: [],
    tabDiagnostics: {},
    settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
    errorDecorations: [],
    problemsTabId: null,        // tab that App.problems were reported for
    runTimeout: null,
    runSeq: 0,                  // bumped by every run(); late timers check it
    ioByTab: {},
    isSettingValue: false
};

function createUntitledHistoryKey() {
    return 'untitled_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
}

function getPreferredTabId() {
    return App.activeEditor === 2 && App.splitTabId ? App.splitTabId : App.activeTabId;
}

function summarizeDiagnostics(diagnostics = []) {
    return diagnostics.reduce((summary, item) => {
        const severity = String(item?.severity || item?.type || 'info').toLowerCase();
        if (severity === 'error') summary.errors += 1;
        else if (severity === 'warning') summary.warnings += 1;
        else summary.info += 1;
        return summary;
    }, { errors: 0, warnings: 0, info: 0 });
}

function setTabDiagnostics(tabId, diagnostics = []) {
    if (!tabId) return;
    const summary = summarizeDiagnostics(diagnostics);
    if ((summary.errors + summary.warnings + summary.info) === 0) {
        delete App.tabDiagnostics[tabId];
    } else {
        App.tabDiagnostics[tabId] = summary;
    }
    renderTabs();
}

if (typeof window !== 'undefined') {
    window.App = App;

    Object.defineProperties(App, {
        currentFilePath: {
            get() {
                const activeId = App.activeEditor === 2 && App.splitTabId ? App.splitTabId : App.activeTabId;
                return App.tabs.find(t => t.id === activeId)?.path || null;
            }
        },
        renderTabs: {
            value: () => renderTabs()
        },
        updateTitle: {
            value: () => {}
        }
    });
}

const DEFAULT_CODE = `#include<bits/stdc++.h>
#define ll long long
using namespace std;
int main() {
    cout << "toi yeu gaialimi";
    return 0;
}
`;

// ============================================================================
// INITIALIZATION
// ============================================================================
document.addEventListener('DOMContentLoaded', () => {
    loadSettings();
    // Before anything else draws, so the first paint is already in the chosen language.
    I18n.setLanguage(App.settings.appearance.language);
    // Read the user's themes and backgrounds now, not after Monaco: until they are in, the
    // theme is painted without a background, then again with the right one.  The reads take
    // a few ms, so this normally finishes before the window is shown.
    if (typeof ThemeManager !== 'undefined') {
        ThemeManager.init()
            .catch((e) => console.error('[ThemeManager] Init failed:', e))
            .then(() => applyTheme(App.settings.appearance.theme));
    }
    applySettings();
    // Monaco is the heaviest part of startup (~0.6s of load + editor create).
    // Don't block first paint on it. It loads on demand the moment a file is
    // opened/created (ensureMonaco() inside setActive), with an idle-time
    // fallback so Monaco-embedding panels (settings template, snippets, theme
    // customizer, checkpoint preview) still work even if no file is opened.
    if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(() => ensureMonaco().catch(() => { }), { timeout: 1500 });
    } else {
        setTimeout(() => ensureMonaco().catch(() => { }), 800);
    }
    initHeader();
    initMenus();
    CodeCheckUI.init();
    initPanels();
    if (typeof IdeHours !== 'undefined') IdeHours.init();
    initShortcuts();
    initTabsScroll();
    initSettings();
    initTabDrag();
    initFileDrop();
    initCompetitiveCompanion();
    detectPortableVersion();
    validateCompilerOnStartup();
    updateUI();
    updateProblemSummaryUI();
    setLiveCheckUIState(App.settings.editor.liveCheck ? 'idle' : 'disabled');
    setStatus('Ready', 'ready');
    // The explorer reads its saved state over IPC; restore the session after it,
    // so reopened files can bring the explorer back as it was.
    const explorerReady = typeof FileExplorer !== 'undefined' ? FileExplorer.init() : null;
    Promise.resolve(explorerReady).catch((e) => console.error('[FileExplorer] init failed:', e)).then(initSessionPersistence);

    let resizeRequestId = null;
    window.addEventListener('resize', () => {
        if (resizeRequestId) return;
        resizeRequestId = requestAnimationFrame(() => {
            if (App.editor) App.editor.layout();
            if (App.editor2) App.editor2.layout();
            resizeRequestId = null;
        });
    });

    // Staggered Entrance Animation
    const header = document.querySelector('.header-bar');
    const main = document.querySelector('.content-wrapper');

    // Prepare for animation
    if (header) {
        header.style.opacity = '0';
        header.classList.add('animate-slide-up');
        // Reset after animation to avoid conflicts
        header.addEventListener('animationend', () => {
            header.style.opacity = '';
            header.classList.remove('animate-slide-up');
        }, { once: true });
    }

    if (main) {
        main.style.opacity = '0';
        // Small delay for main content
        setTimeout(() => {
            main.classList.add('animate-slide-up');
            main.addEventListener('animationend', () => {
                main.style.opacity = '';
                main.classList.remove('animate-slide-up');
            }, { once: true });
        }, 100);
    }
});

let __monacoLoadPromise = null;

// Load Monaco (the editor engine) on demand. Idempotent: repeated calls return
// the same promise, which resolves once the editor exists and App.ready is true.
function ensureMonaco() {
    if (!__monacoLoadPromise) {
        // A bundle that failed to load is tried again by the next call.
        __monacoLoadPromise = new Promise((resolve, reject) => initMonaco(resolve, reject))
            .catch((err) => { __monacoLoadPromise = null; throw err; });
    }
    return __monacoLoadPromise;
}

// ============================================================================
// TAB MODELS
// ============================================================================
// Every tab owns its own Monaco text model. Showing a tab attaches its model
// to the editor (setModel) instead of overwriting one shared model's text
// (setValue), which is what used to wipe the undo history on every tab switch.
// Markers and decorations now belong to the file they were made for, and the
// same tab shown in both split panes is one live document.

// The file's extension picks its language. C/C++ (and untitled tabs) get IntelliSense, live
// check, Build and Format; write-ups open as Markdown and test data (.inp .out .txt ...) as plain
// text. JSON stays plain text: Monaco's JSON mode needs a web worker this page does not set up.
const CPP_EXTENSIONS = new Set(['cpp', 'cc', 'cxx', 'c', 'h', 'hpp', 'hh', 'hxx', 'ipp', 'tpp', 'inl']);

/**
 * Plain text and test data: a line starting with "# " (or a lone "#") or "//" is a comment,
 * a line that is only "[...]" is a section header. "#" glued to more text ("#..#", "##.")
 * stays data, so grids and other test input are not mistaken for comments.
 */
let textLanguageRegistered = false;

function registerTextLanguage() {
    if (textLanguageRegistered || typeof monaco === 'undefined') return;
    textLanguageRegistered = true;
    monaco.languages.register({ id: 'sameko-text', aliases: ['Plain Text'] });
    monaco.languages.setMonarchTokensProvider('sameko-text', {
        tokenizer: {
            root: [
                [/^\s*(?:#(?:\s.*)?|\/\/.*)$/, 'comment'],
                [/^\s*\[[^\]]+\]\s*$/, 'keyword']
            ]
        }
    });
}

function fileExtension(name) {
    const base = String(name || '').split(/[/\x5c]/).pop();
    const dot = base.lastIndexOf('.');
    return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

/**
 * Languages other than C/C++ the app builds and runs, with a compiler or interpreter found on
 * the machine (app/services/compiler/toolchain/languages.js): extension -> [Monaco language id, name].
 * They get Build & Run, Run All Tests and the stress test; clangd, live check, Format and the
 * debugger stay C/C++ only (isCppTab).
 */
const OTHER_LANGUAGES = {
    py: ['python', 'Python'], java: ['java', 'Java'], kt: ['kotlin', 'Kotlin'], rs: ['rust', 'Rust'],
    go: ['go', 'Go'], pas: ['pascal', 'Pascal'], pp: ['pascal', 'Pascal'],
    js: ['javascript', 'JavaScript'], mjs: ['javascript', 'JavaScript'], cjs: ['javascript', 'JavaScript'],
};

/** Monaco language id for a file name or path. */
function languageForFile(name) {
    const ext = fileExtension(name);
    if (!ext || CPP_EXTENSIONS.has(ext)) return 'cpp';
    if (ext === 'md' || ext === 'markdown') return 'markdown';
    if (OTHER_LANGUAGES[ext]) return OTHER_LANGUAGES[ext][0];
    return 'sameko-text';
}

/** Whether C++ tooling (build, live check, format) applies to the tab. */
function isCppTab(tab) {
    return !tab || languageForFile(tab.path || tab.name) === 'cpp';
}

/**
 * Whether the tab can be built and run: C/C++ or another language, saved or not (an untitled tab
 * is built from a temp file with the extension of its name, untitled.py and so on).
 */
function isBuildableTab(tab) {
    if (!tab) return false;
    if (isCppTab(tab)) return true;
    return !!OTHER_LANGUAGES[fileExtension(tab.path || tab.name)];
}

/** "Python", "Rust"... for a tab of another language, else null. */
function otherLanguageName(tab) {
    const entry = tab && OTHER_LANGUAGES[fileExtension(tab.path || tab.name)];
    return entry ? entry[1] : null;
}

/** After a rename or Save As the extension may have changed. */
function syncTabLanguage(tab) {
    if (!tab?.model || tab.model.isDisposed()) return;
    registerTextLanguage();
    const language = languageForFile(tab.path || tab.name);
    if (tab.model.getLanguageId() !== language) {
        monaco.editor.setModelLanguage(tab.model, language);
        // C++ diagnostics do not apply to a write-up or to test data.
        if (language !== 'cpp') monaco.editor.setModelMarkers(tab.model, 'live-check', []);
    }
    for (const editor of [App.editor, App.editor2]) {
        if (editor?.getModel() === tab.model) applyFileTypeOptions(editor);
    }
}

/** A write-up (.md, .txt): it wraps long lines whatever Settings › Word Wrap says. */
function isProseTab(tab) {
    return !!tab && (languageForFile(tab.path || tab.name) === 'markdown' || fileExtension(tab.path || tab.name) === 'txt');
}

/**
 * Options that follow the file shown: write-ups wrap long lines unless Alt+Z unwrapped that one
 * (`tab.wordWrap`), and text files do not flag Vietnamese and other non-ASCII letters as
 * "ambiguous" or "invisible" characters.
 */
function applyFileTypeOptions(editor) {
    if (!editor) return;
    const tab = getTabForModel(editor.getModel());
    const language = tab ? languageForFile(tab.path || tab.name) : 'cpp';
    const text = language !== 'cpp';
    const wrap = isProseTab(tab) ? tab.wordWrap !== false : App.settings.editor.wordWrap;
    editor.updateOptions({
        wordWrap: wrap ? 'on' : 'off',
        unicodeHighlight: { ambiguousCharacters: !text, invisibleCharacters: !text }
    });
    if (typeof updateLanguageStatus === 'function') updateLanguageStatus();
}

/** The tab's model, created on first use. Requires Monaco to be loaded. */
function getTabModel(tab) {
    if (!tab.model || tab.model.isDisposed()) {
        registerTextLanguage();
        // Monaco's References view uses the model URI as the display name. A
        // tab-owned URI stays unique even if the file is renamed or saved as.
        const uri = monaco.Uri.from({
            scheme: 'sameko-tab',
            path: tab.path ? monaco.Uri.file(tab.path).path : '/' + tab.name,
            query: tab.id
        });
        tab.model = monaco.editor.createModel(tab.content || '', languageForFile(tab.path || tab.name), uri);
        bindTabContent(tab);
    }
    return tab.model;
}

/**
 * While a tab has a live model, tab.content is the model's text, built only
 * when something reads it. It used to be a copy refreshed on every keystroke
 * (the whole document, twice when both panes showed the file). Writes keep a
 * fallback copy that is used once the model is gone.
 */
function bindTabContent(tab) {
    const desc = Object.getOwnPropertyDescriptor(tab, 'content');
    if (desc && desc.get) return;
    let stored = tab.content;
    Object.defineProperty(tab, 'content', {
        configurable: true,
        enumerable: true,
        get() { return tab.model && !tab.model.isDisposed() ? tab.model.getValue() : stored; },
        set(value) { stored = value; }
    });
}

/** The tab a model belongs to (null for the placeholder/empty model). */
function getTabForModel(model) {
    if (!model) return null;
    return App.tabs.find(t => t.model === model) || null;
}

let clangdWarmupRequested = false;
let clangdWarmupTimer = null;
const CLANGD_WARMUP_DELAY = 200;

/** Let clangd open the C++ files on screen once tab switching pauses (cpp-suggestions.js). */
function scheduleClangdWarmup() {
    clearTimeout(clangdWarmupTimer);
    clangdWarmupTimer = setTimeout(() => {
        if (App.settings.editor.intellisense === false) return;
        for (const editor of [App.editor, App.isSplit ? App.editor2 : null]) {
            const tab = getTabForModel(editor?.getModel());
            if (tab && isCppTab(tab)) window.warmClangdDocument?.(tab.model, tab.path || tab.id).catch(() => { });
        }
    }, CLANGD_WARMUP_DELAY);
}

/** Attach a tab's model to an editor. */
function showTabInEditor(editor, tab) {
    if (!editor || !tab) return;
    const model = getTabModel(tab);
    if (editor.getModel() !== model) editor.setModel(model);
    applyFileTypeOptions(editor);

    if (!clangdWarmupRequested && isCppTab(tab) && window.electronAPI?.warmupClangd
        && (App.settings.editor.intellisense !== false || App.settings.editor.liveCheck)) {
        clangdWarmupRequested = true;
        window.electronAPI.warmupClangd(tab.path).catch(() => { clangdWarmupRequested = false; });
    }
    if (isCppTab(tab) && App.settings.editor.intellisense !== false) scheduleClangdWarmup();
}

/** Detach whatever is shown, leaving the editor on its empty placeholder model. */
function showEmptyModel(editor) {
    if (!editor) return;
    if (!editor.__emptyModel || editor.__emptyModel.isDisposed()) {
        editor.__emptyModel = monaco.editor.createModel('', 'cpp');
    }
    if (editor.getModel() !== editor.__emptyModel) editor.setModel(editor.__emptyModel);
}

/**
 * Replace a tab's whole text from outside the editor (reload from disk,
 * imported template…). Goes through the model when there is one so every
 * editor showing the tab updates; never marks the file as "edited".
 */
function setTabText(tab, text) {
    tab.content = text;
    if (tab.model && !tab.model.isDisposed()) {
        App.isSettingValue = true;
        try { tab.model.setValue(text); } finally { App.isSettingValue = false; }
    }
}

/** Free a closed tab's model, detaching it from any editor first. */
function disposeTabModel(tab) {
    const model = tab.model;
    if (!model) return;
    if (!model.isDisposed()) tab.content = model.getValue(); // keep the last text
    tab.model = null;
    if (App.editor && App.editor.getModel() === model) showEmptyModel(App.editor);
    if (App.editor2 && App.editor2.getModel() === model) showEmptyModel(App.editor2);
    if (!model.isDisposed()) model.dispose();
}

/** Editor-owned decorations live on a model: clear ours before another model is attached. */
function clearEditorDecorationsBeforeSwitch() {
    if (window.Debugger && typeof window.Debugger.onFileHidden === 'function') {
        try { window.Debugger.onFileHidden(); } catch (_) { }
    }
}

// Push the active tab's content into the editor once Monaco is ready. Covers the
// case where tabs were opened/restored before the (deferred) editor finished
// loading — replacing the old fragile "wait 300ms and hope Monaco is ready"
// assumption in initSessionPersistence with an explicit, timing-independent sync.
function syncEditorToActiveTab() {
    if (!App.editor || !App.ready || !App.activeTabId) return;
    const tab = App.tabs.find(t => t.id === App.activeTabId);
    if (!tab) return;
    showTabInEditor(App.editor, tab);
    if (tab.viewState) {
        App.editor.restoreViewState(tab.viewState);
    } else {
        App.editor.setPosition({ lineNumber: 1, column: 1 });
    }
}

/**
 * Load the Monaco bundle once, then set up, in this order: the C++ tokenizer, the themes, the
 * main editor (App.editor), the saved theme, pane focus, Ctrl+wheel zoom and the C++ language
 * providers. onReady runs when the editor is usable; onLoadError when the bundle failed to load.
 */
function initMonaco(onReady, onLoadError) {
    // The Monaco bundle (scripts/build-monaco.js) sets window.monaco when it runs.
    loadScript('vendor/monaco/editor.js', { module: true }).then(async function setUpMonaco() {
        registerCppTokenizer(monaco);
        await initThemesForMonaco();

        // Global state the rest of the app checks: App.editor is the main pane, App.ready says
        // Monaco is up.
        App.editor = createEditor('editor-container');
        remeasureEditorFontsWhenLoaded();
        App.ready = true;

        // Bring up the debugger UI now that Monaco + the main editor exist.
        if (window.Debugger) { try { window.Debugger.init(); } catch (e) { console.error('[Debugger] init failed:', e); } }

        // If a tab was already active before Monaco finished loading (session
        // restore, or the user opened a file during the deferred load), show it.
        syncEditorToActiveTab();
        CodeCheck.init();

        await migrateLegacyThemeBackgrounds();
        applySavedTheme(App.settings.appearance.theme);
        focusMainPaneOnMouseDown(document.getElementById('editor-container'));
        initCtrlWheelZoom();
        registerEditorLanguageProviders(monaco);

        if (typeof onReady === 'function') onReady();
    }, (err) => {
        console.error('[Monaco] failed to load the editor:', err);
        if (typeof onLoadError === 'function') onLoadError(err);
    }).catch((err) => console.error('[Monaco] editor setup failed:', err));
}

/** Register the enhanced C++ tokenizer, with escape sequence highlighting. */
function registerCppTokenizer(monaco) {
    monaco.languages.setMonarchTokensProvider('cpp', {
        defaultToken: '',
        tokenPostfix: '.cpp',
        keywords: [
            'abstract', 'alignas', 'alignof', 'and', 'and_eq', 'asm',
            'bitand', 'bitor', 'break', 'case', 'catch', 'class',
            'co_await', 'co_return',
            'co_yield', 'compl', 'concept', 'const', 'const_cast', 'consteval',
            'constexpr', 'constinit', 'continue', 'decltype', 'default', 'delete',
            'do', 'dynamic_cast', 'else', 'enum', 'explicit', 'export',
            'extern', 'false', 'final', 'for', 'friend', 'goto', 'if',
            'import', 'inline', 'module', 'mutable', 'namespace',
            'new', 'noexcept', 'not', 'not_eq', 'nullptr', 'operator', 'or',
            'or_eq', 'override', 'private', 'protected', 'public', 'register',
            'reinterpret_cast', 'requires', 'return', 'signed', 'sizeof',
            'static', 'static_assert', 'static_cast', 'struct', 'switch',
            'template', 'this', 'thread_local', 'throw', 'true', 'try', 'typedef',
            'typeid', 'typename', 'union', 'unsigned', 'using', 'virtual',
            'volatile', 'while', 'xor', 'xor_eq'
        ],
        typeKeywords: [
            'auto', 'bool', 'char', 'char8_t', 'char16_t', 'char32_t',
            'double', 'float', 'int', 'long', 'short',
            'void', 'wchar_t',
            'size_t', 'ptrdiff_t', 'int8_t', 'int16_t', 'int32_t', 'int64_t',
            'uint8_t', 'uint16_t', 'uint32_t', 'uint64_t',
            '__int128', '__int128_t', '__uint128_t'
        ],
        builtins: [
            'cout', 'cin', 'endl', 'cerr', 'clog',
            'printf', 'scanf', 'puts', 'getchar', 'putchar',
            'malloc', 'calloc', 'realloc', 'free',
            'memset', 'memcpy', 'memmove', 'memcmp',
            'strlen', 'strcmp', 'strcpy', 'strcat',
            'sort', 'reverse', 'swap', 'min', 'max',
            'abs', 'pow', 'sqrt', 'log', 'ceil', 'floor',
            'gcd', 'lcm', 'lower_bound', 'upper_bound',
            'next_permutation', 'prev_permutation',
            'accumulate', 'count', 'find', 'fill',
            'push_back', 'pop_back', 'push_front', 'pop_front',
            'begin', 'end', 'size', 'empty', 'clear',
            'insert', 'erase', 'front', 'back',
            'first', 'second', 'make_pair', 'make_tuple',
            'stoi', 'stol', 'stoll', 'stof', 'stod',
            'to_string', 'getline', 'substr'
        ],
        // A '/' that starts a comment is not an operator (`i++// note`).
        symbols: /(?:[=><!~?:&|+\-*\^%]|\/(?![\/*]))+/,
        escapes: /\\(?:[abfnrtv\\"'0?]|x[0-9A-Fa-f]{1,4}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}|[0-7]{1,3})/,
        tokenizer: {
            root: [
                // Preprocessor: #include <header> with highlighted path
                [/(^\s*#\s*include\s*)(<)([^>]*)(>)/, ['keyword', 'keyword', 'string.include', 'keyword']],
                // Preprocessor: #include "header" (string part handled by string rules below)
                [/^\s*#\s*include/, 'keyword'],
                // Preprocessor directives
                [/^\s*#\s*\w+/, 'keyword'],
                // Raw strings R"(...)" / R"x(...)x" (may span lines), and encoding prefixes
                [/(?:u8|[uUL])?R"([^()\\\s"]{0,16})\(/, { token: 'string', next: '@raw.$1' }],
                [/(?:u8|[uUL])(?=["'])/, 'string'],
                // Identifiers and keywords
                [/[a-zA-Z_]\w*(?=\s*\()/, {
                    cases: {
                        '@keywords': 'keyword',
                        '@typeKeywords': 'type',
                        '@builtins': 'function',
                        '@default': 'function'
                    }
                }],
                [/[a-zA-Z_]\w*/, {
                    cases: {
                        '@keywords': 'keyword',
                        '@typeKeywords': 'type',
                        '@builtins': 'variable.predefined',
                        '@default': 'identifier'
                    }
                }],
                // Whitespace
                { include: '@whitespace' },
                // Delimiters and operators
                [/[{}()\[\]]/, '@brackets'],
                [/[<>](?!@symbols)/, '@brackets'],
                // One operator at a time, longest first: a greedy run of symbols left
                // `x=-1` and `a==-b` uncolored.
                [/<=>|<<=|>>=|\.\.\.|->|::|&&|\|\||\+\+|--|[<>=!]=|[+\-*\/%&|^]=|<<|>>|[=<>!~?:&|+\-*\/^%]/, 'operator'],
                // Numbers
                // Floats: 1.5, .5, 1., 1e5, 2.5e-3f; ' is a C++14 digit separator (1'000'000)
                [/(?:\d(?:'?\d)*\.(?:\d(?:'?\d)*)?|\.\d(?:'?\d)*)(?:[eE][\-+]?\d+)?[fFlL]?/, 'number.float'],
                [/\d(?:'?\d)*[eE][\-+]?\d+[fFlL]?/, 'number.float'],
                [/0[xX][0-9a-fA-F](?:'?[0-9a-fA-F])*[uUlLzZ]*/, 'number.hex'],
                [/0[bB][01](?:'?[01])*[uUlLzZ]*/, 'number.binary'],
                [/0[0-7](?:'?[0-7])*[uUlLzZ]*/, 'number.octal'],
                [/\d(?:'?\d)*[uUlLzZ]*/, 'number'],
                // Delimiter
                [/[;,.]/, 'delimiter'],
                // Strings with escape sequences
                [/"([^"\\]|\\.)*$/, 'string.invalid'], // non-terminated string
                [/"/, 'string', '@string_double'],
                // Characters with escape sequences; an unclosed one ends with its line
                [/'([^'\\]|\\.)*$/, 'string.invalid'],
                [/'[^\\']'/, 'string'],
                [/'/, 'string', '@string_single'],
            ],
            whitespace: [
                [/[ \t\r\n]+/, ''],
                [/\/\*/, 'comment', '@comment'],
                [/\/\/.*$/, 'comment'],
            ],
            comment: [
                [/[^\/*]+/, 'comment'],
                [/\*\//, 'comment', '@pop'],
                [/[\/*]/, 'comment']
            ],
            string_double: [
                [/@escapes/, 'string.escape'],
                [/\\./, 'string.escape.invalid'],
                [/[^\\"]+/, 'string'],
                [/"/, 'string', '@pop']
            ],
            string_single: [
                [/@escapes/, 'string.escape'],
                [/\\./, 'string.escape.invalid'],
                [/[^\\']+/, 'string'],
                [/'/, 'string', '@pop']
            ],
            // Ends only at `)delim"` with the delimiter it was opened with ($S2).
            raw: [
                [/\)([^()\\\s"]{0,16})"/, { cases: { '$1==$S2': { token: 'string', next: '@pop' }, '@default': 'string' } }],
                [/[^)]+/, 'string'],
                [/\)/, 'string']
            ]
        }
    });
}

/** Theme Manager and Theme Marketplace, before the first editor is created. */
async function initThemesForMonaco() {
    // ThemeManager started loading at page load; themes registered before Monaco
    // existed still need their Monaco definitions.
    if (typeof ThemeManager !== 'undefined') {
        try {
            await ThemeManager.init();
        } catch (e) {
            console.error('[ThemeManager] Init failed:', e);
        }
        ThemeManager.defineMonacoThemes();
    }

    // Move background images an older version stored inline in
    // localStorage out to files (frees the storage quota).
    if (typeof ThemeManager !== 'undefined' && ThemeManager.migrateStoredAssets) {
        ThemeManager.migrateStoredAssets().catch(() => { });
    }

    // Initialize ThemeMarketplace
    if (typeof ThemeMarketplace !== 'undefined') {
        try {
            await ThemeMarketplace.init();
        } catch (e) {
            console.error('[ThemeMarketplace] Init failed:', e);
        }
    }
}

/**
 * Copies backgrounds that older versions kept in settings.json (perTheme[id].bgUrl) into the saved
 * backgrounds of builtin themes (state/themes.json), before the first theme is applied. The old
 * value is left in place.
 */
async function migrateLegacyThemeBackgrounds() {
    if (typeof ThemeManager !== 'undefined'
        && typeof ThemeManager._migratePerThemeBackgrounds === 'function') {
        try { await ThemeManager._migratePerThemeBackgrounds(); }
        catch (e) { console.warn('[ThemeManager] bg migration failed:', e); }
    }
}

/** Apply saved theme */
function applySavedTheme(themeId) {
    if (typeof applyTheme === 'function') {
        applyTheme(themeId);
    } else if (typeof ThemeManager !== 'undefined') {
        try {
            ThemeManager.setTheme(themeId);
        } catch (e) {
            console.error('[ThemeManager] setTheme failed:', e);
        }
    }
}

/** A click in the main editor makes pane 1 the focused pane. */
function focusMainPaneOnMouseDown(container) {
    container.addEventListener('mousedown', () => {
        // Rebuilding every tab on each click in the editor was pure waste;
        // the tab strip only changes when focus moves between panes.
        if (App.activeEditor === 1) return;
        focusEditorPane(1);
    });
}

/** IntelliSense, the C++ language tools (clangd) and snippet completions. */
function registerEditorLanguageProviders(monaco) {
    if (typeof registerCppIntellisense === 'function') {
        registerCppIntellisense(monaco);
    }
    CppLanguageTools.register(monaco);
    if (typeof registerSnippetCompletions === 'function') registerSnippetCompletions(monaco);
}

/** Wheel travel that makes one zoom step on a touchpad; a mouse wheel notch is always one step. */
const ZOOM_STEP_DELTA = 10;
const WHEEL_NOTCH_DELTA = 50;

function initCtrlWheelZoom() {
    // A touchpad pinch arrives as dozens of small ctrl+wheel events: they add up to steps, and the
    // editors are laid out once per frame instead of once per event. (#119)
    let travel = 0;
    let travelTarget = null;
    let travelAt = 0;
    const zoomSteps = (e, target) => {
        if (!e.deltaY) return 0;
        if (e.deltaMode !== 0 || Math.abs(e.deltaY) >= WHEEL_NOTCH_DELTA) {
            travel = 0;
            return e.deltaY > 0 ? -1 : 1;
        }
        if (target !== travelTarget || e.timeStamp - travelAt > 300 || travel * e.deltaY < 0) travel = 0;
        travelTarget = target;
        travelAt = e.timeStamp;
        travel += e.deltaY;
        const steps = Math.trunc(travel / ZOOM_STEP_DELTA);
        travel -= steps * ZOOM_STEP_DELTA;
        return -steps;
    };

    let editorFrame = 0;
    const applyEditorZoom = () => {
        editorFrame = 0;
        const fontSize = App.settings.editor.fontSize;
        if (App.editor) App.editor.updateOptions({ fontSize });
        if (App.editor2) App.editor2.updateOptions({ fontSize });
    };
    let panelFrame = 0;
    const applyPanelZoom = () => {
        panelFrame = 0;
        const size = App.settings.execution.panelFontSize;
        document.documentElement.style.setProperty('--panel-font-size', size + 'px');
        if (window.TerminalManager) TerminalManager.setFontSize(size);
        if (!App.settings.terminal?.fontSize && window.ShellTerminal?.setFontSize) ShellTerminal.setFontSize(size);
        // Update settings slider if visible
        const slider = document.getElementById('set-panelFontSize');
        const valSpan = document.getElementById('val-panelFontSize');
        if (slider) slider.value = size;
        if (valSpan) valSpan.textContent = size + 'px';
    };

    window.addEventListener('wheel', e => {
        if (!e.ctrlKey) return;

        const editorContainer = e.target.closest('#editor-container, #editor-container-2');
        const panelContainer = e.target.closest('.terminal-body, .terminal-input, .panel-textarea, .diff-display, #expected-diff, .io-section, .terminal-section');

        if (!editorContainer && !panelContainer) return;

        e.preventDefault();
        e.stopPropagation();

        const delta = zoomSteps(e, editorContainer ? 'editor' : 'panel');
        if (!delta) return;

        if (editorContainer) {
            // Zoom editor font size
            const currentSize = App.settings.editor.fontSize;
            const newSize = Math.min(40, Math.max(8, currentSize + delta));
            if (newSize !== currentSize) {
                App.settings.editor.fontSize = newSize;
                editorFrame ||= requestAnimationFrame(applyEditorZoom);
                saveSettingsSoon();
            }
        } else if (panelContainer) {
            // Zoom panel font size (terminal, I/O panels)
            const currentSize = App.settings.execution.panelFontSize || 13;
            const newSize = Math.min(30, Math.max(8, currentSize + delta));
            if (newSize !== currentSize) {
                App.settings.execution.panelFontSize = newSize;
                panelFrame ||= requestAnimationFrame(applyPanelZoom);
                saveSettingsSoon();
            }
        }
    }, { passive: false, capture: true });
}

// ============================================================================
// MONACO EDITOR THEMES
// ============================================================================


// Windows and macOS file systems ignore case (a.cpp and A.cpp are one file); Linux does not.
const PATHS_IGNORE_CASE = !/linux/i.test(navigator.platform || '');

/** A path in the form used to compare two paths: forward slashes, case folded where the OS ignores case. */
function pathKey(p) {
    const s = String(p || '').replace(/\\/g, '/');
    return PATHS_IGNORE_CASE ? s.toLowerCase() : s;
}

function resolveMultiCursorModifier() {
    const configured = App.settings?.editor?.multiCursorModifier;
    if (configured === 'alt' || configured === 'ctrlCmd') return configured;
    return navigator.platform?.toLowerCase().includes('mac') ? 'alt' : 'ctrlCmd';
}

/**
 * Monaco's `suggest.showX` flags filter by item KIND, and any kind not listed
 * here defaults to *shown*. The old list covered a dozen kinds but not the ones
 * clangd hands back most often — Field, Struct, Enum, EnumMember, Constructor,
 * Constant, Interface — so turning "Intellisense (Code Suggestions)" off still
 * left a popup full of clangd results. Enumerate every kind Monaco knows about
 * so the switch covers the whole widget.
 *
 * These flags are only the display filter; the provider in
 * `features/suggestions/cpp-suggestions.js` also has to stop asking clangd, or
 * we would pay for an LSP round-trip per keystroke just to throw it away.
 * @returns {object}
 */
function buildSuggestOptions() {
    const smart = App.settings.editor.intellisense !== false;
    // "Keyword Suggestions" narrows the identifier-ish kinds further.
    const keywords = smart && App.settings.editor.keywords !== false;
    const snippets = App.settings.editor.snippets !== false;

    return {
        showKeywords: keywords,
        showClasses: keywords,
        showFunctions: keywords,
        showSnippets: snippets,
        showWords: smart,
        showVariables: smart,
        showValues: smart,
        showMethods: smart,
        showProperties: smart,
        showModules: smart,
        showOperators: smart,
        showTypeParameters: smart,
        showFields: smart,
        showStructs: smart,
        showEnums: smart,
        showEnumMembers: smart,
        showConstants: smart,
        showConstructors: smart,
        showInterfaces: smart,
        showEvents: smart,
        showUnits: smart,
        showColors: smart,
        showUsers: smart,
        showIssues: smart,
        showDeprecated: smart,
        showFiles: smart,          // the header list inside `#include <`
        showIcons: true,
        showReferences: false,
        showFolders: false,
        showStatusBar: false,
        preview: true,
        insertMode: 'insert'
    };
}

/**
 * Quick suggestions are what makes the widget appear while typing. Only IntelliSense opens it:
 * with it off nothing pops up, and snippets still come with their trigger + Tab or with
 * Ctrl+Space (Settings › Editor tooltip).
 * @returns {object}
 */
function buildQuickSuggestions() {
    const on = App.settings.editor.intellisense !== false;
    return { other: on, comments: false, strings: on };
}

/** Space above the first line of code: less under a compact title bar (Layouts › Customize, #89). */
function editorTopPadding() {
    return document.body.dataset.dockHeader === 'compact' ? 4 : 12;
}

const CURSOR_BLINKING = ['blink', 'smooth', 'phase', 'expand', 'solid'];
const CURSOR_STYLES = ['line', 'line-thin', 'block', 'block-outline', 'underline', 'underline-thin'];

/**
 * Settings › Editor › Cursor for the code editors. Vim Mode sets its own cursor per mode, so it
 * gets only the caret animation. The blink is the user's in every mode: Monaco animates one thin
 * layer for ten seconds after the cursor moves, then stops, which Performance Mode has no need to cut.
 */
function cursorOptions() {
    const ed = App.settings.editor;
    const still = App.settings.appearance.performanceMode || App.settings.appearance.reduceMotion;
    const opts = { cursorSmoothCaretAnimation: ed.cursorSmoothCaret && !still ? 'on' : 'off' };
    if (typeof isVimModeOn === 'function' && isVimModeOn()) return opts;
    opts.cursorBlinking = CURSOR_BLINKING.includes(ed.cursorBlinking) ? ed.cursorBlinking : 'smooth';
    opts.cursorStyle = CURSOR_STYLES.includes(ed.cursorStyle) ? ed.cursorStyle : 'line';
    return opts;
}

/** What the suggestion switches of Settings mean for an editor: every one that takes code has these. */
function suggestionOptions() {
    const on = App.settings.editor.intellisense !== false;
    return {
        quickSuggestions: buildQuickSuggestions(),
        suggestOnTriggerCharacters: on,
        tabCompletion: 'on',
        wordBasedSuggestions: 'off',
        parameterHints: { enabled: on },
        suggest: buildSuggestOptions()
    };
}

// Monaco labels the find widget's buttons (Match Case, Find in Selection, Close…) with its own
// hover, placed above the button inside the editor. The editor card clips it, and at the right
// edge the Close label wrapped onto the Close button and took the click, so the widget could
// not be closed with the mouse (#71). These buttons get the browser's tooltip instead: it is
// drawn outside the page, so it is never clipped and never covers what it describes. The
// capture listener on the document runs before Monaco's own mouseover handler on the button.
document.addEventListener('mouseover', (e) => {
    const button = e.target instanceof Element
        && e.target.closest('.find-widget .button, .find-widget .monaco-custom-toggle');
    if (!button) return;
    if (!button.title) {
        const label = button.getAttribute('aria-label');
        if (label) button.title = label;
    }
    e.stopPropagation();
}, true);

/**
 * Where Monaco's suggestions and hovers go, and in the box around it its menus (POPUPS in
 * build-monaco.js): over the panels, which cover the editor's own element and what hangs out of it.
 */
function editorPopupLayer() {
    let layer = document.getElementById('editor-popups');
    if (!layer) {
        layer = Object.assign(document.createElement('div'), { id: 'editor-popups', className: 'monaco-editor' });
        layer.append(document.createElement('div'));
        document.body.append(layer);
        // Monaco listens for keys inside the editor's own element only, and the rename box is here.
        layer.addEventListener('keydown', (e) => {
            const command = { Enter: 'acceptRenameInput', Escape: 'cancelRenameInput' }[e.key];
            if (!command || e.isComposing || !e.target.closest('.rename-box')) return;
            e.preventDefault();
            e.stopPropagation();
            (App.activeEditor === 2 && App.editor2 ? App.editor2 : App.editor).trigger('keyboard', command, null);
        });
    }
    return layer.firstElementChild;
}

/**
 * Monaco measures the font once, when an editor is created or its font changes. The editor fonts
 * are `font-display: swap` and load later (each unicode-range part on first use), so it measured
 * the fallback font: JetBrains Mono 14px is 8.4px wide, the fallback 7.7px, and word wrap broke
 * lines about 9% too late, a word or two past the edge. Measure again whenever a font arrives.
 */
function remeasureEditorFontsWhenLoaded() {
    if (!document.fonts) return;
    let pending = 0;
    const remeasure = () => {
        cancelAnimationFrame(pending);
        pending = requestAnimationFrame(() => monaco.editor.remeasureFonts());
    };
    document.fonts.addEventListener('loadingdone', remeasure);
    document.fonts.ready.then(remeasure);
    // Ask for the editor font now instead of when some text first draws in it.
    const family = App.settings.editor.fontFamily || '';
    document.fonts.load(`${App.settings.editor.fontSize || 14}px ${family}`).then(remeasure, () => { });
}

/**
 * Make one code editor in the element with id `containerId` (the main pane, or the split pane
 * from split.js) and wire it to the app. Returns the editor; the caller stores it in App.
 * The listeners are registered in this order on purpose: Monaco calls them in that order.
 */
function createEditor(containerId) {
    const editor = monaco.editor.create(document.getElementById(containerId), editorCreateOptions(App.settings));

    showCursorPositionInStatus(editor);
    followIndentStatus(editor);
    trackTabEdits(editor);
    addControlStatementIndent(editor);

    // No editor.addCommand() shortcuts here on purpose. Monaco swallowed those
    // keys before the app's shortcut table (initShortcuts) could see them, so
    // inside the editor F10/F11 always meant Run/Build even mid-debug (instead
    // of Step Over/Into), Shift+F5 stopped the wrong thing, and keybindings
    // changed in Settings had no effect. initShortcuts() now listens in the
    // capture phase and is the single place that maps keys to actions.

    // Monaco disposes a model it created itself as soon as another one is
    // attached, which would leave the editor with NO model once the last tab
    // closes. Give it an explicit placeholder model that we own instead.
    showEmptyModel(editor);

    // Prevent accidental drops into editor (from dragging panels/UI elements)
    blockInternalUiDrops(document.getElementById(containerId));

    if (window.MarkdownPreview) MarkdownPreview.attach(editor);

    enableNeovideCursorTrail(editor);
    applyVimMode(editor);

    addEditorActions(editor);

    return editor;
}

/** The options every code editor is created with, from Settings. */
function editorCreateOptions(settings) {
    return {
        overflowWidgetsDomNode: editorPopupLayer(),
        fixedOverflowWidgets: true,
        value: '',
        language: 'cpp',
        theme: settings.appearance.theme || 'kawaii-dark',
        fontSize: settings.editor.fontSize,
        lineHeight: settings.editor.lineHeight || 0,
        fontFamily: settings.editor.fontFamily,
        fontLigatures: true,
        wordWrap: settings.editor.wordWrap ? 'on' : 'off',
        multiCursorModifier: resolveMultiCursorModifier(),
        scrollBeyondLastLine: !!settings.editor.scrollBeyondLastLine,
        automaticLayout: true,
        // Model options: Monaco's model service applies these to every model and detects each
        // file's own indentation (tabs or N spaces) when it is created; these are the fallback.
        tabSize: settings.editor.tabSize,
        insertSpaces: !settings.editor.indentWithTabs,
        detectIndentation: true,
        emptySelectionClipboard: false,
        ...cursorOptions(),
        smoothScrolling: false,
        bracketPairColorization: { enabled: !settings.appearance.performanceMode },
        // Monaco defaults this to false, which silently collapses the glyph margin
        // to 0px — every `glyphMarginClassName` decoration (debugger breakpoint
        // dots, the paused-line arrow, compiler error glyphs) was being drawn into
        // a strip with no width. Breakpoints only ever showed as a tinted line.
        glyphMargin: true,
        padding: { top: editorTopPadding() },
        // Editor zoom is handled solely by initCtrlWheelZoom + fontSize. Monaco's
        // built-in mouseWheelZoom applies a separate global zoom that re-applies on
        // relayout (e.g. dragging a panel divider), shrinking only the editor. (#36)
        mouseWheelZoom: false,

        overviewRulerBorder: false,
        overviewRulerLanes: 0,
        hideCursorInOverviewRuler: true,
        scrollbar: {

            vertical: 'auto',
            horizontal: 'auto',
            verticalScrollbarSize: 14,
            horizontalScrollbarSize: 14,
            arrowSize: 0,
            useShadows: false,

            verticalSliderSize: 14,
            horizontalSliderSize: 14
        },

        minimap: {
            enabled: settings.editor.minimap && !settings.appearance.performanceMode,
            showSlider: 'always',
            renderCharacters: !settings.appearance.performanceMode,
            scale: 1
        },

        ...suggestionOptions(),
        // 'smart': Enter takes a suggestion only when it changes the text. clangd's late answer for
        // `#include <bits/stdc++.h` is `stdc++.h>`; with 'on', typing the `>` yourself and pressing
        // Enter "accepted" the identical text and the new line was lost.
        acceptSuggestionOnEnter: 'smart',
        snippetSuggestions: 'top',
        suggestSelection: 'first',
        suggestFontSize: 13.5,
        suggestLineHeight: 26
    };
}

/** Status bar "Ln X, Col Y", and the cursor line in Discord presence. */
function showCursorPositionInStatus(editor) {
    editor.onDidChangeCursorPosition(e => {
        document.getElementById('cursor-pos').textContent = `Ln ${e.position.lineNumber}, Col ${e.position.column}`;
        scheduleDiscordCursorUpdate(e.position.lineNumber, e.position.column);
    });
}

/** Status bar "Spaces: 4" / "Tab Size: 4" follows the focused editor's model. */
function followIndentStatus(editor) {
    editor.onDidChangeModelOptions(() => updateIndentStatus());
    editor.onDidChangeModel(() => updateIndentStatus());
    editor.onDidFocusEditorText(() => updateIndentStatus());
}

/** Edits in this editor mark its tab modified and schedule save, backup and live check. */
function trackTabEdits(editor) {
    editor.onDidChangeModelContent(() => handleEditorContentChange(editor));
}

function handleEditorContentChange(editor) {
    const model = editor.getModel();
    // With the same tab open in both panes they share a model and both
    // editors report the change: the left editor handles it once.
    if (editor === App.editor2 && App.editor && App.editor.getModel() === model) return;
    const tab = getTabForModel(model);
    if (tab) {
        // tab.content reads the model on demand (bindTabContent). A length
        // check settles most keystrokes; equal lengths compare the text.
        const original = tab.original;
        const modified = typeof original !== 'string'
            || model.getValueLength() !== original.length
            || model.getValue() !== original;
        if (tab.modified !== modified) {
            tab.modified = modified;
            renderTabs();
        }
        if (!App.isSettingValue && tab.path && window.FileExplorer?.notifyBuildEvent) {
            window.FileExplorer.notifyBuildEvent(tab.path, 'edit');
        }
        if (!tab.path && typeof LocalHistory !== 'undefined') {
            LocalHistory.scheduleUntitledBackup(tab);
        }
    }
    clearErrorDecorations(model);

    if (tab) scheduleAutoSave(tab);
    scheduleSessionSave();


    scheduleLiveCheck();
}

/** Auto-indentation after control statements (Enter after `if (…)`, `else`, `case x:`…). */
function addControlStatementIndent(editor) {
    editor.onKeyDown((e) => indentAfterControlStatement(editor, e));
}

function indentAfterControlStatement(editor, e) {
    if (e.keyCode !== monaco.KeyCode.Enter || e.ctrlKey || e.shiftKey || e.altKey) return;
    const position = editor.getPosition();
    const model = editor.getModel();
    if (!model) return;

    const lineNumber = position.lineNumber;
    const lineContent = model.getLineContent(lineNumber).trim();
    const fullLine = model.getLineContent(lineNumber);
    const currentIndent = fullLine.match(/^\s*/)[0];

    // Skip custom handling if line already ends with a brace - let Monaco handle it
    if (/[{}]\s*$/.test(lineContent)) return;

    // Also skip if cursor is not at end of line (user is editing mid-line)
    const lineMaxCol = model.getLineMaxColumn(lineNumber);
    if (position.column < lineMaxCol) return;

    // Case 1: Check if current line ends with statement after control structure (dedent)
    // If line ends with ; and previous line was a control statement without {}, dedent
    if (lineNumber > 1 && /;\s*$/.test(lineContent)) {
        const prevLine = model.getLineContent(lineNumber - 1).trim();
        const isPrevControlStatement = (
            /^\s*(if|while|for|switch)\s*\([^)]*\)\s*$/.test(prevLine) ||
            /^\s*(else|do)\s*$/.test(prevLine)
        );

        if (isPrevControlStatement) {
            // Dedent: go back to previous line's indent level
            e.preventDefault();
            const prevFullLine = model.getLineContent(lineNumber - 1);
            const prevIndent = prevFullLine.match(/^\s*/)[0];

            editor.executeEdits('auto-dedent', [{
                range: new monaco.Range(lineNumber, lineMaxCol, lineNumber, lineMaxCol),
                text: '\n' + prevIndent
            }]);

            editor.setPosition({
                lineNumber: lineNumber + 1,
                column: prevIndent.length + 1
            });
            return;
        }
    }

    // Case 2: Check if line ends with control statement pattern (indent)
    // Match: if/while/for/else followed by condition, or do/else/case/default with :
    const shouldIndent = (
        // if (condition), while (condition), for (condition)
        /^\s*(if|while|for|switch)\s*\([^)]*\)\s*$/.test(lineContent) ||
        // else, do
        /^\s*(else|do)\s*$/.test(lineContent) ||
        // case value:, default:
        /^\s*(case\s+.+|default)\s*:\s*$/.test(lineContent)
    );

    if (shouldIndent) {
        e.preventDefault();

        // One indent level in the model's own unit (the editors use
        // insertSpaces, so a hard tab here mixed tabs into space indents).
        const { insertSpaces, indentSize, tabSize } = model.getOptions();
        const unit = insertSpaces ? ' '.repeat(indentSize || tabSize || 4) : '\t';

        // Insert newline + current indent + one more level
        const newIndent = currentIndent + unit;

        editor.executeEdits('auto-indent', [{
            range: new monaco.Range(lineNumber, lineMaxCol, lineNumber, lineMaxCol),
            text: '\n' + newIndent
        }]);

        // Set cursor position
        editor.setPosition({
            lineNumber: lineNumber + 1,
            column: newIndent.length + 1
        });
    }
}

/** A panel or tab dragged by the app's own UI (not a file or external text). */
function isInternalUiDrag(e) {
    return e.dataTransfer.types.includes('application/x-sameko-panel') ||
        e.dataTransfer.types.includes('application/x-sameko-tab');
}

/** Keep panels and tabs dragged around the UI from dropping into the editor; files and text still drop. */
function blockInternalUiDrops(editorContainer) {
    if (!editorContainer) return;
    editorContainer.addEventListener('dragover', (e) => {
        // Block internal UI drags (panels, tabs)
        if (isInternalUiDrag(e)) {
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.effectAllowed = 'none';
            e.dataTransfer.dropEffect = 'none';
        }
        // Allow file drops and external text
    }, true);

    editorContainer.addEventListener('drop', (e) => {
        // Block internal UI drops
        if (isInternalUiDrag(e)) {
            e.preventDefault();
            e.stopPropagation();
            return false;
        }
        // Allow file and external text drops to proceed
    }, true);
}

/** Editor actions shown in the right-click menu and/or the Command Palette. */
function addEditorActions(editor) {
    editor.addAction({
        id: 'sameko-code-check',
        label: 'CodeCheck · ' + I18n.t('Full Check'),
        contextMenuGroupId: '1_modification',
        contextMenuOrder: 3,
        precondition: 'editorLangId == cpp',
        run: ed => {
            focusEditorPane(ed === App.editor2 ? 2 : 1);
            return CodeCheck.runFull();
        }
    });
    // Right-click menu and Command Palette (#78). Monaco shows actions for every model;
    // addFunctionPrototypes() checks that the tab is C/C++.
    editor.addAction({
        id: 'sameko-add-function-prototypes',
        label: I18n.t('Add Function Prototypes'),
        contextMenuGroupId: '1_modification',
        contextMenuOrder: 2,
        precondition: 'editorLangId == cpp && !editorReadonly',
        run: (ed) => addFunctionPrototypes(ed),
    });
    // Command Palette only: the key (Alt+Z) is in ACTION_HANDLERS like every other shortcut.
    editor.addAction({
        id: 'sameko-toggle-word-wrap',
        label: I18n.t('Toggle Word Wrap'),
        run: () => toggleWordWrap(),
    });
}
