#!/usr/bin/env node
'use strict';

/*
 * The dock: moving panels by real drags, showing and hiding them, layouts, and what a restart
 * keeps. The layout model itself is covered by test/unit/dock-model.js.
 *   node test/gui/docking.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchApp, checker } = require('../helpers/app');

/** Which panels are really on screen. */
const onScreen = page => page.evaluate(() => DockModel.VIEWS.filter(view => DOCK_VIEWS[view].el?.getClientRects().length > 0));
/** 'a,b/c|d' for a zone, the form the presets use. */
const zone = (page, name) => page.evaluate(n => Dock.layout[n].map(lane => lane.groups.map(g => g.tabs.join(',')).join('/')).join('|'), name);
const box = async (page, selector) => {
    const found = await page.locator(selector).first().boundingBox();
    assert.ok(found, `${selector} is not on screen`);
    return found;
};

/** Drags the middle of a handle to a place in a box (fractions of its width and height). */
async function drag(page, handle, target, fx, fy, { cancel = false } = {}) {
    const from = await box(page, handle);
    const to = await box(page, target);
    const x = from.x + from.width / 2;
    const y = from.y + from.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    try {
        await page.mouse.move(x + 10, y + 4, { steps: 3 });
        await page.mouse.move(to.x + to.width * fx, to.y + to.height * fy, { steps: 10 });
        if (cancel) await page.keyboard.press('Escape');
    } finally {
        await page.mouse.up();
    }
    assert.equal(await page.locator('.dock-ghost, .dock-preview').count(), 0);
}

async function main() {
    const t = checker();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-dock-'));
    const inputFile = path.join(dir, 'big.inp');
    fs.writeFileSync(inputFile, '1 2 3\n');
    const { page, pageErrors, close, profile } = await launchApp({
        // Settings as versions before layouts wrote them.
        settings: { appearance: { theme: 'kawaii-dark', language: 'en' }, panels: { showIO: true, terminalDocked: false, ioDocked: false, showTerm: true, ioWidth: 300 } },
    });
    page.setDefaultTimeout(10000);
    const BOTTOM = '.dock-group[data-zone="bottom"]';
    const EDITOR = '.content-wrapper > .main';

    try {
        await t.check('without a file only the welcome screen shows', async () => {
            assert.deepEqual(await onScreen(page), []);
            assert.equal(await page.locator('#welcome').isVisible(), true);
        });

        await t.check('settings of an older version become a layout', async () => {
            await page.evaluate(() => {
                newFile();
                ccProblem = { name: 'D', tests: [{ input: '1\n', output: '1\n' }] };
                ccTestIndex = -1;
                updateTestNavUI();
                renderTestResults();
                document.getElementById('input-area').value = 'typed text';
            });
            assert.deepEqual(await onScreen(page), ['io', 'terminal']);
            assert.equal(await zone(page, 'right'), 'io|terminal|debug');
            assert.equal(Math.round((await box(page, '#io-section')).width), 300);
        });

        await t.check('dragging I/O onto the bottom tabs opens it there, alone', async () => {
            await page.evaluate(() => Dock.show('problems'));
            await drag(page, '#io-section .io-panel-input .panel-title', BOTTOM, 0.5, 0.5);
            assert.equal(await zone(page, 'bottom'), 'problems,tests,stress,io');
            assert.deepEqual(await onScreen(page), ['io', 'terminal']);
            assert.equal(await page.locator('#input-area').inputValue(), 'typed text');
            assert.equal(await page.locator('#output-area').isVisible(), true, 'Output shows in the bottom too');
        });

        await t.check('every bottom tab shows exactly its own panel', async () => {
            for (const name of ['tests', 'stress', 'io', 'problems']) {
                await page.locator(`.panel-title.${name}[data-panel]`).click();
                assert.deepEqual(await onScreen(page), DOCK_ORDER.filter(view => view === name || view === 'terminal'));
            }
        });

        await t.check('the shown tab folds the bottom panel and opens it again', async () => {
            await page.locator('.panel-title.problems').click();
            assert.deepEqual(await onScreen(page), ['terminal']);
            assert.equal(await page.locator('.panel-title.tests').isVisible(), true, 'the tab strip stays');
            await page.locator('.panel-title.tests').click();
            assert.deepEqual(await onScreen(page), ['terminal', 'tests']);
        });

        await t.check('a tab dragged along the strip changes the order', async () => {
            await drag(page, '.panel-title.io[data-panel]', '.panel-title.problems', 0.1, 0.5);
            assert.equal(await zone(page, 'bottom'), 'io,problems,tests,stress');
        });

        await t.check('a panel can stack under another, and sit side by side below', async () => {
            await drag(page, '.panel-title.tests', '#terminal-section', 0.5, 0.9);
            assert.equal(await zone(page, 'right'), 'terminal/tests|debug');
            await drag(page, '.panel-title.stress', BOTTOM, 0.93, 0.6);
            assert.equal(await zone(page, 'bottom'), 'io,problems|stress');
            assert.deepEqual(await onScreen(page), ['io', 'terminal', 'tests', 'stress']);
            // Its buttons went along.
            assert.equal(await page.locator('.dock-group[data-view="stress"] #btn-stress-run').isVisible(), true);
            assert.equal(await page.locator('.dock-group[data-view="tests"] #btn-test-graph').isVisible(), true);
        });

        await t.check('the edges of the editor make a new column', async () => {
            await drag(page, '.panel-title.io[data-panel]', EDITOR, 0.1, 0.4);
            assert.equal(await zone(page, 'left'), 'explorer|io');
            assert.equal(await page.locator('#input-area').inputValue(), 'typed text');
        });

        await t.check('Escape, the middle of the editor and its own place change nothing', async () => {
            const before = await page.evaluate(() => DockModel.signature(Dock.layout));
            await drag(page, '.panel-title.problems', EDITOR, 0.1, 0.4, { cancel: true });
            await drag(page, '.panel-title.problems', EDITOR, 0.5, 0.3);
            await drag(page, '.panel-title.problems', '.dock-group[data-view="problems"]', 0.5, 0.6);
            assert.equal(await page.evaluate(() => DockModel.signature(Dock.layout)), before);
        });

        await t.check('a panel moves from its right-click menu, and hides', async () => {
            await page.locator('.panel-title.tests').click({ button: 'right' });
            await page.locator('.tab-context-item', { hasText: 'Move to the bottom' }).click();
            assert.equal(await zone(page, 'bottom'), 'problems,tests|stress');
            await page.locator('.panel-title.tests').click({ button: 'right' });
            await page.locator('.tab-context-item', { hasText: 'Hide this panel' }).click();
            assert.equal(await page.locator('.panel-title.tests').isVisible(), false);
            await page.evaluate(() => showTestsTab());
            assert.deepEqual((await onScreen(page)).includes('tests'), true, 'showing it brings the tab back');
        });

        await t.check('an input file replaces the box wherever I/O is', async () => {
            await page.evaluate(() => { Dock.moveToZone('io', 'bottom'); });
            await page.evaluate(f => setInputFile(f), inputFile);
            await page.locator('#input-file-head').filter({ hasText: '1 2 3' }).waitFor();
            assert.equal(await page.locator('#input-area').isVisible(), false);
            await page.evaluate(() => setInputFile(null));
            assert.equal(await page.locator('#input-area').isVisible(), true);
        });

        await t.check('focus, caret and scrolling stay in a panel that moves', async () => {
            await page.evaluate(() => {
                const input = document.getElementById('input-area');
                input.value = Array(200).fill('1 2 3').join('\n');
                input.focus();
                input.setSelectionRange(600, 600);
                input.scrollTop = 900;
                Dock.moveToZone('io', 'right');
            });
            const at = await page.evaluate(() => {
                const input = document.getElementById('input-area');
                return { focus: document.activeElement === input, caret: input.selectionStart, top: input.scrollTop };
            });
            assert.deepEqual(at, { focus: true, caret: 600, top: 900 });
        });

        await t.check('every preset draws every panel once, inside the window', async () => {
            // Three times over: moving panels that held focus before once crashed the renderer.
            const ids = await page.evaluate(() => Object.keys(DockModel.PRESETS));
            for (const id of [...ids, ...ids, ...ids]) {
                const result = await page.evaluate(preset => {
                    Dock.apply(preset);
                    for (const view of DockModel.VIEWS) if (view !== 'debug') Dock.show(view);
                    const editor = document.querySelector('.content-wrapper > .main').getBoundingClientRect();
                    const outside = [...document.querySelectorAll('.dock-group')].filter(card => {
                        const r = card.getBoundingClientRect();
                        return r.width && (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1);
                    }).length;
                    return {
                        outside, editor: editor.width > 250 && editor.height > 120,
                        once: DockModel.VIEWS.every(view => !DOCK_VIEWS[view].el || document.querySelectorAll('#' + DOCK_VIEWS[view].el.id).length === 1),
                        preset: DockModel.presetOf(Dock.layout)
                    };
                }, id);
                assert.deepEqual(result, { outside: 0, editor: true, once: true, preset: id }, id);
            }
        });

        await t.check('the bottom panel spans what the layout says', async () => {
            const span = align => page.evaluate(value => {
                Dock.apply('codeblocks');
                Dock.show('explorer');
                Dock.show('io');
                Dock.show('terminal');
                Dock.setOption('align', value);
                const rect = id => document.getElementById(id).getBoundingClientRect();
                const bottom = rect('dock-bottom');
                return [bottom.left <= rect('dock-left').left + 1, bottom.right >= rect('dock-right').right - 1];
            }, align);
            assert.deepEqual(await span('center'), [false, false]);
            assert.deepEqual(await span('left'), [true, false]);
            assert.deepEqual(await span('right'), [false, true]);
            assert.deepEqual(await span('full'), [true, true]);
        });

        await t.check('file tabs and the icon bar move with the layout, and back', async () => {
            const where = () => page.evaluate(() => ({
                tabs: document.getElementById('file-tabs').parentElement.id || 'header',
                io: !!document.getElementById('btn-toggle-io').closest('#dock-rail'),
                explorer: !!document.getElementById('btn-toggle-explorer').closest('#dock-rail'),
                search: document.getElementById('btn-header-search').getClientRects().length > 0
            }));
            await page.evaluate(() => Dock.apply('vscode'));
            assert.deepEqual(await where(), { tabs: 'editor-section', io: true, explorer: true, search: true });
            await page.locator('#dock-rail #btn-toggle-io').click();
            await page.evaluate(() => Dock.apply('sameko'));
            assert.deepEqual(await where(), { tabs: 'header', io: false, explorer: false, search: false });
            const order = await page.evaluate(() => [...document.getElementById('panel-toggles').children].map(button => button.id));
            assert.deepEqual(order, ['btn-toggle-io', 'btn-toggle-term', 'btn-toggle-problems', 'btn-cc']);
        });

        await t.check('dividers resize, and a double-click gives the size back', async () => {
            await page.evaluate(() => { Dock.apply('classic'); Dock.show('explorer'); });
            const width = async () => Math.round((await box(page, '#explorer-sidebar')).width);
            const start = await width();
            const gutter = await box(page, '#dock-left .dock-gutter');
            await page.mouse.move(gutter.x + 5, gutter.y + 200);
            await page.mouse.down();
            await page.mouse.move(gutter.x + 65, gutter.y + 200, { steps: 6 });
            await page.mouse.up();
            assert.equal(await width(), start + 60);
            await page.evaluate(() => Dock.apply('vscode'));
            assert.equal(await width(), start + 60, 'the width goes along to another layout');
            await page.locator('#dock-left .dock-gutter').dblclick({ position: { x: 5, y: 200 } });
            assert.equal(await width(), start);
        });

        await t.check('a small window keeps the editor and every panel usable', async () => {
            const sizes = () => page.evaluate(() => {
                const r = id => document.querySelector(id).getBoundingClientRect();
                return {
                    editor: r('.content-wrapper > .main'), io: r('#io-section'), terminal: r('#terminal-section'),
                    scroll: document.documentElement.scrollWidth - innerWidth, bottom: r('#dock-bottom').bottom - innerHeight
                };
            });
            // The height was dragged on a tall screen.
            await page.evaluate(() => { Dock.apply('classic'); Dock.show('explorer'); Dock.show('problems'); Dock.layout.height = 900; Dock.apply('classic'); });
            for (const [width, height] of [[1024, 700], [800, 600], [700, 500], [1280, 420]]) {
                await page.setViewportSize({ width, height });
                await page.waitForTimeout(150);
                const s = await sizes();
                const note = `${width}x${height} ${JSON.stringify(s)}`;
                assert.ok(s.editor.width >= 280 && s.editor.height >= 110, 'editor ' + note);
                assert.ok(s.io.width >= 120 && s.terminal.width >= 120, 'columns ' + note);
                assert.ok(s.scroll <= 0 && s.bottom <= 0, 'outside ' + note);
            }
            await page.setViewportSize({ width: 1280, height: 800 });
            await page.evaluate(() => { Dock.layout.height = null; Dock.apply('sameko'); });
        });

        await t.check('a divider stops where the editor would get too small', async () => {
            await page.evaluate(() => { Dock.apply('classic'); Dock.show('explorer'); Dock.show('problems'); });
            const pull = async (selector, dx, dy) => {
                const b = await box(page, selector);
                await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
                await page.mouse.down();
                await page.mouse.move(b.x + dx, b.y + dy, { steps: 6 });
                await page.mouse.up();
            };
            await pull('#dock-left .dock-gutter', 1000, 100);
            await pull('#dock-bottom-gutter', 100, -700);
            const editor = await box(page, '.content-wrapper > .main');
            assert.ok(Math.abs(editor.width - 340) <= 2, `width ${editor.width}`);
            assert.ok(Math.abs(editor.height - 160) <= 2, `height ${editor.height}`);
            await page.evaluate(() => resetLayout());
        });

        await t.check('the gap between cards comes from one place', async () => {
            const widths = await page.evaluate(() => {
                Dock.apply('classic');
                Dock.show('explorer');
                const root = document.documentElement.style;
                const width = () => document.getElementById('explorer-sidebar').getBoundingClientRect().width;
                const before = width();
                root.setProperty('--island-gap', '24px');
                const after = width();
                root.removeProperty('--island-gap');
                return [before, after];
            });
            assert.equal(widths[0], widths[1]);
        });

        await t.check('the debugger shares the row of tabs instead of taking one for its status', async () => {
            await page.evaluate(() => {
                localStorage.setItem('sameko-debug-guide-seen', '1');
                Dock.apply('sameko');
                Dock.move('debug', { group: DockModel.find(Dock.layout, 'problems').group });
                Dock.toggle('debug');
                Dock.show('debug');
            });
            const status = page.locator('#sdbg-status');
            assert.equal(await status.evaluate(el => !!el.closest('.dock-group > .panel-head')), true);
            const strip = await box(page, `${BOTTOM} > .panel-head`);
            const toolbar = await box(page, '.sdbg-toolbar');
            assert.ok(toolbar.y - (strip.y + strip.height) < 2, `toolbar ${toolbar.y}, tabs end ${strip.y + strip.height}`);
            await page.locator('.panel-title.problems').click();
            assert.equal(await status.isVisible(), false, 'only on its own tab');
            // Alone in a column it has its own title row again, in the order it was built.
            await page.evaluate(() => { Dock.move('debug', { zone: 'right' }); Dock.show('debug'); });
            assert.deepEqual(await page.locator('.sdbg-head-bar').evaluate(bar => [...bar.children].map(el => el.classList[el.classList.length - 1])),
                ['sdbg-title', 'sdbg-status', 'sdbg-help-btn', 'sdbg-close']);
            await page.evaluate(() => { Dock.close('debug'); resetLayout(); });
        });

        await t.check('every icon of the icon bar shows, also while its panel is open', async () => {
            await page.evaluate(() => { Dock.apply('vscode'); for (const view of DockModel.VIEWS) Dock.show(view); });
            const blank = await page.evaluate(() => [...document.querySelectorAll('#dock-rail .toggle-btn')].filter(button => {
                button.classList.add('active');
                return ![...button.querySelectorAll('use')].some(use => getComputedStyle(use).display !== 'none');
            }).map(button => button.title));
            assert.deepEqual(blank, []);
            await page.evaluate(() => { Dock.close('debug'); resetLayout(); });
        });

        await t.check('I/O cards start on one line at every width, and their heads never wrap', async () => {
            await page.evaluate(() => {
                Dock.apply('classic');
                Dock.show('io');
                ccProblem = { name: 'D', tests: [{ input: '1', output: '1' }] };
                updateTestNavUI();
            });
            const offsets = () => page.evaluate(() => [...document.querySelectorAll('#io-section > .io-panel:not(.hidden)')].map(card => {
                const top = card.getBoundingClientRect().top;
                const text = [...card.querySelectorAll('textarea, pre')].find(el => el.getClientRects().length);
                return Math.round(text.getBoundingClientRect().top - top);
            }));
            for (const width of [320, 250, 220, 170, 150]) {
                await page.evaluate(px => { DockModel.find(Dock.layout, 'io').lane.size = px; Dock.apply(Dock.layout); }, width);
                const found = await offsets();
                assert.equal(new Set(found).size, 1, `column ${width}: ${found}`);
            }
            await page.evaluate(() => Dock.moveToZone('io', 'bottom'));
            const found = await offsets();
            assert.equal(new Set(found).size, 1, `bottom: ${found}`);
            await page.evaluate(() => resetLayout());
        });

        await t.check('reaching a hidden text box by keyboard does not shift the terminal', async () => {
            await page.evaluate(() => { Dock.show('terminal'); for (let i = 0; i < 60; i++) log('line ' + i, 'info'); });
            await page.locator('#terminal .xterm-helper-textarea').waitFor({ state: 'attached' });
            const scrolled = await page.evaluate(() => {
                const hidden = document.querySelector('#terminal .xterm-helper-textarea');
                hidden.focus();
                hidden.scrollIntoView();
                return [...document.querySelectorAll('#terminal, .terminal-view, .terminal-section, .dock-group, .content-wrapper')].map(el => el.scrollTop).filter(Boolean);
            });
            assert.deepEqual(scrolled, []);
        });

        await t.check('menus show only what can be used now', async () => {
            const items = async name => {
                await page.locator(`[data-menu="${name}"]`).click();
                const found = await page.locator(`#menu-${name} > .dropdown-item`).evaluateAll(list => list.filter(el => el.getClientRects().length).map(el => el.dataset.action));
                await page.evaluate(() => closeMenus());
                return found;
            };
            await page.evaluate(() => { if (App.isSplit) closeSplit(); });
            assert.deepEqual(await items('view'), ['hidepanels', 'layouts', 'spliteditor', 'graphpreview']);
            assert.deepEqual((await items('run')).filter(a => a !== 'submittooj'), ['buildrun', 'run', 'compile', 'debugstart', 'gettests']);
            await page.evaluate(() => openSplit());
            assert.deepEqual(await items('view'), ['hidepanels', 'layouts', 'spliteditor', 'swapsplit', 'graphpreview']);
            assert.equal(await page.locator('#menu-view [data-action="spliteditor"] [data-label]').textContent(), 'Close Split');
            await page.evaluate(() => closeSplit());
            // A panel's button switches it, and the menu stays open for the next one.
            await page.locator('[data-menu="view"]').click();
            const button = page.locator('#menu-panels [data-view="tests"]');
            const before = await button.getAttribute('aria-pressed');
            await button.click();
            assert.notEqual(await button.getAttribute('aria-pressed'), before);
            assert.equal(await page.locator('#menu-view').isVisible(), true);
            await page.evaluate(() => closeMenus());
        });

        await t.check('Hide All Panels clears the window and brings the same panels back', async () => {
            await page.evaluate(() => { Dock.apply('contest'); Dock.hide('explorer'); });
            const before = await onScreen(page);
            assert.ok(before.length);
            await page.evaluate(() => ACTION_HANDLERS.toggleAllPanels());
            assert.deepEqual(await onScreen(page), []);
            await page.evaluate(() => ACTION_HANDLERS.toggleAllPanels());
            assert.deepEqual(await onScreen(page), before);
        });

        await t.check('the Layouts popover switches and saves layouts', async () => {
            assert.equal(await page.evaluate(() => typeof LayoutPicker), 'undefined', 'it loads on first use');
            await page.locator('#btn-layout').click();
            const picker = page.locator('#layout-picker');
            await picker.locator('[data-preset="clion"]').click();
            assert.equal(await page.evaluate(() => DockModel.presetOf(Dock.layout)), 'clion');
            assert.equal(await picker.locator('[data-preset="clion"]').getAttribute('aria-pressed'), 'true');

            await picker.locator('.lp-row[data-view="tests"] [data-value="right"]').click();
            assert.equal(await page.evaluate(() => DockModel.find(Dock.layout, 'tests').zone), 'right');
            assert.equal(await picker.locator('[data-preset][aria-pressed="true"]').count(), 0);

            await picker.locator('.lp-add').click();
            await picker.getByPlaceholder('Layout name').fill('<b>mine</b>');
            await page.keyboard.press('Enter');
            assert.equal(await picker.locator('[data-saved]').getAttribute('aria-pressed'), 'true');
            assert.equal(await picker.locator('[data-saved] .lp-name').textContent(), '<b>mine</b>');

            await picker.locator('[data-preset="sameko"]').click();
            await picker.locator('[data-saved]').click();
            assert.equal(await page.evaluate(() => DockModel.find(Dock.layout, 'tests').zone), 'right');
            await page.keyboard.press('Escape');
            assert.equal(await picker.isVisible(), false);
            assert.equal(await page.evaluate(() => document.activeElement.id), 'btn-layout');
        });

        await t.check('View › Layouts opens it, and a click outside closes it', async () => {
            await page.locator('[data-menu="view"]').click();
            await page.locator('#menu-view [data-action="layouts"]').click();
            const picker = page.locator('#layout-picker');
            await picker.waitFor({ state: 'visible' });
            await page.mouse.click(300, 400);
            await picker.waitFor({ state: 'hidden' });
        });

        await t.check('layout, sizes and saved layouts survive a restart', async () => {
            await page.evaluate(() => { Dock.show('tests'); Dock.setOption('align', 'left'); });
            const expected = await page.evaluate(() => DockModel.signature(Dock.layout));
            await page.evaluate(() => saveSettings());
            const saved = JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8'));
            assert.equal(saved.panels.saved[0].name, '<b>mine</b>');

            const restored = await launchApp({ settings: saved });
            try {
                await restored.page.evaluate(() => newFile());
                assert.equal(await restored.page.evaluate(() => DockModel.signature(Dock.layout)), expected);
                assert.ok((await onScreen(restored.page)).includes('tests'));
                assert.deepEqual(restored.pageErrors, []);
            } finally {
                await restored.close();
            }
        });

        await t.check('a saved layout can be deleted', async () => {
            await page.locator('#btn-layout').click();
            await page.locator('#layout-picker .lp-saved-item').hover();
            await page.locator('#layout-picker .lp-remove').click();
            assert.equal(await page.locator('#layout-picker [data-saved]').count(), 0);
            assert.deepEqual(await page.evaluate(() => App.settings.panels.saved), []);
            await page.keyboard.press('Escape');
        });

        await t.check('Reset Layout returns to the default', async () => {
            await page.evaluate(() => resetLayout());
            assert.equal(await page.evaluate(() => DockModel.presetOf(Dock.layout)), 'sameko');
            assert.deepEqual(await page.evaluate(() => Dock.layout.widths), {});
        });

        await t.check('a damaged saved layout does not stop the app', async () => {
            const broken = await launchApp({ settings: { panels: { layout: { left: 5, right: [{ groups: [{ tabs: ['io', 'io', 'x'] }] }], height: 'tall' }, saved: 'none' } } });
            try {
                await broken.page.evaluate(() => { newFile(); Dock.show('problems'); });
                assert.ok((await onScreen(broken.page)).includes('problems'));
                assert.deepEqual(broken.pageErrors, []);
            } finally {
                await broken.close();
            }
        });

        await t.check('no page errors', async () => assert.deepEqual(pageErrors, []));
    } finally {
        await close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
    t.finish();
}

const DOCK_ORDER = ['explorer', 'io', 'terminal', 'problems', 'tests', 'stress', 'debug'];

main().catch((err) => { console.error(err); process.exit(1); });
