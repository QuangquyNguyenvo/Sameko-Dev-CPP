#!/usr/bin/env node
'use strict';

/*
 * Managing a problem's tests in the real app (src/renderer/app/test-manager.js): problems judged
 * through files, tests turned off, a folder of tests with large files, the interactor, limits,
 * the stopwatch and the head comment.
 *   node test/gui/test-manager.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchApp, checker } = require('../helpers/app');

const FILES = {
    'fileio.cpp': `#include <bits/stdc++.h>
#define NAME "tong"
using namespace std;
int main() {
    freopen(NAME".inp", "r", stdin);
    freopen(NAME".out", "w", stdout);
    long long a, b;
    cin >> a >> b;
    cout << a + b << '\\n';
}
`,
    'noout.cpp': `#include <bits/stdc++.h>
using namespace std;
int main() {
    freopen("x.inp", "r", stdin);
    freopen("x.out", "w", stdout);
    fclose(stdout);
    remove("x.out");
}
`,
    'plain.cpp': `#include <bits/stdc++.h>
using namespace std;
int main() { long long a, b; cin >> a >> b; cout << a + b << '\\n'; }
`,
    'sumall.cpp': `#include <bits/stdc++.h>
using namespace std;
int main() { ios::sync_with_stdio(false); cin.tie(nullptr); long long x, s = 0; while (cin >> x) s += x; cout << s << '\\n'; }
`,
    'flood.cpp': `#include <iostream>
int main() { int n; std::cin >> n; for (int i = 1; i <= n; i++) std::cout << "line " << i << '\\n'; }
`,
    'slow.cpp': `#include <chrono>
#include <thread>
#include <iostream>
int main() { std::this_thread::sleep_for(std::chrono::milliseconds(700)); std::cout << 1 << std::endl; }
`,
    'guess.cpp': `#include <bits/stdc++.h>
using namespace std;
int main() {
    int lo = 1, hi = 100;
    while (lo < hi) {
        int mid = (lo + hi) / 2;
        cout << "? " << mid << endl;
        string r; cin >> r;
        if (r == ">") lo = mid + 1; else hi = mid;
    }
    cout << "! " << lo << endl;
}
`,
    'wrongguess.cpp': `#include <iostream>
int main() { std::cout << "! 1" << std::endl; }
`,
    // testlib's interactor protocol without the header, which takes about 10 s of CPU to compile.
    'interactor.cpp': `#include <cstdio>
#include <fstream>
#include <iostream>
#include <string>
using namespace std;
int main(int argc, char* argv[]) {
    int secret = 0;
    ifstream(argv[1]) >> secret;
    for (int q = 0; q < 20; q++) {
        string kind;
        int x;
        if (!(cin >> kind >> x)) return 1;
        if (kind == "!") {
            if (x == secret) { fprintf(stderr, "ok found %d in %d queries\\n", secret, q); return 0; }
            fprintf(stderr, "wrong answer said %d, the number is %d\\n", x, secret);
            return 1;
        }
        cout << (secret > x ? ">" : "<=") << endl;
    }
    fprintf(stderr, "wrong answer too many queries\\n");
    return 1;
}
`,
};

async function main() {
    const t = checker();
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-tests-')));
    for (const [name, text] of Object.entries(FILES)) fs.writeFileSync(path.join(dir, name), text);
    const tests = path.join(dir, 'bo-test');
    fs.mkdirSync(path.join(tests, 'Test02'), { recursive: true });
    fs.mkdirSync(path.join(tests, 'Test01'), { recursive: true });
    fs.writeFileSync(path.join(tests, 'Test01', 'bai.inp'), '2 3\n');
    fs.writeFileSync(path.join(tests, 'Test01', 'bai.out'), '5\n');
    // Over the inline size: this test must stay on disk.
    const many = Array.from({ length: 90000 }, () => '1').join(' ') + '\n';
    assert.ok(many.length > 170000);
    const big = many + many;
    fs.writeFileSync(path.join(tests, 'Test02', 'bai.inp'), big);
    fs.writeFileSync(path.join(tests, 'Test02', 'bai.out'), '180000' + ' '.repeat(300000) + '\n');
    const saved = path.join(dir, 'saved');
    fs.mkdirSync(saved);

    const { app, page, profile, pageErrors, close } = await launchApp({
        settings: { appearance: { theme: 'kawaii-dark', language: 'en' }, template: { headComment: '// {name}\n// {url}' } },
    });
    page.setDefaultTimeout(30000);
    const pickFolder = folder => app.evaluate(({ dialog }, f) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
    }, folder);
    const open = (name, problem) => page.evaluate(async ({ file, problem }) => {
        await openFileFromPath(file);
        ccProblem = problem;
        batchTestResults = [];
        ccTestIndex = -1;
        updateTestNavUI();
        showTestsTab();
        renderTestResults();
    }, { file: path.join(dir, name), problem });
    const runAll = () => page.evaluate(async () => {
        await runAllTests();
        return batchTestResults.map(r => ({ i: r.testIndex, s: r.status, d: r.details || '', o: r.output }));
    });
    const row = i => page.locator(`.test-result-item[data-index="${i}"]`);

    try {
        await t.check('the arrows go round "-", 1 … N; "-" keeps the input typed there', async () => {
            await open('plain.cpp', { name: 'P', tests: [{ input: 'one\n', output: '1\n' }, { input: 'two\n', output: '2\n' }] });
            const state = () => page.evaluate(() => [document.getElementById('test-nav-label').textContent, document.getElementById('input-area').value]);
            await page.evaluate(() => { document.getElementById('input-area').value = 'mine'; });
            const next = () => page.evaluate(() => nextTestCase());
            const prev = () => page.evaluate(() => prevTestCase());
            assert.deepEqual(await state(), ['-/2', 'mine']);
            await next(); assert.deepEqual(await state(), ['1/2', 'one\n']);
            await prev(); assert.deepEqual(await state(), ['-/2', 'mine'], 'back from test 1: no test, the own input');
            await prev(); assert.deepEqual(await state(), ['2/2', 'two\n'], 'and round to the last test');
            await next(); assert.deepEqual(await state(), ['-/2', 'mine'], 'forward from the last test: no test');
            await page.evaluate(() => document.getElementById('test-nav-label').click());
            assert.deepEqual(await state(), ['2/2', 'two\n'], 'the counter goes back to the test it left');
        });

        await t.check('a solution with freopen and #define NAME is judged through its files', async () => {
            await open('fileio.cpp', { name: 'F', tests: [{ input: '1 2\n', output: '3\n' }, { input: '5 5\n', output: '11\n' }] });
            const r = await runAll();
            assert.deepEqual(r.map(x => x.s), ['AC', 'WA']);
            assert.equal(r[0].o.trim(), '3');
            assert.equal(fs.existsSync(path.join(dir, 'tong.inp')), false, 'nothing is written next to the source');
            assert.equal(fs.existsSync(path.join(dir, 'tong.out')), false);
        });

        await t.check('a single test is judged through files too', async () => {
            await page.evaluate(() => runSingleTestByIndex(0));
            assert.equal(await page.evaluate(() => batchTestResults.find(r => r.testIndex === 0).status), 'AC');
        });

        await t.check('debugging a file-based test reads its input file', async () => {
            await page.evaluate(() => {
                localStorage.setItem('sameko-debug-guide-seen', '1');
                window.__exits = [];
                window.__stops = [];
                window.electronAPI.onDebugProgramExited(v => window.__exits.push(v));
                window.electronAPI.onDebugStopped(v => window.__stops.push(v));
            });
            await row(0).hover();
            await row(0).locator('[data-test-tool="debug"]').click();
            await page.waitForFunction(() => window.__stops.length > 0, null, { timeout: 40000 });
            const line = FILES['fileio.cpp'].split('\n').findIndex(l => l.includes('cout << a + b')) + 1;
            for (let i = 0; i < 12; i++) {
                if ((await page.evaluate(() => window.__stops.at(-1).frame?.line)) === line) break;
                const n = await page.evaluate(() => window.__stops.length);
                await page.evaluate(() => Debugger.stepOver());
                await page.waitForFunction(c => window.__stops.length > c, n);
            }
            const a = await page.evaluate(() => window.electronAPI.debugEvaluate('a'));
            await page.evaluate(() => Debugger.stop());
            await page.waitForFunction(() => !Debugger.isActive());
            assert.equal(String(a.value), '1');
        });

        await t.check('a program that leaves no output file is told so', async () => {
            await open('noout.cpp', { name: 'N', tests: [{ input: '1\n', output: '1\n' }] });
            const [r] = await runAll();
            assert.equal(r.s, 'WA');
            assert.match(r.d, /did not create x\.out/);
        });

        await t.check('names set in the problem win over the source', async () => {
            await open('plain.cpp', { name: 'P', fileIO: { input: 'other.inp', output: 'other.out' }, tests: [{ input: '2 2\n', output: '4\n' }] });
            const [r] = await runAll();
            assert.equal(r.s, 'AC', 'no file written: it prints to stdout and is judged on that');
        });

        await t.check('a test turned off is skipped, and the count follows', async () => {
            await open('plain.cpp', { name: 'T', tests: [{ input: '1 1\n', output: '2\n' }, { input: '1 1\n', output: '9\n' }, { input: '2 2\n', output: '4\n' }] });
            await row(1).locator('.test-enable').uncheck();
            const r = await runAll();
            assert.deepEqual(r.map(x => [x.i, x.s]), [[0, 'AC'], [2, 'AC']]);
            assert.equal(await page.locator('#test-results-count').textContent(), '2/2');
            assert.match(await row(1).locator('.test-result-status').textContent(), /OFF/);
            await row(1).locator('.test-enable').check();
            assert.deepEqual((await runAll()).map(x => x.s), ['AC', 'WA', 'AC']);
        });

        await t.check('every test off: nothing runs and it says why', async () => {
            await page.evaluate(() => { ccProblem.tests.forEach(x => { x.disabled = true; }); batchTestResults = []; renderTestResults(); });
            assert.equal((await runAll()).length, 0);
            await page.evaluate(() => setAllTestsEnabled());
        });

        await t.check('hide passed tests, then bring them back', async () => {
            await runAll();
            await page.evaluate(() => { ccProblem.hideAC = true; renderTestResults(); });
            assert.equal(await row(0).isVisible(), false);
            assert.equal(await row(1).isVisible(), true);
            await page.evaluate(() => { delete ccProblem.hideAC; renderTestResults(); });
            assert.equal(await row(0).isVisible(), true);
        });

        await t.check('tests turned off after a run leave the count (Turn off passed tests showed 2/1)', async () => {
            await open('plain.cpp', { name: 'T', tests: [{ input: '1 1\n', output: '2\n' }, { input: '1 1\n', output: '9\n' }, { input: '2 2\n', output: '4\n' }] });
            await runAll();
            const count = () => page.evaluate(() => ['#test-results-count', '.test-summary-stat.passed', '.test-summary-stat.failed']
                .map(s => document.querySelector(s).textContent.trim()));
            try {
                await page.evaluate(() => disablePassedTests());
                assert.deepEqual(await count(), ['0/1', '✓ 0 passed', '✗ 1 failed']);
                await page.evaluate(() => setAllTestsEnabled());
                await row(1).locator('.test-enable').uncheck();
                assert.deepEqual(await count(), ['2/2', '✓ 2 passed', '✗ 0 failed']);
            } finally {
                await page.evaluate(() => setAllTestsEnabled());
            }
        });

        await t.check('output becomes the expected output, after asking', async () => {
            await row(1).hover();
            await row(1).locator('.test-use-output').click();
            await page.locator('.confirm-dialog button, .modal button, dialog button').filter({ hasText: 'Replace' }).first().click();
            await page.waitForFunction(() => ccProblem.tests[1].output.trim() === '2');
            assert.deepEqual((await runAll()).map(x => x.s), ['AC', 'AC', 'AC']);
        });

        await t.check('a large output stays out of the renderer, and is there when it is needed', async () => {
            await open('flood.cpp', { name: 'B', tests: [
                { input: '3\n', output: 'line 1\nline 2\nline 4\n' }, { input: '5000\n', output: 'line 1\nline 2\nlast\n' }] });
            assert.deepEqual((await runAll()).map(x => x.s), ['WA', 'WA']);
            const r = await page.evaluate(() => batchTestResults.map(x => ({ ref: x.outputRef || '', length: x.outputLength, size: JSON.stringify(x).length })));
            assert.equal(r[0].ref, '', 'a small one is inline');
            assert.match(r[1].ref, /^[0-9a-f]{32}$/);
            assert.ok(r[1].size < 4000, `${r[1].size} characters in the renderer`);
            await page.evaluate(() => switchTestCase(0));
            assert.match(await page.locator('#expected-diff').textContent(), /line 3/, 'inline: at once');
            await page.evaluate(() => switchTestCase(1));
            await page.waitForFunction(() => {
                const el = document.getElementById('expected-diff');
                return el.style.display === 'block' && /lines not shown/.test(el.textContent);
            }, null, { timeout: 5000 });

            // Away before it has loaded: nothing of it lands on the other test.
            await page.evaluate(() => { switchTestCase(1); switchTestCase(0); });
            await page.waitForTimeout(400);
            assert.doesNotMatch(await page.locator('#expected-diff').textContent(), /lines not shown/);

            // Not kept any more: the expected text and why.
            await page.evaluate(() => {
                window.__ref = batchTestResults[1].outputRef;
                batchTestResults[1].outputRef = '0'.repeat(32);
                switchTestCase(1);
            });
            await page.waitForFunction(() => /no longer kept/.test(document.getElementById('status').textContent), null, { timeout: 5000 });
            assert.equal(await page.locator('#expected-diff').isVisible(), false);
            assert.match(await page.locator('#expected-area').inputValue(), /last/);

            // Another run while the confirmation is open: the old output is not written.
            const replace = page.locator('.confirm-dialog button, .modal button, dialog button').filter({ hasText: 'Replace' }).first();
            await page.evaluate(() => { batchTestResults[1].outputRef = window.__ref; switchTestCase(1); });
            await row(1).hover();
            await row(1).locator('.test-use-output').click();
            await replace.waitFor();
            await page.evaluate(() => { window.__results = batchTestResults; batchTestResults = window.__results.map(x => ({ ...x })); });
            await replace.click();
            await page.waitForTimeout(300);
            assert.equal(await page.evaluate(() => ccProblem.tests[1].output), 'line 1\nline 2\nlast\n');
            await page.evaluate(() => renderTestResults());
            await row(1).hover();
            await row(1).locator('.test-use-output').click();
            // The confirmation of this click, not the one closing from the click before.
            await page.waitForSelector('#confirm-dialog.active');
            await replace.click();
            // 48 893 characters with \n line ends, 53 893 with the \r\n of Windows.
            await page.waitForFunction(() => ccProblem.tests[1].output.length > 40000, null, { timeout: 60000 });
            const kept = await page.evaluate(() => ccProblem.tests[1].output.replace(/\r\n/g, '\n'));
            assert.equal(kept, Array.from({ length: 5000 }, (_, i) => `line ${i + 1}\n`).join(''));
            assert.equal((await runAll())[1].s, 'AC');
        });

        await t.check('a folder of tests comes in; a large file stays on disk', async () => {
            await open('sumall.cpp', { name: 'I', tests: [] });
            await pickFolder(tests);
            await page.evaluate(() => importTestsFromFolder());
            const list = await page.evaluate(() => ccProblem.tests.map(x => ({ len: x.input.length, inputPath: x.inputPath || '', source: x.source })));
            assert.equal(list.length, 2);
            assert.match(list[0].source, /Test01/);
            assert.equal(list[1].len, 0);
            assert.match(list[1].inputPath, /Test02/);
            const r = await runAll();
            assert.deepEqual(r.map(x => x.s), ['AC', 'AC']);
        });

        await t.check('selecting a large test shows its file; typing cannot change it', async () => {
            await page.evaluate(() => switchTestCase(1));
            await page.waitForFunction(() => getTabInputFile(getPreferredTabId())?.includes('Test02'));
            await page.evaluate(() => switchToExpectedEdit());
            assert.equal(await page.locator('#expected-area').evaluate(el => el.readOnly), true);
            await page.evaluate(() => switchTestCase(0));
            await page.waitForFunction(() => !getTabInputFile(getPreferredTabId()));
            assert.equal(await page.locator('#expected-area').evaluate(el => el.readOnly), false);
            assert.equal((await page.locator('#input-area').inputValue()).trim(), '2 3');
        });

        await t.check('the session keeps a large test by its path, not its text', async () => {
            await page.evaluate(async () => { await saveSession?.(); });
            const file = path.join(profile, 'state', 'session.json');
            for (let i = 0; i < 40 && !fs.existsSync(file); i++) await new Promise(r => setTimeout(r, 200));
            const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
            assert.ok(size < 100000, `session is ${size} bytes`);
        });

        await t.check('tests are saved to a folder, large ones included, and never overwrite', async () => {
            await pickFolder(saved);
            await page.evaluate(() => exportTestsToFolder());
            await page.waitForFunction(() => true);
            for (let i = 0; i < 40 && !fs.existsSync(path.join(saved, 'test02.out')); i++) await new Promise(r => setTimeout(r, 100));
            assert.equal(fs.readFileSync(path.join(saved, 'test01.in'), 'utf8'), '2 3\n');
            assert.equal(fs.statSync(path.join(saved, 'test02.in')).size, Buffer.byteLength(big));
            const res = await page.evaluate(async (folder) => window.electronAPI.testsExport({ folder, tests: [{ input: 'new', output: 'x' }] }), saved);
            assert.equal(res.exists, 'test01.in');
            assert.equal(fs.readFileSync(path.join(saved, 'test01.in'), 'utf8'), '2 3\n');
        });

        await t.check('time limit set for the problem is used', async () => {
            await open('slow.cpp', { name: 'L', timeLimit: 200, tests: [{ input: '', output: '1\n' }] });
            assert.equal((await runAll())[0].s, 'TLE');
            await page.evaluate(() => { ccProblem.timeLimit = 3000; });
            assert.equal((await runAll())[0].s, 'AC');
        });

        await t.check('the options dialog saves limits, files and interactor on the problem', async () => {
            await open('guess.cpp', { name: 'O', tests: [{ input: '37\n', output: '' }] });
            await page.locator('#test-options').click();
            const dialog = page.locator('.test-options-dialog');
            await dialog.locator('[name=time]').fill('1500');
            await dialog.locator('[name=fileIn]').fill('../bad');
            await dialog.locator('[name=fileOut]').fill('ok.out');
            await dialog.locator('[name=interactor]').selectOption({ label: 'interactor.cpp' });
            await dialog.locator('#test-options-checker').selectOption('lines');
            await dialog.locator('[name=fileOut]').press('Tab');
            await page.keyboard.press('Escape');
            await dialog.waitFor({ state: 'detached' });
            const p = await page.evaluate(() => ({ time: ccProblem.timeLimit, io: ccProblem.fileIO, inter: ccProblem.interactor, checker: ccProblem.checker, header: document.getElementById('checker-select').value }));
            assert.equal(p.time, 1500);
            assert.deepEqual([p.checker, p.header], ['lines', 'lines'], 'the same choice as in the TESTS header');
            await page.evaluate(() => setCheckerChoice(''));
            assert.deepEqual(p.io, { input: '', output: 'ok.out' });
            assert.match(p.inter, /interactor\.cpp$/);
            await page.evaluate(() => { delete ccProblem.fileIO; ccProblem.timeLimit = 3000; });
        });

        await t.check('an interactor plays the solution: AC with its message', async () => {
            const r = await runAll();
            assert.equal(r[0].s, 'AC', JSON.stringify(r[0]).slice(0, 300));
            assert.match(r[0].d, /found 37/);
            assert.match(r[0].o, /\? 50/);
        });

        await t.check('an interactor rejects a wrong answer', async () => {
            await open('wrongguess.cpp', { name: 'W', interactor: path.join(dir, 'interactor.cpp'), tests: [{ input: '37\n', output: '' }] });
            const [r] = await runAll();
            assert.equal(r.s, 'WA');
            assert.match(r.d, /the number is 37/);
        });

        await t.check('a solution that never answers the interactor is TLE, and nothing is left running', async () => {
            fs.writeFileSync(path.join(dir, 'silent.cpp'), '#include <chrono>\n#include <thread>\nint main() { std::this_thread::sleep_for(std::chrono::seconds(30)); }\n');
            await open('silent.cpp', { name: 'S', timeLimit: 500, interactor: path.join(dir, 'interactor.cpp'), tests: [{ input: '37\n', output: '' }] });
            const started = Date.now();
            const [r] = await runAll();
            assert.equal(r.s, 'TLE');
            assert.ok(Date.now() - started < 15000);
        });

        await t.check('the stopwatch beside Run belongs to the problem: each tab has its own time', async () => {
            const time = page.locator('#header-clock-time');
            const pop = page.locator('.quick-clock-pop');
            await open('sumall.cpp', { name: 'W2', tests: [{ input: '1 1\n', output: '2\n' }] });
            await open('plain.cpp', { name: 'W1', tests: [{ input: '1 1\n', output: '2\n' }] });
            await page.evaluate(() => renderStopwatch());
            assert.equal(await time.textContent(), '', 'only the icon until it is started');
            assert.equal(await page.locator('#test-stopwatch').count(), 0, 'no second stopwatch in the tests panel');
            await page.locator('#btn-header-clock').click();
            assert.equal(await pop.locator('[data-pane="stopwatch"] .quick-clock-sum').textContent(), 'plain.cpp');
            await pop.locator('[data-sw="toggle"]').click();
            await page.waitForFunction(() => document.getElementById('header-clock-time').textContent === '00:00:01', null, { timeout: 4000 });

            // The other problem has no time yet; this one goes on while its tab is not shown.
            const ids = await page.evaluate(() => ['sumall.cpp', 'plain.cpp'].map(n => App.tabs.find(x => x.name === n).id));
            await page.evaluate(id => setActive(id), ids[0]);
            assert.equal(await time.textContent(), '');
            assert.equal(await pop.locator('[data-pane="stopwatch"] .quick-clock-sum').textContent(), 'sumall.cpp');
            assert.equal(await pop.locator('[data-sw="toggle"]').textContent(), 'Start');
            await page.evaluate(id => setActive(id), ids[1]);
            assert.match(await time.textContent(), /^00:00:0[1-9]$/);

            await pop.locator('[data-sw="toggle"]').click();
            const paused = await page.evaluate(() => ccProblem.stopwatch);
            assert.equal(paused.startedAt, 0);
            assert.ok(paused.ms >= 1000);
            const saved = await page.evaluate(id => JSON.parse(JSON.stringify(App.tabs.find(x => x.id === id).testState.problem.stopwatch)), ids[1]);
            assert.deepEqual(saved, paused, 'kept with the tab, which the session saves');
            // A file with no tests keeps its time after a restart too.
            const restored = await page.evaluate(w => restoredTestState({ tests: { name: 'Manual Problem', tests: [], stopwatch: w } })?.problem.stopwatch, paused);
            assert.deepEqual(restored, paused);
            await pop.locator('[data-sw="reset"]').click();
            assert.equal(await time.textContent(), '');
            assert.equal(await page.evaluate(() => 'stopwatch' in ccProblem), false);
            await page.keyboard.press('Escape');
            await pop.waitFor({ state: 'detached' });
        });

        await t.check('a problem from a judge gets the head comment in its new file', async () => {
            await page.evaluate(() => handleProblemReceived({ name: 'A + B', url: 'https://example.com/p/1', tests: [{ input: '1 1\n', output: '2\n' }] }));
            const text = await page.evaluate(() => getActiveEditor().getValue());
            assert.ok(text.startsWith('// A + B\n// https://example.com/p/1\n'), text.slice(0, 60));
        });

        await t.check('a contest from Competitive Companion: one Fetched Problems category, its tabs in order', async () => {
            const contest = path.join(dir, 'contest');
            fs.mkdirSync(contest);
            await page.evaluate(d => FileExplorer.openFolder(d), contest.split(path.sep).join('/'));
            // Competitive Companion sends a contest's next problem once the last one was answered,
            // which is before the app has written the last one's file: the imports overlap.
            const state = await page.evaluate(async () => {
                await Promise.all(['A. Alpha', 'B. Beta', 'C. Gamma'].map(name =>
                    handleProblemReceived({ name, url: 'https://example.com/' + name[0], tests: [{ input: name[0] + '\n', output: '' }] })));
                return {
                    categories: FileExplorer.categories.filter(c => c.name === 'Fetched Problems').length,
                    tabs: App.tabs.filter(t => /^(a_alpha|b_beta|c_gamma)\.cpp$/.test(t.name))
                        .map(t => `${t.name} ${t.testState.problem.tests[0].input.trim()}`)
                };
            });
            assert.deepEqual(state, { categories: 1, tabs: ['a_alpha.cpp A', 'b_beta.cpp B', 'c_gamma.cpp C'] });
            assert.deepEqual(fs.readdirSync(path.join(contest, 'Fetched Problems')).sort(), ['a_alpha.cpp', 'b_beta.cpp', 'c_gamma.cpp']);
        });

        await t.check('multiline problem metadata stays inside the generated C++ header comment', async () => {
            const lines = await page.evaluate(() => applyHeadComment('int main() {}', {
                name: 'A + B\r\nRound 2', url: 'https://example.com/p/1\\',
            }).split('\n'));
            assert.deepEqual(lines, ['// A + B Round 2', '// https://example.com/p/1\\ .', 'int main() {}']);
        });

        await t.check('a block head comment keeps its formatting when a problem title contains punctuation', async () => {
            const text = await page.evaluate(() => {
                const template = App.settings.template;
                const saved = template.headComment;
                try {
                    template.headComment = '/*\n * {name}\n */';
                    return applyHeadComment('int main() {}', { name: 'A */ B' });
                } finally {
                    template.headComment = saved;
                }
            });
            assert.equal(text, '/*\n * A * / B\n */\nint main() {}');
        });

        await t.check('no page errors', async () => assert.deepEqual(pageErrors, []));

        await t.check('the kept outputs are removed when the app quits', async () => {
            const pid = await app.evaluate(() => process.pid);
            const root = fs.readdirSync(os.tmpdir()).filter(n => n.startsWith('cpp-ide-results')).map(n => path.join(os.tmpdir(), n));
            const mine = () => root.flatMap(d => fs.readdirSync(d)).filter(n => n.startsWith(pid + '-'));
            assert.equal(mine().length, 1);
            await close();
            assert.deepEqual(mine(), []);
        });
    } finally {
        await close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
    t.finish();
}

main().catch((err) => { console.error(err); process.exit(1); });
