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
const bottomTabs = page => page.locator('#dock-bottom .panel-title[data-panel]:visible').evaluateAll(tabs => tabs.map(tab => tab.dataset.panel));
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
    // Everything in one row of tabs below, I/O in a closed column, file tabs in the title bar.
    await page.evaluate(() => { window.BELOW = DockModel.parse({ left: '!explorer', right: '!io|!debug', bottom: 'problems,terminal*,tests,stress,hours' }); });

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
            assert.equal(await zone(page, 'bottom'), 'problems,tests,stress,hours,codeCheck,io');
            assert.deepEqual(await onScreen(page), ['io', 'terminal']);
            assert.equal(await page.locator('#input-area').inputValue(), 'typed text');
            assert.equal(await page.locator('#output-area').isVisible(), true, 'Output shows in the bottom too');
        });

        await t.check('every bottom tab shows exactly its own panel', async () => {
            for (const name of ['tests', 'stress', 'hours', 'codeCheck', 'io', 'problems']) {
                await page.locator(`.panel-title.${name}[data-panel]`).click();
                assert.deepEqual(await onScreen(page), DOCK_ORDER.filter(view => view === name || view === 'terminal'));
                assert.equal(await page.locator('#code-check-run').isVisible(), name === 'codeCheck', name);
                assert.equal(await page.locator('#code-check-config').isVisible(), name === 'codeCheck', name);
            }
        });

        await t.check('the shown tab folds the bottom panel and opens it again', async () => {
            await page.locator('.panel-title.problems').click();
            assert.deepEqual(await onScreen(page), ['terminal']);
            assert.deepEqual(await bottomTabs(page), ['problems', 'tests', 'stress', 'hours', 'codeCheck', 'io'], 'the tab strip stays');
            await page.locator('.panel-title.tests').click();
            assert.deepEqual(await onScreen(page), ['terminal', 'tests']);
        });

        await t.check('a tab dragged along the strip changes the order', async () => {
            await drag(page, '.panel-title.io[data-panel]', '.panel-title.problems', 0.1, 0.5);
            assert.equal(await zone(page, 'bottom'), 'io,problems,tests,stress,hours,codeCheck');
        });

        await t.check('a panel can stack under another, and sit side by side below', async () => {
            await drag(page, '.panel-title.tests', '#terminal-section', 0.5, 0.9);
            assert.equal(await zone(page, 'right'), 'terminal/tests|debug');
            await drag(page, '.panel-title.stress', BOTTOM, 0.93, 0.6);
            assert.equal(await zone(page, 'bottom'), 'io,problems,hours,codeCheck|stress');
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

        await t.check('let go outside the window: the drag ends when the pointer comes back, moving nothing', async () => {
            const before = await page.evaluate(() => DockModel.signature(Dock.layout));
            const from = await box(page, '.panel-title.problems');
            const to = await box(page, EDITOR);
            const x = from.x + from.width / 2, y = from.y + from.height / 2;
            await page.mouse.move(x, y);
            await page.mouse.down();
            await page.mouse.move(x + 10, y + 4, { steps: 3 });
            await page.mouse.move(to.x + to.width * 0.1, to.y + to.height * 0.4, { steps: 5 });
            assert.equal(await page.evaluate(() => PanelDrag.active), true);
            assert.equal(await page.locator('.panel-title.problems.dock-drag-source').count(), 1, 'the dragged panel is dimmed');
            // The button comes up out of the window (no pointerup reaches the page), then the pointer returns.
            await page.evaluate(({ px, py }) => document.dispatchEvent(new PointerEvent('pointermove', { clientX: px, clientY: py, buttons: 0, bubbles: true })),
                { px: to.x + to.width * 0.1, py: to.y + to.height * 0.4 });
            assert.equal(await page.evaluate(() => PanelDrag.active), false);
            assert.equal(await page.locator('.dock-ghost, .dock-preview, .dock-drag-source').count(), 0);
            await page.mouse.up();
            assert.equal(await page.evaluate(() => DockModel.signature(Dock.layout)), before);
        });

        await t.check('a panel moves from its right-click menu, and hides', async () => {
            await page.locator('.panel-title.tests').click({ button: 'right' });
            await page.locator('.tab-context-item', { hasText: 'Move to the bottom' }).click();
            assert.equal(await zone(page, 'bottom'), 'problems,hours,codeCheck,tests|stress');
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
                return new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => {
                    Dock.moveToZone('io', 'right');
                    done();
                })));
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
                    for (const animation of document.getAnimations()) if (animation.effect.getComputedTiming().iterations !== Infinity) animation.finish();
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
            assert.deepEqual(await where(), { tabs: 'editor-section', io: false, explorer: true, search: true });
            await page.locator('#panel-toggles #btn-toggle-io').click();
            await page.evaluate(() => Dock.apply(window.BELOW, { keep: true }));
            assert.deepEqual(await where(), { tabs: 'header', io: false, explorer: false, search: false });
            const order = await page.evaluate(() => [...document.getElementById('panel-toggles').children].map(button => button.id));
            assert.deepEqual(order, ['btn-toggle-io', 'btn-toggle-term', 'btn-toggle-problems', 'btn-cc']);
        });

        await t.check('VS Code lists its side panels, the search and Settings on the icon bar; CLion lists all, on two', async () => {
            const bar = id => page.evaluate(preset => {
                Dock.apply(DockModel.parse(preset));
                return [...document.querySelectorAll('#dock-rail .toggle-btn')].map(button => button.id || button.title);
            }, id);
            assert.deepEqual(await bar('vscode'), ['btn-toggle-explorer', 'btn-rail-search', 'Debugger', 'btn-settings']);
            assert.deepEqual(await page.evaluate(() => [...document.querySelector('.header-actions').children].slice(-2).map(el => el.id)), ['btn-toggle-bottom', 'btn-layout']);
            assert.equal(await page.locator('.header-bar :is(#btn-settings, #btn-toggle-term)').count(), 0);

            const shown = () => page.evaluate(() => document.querySelector('#dock-bottom .dock-group').getClientRects().length > 0);
            const button = page.locator('#btn-toggle-bottom');
            assert.equal(await shown(), true);
            await button.click();
            assert.deepEqual([await shown(), await button.getAttribute('aria-pressed')], [false, 'false']);
            await button.click();
            assert.deepEqual([await shown(), await button.getAttribute('aria-pressed')], [true, 'true']);
            await page.locator('#dock-rail #btn-settings').click();
            await page.waitForFunction(() => document.querySelector('.settings-popup')?.getClientRects().length);
            await page.evaluate(() => closeSettings());

            const all = await bar('clion');
            assert.deepEqual(all, ['btn-toggle-explorer', 'btn-toggle-term', 'btn-toggle-problems', 'Tests', 'Stress', 'Time in IDE', 'Debugger', 'CodeCheck']);
            assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#dock-rail-2 .toggle-btn')].map(button => button.id)), ['btn-toggle-io', 'btn-cc']);
            assert.equal(await page.locator('#panel-toggles').isVisible(), false, 'no line left over where the buttons were');
            await page.evaluate(() => { Dock.apply('vscode'); Dock.apply(window.BELOW, { keep: true }); });
            assert.equal(await page.locator('#panel-toggles > #btn-cc').isVisible(), true);
            assert.equal(await page.locator('#btn-settings').isVisible(), true);
            assert.equal(await page.locator('.header-actions').evaluate(el => el.lastElementChild.id), 'btn-settings');
            assert.equal(await page.locator('.status-bar #btn-layout').count(), 1);
        });

        await t.check('VS Code: Debug takes the side bar over as it is, without tabs or another width', async () => {
            const side = () => page.evaluate(() => {
                const card = document.querySelector('#dock-left .dock-group');
                return { width: document.getElementById('dock-left').offsetWidth, view: card.dataset.view, bare: card.matches('.bare'), titles: card.querySelectorAll(':scope > .panel-head:not([hidden]) .panel-title').length };
            });
            await page.evaluate(() => { localStorage.setItem('sameko-debug-guide-seen', '1'); Dock.apply(DockModel.parse('vscode')); Dock.show('explorer'); });
            const explorer = await side();
            assert.deepEqual([explorer.view, explorer.bare, explorer.titles], ['explorer', true, 0]);
            await page.locator('#dock-rail .toggle-btn[title="Debugger"]').click();
            assert.deepEqual(await side(), { ...explorer, view: 'debug' });
            await page.locator('#dock-rail #btn-toggle-explorer').click();
            assert.deepEqual(await side(), explorer);
            // The bottom panels are not on this icon bar, so they keep their tabs.
            assert.deepEqual(await bottomTabs(page), ['problems', 'terminal', 'tests', 'stress', 'hours', 'codeCheck']);
            await page.evaluate(() => Dock.close('debug'));
        });

        await t.check('VS Code: the search has its own icon, and the explorer\'s goes back to the files', async () => {
            await page.evaluate(() => { Dock.apply(DockModel.parse('vscode')); Dock.show('explorer'); FindInFiles.close(); });
            const state = () => page.evaluate(() => {
                const on = id => document.getElementById(id).classList.contains('active');
                return [on('btn-toggle-explorer'), on('btn-rail-search'), FindInFiles.isOpen(), Dock.isShown('explorer')];
            });
            assert.deepEqual(await state(), [true, false, false, true]);
            assert.equal(await page.locator('#btn-find-in-files').isVisible(), false, 'not twice');
            const [explorer, search] = [page.locator('#dock-rail #btn-toggle-explorer'), page.locator('#btn-rail-search')];
            await search.click();
            assert.deepEqual(await state(), [false, true, true, true]);
            await explorer.click();
            assert.deepEqual(await state(), [true, false, false, true]);
            await search.click();
            await search.click();
            assert.deepEqual((await state()).slice(0, 2).concat((await state())[3]), [false, false, false]);
            await search.click();
            assert.deepEqual(await state(), [false, true, true, true]);
            await explorer.click();
            await explorer.click();
            assert.deepEqual(await state(), [false, false, false, false]);
            await page.evaluate(() => Dock.apply(window.BELOW, { keep: true }));
            assert.equal(await page.locator('#btn-rail-search').count(), 0);
        });

        await t.check('VS Code: Run is at the end of the file tabs, with its menu and Stop', async () => {
            const header = page.locator('.header-bar #run-split');
            await page.evaluate(() => { Dock.apply(DockModel.parse('vscode')); window.was = buildRun; });
            assert.equal(await header.isVisible(), false);
            const [run, more, halt] = ['#btn-editor-run', '#btn-editor-run-menu', '#btn-editor-stop'].map(id => page.locator(id));
            assert.deepEqual([await run.isVisible(), await more.isVisible(), await halt.isVisible()], [true, true, false]);
            const inside = await page.evaluate(() => {
                const strip = document.getElementById('file-tabs').getBoundingClientRect();
                const box = document.querySelector('.editor-run').getBoundingClientRect();
                return box.right <= strip.right && strip.right - box.right < 24;
            });
            assert.equal(inside, true, 'at the right end');
            await more.click();
            assert.equal(await page.locator('#menu-runbtn').isVisible(), true);
            await page.keyboard.press('Escape');
            await page.evaluate(() => { closeMenus(); setRunning(true); });
            assert.equal(await halt.isVisible(), true);
            await page.evaluate(() => setRunning(false));
            assert.equal(await halt.isVisible(), false);
            // With the tabs in the title bar there is no such place: Run goes back to the header.
            await page.evaluate(() => Dock.setOption('tabs', 'header'));
            assert.deepEqual([await header.isVisible(), await run.isVisible()], [true, false]);
            await page.evaluate(() => { Dock.apply(DockModel.parse('devcpp')); });
            assert.equal(await header.isVisible(), false, 'on the toolbar');
            await page.evaluate(() => Dock.setOption('toolbar', 'off'));
            assert.equal(await header.isVisible(), true);
        });

        await t.check('CLion: the menus are behind a button and unfold in the header', async () => {
            await page.setViewportSize({ width: 1440, height: 900 });
            try {
                await page.evaluate(() => { closeMenus(); Dock.apply(DockModel.parse('clion')); });
                const [button, file, project] = ['#btn-hamburger', '.menu-btn[data-menu="file"]', '#btn-header-project'].map(id => page.locator(id));
                const seen = async () => [await file.isVisible(), await project.isVisible()];
                assert.deepEqual(await seen(), [false, true]);
                await button.click();
                assert.deepEqual(await seen(), [true, false]);
                await file.click();
                assert.equal(await page.locator('#menu-file').isVisible(), true);
                assert.deepEqual(await seen(), [true, false], 'stays for the next menu');
                await page.mouse.click(700, 600);
                assert.deepEqual(await seen(), [false, true]);
                assert.equal(await page.evaluate(() => document.querySelector('.dropdown.show')), null);
                await page.evaluate(() => { window.opened = 0; window.open = QuickOpen.open; QuickOpen.open = () => { window.opened++; }; });
                await page.locator('#btn-header-find').click();
                assert.equal(await page.evaluate(() => { QuickOpen.open = window.open; return window.opened; }), 1);
            } finally {
                await page.setViewportSize({ width: 1280, height: 800 });
            }
        });

        await t.check('Dev-C++: the debugger\'s tab is always beside the explorer\'s, and closing it shows the explorer', async () => {
            await page.evaluate(() => { Dock.close('debug'); Dock.apply(DockModel.parse('devcpp')); Dock.show('explorer'); });
            const tabs = () => page.evaluate(() => [[...document.querySelectorAll('#dock-left .dock-group > .panel-head .panel-title')].map(el => el.textContent), document.querySelector('#dock-left .dock-group').dataset.view]);
            assert.deepEqual(await tabs(), [['Explorer', 'DEBUG'], 'explorer']);
            await page.locator('#dock-left .panel-title.debug').click();
            assert.deepEqual(await tabs(), [['Explorer', 'DEBUG'], 'debug']);
            assert.ok(await page.evaluate(() => { const head = document.querySelector('#dock-left .panel-head'); return head.scrollWidth <= head.clientWidth; }), 'everything in the head fits');
            await page.evaluate(() => document.querySelector('#sameko-debug-panel [data-act="close"]').click());
            assert.deepEqual(await tabs(), [['Explorer', 'DEBUG'], 'explorer']);
            await page.evaluate(() => Dock.apply(window.BELOW, { keep: true }));
            assert.equal(await page.locator('.panel-title.debug:visible').count(), 0);
        });

        await t.check('the debugging guide covers the panel, shows the keys of the profile, and fits any width', async () => {
            const help = page.locator('#sdbg-help');
            try {
                for (const language of ['en', 'vi', 'zh-CN']) {
                    await page.evaluate(lang => { I18n.setLanguage(lang); Dock.apply(DockModel.parse('sameko')); Dock.show('debug'); }, language);
                    for (const width of [290, 344, 420]) {
                        await page.evaluate(px => { DockModel.find(Dock.layout, 'debug').lane.size = px; Dock.apply(Dock.layout); document.querySelector('.sdbg-pop').classList.contains('open') || document.getElementById('sdbg-help').click(); }, width);
                        const found = await page.evaluate(() => {
                            const pop = document.querySelector('.sdbg-pop');
                            for (const animation of pop.getAnimations()) animation.finish();
                            const r = el => el.getBoundingClientRect();
                            return {
                                covers: Math.abs(r(pop).bottom - r(pop.parentElement).bottom) < 3 && Math.abs(r(pop).top - r(pop.parentElement.querySelector('.sdbg-head-bar')).bottom) < 3,
                                cut: [...pop.querySelectorAll('.sdbg-card, .sdbg-help-row, .sdbg-steps > li')].filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.textContent.trim().slice(0, 40)),
                                ends: new Set([...pop.querySelectorAll('.sdbg-help-row > .sdbg-chips, .sdbg-steps > li > :last-child')].filter(el => el.childElementCount).map(el => Math.round(r(el).right))).size
                            };
                        });
                        assert.deepEqual(found, { covers: true, cut: [], ends: 1 }, language + ' ' + width);
                    }
                }
                await page.evaluate(() => I18n.setLanguage('en'));
                const keys = () => page.evaluate(() => [...document.querySelectorAll('.sdbg-pop .sdbg-help-row [data-keys]')].map(el => el.textContent));
                await help.click();
                assert.equal(await page.locator('.sdbg-pop').isVisible(), false);
                await help.click();
                assert.deepEqual(await keys(), ['F5', 'F10', 'F11', 'ShiftF11', 'ShiftF5']);
                assert.equal(await help.evaluate(el => el.classList.contains('active')), true);
                await help.click();
                await page.evaluate(() => setKeymap('clion'));
                await help.click();
                assert.deepEqual(await keys(), ['ShiftF9/F9', 'F8', 'F7', 'ShiftF8', 'CtrlF2']);
                await page.locator('#sameko-debug-panel').press('Escape');
            } finally {
                await page.evaluate(() => { I18n.setLanguage('en'); setKeymap('default'); Dock.close('debug'); resetLayout(); Dock.apply(window.BELOW, { keep: true }); });
            }
        });

        await t.check('CLion: the icon bar switches the bottom panels, whose head only names the one shown', async () => {
            await page.evaluate(() => Dock.apply(DockModel.parse('clion')));
            const titles = () => page.evaluate(() => [...document.querySelectorAll('#dock-bottom .dock-group > .panel-head .panel-title')].map(el => el.textContent));
            assert.deepEqual(await titles(), ['TERMINAL']);
            await page.locator('#dock-rail .toggle-btn[title="CodeCheck"]').click();
            assert.deepEqual(await titles(), ['CODECHECK']);
            await page.locator('#dock-rail .toggle-btn[title="Tests"]').click();
            assert.deepEqual(await titles(), ['TESTS']);
            await page.locator('#dock-rail #btn-toggle-problems').click();
            assert.deepEqual(await titles(), ['PROBLEMS']);
            await page.locator('#dock-rail #btn-toggle-problems').click();
            assert.equal(await page.evaluate(() => document.getElementById('dock-bottom').classList.contains('off')), true);
        });

        await t.check('no counter or button is lost whichever layouts follow each other', async () => {
            const missing = await page.evaluate(() => {
                const ids = Object.values(DOCK_VIEWS).filter(info => info.el).flatMap(info => [info.badge, info.toggle, info.element, ...(info.actions || [])]).filter(Boolean);
                const lost = new Set();
                const presets = Object.keys(DockModel.PRESETS);
                for (const from of presets) {
                    for (const to of presets) {
                        for (const id of [from, to]) {
                            Dock.apply(DockModel.parse(id));
                            for (const view of DockModel.VIEWS) if (view !== 'debug') Dock.show(view);
                            for (const part of ids) if (!document.getElementById(part)) lost.add(from + ' > ' + to + ': ' + part);
                        }
                    }
                }
                return [...lost];
            });
            assert.deepEqual(missing, []);
        });

        await t.check('CLion shows the open folder in the header, and its menu', async () => {
            const button = page.locator('#btn-header-project');
            const before = await page.evaluate(() => FileExplorer.currentFolder);
            try {
                await page.evaluate(() => { Dock.apply(DockModel.parse('vscode')); FileExplorer.currentFolder = 'C:/code/my-judge <b>'; FileExplorer.updateHeader(); });
                assert.equal(await button.isVisible(), false);
                await page.setViewportSize({ width: 1440, height: 900 });
                await page.evaluate(() => Dock.apply(DockModel.parse('clion')));
                assert.equal(await page.locator('#header-project-name').textContent(), 'my-judge <b>');
                assert.equal(await page.locator('#header-project-badge').textContent(), 'MJ');
                await button.click();
                assert.ok((await page.locator('.tab-context-item').allTextContents()).some(item => item.includes('Open Folder')));
                await button.click();
                assert.equal(await page.locator('.tab-context-item').count(), 0);
                await page.evaluate(() => { FileExplorer.currentFolder = null; FileExplorer.updateHeader(); });
                assert.equal(await page.locator('#header-project-name').textContent(), 'Open Folder');
            } finally {
                await page.evaluate(folder => { FileExplorer.currentFolder = folder; FileExplorer.updateHeader(); }, before);
                await page.setViewportSize({ width: 1280, height: 800 });
            }
        });

        await t.check('the toolbar of Code::Blocks and Dev-C++: there with its layout, dimmed as it should, and working', async () => {
            const bar = () => page.evaluate(() => {
                const el = document.getElementById('icon-toolbar');
                return el.getClientRects().length ? [...el.querySelectorAll('.icon-tools')].map(group => [...group.children].map(tool => tool.dataset.tool).join(' ')).join(' | ') : null;
            });
            for (const id of await page.evaluate(() => Object.keys(DockModel.PRESETS))) {
                await page.evaluate(preset => Dock.apply(DockModel.parse(preset)), id);
                assert.equal(await bar(), await page.evaluate(preset => IconToolbar.SETS[preset] || null, id), id);
            }
            await page.evaluate(() => Dock.apply(DockModel.parse('codeblocks')));
            const blank = await page.evaluate(() => [...document.querySelectorAll('#icon-toolbar .icon-tool')].filter(tool => {
                const uses = [...tool.querySelectorAll('use')].map(use => use.getAttribute('href'));
                return (!uses.length && !tool.querySelector('rect, circle')) || uses.some(use => !document.querySelector(use)) || !tool.getAttribute('aria-label') || tool.getAttribute('aria-label') === 'undefined';
            }).map(tool => tool.dataset.tool));
            assert.deepEqual(blank, [], 'every tool has an icon and a name');

            const off = () => page.evaluate(() => [...document.querySelectorAll('#icon-toolbar .icon-tool:disabled')].map(tool => tool.dataset.tool));
            const steps = ['debugStepOver', 'debugStepInto', 'debugStepOut'];
            assert.deepEqual(await off(), ['stop', ...steps]);
            await page.evaluate(() => setRunning(true));
            assert.deepEqual(await off(), steps);
            await page.evaluate(() => setRunning(false));
            assert.deepEqual(await off(), ['stop', ...steps]);

            const tool = id => page.locator('.icon-tool[data-tool="' + id + '"]');
            await page.evaluate(() => { App.editor.getModel().setValue('one two'); App.editor.focus(); App.editor.setSelection(new monaco.Range(1, 1, 1, 4)); });
            const code = () => page.evaluate(() => App.editor.getValue());
            // Cut and paste with a clipboard of the test's own; the user's is left alone.
            await page.evaluate(() => {
                const { trigger } = App.editor;
                let held = '';
                App.editor.trigger = (source, id, ...rest) => {
                    const at = App.editor.getSelection();
                    if (id === 'editor.action.clipboardCutAction') {
                        held = App.editor.getModel().getValueInRange(at);
                        App.editor.executeEdits('test', [{ range: at, text: '' }]);
                        App.editor.pushUndoStop();
                    } else if (id === 'editor.action.clipboardPasteAction') {
                        App.editor.executeEdits('test', [{ range: at, text: held }]);
                    } else {
                        trigger.call(App.editor, source, id, ...rest);
                    }
                };
                window.untrigger = () => { App.editor.trigger = trigger; };
            });
            await tool('cut').click();
            assert.equal(await code(), ' two');
            await tool('undo').click();
            assert.equal(await code(), 'one two');
            await tool('redo').click();
            assert.equal(await code(), ' two');
            await page.evaluate(() => App.editor.setPosition({ lineNumber: 1, column: 5 }));
            await tool('paste').click();
            await page.waitForFunction(() => App.editor.getValue() === ' twoone');
            assert.equal(await page.evaluate(() => App.editor.hasTextFocus()), true, 'the editor keeps the focus');
            await page.evaluate(() => window.untrigger());
            await tool('find').click();
            await page.locator('.find-widget.visible').waitFor();
            await page.keyboard.press('Escape');
            await page.evaluate(() => { window.was = ACTION_HANDLERS.compile; ACTION_HANDLERS.compile = () => { window.compiled = true; }; });
            await tool('compile').click();
            assert.equal(await page.evaluate(() => { ACTION_HANDLERS.compile = window.was; return window.compiled; }), true);
            // The name carries the key of the profile in use.
            await page.evaluate(() => setKeymap('codeblocks'));
            await page.mouse.move(5, 400);
            await tool('buildRun').hover();
            assert.equal(await tool('buildRun').getAttribute('title'), 'Compile & Run (F9)');
            await page.evaluate(() => { setKeymap('default'); I18n.setLanguage('vi'); });
            assert.equal(await tool('saveAll').getAttribute('aria-label'), 'Lưu tất cả');
            await page.evaluate(() => I18n.setLanguage('en'));
            // In the header where it fits, else in a row of its own; back again as the window grows.
            const place = async width => {
                await page.setViewportSize({ width, height: 800 });
                return page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => {
                    const r = selector => document.querySelector(selector).getBoundingClientRect();
                    const bar = document.getElementById('icon-toolbar');
                    const inHeader = bar.parentElement === document.querySelector('.header-bar');
                    const clear = inHeader ? r('#island-nav').right <= r('#icon-toolbar').left && bar.lastElementChild.getBoundingClientRect().right < r('.header-actions').left
                        : r('#icon-toolbar').top >= r('.header-bar').bottom;
                    done([inHeader ? 'header' : 'row', clear, getComputedStyle(bar).getPropertyValue('-webkit-app-region') === (inHeader ? 'no-drag' : 'none')]);
                }))));
            };
            for (const [id, width, expected] of [['codeblocks', 1920, 'header'], ['codeblocks', 1280, 'header'], ['codeblocks', 900, 'row'], ['codeblocks', 1366, 'header'],
                ['devcpp', 1100, 'header'], ['devcpp', 700, 'row']]) {
                await page.evaluate(preset => Dock.apply(DockModel.parse(preset)), id);
                assert.deepEqual(await place(width), [expected, true, true], `${id} ${width}`);
            }
            // Starting the stopwatch does not move the toolbar: its time is shown where there is room.
            for (const [id, width, time] of [['codeblocks', 1280, false], ['codeblocks', 1366, false], ['codeblocks', 1500, true], ['codeblocks', 1920, true],
                ['devcpp', 1050, false], ['devcpp', 1100, true]]) {
                await page.evaluate(preset => Dock.apply(DockModel.parse(preset)), id);
                assert.deepEqual(await place(width), ['header', true, true], `${id} ${width} at rest`);
                await page.evaluate(() => toggleStopwatch());
                assert.deepEqual(await place(width), ['header', true, true], `${id} ${width} with the stopwatch running`);
                assert.equal(await page.locator('#header-clock-time').isVisible(), time, `${id} ${width}: the time`);
                await page.evaluate(() => resetStopwatch());
            }
            // Where the header has something else in its middle it is in the row.
            for (const option of [['tabs', 'header'], ['search', 'bar']]) {
                await page.evaluate(([name, value]) => { Dock.apply(DockModel.parse('devcpp')); Dock.setOption(name, value); }, option);
                assert.equal((await place(1920))[0], 'row', option[0]);
            }
            await page.evaluate(() => Dock.apply(DockModel.parse('codeblocks')));
            // Narrow: it scrolls sideways and pushes nothing out of the window.
            await page.setViewportSize({ width: 560, height: 600 });
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.getElementById('icon-toolbar').getBoundingClientRect().right <= innerWidth));
            await page.setViewportSize({ width: 1280, height: 800 });
        });

        await t.check('the icon bar is one card with a column as tall as it, and stands apart from the others', async () => {
            const gaps = (side, align) => page.evaluate(([rail, value]) => {
                Dock.apply(DockModel.parse('vscode'));
                Dock.show('explorer');
                Dock.show('io');
                Dock.setOption('rail', rail);
                Dock.setOption('align', value);
                for (const animation of document.getAnimations()) if (animation.effect.getComputedTiming().iterations !== Infinity) animation.finish();
                const r = selector => document.querySelector(selector).getBoundingClientRect();
                const measure = id => {
                    const bar = r('#dock-rail');
                    return Math.round(rail === 'left' ? r(id).left - bar.right : bar.left - r(id).right);
                };
                const open = [measure('#dock-' + rail), measure('#dock-bottom')];
                Dock.hide(rail === 'left' ? 'explorer' : 'io');
                return [...open, measure('.content-wrapper > .main')];
            }, [side, align]);
            assert.deepEqual(await gaps('left', 'full'), [10, 10, 10], 'the bottom panel takes the corner');
            assert.deepEqual(await gaps('right', 'full'), [10, 10, 10]);
            const apart = async side => { const found = await gaps(side, 'center'); return [found[0], found[2]]; };
            assert.deepEqual(await apart('left'), [0, 10]);
            assert.deepEqual(await apart('right'), [10, 10], 'Input, Output and Expected are three cards');
        });

        await t.check('tabs on the editor make the header one bar, and nothing in it overlaps', async () => {
            const header = preset => page.evaluate(async id => {
                Dock.apply(DockModel.parse(id));
                await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
                const r = selector => document.querySelector(selector).getBoundingClientRect();
                const region = selector => getComputedStyle(document.querySelector(selector)).getPropertyValue('-webkit-app-region');
                const [search, actions, buttons] = ['.header-search', '.header-actions', '.win-btns'].map(r);
                const navEnd = Math.max(...[...document.querySelectorAll('#island-nav > *')].map(el => el.getBoundingClientRect().right));
                return {
                    bar: Dock.layout.search === 'bar',
                    // macOS has no buttons of the app's own (the window's are at the start).
                    order: (search.width ? navEnd <= search.left && search.right <= actions.left : navEnd <= actions.left)
                        && (buttons.width ? actions.right <= buttons.left && buttons.right <= innerWidth : actions.right <= innerWidth),
                    off: Math.abs((search.left + search.right) / 2 - innerWidth / 2), width: search.width, navEnd,
                    drag: [region('.header-bar'), region('#island-nav'), region('.header-right'), region('.header-search'), region('.header-actions'), region('.win-btns')]
                };
            }, preset);
            try {
                for (const [width, height] of [[1440, 900], [1280, 800], [1000, 640], [800, 560]]) {
                    await page.setViewportSize({ width, height });
                    for (const id of ['vscode', 'clion', 'codeblocks', 'devcpp']) {
                        const found = await header(id);
                        const note = `${id} ${width} ${JSON.stringify(found)}`;
                        assert.ok(found.order && (found.bar ? found.width >= 100 && found.off <= 12 : !found.width), note);
                        assert.equal(found.drag[0], 'drag');
                        assert.ok(!found.drag.slice(1, 3).includes('no-drag'), note);
                        assert.deepEqual(found.drag.slice(3), ['no-drag', 'no-drag', 'no-drag']);
                    }
                }
            } finally {
                await page.setViewportSize({ width: 1280, height: 800 });
            }
            // The header of the other layouts: islands with gaps.
            const islands = await page.evaluate(() => {
                Dock.apply(window.BELOW, { keep: true });
                // Shown ones: macOS has no island of window buttons.
                const boxes = [...document.querySelectorAll('.header-bar .header-island')].filter(el => el.getClientRects().length).map(el => el.getBoundingClientRect());
                return { gaps: boxes.slice(1).map((box, i) => Math.round(box.left - boxes[i].right)), heights: boxes.map(box => box.height), bar: getComputedStyle(document.querySelector('.header-bar')).backgroundImage };
            });
            const count = islands.heights.length;
            assert.ok(count >= 3, JSON.stringify(islands));
            assert.deepEqual(islands, { gaps: Array(count - 1).fill(10), heights: Array(count).fill(46), bar: 'none' });
        });

        await t.check('the menu, the suggestions and Quick Fix of the editor lie over the panels, and can be clicked', async () => {
            await page.evaluate(() => {
                window.wasText = App.editor.getValue();
                App.editor.getModel().setValue('int word;\n'.repeat(80));
                window.providers = [
                    monaco.languages.registerCompletionItemProvider('cpp', { provideCompletionItems: (m, p) => ({ suggestions: Array.from({ length: 12 }, (_, i) => ({ label: 'aaa_item' + i, sortText: '0', kind: 1, insertText: 'ZZ', range: new monaco.Range(p.lineNumber, p.column, p.lineNumber, p.column) })) }) }),
                    monaco.languages.registerCodeActionProvider('cpp', { provideCodeActions: () => ({ actions: Array.from({ length: 6 }, (_, i) => ({ title: 'Fix ' + i, kind: 'quickfix', edit: { edits: [] } })), dispose() {} }) })
                ];
            });
            /** Opens one on the line above the last: how far it hangs out below the editor, and what covers it. */
            const open = async (action, selector) => {
                await page.evaluate(id => {
                    App.editor.focus();
                    App.editor.setScrollTop(100);
                    App.editor.setPosition({ lineNumber: App.editor.getVisibleRanges()[0].endLineNumber - 1, column: 1 });
                    App.editor.trigger('test', id);
                }, action);
                const find = wanted => [...document.querySelectorAll('.shadow-root-host')].map(host => host.shadowRoot?.querySelector(wanted)).find(Boolean)
                    || [...document.querySelectorAll(wanted)].find(el => el.offsetHeight > 20);
                await page.waitForFunction(`(${find})('${selector}')?.getBoundingClientRect().height > 60`);
                return page.evaluate(([source, wanted]) => {
                    const el = eval('(' + source + ')')(wanted);
                    const box = el.getBoundingClientRect();
                    const host = el.getRootNode().host;
                    const spots = [0.1, 0.4, 0.7, 0.95].map(f => document.elementFromPoint(box.left + box.width / 2, box.top + box.height * f));
                    return { below: box.bottom - document.getElementById('editor-area').getBoundingClientRect().bottom > 30, covered: spots.filter(spot => !(spot === host || el.contains(spot))).map(spot => spot?.className || 'outside') };
                }, [String(find), selector]);
            };
            for (const id of ['codeblocks', 'vscode', 'contest']) {
                await page.evaluate(preset => { Dock.apply(DockModel.parse(preset)); Dock.show('problems'); }, id);
                await page.waitForTimeout(250);
                for (const [action, selector] of [['editor.action.showContextMenu', '.monaco-menu'], ['editor.action.triggerSuggest', '.suggest-widget.visible'], ['editor.action.quickFix', '.action-widget']]) {
                    assert.deepEqual(await open(action, selector), { below: true, covered: [] }, `${id} ${action}`);
                    if (id === 'codeblocks' && selector === '.suggest-widget.visible') {
                        await page.locator('.suggest-widget.visible .monaco-list-row', { hasText: 'aaa_item' }).first().click();
                        assert.ok(await page.evaluate(() => App.editor.getValue().includes('ZZ') && App.editor.hasTextFocus()));
                    }
                    await page.keyboard.press('Escape');
                }
            }
            assert.equal(await page.evaluate(() => document.elementFromPoint(innerWidth / 2, innerHeight / 2).id === 'editor-popups'), false, 'the empty layer takes no clicks');
            await page.evaluate(() => { for (const provider of window.providers) provider.dispose(); App.editor.getModel().setValue(window.wasText); });
        });

        await t.check('dividers resize, and a double-click gives the size back', async () => {
            await page.evaluate(() => { Dock.apply('sameko'); Dock.show('explorer'); });
            const width = async () => Math.round((await box(page, '#explorer-sidebar')).width);
            const start = await width();
            const gutter = await box(page, '#dock-left .dock-gutter');
            await page.mouse.move(gutter.x + 5, gutter.y + 200);
            await page.mouse.down();
            await page.mouse.move(gutter.x + 35, gutter.y + 200, { steps: 6 });
            await page.mouse.up();
            assert.equal(await width(), start + 30);
            await page.evaluate(() => Dock.apply('vscode'));
            // Beside the icon bar the card has one border less.
            const column = () => page.evaluate(() => Math.round(document.querySelector('#dock-left .dock-stack').getBoundingClientRect().width));
            assert.equal(await column(), start + 30, 'the width goes along to another layout');
            await page.locator('#dock-left .dock-gutter').dblclick({ position: { x: 5, y: 200 } });
            assert.equal(await column(), 300, 'back to the width this layout starts with');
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
            await page.evaluate(() => { Dock.apply('sameko'); Dock.show('explorer'); Dock.show('problems'); Dock.layout.height = 900; Dock.apply('sameko'); });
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
            await page.evaluate(() => { Dock.layout.height = null; Dock.apply(window.BELOW, { keep: true }); });
        });

        await t.check('a divider stops where the editor would get too small', async () => {
            await page.evaluate(() => { Dock.apply('sameko'); Dock.show('explorer'); Dock.show('problems'); });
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
                Dock.apply('sameko');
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
                Dock.apply(window.BELOW, { keep: true });
                Dock.move('debug', { group: DockModel.find(Dock.layout, 'problems').group });
                Dock.toggle('debug');
                Dock.show('debug');
            });
            const status = page.locator('#sdbg-status');
            assert.equal(await status.evaluate(el => !!el.closest('.dock-group > .panel-head')), true);
            const strip = await box(page, `${BOTTOM} > .panel-head`);
            const toolbar = await box(page, '.sdbg-body');   // before a run there are no buttons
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
                Dock.apply('sameko');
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
            assert.deepEqual((await items('run')).filter(a => a !== 'submittooj'), ['buildrun', 'run', 'compile', 'codecheck', 'debugstart', 'gettests']);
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

        await t.check('without a file, menus keep their items but dim the ones that need it', async () => {
            const state = name => page.evaluate(id => {
                const menu = document.getElementById(id);
                return Object.fromEntries([...menu.querySelectorAll('.dropdown-item')].filter(el => el.getClientRects().length && el.dataset.action !== 'submittooj')
                    .map(el => [el.dataset.action || el.id, el.getAttribute('aria-disabled') !== 'true']));
            }, 'menu-' + name);
            const open = name => page.locator(`.menu-btn[data-menu="${name}"]`).click();
            await page.evaluate(() => { window.heldTabs = App.tabs; App.tabs = []; });
            try {
                await open('edit');
                assert.deepEqual(await state('edit'), { undo: false, redo: false, find: false });
                // A click on a dimmed item neither runs it nor closes the menu.
                await page.evaluate(() => { window.heldAction = doAction; window.ran = []; doAction = action => ran.push(action); });
                await page.locator('#menu-edit [data-action="find"]').click({ force: true });
                assert.equal(await page.locator('#menu-edit').isVisible(), true);
                await open('file');
                assert.deepEqual(await state('file'), { new: true, open: true, save: false, saveas: false, localhistory: false, settings: true, exit: true });
                await open('run');
                assert.deepEqual(await state('run'), { buildrun: false, run: false, compile: false, codecheck: false, debugstart: false, gettests: true });
                await page.evaluate(() => closeMenus());
                await page.locator('#btn-run-menu').click();
                assert.deepEqual(await state('runbtn'), { 'btn-run-only': false, compile: false, debugstart: false, 'btn-debug': true });
                assert.deepEqual(await page.evaluate(() => window.ran), []);
            } finally {
                await page.evaluate(() => { closeMenus(); App.tabs = window.heldTabs; if (window.heldAction) doAction = window.heldAction; });
            }
            await open('edit');
            assert.deepEqual(await state('edit'), { undo: true, redo: true, find: true });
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

            // The second page: one at a time, and the popover stays as it is.
            await picker.evaluate(el => Promise.all(el.getAnimations().map(one => one.finished)));   // it grows as it opens
            const size = await picker.boundingBox();
            assert.equal(await picker.locator('.lp-row[data-view="tests"]').isVisible(), false);
            await picker.locator('#lp-tab-customize').click();
            assert.deepEqual(await picker.boundingBox(), size);
            assert.equal(await picker.locator('[data-preset="clion"]').isVisible(), false);
            await picker.locator('.lp-row[data-view="tests"] [data-value="right"]').click();
            assert.equal(await page.evaluate(() => DockModel.find(Dock.layout, 'tests').zone), 'right');
            assert.equal(await picker.locator('[data-preset][aria-pressed="true"]').count(), 0);
            await picker.locator('#lp-tab-customize').focus();
            await page.keyboard.press('ArrowLeft');
            assert.equal(await page.evaluate(() => document.activeElement.id), 'lp-tab-layouts');
            assert.equal(await picker.locator('[data-preset="clion"]').isVisible(), true);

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
            await page.evaluate(() => Dock.apply(window.BELOW, { keep: true }));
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
                assert.ok((await bottomTabs(restored.page)).includes('codeCheck'), 'the tab returns even when a different panel is active');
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

        await t.check('a new install starts with the Sameko layout, marked in the popover', async () => {
            const fresh = await launchApp({ settings: { appearance: { theme: 'kawaii-dark', language: 'en' }, panels: {} } });
            try {
                await fresh.page.evaluate(() => { newFile(); return showLayoutPicker(); });
                assert.deepEqual(await onScreen(fresh.page), ['io', 'terminal']);
                assert.deepEqual(await bottomTabs(fresh.page), ['problems', 'tests', 'stress', 'hours', 'codeCheck']);
                assert.equal(await fresh.page.locator('#layout-picker [data-preset][aria-pressed="true"]').getAttribute('data-preset'), 'sameko');
                assert.equal(await fresh.page.locator('#layout-picker [data-preset]').count(), 6);
                // Applying layouts again and again leaves nothing behind.
                const apply = times => fresh.page.evaluate(count => {
                    for (let i = 0; i < count; i++) for (const id of ['vscode', 'sameko', 'contest', 'sameko']) Dock.apply(DockModel.parse(id));
                    return [document.getElementById('dock-parking').childElementCount, document.querySelectorAll('.panel-collapse').length];
                }, times);
                await apply(2);
                assert.deepEqual(await apply(1), await apply(6));
            } finally {
                await fresh.close();
            }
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

const DOCK_ORDER = ['explorer', 'io', 'terminal', 'problems', 'tests', 'stress', 'hours', 'debug', 'codeCheck'];

main().catch((err) => { console.error(err); process.exit(1); });
