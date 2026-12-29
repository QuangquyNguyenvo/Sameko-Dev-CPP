'use strict';
/** The Settings dialog: its pages, groups and search. */
const assert = require('node:assert/strict');
const { launchApp, checker } = require('../helpers/app');

async function main() {
    const t = checker();
    const { app, page, pageErrors, close } = await launchApp({ settings: { appearance: { theme: 'kawaii-dark', language: 'en' } } });
    page.setDefaultTimeout(10000);
    const tab = name => page.locator(`#settings-popup .settings-tab[data-tab="${name}"]`);
    try {
        await page.evaluate(() => openSettings());
        await t.check('every page is in the list without scrolling', async () => {
            assert.equal(await page.locator('#settings-popup .settings-tab').count(), 10);
            // Not on a CI runner's small screen, where it has to scroll.
            const fits = await page.evaluate(() => { const s = document.querySelector('#settings-popup .settings-sidebar'); return window.innerHeight < 760 || s.scrollHeight <= s.clientHeight; });
            assert.equal(fits, true);
        });
        await t.check('no setting is cut or lies over another, in every language', async () => {
            for (const language of ['en', 'vi', 'zh-CN']) {
                await page.evaluate(l => I18n.setLanguage(l), language);
                await page.waitForTimeout(150);
                for (const name of ['editor', 'compiler', 'execution', 'appearance', 'discord', 'about']) {
                    await tab(name).click();
                    const bad = await page.evaluate(() => {
                        const panel = document.querySelector('.settings-panel.active'), right = panel.getBoundingClientRect().right;
                        return [...panel.querySelectorAll('.setting-card > .setting-row')].filter(row => {
                            const [label, control] = row.children, a = label.getBoundingClientRect(), b = control.getBoundingClientRect();
                            return a.right > b.left || row.getBoundingClientRect().right > right + 1 || row.scrollWidth > row.clientWidth || label.offsetHeight > 30;
                        }).map(row => row.textContent.trim().slice(0, 40));
                    });
                    assert.deepEqual(bad, [], `${language} ${name}`);
                }
            }
            await page.evaluate(() => I18n.setLanguage('en'));
        });
        await t.check('a page opens at its top', async () => {
            await tab('editor').click();
            await page.evaluate(() => { document.querySelector('#settings-popup .settings-content').scrollTop = 500; });
            await tab('execution').click();
            assert.equal(await page.evaluate(() => document.querySelector('#settings-popup .settings-content').scrollTop), 0);
        });
        await t.check('search shows the page name over what it found, and finds a language', async () => {
            const search = page.locator('#settings-search');
            const shown = () => page.locator('#settings-popup .settings-panel > h3:visible').allTextContents();
            await search.fill('minimap');
            assert.ok((await shown()).includes('Editor'));
            assert.deepEqual(await page.locator('#panel-editor .setting-row:visible').evaluateAll(e => e.map(x => x.querySelector('input').id)), ['set-minimap']);
            await search.fill('python');
            // The languages are looked for on the computer first, which can take a moment.
            await page.locator('#settings-popup .settings-panel > h3:visible', { hasText: 'Compiler' }).waitFor();
            assert.equal(await page.locator('#languages-list').isVisible(), true);
            await search.fill('');
            assert.deepEqual(await shown(), []);
        });
        await t.check('the Backup picture moves only while shown, and not with Reduce Motion', async () => {
            const moving = () => page.evaluate(() => document.getAnimations().filter(a => /^bk-/.test(a.animationName || '')).map(a => a.animationName.slice(0, 2)));
            const kinds = async () => [...new Set(await moving())];
            await tab('backup').click();
            assert.deepEqual(await kinds(), ['bk']);
            assert.equal(await page.locator('#panel-backup .bk-screen .tp').count(), 3, 'yours; another theme and yours over it');
            await page.evaluate(() => document.documentElement.setAttribute('data-reduce-motion', ''));
            assert.deepEqual(await kinds(), []);
            assert.equal(await page.locator('.bk-pc.to .bk-check').isVisible(), true, 'the still picture is complete');
            await page.evaluate(() => document.documentElement.removeAttribute('data-reduce-motion'));
            await tab('editor').click();
            assert.deepEqual(await kinds(), []);
        });
        await t.check('a changed setting is saved', async () => {
            await tab('editor').click();
            await page.locator('.setting-row:has(#set-wordWrap) .switch').click();
            await tab('compiler').click();
            await page.locator('#set-extraFlags').fill('-DLOCAL');
            await page.locator('#btn-save-settings').click();
            await page.waitForFunction(() => !document.getElementById('settings-overlay').classList.contains('show'));
            assert.deepEqual(await page.evaluate(() => [App.settings.editor.wordWrap, App.settings.compiler.extraFlags]), [true, '-DLOCAL']);
        });
        // Every control of the dialog, by what it shows. Not: Discord (it would connect), the code
        // templates (their editor has its own Save), and what only draws another control.
        const LEFT_OUT = ['set-discordEnabled', 'set-new-file-type', 'set-head-comment', 'set-template', 'set-template-c', 'set-fontFamilyCustom'];
        const shownValues = () => page.evaluate(leftOut => Object.fromEntries([...document.querySelectorAll('#settings-popup [id^="set-"]')]
            .filter(el => /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) && !leftOut.includes(el.id))
            .map(el => [el.id, el.type === 'checkbox' ? el.checked : el.value])), LEFT_OUT);
        const restart = async () => {
            await page.reload();
            await page.waitForFunction(() => typeof App !== 'undefined' && App.ready === true);
            await page.evaluate(() => openSettings());
            await page.waitForTimeout(300);
        };
        const save = async () => {
            await page.locator('#btn-save-settings').click();
            await page.waitForFunction(() => !document.getElementById('settings-overlay').classList.contains('show'));
        };
        await t.check('every setting is still there after a restart, whichever way it was changed', async () => {
            await restart();
            for (const round of [0, 1]) {
                const before = await shownValues();
                assert.ok(Object.keys(before).length >= 45, 'the controls were found');
                await page.evaluate(({ ids, round }) => {
                    for (const id of ids) {
                        const el = document.getElementById(id);
                        if (el.type === 'checkbox') el.checked = !el.checked;
                        else if (el.tagName === 'SELECT') {
                            const others = [...el.options].filter(option => option.value !== el.value && option.value !== 'custom' && !option.disabled);
                            if (others.length) el.value = others[round % others.length].value;
                        } else if (el.type === 'number' || el.type === 'range') el.value = [el.max, el.min][round];
                        else el.value = el.value ? '' : '-DROUND';
                        el.dispatchEvent(new Event('input', { bubbles: true }));
                        el.dispatchEvent(new Event('change', { bubbles: true }));
                    }
                }, { ids: Object.keys(before), round });
                const chosen = await shownValues();
                const same = Object.keys(before).filter(id => chosen[id] === before[id]);
                assert.deepEqual(same, [], 'every control was changed');
                await save();
                await restart();
                assert.deepEqual(await shownValues(), chosen);
            }
        });
        await t.check('Reset puts every setting back, and it stays so after a restart', async () => {
            await page.evaluate(() => { document.getElementById('set-localHistoryEnabled').checked = false; document.getElementById('set-localHistoryMaxVersions').value = 50; });
            await save();
            await restart();
            assert.deepEqual(await page.evaluate(() => [LocalHistory.settings.enabled, LocalHistory.settings.maxVersions]), [false, 50], 'Checkpoints follow the setting');
            await page.evaluate(() => { document.getElementById('btn-reset-settings').click(); });
            const yes = page.locator('.confirm-dialog button.danger:visible, .confirm-dialog button.primary:visible').first();
            await yes.click({ timeout: 3000 }).catch(() => { });
            await page.waitForTimeout(500);
            const saved = await page.evaluate(() => JSON.parse(JSON.stringify([App.settings.editor, App.settings.compiler, App.settings.localHistory, App.settings.execution])));
            assert.deepEqual(saved, await page.evaluate(() => JSON.parse(JSON.stringify([DEFAULT_SETTINGS.editor, DEFAULT_SETTINGS.compiler, DEFAULT_SETTINGS.localHistory, DEFAULT_SETTINGS.execution]))));
            await restart();
            assert.deepEqual(await page.evaluate(() => [LocalHistory.settings.enabled, LocalHistory.settings.maxVersions]), [true, 20]);
        });
        await t.check('Check for Updates always answers', async () => {
            await tab('about').click();
            const answers = [
                [{ success: true, checked: false, available: false }, 'This copy does not update itself.'],
                [{ success: false, error: 'offline' }, 'Could not check for updates.'],
                [{ success: true, checked: true, available: false, version: '1.0.0' }, 'You have the latest version.'],
                [{ success: true, checked: true, available: true, version: '9.8.7' }, 'Version 9.8.7 is available.'],
            ];
            for (const [answer, text] of answers) {
                await app.evaluate(({ ipcMain }, reply) => {
                    ipcMain.removeHandler('check-for-updates');
                    ipcMain.handle('check-for-updates', () => new Promise(done => { globalThis.answerUpdate = () => done(reply); }));
                }, answer);
                await page.locator('#btn-check-update').click();
                await page.locator('#about-update-status', { hasText: 'Checking for updates…' }).waitFor();
                assert.equal(await page.locator('#btn-check-update').isDisabled(), true);
                await app.evaluate(() => globalThis.answerUpdate());
                await page.locator('#about-update-status', { hasText: text }).waitFor();
                assert.equal(await page.locator('#btn-check-update').isDisabled(), false);
            }
        });
        await t.check('no page errors', async () => assert.deepEqual(pageErrors, []));
    } finally {
        await close();
    }
    t.finish();
}
main().catch(e => { console.error(e); process.exit(1); });
