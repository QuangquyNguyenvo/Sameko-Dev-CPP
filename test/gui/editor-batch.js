'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { launchApp, checker, waitInPage } = require('../helpers/app');

async function main() {
    const t = checker();
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sameko-editor-batch-')));
    const paths = Object.fromEntries(['main.cpp', 'other.cpp', 'value.hpp', 'quick.cpp', 'wide.cpp', 'hint.cpp', 'matches.txt'].map(name =>
        [name, path.join(dir, name)]
    ));
    const source = {
        'main.cpp': '#include "value.hpp"\nint main() { return sharedValue() + sharedValue(); }\n',
        'other.cpp': '#include "value.hpp"\nint other() { return sharedValue(); }\n',
        'value.hpp': '#pragma once\ninline int sharedValue() { return 1; }\n',
        'quick.cpp': 'int main() {\n    int n = 1\n    return n;\n}\n',
        'wide.cpp': 'int main() {\n    return 0； // keep this ；\n}\n',
        'hint.cpp': 'int main() { return 0 }\n',
        'matches.txt': 'skip\n<Widget.7>\nwidgetx8\nwidget.9\n'
    };
    for (const [name, text] of Object.entries(source)) await fs.writeFile(paths[name], text);
    const compileCommands = ['main.cpp', 'other.cpp'].map(name => ({
        directory: dir, file: paths[name], arguments: ['clang++', '-std=c++17', '-c', paths[name]]
    }));
    await fs.writeFile(path.join(dir, 'compile_commands.json'), JSON.stringify(compileCommands));

    let session;
    try {
        session = await launchApp({ settings: { appearance: { language: 'en' } } });
        const { page, pageErrors } = session;
        const open = name => page.evaluate(file => openFileFromPath(file), paths[name]);
        const position = (lineNumber, column) => page.evaluate(pos => {
            const editor = getActiveEditor();
            editor.setPosition(pos);
            editor.focus();
        }, { lineNumber, column });
        const activeFile = () => page.evaluate(() => getTabForModel(getActiveEditor().getModel()).name);

        await t.check('F12 opens a header and Shift+F12 previews and opens a reference in an unopened file', async () => {
            await open('main.cpp');
            await position(2, 25);
            await page.keyboard.press('F12');
            await waitInPage(page, () => getTabForModel(getActiveEditor().getModel())?.name === 'value.hpp', null, 20000);
            assert.equal(await page.evaluate(() => getActiveEditor().getPosition().lineNumber), 2);
            await waitInPage(page, async () => {
                const model = getActiveEditor().getModel();
                const refs = await window.electronAPI.getClangdReferences({
                    filePath: getTabForModel(model).path, content: model.getValue(),
                    position: { line: 1, character: 11 }, includeDeclaration: true
                });
                return refs.some(ref => /[/\\]other\.cpp$/.test(ref.file));
            }, null, 20000);
            await page.keyboard.press('Shift+F12');
            const peek = page.locator('.reference-zone-widget');
            await peek.waitFor({ state: 'visible', timeout: 20000 });
            assert.match(await peek.innerText(), /main\.cpp/);
            assert.equal(await page.evaluate(() => App.tabs.some(tab => tab.name === 'other.cpp')), false);
            const group = peek.locator('.monaco-list-row[aria-expanded]').filter({ hasText: 'other.cpp' });
            if (await group.getAttribute('aria-expanded') === 'false') await group.click();
            await peek.locator('.monaco-list-row[aria-label*="in other.cpp on line 2"]').dblclick();
            await waitInPage(page, () => getTabForModel(getActiveEditor().getModel())?.name === 'other.cpp');
            assert.equal(await page.evaluate(() => getActiveEditor().getPosition().lineNumber), 2);
            await page.keyboard.press('Escape');
            await waitInPage(page, () => !monaco.editor.getModels().some(model => model.uri.scheme === 'file'), null, 5000);
        });

        await t.check('Ctrl+. applies a clangd edit and Monaco undo restores the source', async () => {
            await open('quick.cpp');
            await position(3, 5);
            const fixes = await page.evaluate(async () => {
                const model = getActiveEditor().getModel();
                return window.electronAPI.getClangdCodeActions({
                    filePath: getTabForModel(model).path, content: model.getValue(),
                    range: { start: { line: 2, character: 4 }, end: { line: 2, character: 4 } }
                });
            });
            assert.ok(fixes.some(fix => fix.edits.some(edit => edit.newText === ';')), JSON.stringify(fixes));
            const fix = fixes.find(fix => fix.edits.some(edit => edit.newText === ';'));
            await page.keyboard.press('ControlOrMeta+Period');
            await page.getByText(fix.title, { exact: true }).click({ timeout: 10000 });
            assert.match(await page.evaluate(() => getActiveEditor().getValue()), /int n = 1;/);
            await page.keyboard.press('ControlOrMeta+z');
            assert.equal(await page.evaluate(() => getActiveEditor().getValue()), source['quick.cpp']);
        });

        await t.check('Ctrl+Shift+F searches with both toggles and opens the selected line', async () => {
            await page.evaluate(folder => { FileExplorer.currentFolder = folder; }, dir);
            await page.keyboard.press('ControlOrMeta+Shift+f');
            const input = page.locator('#find-files-query');
            const hits = page.locator('.find-files-match');
            await input.fill('Widget.');
            await input.press('Enter');
            await page.waitForFunction(() => document.querySelectorAll('.find-files-match').length === 2);
            await page.getByLabel('Match case').check();
            await input.press('Enter');
            await page.waitForFunction(() => document.querySelectorAll('.find-files-match').length === 1);
            await page.getByLabel('Match case').uncheck();
            await page.getByLabel('Use regex').check();
            await input.fill('widget.\\d');
            await input.press('Enter');
            await page.waitForFunction(() => document.querySelectorAll('.find-files-match').length === 3);
            await hits.filter({ hasText: '<Widget.7>' }).click();
            assert.equal(await activeFile(), 'matches.txt');
            assert.equal(await page.evaluate(() => getActiveEditor().getPosition().lineNumber), 2);
            // Explorer.open schedules an editor layout after the sidebar settles.
            await page.waitForTimeout(350);
        });

        await t.check('with a file selected in the explorer, Ctrl+C/V and Delete in the editor stay with the editor', async () => {
            await page.evaluate(() => { FindInFiles.close(); FileExplorer.open(); return FileExplorer.refreshTree(); });
            await page.locator('.explorer-item', { hasText: 'other.cpp' }).first().click();
            await waitInPage(page, () => /other\.cpp$/.test(FileExplorer.selectedFilePath || ''));
            await page.keyboard.press('ControlOrMeta+c');
            assert.match(await page.evaluate(() => FileExplorer.clipboardFile?.path || ''), /other\.cpp$/, 'Ctrl+C on the explorer copies the file');
            await page.evaluate(() => { FileExplorer.clipboardFile = null; });
            // The click opened other.cpp; copy all of it and paste it at the end.
            await page.locator('.monaco-editor .view-lines').first().click();
            const before = await page.evaluate(() => getActiveEditor().getValue());
            await page.keyboard.press('ControlOrMeta+a');
            await page.keyboard.press('ControlOrMeta+c');
            await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
            await page.keyboard.press('ControlOrMeta+v');
            await waitInPage(page, want => getActiveEditor().getValue() === want, before + before, 5000)
                .catch(() => {});
            assert.equal(await page.evaluate(() => getActiveEditor().getValue()), before + before, 'the file was pasted after itself');
            await page.keyboard.press('ControlOrMeta+z');
            const popups = () => page.evaluate(() => [...document.querySelectorAll('.cc-popup, dialog[open]')]
                .filter(el => el.offsetParent || el.open).map(el => el.className || el.tagName).join('|'));
            const popupsBefore = await popups();
            await page.keyboard.press('Delete');
            await page.waitForTimeout(200);
            assert.equal(await popups(), popupsBefore, 'Delete did not ask to delete the file');
            assert.equal(await page.evaluate(() => FileExplorer.clipboardFile), null);
        });

        await t.check('the compile error offers an undoable punctuation fix and preserves comments', async () => {
            await open('wide.cpp');
            await page.evaluate(() => compileOnly());
            await position(2, 13);
            await page.keyboard.press('ControlOrMeta+Period');
            await page.getByText('Replace full-width punctuation with ASCII', { exact: true }).click({ timeout: 10000 });
            assert.equal(await page.evaluate(() => getActiveEditor().getModel().getLineContent(2)), '    return 0; // keep this ；');
            await page.keyboard.press('ControlOrMeta+z');
            assert.equal(await page.evaluate(() => getActiveEditor().getValue()), source['wide.cpp']);
        });

        await t.check('live check offers the punctuation fix from the lightbulb', async () => {
            await open('wide.cpp');
            await page.evaluate(() => {
                App.settings.editor.liveCheck = true;
                scheduleLiveCheck();
            });
            await waitInPage(page, () => monaco.editor.getModelMarkers({
                resource: getActiveEditor().getModel().uri, owner: 'live-check'
            }).some(marker => marker.startLineNumber === 2));
            await position(2, 13);
            await page.locator('.lightBulbWidget').filter({ visible: true }).click({ timeout: 10000 });
            await page.getByText('Replace full-width punctuation with ASCII', { exact: true }).click({ timeout: 10000 });
            assert.equal(await page.evaluate(() => getActiveEditor().getModel().getLineContent(2)), '    return 0; // keep this ；');
            await page.evaluate(() => { App.settings.editor.liveCheck = false; });
        });

        await t.check('clangd opens a shown C++ file once, only the one the switching stops at, and none with IntelliSense off', async () => {
            const names = ['w1.cpp', 'w2.cpp', 'w3.cpp', 'w4.cpp', 'w5.cpp'];
            const files = names.map(name => path.join(dir, name));
            for (const file of files) await fs.writeFile(file, 'int main() {}\n');
            // Every document or text clangd is sent takes the next revision number.
            let probes = 0;
            const revision = () => page.evaluate(async id => {
                const { revision: next } = await window.electronAPI.warmupClangd(id, { filePath: id, content: '' });
                await window.electronAPI.clangdCloseDocument(id);
                return next;
            }, 'probe-' + probes++);
            const sent = async (run) => {
                const before = await revision();
                await run();
                await page.waitForTimeout(900);
                return await revision() - before - 1;
            };
            const openFile = file => page.evaluate(f => openFileFromPath(f), file);
            const show = (...list) => page.evaluate(wanted => {
                for (const name of wanted) setActive(App.tabs.find(tab => tab.name === name).id);
            }, list);
            assert.equal(await sent(() => openFile(files[0])), 1, 'opened');
            assert.equal(await sent(async () => { for (const file of files.slice(1, 4)) await openFile(file); }), 1, 'the last of three');
            assert.equal(await sent(() => show('w1.cpp', 'w4.cpp', 'w1.cpp')), 0, 'clangd has both');
            assert.equal(await sent(() => show('w2.cpp', 'w3.cpp', 'w1.cpp', 'w2.cpp')), 1, 'the one still shown');
            const known = await page.evaluate(async file => {
                const { revision: at } = await window.electronAPI.warmupClangd(file, { filePath: file, content: 'int main() {}\n' });
                const hover = await window.electronAPI.getClangdHover(file, undefined, 0, 4, at);
                return !hover.miss && hover.revision === at;
            }, files[1]);
            assert.equal(known, true);
            await page.evaluate(() => { App.settings.editor.intellisense = false; });
            assert.equal(await sent(() => openFile(files[4])), 0, 'IntelliSense off');
            await page.evaluate(() => { App.settings.editor.intellisense = true; });
            assert.equal(await sent(() => show('w1.cpp', 'w5.cpp')), 1, 'on again');
        });

        await t.check('closing Find in Files stops the search, opening it again runs it, a newer one replaces it', async () => {
            await fs.writeFile(path.join(dir, 'slow.txt'), 'a'.repeat(60) + '!\n');
            await page.keyboard.press('ControlOrMeta+Shift+f');
            const input = page.locator('#find-files-query');
            const status = () => page.locator('.fif-status').textContent();
            await page.getByLabel('Use regex').check();
            await input.fill('(a+)+$');
            await input.press('Enter');
            assert.equal(await status(), 'Searching files…');
            await page.waitForTimeout(300);
            await input.press('Escape');
            await page.waitForTimeout(300);
            await page.keyboard.press('ControlOrMeta+Shift+f');
            assert.equal(await status(), 'Searching files…');
            await input.fill('');
            await page.waitForFunction(() => document.querySelector('.fif-status').textContent === '');
            await input.fill('(a+)+$');
            await input.press('Enter');
            await page.waitForTimeout(300);
            await input.fill('a{60}!');
            await input.press('Enter');
            await page.waitForFunction(() => document.querySelectorAll('.find-files-match').length === 1);
            assert.equal(await status(), 'Matching lines: 1');
            await input.press('Escape');
            assert.deepEqual(pageErrors, []);
        });

        await t.check('the first GCC error is explained in Problems in all three languages', async () => {
            await open('hint.cpp');
            await page.evaluate(() => compileOnly());
            // The list may be drawn again while it is read (a slow runner): wait for the words.
            const says = text => page.locator('#problems-list .problem-hint').filter({ hasText: text }).first().waitFor({ state: 'attached', timeout: 15000 });
            await says(/Add a semicolon/);
            await page.evaluate(() => I18n.setLanguage('vi'));
            await says(/Thêm dấu chấm phẩy/);
            await page.evaluate(() => I18n.setLanguage('zh-CN'));
            await says(/加分号/);
            assert.deepEqual(pageErrors, []);
        });

        await t.check('a build error of an untitled file names its tab in Problems, not its temp copy', async () => {
            await page.evaluate(() => {
                I18n.setLanguage('en');
                if (App.isSplit) closeSplit();
                newFile('cpp');
                setTabText(App.tabs.find(t => t.id === App.activeTabId), 'int main() {\n    return 0\n}\n');
                return compileOnly();
            });
            const where = page.locator('#problems-list .problem-location').first();
            await where.waitFor({ state: 'attached', timeout: 15000 });
            assert.match((await where.textContent()).trim(), /^untitled\.cpp:2$/);
            assert.deepEqual(pageErrors, []);
        });

        await t.check('word wrap measures the loaded editor font, so wrapped lines end inside the editor', async () => {
            const r = await page.evaluate(async () => {
                if (App.isSplit) closeSplit();
                newFile('cpp');
                const editor = getActiveEditor();
                const words = Array.from({ length: 400 }, (_, i) => 'word' + (i % 7)).join(' ');
                setTabText(App.tabs.find(t => t.id === App.activeTabId), '// ' + words + '\n');
                editor.updateOptions({ wordWrap: 'on' });
                await document.fonts.ready;
                await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
                const O = monaco.editor.EditorOption;
                const info = editor.getOption(O.fontInfo);
                const probe = document.createElement('span');
                probe.style.cssText = `position:absolute;white-space:pre;font-family:${info.fontFamily};font-size:${info.fontSize}px;font-weight:${info.fontWeight}`;
                probe.textContent = 'x'.repeat(100);
                document.body.appendChild(probe);
                const real = probe.getBoundingClientRect().width / 100 / (parseFloat(getComputedStyle(document.body).zoom) || 1);
                probe.remove();
                const layout = editor.getOption(O.layoutInfo);
                const box = editor.getDomNode().querySelector('.view-lines').getBoundingClientRect();
                const widest = Math.max(...[...editor.getDomNode().querySelectorAll('.view-line > span')].map(s => s.getBoundingClientRect().right - box.left));
                editor.updateOptions({ wordWrap: App.settings.editor.wordWrap ? 'on' : 'off' });
                return { measured: info.typicalHalfwidthCharacterWidth, real, widest, room: box.width, lines: editor.getDomNode().querySelectorAll('.view-line').length };
            });
            assert.ok(Math.abs(r.measured - r.real) < 0.05, `Monaco measured ${r.measured}px a character, the font is ${r.real}px`);
            assert.ok(r.lines > 3, 'the long line wraps: ' + JSON.stringify(r));
            assert.ok(r.widest <= r.room + 1, `a wrapped line ends at ${r.widest}px in ${r.room}px`);
            assert.deepEqual(pageErrors, []);
        });
    } finally {
        await session?.close();
        await fs.rm(dir, { recursive: true, force: true });
    }
    t.finish();
}

main().catch(error => {
    console.error('  FAIL ', error);
    process.exitCode = 1;
});
