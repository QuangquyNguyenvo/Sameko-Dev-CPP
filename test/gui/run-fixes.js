#!/usr/bin/env node
'use strict';

/*
 * GUI checks for run and judging fixes, in one launch on a throwaway profile:
 * the Output card's verdict (RE on a crash, the tab's compare mode), end of input (EOF)
 * for `while (cin >> x)`, stress TLE suspects, builds held while a file changed on disk
 * waits for Reload, and unsaved work kept while the restore prompt waits.
 *
 *   node test/gui/run-fixes.js     (part of npm test / test:gui)
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const { launchOptions } = require('../helpers/app');

const ROOT = path.resolve(__dirname, '..', '..');
const profile = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-fix-')));
let app;
let failed = 0;
let passed = 0;

async function check(name, test) {
    try {
        await test();
        passed++;
        console.log('  PASS  ' + name);
    } catch (error) {
        failed++;
        console.log('  FAIL  ' + name + '\n        ' + error.message);
    }
}

async function main() {
    console.log('Sameko run-fix GUI tests');
    const pageErrors = [];
    app = await _electron.launch(launchOptions(profile));
    let page;
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline && !page) {
        page = app.windows().find(w => w.url().includes('index.html'));
        if (!page) await new Promise(r => setTimeout(r, 100));
    }
    assert.ok(page, 'main window opened');
    page.on('pageerror', e => pageErrors.push(e.message));
    await page.waitForFunction(() => typeof App !== 'undefined' && App.ready, null, { timeout: 60000 });
    // A wide terminal below: in a new install's column the lines these checks read would wrap.
    await page.evaluate(() => Dock.apply(DockModel.fromLegacy({ terminalDocked: true })));
    await page.evaluate(async () => { await ensureMonaco(); if (!App.tabs.length) newFile(); });

    const terminal = () => page.evaluate(() => TerminalManager.getLines().map(l => l.text).join('\n'));
    // The last output can reach the terminal just after the run is marked finished.
    const terminalWith = async (pattern) => {
        await page.waitForFunction(({ source, flags }) => new RegExp(source, flags).test(TerminalManager.getLines().map(l => l.text).join('\n')),
            { source: pattern.source, flags: pattern.flags }, { timeout: 5000 }).catch(() => {});
        return terminal();
    };
    // A new untitled tab with this code, Input and Expected filled, then Build & Run to the end.
    // Waits for the run to start (App.runSeq moves on), not for App.isRunning: a short program
    // can end before a poll ever sees it running.
    const runCode = async (code, input = '', expected = '') => {
        const seq = await page.evaluate(() => App.runSeq || 0);
        await page.evaluate(({ code, input, expected }) => {
            if (App.isSplit) closeSplit();
            newFile();
            setTabText(App.tabs.find(t => t.id === App.activeTabId), code);
            document.getElementById('input-area').value = input;
            document.getElementById('expected-area').value = expected;
            clearTerm();
            ACTION_HANDLERS.buildRun();
        }, { code, input, expected });
        await page.waitForFunction(s => (App.runSeq || 0) > s, seq, { timeout: 60000 });
    };
    const waitDone = () => page.waitForFunction(() => !App.isRunning && !isBuilding, null, { timeout: 30000 });
    const verdict = () => page.evaluate(() => document.getElementById('output-verdict').textContent.trim());

    await check('Stop after a flood keeps the captured text and defers offscreen layout (#105)', async () => {
        await page.evaluate(() => Dock.show('io'));
        await runCode('#include <cstdio>\nint main() { for (;;) puts("A"); }');
        try {
            await page.waitForFunction(() => currentRun?.text.length >= 512 * 1024);
            await page.locator('#btn-stop').click();
            await page.waitForFunction(() => App.outputByTab[App.activeTabId]?.state === 'stopped');
            const result = await page.evaluate(() => {
                const el = document.getElementById('output-area');
                const captured = currentRun.text.replace(/\r\n/g, '\n');
                el.scrollTop = el.scrollHeight;
                return {
                    intact: el.textContent === captured,
                    lazy: getComputedStyle(el.firstElementChild).contentVisibility === 'auto',
                    bounded: [...el.children].every(block => block.textContent.length <= 8192),
                    stopped: !App.isRunning
                };
            });
            assert.deepEqual(result, { intact: true, lazy: true, bounded: true, stopped: true });
            await page.waitForFunction(() => {
                const el = document.getElementById('output-area');
                return Math.abs(el.scrollHeight - el.scrollTop - el.clientHeight) <= 2;
            }, null, { timeout: 3000 });
        } finally {
            await page.evaluate(() => App.isRunning && stop());
        }
    });

    await check('large Output and Stderr preserve Unicode, literal markup and selection across blocks', async () => {
        const intact = await page.evaluate(() => {
            const raw = 'A'.repeat(8191) + '😀<b>\r\n' + 'B\rC\r\n'.repeat(15000) + 'end';
            const text = raw.replace(/\r\n/g, '\n');
            renderOutputPanel({ text: runOutputText({ text: raw }), stderr: runStderrText({ stderr: raw }), state: 'done' });
            const el = document.getElementById('output-area');
            const range = document.createRange();
            range.setStart(el.firstChild.firstChild.firstChild, 8189);
            range.setEnd(el.children[1].firstChild.firstChild, 5);
            const selection = getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            const selected = selection.toString();
            selection.removeAllRanges();
            const ok = selected === 'AA😀<b>' && el.textContent === text
                && document.getElementById('stderr-area').textContent === text && !el.querySelector('b');
            renderOutputPanel({ text: 'short', state: 'done' });
            return ok && !el.childElementCount && !document.getElementById('stderr-area').textContent;
        });
        assert.ok(intact);
    });

    await check('scrolling through unmeasured output keeps the scrollbar and block boundaries stable', async () => {
        const result = await page.evaluate(async () => {
            const el = document.getElementById('output-area');
            const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
            // Both wrapped lines and dense blocks taller than the browser's scroll budget.
            const text = ('A'.repeat(8192) + 'B\n'.repeat(4096)).repeat(256) + 'last';
            renderOutputPanel({ text, state: 'done' });
            await frame();
            await frame();
            const height = el.scrollHeight;
            const dense = el.children[1];
            const boundary = dense.getBoundingClientRect().bottom - el.getBoundingClientRect().top + el.scrollTop;
            const drift = [];
            async function scrollToTarget(target) {
                el.scrollTop = target;
                const top = el.scrollTop;
                await frame();
                await frame();
                await frame();
                return [el.scrollHeight, el.scrollTop - top];
            }
            for (const target of [height * 0.6, height * 0.2, boundary - el.clientHeight / 2]) {
                drift.push(await scrollToTarget(target));
            }
            const gap = dense.firstChild.getBoundingClientRect().bottom - dense.getBoundingClientRect().bottom;
            drift.push(await scrollToTarget(height));
            const bottom = el.scrollHeight - el.scrollTop - el.clientHeight;
            renderOutputPanel({ text: 'A'.repeat(1024 * 1024), state: 'stopped' });
            const wrappedHeight = el.scrollHeight;
            const wrapped = await scrollToTarget(wrappedHeight / 2);
            renderOutputPanel(null);
            return { height, drift, gap, bottom, wrappedHeight, wrapped };
        });
        assert.deepEqual(result.drift, Array(4).fill([result.height, 0]));
        assert.deepEqual(result.wrapped, [result.wrappedHeight, 0]);
        assert.ok(Math.abs(result.gap) <= 2, 'last line reaches the block boundary');
        assert.ok(Math.abs(result.bottom) <= 2, 'the end remains reachable');
    });

    await check('a reply to typed input reaches the terminal at once, with no batching delay', async () => {
        await runCode('#include <iostream>\n#include <string>\nint main() { std::string s; while (std::getline(std::cin, s)) std::cout << "E" << s << "\\n"; }\n');
        try {
            const times = await page.evaluate(async () => {
                const orig = TerminalManager.writeProgram;
                let waiting = null;
                TerminalManager.writeProgram = function (data, ...rest) {
                    // Unbuffered output: "E" and the rest can come one after the other.
                    if (waiting && (waiting.got += data).includes(waiting.text)) { waiting.done(performance.now()); waiting = null; }
                    return orig.call(this, data, ...rest);
                };
                const times = [];
                try {
                    for (let i = 0; i < 12; i++) {
                        const t0 = performance.now();
                        const t1 = await new Promise((done, fail) => {
                            waiting = { text: 'Eping' + i, got: '', done };
                            setTimeout(() => fail(new Error('no reply to ping' + i)), 5000);
                            window.electronAPI.sendInput('ping' + i);
                        });
                        times.push(t1 - t0);
                        await new Promise(r => setTimeout(r, 40));
                    }
                } finally {
                    TerminalManager.writeProgram = orig;
                }
                return times.sort((a, b) => a - b);
            });
            // A 30 ms flush timer used to hold every reply 30-47 ms.
            const median = times[times.length >> 1];
            assert.ok(median < 20, `median reply took ${median.toFixed(1)} ms`);
        } finally {
            await page.evaluate(() => App.isRunning && stop());
        }
    });

    await check('a few MB of output arrive complete and in order, and do not stretch the run time', async () => {
        await page.evaluate(() => {
            const orig = window.showRunStats;
            window.testRunTime = null;
            window.showRunStats = function (timeStr) {
                window.showRunStats = orig;
                window.testRunTime = timeStr;
                return orig.apply(this, arguments);
            };
        });
        await runCode('#include <cstdio>\n#include <string>\nint main() { std::string s; char b[16]; for (int i = 0; i < 400000; ++i) { snprintf(b, sizeof b, "%09d\\n", i); s += b; } fwrite(s.data(), 1, s.size(), stdout); }\n');
        await waitDone();
        const result = await page.evaluate(() => {
            const lines = runOutputText(currentRun).split('\n');
            const inOrder = lines.length === 400001 && lines.slice(0, 400000).every((line, i) => line === String(i).padStart(9, '0'));
            const time = window.testRunTime || '';
            const ms = time.endsWith('ms') ? parseFloat(time) : parseFloat(time) * 1000;
            delete window.testRunTime;
            return { inOrder, time, ms };
        });
        assert.ok(result.inOrder, 'every line captured, in order');
        assert.match(await terminalWith(/000399999/), /000399999/, 'the terminal shows the last line');
        // The old fixed 1 MB/s budget blocked this program in write() for 4-5 s, and its Time showed it.
        assert.ok(result.ms < 3000, `Time ${result.time}`);
    });

    await check('Output card: a crash after the right output is RE, not AC', async () => {
        await runCode('#include <cstdio>\nint main() { printf("42\\n"); return 1; }\n', '', '42');
        await waitDone();
        await page.waitForTimeout(300);
        assert.equal(await verdict(), 'RE');
        await runCode('#include <cstdio>\nint main() { printf("42\\n"); return 0; }\n', '', '42');
        await waitDone();
        await page.waitForTimeout(300);
        assert.equal(await verdict(), 'AC');
    });

    await check('Output card judges like TESTS: words by default, YES = yes with Ignore case', async () => {
        await runCode('#include <cstdio>\nint main() { printf("1\\n2\\n"); }\n', '', '1 2');
        await waitDone();
        await page.waitForTimeout(300);
        assert.equal(await verdict(), 'AC', 'same words split differently');
        const before = await page.evaluate(() => App.settings.execution.compareMode);
        await page.evaluate(() => { App.settings.execution.compareMode = 'nocase'; });
        try {
            await runCode('#include <cstdio>\nint main() { printf("yes\\n"); }\n', '', 'YES');
            await waitDone();
            await page.waitForTimeout(300);
            assert.equal(await verdict(), 'AC', 'ignore case');
        } finally {
            await page.evaluate(m => { App.settings.execution.compareMode = m; }, before);
        }
        await runCode('#include <cstdio>\nint main() { printf("yes\\n"); }\n', '', 'YES');
        await waitDone();
        await page.waitForTimeout(300);
        assert.match(await verdict(), /^WA/, 'case counts in Words mode');
    });

    const SUM = '#include <iostream>\nint main() { long long x, s = 0; while (std::cin >> x) s += x; std::cout << "sum " << s << "\\n"; }\n';

    await check('Ctrl+C copies the xterm selection, then interrupts an unselected Output', async () => {
        await runCode('#include <cstdio>\nint main() { puts("COPY_MARKER"); fflush(stdout); getchar(); }');
        try {
            const row = page.locator('#terminal .xterm-rows > div').filter({ hasText: 'COPY_MARKER' }).first();
            const box = await row.boundingBox({ timeout: 10000 });
            // Keep the user's clipboard untouched.
            await page.evaluate(() => {
                Object.defineProperty(navigator, 'clipboard', {
                    configurable: true, value: { writeText: async text => { window.testCopy = text; } }
                });
            });
            const y = box.y + box.height / 2;
            await page.mouse.move(box.x + 1, y);
            await page.mouse.down();
            await page.mouse.move(box.x + 160, y, { steps: 5 });
            await page.mouse.up();
            await page.keyboard.press('Control+c');
            assert.equal(await page.evaluate(() => window.testCopy?.trim()), 'COPY_MARKER');
            assert.ok(await page.evaluate(() => App.isRunning));
            await page.mouse.click(box.x + 180, y);
            await page.keyboard.press('Control+c');
            await page.waitForFunction(() => !App.isRunning && currentRun.finished, null, { timeout: 3000 });
            assert.match(await terminalWith(/\^C/), /\^C/);
        } finally {
            await page.evaluate(() => {
                delete navigator.clipboard;
                delete window.testCopy;
                if (App.isRunning) return stop();
            });
        }
    });

    await check('Input box sent, program still waiting: a hint names Ctrl+D, which then ends the input', async () => {
        await runCode(SUM, '1 2 3\n4');
        await page.waitForFunction(() => TerminalManager.getLines().some(l => /waiting for more input/.test(l.text)), null, { timeout: 10000 });
        assert.ok(await page.evaluate(() => App.isRunning), 'stdin stays open, so a short Input box still shows as waiting');
        await page.press('#terminal-in', 'Control+d');
        await waitDone();
        assert.match(await terminalWith(/^sum 10$/m), /^sum 10$/m);
    });

    await check('no waiting hint for a program that ends on its own', async () => {
        await runCode('#include <iostream>\nint main() { int a; std::cin >> a; std::cout << a + 1 << "\\n"; }\n', '41');
        await waitDone();
        await page.waitForTimeout(2500);
        const t = await terminal();
        assert.match(t, /^42$/m);
        assert.doesNotMatch(t, /waiting for more input/);
    });

    await check('end of input: Ctrl+D in the terminal sends what is typed, then EOF', async () => {
        await runCode(SUM);
        await page.waitForFunction(() => App.isRunning, null, { timeout: 30000 });   // it waits for input
        await page.fill('#terminal-in', '5 6');
        await page.press('#terminal-in', 'Control+d');
        await waitDone().catch(async () => {
            const s = await page.evaluate(() => ({ running: App.isRunning, focus: document.activeElement && document.activeElement.id,
                box: document.getElementById('terminal-in').value, last: TerminalManager.getLines().map(l => l.text).slice(-5) }));
            throw new Error('still running after Ctrl+D: ' + JSON.stringify(s));
        });
        const t = await terminal();
        assert.match(await terminalWith(/\^D \(EOF\)/), /\^D \(EOF\)/, t);
        assert.match(await terminalWith(/^sum 11$/m), /^sum 11$/m);
    });

    await check('closing another file leaves a running program alone; closing its own tab asks first', async () => {
        await runCode(SUM);
        await page.waitForFunction(() => App.isRunning, null, { timeout: 30000 });   // it waits for input
        const runTab = await page.evaluate(() => App.activeTabId);
        const other = await page.evaluate(() => { newFile(); getActiveEditor().focus(); return App.activeTabId; });
        await page.keyboard.press('ControlOrMeta+w');
        await page.waitForFunction(id => !App.tabs.some(t => t.id === id), other, { timeout: 5000 });
        assert.equal(await page.isVisible('#confirm-dialog-cancel'), false, 'no question about a program of another file');
        assert.equal(await page.evaluate(() => App.isRunning), true, 'the program still runs');
        await page.evaluate(id => { setActive(id); getActiveEditor().focus(); }, runTab);
        await page.keyboard.press('ControlOrMeta+w');
        await page.waitForSelector('#confirm-dialog-cancel', { state: 'visible', timeout: 5000 });
        await page.click('#confirm-dialog-cancel');
        await page.fill('#terminal-in', '7 8');
        await page.press('#terminal-in', 'Control+d');
        await waitDone();
        assert.match(await terminalWith(/^sum 15$/m), /^sum 15$/m);
    });

    await check('stress test: every TLE of a crowded round is checked alone, not only the lowest', async () => {
        const r = await page.evaluate(async () => {
            const saved = { runStressTest, runStressSolution, paintStressSoon, parallel: App.settings.execution.parallelTests };
            Object.defineProperty(navigator, 'hardwareConcurrency', { configurable: true, get: () => 8 });
            App.settings.execution.parallelTests = true;
            // Tests 1 and 2 both look like TLE in the crowd; alone, 1 passes and 2 is still TLE.
            runStressTest = async (i) => (i <= 2
                ? { fail: { kind: 'fail', verdict: 'TLE', seed: i, testNo: i, input: 'in' + i, expected: '' } }
                : {});
            runStressSolution = async (exes, input) => (input === 'in2'
                ? { verdict: 'TLE', sol: { executionTime: 3000 } }
                : { verdict: 'AC', sol: {} });
            paintStressSoon = () => {};
            try {
                return await runStressTests({ total: 2, done: 0, startedAt: Date.now(), seconds: 60 }, { exes: {} });
            } finally {
                runStressTest = saved.runStressTest;
                runStressSolution = saved.runStressSolution;
                paintStressSoon = saved.paintStressSoon;
                App.settings.execution.parallelTests = saved.parallel;
                delete navigator.hardwareConcurrency;
            }
        });
        assert.equal(r.kind, 'fail');
        assert.equal(r.verdict, 'TLE');
        assert.equal(r.testNo, 2);
    });

    await check('a file changed on disk is not overwritten by a build while Reload is unanswered', async () => {
        const file = path.join(profile, 'changed.cpp');
        fs.writeFileSync(file, 'int main() { return 0; }\n');
        await page.evaluate(async f => { if (App.isSplit) closeSplit(); await openFileFromPath(f); }, file);
        await page.waitForTimeout(500);
        // Edited in the app, then changed by another editor: the Reload prompt is up.
        await page.evaluate(() => {
            const tab = App.tabs.find(t => t.id === App.activeTabId);
            setTabText(tab, 'int main() { return 1; }\n');
        });
        fs.writeFileSync(file, '// from another editor\nint main() { return 2; }\n');
        await page.evaluate(f => handleExternalFileChange(f), file);
        await page.evaluate(() => { clearTerm(); return buildActiveTab({ runAfter: false }); });
        assert.match(await terminal(), /changed outside the app/);
        assert.match(fs.readFileSync(file, 'utf8'), /from another editor/, 'the disk copy is kept');
        await page.evaluate(f => dismissReloadNotification(f), file);
    });

    await check('an unanswered Reload prompt reloads a file with no unsaved edits, so a build keeps the new text', async () => {
        const plain = path.join(profile, 'outside.cpp');
        const edited = path.join(profile, 'edited.cpp');
        fs.writeFileSync(plain, 'int main() { return 0; }\n');
        fs.writeFileSync(edited, 'int main() { return 0; }\n');
        await page.evaluate(async ([a, b]) => {
            if (App.isSplit) closeSplit();
            reloadPromptMs = 800;
            await openFileFromPath(b);
            setTabText(App.tabs.find(t => t.id === App.activeTabId), 'int main() { return 1; }\n');   // unsaved
            await openFileFromPath(a);
        }, [plain, edited]);
        // Changed by git, another editor or an AI agent; nobody answers the prompts.
        fs.writeFileSync(plain, '// from outside\nint main() { return 2; }\n');
        fs.writeFileSync(edited, '// from outside\nint main() { return 3; }\n');
        await page.evaluate(files => files.forEach(f => handleExternalFileChange(f)), [plain, edited]);
        await page.waitForFunction(() => !document.querySelector('.reload-notification'), null, { timeout: 10000 });
        const texts = await page.evaluate(([a, b]) => [a, b].map(f => tabForPath(f).model.getValue()), [plain, edited]);
        assert.deepEqual(texts, ['// from outside\nint main() { return 2; }\n', 'int main() { return 1; }\n'], 'unsaved edits are kept');
        await page.evaluate(() => buildActiveTab({ runAfter: false }));
        assert.match(fs.readFileSync(plain, 'utf8'), /from outside/, 'the build kept the new text');
        await page.evaluate(() => { reloadPromptMs = 30000; });
    });

    await check('unsaved work of the last session is kept while its restore prompt waits', async () => {
        const file = path.join(profile, 'kept.cpp');
        fs.writeFileSync(file, 'int main() {}\n');
        const saved = await page.evaluate(async f => {
            sessionRestorePending = true;
            pendingStoredSession = { tabs: [{ id: 'old-1', name: 'kept.cpp', path: f, content: '// UNSAVED\nint main() {}\n', original: '', modified: true }] };
            try {
                await openFileFromPath(f);   // the same file opened again, clean
                saveSession(true);
                return await window.electronAPI.stateRead('session');
            } finally {
                sessionRestorePending = false;
                pendingStoredSession = null;
            }
        }, file);
        const entries = (saved && saved.tabs || []).filter(t => t.path && path.resolve(t.path) === path.resolve(file));
        assert.ok(entries.some(t => t.modified && /UNSAVED/.test(t.content || '')), 'the unsaved text is still in the checkpoint');
    });

    await check('Reduce Motion stops animations, the cursor animations and the background video (#99)', async () => {
        const state = await page.evaluate(() => {
            const read = () => {
                const probe = document.createElement('div');
                probe.style.transition = 'opacity 300ms';
                document.body.appendChild(probe);
                const t = getComputedStyle(probe).transitionDuration;
                probe.remove();
                return { attr: document.documentElement.hasAttribute('data-reduce-motion'), t,
                    reduced: prefersReducedMotion(), video: ThemeManager._isBackgroundAnimated(),
                    caret: cursorOptions().cursorSmoothCaretAnimation };
            };
            const prev = { ...App.settings.appearance }, ed = App.settings.editor.cursorSmoothCaret;
            App.settings.editor.cursorSmoothCaret = true;
            App.settings.appearance.performanceMode = false;
            App.settings.appearance.reduceMotion = false;
            applyTheme(App.settings.appearance.theme);
            const off = read();
            App.settings.appearance.reduceMotion = true;
            applyTheme(App.settings.appearance.theme);
            const on = read();
            Object.assign(App.settings.appearance, prev);
            App.settings.editor.cursorSmoothCaret = ed;
            applyTheme(App.settings.appearance.theme);
            return { off, on };
        });
        assert.deepEqual(state.off, { attr: false, t: '0.3s', reduced: false, video: true, caret: 'on' });
        assert.equal(state.on.attr, true);
        assert.equal(state.on.reduced, true);
        assert.equal(state.on.video, false);
        assert.equal(state.on.caret, 'off');
        assert.ok(parseFloat(state.on.t) < 0.001, 'transitions are cut: ' + state.on.t);
    });

    assert.deepEqual(pageErrors, [], 'page errors');
}

main()
    .catch(error => { failed++; console.log('  FAIL  setup\n        ' + (error.stack || error.message)); })
    .finally(async () => {
        try { if (app) await app.close(); } catch (_) { }
        console.log(`\n${passed} passed, ${failed} failed`);
        if (!failed) { try { fs.rmSync(profile, { recursive: true, force: true }); } catch (_) { } }
        else console.log('Profile kept: ' + profile);
        process.exit(failed ? 1 : 0);
    });
