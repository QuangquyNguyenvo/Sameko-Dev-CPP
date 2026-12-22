'use strict';
/** The Settings dialog: its pages, groups and search. */
const assert = require('node:assert/strict');
const { launchApp, checker } = require('../helpers/app');

async function main() {
    const t = checker();
    const { page, pageErrors, close } = await launchApp({ settings: { appearance: { theme: 'kawaii-dark', language: 'en' } } });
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
        await t.check('no page errors', async () => assert.deepEqual(pageErrors, []));
    } finally {
        await close();
    }
    t.finish();
}
main().catch(e => { console.error(e); process.exit(1); });
