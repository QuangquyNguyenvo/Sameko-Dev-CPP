#!/usr/bin/env node
'use strict';

/*
 * The explorer in the real app: order, following the disk and the editor, keyboard, naming files
 * in place, moving and pasting, folders, sections, and how little a refresh touches.
 *   node test/gui/explorer.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchApp, checker } = require('../helpers/app');

async function main() {
    const t = checker();
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-explorer-')));
    const file = (...parts) => path.join(dir, ...parts);
    fs.mkdirSync(file('week1'));
    fs.mkdirSync(file('week2'));
    for (const name of ['2.cpp', '10.cpp', '1.cpp', 'notes.md', 'prog.exe', 'week1/a.cpp', 'week1/b.cpp']) fs.writeFileSync(file(name), 'int main() {}\n');
    const P = dir.split(path.sep).join('/');

    const { app, page, pageErrors, close } = await launchApp({ settings: { appearance: { theme: 'kawaii-dark', language: 'en' } } });
    page.setDefaultTimeout(8000);
    const tree = page.locator('#explorer-tree');
    /** Names of the rows in FILES, top to bottom. */
    const names = () => page.evaluate(() => [...document.querySelectorAll('.explorer-files-section .explorer-item .explorer-item-name')].map(el => el.textContent));
    const selected = () => page.evaluate(() => FileExplorer.selectedRow()?.querySelector('.explorer-item-name').textContent);
    const waitNames = list => page.waitForFunction(want => JSON.stringify([...document.querySelectorAll('.explorer-files-section .explorer-item .explorer-item-name')]
        .map(el => el.textContent)) === JSON.stringify(want), list);

    try {
        await page.evaluate(d => {
            FileExplorer.currentFolder = d;
            FileExplorer.expandedFolders.clear();
            FileExplorer.open();
        }, P);

        await t.check('folders first, then names as people count: 2 before 10', async () => {
            await waitNames(['week1', 'week2', '1.cpp', '2.cpp', '10.cpp', 'notes.md']);
        });

        await t.check('files made, renamed and deleted outside show up by themselves', async () => {
            fs.writeFileSync(file('3.cpp'), '');
            await waitNames(['week1', 'week2', '1.cpp', '2.cpp', '3.cpp', '10.cpp', 'notes.md']);
            fs.renameSync(file('3.cpp'), file('4.cpp'));
            await waitNames(['week1', 'week2', '1.cpp', '2.cpp', '4.cpp', '10.cpp', 'notes.md']);
            fs.unlinkSync(file('4.cpp'));
            await waitNames(['week1', 'week2', '1.cpp', '2.cpp', '10.cpp', 'notes.md']);
        });

        await t.check('a refresh that finds nothing new leaves the rows as they are', async () => {
            const same = await page.evaluate(async () => {
                const row = document.querySelector('.explorer-files-section .explorer-item');
                await FileExplorer.refreshTree();
                return row.isConnected;
            });
            assert.equal(same, true);
        });

        await t.check('the arrows walk the tree, open and close folders', async () => {
            await tree.focus();
            await page.keyboard.press('Home');
            await page.waitForFunction(() => FileExplorer.selectedRow());
            while (await selected() !== 'week1') await page.keyboard.press('ArrowDown');
            await page.keyboard.press('ArrowRight');
            await waitNames(['week1', 'a.cpp', 'b.cpp', 'week2', '1.cpp', '2.cpp', '10.cpp', 'notes.md']);
            await page.keyboard.press('ArrowRight');
            assert.equal(await selected(), 'a.cpp');
            await page.keyboard.press('ArrowDown');
            assert.equal(await selected(), 'b.cpp');
            await page.keyboard.press('ArrowLeft');
            assert.equal(await selected(), 'week1', 'left goes to the folder it is in');
            await page.keyboard.press('End');
            assert.equal(await page.evaluate(() => document.activeElement.id), 'explorer-tree');
        });

        await t.check('letters jump to a name, Space opens and stays, Enter opens', async () => {
            await page.evaluate(() => { const r = FileExplorer.rows()[0]; FileExplorer.selectRow(r); });
            await page.keyboard.type('10');
            assert.equal(await selected(), '10.cpp');
            await page.keyboard.press('Space');
            await page.waitForFunction(() => App.tabs.some(tab => tab.name === '10.cpp'));
            await page.waitForFunction(() => document.activeElement.id === 'explorer-tree');
            await page.keyboard.press('ArrowUp');
            assert.equal(await selected(), '2.cpp');
            await page.keyboard.press('Enter');
            await page.waitForFunction(() => App.tabs.find(tab => tab.id === App.activeTabId)?.name === '2.cpp');
        });

        const nameBox = page.locator('.explorer-name-box input');
        const row = (name, where = '.explorer-files-section') => page.locator(`${where} .explorer-item`, { hasText: name }).first();
        const tabPaths = () => page.evaluate(() => App.tabs.filter(tab => tab.path).map(tab => tab.path.replace(/\\/g, '/').split('/').slice(-2).join('/')));

        await t.check('F2 renames in place, with the extension left out; Esc gives up; a refresh does not sweep it away', async () => {
            // No refresh of the steps before still on its way (a slow runner).
            await page.evaluate(() => FileExplorer.refreshTree());
            await tree.focus();
            await page.keyboard.press('F2');
            assert.equal(await nameBox.inputValue(), '2.cpp');
            assert.equal(await nameBox.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), '2');
            await page.evaluate(() => FileExplorer.refreshTree());
            assert.equal(await nameBox.count(), 1);
            await nameBox.press('Escape');
            assert.equal(await nameBox.count(), 0);
            assert.equal(await selected(), '2.cpp');
            assert.equal(await page.evaluate(() => document.activeElement.id), 'explorer-tree');
        });

        await t.check('a rename moves the tab along, and is refused for a name that is taken', async () => {
            await page.keyboard.press('F2');
            await nameBox.fill('10.cpp');
            await nameBox.press('Enter');
            assert.match(await page.locator('.explorer-name-note').textContent(), /10\.cpp already exists/);
            assert.equal(fs.existsSync(file('2.cpp')), true);
            await nameBox.fill('two.cpp');
            await nameBox.press('Enter');
            await page.waitForFunction(() => App.tabs.some(tab => tab.name === 'two.cpp'));
            assert.equal(fs.existsSync(file('two.cpp')), true);
            await page.evaluate(p => FileExplorer.renameFile(p, '2.cpp'), P + '/two.cpp');
            await page.waitForFunction(() => App.tabs.some(tab => tab.name === '2.cpp'));
        });

        await t.check('New File names the file in the tree: .cpp by itself, with the template, and folders on the way', async () => {
            await page.evaluate(() => FileExplorer.clearSelection());
            await page.locator('#btn-explorer-new-file').click();
            await page.keyboard.type('fresh');
            await page.keyboard.press('Enter');
            await page.waitForFunction(() => App.tabs.find(tab => tab.id === App.activeTabId)?.name === 'fresh.cpp');
            assert.match(fs.readFileSync(file('fresh.cpp'), 'utf8'), /main/);
            await page.evaluate(() => FileExplorer.clearSelection());
            await page.locator('#btn-explorer-new-file').click();
            await page.keyboard.type('deep/er/x.txt');
            await page.keyboard.press('Enter');
            await page.waitForFunction(() => App.tabs.find(tab => tab.id === App.activeTabId)?.name === 'x.txt');
            assert.equal(fs.readFileSync(file('deep', 'er', 'x.txt'), 'utf8'), '');
            // The tree opened the folders of the file now in the editor.
            await row('x.txt').waitFor({ state: 'visible' });
            assert.equal(await row('x.txt').evaluate(el => el.classList.contains('active')), true);
            // An empty name makes nothing.
            const before = fs.readdirSync(dir).length;
            await page.locator('#btn-explorer-new-file').click();
            await page.keyboard.press('Enter');
            assert.equal(await nameBox.count(), 0);
            assert.equal(fs.readdirSync(dir).length, before);
        });

        await t.check('New Folder, then New File goes into it; a renamed folder takes its tabs along', async () => {
            await page.evaluate(() => FileExplorer.clearSelection());
            await page.locator('#btn-explorer-new-folder').click();
            await page.keyboard.type('set');
            await page.keyboard.press('Enter');
            await page.waitForFunction(() => FileExplorer.selectedRow()?.dataset.path.endsWith('/set'));
            await page.locator('#btn-explorer-new-file').click();
            await page.keyboard.type('in');
            await page.keyboard.press('Enter');
            await page.waitForFunction(() => App.tabs.find(tab => tab.id === App.activeTabId)?.name === 'in.cpp');
            assert.equal(fs.existsSync(file('set', 'in.cpp')), true);
            await page.evaluate(() => FileExplorer.selectRow(FileExplorer.rows().find(el => el.matches('.folder') && el.dataset.path.endsWith('/set'))));
            await tree.focus();
            await page.keyboard.press('F2');
            await nameBox.fill('sets');
            await nameBox.press('Enter');
            await row('in.cpp').waitFor({ state: 'visible' });
            // The row can show a moment before the tab follows.
            await page.waitForFunction(() => App.tabs.some(tab => tab.path?.replace(/\\/g, '/').endsWith('/sets/in.cpp')));
            // The buttons on a folder's row work in that folder.
            await row('sets').hover();
            await page.locator('.explorer-row-actions [data-row-action="file"]').click();
            await page.keyboard.type('on-row');
            await page.keyboard.press('Enter');
            await page.waitForFunction(() => App.tabs.some(tab => tab.name === 'on-row.cpp'));
            assert.equal(fs.existsSync(file('sets', 'on-row.cpp')), true);
        });

        await t.check('a copy pasted beside its original gets a name of its own', async () => {
            await page.evaluate(() => FileExplorer.selectRow(FileExplorer.rows().find(el => el.dataset.path?.endsWith('/notes.md'))));
            await tree.focus();
            await page.keyboard.press('ControlOrMeta+c');
            await page.keyboard.press('ControlOrMeta+v');
            await row('notes copy.md').waitFor();
            await page.keyboard.press('ControlOrMeta+v');
            await row('notes copy 2.md').waitFor();
            for (const name of ['notes copy.md', 'notes copy 2.md']) fs.unlinkSync(file(name));
        });

        await t.check('Delete asks in the app first', async () => {
            await row('fresh.cpp').click();
            await tree.focus();
            await page.keyboard.press('Delete');
            await page.locator('#confirm-dialog-cancel').click();
            assert.equal(fs.existsSync(file('fresh.cpp')), true);
            await tree.focus();
            await page.keyboard.press('Delete');
            await page.locator('#confirm-dialog-confirm').click();
            await page.waitForFunction(() => !FileExplorer.rows().some(el => el.dataset.path?.endsWith('/fresh.cpp')));
            assert.equal(fs.existsSync(file('fresh.cpp')), false);
        });

        await t.check('a folder is deleted while a file deep inside it is open', async () => {
            // The app watches an open file; on Windows that handle left the Recycle Bin waiting for ever.
            fs.mkdirSync(file('old', 'deep'), { recursive: true });
            fs.writeFileSync(file('old', 'deep', 'open.cpp'), 'int main() {}\n');
            await page.evaluate(p => openFileFromPath(p), P + '/old/deep/open.cpp');
            await page.evaluate(p => { FileExplorer.confirmDeleteFolder(p); }, P + '/old');
            await page.locator('#confirm-dialog-confirm').click();
            for (let i = 0; i < 50 && fs.existsSync(file('old')); i++) await page.waitForTimeout(100);
            assert.equal(fs.existsSync(file('old')), false);
        });

        await t.check('what the Recycle Bin refuses is deleted for good only after a second yes', async () => {
            fs.mkdirSync(file('drive'));
            fs.writeFileSync(file('drive', 'x.cpp'), '');
            await app.evaluate(({ shell }) => { global.realTrash = shell.trashItem; shell.trashItem = async () => { throw new Error('no bin'); }; });
            const askTwice = async (answer) => {
                await page.evaluate(p => { window.deleting = FileExplorer.confirmDeleteFolder(p); }, P + '/drive');
                await page.locator('#confirm-dialog-confirm').click();
                await page.waitForFunction(() => /Delete it permanently\?/.test(document.body.innerText));
                assert.equal(fs.existsSync(file('drive', 'x.cpp')), true, 'nothing is deleted before the answer');
                await page.locator(answer).click();
                await page.evaluate(() => window.deleting);
            };
            try {
                await askTwice('#confirm-dialog-cancel');
                assert.equal(fs.existsSync(file('drive', 'x.cpp')), true);
                await askTwice('#confirm-dialog-confirm');
                assert.equal(fs.existsSync(file('drive')), false);
            } finally {
                await app.evaluate(({ shell }) => { shell.trashItem = global.realTrash; });
            }
        });

        await t.check('a pinned file shows above the tree', async () => {
            await row('notes.md').click({ button: 'right' });
            await page.locator('.tab-context-item', { hasText: 'Rename' }).waitFor();
            // A click elsewhere closes it: inside the window, which a runner opens small.
            const [x, y] = await page.evaluate(() => [Math.round(innerWidth * 0.7), Math.round(innerHeight * 0.4)]);
            await page.mouse.click(x, y);
            await page.locator('.tab-context-menu').waitFor({ state: 'hidden' });
            await row('10.cpp').click({ button: 'right' });
            await page.locator('.tab-context-item', { hasText: 'Pin to Top' }).click();
            assert.equal(await page.locator('.explorer-pins .explorer-item').count(), 1);
            await row('10.cpp', '.explorer-pins').click({ button: 'right' });
            await page.locator('.tab-context-item', { hasText: 'Unpin' }).click();
            assert.equal(await page.locator('.explorer-pins').count(), 0);
        });

        await t.check('unsaved files carry a dot', async () => {
            const dotted = () => page.evaluate(() => [...document.querySelectorAll('.explorer-files-section .explorer-item.modified')].map(el => el.dataset.path.split('/').pop()));
            await page.evaluate(() => { const tab = App.tabs.find(other => other.name === '10.cpp'); setTabText(tab, 'int main() { }\n'); tab.modified = true; renderTabs(); });
            assert.deepEqual(await dotted(), ['10.cpp']);
            await page.evaluate(() => { App.tabs.find(other => other.name === '10.cpp').modified = false; renderTabs(); });
            assert.deepEqual(await dotted(), []);
        });

        await t.check('the folder menu goes back to a recent folder and closes the folder', async () => {
            const other = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-other-')));
            fs.writeFileSync(path.join(other, 'only.cpp'), '');
            try {
                await page.evaluate(() => FileExplorer.noteRecentFolder(FileExplorer.currentFolder));
                await page.evaluate(d => FileExplorer.openFolder(d), other.split(path.sep).join('/'));
                await waitNames(['only.cpp']);
                await page.locator('#explorer-title').click();
                await page.locator('.tab-context-item', { hasText: path.basename(dir) }).click();
                await row('week1').waitFor();
                assert.equal(await page.locator('#explorer-title-name').textContent(), path.basename(dir));
                await page.locator('#explorer-title').click();
                await page.locator('.tab-context-item', { hasText: 'Close Folder' }).click();
                await page.locator('.explorer-recent-folder', { hasText: path.basename(other) }).waitFor();
                await page.locator('.explorer-recent-folder', { hasText: path.basename(dir) }).click();
                await row('week1').waitFor();
            } finally {
                fs.rmSync(other, { recursive: true, force: true });
            }
        });

        await t.check('sections stay at the bottom edge; one that is open below the fold is shown, not closed', async () => {
            const many = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-list-')));
            for (let i = 0; i < 40; i++) fs.writeFileSync(path.join(many, `file${i}.txt`), '');
            try {
                await page.evaluate(async d => {
                    await FileExplorer.openFolder(d);
                    await FileExplorer.createCategory('graphs');
                    FileExplorer.renderTree();
                    document.getElementById('explorer-tree').scrollTop = 0;
                }, many.split(path.sep).join('/'));
                const look = () => page.evaluate(() => {
                    const box = document.getElementById('explorer-tree').getBoundingClientRect();
                    const header = document.querySelector('.cat-section-header[data-section="collections"]').getBoundingClientRect();
                    const group = document.querySelector('.cat-group')?.getBoundingClientRect();
                    return { atEdge: Math.abs(header.bottom - box.bottom) < 2, shown: !!group && group.top < box.bottom - 20 };
                });
                const click = async () => {
                    const collapsed = await page.evaluate(() => {
                        document.querySelector('.cat-section-header[data-section="collections"]').click();
                        return FileExplorer.collectionsSectionCollapsed;
                    });
                    await page.waitForTimeout(500);   // it may scroll smoothly
                    return collapsed;
                };
                assert.deepEqual(await look(), { atEdge: true, shown: false });
                assert.equal(await click(), false, 'stays open');
                assert.deepEqual(await look(), { atEdge: false, shown: true });
                assert.equal(await click(), true, 'closes once it is in sight');
                assert.deepEqual(await look(), { atEdge: true, shown: false });
                assert.equal(await click(), false);
                assert.equal((await look()).shown, true, 'opening it brings it into sight');
            } finally {
                await page.evaluate(d => FileExplorer.openFolder(d), P);
                await page.evaluate(() => { FileExplorer.categories = []; FileExplorer.saveState(); FileExplorer.renderTree(); });
                fs.rmSync(many, { recursive: true, force: true });
                for (const name of ['deep', 'sets']) fs.rmSync(file(name), { recursive: true, force: true });
            }
            await waitNames(['week1', 'week2', '1.cpp', '2.cpp', '10.cpp', 'notes.md']);
            await page.evaluate(() => FileExplorer.toggleFolder(FileExplorer.rows()[0].dataset.path));
        });

        await t.check('FILES stays folded while it only repeats the problems; only a failed verdict has a code', async () => {
            const contest = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-round-')));
            const problems = [['A', 'ac'], ['B', 'wa'], ['C', 'todo']].map(([id, status]) => ({ id, label: `Task ${id}`, status, timeSpentMs: 0, approaches: [], fileName: `${id}.cpp` }));
            for (const { fileName } of problems) fs.writeFileSync(path.join(contest, fileName), '');
            fs.writeFileSync(path.join(contest, '.sameko'), JSON.stringify({ name: 'A round with a long name', platform: 'codeforces', problems }));
            const files = page.locator('.explorer-files-section .explorer-item');
            const header = page.locator('.cat-section-header[data-section="files"]');
            try {
                await page.evaluate(d => FileExplorer.openFolder(d), contest.split(path.sep).join('/'));
                await page.locator('.cp-problem-row-item').first().waitFor();
                assert.equal(await files.count(), 0);
                assert.deepEqual(await page.locator('.cp-row-badge').allTextContents(), ['WA']);
                await header.click();
                assert.equal(await files.count(), 3);
                await header.click();
                assert.equal(await files.count(), 0);
                // A new file, not one of the problems, is worth showing.
                await page.evaluate(() => { FileExplorer.filesSectionCollapsed = false; });
                fs.writeFileSync(path.join(contest, 'brute.cpp'), '');
                await page.evaluate(() => FileExplorer.refreshTree());
                await files.first().waitFor();
                assert.equal(await files.count(), 4);
            } finally {
                await page.evaluate(() => { FileExplorer.filesSectionOpened = false; });
                fs.rmSync(contest, { recursive: true, force: true });
            }
        });

        await t.check('a contest folder still lists its other files, and the filter works there', async () => {
            const contest = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-round-')));
            for (const name of ['A.cpp', 'B.cpp', 'brute.cpp', 'gen.py']) fs.writeFileSync(path.join(contest, name), '');
            try {
                await page.evaluate(d => FileExplorer.openFolder(d), contest.split(path.sep).join('/'));
                await page.locator('.cp-problem-row-item').first().waitFor();
                assert.deepEqual(await names(), ['A.cpp', 'B.cpp', 'brute.cpp', 'gen.py']);
                await page.locator('#explorer-filter').fill('gen');
                await page.locator('.explorer-item.filter-hit').waitFor();
                assert.equal(await page.locator('.explorer-item.filter-hit').count(), 1);
                await page.locator('#explorer-filter').press('ArrowDown');
                assert.equal(await selected(), 'gen.py');
                await page.evaluate(() => FileExplorer.clearFilter());
                assert.equal(await page.locator('.cp-problem-row-item').count(), 2);

                // #108: the contest file menu threw before binding any item, so it could not be clicked or closed.
                const menu = page.locator('.explorer-context-menu');
                await page.locator('.cp-problem-row-item').first().click({ button: 'right' });
                await menu.waitFor();
                await menu.locator('[data-action="copy-path"]').click();
                await menu.waitFor({ state: 'detached' });
                await page.locator('.cp-problem-row-item').first().click({ button: 'right' });
                await menu.waitFor();
                await page.keyboard.press('Escape');
                await menu.waitFor({ state: 'detached' });
                // Clicking a row with a submenu opens it rather than closing the menu.
                await page.locator('.cp-problem-row-item').first().click({ button: 'right' });
                await menu.locator('[data-action="status-menu"]').click();
                await menu.locator('.cp-status-submenu.visible').waitFor();
                await menu.locator('[data-action="cp-status"][data-status="ac"], [data-action="cp-status"]').first().click();
                await menu.waitFor({ state: 'detached' });
                // The header's "+" adds the next problem here; it used to make a new contest folder inside.
                await page.locator('[data-action="add-problem"]').click();
                const idBox = page.locator('.note-dialog-overlay .input-dialog-field');
                assert.equal(await idBox.inputValue(), 'C');
                await idBox.press('Enter');
                await page.locator('.cp-problem-row-item').nth(2).waitFor();
                assert.ok(fs.existsSync(path.join(contest, 'C.cpp')));
                assert.deepEqual(fs.readdirSync(contest).filter(n => fs.statSync(path.join(contest, n)).isDirectory()), []);
            } finally {
                await page.evaluate(d => FileExplorer.openFolder(d), P);
                await waitNames(['week1', 'week2', '1.cpp', '2.cpp', '10.cpp', 'notes.md']);
                await page.evaluate(() => FileExplorer.toggleFolder(FileExplorer.rows()[0].dataset.path));
                fs.rmSync(contest, { recursive: true, force: true });
            }
        });

        await t.check('#115: a new contest and a problem added to it start from the custom template', async () => {
            const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-rounds-')));
            const custom = '// my own template\nint main() {}\n';
            const read = name => fs.readFileSync(path.join(parent, 'Round', name), 'utf8');
            const old = await page.evaluate(code => { const was = App.settings.template.code; App.settings.template.code = code; return was; }, custom);
            try {
                await page.evaluate(d => FileExplorer.openFolder(d), parent.split(path.sep).join('/'));
                await page.evaluate(() => FileExplorer.promptAddProblem());
                await page.locator('#cp-add-name').fill('Round');
                await page.locator('#cp-add-last-id').fill('B');
                await page.locator('.cp-wizard-dialog .note-dialog-save').click();
                await page.locator('.cp-wizard-dialog').waitFor({ state: 'detached' });
                assert.deepEqual([read('A.cpp'), read('B.cpp')], [custom, custom]);
                // The header's "+" adds the next one; files already there keep their text.
                fs.writeFileSync(path.join(parent, 'Round', 'A.cpp'), '// solved\n');
                await page.evaluate(d => FileExplorer.openFolder(d), parent.split(path.sep).join('/') + '/Round');
                await page.locator('[data-action="add-problem"]').click();
                await page.locator('.note-dialog-overlay .input-dialog-field').press('Enter');
                await page.locator('.cp-problem-row-item').nth(2).waitFor();
                assert.equal(read('C.cpp'), custom);
                assert.equal(read('A.cpp'), '// solved\n');
            } finally {
                await page.evaluate(code => { App.settings.template.code = code; FileExplorer.categories = []; FileExplorer.saveState(); }, old);
                await page.evaluate(d => FileExplorer.openFolder(d), P);
                await waitNames(['week1', 'week2', '1.cpp', '2.cpp', '10.cpp', 'notes.md']);
                await page.evaluate(() => FileExplorer.toggleFolder(FileExplorer.rows()[0].dataset.path));
                fs.rmSync(parent, { recursive: true, force: true });
            }
        });

        await t.check('a folder moves by dragging, never into itself', async () => {
            await page.evaluate(() => FileExplorer.refreshTree());
            const drag = (from, to) => page.evaluate(([a, b]) => {
                const find = text => FileExplorer.rows().find(el => el.querySelector('.explorer-item-name').textContent === text && el.closest('.explorer-files-section'));
                const data = new DataTransfer();
                const fire = (el, type) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
                const source = find(a);
                source.draggable = true;
                fire(source, 'dragstart');
                const target = b ? find(b) : document.querySelector('.explorer-fill');
                const taken = !fire(target, 'dragover');
                if (taken) fire(target, 'drop');
                fire(source, 'dragend');
                return taken;
            }, [from, to]);
            assert.equal(await drag('week1', 'a.cpp'), false, 'into itself');
            assert.equal(await drag('week1', 'notes.md'), false, 'where it is');
            assert.equal(await drag('week2', 'week1'), true);
            await page.locator('#confirm-dialog-confirm').click();
            await page.waitForFunction(() => !FileExplorer.tree.some(entry => entry.name === 'week2'));
            assert.equal(fs.existsSync(file('week1', 'week2')), true);
            assert.equal(await drag('week2', null), true, 'back, by dropping it on the empty part');
            await page.locator('#confirm-dialog-confirm').click();
            await page.waitForFunction(() => FileExplorer.tree.some(entry => entry.name === 'week2'));
        });

        await t.check('a folder changed while it is open is followed too', async () => {
            fs.writeFileSync(file('week1', 'c.cpp'), '');
            await waitNames(['week1', 'a.cpp', 'b.cpp', 'c.cpp', 'week2', '1.cpp', '2.cpp', '10.cpp', 'notes.md']);
        });

        await t.check('an open folder can still be renamed and deleted outside', async () => {
            fs.renameSync(file('week1'), file('week3'));
            await waitNames(['week2', 'week3', '1.cpp', '2.cpp', '10.cpp', 'notes.md']);
            fs.renameSync(file('week3'), file('week1'));
            await page.waitForFunction(() => FileExplorer.rows().some(row => row.textContent.trim() === 'week1'));
        });

        await t.check('a file dragged onto a folder moves there after a question, and its tab follows', async () => {
            await page.evaluate(() => FileExplorer.refreshTree());
            const drop = page.evaluate(async () => {
                const row = text => FileExplorer.rows().find(el => el.querySelector('.explorer-item-name').textContent === text && el.closest('.explorer-files-section'));
                const data = new DataTransfer();
                const fire = (el, type) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
                const from = row('2.cpp');
                from.draggable = true;
                fire(from, 'dragstart');
                fire(row('week2'), 'dragover');
                const marked = row('week2').classList.contains('drop-into');
                fire(row('week2'), 'drop');
                fire(from, 'dragend');
                return marked;
            });
            assert.equal(await drop, true);
            await page.locator('#confirm-dialog-confirm').click();
            await page.waitForFunction(() => !FileExplorer.rows().some(row => row.closest('.explorer-files-section') && row.textContent.includes('2.cpp')));
            assert.equal(fs.existsSync(file('week2', '2.cpp')), true);
            assert.match(await page.evaluate(() => App.tabs.find(tab => tab.name === '2.cpp').path.replace(/\\/g, '/')), /week2\/2\.cpp$/);
        });

        await t.check('Collapse All closes every folder', async () => {
            await page.evaluate(p => { FileExplorer.expandedFolders.add(p + '/week1'); return FileExplorer.refreshTree(); }, P);
            await page.locator('#btn-explorer-collapse').click();
            await waitNames(['week1', 'week2', '1.cpp', '10.cpp', 'notes.md']);
        });

        await t.check('the filter finds files in closed folders, follows the disk and keeps its rows on a refresh', async () => {
            const hits = () => page.evaluate(() => [...document.querySelectorAll('.filter-hit')].map(el => el.title));
            const waitHits = list => page.waitForFunction(want => JSON.stringify([...document.querySelectorAll('.filter-hit')].map(el => el.title)) === JSON.stringify(want), list);
            await page.evaluate(() => FileExplorer.setFilter('a.cpp'));
            assert.deepEqual(await hits(), ['week1/a.cpp']);
            fs.writeFileSync(file('week2', 'new-a.cpp'), '');
            await page.evaluate(() => FileExplorer.refreshTree({ filesChanged: false }));
            assert.deepEqual(await hits(), ['week1/a.cpp'], 'the list is kept');
            await page.evaluate(() => FileExplorer.refreshTree());
            await waitHits(['week1/a.cpp', 'week2/new-a.cpp']);
            const same = await page.evaluate(async () => {
                const row = document.querySelector('.filter-hit');
                await FileExplorer.refreshTree();
                return row.isConnected;
            });
            assert.equal(same, true);
            fs.unlinkSync(file('week2', 'new-a.cpp'));
            await page.evaluate(() => FileExplorer.refreshTree());
            await waitHits(['week1/a.cpp']);
            await page.evaluate(() => FileExplorer.clearFilter());
        });

        await t.check('400 folders: filtering and refreshing while filtered', async () => {
            const wide = fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-wide-'));
            for (let i = 0; i < 400; i++) fs.mkdirSync(path.join(wide, 'dir' + i));
            fs.writeFileSync(path.join(wide, 'one.cpp'), '');
            try {
                const [first, refresh, kept, found] = await page.evaluate(async d => {
                    FileExplorer.currentFolder = d;
                    await FileExplorer.refreshTree();
                    const time = async run => { const t0 = performance.now(); await run(); return performance.now() - t0; };
                    const times = [await time(() => FileExplorer.setFilter('one')), await time(() => FileExplorer.refreshTree()),
                        await time(() => FileExplorer.refreshTree({ filesChanged: false }))];
                    return [...times, document.querySelectorAll('.filter-hit').length];
                }, wide.split(path.sep).join('/'));
                assert.equal(found, 1);
                console.log(`        (filter ${first.toFixed(0)} ms, refresh ${refresh.toFixed(0)} ms, no files changed ${kept.toFixed(0)} ms)`);
            } finally {
                await page.evaluate(d => { FileExplorer.clearFilter(); FileExplorer.currentFolder = d; return FileExplorer.refreshTree(); }, P);
                fs.rmSync(wide, { recursive: true, force: true });
            }
        });

        await t.check('a folder of 1500 files opens without a long stall', async () => {
            const many = fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-many-'));
            for (let i = 0; i < 1500; i++) fs.writeFileSync(path.join(many, `p${i}.cpp`), '');
            try {
                const ms = await page.evaluate(async d => {
                    FileExplorer.currentFolder = d;
                    await FileExplorer.refreshTree();
                    const t0 = performance.now();
                    FileExplorer.renderTree();
                    document.body.offsetHeight;
                    return performance.now() - t0;
                }, many.split(path.sep).join('/'));
                assert.ok(ms < 400, `${ms.toFixed(0)} ms to draw and lay out`);
                console.log(`        (${ms.toFixed(0)} ms)`);
            } finally {
                await page.evaluate(d => { FileExplorer.currentFolder = d; return FileExplorer.refreshTree(); }, P);
                fs.rmSync(many, { recursive: true, force: true });
            }
        });

        await t.check('no page errors', async () => assert.deepEqual(pageErrors, []));
    } finally {
        await close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
    t.finish();
}

main().catch((err) => { console.error(err); process.exit(1); });
