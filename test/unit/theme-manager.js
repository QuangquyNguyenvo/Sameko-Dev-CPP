'use strict';

/*
 * Focused, dependency-free checks for the ThemeManager persistence contract.
 * Run with: node test/unit/theme-manager.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// ThemeManager is two renderer scripts: the object, then the builtin theme data added to it.
const source = ['theme-manager.js', 'theme-manager-builtins.js']
    .map((name) => fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'ui', name), 'utf8')).join('\n');
const tokenSource = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'ui', 'theme-tokens.js'), 'utf8');

function clone(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function createHarness(options = {}) {
    const local = new Map(Object.entries(options.localStorage || {}));
    const state = options.state || new Map();
    const writes = [];
    const assetResolvers = [];
    const document = {
        documentElement: {
            setAttribute() { },
            style: { setProperty() { }, removeProperty() { } }
        },
        getElementById() { return null; },
        // options.webgl: what a canvas's getContext('webgl') gives (null: software drawing).
        ...('webgl' in options ? { createElement: () => ({ getContext: () => options.webgl }) } : {})
    };
    const api = {
        async stateRead(name) {
            if (options.readError) throw new Error(options.readError);
            return state.has(name) ? clone(state.get(name)) : null;
        },
        async stateWrite(name, data) {
            if (options.writeError) return { success: false, error: options.writeError };
            writes.push({ name, data: clone(data) });
            state.set(name, clone(data));
            return { success: true };
        },
        async saveThemeAsset(dataUrl) {
            if (options.assetError) return { success: false, error: options.assetError };
            if (options.delayAssets) {
                return new Promise((resolve) => assetResolvers.push(() => resolve({
                    success: true,
                    url: `file:///asset-${assetResolvers.length}.png`
                })));
            }
            return { success: true, url: `file:///asset-${Buffer.byteLength(dataUrl)}.png` };
        }
    };
    const window = { electronAPI: api };
    const context = {
        window,
        document,
        localStorage: {
            getItem(key) { return local.has(key) ? local.get(key) : null; },
            setItem(key, value) { local.set(key, String(value)); },
            removeItem(key) { local.delete(key); }
        },
        console,
        Promise,
        Map,
        Object,
        Array,
        JSON,
        Error,
        Number,
        String,
        Uint8Array,
        btoa: (value) => Buffer.from(value, 'binary').toString('base64'),
        fetch: options.fetch,
        setTimeout,
        clearTimeout,
        // options.monaco: a stand-in for the editor (themes are defined in it when present).
        monaco: options.monaco
    };
    if (options.useTokens) vm.runInNewContext(tokenSource, context, { filename: 'theme-tokens.js' });
    vm.runInNewContext(source, context, { filename: 'theme-manager.js' });
    return {
        manager: context.window.ThemeManager,
        ThemeTokens: context.window.ThemeTokens,
        state,
        writes,
        local,
        releaseAssets() { assetResolvers.splice(0).forEach(resolve => resolve()); }
    };
}

async function testSerializedImmutableSaves() {
    const harness = createHarness({ delayAssets: true });
    const manager = harness.manager;
    manager.themes = new Map([
        ['custom', manager._normalizeTheme({
            id: 'custom', name: 'Custom', colors: { appBackground: 'data:image/png;base64,AAAA' }
        })]
    ]);

    const first = manager._saveUserThemes();
    manager.themes.delete('custom');
    const second = manager._saveUserThemes();
    await new Promise(resolve => setImmediate(resolve));
    harness.releaseAssets();
    await first;
    await second;

    const final = harness.state.get('themes');
    assert.deepStrictEqual(final.themes, [], 'the latest delete must win');
    assert.strictEqual(manager.themes.size, 0, 'asset externalization must not mutate the registry snapshot');
    assert.strictEqual(harness.writes.length, 2, 'both saves should complete in order');
}

async function testLegacyMigrationAndBackgroundReset() {
    const harness = createHarness({
        localStorage: {
            'sameko-user-themes': JSON.stringify([{ id: 'legacy', name: 'Legacy', colors: {} }]),
            'theme-bg-kawaii-dark': JSON.stringify({ appBackground: '' })
        }
    });
    const manager = harness.manager;
    await manager.init();

    assert.ok(manager.themes.has('legacy'), 'legacy custom themes should migrate');
    assert.deepStrictEqual(manager.getBackgroundOverrides('kawaii-dark'), { appBackground: '' });
    assert.ok(harness.state.has('themes'), 'migration should use the state store');
    assert.ok(!harness.local.has('sameko-user-themes'), 'legacy theme key is removed after migration');
    assert.ok(!harness.local.has('theme-bg-kawaii-dark'), 'legacy background key is removed after migration');

    manager.setTheme('kawaii-dark');
    assert.strictEqual(manager.themes.get('kawaii-dark').colors.appBackground, '', 'explicit empty background disables the builtin');
    await manager.resetBackgroundOverrides('kawaii-dark');
    manager.setTheme('kawaii-dark');
    assert.strictEqual(manager.themes.get('kawaii-dark').colors.appBackground, 'assets/backgrounds/kawaii-dark.webm', 'reset restores builtin baseline');
}

async function testLegacyStateShapeUpgrade() {
    const state = new Map([['themes', [{ id: 'old-shape', name: 'Old shape', colors: {} }]]]);
    const harness = createHarness({ state });
    await harness.manager.init();
    const document = state.get('themes');
    assert.strictEqual(document.version, 1);
    assert.ok(Array.isArray(document.themes));
    assert.ok(document.backgrounds && typeof document.backgrounds === 'object');
}

async function testMigrationKeepsLegacyOnWriteFailure() {
    const legacy = JSON.stringify([{ id: 'legacy', name: 'Legacy', colors: {} }]);
    const harness = createHarness({ localStorage: { 'sameko-user-themes': legacy }, writeError: 'disk full' });
    await harness.manager.init();
    assert.strictEqual(harness.local.get('sameko-user-themes'), legacy, 'failed migration must retain the legacy source');
}

async function testCanonicalImportAndBuiltinGuard() {
    const harness = createHarness({ useTokens: true });
    const manager = harness.manager;
    manager._loadAllHardcodedThemes();

    const builtin = manager.importTheme(JSON.stringify({ id: 'kawaii-dark', name: 'Injected', colors: {} }));
    assert.strictEqual(builtin.success, false, 'top-level builtin IDs must be protected');

    const invalid = manager.importTheme(JSON.stringify({ id: 'invalid', name: 'Invalid', colors: { appBackground: 42 } }));
    assert.strictEqual(invalid.success, false, 'typed token validation must reject invalid image values');

    const imported = manager.importTheme(JSON.stringify({
        id: 'portable', name: 'Portable', colors: {}, editor: {}, terminal: {}
    }));
    assert.strictEqual(imported.success, true);
    assert.strictEqual(imported.themeId, 'portable');
    await imported.persistence;
    assert.strictEqual(manager.themes.get('portable').name, 'Portable');
}

async function testBackgroundQueueMergesWithThemeSave() {
    const harness = createHarness();
    const manager = harness.manager;
    manager.registerTheme({ id: 'custom', name: 'Custom', colors: {} });
    const backgroundSave = manager.saveBackgroundOverrides('kawaii-dark', { appBackground: '' });
    manager.registerTheme({ id: 'second', name: 'Second', colors: {} });
    const themeSave = manager._saveUserThemes();
    await Promise.all([backgroundSave, themeSave]);
    const final = harness.state.get('themes');
    assert.deepStrictEqual(final.backgrounds['kawaii-dark'], { appBackground: '' });
    assert.deepStrictEqual(final.themes.map(theme => theme.id), ['custom', 'second']);
}

async function testAssetMigrationSharesBackgroundQueue() {
    const harness = createHarness({
        delayAssets: true,
        localStorage: {
            'theme-bg-kawaii-dark': JSON.stringify({ appBackground: 'data:image/png;base64,AAAA' })
        }
    });
    const manager = harness.manager;
    manager._loadAllHardcodedThemes();

    // The migration pauses while the legacy asset is externalized.  A normal
    // background save can complete first; migration must merge it, not write
    // its pre-delay background snapshot over it.
    const migration = manager.migrateStoredAssets();
    await new Promise(resolve => setImmediate(resolve));
    const backgroundSave = manager.saveBackgroundOverrides('nord', { appBackground: 'user-background' });
    const sameIdSave = manager.saveBackgroundOverrides('kawaii-dark', { appBackground: 'newer-background' });
    harness.releaseAssets();

    await Promise.all([migration, backgroundSave, sameIdSave]);
    const final = harness.state.get('themes');
    assert.deepStrictEqual(final.backgrounds.nord, { appBackground: 'user-background' },
        'migration must preserve a background save that completed while asset conversion was pending');
    assert.strictEqual(final.backgrounds['kawaii-dark'].appBackground, 'newer-background',
        'a newer same-key save must win over the delayed legacy migration');

    const migratedOnlyHarness = createHarness({
        delayAssets: true,
        localStorage: {
            'theme-bg-kawaii-dark': JSON.stringify({ appBackground: 'data:image/png;base64,AAAA' })
        }
    });
    migratedOnlyHarness.manager._loadAllHardcodedThemes();
    const migratedOnly = migratedOnlyHarness.manager.migrateStoredAssets();
    await new Promise(resolve => setImmediate(resolve));
    migratedOnlyHarness.releaseAssets();
    await migratedOnly;
    assert.strictEqual(migratedOnlyHarness.state.get('themes').backgrounds['kawaii-dark'].appBackground,
        'file:///asset-0.png', 'legacy assets should still be persisted when no newer save supersedes them');
}

async function testSaveFailurePropagates() {
    const harness = createHarness({ writeError: 'disk full' });
    const manager = harness.manager;
    manager.registerTheme({ id: 'custom', name: 'Custom', colors: {} });
    await assert.rejects(manager._saveUserThemes(), /disk full/);

    manager.activeThemeId = 'custom';
    await assert.rejects(manager.deleteTheme('custom'), /disk full/);
    assert.ok(manager.themes.has('custom'), 'failed deletion should roll back the registry');

    const imported = manager.importTheme(JSON.stringify({ id: 'new-theme', name: 'New theme', colors: {} }));
    await assert.rejects(imported.persistence, /disk full/);
    assert.ok(!manager.themes.has('new-theme'), 'failed import should roll back the registry');
}

async function testPortableExport() {
    const harness = createHarness({
        fetch: async () => ({
            ok: true,
            headers: { get() { return 'image/png'; } },
            async arrayBuffer() { return Uint8Array.from([1, 2, 3]).buffer; }
        })
    });
    const manager = harness.manager;
    manager.registerTheme({ id: 'portable', name: 'Portable', colors: { appBackground: 'file:///asset.png' } });
    const json = await manager.exportThemePortable('portable');
    const parsed = JSON.parse(json);
    assert.strictEqual(parsed.colors.appBackground, 'data:image/png;base64,AQID');
}

const HASH = 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3';
const ASSET = `app://app/@asset/${HASH}`;

async function testPortableExportOfStoredAsset() {
    const fetched = [];
    const harness = createHarness({
        useTokens: true,
        fetch: async (url) => {
            fetched.push(url);
            return { ok: true, headers: { get() { return null; } }, async arrayBuffer() { return Uint8Array.from([1, 2, 3]).buffer; } };
        }
    });
    const manager = harness.manager;
    manager.registerTheme({ id: 'portable', name: 'Portable', colors: { appBackground: `${ASSET}.webm`, editorBackground: 'assets/backgrounds/x.webm' } });
    const { colors } = JSON.parse(await manager.exportThemePortable('portable'));
    assert.strictEqual(colors.appBackground, 'data:video/webm;base64,AQID');
    assert.strictEqual(colors.editorBackground, 'assets/backgrounds/x.webm', 'bundled backgrounds stay references');
    assert.deepStrictEqual(fetched, [`${ASSET}.webm`]);
}

async function testOldAssetUrlsAreKept() {
    const old = (ext) => `file:///D:/Sameko%20(zip)/data/theme-assets/${HASH}.${ext}`;
    const state = new Map([['themes', {
        version: 1,
        themes: [{ id: 'mine', name: 'Mine', colors: { appBackground: old('png') } }],
        backgrounds: { nord: { appBackground: old('webm'), bgOpacity: 70 } }
    }]]);
    const harness = createHarness({ state, useTokens: true });
    const manager = harness.manager;
    await manager.loadUserThemes();
    await manager.loadBackgroundOverrides();
    assert.strictEqual(harness.writes.length, 0, 'loading must not write');

    // The old place is the only trace of a file that still has to be brought along (theme-assets.js).
    await manager._saveUserThemes();
    const saved = state.get('themes');
    assert.strictEqual(saved.themes[0].colors.appBackground, old('png'));
    assert.strictEqual(saved.backgrounds.nord.appBackground, old('webm'));
}

// #85: Monaco throws on a non-hex token colour, so a see-through rgba() editor background
// left all code one colour. Every colour handed to Monaco is hex.
function testMonacoColorsAreHex() {
    const manager = createHarness().manager;
    assert.strictEqual(manager._monacoColor('rgba(21, 37, 53, 0.25)'), '#15253540');
    assert.strictEqual(manager._monacoColor('rgb(255 0 0 / 50%)'), '#ff000080');
    assert.strictEqual(manager._monacoColor('rgba(0,0,0,1)'), '#000000');
    assert.strictEqual(manager._monacoColor('#ABC'), '#aabbcc');
    assert.strictEqual(manager._monacoColor('#11223344'), '#11223344');
    assert.strictEqual(manager._monacoColor('nope'), '');
    // #98: code colours are stored without '#' (every builtin, ThemeCustomizer.setSyntax).
    assert.strictEqual(manager._monacoColor('ff9ec4'), '#ff9ec4');
    assert.strictEqual(manager._monacoColor('FF9EC480'), '#ff9ec480');
    assert.strictEqual(manager._monacoColor('f80'), '#ff8800');
}

// #98: 1.6.0 dropped every code colour written without '#', which is all of them, so the editor
// drew code in Monaco's own blue, orange and green whatever the theme. Each one must reach Monaco.
function testSyntaxColorsReachMonaco() {
    const defined = new Map();
    const manager = createHarness({ monaco: { editor: { defineTheme: (id, data) => defined.set(id, data) } } }).manager;
    manager._loadAllHardcodedThemes();
    // As the customizer saves a theme, with a see-through editor (#85).
    manager.registerTheme({
        id: 'saved-in-customizer', name: 'Saved', type: 'dark', colors: {},
        editor: {
            background: 'rgba(1, 22, 39, 0.85)',
            syntax: {
                keyword: { color: 'ff6ad5' }, string: { color: '#FFE66D' }, number: { color: 'f80' },
                comment: { color: '637777', fontStyle: 'italic' }, bracket: { color: 'ffd700' }
            }
        }
    }, true);
    const tokenOf = { escape: 'string.escape', bracket: 'delimiter.bracket' };
    const hex = (color) => {
        const digits = color.replace(/^#/, '').toLowerCase();
        return '#' + (digits.length <= 4 ? digits.replace(/./g, d => d + d) : digits);
    };
    assert.strictEqual(defined.size, manager.themes.size, 'every theme is defined in Monaco');
    for (const theme of manager.themes.values()) {
        const { rules } = defined.get(theme.id);
        for (const rule of rules) {
            assert.match(rule.foreground || '', /^#[\da-f]{6}(?:[\da-f]{2})?$/, `${theme.id}: ${rule.token} has no colour`);
        }
        for (const [name, entry] of Object.entries(theme.editor.syntax || {})) {
            const rule = rules.find(r => r.token === (tokenOf[name] || name));
            assert.strictEqual(rule && rule.foreground, hex(entry.color), `${theme.id}: ${name}`);
            // The base theme colours hex numbers (0x3f3f3f3f) itself: the theme's number colour must win.
            if (name === 'number') assert.strictEqual((rules.find(r => r.token === 'number.hex') || {}).foreground, hex(entry.color), `${theme.id}: hex numbers`);
        }
    }
    assert.strictEqual(defined.get('saved-in-customizer').colors['editor.background'], '#011627d9');
    // Clear, or the minimap is a solid patch on a see-through editor.
    assert.strictEqual(defined.get('saved-in-customizer').colors['minimap.background'], '#01162700');

    // Plain names use the Variable colour, ; , < > the text colour; a theme's bracket pair colours
    // (written with or without '#') come before its Bracket colour, which is the outermost level
    // only for a theme without them.
    manager.registerTheme({
        id: 'pairs-without-hash', name: 'Pairs', type: 'dark', colors: {},
        editor: {
            foreground: '#e6e8fb', bracketPairs: ['ff0000', '00ff00', '#0000ff'],
            syntax: { variable: { color: 'c9d1ff' }, bracket: { color: 'abcdef' } }
        }
    }, true);
    const pairs = defined.get('pairs-without-hash');
    const ruleFor = (token) => (pairs.rules.find(r => r.token === token) || {}).foreground;
    assert.strictEqual(ruleFor('identifier'), '#c9d1ff');
    assert.strictEqual(ruleFor('delimiter'), '#e6e8fb');
    assert.strictEqual(ruleFor('delimiter.angle'), '#e6e8fb');
    assert.strictEqual(pairs.colors['editorBracketHighlight.foreground1'], '#ff0000');
    assert.strictEqual(pairs.colors['editorBracketHighlight.foreground2'], '#00ff00');
    assert.strictEqual(pairs.colors['editorBracketHighlight.foreground3'], '#0000ff');
    manager.registerTheme({
        id: 'bracket-only', name: 'Bracket', type: 'dark', colors: {},
        editor: { syntax: { bracket: { color: 'abcdef' } } }
    }, true);
    assert.strictEqual(defined.get('bracket-only').colors['editorBracketHighlight.foreground1'], '#abcdef');
    assert.strictEqual(defined.get('bracket-only').colors['editorBracketHighlight.foreground2'], undefined);
    // Builtins keep their editor look: names in the text colour.
    for (const theme of manager.themes.values()) {
        if (!manager.builtinThemeIds.includes(theme.id)) continue;
        const syntax = theme.editor.syntax || {};
        if (syntax.variable) assert.strictEqual(hex(syntax.variable.color), theme.editor.foreground.toLowerCase(), `${theme.id}: variable`);
    }

    // The previews draw brackets from the same rule, with Monaco's own colours by editor base.
    // (copied out of the vm context, whose arrays have another prototype)
    const drawn = (editor, type) => [...manager.bracketColorsAsDrawn({ type, editor })];
    assert.deepStrictEqual(drawn({ bracketPairs: ['ff0000'], syntax: { bracket: { color: 'abcdef' } } }), ['#ff0000', '#da70d6', '#179fff']);
    assert.deepStrictEqual(drawn({ syntax: { bracket: { color: 'abcdef' } } }), ['#abcdef', '#da70d6', '#179fff']);
    assert.deepStrictEqual(drawn({ base: 'vs' }), ['#0431fa', '#319331', '#7b3814']);
    // A light theme on a dark base (Sakura) gets the dark base's colours.
    assert.deepStrictEqual(drawn({ base: 'vs-dark' }, 'light'), ['#ffd700', '#da70d6', '#179fff']);
}

// #87: drawn without the GPU, a playing background video halved the editor's scroll frame rate.
// That is detected (the user is then asked, settings.js), and the video still plays until they
// answer. Any GPU, or no way to ask, counts as GPU drawing.
function testSoftwareRenderingIsDetected() {
    const software = createHarness({ webgl: null }).manager;
    assert.strictEqual(software._isSoftwareRendering(), true);
    assert.strictEqual(software._isBackgroundAnimated(), true, 'the video is the user\'s choice');
    const gpu = createHarness({ webgl: { getExtension: () => null } }).manager;
    assert.strictEqual(gpu._isSoftwareRendering(), false);
    assert.strictEqual(createHarness().manager._isSoftwareRendering(), false, 'no canvas to ask: as with the GPU');
}

async function testStillBackgrounds() {
    const harness = createHarness({ useTokens: true, state: new Map([['video-posters', { [`${ASSET}.webm`]: `${ASSET}.webp` }]]) });
    const manager = harness.manager;
    await manager._loadPosters();
    const attrs = new Map();
    const listeners = [];
    const video = {
        getAttribute: n => attrs.get(n) ?? null, setAttribute: (n, v) => attrs.set(n, v), hasAttribute: n => attrs.has(n),
        removeAttribute: n => attrs.delete(n), pause() {}, load() {}, set src(v) { attrs.set('src', v); },
        addEventListener: (type, fn) => listeners.push([type, fn])
    };
    const shown = () => Object.fromEntries(attrs);
    let animated = false;
    manager._isBackgroundAnimated = () => animated;

    manager._setBackgroundSource(video, 'assets/backgrounds/nord.webm');
    assert.deepStrictEqual(shown(), { poster: 'assets/backgrounds/posters/nord.webp' }, 'bundled: its picture, no video');
    manager._setBackgroundSource(video, `${ASSET}.webm`);
    assert.deepStrictEqual(shown(), { poster: `${ASSET}.webp` }, 'own video with a kept frame');
    manager._setBackgroundSource(video, 'https://example.com/a.webm');
    assert.deepStrictEqual(shown(), { src: 'https://example.com/a.webm' }, 'one nothing is known about: the paused video');
    assert.strictEqual(listeners.length, 0, 'and no frame of it is kept');
    manager._setBackgroundSource(video, `${ASSET}.mp4`);
    assert.deepStrictEqual([shown().src, listeners.map(l => l[0])], [`${ASSET}.mp4`, ['loadeddata']], 'own video seen for the first time');

    animated = true;
    manager._setBackgroundSource(video, 'assets/backgrounds/nord.webm');
    assert.deepStrictEqual(shown(), { src: 'assets/backgrounds/nord.webm' });
    animated = false;
    manager._setBackgroundSource(video, 'assets/backgrounds/nord.webm');
    assert.deepStrictEqual(shown(), { poster: 'assets/backgrounds/posters/nord.webp' }, 'turned off: the video goes');
    for (const name of fs.readdirSync(path.join(__dirname, '../../src/assets/backgrounds')).filter(f => /\.(webm|mp4)$/.test(f))) {
        assert.ok(fs.existsSync(path.join(__dirname, '../../src', manager._posterOf('assets/backgrounds/' + name))), 'a picture of ' + name);
    }
}

async function testAssetUrlIsAValidBackground() {
    const harness = createHarness({ useTokens: true });
    const { ThemeTokens } = harness;
    assert.ok(ThemeTokens.isVideoBackground(`${ASSET}.webm`) && ThemeTokens.isVideoBackground(`${ASSET}.mp4#t=1`));
    assert.ok(!ThemeTokens.isVideoBackground(`${ASSET}.png`));
    const imported = harness.manager.importTheme(JSON.stringify({ id: 'shared', name: 'Shared', colors: { appBackground: `${ASSET}.png` } }));
    assert.strictEqual(imported.success, true, 'a theme file naming a stored asset imports');
    await imported.persistence;

    const boot = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'boot.js'), 'utf8');
    const localUrl = vm.runInNewContext(`(${/function localUrl\(url\) \{[\s\S]*?\r?\n\}/.exec(boot)[0]})`);
    assert.strictEqual(localUrl(`${ASSET}.webm#t=1`), `${ASSET}.webm#t=1`);
    const set = {};
    ThemeTokens.applyValue({ style: { setProperty(name, value) { set[name] = value; } } }, 'appBackground', `${ASSET}.png`);
    assert.strictEqual(set['--app-bg-image'], `url('${ASSET}.png')`);
}

/** Run a case whose write fails on purpose without printing the expected error. */
async function quietly(fn) {
    const { error, warn } = console;
    console.error = console.warn = () => { };
    try { await fn(); } finally { console.error = error; console.warn = warn; }
}

(async () => {
    await testSerializedImmutableSaves();
    await testLegacyMigrationAndBackgroundReset();
    await testLegacyStateShapeUpgrade();
    await quietly(testMigrationKeepsLegacyOnWriteFailure);
    await testCanonicalImportAndBuiltinGuard();
    await testBackgroundQueueMergesWithThemeSave();
    await testAssetMigrationSharesBackgroundQueue();
    await quietly(testSaveFailurePropagates);
    await testPortableExport();
    await testPortableExportOfStoredAsset();
    await testOldAssetUrlsAreKept();
    testMonacoColorsAreHex();
    testSyntaxColorsReachMonaco();
    testSoftwareRenderingIsDetected();
    await testStillBackgrounds();
    await testAssetUrlIsAValidBackground();
    console.log('theme-manager tests passed');
})().catch((error) => {
    console.error(error.stack || error);
    process.exitCode = 1;
});
