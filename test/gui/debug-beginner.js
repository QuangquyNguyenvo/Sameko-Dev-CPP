#!/usr/bin/env node
'use strict';

/*
 * Debugging for someone who has never done it: Start stops by itself, buttons with words, values at
 * the end of the line, variables that appear once they exist, a word when input is missing.
 * Real gdb. SHOT_DIR=<dir> saves screenshots; SHOT_THEME and SHOT_LANG pick theme and language.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchApp, checker } = require('../helpers/app');

const SOURCE = `#include <iostream>
#include <vector>
using namespace std;
int total, a[5];
int square(int x) {
    int result = x * x;
    return result;
}
int main() {
    int n;
    cin >> n;
    vector<int> v(3);
    int sum = 0;
    for (int i = 1; i <= n; i++) {
        int s = square(i);
        sum += s;
        a[i] = sum;
        total = total + s;
        v[i % 3] = s;
    }
    cout << sum << endl;
    return 0;
}
`;

async function main() {
    const t = checker();
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-begin-')));
    const file = path.join(dir, 'sum.cpp');
    const other = path.join(dir, 'other.cpp');
    fs.writeFileSync(file, SOURCE);
    fs.writeFileSync(other, 'int main() {\n    int k = 1;\n    return k - 1;\n}\n');
    const lineOf = (text) => SOURCE.split('\n').findIndex(l => l.includes(text)) + 1;
    const language = process.env.SHOT_LANG || 'en';
    const { page, pageErrors, close } = await launchApp({ settings: { appearance: { theme: process.env.SHOT_THEME || 'kawaii-dark', language } } });
    page.setDefaultTimeout(10000);
    const shot = async name => { if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, name + '.png') }); };
    const button = act => page.locator(`.sdbg-toolbar [data-act="${act}"]`);
    const stops = () => page.evaluate(() => window.stops.length);
    const stopAfter = async (act, line) => {
        const before = await stops();
        await act();
        await page.waitForFunction(([n, l]) => window.stops.length > n && (!l || window.stops.at(-1) === l), [before, line || 0], { timeout: 60000 });
    };
    const next = (line) => stopAfter(() => button('stepOver').click(), line);
    const names = () => page.locator('#sdbg-locals .sdbg-name').allTextContents();
    /** The values written after line n, once they read as wanted. */
    const inline = async (line, want) => {
        const read = () => page.evaluate(n => getActiveEditor().getModel().getLineDecorations(n).filter(d => d.options.after)
            .map(d => (/changed/.test(d.options.after.inlineClassName) ? '* ' : '') + d.options.after.content).sort(), line);
        for (let i = 0; i < 40; i++) { if (JSON.stringify(await read()) === JSON.stringify(want)) return; await page.waitForTimeout(50); }
        assert.deepEqual(await read(), want);
    };
    const tip = page.locator('.sdbg-tip');
    const en = language === 'en';
    try {
        await page.evaluate(async ([f, o]) => {
            window.stops = [];
            window.electronAPI.onDebugStopped(d => { window.stops.push(d.frame?.line); window.lastStop = d; });
            await openFileFromPath(o);
            getActiveEditor().setPosition({ lineNumber: 2, column: 1 });
            Debugger.toggleBreakpointAtCursor();      // in another solution: no reason to run past main here
            await openFileFromPath(f);
            Dock.show('debug');
        }, [file, other]);

        await t.check('before the first run: one button, no row of dead icons, nothing over the editor', async () => {
            assert.equal(await page.locator('.sdbg-go').isVisible(), true);
            assert.equal(await page.locator('.sdbg-toolbar').isVisible(), false);
            assert.equal(await page.locator('#sameko-debug-guide').count(), 0);
            if (process.env.SHOT_DIR) await page.waitForTimeout(500);
            await shot('debug-idle');
        });
        await t.check('Start stops at the first line, shows only what exists, and says the input is missing', async () => {
            await stopAfter(() => page.locator('.sdbg-go').click(), lineOf('cin >> n'));
            await page.locator('.sdbg-note').waitFor();
            await page.waitForFunction(() => !document.querySelector('.sdbg-body').classList.contains('empty'));
            assert.deepEqual(await names(), []);         // n holds whatever was in memory
            assert.equal(await tip.isVisible(), false, 'one thing at a time: the input first');
            await shot('debug-first');
            await page.locator('.sdbg-note button').click();
            assert.equal(await page.evaluate(() => document.activeElement.id), 'input-area');
            await page.keyboard.type('3');
            await stopAfter(() => page.locator('.sdbg-note button').click(), lineOf('cin >> n'));
            assert.equal(await page.locator('.sdbg-note').isVisible(), false);
            await tip.waitFor();
            if (en) assert.match(await tip.textContent(), /first line/);
            if (process.env.SHOT_DIR) await page.waitForTimeout(400);
            await shot('debug-tip');
        });
        await t.check('Next line: what changed on the line that ran, what the next one uses', async () => {
            await next(lineOf('vector<int> v'));
            assert.equal(await tip.isVisible(), false);
            await inline(lineOf('cin >> n'), ['* n = 3']);
            await next(lineOf('int sum = 0'));
            await page.locator('#sdbg-locals .sdbg-name:text-is("n")').waitFor();
            await next(lineOf('for (int i'));
            await inline(lineOf('int sum = 0'), ['* sum = 0']);
            await inline(lineOf('for (int i'), ['n = 3']);
            await next(lineOf('int s = square'));
            await inline(lineOf('for (int i'), ['* i = 1']);
            await next(lineOf('sum += s'));
            await inline(lineOf('int s = square'), ['* s = 1']);
            await next(lineOf('a[i] = sum'));
            await inline(lineOf('sum += s'), ['* sum: 0 → 1']);
            await inline(lineOf('a[i] = sum'), ['a[i] = 0   i = 1   sum = 1']);
            await next(lineOf('total = total'));
            await inline(lineOf('a[i] = sum'), ['* a[i]: 0 → 1']);
            await next(lineOf('v[i % 3]'));
            await inline(lineOf('total = total'), ['* total: 0 → 1']);
            await shot('debug-inline');
            if (en) assert.equal(await page.locator('.sdbg-status').getAttribute('title'), `Line ${lineOf('v[i % 3]')} runs next.`);
        });
        await t.check('every variable is listed, however fast the steps came; what is open stays open', async () => {
            await page.waitForFunction(() => document.querySelectorAll('#sdbg-locals .sdbg-row').length >= 5);
            assert.deepEqual((await names()).sort(), ['i', 'n', 's', 'sum', 'v']);
            await page.locator('#sdbg-locals .sdbg-row').filter({ has: page.locator('.sdbg-name:text-is("v")') }).locator('.sdbg-tw').click();
            await page.waitForFunction(() => document.querySelectorAll('#sdbg-locals .sdbg-row').length === 8);
            await next(lineOf('for (int i'));
            await next(lineOf('int s = square'));
            await page.waitForFunction(() => document.querySelectorAll('#sdbg-locals .sdbg-row').length === 7);   // s is gone, v is still open
        });
        await t.check('Back replays the line with its values, Next line returns', async () => {
            for (let i = 0; i < 2; i++) await button('back').click();
            await inline(lineOf('total = total'), ['* total: 0 → 1']);
            for (let i = 0; i < 3; i++) await button('stepOver').click();
            await inline(lineOf('for (int i'), ['* i: 1 → 2']);
        });
        await t.check('the other buttons are behind ⋯; into a function, out of it', async () => {
            await stopAfter(() => page.evaluate(() => { getActiveEditor().setPosition({ lineNumber: 15, column: 1 }); Debugger.toggleBreakpointAtCursor(); }).then(() => button('primary').click()), 15);
            assert.equal(await tip.isVisible(), false, 'said once');
            assert.equal(await button('stepInto').isVisible(), false);
            await button('more').click();
            await button('stepInto').waitFor();
            await shot('debug-more');
            await stopAfter(() => button('stepInto').click(), lineOf('int result'));
            assert.equal(await button('stepInto').isVisible(), false);
            await inline(lineOf('int result'), ['x = 3']);
            await shot('debug-stack');
            await page.waitForFunction(() => [...document.querySelectorAll('#sdbg-locals .sdbg-name')].map(e => e.textContent).join() === 'x');
            await button('more').click();
            await stopAfter(() => button('stepOut').click(), 15);
        });
        await t.check('the end is said in the panel; every button fits its words', async () => {
            await page.evaluate(() => { getActiveEditor().setPosition({ lineNumber: 15, column: 1 }); Debugger.toggleBreakpointAtCursor(); });
            const cut = await page.locator('.sdbg-toolbar > .sdbg-btn .sdbg-t').evaluateAll(els => els.filter(el => el.scrollWidth > el.clientWidth).map(el => el.textContent));
            assert.deepEqual(cut, []);
            if (en) assert.match(await button('back').getAttribute('title'), /^Back\n/, 'an icon is named by its tooltip');
            // Line by line to the end: past the last brace the program finishes, it does not show the system's code.
            const end = lineOf('return 0;');
            await page.evaluate(l => { getActiveEditor().setPosition({ lineNumber: l, column: 1 }); Debugger.toggleBreakpointAtCursor(); }, end);
            await stopAfter(() => button('primary').click(), end);
            await next(end + 1);
            await button('stepOver').click();
            await page.locator('.sdbg-go').waitFor().catch(async (err) => {
                const d = await page.evaluate(() => ({ reason: window.lastStop?.reason, frames: window.lastStop?.frames }));
                throw new Error(`${err.message}\nlast stop: ${JSON.stringify(d)}`);
            });
            await button('back').click();
            assert.match(await page.locator('.sdbg-hist-pos').textContent(), new RegExp(`main\\(\\) .*${end}$`));
            await page.locator('.sdbg-hist-live').click();
            await page.locator('.sdbg-go').waitFor();
            assert.equal(await page.evaluate(() => getActiveEditor().getModel().getAllDecorations().filter(d => d.options.after).length), 0);
            await shot('debug-end');
        });
        await t.check('Start Debugging Here: right-click a line, and the program stops there', async () => {
            const line = lineOf('cout << sum');
            await page.evaluate(l => getActiveEditor().revealLineInCenter(l), line);
            const row = page.locator('.view-line', { hasText: 'cout' }).first();
            await row.click({ button: 'right', position: { x: 60, y: 8 } });
            const item = page.getByRole('menuitem', { name: en ? 'Start Debugging Here' : 'Bắt đầu debug từ đây' });
            await item.waitFor();
            await page.waitForTimeout(250);   // Monaco ignores a click in the first 100 ms of a menu
            await shot('debug-here');
            await stopAfter(() => item.click(), line);
            await inline(line, ['sum = 14']);
            await row.click({ button: 'right', position: { x: 60, y: 8 } });
            await page.getByRole('menuitem', { name: 'Run to Cursor' }).waitFor();
            assert.equal(await item.count(), 0, 'not while a session runs');
            await page.keyboard.press('Escape');
            await button('stop').click();
            await page.locator('.sdbg-go').waitFor();
        });
        await t.check('under the editor the row has every button', async () => {
            await page.evaluate(() => { Dock.move('debug', { group: DockModel.find(Dock.layout, 'problems').group }); Dock.show('debug'); });
            await shot('debug-wide');
            await button('restart').waitFor();
            assert.equal(await button('more').isVisible(), false);
        });
        await t.check('no page errors', async () => assert.deepEqual(pageErrors, []));
    } finally {
        await close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
    t.finish();
}

main().catch(err => { console.error(err); process.exit(1); });
