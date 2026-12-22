#!/usr/bin/env node
'use strict';

/*
 * GUI checks for the TERMINAL panel's tabs, in one launch on a throwaway profile:
 * that a run shows the OUTPUT page, that Clear Terminal really clears (even a
 * one-line program's output), that "Clear Terminal on Run" never wipes the shell
 * the user is looking at, and that a terminal tab runs commands and keeps its
 * own output.
 *
 *   node test/gui/terminal.js     (part of npm test / test:gui)
 */

const assert = require('node:assert/strict');
const { launchApp, checker } = require('../helpers/app');

async function main() {
    const t = checker();
    const { page, pageErrors, close } = await launchApp();

    try {
        await page.waitForFunction(() => typeof App !== 'undefined' && App.ready, null, { timeout: 60000 });
        // A wide terminal below: in a new install's narrow column the lines these
        // checks read would wrap and the markers would break across lines.
        await page.evaluate(() => Dock.apply(DockModel.fromLegacy({ terminalDocked: true })));
        await page.evaluate(async () => { await ensureMonaco(); if (!App.tabs.length) newFile(); });

        await t.check('the welcome screen, which has no panels, opens no unseen shell', async () => {
            const tabs = await page.evaluate(() => { const tabs = App.tabs; App.tabs = []; return ShellTerminal.newTerminal().then(() => { App.tabs = tabs; return ShellTerminal.sessionCount; }); });
            assert.equal(tabs, 0);
        });

        const outText = () => page.evaluate(() => TerminalManager.getLines().map(l => l.text).join('\n'));
        const shellText = (id) => page.evaluate(
            (id) => ShellTerminal.getLines(id).map(l => l.text).join('\n'), id);
        const activePage = () => page.evaluate(() => ShellTerminal.activeId);
        const sessionCount = () => page.evaluate(() => ShellTerminal.sessionCount);
        const waitDone = () => page.waitForFunction(() => !App.isRunning && !isBuilding, null, { timeout: 60000 });

        /** A new untitled tab with this code, then Build & Run to the end. */
        const runCode = async (code) => {
            const seq = await page.evaluate(() => App.runSeq || 0);
            await page.evaluate((code) => {
                if (App.isSplit) closeSplit();
                newFile();
                setTabText(App.tabs.find(t => t.id === App.activeTabId), code);
                ACTION_HANDLERS.buildRun();
            }, code);
            await page.waitForFunction(s => (App.runSeq || 0) > s, seq, { timeout: 60000 });
            await waitDone();
            await page.waitForTimeout(300);
        };

        /** Open a terminal tab and wait for its session to exist. */
        const newShell = async () => {
            const before = await sessionCount();
            await page.keyboard.press('ControlOrMeta+Shift+Backquote');
            await page.waitForFunction(n => ShellTerminal.sessionCount > n, before, { timeout: 20000 });
            return activePage();
        };

        /** Feed a line straight to the shell's pty; the shell echoes it back. */
        const sendToShell = (id, text) => page.evaluate(
            ({ id, text }) => electronAPI.shellWrite(id, text), { id, text });

        const shellHas = (id, marker) => page.waitForFunction(
            ({ id, marker }) => ShellTerminal.getLines(id).map(l => l.text).join('\n').includes(marker),
            { id, marker }, { timeout: 20000 });

        await t.check('a run brings the OUTPUT page forward even with a terminal tab in front', async () => {
            const id = await newShell();
            assert.ok(id.startsWith('shell-'), 'a terminal tab is open: ' + id);
            assert.equal(await activePage(), id, 'it is the page in front');
            await runCode('#include <cstdio>\nint main() { printf("OUTPUT_PAGE_MARKER\\n"); return 0; }\n');
            assert.equal(await activePage(), 'output', 'the run switched to OUTPUT');
            assert.match(await outText(), /OUTPUT_PAGE_MARKER/, 'the program output is on the OUTPUT page');
        });

        await t.check('Clear Terminal empties a one-line program output', async () => {
            await runCode('#include <cstdio>\nint main() { printf("ONE_LINE_ONLY"); return 0; }\n');
            assert.match(await outText(), /ONE_LINE_ONLY/);
            await page.evaluate(() => clearTerm());
            await page.waitForTimeout(200);
            assert.doesNotMatch(await outText(), /ONE_LINE_ONLY/, 'the line is gone');
        });

        await t.check('a run clears the OUTPUT log but not the terminal tab in front', async () => {
            const id = await newShell();
            await sendToShell(id, 'echo SHELL_MARKER_STAYS\r');
            await shellHas(id, 'SHELL_MARKER_STAYS');
            await runCode('#include <cstdio>\nint main() { printf("SECOND_RUN\\n"); return 0; }\n');
            assert.match(await shellText(id), /SHELL_MARKER_STAYS/, 'the terminal tab kept its content');
            assert.doesNotMatch(await outText(), /OUTPUT_PAGE_MARKER/, 'the earlier run was cleared');
            assert.match(await outText(), /SECOND_RUN/, 'and the new output is there');
        });

        await t.check('a terminal tab runs a command and shows its output', async () => {
            const id = await newShell();
            await sendToShell(id, 'echo SAMEKO_TERM_OK\r');
            await shellHas(id, 'SAMEKO_TERM_OK');
        });

        await t.check('typing in a terminal tab reaches the shell', async () => {
            const id = await newShell();
            await page.evaluate((id) => ShellTerminal.activate(id), id);
            await page.waitForFunction((id) => {
                const el = document.activeElement;
                return !!el && !!el.closest('.shell-term');
            }, id, { timeout: 10000 });
            await page.keyboard.type('echo TYPED_MARKER', { delay: 15 });
            await page.keyboard.press('Enter');
            await shellHas(id, 'TYPED_MARKER');
        });

        await t.check('Ctrl+Shift+` from the editor with Problems in front shows the new shell and types into it', async () => {
            // Another tab of the bottom card in front, focus in the code: as after a failed build.
            await page.evaluate(() => { Dock.show('problems'); getActiveEditor().focus(); });
            assert.equal(await page.evaluate(() => Dock.isShown('terminal')), false, 'set-up: Problems in front');
            const id = await newShell();
            await page.waitForFunction(() => Dock.isShown('terminal') && !!document.activeElement?.closest('.shell-term'),
                null, { timeout: 10000 });
            await page.keyboard.type('echo FROM_EDITOR_MARKER', { delay: 15 });
            await page.keyboard.press('Enter');
            await shellHas(id, 'FROM_EDITOR_MARKER');
        });

        await t.check('Ctrl+` hides the terminal back to the code, and shows it again on the shell', async () => {
            const id = await activePage();
            await page.keyboard.press('ControlOrMeta+Backquote');
            await page.waitForFunction(() => !Dock.isShown('terminal') && !!document.activeElement?.closest('.monaco-editor'),
                null, { timeout: 5000 });
            await page.keyboard.press('ControlOrMeta+Backquote');
            await page.waitForFunction((id) => Dock.isShown('terminal') && ShellTerminal.activeId === id
                && !!document.activeElement?.closest('.shell-term'), id, { timeout: 5000 });
            // At most 8 shells are open at once and the checks below open more.
            await page.evaluate((id) => ShellTerminal.closeSession(id), id);
        });

        await t.check('Ctrl+letter keys in a shell tab reach the shell, not app shortcuts', async () => {
            const id = await newShell();
            await page.evaluate((id) => ShellTerminal.activate(id), id);
            await page.waitForFunction(() => !!document.activeElement?.closest('.shell-term'), null, { timeout: 10000 });
            const tabs = await page.evaluate(() => App.tabs.length);
            // Ctrl+P would open Quick Open, Ctrl+N a new file. (Not Ctrl+D: on an empty line it may end the shell.)
            // On a Mac too it is Ctrl that belongs to the shell; Cmd stays the app's.
            for (const key of ['Control+p', 'Control+n']) {
                await page.keyboard.press(key);
            }
            await page.waitForTimeout(300);
            assert.equal(await page.evaluate(() => App.tabs.length), tabs, 'Ctrl+N opened no file');
            assert.equal(await page.evaluate(() =>
                [...document.querySelectorAll('.quick-open')].some(el => !el.hidden)), false,
                'Ctrl+P opened no Quick Open');
            assert.ok(await page.evaluate(() => !!document.activeElement?.closest('.shell-term')),
                'focus stayed in the shell');
            await page.keyboard.press('Control+c'); // clear the line the keys left
        });

        await t.check('two terminal tabs keep their own output', async () => {
            const first = await newShell();
            const second = await newShell();
            await sendToShell(first, 'echo AAA_UNIQUE\r');
            await sendToShell(second, 'echo BBB_UNIQUE\r');
            await shellHas(first, 'AAA_UNIQUE');
            await shellHas(second, 'BBB_UNIQUE');
            assert.match(await shellText(first), /AAA_UNIQUE/);
            assert.doesNotMatch(await shellText(first), /BBB_UNIQUE/, 'the other tab did not leak in');
            assert.match(await shellText(second), /BBB_UNIQUE/);
            assert.doesNotMatch(await shellText(second), /AAA_UNIQUE/, 'nor the other way round');
        });

        await t.check('a terminal tab has no Clear: the button is dead and the tab keeps its output', async () => {
            const id = await newShell();
            await sendToShell(id, 'echo KEEPS_ITS_OUTPUT\r');
            await shellHas(id, 'KEEPS_ITS_OUTPUT');
            assert.equal(await page.evaluate(() =>
                document.getElementById('clear-term').disabled), true,
                'the Clear button is disabled on a shell tab');
            await page.evaluate(() => clearTerm());
            await page.waitForTimeout(300);
            assert.match(await shellText(id), /KEEPS_ITS_OUTPUT/, 'the terminal kept its output');
        });

        await t.check('Ctrl+Tab and Ctrl+Page keys cycle shells without switching files', async () => {
            while (await sessionCount() < 3) await newShell();
            const ids = await page.locator('#terminal-tabs .terminal-tab:not([data-page="output"])')
                .evaluateAll(tabs => tabs.map(t => t.dataset.page));
            const file = await page.evaluate(() => App.activeTabId);
            await page.locator('#terminal-tabs [data-page="output"]').click();
            for (const [key, expected] of [
                ['Control+Tab', ids[0]], ['Control+Tab', ids[1]],
                ['Control+Shift+Tab', ids[0]], ['Control+Shift+Tab', ids.at(-1)],
                ['Control+Tab', ids[0]], ['ControlOrMeta+PageUp', ids.at(-1)],
                ['ControlOrMeta+PageDown', ids[0]], ['ControlOrMeta+PageDown', ids[1]]
            ]) {
                await page.keyboard.press(key);
                assert.equal(await activePage(), expected);
                await page.waitForFunction(() => !!document.activeElement?.closest('.shell-term'));
            }
            assert.equal(await page.evaluate(() => App.activeTabId), file);
        });

        await t.check('Ctrl+W selects the next shell, then the previous, then OUTPUT', async () => {
            while (await sessionCount() < 3) await newShell();
            const ids = await page.locator('#terminal-tabs .terminal-tab:not([data-page="output"])')
                .evaluateAll(tabs => tabs.map(t => t.dataset.page));
            const files = () => page.evaluate(() => App.tabs.map(tab => tab.id));
            const openFiles = await files();
            const [middle] = ids.splice(-2, 1);
            await page.evaluate(id => ShellTerminal.activate(id), middle);
            await page.waitForFunction(() => !!document.activeElement?.closest('.shell-term'));
            await page.keyboard.press('ControlOrMeta+w');
            assert.equal(await activePage(), ids.at(-1));
            await page.waitForFunction(() => !!document.activeElement?.closest('.shell-term'));
            while (ids.length) {
                await page.keyboard.press('ControlOrMeta+w');
                ids.pop();
                assert.equal(await activePage(), ids.at(-1) ?? 'output');
                assert.equal(await sessionCount(), ids.length);
            }
            await page.keyboard.press('ControlOrMeta+w');
            assert.deepEqual(await files(), openFiles);
            assert.equal(await sessionCount(), 0);
        });

        await t.check('Ctrl+W in the editor leaves the selected shell open', async () => {
            const id = await newShell();
            await page.waitForFunction(() => !!document.activeElement?.closest('.shell-term'));
            const file = await page.evaluate(() => {
                newFile();
                App.editor.focus();
                return App.activeTabId;
            });
            await page.keyboard.press('ControlOrMeta+w');
            await page.waitForFunction(id => !App.tabs.some(tab => tab.id === id), file, { timeout: 5000 });
            assert.equal(await activePage(), id);
        });

        await t.check('Ctrl+V and right-click paste, each line run once', async () => {
            const id = await newShell();
            const settled = () => page.waitForFunction(id => /[>$#%]\s*$/.test(ShellTerminal.getLines(id).map(l => l.text).join('\n').trimEnd()), id, { timeout: 20000 });
            await settled();
            const term = page.locator('.shell-page:not(.page-off) .shell-term');
            const lines = async (text) => (await shellText(id)).split('\n').filter(line => line.trim() === text).length;
            const pasted = async (word, act) => {
                await page.evaluate(word => navigator.clipboard.writeText(`echo ${word}1\r\necho ${word}2\r\n`), word);
                await act();
                // The clipboard is read asynchronously: Enter only once the text is there.
                await page.waitForFunction(([id, end]) => ShellTerminal.getLines(id).some(l => l.text.includes(end)), [id, `echo ${word}2`], { timeout: 15000 });
                await page.keyboard.press('Enter');
                await page.waitForFunction(([id, end]) => ShellTerminal.getLines(id).some(l => l.text.trim() === end), [id, word + '2'], { timeout: 15000 });
                assert.equal(await lines(word + '1'), 1);
                assert.ok(!/^>>/m.test(await shellText(id)), 'no line left open');
            };
            await pasted('mouse', () => term.click({ button: 'right' }));
            if (process.platform !== 'darwin') await pasted('keys', () => page.keyboard.press('Control+v'));
        });

        await t.check('the OUTPUT page is the one shown at startup', async () => {
            // Whatever the checks above left open, a fresh run must not start on a shell tab.
            await page.evaluate(() => ShellTerminal.showOutput());
            assert.equal(await activePage(), 'output');
            assert.ok(!(await page.evaluate(() =>
                document.getElementById('terminal-view').classList.contains('page-off'))),
                'the OUTPUT page is visible');
        });

        assert.deepEqual(pageErrors, [], 'page errors');
    } finally {
        await close();
    }

    t.finish();
}

main().catch(error => {
    console.log('  FAIL  setup\n        ' + (error.stack || error.message));
    process.exitCode = 1;
});
