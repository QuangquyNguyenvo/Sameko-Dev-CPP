#!/usr/bin/env node
'use strict';

/*
 * Splitting the editor by dragging files: where each drop lands, the divider, the tab strip, the
 * session, and that nothing is left on screen after a drag.
 *   node test/gui/split.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchApp, checker } = require('../helpers/app');

async function main() {
    const t = checker();
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-split-')));
    for (const name of ['alpha.cpp', 'bravo.cpp', 'charlie.cpp', 'delta.cpp', 'echo.cpp']) fs.writeFileSync(path.join(dir, name), `// ${name}\n` + 'int x;\n'.repeat(200));
    const P = dir.split(path.sep).join('/');

    const { page, pageErrors, close } = await launchApp({ settings: { appearance: { theme: 'kawaii-dark', language: 'en' } } });
    page.setDefaultTimeout(8000);

    /** Starts over with these files open, not split; the last one is active. */
    const open = names => page.evaluate(async ({ names, P }) => {
        if (App.isSplit) closeSplit();
        for (const tab of [...App.tabs]) await closeTab(tab.id, { quiet: true });
        App.previousTabId = null;
        for (const name of names) await openFileFromPath(`${P}/${name}`);
        await ensureMonaco();
    }, { names, P });

    const state = () => page.evaluate(() => {
        const name = id => App.tabs.find(tab => tab.id === id)?.name ?? null;
        const shown = editor => App.tabs.find(tab => tab.model && tab.model === editor?.getModel())?.name ?? null;
        return {
            split: App.isSplit, direction: App.splitDirection, focus: App.activeEditor,
            panes: App.isSplit ? [name(App.activeTabId), name(App.splitTabId)] : [name(App.activeTabId)],
            models: App.isSplit ? [shown(App.editor), shown(App.editor2)] : [shown(App.editor)]
        };
    });
    const expectState = async (panes, direction, focus) => {
        const now = await state();
        assert.deepEqual(now.panes, panes);
        assert.deepEqual(now.models, panes, 'the editors show the same files');
        if (direction) assert.equal(now.direction, direction);
        if (focus) assert.equal(now.focus, focus);
    };

    /** A drag with real DragEvents: from a tab ('alpha.cpp'), an explorer row ({ row }) or a path; to a point of the editor. */
    const drag = (from, [fx, fy], { end = 'drop' } = {}) => page.evaluate(async ({ from, fx, fy, end, P }) => {
        const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        const data = new DataTransfer();
        const el = from.row
            ? [...document.querySelectorAll('.explorer-item.file')].find(row => row.dataset.path.endsWith('/' + from.row))
            : [...document.querySelectorAll('#tabs-container .tab')].find(tab => tab.querySelector('.tab-name').textContent === from);
        const fire = (target, type, x, y, relatedTarget = document.body) => target.dispatchEvent(new DragEvent(type,
            { bubbles: true, cancelable: true, composed: true, dataTransfer: data, clientX: x, clientY: y, relatedTarget }));
        const home = el.getBoundingClientRect();
        fire(el, 'dragstart', home.x + 5, home.y + 5);
        fire(el, 'dragenter', home.x + 5, home.y + 5);
        const box = document.getElementById('editors-container').getBoundingClientRect();
        const x = box.x + box.width * fx;
        const y = box.y + box.height * fy;
        const target = document.elementFromPoint(x, y);
        fire(target, 'dragenter', x, y);
        fire(target, 'dragover', x, y);
        await frame();
        const preview = document.querySelector('.dock-preview');

        const seen = {
            onMonaco: !!target.closest('.monaco-editor'),
            on: preview?.classList.contains('on'), label: preview?.textContent,
            width: preview ? parseFloat(preview.style.width) / box.width : 0, height: preview ? parseFloat(preview.style.height) / box.height : 0
        };
        if (end === 'drop') { fire(target, 'drop', x, y); fire(el, 'dragend', x, y); }
        else if (end === 'escape') document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        else if (end === 'blur') window.dispatchEvent(new Event('blur'));
        else if (end === 'leave') fire(target, 'dragleave', x, y, null);
        else if (end === 'outside') { fire(document.querySelector('.status-bar'), 'drop', 10, 10); fire(el, 'dragend', 10, 10); }
        else if (end === 'redrawn') { renderTabs(); document.body.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, buttons: 0 })); }
        else fire(el, 'dragend', x, y);
        await new Promise(done => setTimeout(done, 120));

        return seen;
    }, { from, fx, fy, end, P });

    const left = () => page.evaluate(() => [...document.querySelectorAll('.editor-drop, .dock-preview, .tab.dragging, .drag-over-left, .drag-over-right')].map(el => el.className));
    const CENTRE = [0.5, 0.5], LEFT = [0.05, 0.5], RIGHT = [0.95, 0.5], TOP = [0.5, 0.06], BOTTOM = [0.5, 0.94];

    try {
        await page.setViewportSize({ width: 1400, height: 900 });

        for (const [side, at, panes, direction, focus, label, size] of [
            ['right', RIGHT, ['bravo.cpp', 'alpha.cpp'], 'row', 2, 'Split Right', [0.5, 1]],
            ['left', LEFT, ['alpha.cpp', 'bravo.cpp'], 'row', 1, 'Split Left', [0.5, 1]],
            ['bottom', BOTTOM, ['bravo.cpp', 'alpha.cpp'], 'column', 2, 'Split Down', [1, 0.5]],
            ['top', TOP, ['alpha.cpp', 'bravo.cpp'], 'column', 1, 'Split Up', [1, 0.5]]
        ]) {
            await t.check(`a tab dropped on the ${side} takes that half`, async () => {
                await open(['alpha.cpp', 'bravo.cpp']);
                const seen = await drag('alpha.cpp', at);
                assert.equal(seen.onMonaco, false, 'Monaco does not see the drag');
                assert.equal(seen.on, true);
                assert.equal(seen.label, label);
                assert.ok(Math.abs(seen.width - size[0]) < 0.02 && Math.abs(seen.height - size[1]) < 0.02, JSON.stringify(seen));
                await expectState(panes, direction, focus);
                const boxes = await page.evaluate(() => ['editor-pane-1', 'editor-pane-2'].map(id => document.getElementById(id).getBoundingClientRect().toJSON()));
                if (direction === 'row') assert.ok(boxes[0].right <= boxes[1].left && Math.abs(boxes[0].width - boxes[1].width) < 2);
                else assert.ok(boxes[0].bottom <= boxes[1].top && Math.abs(boxes[0].height - boxes[1].height) < 2);
                assert.deepEqual(await left(), []);
            });
        }

        await t.check('dropped in the middle it just opens there', async () => {
            await open(['alpha.cpp', 'bravo.cpp']);
            const seen = await drag('alpha.cpp', CENTRE);
            assert.equal(seen.label, 'Open here');
            await expectState(['alpha.cpp']);
            assert.equal((await state()).split, false);
        });

        await t.check('a single tab on an edge splits with the same file in both', async () => {
            await open(['alpha.cpp']);
            await drag('alpha.cpp', RIGHT);
            await expectState(['alpha.cpp', 'alpha.cpp'], 'row', 2);
        });

        await t.check('the active tab on an edge leaves the file used before it in the other half', async () => {
            await open(['alpha.cpp', 'bravo.cpp', 'charlie.cpp']);
            await page.evaluate(() => setActive(App.tabs[0].id));
            await drag('alpha.cpp', RIGHT);
            await expectState(['charlie.cpp', 'alpha.cpp'], 'row', 2);
        });

        await t.check('while split each pane is a target, and the file of the other pane swaps', async () => {
            await open(['alpha.cpp', 'bravo.cpp', 'charlie.cpp']);
            await drag('bravo.cpp', RIGHT);
            await expectState(['charlie.cpp', 'bravo.cpp']);
            let seen = await drag('alpha.cpp', [0.25, 0.5]);
            assert.equal(seen.label, 'Open in this pane');
            assert.ok(seen.width < 0.52 && seen.height > 0.95);
            await expectState(['alpha.cpp', 'bravo.cpp'], 'row', 1);
            seen = await drag('alpha.cpp', [0.92, 0.5]);
            assert.equal(seen.label, 'Swap Editors');
            await expectState(['bravo.cpp', 'alpha.cpp'], 'row', 2);
            await drag('charlie.cpp', [0.75, 0.5]);
            await expectState(['bravo.cpp', 'charlie.cpp'], 'row', 2);
        });

        await t.check('the outer edges of the other axis turn the split', async () => {
            await open(['alpha.cpp', 'bravo.cpp', 'charlie.cpp']);
            await drag('bravo.cpp', RIGHT);
            await drag('alpha.cpp', BOTTOM);
            await expectState(['bravo.cpp', 'alpha.cpp'], 'column', 2);
            await drag('bravo.cpp', RIGHT);
            await expectState(['alpha.cpp', 'bravo.cpp'], 'row', 2);
            await drag('bravo.cpp', TOP);
            await expectState(['bravo.cpp', 'alpha.cpp'], 'column', 1);
        });

        await t.check('cursor and scrolling stay with the file', async () => {
            await open(['alpha.cpp', 'bravo.cpp']);
            await page.evaluate(() => { App.editor.setPosition({ lineNumber: 120, column: 3 }); App.editor.revealLineInCenter(120); });
            await drag('alpha.cpp', LEFT);
            const there = await page.evaluate(() => [App.editor2.getPosition().lineNumber, App.editor2.getScrollTop() > 500]);
            assert.deepEqual(there, [120, true]);
            await page.evaluate(() => swapSplitEditors());
            assert.equal(await page.evaluate(() => App.editor.getPosition().lineNumber), 120);
        });

        await t.check('Input stays with its file', async () => {
            await open(['alpha.cpp', 'bravo.cpp']);
            await page.evaluate(() => {
                document.getElementById('input-area').value = 'for B';
                setActive(App.tabs[0].id);
                document.getElementById('input-area').value = 'for A';
            });
            const input = () => page.evaluate(() => document.getElementById('input-area').value);
            await drag('bravo.cpp', RIGHT);
            assert.equal(await input(), 'for B');
            await page.evaluate(() => focusEditorPane(1));
            assert.equal(await input(), 'for A');
            await drag('bravo.cpp', LEFT);
            assert.equal(await input(), 'for B');
            await page.evaluate(() => focusEditorPane(2));
            assert.equal(await input(), 'for A');
            await page.evaluate(() => closeSplit());
            assert.equal(await input(), 'for A');
            await drag('bravo.cpp', RIGHT);
            await page.evaluate(() => focusEditorPane(1));
            await page.evaluate(() => closeSplit({ keep: 2 }));
            assert.equal(await input(), 'for B');
        });

        for (const [name, at, split] of [
            ['side by side', RIGHT, 'row'], ['stacked', BOTTOM, 'column']
        ]) {
            await t.check(`${name}: a tab of either pane dropped in the middle takes the whole editor`, async () => {
                const middles = split === 'row' ? [[0.25, 0.5], CENTRE, [0.75, 0.5]] : [[0.5, 0.25], CENTRE, [0.5, 0.75]];
                for (const tab of ['alpha.cpp', 'bravo.cpp']) {
                    for (const middle of middles) {
                        await open(['alpha.cpp', 'bravo.cpp']);
                        await drag('alpha.cpp', at);
                        await expectState(['bravo.cpp', 'alpha.cpp'], split);
                        const seen = await drag(tab, middle);
                        assert.equal(seen.label, 'Close Split');
                        assert.ok(seen.width > 0.98 && seen.height > 0.98, JSON.stringify(seen));
                        assert.equal((await state()).split, false);
                        await expectState([tab], null, 1);
                        assert.equal(await page.evaluate(() => App.editor.hasTextFocus()), true);
                        assert.deepEqual(await left(), []);
                    }
                }
            });

            await t.check(`${name}: the divider pulled over a pane closes it, and back again does not`, async () => {
                const side = split === 'row' ? 'width' : 'height';
                const pull = async (...stops) => {
                    const box = await page.locator('#resizer-split').boundingBox();
                    const area = await page.locator('#editors-container').boundingBox();
                    const along = share => (split === 'row'
                        ? [area.x + area.width * share, box.y + box.height / 2] : [box.x + box.width / 2, area.y + area.height * share]);
                    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
                    await page.mouse.down();
                    const seen = [];
                    for (const stop of stops) {
                        await page.mouse.move(...along(stop), { steps: 4 });
                        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
                        seen.push(await page.evaluate(() => document.querySelector('.dock-preview.on')?.textContent ?? null));
                    }
                    await page.mouse.up();
                    return seen;
                };
                for (const [edge, stays] of [[0.01, 'alpha.cpp'], [0.99, 'bravo.cpp']]) {
                    await open(['alpha.cpp', 'bravo.cpp']);
                    await drag('alpha.cpp', at);
                    assert.deepEqual(await pull(edge, 0.5), ['Close Split', null]);
                    assert.equal((await state()).split, true);
                    const sizes = await page.evaluate(s => ['editor-pane-1', 'editor-pane-2'].map(id => document.getElementById(id).getBoundingClientRect()[s]), side);
                    assert.ok(Math.abs(sizes[0] - sizes[1]) < 12, JSON.stringify(sizes));
                    assert.deepEqual(await pull(edge), ['Close Split']);
                    assert.equal((await state()).split, false);
                    await expectState([stays], null, 1);
                    assert.deepEqual(await left(), []);
                    assert.equal(await page.evaluate(() => document.body.style.cursor), '');
                }
            });
        }

        await t.check('a file that is not on screen still opens in the pane it is dropped on', async () => {
            await open(['alpha.cpp', 'bravo.cpp', 'charlie.cpp']);
            await drag('bravo.cpp', RIGHT);
            assert.equal((await drag('alpha.cpp', [0.6, 0.5])).label, 'Open in this pane');
            await expectState(['charlie.cpp', 'alpha.cpp'], 'row', 2);
        });

        await t.check('the button beside the tabs is there while split, and keeps the focused file where it was', async () => {
            await open(['alpha.cpp', 'bravo.cpp']);
            const button = page.locator('#btn-close-split');
            assert.equal(await button.isVisible(), false);
            await drag('alpha.cpp', RIGHT);
            assert.equal(await button.isVisible(), true);
            await page.evaluate(() => { App.editor2.setPosition({ lineNumber: 120, column: 2 }); App.editor2.revealLineInCenter(120); });
            await button.click();
            await expectState(['alpha.cpp'], null, 1);
            assert.equal(await button.isVisible(), false);
            assert.deepEqual(await page.evaluate(() => [App.editor.getPosition().lineNumber, App.editor.getScrollTop() > 500, App.editor.hasTextFocus()]), [120, true, true]);
            // One file in both panes: the focused view of it.
            await open(['alpha.cpp']);
            await drag('alpha.cpp', RIGHT);
            await page.evaluate(() => App.editor2.setPosition({ lineNumber: 90, column: 1 }));
            await button.click();
            assert.equal(await page.evaluate(() => App.editor.getPosition().lineNumber), 90);
        });

        await t.check('closing the file of either pane leaves the other one whole', async () => {
            for (const focus of [1, 2]) {
                for (const [closed, stays] of [['bravo.cpp', 'alpha.cpp'], ['alpha.cpp', 'bravo.cpp']]) {
                    await open(['alpha.cpp', 'bravo.cpp', 'charlie.cpp']);
                    await page.evaluate(() => setActive(App.tabs[1].id));
                    await drag('alpha.cpp', RIGHT);
                    await expectState(['bravo.cpp', 'alpha.cpp'], 'row', 2);
                    await page.evaluate(n => focusEditorPane(n), focus);
                    await page.evaluate(name => closeTab(App.tabs.find(tab => tab.name === name).id, { quiet: true }), closed);
                    assert.equal((await state()).split, false);
                    await expectState([stays], null, 1);
                }
            }
        });

        await t.check('a file row of the explorer splits, and opens from the tab strip', async () => {
            await open(['alpha.cpp', 'bravo.cpp']);
            await page.evaluate(async d => { FileExplorer.currentFolder = d; FileExplorer.open(); await FileExplorer.refreshTree(); }, P);
            await page.locator('.explorer-item.file[data-path$="/echo.cpp"]').first().waitFor();
            await drag({ row: 'delta.cpp' }, BOTTOM);
            await page.waitForFunction(() => App.isSplit);
            await expectState(['bravo.cpp', 'delta.cpp'], 'column', 2);
            await page.evaluate(() => {
                const data = new DataTransfer();
                const row = [...document.querySelectorAll('.explorer-item.file')].find(el => el.dataset.path.endsWith('/echo.cpp'));
                const first = document.querySelector('#tabs-container .tab');
                const box = first.getBoundingClientRect();
                const at = { bubbles: true, cancelable: true, dataTransfer: data, clientX: box.x + 2, clientY: box.y + 5 };
                row.dispatchEvent(new DragEvent('dragstart', at));
                first.dispatchEvent(new DragEvent('dragenter', at));
                window.__taken = !first.dispatchEvent(new DragEvent('dragover', at));
                first.dispatchEvent(new DragEvent('drop', at));
                row.dispatchEvent(new DragEvent('dragend', at));
            });
            await page.waitForFunction(() => App.tabs[0].name === 'echo.cpp');
            assert.equal(await page.evaluate(() => window.__taken), true);
            assert.deepEqual(await left(), []);
        });

        await t.check('system files: the first to the target, the others just open', async () => {
            await open(['alpha.cpp']);
            const seen = await page.evaluate(async () => {
                const data = new DataTransfer();
                data.items.add(new File(['x'], 'bravo.cpp'));
                data.items.add(new File(['x'], 'charlie.cpp'));
                const box = document.getElementById('editors-container').getBoundingClientRect();
                const at = { bubbles: true, cancelable: true, dataTransfer: data, clientX: box.right - 10, clientY: box.y + box.height / 2, relatedTarget: document.body };
                document.body.dispatchEvent(new DragEvent('dragenter', at));
                const target = document.elementFromPoint(at.clientX, at.clientY);
                target.dispatchEvent(new DragEvent('dragover', at));
                await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
                const label = document.querySelector('.dock-preview.on')?.textContent;
                target.dispatchEvent(new DragEvent('drop', at));
                return { catcher: target.className, label };
            });
            assert.deepEqual(seen, { catcher: 'editor-drop', label: 'Split Right' });
            assert.deepEqual(await left(), []);
            // These files have no path on disk; a real drop of files on the edge:
            const cdp = await page.context().newCDPSession(page);
            const box = await page.evaluate(() => document.getElementById('editors-container').getBoundingClientRect().toJSON());
            const data = { items: [], files: ['bravo.cpp', 'charlie.cpp'].map(name => path.join(dir, name)), dragOperationsMask: 1 };
            for (const type of ['dragEnter', 'dragOver', 'drop']) {
                await cdp.send('Input.dispatchDragEvent', { type, x: Math.round(box.x + box.width - 12), y: Math.round(box.y + box.height / 2), data });
            }
            await cdp.detach();
            await page.waitForFunction(() => App.isSplit && App.tabs.length === 3);
            await expectState(['alpha.cpp', 'bravo.cpp'], 'row', 2);
            assert.deepEqual(await left(), []);
        });

        for (const end of ['escape', 'blur', 'leave', 'outside', 'dragend', 'redrawn']) {
            await t.check(`nothing is left after a drag that ends by: ${end}`, async () => {
                await open(['alpha.cpp', 'bravo.cpp']);
                const seen = await drag('alpha.cpp', RIGHT, { end });
                assert.equal(seen.on, true);
                assert.equal((await state()).split, false);
                assert.deepEqual(await left(), []);
            });
        }

        await t.check('a drag the app does not know is left alone', async () => {
            await open(['alpha.cpp', 'bravo.cpp']);
            const taken = await page.evaluate(() => {
                const data = new DataTransfer();
                data.setData('text/plain', 'hello');
                const at = { bubbles: true, cancelable: true, dataTransfer: data };
                const strip = document.getElementById('tabs-container');
                strip.dispatchEvent(new DragEvent('dragenter', at));
                return [!strip.dispatchEvent(new DragEvent('dragover', at)), !document.getElementById('editor-pane-1').dispatchEvent(new DragEvent('dragover', at)), !!document.querySelector('.editor-drop')];
            });
            assert.deepEqual(taken, [false, false, false]);
        });

        await t.check('a tab dragged with the mouse: along the strip, then onto the editor', async () => {
            await open(['alpha.cpp', 'bravo.cpp', 'charlie.cpp']);
            const names = () => page.evaluate(() => App.tabs.map(tab => tab.name));
            const tab = name => page.locator('#tabs-container .tab', { hasText: name });
            await tab('charlie.cpp').dragTo(tab('alpha.cpp'), { targetPosition: { x: 6, y: 12 } });
            await page.waitForFunction(() => App.tabs[0].name === 'charlie.cpp');
            assert.deepEqual(await names(), ['charlie.cpp', 'alpha.cpp', 'bravo.cpp']);
            const box = await page.locator('#editors-container').boundingBox();
            await tab('alpha.cpp').hover();
            await page.mouse.down();
            await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5, { steps: 4 });
            await page.mouse.move(box.x + box.width - 20, box.y + box.height * 0.5, { steps: 4 });
            await page.waitForFunction(() => document.querySelector('.dock-preview.on')?.textContent === 'Split Right');
            await page.mouse.up();
            await page.waitForFunction(() => App.isSplit);
            await expectState(['charlie.cpp', 'alpha.cpp'], 'row', 2);
            assert.deepEqual(await left(), []);
            assert.deepEqual(await names(), ['charlie.cpp', 'alpha.cpp', 'bravo.cpp']);
        });

        await t.check('the tab strip says which half shows what, without moving the tabs', async () => {
            await open(['alpha.cpp', 'bravo.cpp', 'charlie.cpp']);
            const widths = () => page.evaluate(() => [...document.querySelectorAll('#tabs-container .tab')].map(el => Math.round(el.getBoundingClientRect().width)));
            const marks = () => page.evaluate(() => [...document.querySelectorAll('#tabs-container .tab')].map(el => el.querySelector('.tab-half')?.dataset.half ?? null));
            const before = await widths();
            await drag('alpha.cpp', RIGHT);
            assert.deepEqual(await marks(), ['right', null, 'left']);
            assert.deepEqual(await widths(), before);
            assert.equal(await page.evaluate(() => document.querySelector('.editor-pane.focused').id), 'editor-pane-2');
            await drag('alpha.cpp', TOP);
            assert.deepEqual(await marks(), ['top', null, 'bottom']);
            await page.evaluate(() => closeSplit());
            assert.deepEqual(await marks(), [null, null, null]);
            assert.equal(await page.evaluate(() => !!document.querySelector('.editor-pane.focused')), false);
        });

        for (const direction of ['row', 'column']) {
            await t.check(`the divider resizes (${direction}), keeps a least size, and resets on double click`, async () => {
                await open(['alpha.cpp', 'bravo.cpp']);
                await drag('alpha.cpp', direction === 'row' ? RIGHT : BOTTOM);
                const side = direction === 'row' ? 'width' : 'height';
                const sizes = () => page.evaluate(s => ['editor-pane-1', 'editor-pane-2'].map(id => document.getElementById(id).getBoundingClientRect()[s]), side);
                const before = await sizes();
                const pull = async by => {
                    const box = await page.locator('#resizer-split').boundingBox();
                    const x = box.x + box.width / 2, y = box.y + box.height / 2;
                    await page.mouse.move(x, y);
                    await page.mouse.down();
                    await page.mouse.move(x + (direction === 'row' ? by : 0), y + (direction === 'row' ? 0 : by), { steps: 5 });
                    await page.mouse.up();
                };
                await pull(70);
                const after = await sizes();
                assert.ok(Math.abs(after[0] - before[0] - 70) < 2, JSON.stringify([before, after]));
                const editor = await page.evaluate(s => Math.abs(App.editor.getLayoutInfo()[s] - document.getElementById('editor-container').getBoundingClientRect()[s]), side);
                assert.ok(editor < 2, 'Monaco follows: ' + editor);
                const area = await page.locator('#editors-container').boundingBox();
                const divider = await page.locator('#resizer-split').boundingBox();
                const [from, to] = direction === 'row' ? [divider.x, area.x + area.width] : [divider.y, area.y + area.height];
                await pull(to - from - (direction === 'row' ? 130 : 55));
                assert.equal((await state()).split, true);
                assert.ok((await sizes())[1] >= (direction === 'row' ? 198 : 78), JSON.stringify(await sizes()));
                await page.locator('#resizer-split').dblclick();
                const reset = await sizes();
                assert.ok(Math.abs(reset[0] - reset[1]) < 2, JSON.stringify(reset));
            });
        }

        await t.check('stacked panes keep some height in a short window', async () => {
            await open(['alpha.cpp', 'bravo.cpp']);
            await drag('alpha.cpp', BOTTOM);
            await page.evaluate(() => setSplitRatio(0.95));
            await page.setViewportSize({ width: 1000, height: 420 });
            const heights = await page.evaluate(() => ['editor-container', 'editor-container-2'].map(id => document.getElementById(id).clientHeight));
            await page.setViewportSize({ width: 1400, height: 900 });
            assert.ok(heights.every(h => h > 40), JSON.stringify(heights));
        });

        await t.check('the menus: Split Right, Split Down, Close Split, Open to the Side', async () => {
            await open(['alpha.cpp', 'bravo.cpp']);
            const menu = async (name, item) => {
                await page.locator('#tabs-container .tab', { hasText: name }).click({ button: 'right' });
                await page.locator('.tab-context-item', { hasText: item }).click();
            };
            await menu('alpha.cpp', 'Split Right');
            await expectState(['bravo.cpp', 'alpha.cpp'], 'row', 2);
            await menu('alpha.cpp', 'Split Down');
            await expectState(['bravo.cpp', 'alpha.cpp'], 'column', 2);
            await menu('alpha.cpp', 'Close Split');
            assert.equal((await state()).split, false);
            await page.locator('.explorer-files-section .explorer-item.file', { hasText: 'delta.cpp' }).click({ button: 'right' });
            await page.locator('.tab-context-item', { hasText: 'Open to the Side' }).click();
            await page.waitForFunction(() => App.isSplit);
            await expectState(['alpha.cpp', 'delta.cpp'], 'row', 2);
        });

        await t.check('the session brings back the direction, the sizes and the files', async () => {
            await open(['alpha.cpp', 'bravo.cpp', 'charlie.cpp']);
            await drag('bravo.cpp', BOTTOM);
            await page.evaluate(() => { setSplitRatio(0.7); saveSession(true); });
            await page.evaluate(async () => {
                const session = await window.electronAPI.stateRead('session');
                closeSplit();
                for (const tab of [...App.tabs]) await closeTab(tab.id, { quiet: true });
                await reopenSessionTabs(session, { includeUnsaved: true });
            });
            await page.waitForFunction(() => App.isSplit);
            await expectState(['charlie.cpp', 'bravo.cpp'], 'column');
            assert.equal(await page.evaluate(() => App.splitRatio), 0.7);
            const share = await page.evaluate(() => {
                const [a, b] = ['editor-pane-1', 'editor-pane-2'].map(id => document.getElementById(id).getBoundingClientRect().height);
                return a / (a + b);
            });
            assert.ok(Math.abs(share - 0.7) < 0.03, String(share));
        });

        await t.check('no page errors', () => assert.deepEqual(pageErrors, []));
    } finally {
        await close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
    t.finish();
}

main().catch(error => { console.error(error); process.exit(1); });
