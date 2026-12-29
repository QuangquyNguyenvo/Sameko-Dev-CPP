#!/usr/bin/env node
'use strict';

/*
 * GUI checks against the real Electron/Monaco app, in one launch on a throwaway
 * profile: boot (window, Monaco, theme tokens), editor-state regressions, and
 * one Build & Run of a real program through the bundled g++.
 * Page errors and failed resource loads are collected for the whole session.
 *
 *   node test/gui/app.js     (npm run test:gui; also part of npm test)
 *   KEEP_PROFILE=1               keep the temp profile (it is kept anyway on failure)
 *   SMOKE_SHOT=1                 save a screenshot to plans/_smoke-artifacts/
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const { launchOptions } = require('../helpers/app');

const ROOT = path.resolve(__dirname, '..', '..');
const profile = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-gui-')));
let app;
let failed = 0;
let passed = 0;

async function check(name, test) {
    try {
        await test();
        passed++;
        console.log('  PASS  ' + name);
    } catch (error) {
        failed++;
        console.log('  FAIL  ' + name + '\n        ' + error.message);
    }
}

async function dropFiles(page, selector, files) {
    const box = await page.locator(selector).boundingBox();
    assert.ok(box && box.width > 0 && box.height > 0, selector + ' is visible');
    const session = await page.context().newCDPSession(page);
    try {
        // CDP creates real disk-backed Files, exercising the preload path bridge too.
        for (const type of ['dragEnter', 'dragOver', 'drop']) {
            await session.send('Input.dispatchDragEvent', {
                type,
                x: Math.round(box.x + box.width / 2),
                y: Math.round(box.y + box.height / 2),
                data: { items: [], files, dragOperationsMask: 1 }
            });
        }
    } finally {
        await session.detach();
    }
}

async function main() {
    console.log('Sameko GUI tests');
    const failedRequests = [];
    const pageErrors = [];
    const consoleErrors = [];
    app = await _electron.launch(launchOptions(profile));
    // Every window, the splash included, from the moment it opens.
    const wire = (w) => {
        w.on('requestfailed', req => failedRequests.push(req.url() + '  <- ' + (req.failure()?.errorText || '?')));
        w.on('pageerror', error => pageErrors.push(error.message));
        w.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
    };
    app.windows().forEach(wire);
    app.on('window', wire);

    let page;
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
        page = app.windows().find(window => window.url().includes('index.html'));
        if (page) break;
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(page, 'main window (index.html) opened');
    // A listener turns on file-chooser interception now, long before the template
    // import clicks: enabled lazily, it can lose the race and let a native dialog open.
    page.on('filechooser', () => { });
    await page.waitForFunction(() => typeof App !== 'undefined' && App.ready, null, { timeout: 60000 });
    await page.evaluate(async () => {
        // A wide terminal below: in a new install's column the lines these checks read would wrap.
        Dock.apply(DockModel.fromLegacy({ terminalDocked: true }));
        await ensureMonaco();
        if (!App.tabs.length) newFile();
    });

    // ---- boot ---------------------------------------------------------------
    await check('app name and isolated user profile', async () => {
        const info = await app.evaluate(({ app }) => ({ name: app.getName(), userData: app.getPath('userData') }));
        assert.equal(info.name, 'sameko-dev-cpp', 'app name names the userData folder');
        assert.equal(path.resolve(info.userData), path.resolve(profile));
    });

    await check('Monaco mounted and theme tokens resolve', async () => {
        await page.waitForSelector('.monaco-editor', { timeout: 30000, state: 'attached' });
        const probe = await page.evaluate(() => {
            const cs = getComputedStyle(document.documentElement);
            return {
                variant: document.documentElement.getAttribute('data-theme-variant'),
                // Tokens actually emitted for builtin themes (not --bg-base/--bg-surface).
                empty: ['--bg-panel', '--editor-bg', '--text-primary'].filter(t => !cs.getPropertyValue(t).trim())
            };
        });
        assert.deepEqual(probe.empty, [], 'empty tokens');
        assert.ok(probe.variant === 'dark' || probe.variant === 'light', 'data-theme-variant=' + probe.variant);
    });

    if (process.env.SMOKE_SHOT) {
        const dir = path.join(ROOT, 'plans', '_smoke-artifacts');
        fs.mkdirSync(dir, { recursive: true });
        await page.screenshot({ path: path.join(dir, 'main-window-' + process.platform + '.png') });
    }

    // ---- editor state -------------------------------------------------------
    await check('template import survives delayed editor initialization', async () => {
        const content = '// Imported before the mini editor is ready\nint main() {}\n';
        const fixture = path.join(profile, 'template.cpp');
        fs.writeFileSync(fixture, content);
        await page.evaluate(() => {
            // Hold the dependency promise to exercise a slow first Monaco load.
            window.originalTemplateLoader = ensureMonaco;
            ensureMonaco = () => new Promise(resolve => { window.releaseTemplateLoader = resolve; });
            openSettings();
            document.querySelector('.settings-tab[data-tab="template"]').click();
        });
        try {
            const [chooser] = await Promise.all([
                page.waitForEvent('filechooser', { timeout: 10000 }),
                page.locator('#btn-import-template-from-file').click()
            ]);
            await chooser.setFiles(fixture);
            await page.waitForFunction(expected => document.getElementById('set-template').value === expected,
                content, { timeout: 5000 });
        } finally {
            await page.evaluate(() => {
                ensureMonaco = window.originalTemplateLoader;
                window.releaseTemplateLoader();
                delete window.originalTemplateLoader;
                delete window.releaseTemplateLoader;
            });
        }
        await page.waitForFunction(() => templateEditor !== null);
        assert.equal(await page.evaluate(() => templateEditor.getValue()), content);
        await page.evaluate(() => closeSettings());
    });

    await check('an empty saved template creates a blank file', async () => {
        const value = await page.evaluate(async () => {
            openSettings();
            templateEditor.setValue('');
            await saveSettingsAndClose();
            newFile();
            return App.editor.getValue();
        });
        assert.equal(value, '');
        const settings = JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8'));
        assert.equal(settings.template.code, '');
    });

    await check('reopening Settings preserves the blank template', async () => {
        const values = await page.evaluate(() => {
            openSettings();
            const result = [document.getElementById('set-template').value, templateEditor.getValue()];
            closeSettings();
            return result;
        });
        assert.deepEqual(values, ['', '']);
    });

    await check('Settings › Snippets lists built-ins and marks hidden ones', async () => {
        const rows = await page.evaluate(() => {
            const saved = App.settings.hiddenSnippets;
            App.settings.hiddenSnippets = ['cout'];
            renderSnippetsList();
            const row = t => document.querySelector(`#snippets-list [data-builtin-trigger="${t}"]`);
            const result = [row('cout')?.classList.contains('is-hidden'), row('cin')?.classList.contains('is-hidden')];
            App.settings.hiddenSnippets = saved;
            renderSnippetsList();
            return result;
        });
        assert.deepEqual(rows, [true, false]);
    });

    await check('user snippets are suggested mid-line, and a copied `all` inside sort(...)', async () => {
        const labels = await page.evaluate(async () => {
            const saved = App.settings.snippets;
            App.settings.snippets = [
                { trigger: 'myll', content: 'long long', name: 'll' },
                { trigger: 'all', content: '${1:v}.begin(), ${1:v}.end()', name: 'all copy' },
            ];
            const suggest = async (text) => {
                App.editor.getModel().setValue(text);
                const line = App.editor.getModel().getLineCount();
                App.editor.setPosition({ lineNumber: line, column: App.editor.getModel().getLineMaxColumn(line) });
                App.editor.focus();
                App.editor.trigger('test', 'editor.action.triggerSuggest', {});
                for (let i = 0; i < 60; i++) {
                    await new Promise(r => setTimeout(r, 100));
                    const rows = [...document.querySelectorAll('.suggest-widget.visible .monaco-list-row .label-name')];
                    if (rows.length) {
                        App.editor.trigger('test', 'hideSuggestWidget', {});
                        return rows.map(r => r.textContent);
                    }
                }
                return [];
            };
            newFile();
            const result = [
                (await suggest('vector<myl')).includes('myll'),
                (await suggest('int main() {\n    sort(al')).includes('all'),
            ];
            App.settings.snippets = saved;
            return result;
        });
        assert.deepEqual(labels, [true, true]);
    });

    await check('clangd lists the members after `v.` on a vector', async () => {
        const labels = await page.evaluate(async () => {
            newFile();
            App.editor.getModel().setValue('#include <vector>\nint main() {\n    std::vector<int> v;\n    v.');
            App.editor.setPosition({ lineNumber: 4, column: 7 });
            App.editor.focus();
            // Until clangd has read <vector> it answers with the words of the file. An open list is
            // not asked again, so close it and ask anew until the members arrive (up to ~45 s).
            let rows = [];
            for (let attempt = 0; attempt < 15; attempt++) {
                App.editor.trigger('test', 'hideSuggestWidget', {});
                App.editor.trigger('test', 'editor.action.triggerSuggest', {});
                for (let i = 0; i < 30; i++) {
                    await new Promise(r => setTimeout(r, 100));
                    rows = [...document.querySelectorAll('.suggest-widget.visible .monaco-list-row .label-name')]
                        .map(r => r.textContent.trim());
                    if (rows.some(r => r.startsWith('back('))) break;
                }
                if (rows.some(r => r.startsWith('back('))) break;
            }
            App.editor.trigger('test', 'hideSuggestWidget', {});
            return rows;
        });
        assert.ok(labels.some(l => l.startsWith('back(')), 'members of std::vector: ' + JSON.stringify(labels.slice(0, 5)));
    });

    await check('Enter after a fully typed #include starts a new line; on a partial name it takes the suggestion', async () => {
        // clangd (warm from the check above) answers `stdc++.h>` late, once the `>` is typed by hand.
        // With acceptSuggestionOnEnter 'on' that identical suggestion swallowed the Enter.
        const reset = () => page.evaluate(() => { const e = App.editor; e.setValue(''); e.focus(); });
        const texts = [];
        for (const pause of [0, 1500, 0]) {
            await reset();
            await page.keyboard.type('#include <bits/stdc++.h>', { delay: 5 });
            await page.waitForTimeout(pause);
            await page.keyboard.press('Enter');
            await page.waitForTimeout(300);
            texts.push(await page.evaluate(() => App.editor.getValue().replace(/\r\n/g, '\n')));
        }
        assert.deepEqual(texts, Array(3).fill('#include <bits/stdc++.h>\n'));
        await reset();
        await page.keyboard.type('#include <vecto', { delay: 30 });
        await page.waitForFunction(() => [...document.querySelectorAll('.suggest-widget.visible .monaco-list-row')]
            .some(r => /vector/.test(r.getAttribute('aria-label'))), null, { timeout: 20000 });
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => /#include <vector>?/.test(App.editor.getValue()), null, { timeout: 5000 });
        assert.match(await page.evaluate(() => App.editor.getValue()), /^#include <vector>?$/, 'Enter took the suggestion');
    });

    await check('with IntelliSense off nothing pops up while typing; Tab and Ctrl+Space still give snippets', async () => {
        const saved = await page.evaluate(() => ({ ...App.settings.editor }));
        const start = (name) => page.evaluate((name) => {
            const editor = name === 'template' ? templateEditor : App.editor;
            editor.setValue('int main() {\n    ');
            editor.setPosition({ lineNumber: 2, column: 5 });
            editor.focus();
        }, name);
        const popup = () => page.evaluate(() => !!document.querySelector('.suggest-widget.visible .monaco-list-row'));
        const typed = async (name, expected = false) => {
            await start(name);
            await page.keyboard.type('fo', { delay: 50 });
            // Opening is waited for: with IntelliSense on the list waits for clangd too, slow to start
            // on a runner. Staying shut takes a second.
            if (expected) await page.waitForFunction(() => !!document.querySelector('.suggest-widget.visible .monaco-list-row'), null, { timeout: 15000 }).catch(() => { });
            else await page.waitForTimeout(1000);
            const shown = await popup();
            await page.keyboard.press('Escape');
            return shown;
        };
        const save = (changes) => page.evaluate(async (changes) => {
            openSettings();
            for (const [id, on] of Object.entries(changes)) document.getElementById(id).checked = on;
            await saveSettingsAndClose();
        }, changes);
        try {
            await page.evaluate(() => newFile());
            await save({ 'set-intellisense': true, 'set-snippets-enabled': true });
            // Typed again when the first list never came (seen once on a slow runner), saying what was there.
            if (!await typed('main', true)) {
                console.log('        no list at first: ' + JSON.stringify(await page.evaluate(() => ({
                    text: App.editor.getValue(), focused: App.editor.hasTextFocus(), intellisense: App.settings.editor.intellisense,
                    active: document.activeElement?.className, widget: document.querySelector('.suggest-widget')?.className,
                }))));
                assert.equal(await typed('main', true), true, 'on: the list opens');
            }
            await save({ 'set-intellisense': false });
            assert.equal(await typed('main'), false, 'off: nothing opens');
            await start('main');
            await page.keyboard.type('for');
            await page.keyboard.press('Tab');
            await page.waitForFunction(() => App.editor.getValue().includes('for('), null, { timeout: 5000 });
            await start('main');
            await page.keyboard.type('fo');
            await page.evaluate(() => App.editor.trigger('test', 'editor.action.triggerSuggest', {}));
            await page.waitForFunction(() => document.querySelector('.suggest-widget.visible .monaco-list-row'), null, { timeout: 5000 });
            await page.keyboard.press('Escape');
            await page.evaluate(() => { openSettings(); document.querySelector('.settings-tab[data-tab="template"]').click(); });
            await page.waitForFunction(() => templateEditor !== null);
            assert.equal(await typed('template'), false, 'off: the template editor');
            await page.evaluate(() => closeSettings());
            await save({ 'set-snippets-enabled': false });
            await start('main');
            await page.keyboard.type('for');
            await page.keyboard.press('Tab');
            await page.waitForTimeout(500);
            assert.equal(await page.evaluate(() => App.editor.getValue().includes('for(')), false, 'snippets off: Tab is a tab');
        } finally {
            await page.evaluate(async (saved) => {
                closeSettings();
                App.settings.editor = saved;
                await saveSettings();
                applySettings();
            }, saved);
        }
    });

    await check('indentation follows each file: tabs, spaces, and the setting for a new file', async () => {
        const tabbed = path.join(profile, 'tab-indented.cpp');
        fs.writeFileSync(tabbed, 'int main() {\n\tif (1) {\n\t\treturn 0;\n\t}\n}\n');
        const values = await page.evaluate(async (file) => {
            await openFileFromPath(file);
            const tabFile = App.editor.getModel().getOptions().insertSpaces;
            const tabStatus = document.getElementById('status-indent').textContent;
            newFile('txt');
            const empty = App.editor.getModel().getOptions().insertSpaces;
            const emptyStatus = document.getElementById('status-indent').textContent;
            return { tabFile, tabStatus, empty, emptyStatus };
        }, tabbed);
        assert.deepEqual(values, { tabFile: false, tabStatus: 'Tab Size: 4', empty: true, emptyStatus: 'Spaces: 4' });
    });

    await check('disabling Performance Mode restores bracket colors in both editors', async () => {
        const values = await page.evaluate(() => {
            openSplit();
            App.settings.appearance.performanceMode = true;
            applySettings();
            App.settings.appearance.performanceMode = false;
            applySettings();
            return [App.editor, App.editor2].map(editor => ({
                brackets: editor.getOption(monaco.editor.EditorOption.bracketPairColorization).enabled,
                smoothScroll: editor.getOption(monaco.editor.EditorOption.smoothScrolling)
            }));
        });
        assert.deepEqual(values, [
            { brackets: true, smoothScroll: false },
            { brackets: true, smoothScroll: false }
        ]);
    });

    await check('applying settings keeps minimaps disabled while split', async () => {
        const enabled = await page.evaluate(() => {
            App.settings.editor.minimap = true;
            App.settings.appearance.performanceMode = false;
            applySettings();
            return [App.editor, App.editor2].map(editor => editor.getOption(monaco.editor.EditorOption.minimap).enabled);
        });
        assert.deepEqual(enabled, [false, false]);
    });

    await check('Scroll Beyond Last Line is configurable, applied to both editors, and persisted', async () => {
        const values = await page.evaluate(async () => {
            openSettings();
            const toggle = document.getElementById('set-scrollBeyondLastLine');
            const isAfterIndentWithTabs = toggle.closest('.setting-row').previousElementSibling
                .querySelector('#set-indentWithTabs') !== null;
            toggle.checked = true;
            await saveSettingsAndClose();
            openSplit();
            const enabled = [App.editor, App.editor2].map(editor =>
                editor.getOption(monaco.editor.EditorOption.scrollBeyondLastLine));
            openSettings();
            const checkedAfterReopen = toggle.checked;
            toggle.checked = false;
            await saveSettingsAndClose();
            const disabled = [App.editor, App.editor2].map(editor =>
                editor.getOption(monaco.editor.EditorOption.scrollBeyondLastLine));
            return { isAfterIndentWithTabs, enabled, checkedAfterReopen, disabled };
        });
        assert.deepEqual(values, {
            isAfterIndentWithTabs: true,
            enabled: [true, true],
            checkedAfterReopen: true,
            disabled: [false, false]
        });
        const settings = JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8'));
        assert.equal(settings.editor.scrollBeyondLastLine, false);
    });

    await check('Save in Settings keeps font sizes zoomed with Ctrl+wheel and a scale set with Ctrl+=', async () => {
        // Ctrl+wheel as far as it goes over the editor and over the terminal. The Settings sliders
        // were 10-24 px while the wheel went to 8-40 (8-30 for panels): Save cut a zoomed size.
        await page.evaluate(() => Dock.show('terminal'));
        const zoom = async (selector, read, up) => {
            const box = await page.locator(selector).first().boundingBox();
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await page.keyboard.down('Control');
            for (let i = 0; i < 40; i++) await page.mouse.wheel(0, up ? -100 : 100);
            await page.keyboard.up('Control');
            await page.waitForTimeout(100);
            return page.evaluate(read);
        };
        const editorFont = () => App.settings.editor.fontSize;
        const panelFont = () => App.settings.execution.panelFontSize;
        const sliders = await page.evaluate(() => ['set-fontSize', 'set-panelFontSize'].map(id => {
            const slider = document.getElementById(id);
            return [Number(slider.min), Number(slider.max)];
        }));
        const saved = async () => {
            await page.evaluate(async () => { openSettings(); await saveSettingsAndClose(); });
            return page.evaluate(() => [App.settings.editor.fontSize, App.settings.execution.panelFontSize]);
        };
        try {
            const largest = [await zoom('#editor-container', editorFont, true), await zoom('#terminal-section', panelFont, true)];
            assert.deepEqual(largest, [sliders[0][1], sliders[1][1]], 'Ctrl+wheel stops where the sliders end');
            assert.deepEqual(await saved(), largest, 'Save keeps the largest sizes');
            const smallest = [await zoom('#editor-container', editorFont, false), await zoom('#terminal-section', panelFont, false)];
            assert.deepEqual(smallest, [sliders[0][0], sliders[1][0]], 'Ctrl+wheel stops where the sliders start');
            assert.deepEqual(await saved(), smallest, 'Save keeps the smallest sizes');

            await page.evaluate(() => openSettings());
            await page.keyboard.press('ControlOrMeta+=');
            const scale = await page.evaluate(() => [App.settings.appearance.uiScale, document.getElementById('set-uiScale').value]);
            assert.notEqual(scale[0], 'auto');
            assert.equal(scale[1], String(scale[0]), 'Settings shows the new scale');
            await page.evaluate(() => saveSettingsAndClose());
            assert.equal(await page.evaluate(() => App.settings.appearance.uiScale), scale[0]);
        } finally {
            // The later checks read the terminal and drag by coordinates.
            await page.keyboard.up('Control');
            await page.evaluate(async () => {
                closeSettings();
                App.settings.editor.fontSize = 14; App.settings.execution.panelFontSize = 13;
                App.settings.appearance.uiScale = 'auto';
                applySettings(); await saveSettings();
            });
        }
    });

    await check('A touchpad pinch zooms by its travel, laying the editor out once per frame (#119)', async () => {
        const result = await page.evaluate(async () => {
            const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
            const target = document.querySelector('#editor-container .monaco-editor');
            const pinch = (deltaY, count) => {
                for (let i = 0; i < count; i++) target.dispatchEvent(new WheelEvent('wheel', { deltaY, ctrlKey: true, bubbles: true, cancelable: true }));
            };
            const before = App.settings.editor.fontSize;
            const update = App.editor.updateOptions;
            let layouts = 0;
            App.editor.updateOptions = function (options) { layouts++; return update.call(this, options); };
            try {
                pinch(-1, 40);
                const zoomedIn = App.settings.editor.fontSize - before;
                await frame();
                const shown = App.editor.getOption(monaco.editor.EditorOption.fontSize) - before;
                const once = layouts;
                pinch(0, 5);
                const still = App.settings.editor.fontSize - before;
                pinch(1, 40);
                await frame();
                return { zoomedIn, shown, once, still, back: App.settings.editor.fontSize - before };
            } finally {
                delete App.editor.updateOptions;
            }
        });
        assert.deepEqual(result, { zoomedIn: 4, shown: 4, once: 1, still: 4, back: 0 });
    });

    await check('Line Height follows the font size, reaches both editors and is saved (#117)', async () => {
        const result = await page.evaluate(async () => {
            const heights = () => [App.editor, App.editor2].filter(Boolean).map(e => e.getOption(monaco.editor.EditorOption.lineHeight));
            const slider = document.getElementById('set-lineHeight');
            if (!App.isSplit) openSplit();
            const before = heights();
            openSettings();
            await saveSettingsAndClose();
            const untouched = [App.settings.editor.lineHeight, heights()];
            openSettings();
            slider.value = '2';
            slider.oninput();
            const label = document.getElementById('val-lineHeight').textContent;
            await saveSettingsAndClose();
            const double = heights();
            openSettings();
            const reopened = slider.value;
            slider.value = String(DEFAULT_LINE_HEIGHT);
            await saveSettingsAndClose();
            return { before, untouched, label, double, reopened, font: App.settings.editor.fontSize, after: heights(), saved: App.settings.editor.lineHeight };
        });
        assert.deepEqual(result.untouched, [0, result.before], 'saving without touching it changes nothing');
        assert.equal(result.label, '2×');
        assert.deepEqual(result.double, [result.font * 2, result.font * 2]);
        assert.equal(result.reopened, '2');
        assert.deepEqual(result.after, result.before);
        assert.equal(result.saved, 0);
    });

    await check('Alt+Z unwraps a text file on its own, and code by the setting', async () => {
        const input = path.join(profile, 'long-input.txt');
        fs.writeFileSync(input, Array.from({ length: 4000 }, (_, i) => i).join(' ') + '\n');
        const wrapOf = () => page.evaluate(() => getActiveEditor().getOption(monaco.editor.EditorOption.wordWrap));
        const altZ = async () => { await page.evaluate(() => getActiveEditor().focus()); await page.keyboard.press('Alt+z'); };
        const codeTab = await page.evaluate(async () => {
            if (App.isSplit) closeSplit({ keep: 1 });
            await newFile('cpp');
            return App.activeTabId;
        });
        try {
            await page.evaluate(file => openFileFromPath(file), input);
            const text = [await wrapOf()];
            await altZ();
            text.push(await wrapOf(), await page.evaluate(() => App.settings.editor.wordWrap));
            await altZ();
            text.push(await wrapOf());
            assert.deepEqual(text, ['on', 'off', false, 'on'], 'the text file: wrapped, unwrapped alone, wrapped again');

            await page.evaluate(id => setActive(id), codeTab);
            const code = [await wrapOf()];
            await altZ();
            code.push(await wrapOf(), await page.evaluate(() => [App.settings.editor.wordWrap, document.getElementById('set-wordWrap').checked]));
            await altZ();
            code.push(await wrapOf());
            assert.deepEqual(code, ['off', 'on', [true, true], 'off'], 'code follows Settings › Word Wrap');
        } finally {
            await page.evaluate(async ({ file, codeTab }) => {
                App.settings.editor.wordWrap = false;
                for (const tab of App.tabs.filter(t => t.path === file || t.id === codeTab)) await closeTab(tab.id, { quiet: true });
                applySettings();
            }, { file: input, codeTab });
        }
    });

    await check('Settings › Export and Import carry settings, shortcuts, snippets and themes, not this computer\'s compiler paths', async () => {
        const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
        const exported = await page.evaluate(async (pixel) => {
            await loadScript('renderer/ui/settings-profile.js');
            const before = await SettingsProfile.collect({ withMedia: true });
            const theme = JSON.parse(ThemeManager.exportTheme('kawaii-dark'));
            Object.assign(theme.meta, { id: 'profile-test', name: 'Profile Test' });
            theme.colors.appBackground = pixel;
            await ThemeManager.importTheme(JSON.stringify(theme)).persistence;
            App.settings.editor.fontSize = 17;
            App.settings.compiler.extraFlags = '-DPROFILE_TEST';
            App.settings.keymap = 'clion';
            App.settings.keymaps = { clion: { formatCode: 'Ctrl+Alt+F9' } };
            App.settings.snippets = [...App.settings.snippets, { trigger: 'proftest', name: 'Profile test', content: 'int x;', lang: 'cpp' }];
            App.settings.languages = { python: { path: 'C:/here/python.exe' } };
            await saveSettings();
            return {
                before,
                full: await SettingsProfile.collect({ withMedia: true }),
                lean: await SettingsProfile.collect({ withMedia: false }),
                // Saved compiler paths of Other Languages survive loading settings.json (they were dropped).
                loadedLanguages: settingsFromSaved({ languages: { python: { path: 'p' } } }).languages,
                problems: [SettingsProfile.problemWith({}), SettingsProfile.problemWith({ format: SettingsProfile.FORMAT, version: 99, settings: {} })]
            };
        }, pixel);
        const { full, lean } = exported;
        const themeIn = data => data.themes.find(t => t.meta.id === 'profile-test');
        assert.equal(full.settings.editor.fontSize, 17);
        assert.equal(full.settings.keymap, 'clion');
        assert.equal(full.settings.languages, undefined, 'compiler paths stay on this computer');
        assert.equal(full.settings.windowBounds, undefined);
        assert.ok(themeIn(full).colors.appBackground.startsWith('data:image/png;base64,'), 'the background is embedded');
        assert.equal(themeIn(lean).colors.appBackground, undefined, 'Leave Out drops it');
        assert.deepEqual(exported.loadedLanguages, { python: { path: 'p' } });
        assert.ok(exported.problems.every(Boolean), 'other files and newer versions are refused');

        // Another computer: other settings, no such theme, its own compiler path.
        const file = path.join(profile, 'exported-settings.json');
        fs.writeFileSync(file, JSON.stringify(full));
        await page.evaluate(async () => {
            await ThemeManager.deleteTheme('profile-test');
            App.settings.editor.fontSize = 12;
            App.settings.compiler.extraFlags = '';
            App.settings.keymap = 'default';
            App.settings.keymaps = {};
            App.settings.snippets = App.settings.snippets.filter(s => s.trigger !== 'proftest');
            App.settings.languages = { python: { path: 'D:/there/python.exe' } };
            await saveSettings();
            applySettings();
            openSettings();
            document.querySelector('.settings-tab[data-tab="backup"]').click();
        });
        assert.ok(await page.isVisible('#panel-backup #btn-import-settings'), 'Import is in Settings → Backup');

        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#btn-import-settings')]);
        await chooser.setFiles(file);
        await page.waitForSelector('#confirm-dialog.active');
        assert.match(await page.textContent('#confirm-dialog-message'), /-DPROFILE_TEST/, 'the compiler flags are named before anything changes');
        await page.click('#confirm-dialog-confirm');
        await page.waitForFunction(() => !document.getElementById('settings-profile-msg').hidden);
        const after = await page.evaluate(() => ({
            message: document.getElementById('settings-profile-msg').dataset.kind,
            fontSize: App.settings.editor.fontSize,
            editorFontSize: App.editor.getOption(monaco.editor.EditorOption.fontSize),
            form: document.getElementById('set-fontSize').value,
            keymap: App.settings.keymap,
            formatKey: getEffectiveKeybindings('clion').formatCode,
            snippet: App.settings.snippets.some(s => s.trigger === 'proftest'),
            theme: ThemeManager.themes.has('profile-test'),
            languages: App.settings.languages
        }));
        assert.deepEqual(after, {
            message: 'success', fontSize: 17, editorFontSize: 17, form: '17', keymap: 'clion', formatKey: 'Ctrl+Alt+F9',
            snippet: true, theme: true, languages: { python: { path: 'D:/there/python.exe' } }
        });
        const saved = JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8'));
        assert.equal(saved.editor.fontSize, 17);
        assert.deepEqual(saved.languages, { python: { path: 'D:/there/python.exe' } });
        const themes = JSON.parse(fs.readFileSync(path.join(profile, 'state', 'themes.json'), 'utf8'));
        assert.ok(themes.themes.find(t => (t.meta?.id || t.id) === 'profile-test').colors.appBackground.startsWith('app://app/@asset/'),
            'the imported picture is stored as a file of this profile');

        await page.evaluate(async (before) => {
            await SettingsProfile.apply(before);
            await ThemeManager.deleteTheme('profile-test');
            App.settings.languages = {};
            await saveSettings();
            closeSettings();
        }, exported.before);
    });

    await check('closing split respects Performance Mode and the minimap preference', async () => {
        const values = await page.evaluate(() => {
            const enabled = () => App.editor.getOption(monaco.editor.EditorOption.minimap).enabled;
            App.settings.appearance.performanceMode = true;
            applySettings();
            closeSplit();
            const performanceMode = enabled();
            App.settings.appearance.performanceMode = false;
            applySettings();
            const normalMode = enabled();
            App.settings.editor.minimap = false;
            applySettings();
            openSplit();
            closeSplit();
            return { performanceMode, normalMode, preferenceOff: enabled() };
        });
        assert.deepEqual(values, { performanceMode: false, normalMode: true, preferenceOff: false });
    });

    const droppedFile = path.join(profile, 'kéo file 01.cpp');
    const droppedContent = '// Opened by dragging a file\nint main() { return 42; }\n';
    fs.writeFileSync(droppedFile, droppedContent);
    await check('dropping an OS file onto Monaco opens its own tab', async () => {
        const previous = await page.evaluate(() => ({ id: App.activeTabId, content: App.editor.getValue() }));
        const url = page.url();
        await dropFiles(page, '#editor-container', [droppedFile]);
        await page.waitForFunction(file => App.tabs.find(tab => tab.id === App.activeTabId)?.path === file, droppedFile);
        const result = await page.evaluate(id => ({
            content: App.editor.getValue(),
            previous: App.tabs.find(tab => tab.id === id).content,
            language: App.editor.getModel().getLanguageId()
        }), previous.id);
        assert.deepEqual(result, { content: droppedContent, previous: previous.content, language: 'cpp' });
        assert.equal(page.url(), url);
    });

    await check('dropping an already open file preserves its unsaved draft and model', async () => {
        const originalUri = await page.evaluate(() => {
            App.editor.pushUndoStop();
            App.editor.executeEdits('regression', [{
                range: App.editor.getModel().getFullModelRange(), text: '// unsaved dropped file\n'
            }]);
            App.editor.pushUndoStop();
            return App.editor.getModel().uri.toString();
        });
        await dropFiles(page, '#editor-container', [droppedFile]);
        const result = await page.evaluate(file => ({
            count: App.tabs.filter(tab => tab.path === file).length,
            content: App.editor.getValue(),
            uri: App.editor.getModel().uri.toString()
        }), droppedFile);
        assert.deepEqual(result, { count: 1, content: '// unsaved dropped file\n', uri: originalUri });
        await page.evaluate(() => App.editor.trigger('regression', 'undo', null));
        assert.equal(await page.evaluate(() => App.editor.getValue()), droppedContent);
    });

    await check('dropping several files on the tab bar opens each in drop order', async () => {
        const files = [path.join(profile, 'data file.txt'), path.join(profile, 'readme file.md')];
        fs.writeFileSync(files[0], '1 2 3\n');
        fs.writeFileSync(files[1], '# Dropped Markdown\n');
        const url = page.url();
        await dropFiles(page, '#tabs-container', files);
        await page.waitForFunction(file => App.tabs.find(tab => tab.id === App.activeTabId)?.path === file, files[1]);
        const result = await page.evaluate(paths => ({
            order: App.tabs.filter(tab => paths.includes(tab.path)).map(tab => tab.path),
            content: App.editor.getValue(),
            language: App.editor.getModel().getLanguageId()
        }), files);
        assert.deepEqual(result, { order: files, content: '# Dropped Markdown\n', language: 'markdown' });
        assert.equal(page.url(), url);
    });

    await check('local SVG media resolves through linked directories and is sandboxed', async () => {
        const media = path.join(profile, 'media');
        fs.mkdirSync(media);
        fs.writeFileSync(path.join(media, 'image.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
        const linked = path.join(profile, 'linked media');
        fs.symlinkSync(media, linked, process.platform === 'win32' ? 'junction' : 'dir');
        const result = await page.evaluate(async file => {
            const response = await fetch(localUrl(file));
            return { status: response.status, type: response.headers.get('content-type'), policy: response.headers.get('content-security-policy') };
        }, path.join(linked, 'image.svg'));
        assert.deepEqual(result, { status: 200, type: 'image/svg+xml', policy: "sandbox; script-src 'none'" });
    });

    await check('the Input file drop still attaches input instead of opening a tab', async () => {
        const inputFile = path.join(profile, 'input data.inp');
        fs.writeFileSync(inputFile, '10 20\n');
        const before = await page.evaluate(() => {
            Dock.show('io');
            return App.tabs.length;
        });
        await dropFiles(page, '.io-panel-input', [inputFile]);
        await page.waitForFunction(file => getTabInputFile(getPreferredTabId()) === file, inputFile);
        assert.equal(await page.evaluate(() => App.tabs.length), before);
        await page.evaluate(() => setInputFile(null));
    });

    const openedFile = path.join(profile, 'concurrent.cpp');
    fs.writeFileSync(openedFile, 'int main() { return 0; }\n');
    await check('concurrent requests open only one tab per file', async () => {
        const count = await page.evaluate(async file => {
            await Promise.all(Array.from({ length: 8 }, () => openFileFromPath(file)));
            return App.tabs.filter(tab => tab.path === file).length;
        }, openedFile);
        assert.equal(count, 1);
    });

    await check('opening an existing tab preserves unsaved text and undo history', async () => {
        const result = await page.evaluate(async file => {
            const editor = App.editor;
            const model = editor.getModel();
            editor.executeEdits('regression', [{ range: model.getFullModelRange(), text: '// unsaved draft\n' }]);
            editor.pushUndoStop();
            await openFileFromPath(file);
            const sameModel = model === editor.getModel();
            const draft = editor.getValue();
            editor.trigger('regression', 'undo', null);
            return { sameModel, draft, afterUndo: editor.getValue() };
        }, openedFile);
        assert.deepEqual(result, {
            sameModel: true, draft: '// unsaved draft\n', afterUndo: 'int main() { return 0; }\n'
        });
    });

    await check('a failed file open can be retried', async () => {
        const missing = path.join(profile, 'retry.cpp');
        await page.evaluate(file => openFileFromPath(file), missing);
        fs.writeFileSync(missing, '// now exists\n');
        const count = await page.evaluate(async file => {
            await openFileFromPath(file);
            return App.tabs.filter(tab => tab.path === file).length;
        }, missing);
        assert.equal(count, 1);
    });

    await check('split dragging uses the final pointer position without overflow', async () => {
        const sizes = await page.evaluate(async () => {
            openSplit();
            await new Promise(requestAnimationFrame);
            const left = document.getElementById('editor-pane-1');
            const right = document.getElementById('editor-pane-2');
            const divider = document.getElementById('resizer-split');
            const before = left.getBoundingClientRect().width;
            const x = divider.getBoundingClientRect().x;
            divider.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: x }));
            for (let delta = 1; delta <= 100; delta++) {
                document.dispatchEvent(new MouseEvent('mousemove', { clientX: x + delta }));
            }
            document.dispatchEvent(new MouseEvent('mouseup', { clientX: x + 120 }));
            await new Promise(requestAnimationFrame);
            return {
                delta: left.getBoundingClientRect().width - before,
                overflow: left.parentElement.scrollWidth - left.parentElement.clientWidth,
                right: right.getBoundingClientRect().width
            };
        });
        assert.ok(Math.abs(sizes.delta - 120) < 2, JSON.stringify(sizes));
        assert.ok(sizes.overflow <= 1, JSON.stringify(sizes));
        assert.ok(sizes.right >= 200, JSON.stringify(sizes));
    });

    await check('closing split cancels a pending resize and reopening is balanced', async () => {
        const sizes = await page.evaluate(async () => {
            const left = document.getElementById('editor-pane-1');
            const right = document.getElementById('editor-pane-2');
            const divider = document.getElementById('resizer-split');
            const x = divider.getBoundingClientRect().x;
            divider.dispatchEvent(new MouseEvent('mousedown', { clientX: x }));
            document.dispatchEvent(new MouseEvent('mousemove', { clientX: x + 80 }));
            closeSplit();
            await new Promise(requestAnimationFrame);
            const cursor = document.body.style.cursor;
            openSplit();
            await new Promise(requestAnimationFrame);
            return { cursor, left: left.getBoundingClientRect().width, right: right.getBoundingClientRect().width };
        });
        assert.equal(sizes.cursor, '');
        assert.ok(Math.abs(sizes.left - sizes.right) < 2, JSON.stringify(sizes));
    });

    // ---- compile & run --------------------------------------------------------
    // Waits on App state, not on sleeps: buildRun() resolves once the program has
    // started; the run is over when isRunning drops and its output is 'done'.
    async function buildAndRun(code) {
        const tabId = await page.evaluate(async code => {
            if (App.isSplit) closeSplit();
            newFile();
            const tab = App.tabs.find(t => t.id === App.activeTabId);
            setTabText(tab, code);
            document.getElementById('input-area').value = '';
            document.getElementById('expected-area').value = '42';
            await ACTION_HANDLERS.buildRun();
            if (!tab.exePath) throw new Error('build failed: ' + JSON.stringify(App.problems.slice(0, 3)));
            return tab.id;
        }, code);
        await page.waitForFunction(id => !App.isRunning && App.outputByTab[id]?.state === 'done',
            tabId, { timeout: 30000 });
        return page.evaluate(() => ({
            output: document.getElementById('output-area').textContent,
            verdict: document.getElementById('output-verdict').textContent,
            stderrShown: !document.getElementById('stderr-panel').classList.contains('hidden'),
            stderr: document.getElementById('stderr-area').textContent
        }));
    }

    await check('Build & Run: stdout in Output, stderr in its own card, verdict AC', async () => {
        const noisy = await buildAndRun('#include <cstdio>\n#include <iostream>\n'
            + 'int main() { std::cout << 42 << "\\n"; std::cerr << "dbg\\n"; return 0; }\n');
        assert.deepEqual(noisy, { output: '42\n', verdict: 'AC', stderrShown: true, stderr: 'dbg\n' });
        const quiet = await buildAndRun('#include <cstdio>\nint main() { std::printf("42\\n"); return 0; }\n');
        assert.deepEqual(quiet, { output: '42\n', verdict: 'AC', stderrShown: false, stderr: '' });
    });

    await check('Show Terminal on Run off: Build & Run leaves the panels as they are', async () => {
        const setOption = (on) => page.evaluate(async on => {
            openSettings();
            document.getElementById('set-showTerminalOnRun').checked = on;
            await saveSettingsAndClose();
        }, on);
        // Among other tabs: another one is shown; a card of its own: the card is hidden.
        const hideTerminal = () => page.evaluate(() => {
            if (Dock.isShared('terminal')) Dock.show('problems');
            else Dock.hide('terminal');
        });
        const terminalShown = () => page.evaluate(() => Dock.isShown('terminal'));
        const code = '#include <cstdio>\nint main() { std::printf("42\\n"); return 0; }\n';

        await setOption(false);
        const saved = JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8'));
        assert.equal(saved.execution.showTerminalOnRun, false);
        await hideTerminal();
        assert.equal((await buildAndRun(code)).verdict, 'AC');
        assert.equal(await terminalShown(), false, 'Terminal opened although the option is off');

        await setOption(true);
        await hideTerminal();
        await buildAndRun(code);
        assert.equal(await terminalShown(), true, 'Terminal not opened with the option on');
    });

    await check('interactive by hand: replies go to the program, the run ends with the query count; no flush is warned', async () => {
        const terminal = () => page.evaluate(() => TerminalManager.getLines().map(l => l.text).join('\n'));
        const start = (code) => page.evaluate(code => {
            if (App.isSplit) closeSplit();
            newFile();
            setTabText(App.tabs.find(t => t.id === App.activeTabId), code);
            document.getElementById('input-area').value = '';
            document.getElementById('expected-area').value = '';
            ACTION_HANDLERS.buildRun();
        }, code);
        const reply = (text) => page.evaluate(text => { document.getElementById('terminal-in').value = text; return sendInput(); }, text);
        const waitFor = (re) => page.waitForFunction(src => TerminalManager.getLines().some(l => new RegExp(src).test(l.text)),
            re.source, { timeout: 30000 });

        await start('#include <iostream>\nusing namespace std;\nint main() { int a, b;\n'
            + '    cout << "? 1" << endl; cin >> a;\n    cout << "? 2" << endl; cin >> b;\n    cout << "! " << a + b << endl; }\n');
        await waitFor(/^\? 1$/);
        await reply('20');
        await waitFor(/^\? 2$/);
        await reply('22');
        await page.waitForFunction(() => !App.isRunning, null, { timeout: 10000 });
        await waitFor(/Queries: 2 \| Your replies: 2/);
        const t1 = await terminal();
        assert.match(t1, /^! 42$/m);
        assert.doesNotMatch(t1, /never flushes/);

        await start('#include <iostream>\nusing namespace std;\nint main() { int a; cout << "? 1\\n"; cin >> a; cout << "! " << a << "\\n"; }\n');
        await waitFor(/never flushes/);
        await page.waitForFunction(() => App.isRunning, null, { timeout: 10000 });
        await reply('7');
        await page.waitForFunction(() => !App.isRunning, null, { timeout: 10000 });
        assert.match(await terminal(), /Queries: 1 \| Your replies: 1/);

        // An ordinary program read from the terminal gets neither the warning nor the summary line.
        await start('#include <iostream>\nint main() { int a; std::cin >> a; std::cout << a * 2 << "\\n"; }\n');
        await page.waitForFunction(() => App.isRunning, null, { timeout: 30000 });
        await reply('21');
        await page.waitForFunction(() => !App.isRunning, null, { timeout: 10000 });
        const t3 = await terminal();
        assert.match(t3, /^42$/m);
        assert.doesNotMatch(t3, /never flushes/);
        assert.doesNotMatch(t3, /Queries:/);
    });

    if (process.platform === 'win32') {
        await check('a deep DFS runs with Large Stack; without it the crash is named, not just a number', async () => {
            // A path-shaped tree, 100,000 levels deep: Windows' 2 MB stack overflows, judges' does not.
            const dfs = '#include <bits/stdc++.h>\nusing namespace std;\nvector<int> g[100005]; int best = 0;\n'
                + 'void dfs(int u, int p, int d) { best = max(best, d); for (int v : g[u]) if (v != p) dfs(v, u, d + 1); }\n'
                + 'int main() { int n = 100000; for (int i = 1; i < n; i++) { g[i].push_back(i + 1); g[i + 1].push_back(i); }\n'
                + '    dfs(1, 0, 0); cout << best << "\\n"; }\n';
            assert.equal((await buildAndRun(dfs)).output, '99999\n');
            await page.evaluate(() => { App.settings.compiler.largeStack = false; });
            try {
                await buildAndRun(dfs);
                const terminal = await page.evaluate(() => TerminalManager.getLines().map(l => l.text).join('\n'));
                assert.match(terminal, /Exit: 3221225725/);
                assert.match(terminal, /Stack overflow \(0xC00000FD\)/);
                assert.match(terminal, /Large Stack \(256 MB\)/);
            } finally {
                await page.evaluate(() => { App.settings.compiler.largeStack = true; });
            }
        });

        // What an antivirus does to a fresh build, simulated: the .exe disappears after the build
        // (quarantine), or Windows refuses to start the file (here: not a program at all).
        await check('a build that vanished, or a program Windows will not start, is explained', async () => {
            const terminal = () => page.evaluate(() => TerminalManager.getLines().map(l => l.text).join('\n'));
            await buildAndRun('#include <cstdio>\nint main() { std::printf("42\\n"); return 0; }\n');
            const exePath = await page.evaluate(() => App.tabs.find(t => t.id === App.activeTabId).exePath);
            fs.unlinkSync(exePath);
            await page.evaluate(() => ACTION_HANDLERS.run());
            await page.waitForFunction(() => !App.isRunning, null, { timeout: 10000 });
            assert.match(await terminal(), /built a moment ago is gone: an antivirus most likely quarantined it/);

            const fake = path.join(profile, 'not-a-program.exe');
            fs.writeFileSync(fake, 'this is text, not a Windows program');
            const result = await page.evaluate((exe) => window.electronAPI.run({ exePath: exe, cwd: null }), fake);
            if (result.success === false) {
                // Run launcher not built yet: the file is spawned directly and Windows refuses it.
                assert.match(result.error, /blocked the program from starting/);
            } else {
                // Through the launcher: CreateProcess fails and its Windows error is explained.
                await page.waitForFunction(() => TerminalManager.getLines().some(l => /Windows error \d+/.test(l.text)),
                    null, { timeout: 10000 });
                assert.match(await terminal(), /not a valid Windows program/);
            }
        });
    }

    await check('a test without expected output is RAN, not AC, and is not counted as failed', async () => {
        const result = await page.evaluate(async () => {
            if (App.isSplit) closeSplit();
            newFile();
            const tab = App.tabs.find(t => t.id === App.activeTabId);
            setTabText(tab, '#include <cstdio>\nint main() { int x; if (scanf("%d", &x) == 1) printf("%d\\n", 2 * x); }\n');
            ccProblem = { name: 'RAN check', tests: [{ input: '21', output: '42' }, { input: '5', output: '' }] };
            await runAllTests();
            return {
                statuses: batchTestResults.map(r => r.status),
                summary: document.querySelector('#tests-results-list .test-results-summary')?.textContent.replace(/\s+/g, ' ').trim()
            };
        });
        assert.deepEqual(result.statuses, ['AC', 'RAN']);
        assert.match(result.summary, /1\/2/);
        assert.match(result.summary, /0 failed/);
        assert.match(result.summary, /1 not judged/);
    });

    await check('a million lines of printf output are judged within the time limit (no realtime shim in judge builds)', async () => {
        const result = await page.evaluate(async () => {
            if (App.isSplit) closeSplit();
            newFile();
            const tab = App.tabs.find(t => t.id === App.activeTabId);
            // Linked with the realtime shim this took 12.6 s on Windows; buffered, about 0.4 s.
            setTabText(tab, '#include <cstdio>\nint main() { for (int i = 0; i < 1000000; i++) printf("%d\\n", i); }\n');
            const expected = Array.from({ length: 1000000 }, (_, i) => i).join('\n') + '\n';
            ccProblem = { name: 'Heavy output check', timeLimit: 2000, tests: [{ input: '', output: expected }] };
            await runAllTests();
            return batchTestResults.map(r => ({ status: r.status, time: r.time, details: String(r.details || '').slice(0, 200) }));
        });
        assert.equal(result.length, 1);
        assert.equal(result[0].status, 'AC', JSON.stringify(result[0]));
    });

    await check('stress test: seeds the generator, stops at the first wrong test, adds it to TESTS', async () => {
        const dir = path.join(profile, 'stress');
        fs.mkdirSync(dir, { recursive: true });
        // The generator prints its own argv[1]: proof that the seed reaches it (through the run
        // launcher on Windows). The solution is wrong whenever seed % 7 == 5.
        fs.writeFileSync(path.join(dir, 'gen.cpp'), '#include <cstdio>\n#include <cstdlib>\n'
            + 'int main(int c, char** v) { long long s = c > 1 ? atoll(v[1]) : -1; printf("%lld %lld\\n", s, s % 7); }\n');
        fs.writeFileSync(path.join(dir, 'brute.cpp'), '#include <cstdio>\n'
            + 'int main() { long long s, r; if (scanf("%lld %lld", &s, &r) == 2) printf("%lld\\n", r); }\n');
        fs.writeFileSync(path.join(dir, 'sol.cpp'), '#include <cstdio>\n'
            + 'int main() { long long s, r; if (scanf("%lld %lld", &s, &r) == 2) printf("%lld\\n", r == 5 ? 4 : r); }\n');
        const result = await page.evaluate(async (sol) => {
            if (App.isSplit) closeSplit();
            await openFileFromPath(sol);
            Dock.show('stress');
            await refreshStressFiles();
            const picked = [document.getElementById('stress-gen').value, document.getElementById('stress-brute').value];
            App.settings.execution.stressTests = 200;
            await startStressTest();
            const r = Stress.run.result;
            const shown = document.getElementById('stress-main').textContent.replace(/\s+/g, ' ');
            addStressCaseToTests();
            return {
                picked, kind: r.kind, title: r.title, verdict: r.verdict, input: r.input, output: r.output,
                expected: r.expected, seed: r.seed, shown, tests: ccProblem.tests.map(t => t.input),
                busy: isBatchTesting || Stress.running
            };
        }, path.join(dir, 'sol.cpp'));
        assert.deepEqual(result.picked, ['gen.cpp', 'brute.cpp'], 'gen.cpp and brute.cpp are picked by name');
        assert.equal(result.kind, 'fail', 'result: ' + (result.title || result.kind));
        assert.equal(result.verdict, 'WA');
        const [seed, rest] = result.input.trim().split(/\s+/).map(Number);
        assert.equal(seed, result.seed, 'the generator got the seed as argv[1]');
        assert.equal(rest, 5);
        assert.equal(result.output.trim(), '4');
        assert.equal(result.expected.trim(), '5');
        assert.match(result.shown, /Your output/);
        assert.match(result.shown, /Add to tests/);
        assert.deepEqual(result.tests, [result.input], 'the failing test is now Test 1 of sol.cpp');
        assert.equal(result.busy, false, 'Run All Tests is unblocked again');
    });

    // ---- other languages: the machine's own Python (skipped without one) ------------------
    const python = (await page.evaluate(() => window.electronAPI.listLanguages())).find(l => l.id === 'python');
    if (!python || !python.found) {
        console.log('  SKIP  other languages: no Python on this machine');
    } else {
        await check('other languages: a Python file is highlighted, judged, and its syntax error goes to Problems', async () => {
            const dir = path.join(profile, 'py');
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, 'sum.py'), 'a, b = map(int, input().split())\nprint(a + b)\n');
            fs.writeFileSync(path.join(dir, 'bad.py'), 'x = 1\nprint((x, 2)\n');
            const result = await page.evaluate(async ({ sum, bad }) => {
                if (App.isSplit) closeSplit();
                await openFileFromPath(sum);
                const tab = App.tabs.find(t => t.id === App.activeTabId);
                const language = tab.model.getLanguageId();
                ccProblem = { name: 'Python check', tests: [{ input: '3 4', output: '7' }, { input: '1 1', output: '3' }] };
                await runAllTests();
                const statuses = batchTestResults.map(r => r.status);
                await openFileFromPath(bad);
                await compileOnly();
                const problems = App.problems.map(p => [p.line, p.type]);
                const status = document.getElementById('status-std')?.textContent;
                await renderLanguageSettings();
                const rows = [...document.querySelectorAll('#languages-list .language-row')].map(r => r.textContent.replace(/\s+/g, ' ').trim());
                return { language, statuses, problems, status, rows };
            }, { sum: path.join(dir, 'sum.py'), bad: path.join(dir, 'bad.py') });
            assert.equal(result.language, 'python');
            assert.deepEqual(result.statuses, ['AC', 'WA']);
            assert.deepEqual(result.problems, [[2, 'error']], 'the unclosed ( on line 2');
            assert.equal(result.status, 'Python');
            assert.equal(result.rows.length, 7, 'one row per language');
            assert.ok(result.rows.some(r => r.startsWith('Python') && !/Not found/.test(r)), 'Python is found: ' + result.rows.join(' | '));
        });
    }

    // ---- find widget, Escape, fonts -------------------------------------------------
    await check('find widget: buttons use browser tooltips and Close stays clickable (#71)', async () => {
        await page.evaluate(() => { if (App.isSplit) closeSplit(); newFile(); App.editor.focus(); });
        await page.keyboard.press('ControlOrMeta+KeyF');
        await page.waitForSelector('#editor-container .find-widget.visible');
        const close = page.locator('#editor-container .find-widget.visible .codicon-widget-close');
        await close.hover();
        await page.waitForTimeout(1200);   // longer than Monaco's hover delay
        const state = await page.evaluate(() => {
            const button = document.querySelector('#editor-container .find-widget .codicon-widget-close');
            const r = button.getBoundingClientRect();
            const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return {
                title: button.title,
                monacoHover: !!document.querySelector('.context-view .monaco-hover'),
                closeOnTop: !!(top && top.closest('.find-widget'))
            };
        });
        assert.ok(state.title.startsWith('Close'), 'browser tooltip: ' + state.title);
        assert.deepEqual({ monacoHover: state.monacoHover, closeOnTop: state.closeOnTop }, { monacoHover: false, closeOnTop: true });
        await close.click();
        await page.waitForFunction(() => !document.querySelector('#editor-container .find-widget.visible'), null, { timeout: 5000 });
    });

    await check('Escape in a Settings editor closes its find widget first, then Settings', async () => {
        await page.evaluate(() => {
            openSettings();
            document.querySelector('.settings-tab[data-tab="template"]').click();
            initTemplateEditor();
            templateEditor.focus();
        });
        await page.keyboard.press('ControlOrMeta+KeyF');
        await page.waitForSelector('#template-editor-container .find-widget.visible');
        const state = () => page.evaluate(() => ({
            settings: document.getElementById('settings-overlay').classList.contains('show'),
            find: !!document.querySelector('#template-editor-container .find-widget.visible')
        }));
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.querySelector('#template-editor-container .find-widget.visible'));
        assert.deepEqual(await state(), { settings: true, find: false });
        await page.evaluate(() => templateEditor.focus());
        await page.keyboard.press('Escape');
        assert.deepEqual(await state(), { settings: false, find: false });
    });

    await check('Vietnamese letters come from the bundled fonts, not Arial or Consolas', async () => {
        const text = 'Đọc dữ liệu: ạ ả ấ ầ ẩ ẫ ậ ắ ằ ẳ ẵ ặ ẹ ẻ ẽ ế ề ể ễ ệ ỉ ị ọ ỏ ố ồ ổ ỗ ộ ớ ờ ở ỡ ợ ụ ủ ứ ừ ử ữ ự ỳ ỵ ỷ ỹ ă â đ ơ ư Ă Đ Ơ Ư';
        const session = await page.context().newCDPSession(page);
        try {
            await session.send('DOM.enable');
            await session.send('CSS.enable');
            for (const family of ["'JetBrains Mono', monospace", "'Nunito', sans-serif", "'Fredoka', sans-serif"]) {
                await page.evaluate(async ([t, f]) => {
                    const d = document.createElement('div');
                    Object.assign(d.style, { fontFamily: f, position: 'fixed', left: '0', top: '0' });
                    d.id = 'vi-font-check';
                    d.textContent = t;
                    document.body.appendChild(d);
                    void d.offsetWidth;          // lay it out so the unicode-range faces start loading
                    await document.fonts.ready;
                    await new Promise(requestAnimationFrame);
                }, [text, family]);
                const { root } = await session.send('DOM.getDocument', { depth: 0 });
                const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#vi-font-check' });
                const { fonts } = await session.send('CSS.getPlatformFontsForNode', { nodeId });
                await page.evaluate(() => document.getElementById('vi-font-check').remove());
                assert.deepEqual(fonts.filter(f => !f.isCustomFont).map(f => `${f.familyName}: ${f.glyphCount}`), [], family);
            }
        } finally {
            await session.detach();
        }
    });

    // ---- interface language ---------------------------------------------------------
    await check('interface language: translates the UI, leaves names alone, switches back', async () => {
        const read = () => page.evaluate(() => ({
            settings: document.querySelector('#settings-popup .settings-header h2').textContent.trim(),
            tip: document.querySelector('#settings-popup .settings-header input').placeholder,
            tab: document.querySelector('.tab .tab-name')?.textContent,
            cursor: document.getElementById('cursor-pos').textContent
        }));
        const before = await read();
        const vi = await page.evaluate(async () => {
            openSettings();
            document.getElementById('set-language').value = 'vi';
            await saveSettingsAndClose();
            // Text the app writes afterwards (in English) is translated as it lands.
            document.getElementById('cursor-pos').textContent = 'Ln 12, Col 5';
            await new Promise(r => setTimeout(r, 0));
            return document.documentElement.lang;
        });
        const after = await read();
        assert.equal(vi, 'vi');
        assert.equal(after.settings, 'Cài đặt');
        assert.equal(after.tip, 'Tìm cài đặt');
        assert.equal(after.cursor, 'Dòng 12, Cột 5');
        assert.equal(after.tab, before.tab, 'file names are not translated');
        const saved = JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8'));
        assert.equal(saved.appearance.language, 'vi');
        await page.evaluate(async () => {
            openSettings();
            document.getElementById('set-language').value = 'en';
            await saveSettingsAndClose();
            document.getElementById('cursor-pos').textContent = 'Ln 1, Col 1';
        });
        const back = await read();
        assert.equal(back.settings, before.settings);
        assert.equal(back.tip, before.tip);
    });

    // ---- submit to an online judge (oj-submit.js) ------------------------------------
    await check('Submit with no browser extension: asks for the URL once, says the extension is missing', async () => {
        const r = await page.evaluate(async () => {
            if (App.isSplit) closeSplit();
            newFile();
            const tab = App.tabs.find(t => t.id === App.activeTabId);
            setTabText(tab, 'int main() { return 0; }\n');
            ccProblem = null;
            const first = submitToOJ();
            await new Promise(res => setTimeout(res, 150));
            document.querySelector('.oj-url-dialog .input-dialog-field').value = 'codeforces.com/contest/1900/problem/A';
            document.querySelector('.oj-url-dialog .note-dialog-save').click();
            await first;
            const second = submitToOJ();
            await new Promise(res => setTimeout(res, 50));
            const askedAgain = !!document.querySelector('.oj-url-dialog');
            await second;
            const chip = document.getElementById('oj-verdict');
            return {
                url: ccProblem && ccProblem.url, tests: ccProblem.tests.length, askedAgain,
                chipShown: !chip.hidden, state: tab.ojSubmission.state,
                log: TerminalManager.getLines().map(l => l.text).join('\n'),
                theme: ojThemeSnapshot()
            };
        });
        assert.equal(r.url, 'https://codeforces.com/contest/1900/problem/A');
        assert.equal(r.tests, 0);
        assert.equal(r.askedAgain, false, 'the URL is remembered on the tab');
        assert.ok(r.chipShown);
        assert.ok(['queued', 'failed'].includes(r.state), r.state);
        assert.match(r.log, /extension is not connected|did not pick up/);
        assert.match(r.theme.bg, /^rgb\(/);
        assert.match(r.theme.accent, /^rgba?\(/);
    });

    await check('Submit and the extension section stay hidden until an extension has connected', async () => {
        const r = await page.evaluate(() => {
            const saved = ojBridge;
            const shown = () => ['#btn-oj-submit', '#oj-ext', '.dropdown-item[data-action="submittooj"]']
                .map(s => getComputedStyle(document.querySelector(s)).display !== 'none');
            onOjBridgeStatus({ ...saved, connected: false, paired: false, pendingPair: null });
            const none = shown();
            onOjBridgeStatus({ ...saved, connected: false, paired: true, pendingPair: null });
            const paired = shown();
            onOjBridgeStatus(saved);
            return { none, paired };
        });
        assert.deepEqual(r.none, [false, false, false]);
        assert.deepEqual(r.paired, [true, true, true]);
    });

    await check('Submit pastes the file\'s own headers in (#include "lib/…") and says so', async () => {
        const dir = path.join(profile, 'bundle');
        fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'lib', 'dsu.hpp'), '#pragma once\nstruct DSU {};\n');
        const file = path.join(dir, 'sol.cpp');
        fs.writeFileSync(file, '#include <cstdio>\n#include "lib/dsu.hpp"\nint main() { DSU d; return 0; }\n');
        const log = await page.evaluate(async (file) => {
            if (App.isSplit) closeSplit();
            await openFileFromPath(file);
            const tab = App.tabs.find(t => t.id === App.activeTabId);
            ccProblem = null;
            const run = submitToOJ();
            await new Promise(res => setTimeout(res, 150));
            const field = document.querySelector('.oj-url-dialog .input-dialog-field');
            if (field) {
                field.value = 'codeforces.com/contest/1900/problem/B';
                document.querySelector('.oj-url-dialog .note-dialog-save').click();
            }
            await run;
            await new Promise(res => setTimeout(res, 200));
            return {
                tab: tab && tab.name, preferred: (App.tabs.find(t => t.id === getPreferredTabId()) || {}).name,
                field: !!field, sub: tab && tab.ojSubmission, path: tab && tab.path,
                text: TerminalManager.getLines().map(l => l.text).join('\n')
            };
        }, file);
        assert.match(log.text, /Merged into one file: lib\/dsu\.hpp/, JSON.stringify({ tab: log.tab, field: log.field, sub: log.sub, path: log.path }));
    });

    await check('a pairing request asks Allow / Deny with Deny focused', async () => {
        const dlg = await page.evaluate(async () => {
            ojPromptPair({ origin: 'chrome-extension://abcdefghijklmnop', browser: 'chrome', extVersion: '0.1.0' });
            await new Promise(res => setTimeout(res, 50));
            const d = document.getElementById('confirm-dialog');
            const out = { open: d.classList.contains('active'), text: d.textContent, focus: document.activeElement?.id };
            document.getElementById('confirm-dialog-cancel').click();
            return out;
        });
        assert.ok(dlg.open);
        assert.match(dlg.text, /in Chrome will receive the code you submit\. ID: abcdefghijklmnop/);
        assert.equal(dlg.focus, 'confirm-dialog-cancel');
    });

    // Last: a reset puts back everything the checks above set up.
    await check('Settings › Reset brings the interface back to the default language', async () => {
        const shown = async () => page.evaluate(() => [App.settings.appearance.language, I18n.lang, document.getElementById('set-language').value]);
        await page.evaluate(async () => { openSettings(); document.getElementById('set-language').value = 'vi'; await saveSettingsAndClose(); });
        assert.deepEqual(await shown(), ['vi', 'vi', 'vi']);
        const reset = page.evaluate(() => resetSettings());   // settles once the reset is done
        await page.click('.confirm-dialog-btn:not(.confirm-dialog-cancel)');
        await reset;
        const language = await page.evaluate(() => DEFAULT_SETTINGS.appearance.language);
        assert.deepEqual(await shown(), [language, language, language], 'the setting, the interface and Settings agree');
        await page.evaluate(() => closeSettings());
    });

    // ---- whole session ----------------------------------------------------------
    await check('no failed resource loads', async () => assert.deepEqual(failedRequests, []));
    await check('no uncaught renderer exceptions', async () => assert.deepEqual(pageErrors, []));
    if (consoleErrors.length) {
        // Reported, not failed: third-party code logs benign errors.
        console.log('  NOTE  ' + consoleErrors.length + ' console.error line(s):');
        consoleErrors.slice(0, 10).forEach(line => console.log('        · ' + line));
    }
}

main().catch(error => {
    failed++;
    console.log('  FAIL  ' + (error && error.stack ? error.stack : error));
}).finally(async () => {
    if (app) { try { await app.close(); } catch (_) { } }
    if (failed || process.env.KEEP_PROFILE) {
        console.log('  profile kept: ' + profile);
    } else {
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exitCode = failed ? 1 : 0;
});
