'use strict';

// Editing a theme (theme-customizer.js) in every order: from a freshly opened theme, and from the middle of
// the work, each thing a person can do is done, then each again in every state that came of it, up to DEPTH
// things in a row (DEPTH=5 node test/unit/theme-editing.js goes further). What should come of them is worked
// out a second time here, with nothing but a list of drafts and a place in it.

const assert = require('assert');

const DEPTH = Number(process.env.DEPTH) || 3;
/** What was done before the orders begin: nothing; Undo and Redo both possible, with the JSON open; after a save. */
const STARTS = {
    mine: [[], ['accent red', 'keyword', 'undo', 'to JSON'], ['header', 'save', 'copy from other', 'name', 'undo']],
    // A theme of the app itself: only its background can be saved in place.
    stock: [[], ['accent red', 'drag a slider', 'undo', 'to JSON'], ['copy from other', 'save background', 'name']],
};
const say = (value) => JSON.stringify(value);
const copy = (value) => JSON.parse(say(value));

// ---------------------------------------------------------------- just enough of the app
const ThemeTokens = require('../../src/renderer/ui/theme-tokens');
const theme = (id, accent, extra) => ({
    id, name: id, type: 'dark', colors: { appBackground: 'none', editorBackground: 'none', accent, bgHeader: 'rgba(1, 2, 3, 0.5)', bgPanel: '#10203080', editorBg: '#101010', ...extra },
    editor: { base: 'vs-dark', background: '#101010', syntax: { keyword: { color: 'ff0000', fontStyle: 'bold' }, bracket: { color: 'ffd700' } }, bracketPairs: ['#ffd700', '#da70d6'] }, terminal: {},
});
const THEMES = { mine: theme('mine', '#112233'), other: theme('other', '#445566', { border: '#abcdef80', bgOpacity: 70 }), stock: theme('stock', '#778899') };
const BACKGROUND = ['appBackground', 'bgOpacity', 'bgBlur', 'editorBackground', 'welcomeBoxOpacity'];
const world = { fails: false, applied: '', background: null };
const element = { appendChild() { }, classList: { add() { }, remove() { } } };
Object.assign(globalThis, {
    window: globalThis, ThemeTokens,
    CustomEvent: class { }, dispatchEvent() { }, showConfirmDialog: async () => true,
    document: { activeElement: null, body: element, querySelector: () => element, getElementById: () => null, addEventListener() { }, removeEventListener() { } },
    App: { settings: { appearance: { theme: 'other' }, editor: {} } },
    applyTheme: id => { world.applied = id; },
    saveSettings: async () => (world.fails ? { success: false, error: 'the disk is full' } : { success: true }),
    ThemeManager: {
        themes: new Map(), builtinThemeIds: ['stock'], ASSET_KEYS: ['appBackground', 'editorBackground'], BACKGROUND_OVERRIDE_KEYS: BACKGROUND, activeThemeId: 'other',
        getEffectiveTheme: id => ThemeManager.themes.get(id), getThemeList: () => [...ThemeManager.themes.values()], _getHardcodedThemes: () => copy(THEMES),
        _monacoColor: value => (/^#?[\da-f]{6}(?:[\da-f]{2})?$/i.test(value) ? '#' + value.replace('#', '') : ''),
        // As the real one: the theme shown has the stored background, and "none" is stored as nothing.
        getBackgroundOverrides: () => copy(world.background),
        resetBackgroundOverrides: async id => { world.background = null; ThemeManager.themes.set(id, copy(THEMES[id])); },
        saveBackgroundOverrides: async (id, colors) => {
            world.background = Object.fromEntries(BACKGROUND.map(key => [key, colors[key] === 'none' ? '' : colors[key]]));
            Object.assign(ThemeManager.themes.get(id).colors, world.background);
        },
        registerTheme: value => !!ThemeManager.themes.set(value.id, copy(value)), externalizeAssets: async () => { }, _saveUserThemes: async () => { }, _defineMonacoTheme() { },
    },
    ThemeCustomizerView: { create: () => view },
});
const view = {
    text: '', shown: null, options: null, element: { addEventListener() { }, remove() { } },
    render(draft, options) { view.options = options; }, renderPreview(draft) { view.shown = say(draft); },
    previewRange(draft) { view.shown = say(draft); }, setJsonText(text) { view.text = text; }, getJsonText: () => view.text, notify() { }, focus() { }, destroy() { },
};
const C = require('../../src/renderer/ui/theme-customizer');

const FIELDS = ['workingTheme', '_baseline', 'historyStack', 'historyBases', 'historyIndex', 'activePanel', 'dirty', '_jsonSnapshot', 'sourceThemeId', 'baseThemeId', 'busy'];
const read = (model) => ({ background: copy(world.background), fields: copy(Object.fromEntries(FIELDS.map(key => [key, C[key]]))), text: view.text, saved: copy([...ThemeManager.themes]), on: App.settings.appearance.theme, model: copy(model) });
function write(state) {
    Object.assign(C, copy(state.fields));
    view.text = state.text;
    world.background = copy(state.background);
    ThemeManager.themes = new Map(copy(state.saved));
    App.settings.appearance.theme = ThemeManager.activeThemeId = world.applied = state.on;
    return copy(state.model);
}

// ---------------------------------------------------------------- the second opinion
// drafts: every step so far, bases: the theme each one was copied from; at: the one that is shown; base: what was saved last; typed: the JSON typed and not applied.
const now = (model) => model.drafts[model.at];
function put(model, draft, from = model.bases[model.at]) {
    if (say(draft) !== say(now(model))) {
        model.drafts = [...model.drafts.slice(0, model.at + 1), draft];
        model.bases = model.bases.slice(0, model.at + 1);
        model.at = model.drafts.length - 1;
    }
    model.bases[model.at] = from;
}
const change = (model, mutate) => { const draft = copy(now(model)); mutate(draft); put(model, draft); };
/** Typed JSON is taken over before anything else happens; one with a mistake stops it. */
function takeTyped(model) {
    if (model.typed === 'broken') return false;
    if (model.typed === 'good') change(model, draft => { draft.colors.accent = '#77777777'; });
    model.typed = '';
    return true;
}
const edit = (mutate) => (model) => { if (takeTyped(model)) change(model, draft => mutate(draft, model)); };

/** what: [do it, what should come of it, whether it can be done now] */
const DO = {
    'accent red': [() => C.setToken('accent', '#ff0000'), edit(draft => { draft.colors.accent = '#ff0000'; })],
    'accent half blue': [() => C.setToken('accent', 'rgba(0, 0, 255, 0.5)'), edit(draft => { draft.colors.accent = 'rgba(0, 0, 255, 0.5)'; })],
    'accent nonsense': [() => C.setToken('accent', 'url(x)'), takeTyped],
    'accent as saved': [() => C.revertToken('accent'), edit((draft, { base }) => { draft.colors.accent = base.colors.accent; })],
    'header': [() => C.setToken('bgHeader', 'rgba(9, 9, 9, 0.25)'), edit(draft => {
        Object.assign(draft.colors, { bgHeader: 'rgba(9, 9, 9, 0.25)', 'bgHeader-main': 'rgba(9, 9, 9, 0.25)', 'bgHeader-statusbar': ThemeTokens.toOpaque('rgba(9, 9, 9, 0.25)') });
    })],
    'keyword': [() => C.setSyntax('keyword', '#00ff0080'), edit(draft => { draft.editor.syntax.keyword.color = '00ff0080'; draft.colors.syntaxKeyword = '#00ff0080'; })],
    'text of the code': [() => C.setSyntax('text', '#abcdef'), edit(draft => { draft.editor.foreground = '#abcdef'; })],
    'text as saved': [() => C.revertToken('syntaxText'), edit((draft, { base }) => { if (base.editor.foreground) draft.editor.foreground = base.editor.foreground; else delete draft.editor.foreground; })],
    'brackets': [() => { for (const value of ['#111111', '#222222']) C.setSyntax('bracket', value, { commit: false }); C.setSyntax('bracket', '#222222'); }, edit(draft => {
        draft.editor.syntax.bracket.color = '222222'; draft.editor.bracketPairs[0] = draft.colors.syntaxBracket = '#222222';
    })],
    'drag a slider': [() => { for (const value of [30, 20]) C.setToken('bgOpacity', value, { commit: false }); C.setToken('bgOpacity', 20); }, edit(draft => { draft.colors.bgOpacity = 20; }), model => model.panel === 'backgrounds'],
    'name': [() => { for (const value of ['', 'S', 'Sk', 'Sky']) C.setName(value, { commit: false }); C.setName('Sky'); }, edit(draft => { draft.name = 'Sky'; })],
    'copy from other': [() => C.setBaseTheme('other'), (model) => { if (takeTyped(model)) put(model, { ...copy(OPENED.other), id: model.id, name: now(model).name }, 'other'); }],
    'undo': [() => C.undo(), model => { if (takeTyped(model)) model.at--; }, () => view.options.canUndo],
    'redo': [() => C.redo(), model => { if (takeTyped(model) && model.at < model.drafts.length - 1) model.at++; }, () => view.options.canRedo],
    'reset': [() => C.reset(), model => { put(model, copy(model.id === 'stock' ? OPENED.stock : model.base), model.id); model.typed = ''; }],
    'to JSON': [() => C.selectPanel('advanced'), model => { model.panel = 'advanced'; }, model => model.panel !== 'advanced'],
    'to backgrounds': [() => C.selectPanel('backgrounds'), model => { if (takeTyped(model)) model.panel = 'backgrounds'; }, model => model.panel === 'advanced'],
    'type JSON': [() => { const json = JSON.parse(C._jsonSnapshot); json.colors.accent = '#77777777'; view.text = say(json); }, model => { model.typed = now(model).colors.accent === '#77777777' ? '' : 'good'; }, model => model.panel === 'advanced'],
    'type half of it': [() => { view.text = C._jsonSnapshot.slice(0, 90); }, model => { model.typed = 'broken'; }, model => model.panel === 'advanced'],
    'type a wrong colour': [() => { const json = JSON.parse(C._jsonSnapshot); json.colors.accent = 'red;}'; view.text = say(json); }, model => { model.typed = 'broken'; }, model => model.panel === 'advanced'],
    'apply JSON': [() => C.applyJson(), takeTyped, model => model.panel === 'advanced'],
    'save': [() => C.save(), model => { if (takeTyped(model)) Object.assign(model, { drafts: [now(model)], bases: [model.bases[model.at]], at: 0, base: now(model), saved: now(model), on: 'mine' }); }, model => model.id === 'mine'],
    // Only the background is saved: the other edits stay, stay unsaved, and can be undone.
    'save background': [() => C.save({ backgroundOnly: true }), model => {
        if (!takeTyped(model)) return;
        const colors = now(model).colors;
        for (const key of BACKGROUND) for (const theme of [model.saved, model.base, now(model)]) theme.colors[key] = colors[key] === 'none' ? '' : colors[key];
        model.on = 'stock';
    }, model => model.id === 'stock'],
    'save on a full disk': [async () => { world.fails = true; try { await C.save(); } finally { world.fails = false; } }, takeTyped, model => model.id === 'mine'],
    'save background on a full disk': [async () => { world.fails = true; try { await C.save({ backgroundOnly: true }); } finally { world.fails = false; } }, takeTyped, model => model.id === 'stock'],
};
let OPENED;

function hold(model) {
    const draft = say(now(model));
    assert.strictEqual(say(C.workingTheme), draft, 'the draft');
    assert.strictEqual(view.shown, draft, 'the preview shows the draft');
    assert.strictEqual(C.dirty, draft !== say(model.base), 'whether something is unsaved');
    assert.deepStrictEqual([view.options.canUndo, view.options.canRedo], [model.at > 0, model.at < model.drafts.length - 1], 'Undo and Redo can be pressed');
    assert.strictEqual(C.busy || view.options.busy, false, 'the buttons work again');
    assert.strictEqual(C.activePanel, model.panel, 'the page');
    assert.ok(ThemeTokens.validateTheme(C.workingTheme).valid, 'the draft is a valid theme');
    if (!model.typed) assert.strictEqual(say(JSON.parse(view.text)), draft, 'the JSON shows the draft');
    assert.strictEqual(C._hasJsonEdits(), !!model.typed, 'whether typed JSON waits');
    assert.deepStrictEqual(ThemeManager.themes.get(model.id), model.saved, 'the saved theme');
    assert.strictEqual(C.baseThemeId, model.bases[model.at], 'the base theme that is shown');
    const { text, bracket } = { text: now(model).editor.foreground || '', bracket: now(model).editor.bracketPairs[0] };
    assert.deepStrictEqual([C.codeColor(C.workingTheme, 'text'), C.codeColor(C.workingTheme, 'bracket')], [text.slice(1), bracket.slice(1)], 'the rows of the code colours');
    assert.deepStrictEqual([App.settings.appearance.theme, world.applied], [model.on, model.on], 'the theme of the window');
}

async function explore(id) {
    await C.close(true);
    world.background = null;
    ThemeManager.themes = new Map(Object.entries(copy(THEMES)));
    App.settings.appearance.theme = ThemeManager.activeThemeId = world.applied = 'other';
    await C.open(id);
    const opened = OPENED[id];
    let states = [{ state: read({ id, drafts: [opened], bases: [id], at: 0, base: opened, saved: THEMES[id], panel: 'backgrounds', typed: '', on: 'other' }), way: [] }];
    const [{ state: first }] = states;
    states = [];
    for (const way of STARTS[id]) {
        const model = write(first);
        C._render();
        for (const what of way) { await DO[what][0](); DO[what][1](model); hold(model); }
        states.push({ state: read(model), way });
    }
    const seen = new Set(states.map(({ state }) => say(state)));
    const broken = new Map();
    let steps = 0;
    for (let depth = 1; depth <= DEPTH && states.length; depth++) {
        const next = [];
        for (const { state, way } of states) {
            for (const [what, [run, expect, canDo]] of Object.entries(DO)) {
                const model = write(state);
                C._render();
                if (canDo && !canDo(model)) continue;
                steps++;
                const steppedTo = [...way, what];
                try {
                    await run();
                    expect(model);
                    hold(model);
                } catch (error) {
                    const rule = error.message.split('\n')[0];
                    if (!broken.has(rule)) broken.set(rule, steppedTo);
                    continue;
                }
                const after = read(model);
                const key = say(after);
                if (!seen.has(key)) { seen.add(key); next.push({ state: after, way: steppedTo }); }
            }
        }
        states = next;
    }
    const name = `editing ${id === 'stock' ? 'a theme of the app' : 'a theme'} goes as it should in every order (${seen.size} states, ${steps} steps)`;
    console.log(broken.size ? `  FAIL  ${name}` : `  PASS  ${name}`);
    for (const [rule, way] of broken) console.log(`        ${rule}: ${way.join(' > ')}`);
    return broken.size;
}

(async () => {
    OPENED = Object.fromEntries(Object.keys(THEMES).map(id => [id, C._draft(THEMES[id])]));
    const failed = [await explore('mine'), await explore('stock')].filter(Boolean).length;
    console.log(`\n${2 - failed} passed, ${failed} failed`);
    process.exitCode = failed ? 1 : 0;
})().catch(error => { console.error(error); process.exitCode = 1; });
