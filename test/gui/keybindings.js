#!/usr/bin/env node
'use strict';

/*
 * Keyboard profiles in the real app: switching, editing, Vim Mode, debug keys, and settings of
 * older versions. The profiles themselves are covered by test/unit/keymaps.js.
 *   node test/gui/keybindings.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launchApp, checker } = require('../helpers/app');

async function main() {
    const t = checker();
    const { page, profile, pageErrors, close } = await launchApp({
        // A version before profiles stored the whole table; one key here was the user's own.
        settings: { appearance: { theme: 'kawaii-dark', language: 'en' }, keybindings: { compile: 'F9', buildRun: 'F11', run: 'F8', save: 'Ctrl+S' } },
    });
    page.setDefaultTimeout(8000);
    const saved = () => JSON.parse(fs.readFileSync(path.join(profile, 'settings.json'), 'utf8'));
    const picker = page.locator('#keymap-picker');
    const filter = page.locator('#keybindings-filter');
    const shownActions = () => page.locator('.keybinding-item').evaluateAll(rows => rows.filter(row => row.offsetParent).map(row => row.dataset.action));
    const keyOf = action => page.locator(`.keybinding-key[data-action="${action}"]`);
    /** Presses a key in the editor and tells which actions ran. */
    const press = async combo => {
        await page.evaluate(() => { window.ran = []; document.activeElement?.blur(); });
        await page.keyboard.press(combo.replace('Ctrl', 'ControlOrMeta'));
        return page.evaluate(() => window.ran);
    };
    const openKeybindings = () => page.evaluate(() => { openSettings(); document.querySelector('.settings-tab[data-tab="keybindings"]').click(); });

    try {
        await page.evaluate(() => {
            newFile();
            window.ran = [];
            for (const action of Object.keys(ACTION_HANDLERS)) ACTION_HANDLERS[action] = () => window.ran.push(action);
        });

        await t.check('the own key of an older version stays, and only that is stored', async () => {
            assert.deepEqual(await page.evaluate(() => App.settings.keybindings), { run: 'F8' });
            assert.deepEqual(await press('F8'), ['run']);
            assert.deepEqual(await press('F11'), ['buildRun']);
            assert.deepEqual(await press('F10'), []);
        });

        await t.check('a profile switches the keys, the menus and nothing of the others', async () => {
            await openKeybindings();
            await picker.selectOption('vscode');
            assert.equal(await picker.inputValue(), 'vscode');
            assert.equal(await page.locator('#btn-keybindings-reset').isVisible(), false, 'nothing to reset in this profile');
            await page.evaluate(() => closeSettings());
            assert.deepEqual(await press('Ctrl+F5'), ['buildRun']);
            assert.deepEqual(await press('F9'), ['toggleBreakpoint']);
            assert.deepEqual(await press('F11'), []);
            assert.deepEqual(await press('Ctrl+Shift+KeyB'), ['compile']);
            assert.equal(await page.locator('#menu-run [data-action="buildrun"] .key').textContent(), await page.evaluate(() => macKeyLabel('Ctrl+F5')));
            assert.deepEqual(await page.evaluate(() => App.settings.keybindings), { run: 'F8' });
        });

        await t.check('a changed key belongs to its profile, shows a clash, and can be taken back', async () => {
            await openKeybindings();
            await keyOf('run').click();
            await page.keyboard.press('ControlOrMeta+F5');
            assert.equal(await page.evaluate(() => App.settings.keymaps.vscode.run), 'Ctrl+F5');
            assert.match(await page.locator('.keybinding-item[data-action="buildRun"] .keybinding-clash').textContent(), /Run Only/);
            assert.equal(await page.locator('#btn-keybindings-reset').isVisible(), true);
            await page.locator('#btn-keybindings-clashes').click();
            assert.deepEqual(await shownActions(), ['buildRun', 'run']);
            await page.locator('#btn-keybindings-clashes').click();
            await keyOf('run').click();
            await page.keyboard.press('Backspace');
            assert.equal(await page.evaluate(() => App.settings.keymaps.vscode.run), '');
            assert.equal(await page.locator('.keybinding-clash').count(), 0);
            await page.locator('.keybinding-item[data-action="run"] .keybinding-reset').click();
            assert.deepEqual(await page.evaluate(() => App.settings.keymaps.vscode), {});
            await keyOf('run').click();
            await page.keyboard.press('Escape');
            assert.equal(await page.locator('.keybinding-key.editing').count(), 0);
            assert.equal(await page.locator('#settings-overlay.show').count(), 1, 'Escape ended the edit, not Settings');
        });

        await t.check('the filter finds names and keys, and Escape empties it before closing Settings', async () => {
            await filter.fill('f12');
            assert.deepEqual(await shownActions(), ['goToDefinition', 'findAllReferences']);
            assert.equal(await page.locator('.keybinding-section:not([hidden])').count(), 1);
            const barRight = () => page.locator('.keymap-bar').evaluate(el => el.getBoundingClientRect().right);
            const narrowRight = await barRight();
            await filter.fill('ctrl d');
            assert.deepEqual(await shownActions(), ['selectNextOccurrence']);
            await filter.fill('next tab');
            assert.deepEqual(await shownActions(), ['nextTab']);
            await filter.fill('nothing like this');
            assert.equal(await page.locator('#keybindings-none').isVisible(), true);
            assert.equal(await page.locator('#keybindings-list').isVisible(), false, 'no empty card');
            await filter.press('Escape');
            assert.equal(await filter.inputValue(), '');
            assert.equal(await page.locator('#settings-overlay.show').count(), 1);
            assert.equal((await shownActions()).length, await page.locator('.keybinding-item').count());
            assert.equal(await barRight(), narrowRight, 'nothing moves when the scrollbar goes');
        });

        await t.check('typing in the filter while a key is being edited does not become the shortcut', async () => {
            await keyOf('run').click();
            await filter.click();
            await page.keyboard.type('f5');
            assert.equal(await filter.inputValue(), 'f5');
            assert.deepEqual(await page.evaluate(() => App.settings.keymaps.vscode), {});
            await filter.fill('');
        });

        await t.check('rows are equally high and their keys end on one line, in every state, also small and in Vietnamese', async () => {
            const measure = () => page.evaluate(() => {
                const list = document.getElementById('keybindings-list');
                const spread = values => Math.max(...values) - Math.min(...values);
                const rows = [...list.querySelectorAll('.keybinding-item')].filter(row => row.offsetParent);
                // Rows out of sight are not laid out (content-visibility).
                for (const row of rows) row.style.contentVisibility = 'visible';
                const shape = {
                    edges: spread(rows.map(row => row.querySelector('.keybinding-key').getBoundingClientRect().right)),
                    heights: spread(rows.map(row => row.getBoundingClientRect().height)),
                    keys: spread(rows.map(row => row.querySelector('.keybinding-key').getBoundingClientRect().height)),
                    tooWide: [...document.querySelectorAll('.settings-content, .keymap-bar, .keymap-info > p, .keybinding-name, .keybinding-key, .keybinding-item')]
                        .filter(el => el.offsetParent && el.scrollWidth > el.clientWidth).map(el => el.className + ': ' + el.textContent.trim().slice(0, 40))
                };
                for (const row of rows) row.style.contentVisibility = '';
                return shape;
            });
            const aligned = async state => {
                const shape = await measure();
                assert.ok(shape.edges <= 0.5 && shape.heights <= 0.1 && shape.keys <= 0.1, state + ': ' + JSON.stringify(shape));
                assert.deepEqual(shape.tooWide, [], state);
            };
            await page.evaluate(() => { saveKeymapEdits('vscode', { run: 'Ctrl+F5', save: 'Ctrl+K Ctrl+Shift+S' }); renderKeybindings(); });
            await aligned('an edited and a clashing row');
            await page.locator('.keybinding-item[data-action="newTab"]').hover();
            await aligned('the add button of a row without a key');
            await keyOf('buildRun').click();
            await aligned('waiting for a key');
            await page.keyboard.press('Escape');
            await page.setViewportSize({ width: 1000, height: 640 });
            await page.evaluate(() => I18n.setLanguage('vi'));
            await aligned('Vietnamese, 1000 x 640');
            await filter.fill('luu file');
            assert.ok((await shownActions()).includes('save'), 'found without accents');
            await page.evaluate(() => { I18n.setLanguage('en'); clearKeybindingFilter(); saveKeymapEdits('vscode', {}); renderKeybindings(); });
            await page.setViewportSize({ width: 1280, height: 800 });
        });

        await t.check('Vim is a profile that turns Vim Mode on, and leaving it turns it off', async () => {
            await picker.selectOption('vim');
            assert.equal(await page.evaluate(() => App.settings.editor.vimMode), true);
            assert.equal(await page.locator('#set-vimMode').isChecked(), true);
            assert.equal(await page.evaluate(() => currentShortcutMap.get('Ctrl+Shift+W')), 'closeTab');
            await picker.selectOption('clion');
            assert.equal(await page.evaluate(() => App.settings.editor.vimMode), false);
            assert.equal(await page.evaluate(() => activeKeymap()), 'clion');
            await page.evaluate(() => closeSettings());
        });

        await t.check('debug keys come first while debugging, and only then', async () => {
            assert.deepEqual(await press('F8'), [], 'CLion: F8 does nothing without a session');
            await page.evaluate(() => { window.wasActive = Debugger.isActive; Debugger.isActive = () => true; });
            assert.deepEqual(await press('F8'), ['debugStepOver']);
            assert.deepEqual(await press('F9'), ['debugContinue']);
            await page.evaluate(() => setKeymap('default'));
            assert.deepEqual(await press('F10'), ['debugStepOver']);
            assert.deepEqual(await press('F11'), ['debugStepInto']);
            await page.evaluate(() => { Debugger.isActive = window.wasActive; });
            assert.deepEqual(await press('F11'), ['buildRun']);
        });

        await t.check('a layout preset offers the shortcuts of the same IDE', async () => {
            await page.evaluate(() => { Dock.apply('codeblocks'); return showLayoutPicker(); });
            const offer = page.locator('.lp-keys');
            assert.match(await offer.textContent(), /Code::Blocks/);
            await offer.click();
            assert.equal(await page.evaluate(() => activeKeymap()), 'codeblocks');
            assert.equal(await offer.isVisible(), false);
            // The app's own layouts go with its own shortcuts; an arrangement of the user's with none.
            for (const id of ['sameko', 'contest']) {
                await page.evaluate(preset => Dock.apply(DockModel.parse(preset)), id);
                assert.match(await offer.textContent(), /Sameko/, id);
                assert.equal(await offer.isVisible(), true, id);
            }
            await offer.click();
            assert.equal(await page.evaluate(() => activeKeymap()), 'default');
            assert.equal(await offer.isVisible(), false);
            await page.evaluate(() => Dock.setOption('align', 'left'));
            assert.equal(await offer.isVisible(), false);
            await page.evaluate(() => Dock.apply(DockModel.parse('codeblocks')));
            await offer.click();
            assert.equal(await page.evaluate(() => activeKeymap()), 'codeblocks');
            await page.keyboard.press('Escape');
            assert.deepEqual(await press('F9'), ['buildRun']);
        });

        await t.check('the choice and the changes are in settings.json', async () => {
            await page.evaluate(() => saveKeymapEdits('codeblocks', { save: 'Ctrl+Alt+Q' }));
            const s = saved();
            assert.equal(s.keymap, 'codeblocks');
            assert.deepEqual(s.keymaps.codeblocks, { save: 'Ctrl+Alt+Q' });
            assert.deepEqual(s.keybindings, { run: 'F8' });
            // As at the next start.
            assert.deepEqual(await page.evaluate(() => { App.settings = {}; loadSettings(); return [activeKeymap(), getEffectiveKeybindings().save]; }), ['codeblocks', 'Ctrl+Alt+Q']);
        });

        await t.check('header menus: one sheet, hovering moves to the next at once, a closed one takes no clicks', async () => {
            await page.emulateMedia({ reducedMotion: 'no-preference' });
            const moving = await page.evaluate(() => {
                document.querySelector('.menu-btn[data-menu="file"]').click();
                const menu = document.getElementById('menu-file');
                return { menu: menu.getAnimations().map(a => a.transitionProperty).sort(), items: [...menu.children].flatMap(item => item.getAnimations()).length };
            });
            assert.deepEqual(moving.menu.filter(name => name !== 'display'), ['opacity', 'transform']);
            assert.equal(moving.items, 0);
            // Measured when it has opened: a slow machine is still scaling it after 300 ms.
            await page.waitForFunction(() => !document.getElementById('menu-file').getAnimations().length, null, { timeout: 5000 });
            const offset = await page.evaluate(() => document.getElementById('menu-file').getBoundingClientRect().left
                - document.querySelector('.menu-btn[data-menu="file"]').getBoundingClientRect().left);
            assert.ok(Math.abs(offset) < 2, 'under its button: ' + offset);
            const swapped = await page.evaluate(() => {
                document.querySelector('.menu-btn[data-menu="view"]').dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
                const style = id => getComputedStyle(document.getElementById(id));
                return [style('menu-view').opacity, style('menu-view').pointerEvents, document.getElementById('menu-view').getAnimations().length, style('menu-file').display];
            });
            assert.deepEqual(swapped, ['1', 'auto', 0, 'none']);
            const closing = await page.evaluate(() => {
                document.querySelector('.menu-btn[data-menu="view"]').click();
                const style = getComputedStyle(document.getElementById('menu-view'));
                return [style.display, style.pointerEvents];
            });
            assert.deepEqual(closing, ['block', 'none'], 'fades out');
            await page.waitForTimeout(300);
            assert.equal(await page.locator('#menu-view').isVisible(), false);
        });

        await t.check('no page errors', async () => assert.deepEqual(pageErrors, []));
    } finally {
        await close();
    }
    t.finish();
}

main().catch((err) => { console.error(err); process.exit(1); });
