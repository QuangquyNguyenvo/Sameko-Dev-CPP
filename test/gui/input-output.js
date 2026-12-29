#!/usr/bin/env node
'use strict';

/*
 * The Input, Expected and Output boxes in the real app, against a small model of what they must
 * show: random orders of running, picking, typing, deleting and switching tabs, and random
 * sessions closed and restored. Then the single cases that need a real program or a real key.
 *   node test/gui/input-output.js [seed]
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchApp, checker } = require('../helpers/app');

const SEED = Number(process.argv[2]) || 20261229;
const SLOW = `#include <chrono>
#include <iostream>
#include <thread>
int main() { int x; std::cin >> x; std::this_thread::sleep_for(std::chrono::milliseconds(700)); std::cerr << "dbg\\n"; std::cout << x << std::endl; }
`;

/** In the page: seeded random numbers, and what the boxes show. */
const HELPERS = `
    window.rng = seed => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    window.boxes = () => ({ input: document.getElementById('input-area').value, expected: document.getElementById('expected-area').value });
    window.type = (id, text) => { const box = document.getElementById(id); box.value = text; box.dispatchEvent(new Event('input', { bubbles: true })); };
    window.diffShown = () => document.getElementById('expected-diff').style.display === 'block';
`;

async function main() {
    const t = checker();
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-io-')));
    const file = (name, text = 'int main() {}\n') => { const p = path.join(dir, name); fs.writeFileSync(p, text); return p; };
    const { page, pageErrors, close } = await launchApp({ settings: { appearance: { language: 'en' } } });
    page.setDefaultTimeout(30000);
    await page.evaluate(HELPERS);

    try {
        const [x, y] = [file('x.cpp'), file('y.cpp')];
        await t.check('any order of running, picking, typing, deleting and switching tabs', async () => {
            const steps = await page.evaluate(async ({ x, y, seed }) => {
                const random = rng(seed);
                const pick = n => Math.floor(random() * n);
                const realConfirm = showConfirmDialog;
                window.showConfirmDialog = async () => true;
                await openFileFromPath(y);
                await openFileFromPath(x);
                const [X, Y] = [x, y].map(p => App.tabs.find(tab => tab.path === p));
                let count = 0;
                for (let round = 0; round < 400; round++) {
                    const trace = [];
                    const fail = what => { throw new Error(`round ${round}: ${what}\n  ${trace.join(' > ')}`); };
                    // The model: the tests, the picked one, the user's own boxes, the run going on.
                    let tests = Array.from({ length: 1 + pick(3) }, (_, i) => ({ input: `in${i}`, output: String(1 + pick(3)) }));
                    let picked = null;
                    let own = { input: '', expected: '' };
                    let run = null;
                    let onX = true;
                    if (getPreferredTabId() !== X.id) setActive(X.id);
                    ccProblem = { name: 'P', tests: tests.map(test => ({ ...test })), checker: ['', 'nocase', 'lines'][pick(3)] };
                    const live = new Map(tests.map((test, i) => [test, ccProblem.tests[i]]));
                    ccTestIndex = -1;
                    batchTestResults = [];
                    ownInputByTab.clear();
                    type('input-area', '');
                    type('expected-area', '');
                    delete App.outputByTab[X.id];

                    for (let step = 0; step < 14; step++) {
                        const kinds = ['pick', 'none', 'tab', 'type', 'delete', run ? 'end' : 'run', run ? 'end' : 'run'];
                        const kind = kinds[pick(kinds.length)];
                        if (kind === 'tab') {
                            onX = !onX;
                            trace.push(onX ? 'to X' : 'to Y');
                            setActive(onX ? X.id : Y.id);
                        } else if (kind === 'end') {
                            const out = String(1 + pick(3));
                            trace.push('ends with ' + out);
                            currentRun.text = out + '\r\n';
                            compareOutput(currentRun);
                            const answer = run.test ? run.test.output : picked ? '' : own.expected;
                            const verdict = answer.trim() ? (answer.trim() === out ? 'ac' : 'wa') : undefined;
                            const got = App.outputByTab[X.id].verdict;
                            if (got !== verdict) fail(`the card says ${got}, not ${verdict}`);
                            if (onX) {
                                const at = tests.indexOf(run.test);
                                const row = batchTestResults.find(r => r.testIndex === at);
                                if (at >= 0 && row?.status !== (verdict || 'ran').toUpperCase()) fail(`row ${at} says ${row?.status}, not ${verdict}`);
                                if (at < 0 && run.before !== JSON.stringify(batchTestResults) && run.rows === batchTestResults) fail('a run without a test wrote a verdict');
                                if (run.test !== picked && diffShown() && run.rows === batchTestResults && !batchTestResults.some(r => r.testIndex === tests.indexOf(picked))) fail('the diff of another test is shown');
                                if (run.test === picked && verdict && !diffShown()) fail('the diff is not shown');
                                if (verdict === 'ac' && run.test === picked && document.querySelector('#expected-diff .mismatch-compact')) fail('accepted, but a line is red');
                            }
                            run = null;
                        } else if (!onX) {
                            continue;
                        } else if (kind === 'pick' && tests.length) {
                            picked = tests[pick(tests.length)];
                            trace.push('pick ' + tests.indexOf(picked));
                            switchTestCase(tests.indexOf(picked));
                        } else if (kind === 'none' && picked) {
                            picked = null;
                            trace.push('none');
                            unselectTestCase();
                        } else if (kind === 'type') {
                            const text = String(1 + pick(3));
                            const side = pick(2) ? 'input' : 'expected';
                            trace.push(`type ${side} ${text}`);
                            type(side + '-area', text);
                            if (picked) picked[side === 'input' ? 'input' : 'output'] = text; else own[side] = text;
                        } else if (kind === 'delete' && tests.length) {
                            const at = pick(tests.length);
                            const gone = tests[at];
                            trace.push('delete ' + at);
                            await deleteTestCaseByIndex(at);
                            tests.splice(at, 1);
                            if (picked === gone) picked = tests[Math.min(at, tests.length - 1)] || null;
                        } else if (kind === 'run') {
                            trace.push('run');
                            beginRunCapture(X.id, 'r', undefined, runTarget(X, false));
                            run = { test: picked, rows: batchTestResults, before: JSON.stringify(batchTestResults) };
                        }
                        count++;
                        if (!onX) continue;
                        const want = picked ? { input: picked.input, expected: picked.output } : own;
                        if (JSON.stringify(boxes()) !== JSON.stringify(want)) fail(`boxes ${JSON.stringify(boxes())}, not ${JSON.stringify(want)}`);
                        if (ccProblem.tests.length !== tests.length || tests.some((test, i) => ccProblem.tests[i] !== live.get(test)
                            || ccProblem.tests[i].input !== test.input || ccProblem.tests[i].output !== test.output)) fail('the tests differ');
                    }
                }
                currentRun = null;
                window.showConfirmDialog = realConfirm;
                return count;
            }, { x, y, seed: SEED });
            assert.ok(steps > 3000, String(steps));
        });

        await t.check('a verdict only where the output can be compared', async () => {
            const got = await page.evaluate(x => {
                const X = App.tabs.find(tab => tab.path === x);
                setActive(X.id);
                const rows = [];
                const problems = {
                    words: {}, checker: { checker: 'file:C:/x/checker.cpp' }, interactor: { interactor: 'C:/x/play.cpp' },
                    files: { fileIO: { input: '', output: 'BAI.OUT' } }, disk: { disk: true },
                };
                for (const [name, { disk, ...extra }] of Object.entries(problems)) for (const right of [true, false]) for (const exitCode of [0, 3]) {
                    ccProblem = { name, tests: [{ input: '1', output: disk ? '' : '7', ...(disk ? { outputPath: 'C:/x/7.out' } : {}) }], ...extra };
                    batchTestResults = [];
                    ccTestIndex = 0;
                    beginRunCapture(X.id, 'r', undefined, runTarget(X, false));
                    Object.assign(currentRun, { text: right ? '7' : '8', exitCode });
                    compareOutput(currentRun);
                    rows.push(`${name} ${right ? 'right' : 'wrong'}${exitCode ? ' crash' : ''}: ${App.outputByTab[X.id].verdict || '-'} ${batchTestResults[0].status}${diffShown() ? ' diff' : ''}`);
                }
                currentRun = null;
                return rows;
            }, x);
            const judged = name => [`${name} right: ac AC diff`, `${name} right crash: re RE diff`];
            const not = (name, which) => [`${name} ${which}: - RAN`, `${name} ${which} crash: - RE`];
            assert.deepEqual(got, [
                ...judged('words'), 'words wrong: wa WA diff', 'words wrong crash: re RE diff',
                ...judged('checker'), ...not('checker', 'wrong'), ...not('interactor', 'right'), ...not('interactor', 'wrong'),
                ...judged('files'), ...not('files', 'wrong'), ...not('disk', 'right'), ...not('disk', 'wrong'),
            ]);
        });

        await t.check('the lines drawn red are the lines that are wrong', async () => {
            const wrong = await page.evaluate(() => {
                const red = (checkerMode, expected, actual) => {
                    const accepted = outputMatchesExpected({ checker: checkerMode }, actual, expected);
                    return [accepted, judgedDiff({ checker: checkerMode }, expected, actual, accepted).mismatchCount];
                };
                const many = Array.from({ length: 300 }, (_, i) => `YES ${i}`).join('\n');
                return [
                    red('nocase', many + '\n5', many.toLowerCase() + '\n6'), red('nocase', many, many.toLowerCase()), red('tokens', '1 2 3', '1\n2\n3'),
                    red('tokens', '0.5\n1', '0.5000001\n2'), red('lines', 'a b', 'a  b'), red('lines', 'a\nb', 'a \r\nb\r\n'), red('tokens', 'a\nb', 'a'),
                ];
            });
            assert.deepEqual(wrong, [[false, 1], [true, 0], [true, 0], [false, 1], [false, 1], [true, 0], [false, 1]]);
        });

        await t.check('View All: blank first lines, large outputs and stderr', async () => {
            const got = await page.evaluate(() => {
                ccProblem = { name: 'V', tests: [{ input: '\n\nabc\n', output: '\n1' }, { input: 'x', output: 'y' }] };
                batchTestResults = [
                    { testIndex: 0, status: 'WA', output: '2', error: 'dbg', exitCode: 0 },
                    { testIndex: 1, status: 'WA', outputRef: 'r', outputHead: 'start<b>', outputLength: 54321, error: 'Test file not found' },
                ];
                App.settings.execution.expandAllTests = true;
                renderTestResults();
                const cards = [...document.querySelectorAll('.io-all-card')];
                const shown = [cards[0].querySelector('[data-io-input]').value, cards[0].querySelector('[data-io-expected]').value,
                    cards[0].querySelector('.io-all-stderr')?.textContent, cards[1].querySelector('.output')?.textContent, !!cards[1].querySelector('.io-all-stderr')];
                const area = cards[0].querySelector('[data-io-input]');
                area.value += '9';
                area.dispatchEvent(new Event('input', { bubbles: true }));
                App.settings.execution.expandAllTests = false;
                renderTestResults();
                return [...shown, ccProblem.tests[0].input];
            });
            assert.deepEqual(got, ['\n\nabc\n', '\n1', 'dbg', 'Outputstart<b>… 54,321 characters in all', false, '\n\nabc\n9']);
        });

        await t.check('typing in one box leaves the CRLF of the other', async () => {
            const test = await page.evaluate(() => {
                ccProblem = { name: 'C', tests: [{ input: 'a\r\nb\r\n', output: 'x\r\n' }] };
                ccTestIndex = -1;
                switchTestCase(0);
                type('expected-area', 'y');
                return ccProblem.tests[0];
            });
            assert.deepEqual(test, { input: 'a\r\nb\r\n', output: 'y' });
        });

        await t.check('other tests that arrive while a delete question is open are not touched', async () => {
            const left = await page.evaluate(async () => {
                const realConfirm = showConfirmDialog;
                const out = [];
                for (const ask of [deleteTestCase, () => deleteTestCaseByIndex(1), deleteAllTestCases]) for (const how of ['new', 'append', 'same']) {
                    ccProblem = { name: 'old', tests: [{ input: 'a', output: '' }, { input: 'b', output: '' }] };
                    ccTestIndex = 1;
                    window.showConfirmDialog = async () => {
                        if (how === 'new') { ccProblem = { name: 'new', tests: [{ input: 'A', output: '' }, { input: 'B', output: '' }] }; ccTestIndex = -1; }
                        if (how === 'append') { ccProblem.tests = [{ input: 'z', output: '' }, ...ccProblem.tests]; ccTestIndex = -1; }
                        return true;
                    };
                    await ask();
                    out.push(ccProblem.tests.map(test => test.input).join(''));
                }
                window.showConfirmDialog = realConfirm;
                return out;
            });
            assert.deepEqual(left, ['AB', 'za', 'a', 'AB', 'za', 'a', 'AB', 'zab', '']);
        });

        await t.check('a problem sent by itself leaves the keyboard where it is', async () => {
            await page.evaluate(() => Dock.show('io'));   // a hidden box cannot take the focus
            for (const target of ['current-tab', 'new-tab']) for (const after of ['keep-input', 'first-test']) {
                const where = await page.evaluate(async ({ target, after }) => {
                    Object.assign(App.settings.oj = App.settings.oj || {}, { importTarget: target, importMerge: 'replace', afterImport: after });
                    App.editor.focus();
                    await importReceivedProblem({ name: `Auto ${target} ${after}`, auto: true, tests: [{ input: '1', output: '2' }] });
                    await new Promise(r => setTimeout(r, 250));
                    return [App.editor.hasTextFocus(), document.activeElement?.id || document.activeElement?.className];
                }, { target, after });
                assert.equal(where[0], true, `${target}, ${after}: ${where[1]}`);
            }
        });

        await t.check('closed and restored: every text, test and box is there again, whatever happened to the files', async () => {
            const N = 8;
            const files = Array.from({ length: N }, (_, i) => file(`s${i}.cpp`, `// disk ${i}\n`));
            for (let round = 0; round < 12; round++) {
                files.forEach((p, i) => fs.writeFileSync(p, `// disk ${i}\n`));
                const { model, session } = await page.evaluate(async ({ files, seed }) => {
                    const random = rng(seed);
                    const chance = p => random() < p;
                    for (const tab of [...App.tabs]) await closeTab(tab.id, { quiet: true });
                    const model = [];
                    for (let i = 0; i < files.length; i++) {
                        const saved = chance(0.6);
                        if (saved) await openFileFromPath(files[i]); else newFile();
                        const tab = App.tabs.at(-1);
                        const m = { i, path: saved ? files[i] : null, text: null, tests: null, box: null };
                        if (chance(0.4)) { m.text = `// typed ${i}\n`; tab.model.setValue(m.text); }
                        if (chance(0.5)) { type('input-area', `own ${i}`); type('expected-area', `mine ${i}`); m.box = `own ${i}|mine ${i}`; }
                        if (chance(0.6)) {
                            m.tests = `t${i}`;
                            ccProblem = { name: 'T' + i, tests: [{ input: `t${i}`, output: 'o' }] };
                            ccTestIndex = -1;
                            if (chance(0.5)) switchTestCase(0);   // the test's text in the boxes, the own text behind it
                        }
                        m.baseline = tab.original;
                        model.push(m);
                    }
                    saveSession();
                    await new Promise(r => setTimeout(r, 150));
                    const session = await getStoredSession();
                    for (const tab of [...App.tabs]) await closeTab(tab.id, { quiet: true });
                    return { model, session };
                }, { files, seed: SEED + round });

                // Meanwhile a file is deleted, or opened again before Restore is pressed.
                const random = (() => { let s = SEED + round * 7; return () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648); })();
                const reopened = [];
                for (const m of model.filter(m => m.path)) {
                    const fate = random();
                    if (fate < 0.25) { m.gone = true; fs.rmSync(m.path); } else if (fate < 0.6) { m.open = true; reopened.push(m.path); }
                }
                const tabs = await page.evaluate(async ({ session, reopened }) => {
                    for (const p of reopened) await openFileFromPath(p);
                    if (session) await reopenSessionTabs(session, { includeUnsaved: true });
                    const list = [];
                    for (const tab of [...App.tabs]) {
                        setActive(tab.id);
                        list.push({ path: tab.path, text: tab.model.getValue().replace(/\r\n/g, '\n'), tests: ccProblem?.tests?.map(test => test.input).join() || null, box: Object.values(boxes()).join('|') });
                    }
                    return list;
                }, { session, reopened });

                for (const m of model) {
                    const say = `round ${round}, tab ${m.i} ${JSON.stringify(m)}\n${JSON.stringify(tabs)}`;
                    const text = m.text ?? (m.path ? `// disk ${m.i}\n` : null);
                    const mine = tabs.filter(tab => (m.tests && tab.tests === m.tests) || (m.text && tab.text === m.text));
                    if (m.gone && m.text === null) continue;   // the file and all it had is gone; nothing typed in it
                    if (m.text || m.tests) assert.equal(mine.length, 1, say);
                    if (m.text) assert.equal(mine[0].text, text, say);
                    if (m.tests) assert.equal(mine[0].tests, m.tests, say);
                    if (m.box && mine.length && !m.open) assert.equal(mine[0].box, m.box, say);
                    if (!m.box && mine.length) assert.equal(mine[0].box, '|', say);   // a test's text is not the user's own
                }
            }
        });

        await t.check('Reopen Closed Tab brings the tests back, in order and only for that file', async () => {
            const got = await page.evaluate(async ({ x, y }) => {
                for (const tab of [...App.tabs]) await closeTab(tab.id, { quiet: true });
                const out = [];
                for (const p of [x, y]) {
                    await openFileFromPath(p);
                    ccProblem = p === x ? { name: 'X', tests: [{ input: 'of x', output: '' }] } : null;
                    ccTestIndex = 0;
                }
                await closeTab(App.tabs.find(tab => tab.path === x).id);   // not the focused one
                await closeTab(App.tabs.find(tab => tab.path === y).id);
                for (let i = 0; i < 2; i++) { await reopenClosedTab(); out.push([App.tabs.at(-1).name, ccProblem?.tests[0].input || null]); }
                ccProblem = { name: 'new', tests: [{ input: 'newer', output: '' }] };
                await closeTab(getPreferredTabId());   // the focused one: its tests are the live ones
                await reopenClosedTab();
                out.push([App.tabs.at(-1).name, ccProblem?.tests[0].input || null]);
                return out;
            }, { x, y });
            assert.deepEqual(got, [['y.cpp', null], ['x.cpp', 'of x'], ['x.cpp', 'newer']]);
        });

        // Real programs from here.
        const slow = file('slow.cpp', SLOW);
        const status = () => page.evaluate(() => batchTestResults.map(r => `${r.testIndex}:${r.status}`).sort());

        await t.check('Build & Run is judged by the test it ran, not the one picked when it ends', async () => {
            await page.evaluate(async slow => {
                await openFileFromPath(slow);
                ccProblem = { name: 'S', tests: [{ input: '1', output: '1' }, { input: '2', output: '2' }] };
                batchTestResults = [];
                ccTestIndex = -1;
                switchTestCase(0);
                await buildRun();
            }, slow);
            await page.evaluate(() => switchTestCase(1));
            await page.waitForFunction(() => !App.isRunning && batchTestResults.length > 0);
            assert.deepEqual(await status(), ['0:AC']);
            assert.equal(await page.evaluate(() => App.outputByTab[getPreferredTabId()].verdict), 'ac');
        });

        await t.check('a test deleted while the tests run: every verdict stays with its test', async () => {
            const rows = await page.evaluate(async () => {
                const realConfirm = showConfirmDialog;
                window.showConfirmDialog = async () => true;
                ccProblem = { name: 'D', tests: [{ input: '1', output: '1' }, { input: '2', output: '99' }, { input: '3', output: '3' }] };
                const running = runAllTests();
                await new Promise(r => setTimeout(r, 300));
                await deleteTestCaseByIndex(0);
                await running;
                const all = batchTestResults.map(r => `${r.testName} ${r.status}`);
                const single = runSingleTestByIndex(1);
                await new Promise(r => setTimeout(r, 200));
                await deleteTestCaseByIndex(1);
                await single;
                window.showConfirmDialog = realConfirm;
                return { all, single: batchTestResults.map(r => `${r.testName} ${r.status}`) };
            });
            assert.deepEqual(rows, { all: ['Test 1 WA', 'Test 2 AC'], single: [] });
        });

        await t.check('tests started during a build do not cancel it, and Stop without a program does nothing', async () => {
            const log = await page.evaluate(async () => {
                const lines = [];
                const realLog = log;
                window.log = (text, ...rest) => { lines.push(String(text).trim()); return realLog(text, ...rest); };
                App.tabs.find(tab => tab.id === getPreferredTabId()).model.setValue('int main() { return 0; }\n// ' + Date.now());
                const building = buildActiveTab({ runAfter: false });
                await new Promise(r => setTimeout(r, 0));
                const busy = isBuilding;
                await runAllTests();
                await runSingleTestByIndex(0);
                const ok = await building;
                const before = lines.length;
                await stop();
                window.log = realLog;
                return { busy, warned: lines.filter(line => line === 'Build in progress...').length, failed: lines.some(line => /cancel|failed/i.test(line)), stop: lines.length - before };
            });
            assert.deepEqual(log, { busy: true, warned: 2, failed: false, stop: 0 });
        });

        await t.check('no page errors', async () => assert.deepEqual(pageErrors, []));
    } finally {
        await close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
    t.finish();
}

main().catch((err) => { console.error(err); process.exit(1); });
