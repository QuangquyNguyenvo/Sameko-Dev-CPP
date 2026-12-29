#!/usr/bin/env node
'use strict';

/*
 * What the editor does for the user, with real keys and the real clangd: Rename Symbol in either
 * pane, the check of the tab that came to the front, suggestions, and the log of a hidden terminal.
 *   node test/gui/editor-actions.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchApp, checker } = require('../helpers/app');

const solution = n => `int solve(int x) { return x + ${n}; }\nint main() { return solve(${n}); }\n`;

async function main() {
    const t = checker();
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-actions-')));
    const file = (name, text) => { const p = path.join(dir, name); fs.writeFileSync(p, text); return p; };
    const { page, pageErrors, close } = await launchApp({ settings: { appearance: { language: 'en' }, editor: { liveCheck: true, liveCheckDelay: 300 } } });
    page.setDefaultTimeout(20000);
    const open = p => page.evaluate(p => openFileFromPath(p), p);
    const text = () => page.evaluate(() => (App.activeEditor === 2 ? App.editor2 : App.editor).getValue().replace(/\r\n/g, '\n'));
    /** F2 on the solve of line 1, the name, then `key`. */
    const rename = async (name, key) => {
        await page.evaluate(() => {
            const editor = App.activeEditor === 2 ? App.editor2 : App.editor;
            editor.focus();
            editor.setPosition({ lineNumber: 1, column: 6 });
        });
        for (let tries = 0; ; tries++) {   // clangd may still be starting
            await page.keyboard.press('F2');
            try { await page.waitForSelector('.rename-box input:visible', { timeout: 5000 }); break; } catch (err) { if (tries > 4) throw err; }
        }
        await page.waitForFunction(() => document.activeElement?.closest('.rename-box'));
        await page.keyboard.press('ControlOrMeta+A');
        await page.keyboard.type(name);
        await page.keyboard.press(key);
        await page.waitForSelector('.rename-box input:visible', { state: 'detached' });
    };
    const becomes = async want => {
        await page.waitForFunction(want => (App.activeEditor === 2 ? App.editor2 : App.editor).getValue().replace(/\r\n/g, '\n') === want, want).catch(() => { });
        assert.equal(await text(), want);
    };

    try {
        const [a, b, c] = [1, 2, 3].map(n => file(`p${n}.cpp`, solution(n)));

        await t.check('a hidden terminal does not hold up the log, and shows it all once it is open', async () => {
            const r = await page.evaluate(async () => {
                Dock.hide('terminal');
                await TerminalManager.ensureXterm();
                await new Promise(r => setTimeout(r, 300));
                let written = 0;
                const t0 = performance.now();
                for (let i = 0; i < 7000; i++) TerminalManager.writeProgram(`line ${i}\n`, null, true, () => written++);
                await new Promise(r => setTimeout(r, 0));
                return { hidden: document.getElementById('terminal').clientWidth === 0, written, ms: performance.now() - t0 };
            });
            assert.equal(r.hidden, true);
            assert.equal(r.written, 7000, 'the program goes on');
            assert.ok(r.ms < 1500, `${r.ms} ms`);
            await open(a);   // the panels show beside a file
            await page.evaluate(() => Dock.show('terminal'));
            await page.waitForFunction(() => document.querySelector('#terminal .xterm-rows')?.textContent.replaceAll('\u00a0', ' ').includes('line 6999'));
            const lines = await page.evaluate(() => TerminalManager.getLines().map(line => line.text).filter(line => /^line \d+$/.test(line)));
            assert.ok(lines.length > 4900, String(lines.length));
            assert.deepEqual(lines, lines.map((_, i) => `line ${7000 - lines.length + i}`), 'in order, none missing');
        });

        await t.check('Rename Symbol: Enter renames, Escape leaves the text, also with the same name in other solutions', async () => {
            for (const p of [b, c, a]) { await open(p); await page.waitForTimeout(400); }
            await rename('answer', 'Enter');
            await becomes(solution(1).replaceAll('solve', 'answer'));
            await rename('nothing', 'Escape');
            await page.waitForTimeout(300);
            assert.equal(await text(), solution(1).replaceAll('solve', 'answer'));
            await page.keyboard.type('// ');
            assert.ok((await text()).includes('// '), 'the editor has the keyboard again');
            await page.keyboard.press('ControlOrMeta+Z');
        });

        await t.check('Rename Symbol in the right pane', async () => {
            await page.evaluate(p => { openSplit({ tabId: App.tabs.find(tab => tab.path === p).id }); }, b);
            await page.waitForFunction(() => App.isSplit && App.editor2?.getValue().includes('solve'));
            await page.evaluate(() => focusEditorPane(2));
            await page.waitForFunction(() => App.activeEditor === 2);
            await rename('right', 'Enter');
            await becomes(solution(2).replaceAll('solve', 'right'));
            await page.evaluate(() => closeSplit({ keep: 1 }));
        });

        await t.check('a function in a shared header is not renamed in one file only', async () => {
            file('shared.h', '#pragma once\nint twice(int x);\n');
            const user = file('user.cpp', '#include "shared.h"\nint main() { return twice(2); }\n');
            await open(user);
            await page.waitForTimeout(1500);
            const r = await page.evaluate(async p => window.electronAPI.clangdRename({ filePath: p, content: App.editor.getValue(), position: { line: 1, character: 21 }, newName: 'double2' }), user);
            assert.ok(r.error, JSON.stringify(r));
        });

        await t.check('the status bar tells of the tab in front, not of the one before', async () => {
            const wrong = file('wrong.cpp', 'int main() { return missing; }\n');
            const right = file('right.cpp', 'int main() { return 0; }\n');
            // How many errors one mistake is depends on the clangd: version 18 has two for this.
            const problems = wanted => page.waitForFunction(wanted => {
                const tab = App.tabs.find(x => x.id === App.activeTabId);
                return monaco.editor.getModelMarkers({ resource: tab.model.uri }).some(m => m.severity === 8) === wanted
                    && document.getElementById('status').textContent.trim() !== 'Typing…' && !isLiveChecking;
            }, wanted);
            await open(wrong);
            await page.evaluate(() => scheduleLiveCheck());
            await problems(true);
            const bar = () => page.evaluate(() => `${document.getElementById('status').textContent.trim()} | ${document.querySelector('#status-errors-count b').textContent}`);
            const withError = await bar();
            await open(right);
            await page.waitForTimeout(2500);
            await problems(false);
            const clean = await bar();
            assert.notEqual(clean, withError);
            await open(wrong);
            await page.waitForTimeout(2500);
            await problems(true);
            const back = await bar();
            assert.ok(!/No issues/i.test(back), back);
        });

        await t.check("suggestions go on after 1'000, not in a string", async () => {
            await open(file('sug.cpp', 'int main() {\n    \n}\n'));
            for (const [line, offered] of [["int a = 1'000; whil", true], ["int b = 1'000'000; whil", true], ["char c = '{'; whil", true], ['auto s = "whil', false], ["int d = 1; // whil", false]]) {
                await page.evaluate(() => { App.editor.setValue('int main() {\n    \n}\n'); App.editor.setPosition({ lineNumber: 2, column: 5 }); App.editor.focus(); });
                await page.evaluate(line => App.editor.trigger('test', 'type', { text: line }), line);
                await page.evaluate(() => App.editor.trigger('test', 'editor.action.triggerSuggest', {}));
                await page.waitForTimeout(1200);
                const shown = await page.evaluate(() => [...document.querySelectorAll('.suggest-widget.visible .monaco-list-row')].some(row => /while/.test(row.getAttribute('aria-label') || row.textContent)));
                assert.equal(shown, offered, line);
                await page.keyboard.press('Escape');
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
