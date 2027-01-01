'use strict';
/**
 * Bundles the Monaco editor (ESM build) into src/vendor/monaco/ with esbuild.
 *
 * The entry is generated from monaco-editor's own editor.main.js, minus what the
 * IDE never uses: the TypeScript/JSON/CSS/HTML language services (and their
 * workers), the LSP client, the diff editor and the GPU renderer. Basic
 * languages stay: their tokenizers are separate chunks loaded on first use
 * (the Markdown preview colours code blocks in any of them).
 *
 * The bundle sets window.monaco and dispatches nothing else; the renderer's
 * plain <script> files keep using the global as before. A second entry, vim.js
 * (monaco-vim), shares its chunks and is imported only when Vim Mode is on.
 *
 *   node scripts/build-monaco.js           # minified release bundle
 *   node scripts/build-monaco.js --dev     # unminified, with source maps
 *   node scripts/build-monaco.js --if-stale  # skip when the bundle is current
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const MONACO = path.join(ROOT, 'node_modules', 'monaco-editor');
const ESM = path.join(MONACO, 'esm', 'vs', 'editor');
const OUT = path.join(ROOT, 'src', 'vendor', 'monaco');
const STAMP = path.join(OUT, '.build-stamp.json');

const args = new Set(process.argv.slice(2));
const dev = args.has('--dev');

/** Imports of editor.main.js the IDE does not need. */
const EXCLUDE = [
    /monaco-lsp-client/,
    /languages\/features\//,          // TS/JSON/CSS/HTML language services + workers
    /diffEditor/,
    /gpu\//,
    /iPadShowKeyboard/,
    /inspectTokens/,
    /toggleHighContrast/,
];

function monacoVersion() {
    return JSON.parse(fs.readFileSync(path.join(MONACO, 'package.json'), 'utf8')).version;
}

function vimVersion() {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', 'monaco-vim', 'package.json'), 'utf8')).version;
}

function purifyVersion() {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', 'dompurify', 'package.json'), 'utf8')).version;
}

function stampFor() {
    return {
        monaco: monacoVersion(),
        vim: vimVersion(),
        purify: purifyVersion(),
        script: fs.statSync(__filename).mtimeMs,
        dev,
    };
}

function isCurrent() {
    try {
        const old = JSON.parse(fs.readFileSync(STAMP, 'utf8'));
        const now = stampFor();
        return old.monaco === now.monaco && old.vim === now.vim && old.purify === now.purify && old.script === now.script && old.dev === now.dev
            && fs.existsSync(path.join(OUT, 'editor.js'));
    } catch (_) {
        return false;
    }
}

/** The bundle entry: editor.main.js's side-effect imports, filtered. */
function buildEntry() {
    const main = fs.readFileSync(path.join(ESM, 'editor.main.js'), 'utf8');
    const imports = [];
    for (const line of main.split(/\r?\n/)) {
        const m = /^import (?:\* as \w+ from )?'([^']+)';$/.exec(line.trim());
        if (!m) continue;
        if (EXCLUDE.some((re) => re.test(m[1]))) continue;
        imports.push(`import '${m[1]}';`);
    }
    if (imports.length < 40) {
        throw new Error(`editor.main.js parsed to only ${imports.length} imports; its format changed`);
    }
    return [
        // Must run before Monaco reads it: a separate module evaluated first.
        `import './__env.js';`,
        ...imports,
        `import * as monaco from './editor.api.js';`,
        `globalThis.monaco = monaco;`,
    ].join('\n');
}

const ENV = `
// Relative to the page (src/index.html): import.meta.url would name whichever
// chunk this module ends up in.
const workerUrl = new URL('vendor/monaco/editor.worker.js', document.baseURI).href;
globalThis.MonacoEnvironment = {
    getWorker() {
        return new Worker(workerUrl, { name: 'editorWorkerService' });
    },
};
`;

// The menus of an editor (right click, Quick Fix) and its button hints go where its other popups go
// (overflowWidgetsDomNode, see editorPopupLayer() in core.js). Standalone Monaco puts them into the
// editor's own element, where the panels beside it cover them. Of two registrations of a service the later
// counts, and standaloneServices.js reads them while it loads, so it is added to the file of the first.
const LAYOUT_SERVICE = 'registerSingleton(ILayoutService, StandaloneLayoutService, 1 /* InstantiationType.Delayed */);';
const POPUP_LAYOUT_SERVICE = `
class PopupLayoutService extends EditorScopedLayoutService {
    constructor(editors) { super(null, editors); this.editors = editors; }
    get mainContainer() { return this.editors.listCodeEditors().at(0)?.getContainerDomNode() ?? document.body; }
    get activeContainer() {
        const editor = this.editors.getFocusedCodeEditor() ?? this.editors.getActiveCodeEditor();
        return editor?.getOverflowWidgetsDomNode?.()?.parentElement ?? super.activeContainer;
    }
}
ICodeEditorService(PopupLayoutService, undefined, 0);
registerSingleton(ILayoutService, PopupLayoutService, 1);
`;

// New errors ask for the light bulb's fixes, and Monaco lets that request cancel a Quick Fix that was
// pressed and has no answer after 0.75 s: the menu never opened. clangd can take 3 s, so the request
// waits for that answer, and is dropped when Quick Fix was pressed again meanwhile. With the caret on
// blank space there is no request, only the order to put the light bulb out, which cancelled it too.
const QUICK_FIX_CUT_OFF = `setTimeout(() => {
                        this.setState(newState);
                    }, 500);`;
const QUICK_FIX_WAITS = 'setStateAfter(this, newState);';
const NO_LIGHT_BULB = `if (!trigger) {
                    this.setState(CodeActionsState.Empty);`;
const NO_LIGHT_BULB_WAITS = `if (!trigger) {
                    if (this._state.trigger?.type === 1) setStateAfter(this, CodeActionsState.Empty);
                    else this.setState(CodeActionsState.Empty);`;
const SET_STATE_AFTER = `
/** Set the state once the Quick Fix that was pressed has its answer, unless it was pressed again. */
function setStateAfter(model, state) {
    const pressed = model._state;
    pressed.actions.catch(() => { }).then(() => {
        if (model._state === pressed || model._state.trigger?.type !== 1) model.setState(state);
    });
}
class CodeActionModel extends Disposable {`;
const PATCHES = [
    { file: 'standaloneLayoutService', find: LAYOUT_SERVICE, put: LAYOUT_SERVICE + POPUP_LAYOUT_SERVICE },
    { file: 'codeActionController', find: 'const editorDom = this._editor.getDomNode();', put: 'const editorDom = this._editor.getOverflowWidgetsDomNode() ?? this._editor.getDomNode();' },
    { file: 'codeActionModel', find: QUICK_FIX_CUT_OFF, put: QUICK_FIX_WAITS },
    { file: 'codeActionModel', find: NO_LIGHT_BULB, put: NO_LIGHT_BULB_WAITS },
    { file: 'codeActionModel', find: 'class CodeActionModel extends Disposable {', put: SET_STATE_AFTER },
];

/** A file of Monaco with its patches in it. */
function patched(file, source) {
    let contents = source.replace(/\r\n/g, '\n');
    for (const { find, put } of PATCHES.filter(patch => patch.file === file)) {
        if (!contents.includes(find)) throw new Error(`${file}.js changed; check PATCHES`);
        contents = contents.replace(find, () => put);
    }
    return contents;
}

// Vim keybindings, a second entry of the same build so it reuses the editor's chunks.
// Loaded on demand with import('vendor/monaco/vim.js'); sets window.MonacoVim.
const VIM_ENTRY = `
import { initVimMode, VimMode, StatusBar } from 'monaco-vim';
globalThis.MonacoVim = { initVimMode, VimMode, StatusBar };
`;

async function main() {
    // Shared asset preparation for dev, GUI tests and all packaged builds.
    require('./build-code-check')();
    if (args.has('--if-stale') && isCurrent()) return;
    const esbuild = require('esbuild');
    const started = Date.now();
    fs.rmSync(OUT, { recursive: true, force: true });

    // Virtual modules resolved next to editor.main.js so its relative imports work.
    const virtual = {
        [path.join(ESM, '__entry.js')]: buildEntry(),
        [path.join(ESM, '__env.js')]: ENV,
        [path.join(ESM, '__vim.js')]: VIM_ENTRY,
    };
    const virtualPlugin = {
        name: 'monaco-entry',
        setup(build) {
            build.onResolve({ filter: /__(entry|env|vim)\.js$/ }, (a) => ({
                path: path.isAbsolute(a.path) ? a.path : path.join(a.resolveDir || ESM, a.path),
                namespace: 'file',
            }));
            build.onLoad({ filter: /__(entry|env|vim)\.js$/ }, (a) => ({
                contents: virtual[a.path],
                loader: 'js',
                resolveDir: ESM,
            }));
            for (const file of new Set(PATCHES.map(patch => patch.file))) {
                build.onLoad({ filter: new RegExp(`[\\\\/]${file}\\.js$`) }, (a) => {
                    return { contents: patched(file, fs.readFileSync(a.path, 'utf8')), loader: 'js' };
                });
            }
            // monaco-vim imports 'monaco-editor/esm/vs/...' paths, which monaco-editor's
            // exports map no longer resolves; point them at the files themselves so vim.js
            // shares the editor's modules instead of carrying a second copy.
            build.onResolve({ filter: /^monaco-editor\/esm\// }, (a) => ({
                path: path.join(MONACO, a.path.slice('monaco-editor/'.length) + '.js'),
            }));
            // Monaco ships its own copy of DOMPurify, which lags security fixes; use the
            // app's dompurify package instead.
            build.onResolve({ filter: /[\\/]dompurify[\\/]dompurify\.js$/ }, () => ({
                path: path.join(ROOT, 'node_modules', 'dompurify', 'dist', 'purify.es.mjs'),
            }));
            // Its "browser" export is a UMD build carrying its own copy of Monaco 0.33
            // internals; the ESM build imports them from monaco-editor instead.
            build.onResolve({ filter: /^monaco-vim$/ }, () => ({
                path: path.join(ROOT, 'node_modules', 'monaco-vim', 'dist', 'index.mjs'),
            }));
        },
    };

    const common = {
        bundle: true,
        minify: !dev,
        sourcemap: dev ? 'linked' : false,
        target: 'chrome140',
        legalComments: 'none',
        logLevel: 'warning',
    };

    await esbuild.build({
        ...common,
        entryPoints: { editor: path.join(ESM, '__entry.js'), vim: path.join(ESM, '__vim.js') },
        outdir: OUT,
        format: 'esm',
        splitting: true,
        chunkNames: 'chunks/[name]-[hash]',
        assetNames: 'assets/[name]-[hash]',
        loader: { '.ttf': 'file' },
        plugins: [virtualPlugin],
    });
    // Language chunks that import editor code get a copy of its CSS; nothing loads
    // those (editor.css already holds all of it).
    const chunks = path.join(OUT, 'chunks');
    for (const name of fs.readdirSync(chunks)) {
        if (name.endsWith('.css')) fs.rmSync(path.join(chunks, name));
    }
    fs.rmSync(path.join(OUT, 'vim.css'), { force: true });   // same copy, for the vim entry
    await esbuild.build({
        ...common,
        entryPoints: { 'editor.worker': path.join(ESM, 'editor.worker.js') },
        outdir: OUT,
        format: 'iife',
    });

    fs.writeFileSync(STAMP, JSON.stringify(stampFor()));
    let bytes = 0;
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p); else bytes += fs.statSync(p).size;
    });
    walk(OUT);
    console.log(`monaco ${monacoVersion()} -> src/vendor/monaco (${(bytes / 1048576).toFixed(1)} MB, ${Date.now() - started} ms)`);
}

module.exports = { patched };
if (require.main === module) main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
});
