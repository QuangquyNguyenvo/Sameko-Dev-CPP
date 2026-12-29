/**
 * Sameko Dev C++ IDE - renderer: Run All Tests, single test, results list, buildCompileFlags.
 *
 * One of the files that used to be the single renderer/app.js. They are plain
 * <script> files sharing one global scope and are loaded by index.html in a
 * fixed order (see CODEBASE.md); nothing here may run at load time that needs
 * a function from a later file.
 */

// ============================================================================
// BATCH TESTING - Run All Test Cases
// ============================================================================
let batchTestResults = [];
let isBatchTesting = false;

// A warm-up is useful once per freshly built C/C++ artifact, but repeating it for every
// Run All adds an avoidable process launch. Keep this state short-lived and bounded: the
// build identity comes from the main-process cache, so an overwritten output path cannot
// accidentally reuse the old warm-up.
const BATCH_WARM_BUILD_TTL_MS = 60 * 1000;
// WeakMap keys are the live tab objects, so closing a tab also releases its warm state.
const warmedBatchBuilds = new WeakMap();

function hasRecentBatchWarmBuild(tab, buildId, now = Date.now()) {
    if (!tab || typeof tab !== 'object' || typeof buildId !== 'string' || !buildId) return false;
    const state = warmedBatchBuilds.get(tab);
    if (!state || now - state.warmedAt >= BATCH_WARM_BUILD_TTL_MS) {
        if (state) warmedBatchBuilds.delete(tab);
        return false;
    }
    return state.buildId === buildId;
}

function rememberBatchWarmBuild(tab, buildId, now = Date.now()) {
    if (!tab || typeof tab !== 'object' || typeof buildId !== 'string' || !buildId) return;
    warmedBatchBuilds.set(tab, { buildId, warmedAt: now });
}

/** Options shared by counted test runs. Debug hashes are opt-in because they
 * require another pass over potentially large input/output strings. */
function batchTestTransportOptions(index) {
    if (App.settings.execution.batchDebug !== true) return {};
    return { debug: true, testMeta: { index, name: `Test ${index + 1}` } };
}

let testRunSeq = 0;

/** A fresh id for runTest's runId: what stopTestRun stops, and whose output budget is used. */
function newTestRunId() {
    return `${Date.now().toString(36)}-${++testRunSeq}-${Math.random().toString(36).slice(2, 10)}`;
}

/** A counted run's result as the TESTS list keeps it; a large output stays in main (testResultOutput). */
function tagTestResult(result, index) {
    result.testIndex = index;
    result.testName = `Test ${index + 1}`;
    if (!result.outputRef && !result.outputUnavailable) result.output = result.output ?? '';
    return result;
}

function resetTestRunResults() {
    batchTestResults = [];
    showTestInBoxes(null);
    showExpectedText();
}

/** Results by the numbers their tests have now: some may have been deleted during the run. */
function renumberResults(problem, tests, results) {
    const at = new Map(problem.tests.map((test, i) => [test, i]));
    return results.filter(r => at.has(tests[r.testIndex])).map(r => tagTestResult(r, at.get(tests[r.testIndex])));
}

/** What a test's program wrote to stderr. `error` is that too, but only of a program that ran. */
function testResultStderr(result) {
    return result?.stderr ?? (result?.exitCode !== undefined ? result.error : '') ?? '';
}

const MAX_DIFF_PREVIEW_CHARS = 8192;

function isExpandAllTestsEnabled() {
    return !!App.settings?.execution?.expandAllTests;
}

function syncViewAllTestsButton() {
    const active = isExpandAllTestsEnabled();
    const ioBtn = document.getElementById('btn-io-view-all');
    if (ioBtn) {
        ioBtn.classList.toggle('active', active);
        ioBtn.setAttribute('aria-pressed', String(active));
    }
}

function toggleExpandAllTests() {
    if (!App.settings.execution) App.settings.execution = {};
    App.settings.execution.expandAllTests = !isExpandAllTestsEnabled();
    syncViewAllTestsButton();
    if (typeof saveSettings === 'function') saveSettings();
    renderIOAllTests();
}

function buildTestDiffHtml(test, result) {
    const actual = result ? (result.actualOutput ?? result.output) : undefined;
    if (typeof actual !== 'string') {
        if (result?.outputLength === undefined) return '';
        // Large: only its start is here (test-output-store.js).
        return `<pre class="io-all-pre">${escHtml(result.outputHead || '')}</pre><div class="diff-line diff-skip">${escHtml(I18n.t('… {0} characters in all', result.outputLength.toLocaleString('en-US')))}</div>`;
    }
    const expectedText = test.outputPath ? (result.expectedPreview || '') : (test.output || '');
    const cap = test.outputPath ? Math.max(MAX_DIFF_PREVIEW_CHARS, expectedText.length) : actual.length;
    const actualText = actual.length > cap ? actual.slice(0, cap) : actual;
    if (!result.unjudged && (expectedText.trim() || actualText.trim())) {
        return judgedDiff(ccProblem, expectedText, actualText, result.status === 'AC').html;
    }
    return `<pre class="io-all-pre">${escHtml(actualText)}</pre>`;
}

function syncTestFieldEdit(idx, field, value, sourceEl) {
    const test = ccProblem?.tests?.[idx];
    if (!test || (field === 'input' ? test.inputPath : test.outputPath)) return;
    test[field] = value;
    if (idx === ccTestIndex) {
        const box = document.getElementById(field === 'input' ? 'input-area' : 'expected-area');
        if (box && box !== sourceEl) box.value = value;
    }
    touchProblem();
}

function renderIOAllTests() {
    const ioSection = document.getElementById('io-section');
    const panel = document.getElementById('io-all-tests');
    const body = document.getElementById('io-all-tests-body');
    const countEl = document.getElementById('io-all-count');
    if (!ioSection || !panel || !body) return;

    const expandAll = isExpandAllTestsEnabled();
    const tests = ccProblem?.tests || [];
    const results = batchTestResults || [];

    ioSection.classList.toggle('view-all-mode', expandAll);
    panel.classList.toggle('hidden', !expandAll);
    syncViewAllTestsButton();
    if (!expandAll) return;

    if (countEl) countEl.textContent = String(tests.length);
    if (tests.length === 0) {
        body.innerHTML = `<div class="io-all-empty">No test cases yet. Click <b>+</b> to add one or fetch from an Online Judge.</div>`;
        return;
    }

    const graphSvg = document.getElementById('btn-io-all-graph')?.querySelector('svg')?.innerHTML || '';
    body.innerHTML = tests.map((test, idx) => {
        const result = results.find(r => r.testIndex === idx);
        const status = result ? result.status : (test.disabled ? 'OFF' : 'PENDING');
        const statusClass = result ? result.status : (test.disabled ? 'off' : 'pending');
        const timeStr = result ? formatTestTime(result.executionTime || 0) : '';
        const details = result ? translateTestDetails(result) : '';
        const diffHtml = buildTestDiffHtml(test, result);
        const stderrText = testResultStderr(result);

        // The parser drops a newline right after <textarea>: the one put there, not the test's own.
        // Rows: the text's lines (a final newline adds none), 1 to 8; the grip makes it taller.
        const rows = text => Math.min(8, Math.max(1, String(text || '').replace(/\r?\n$/, '').split('\n').length));
        const inputBlock = test.inputPath
            ? `<div class="io-all-file" title="${escHtml(test.inputPath)}">File: ${escHtml(test.source || test.inputPath)}</div>`
            : `<textarea class="io-all-textarea${rows(test.input) < 8 ? ' fits' : ''}" data-io-input="${idx}" rows="${rows(test.input)}" style="--rows: ${rows(test.input)}" spellcheck="false" placeholder="Input...">\n${escHtml(test.input || '')}</textarea>`;
        const expectedBlock = test.outputPath
            ? `<div class="io-all-file" title="${escHtml(test.outputPath)}">File: ${escHtml(test.outputPath)}</div>`
            : `<textarea class="io-all-textarea${rows(test.output) < 8 ? ' fits' : ''}" data-io-expected="${idx}" rows="${rows(test.output)}" style="--rows: ${rows(test.output)}" spellcheck="false" placeholder="Expected...">\n${escHtml(test.output || '')}</textarea>`;

        return `
            <div class="io-all-card status-${escHtml(statusClass)}${test.disabled ? ' item-off' : ''}" data-io-card="${idx}">
                <div class="io-all-card-head">
                    <input type="checkbox" class="test-enable" data-io-enable="${idx}" ${test.disabled ? '' : 'checked'} title="Include in Run All" aria-label="Include in Run All">
                    ${status === 'PENDING' ? '' : `<span class="test-result-status ${escHtml(statusClass)}">${escHtml(status)}</span>`}
                    <span class="io-all-card-title">Test ${idx + 1}</span>
                    ${timeStr ? `<span class="io-all-card-time">${timeStr}</span>` : ''}
                    <div class="io-all-card-actions">
                        <button type="button" class="io-all-act" data-io-graph="${idx}" title="View Test ${idx + 1} input as a graph" aria-label="View input as a graph">
                            <svg class="ico" width="13" height="13" viewBox="0 0 256 256" aria-hidden="true">${graphSvg}</svg>
                        </button>
                        <button type="button" class="io-all-act" data-io-run="${idx}" title="Run Test ${idx + 1}">
                            <svg class="ico" data-icon="play" width="13" height="13"><use href="#i-play"/></svg>
                        </button>
                        <button type="button" class="io-all-act danger" data-io-delete="${idx}" title="Delete Test ${idx + 1}">
                            <svg class="ico" data-icon="trash" width="12" height="12"><use href="#i-trash"/></svg>
                        </button>
                    </div>
                </div>
                ${details && status !== 'AC' ? `<div class="io-all-details" title="${escHtml(details)}">${escHtml(details)}</div>` : ''}
                <div class="io-all-card-fields">
                    <div class="io-all-field input"><div class="io-all-field-label">Input</div>${inputBlock}</div>
                    <div class="io-all-field expected"><div class="io-all-field-label">Expected</div>${expectedBlock}</div>
                    ${diffHtml ? `<div class="io-all-field output"><div class="io-all-field-label">Output</div><div class="io-all-output diff-display">${diffHtml}</div></div>` : ''}
                    ${stderrText ? `<div class="io-all-field stderr"><div class="io-all-field-label">Stderr</div><pre class="io-all-output io-all-stderr">${escHtml(stderrText)}</pre></div>` : ''}
                </div>
            </div>`;
    }).join('');

    // Typing more lines than fit brings the scrollbar back (the .fits class hides it).
    body.querySelectorAll('.io-all-textarea').forEach(area => {
        area.addEventListener('input', () => area.classList.toggle('fits', area.scrollHeight <= area.clientHeight + parseFloat(getComputedStyle(area).lineHeight) + 1));
    });
    body.querySelectorAll('[data-io-enable]').forEach(box => {
        box.addEventListener('change', () => setTestEnabled(Number(box.dataset.ioEnable), box.checked));
    });
    body.querySelectorAll('[data-io-input]').forEach(area => {
        area.addEventListener('input', () => syncTestFieldEdit(Number(area.dataset.ioInput), 'input', area.value, area));
    });
    body.querySelectorAll('[data-io-expected]').forEach(area => {
        area.addEventListener('input', () => syncTestFieldEdit(Number(area.dataset.ioExpected), 'output', area.value, area));
    });
    body.querySelectorAll('[data-io-graph]').forEach(btn => {
        btn.addEventListener('click', () => { if (typeof TestRowTools !== 'undefined') TestRowTools.runAction('graph', Number(btn.dataset.ioGraph)); });
    });
    body.querySelectorAll('[data-io-run]').forEach(btn => {
        btn.addEventListener('click', () => runSingleTestByIndex(Number(btn.dataset.ioRun)));
    });
    body.querySelectorAll('[data-io-delete]').forEach(btn => {
        btn.addEventListener('click', () => deleteTestCaseByIndex(Number(btn.dataset.ioDelete)));
    });
}

function initBatchTesting() {
    const runAllBtn = document.getElementById('btn-run-all-tests');
    if (runAllBtn) {
        runAllBtn.addEventListener('click', runAllTests);
    }

    document.getElementById('btn-io-view-all')?.addEventListener('click', toggleExpandAllTests);
    document.getElementById('btn-io-view-single')?.addEventListener('click', toggleExpandAllTests);
    document.getElementById('btn-io-all-add')?.addEventListener('click', () => addTestCase());
    document.getElementById('btn-io-all-run')?.addEventListener('click', runAllTests);
    if (typeof TestRowTools !== 'undefined' && typeof TestRowTools.bindGraphButton === 'function') {
        TestRowTools.bindGraphButton(document.getElementById('btn-io-all-graph'), () => TestRowTools.showGraph());
    }
    renderIOAllTests();
}

function syncProblemStatusWithExplorer(tab = App.tabs.find(t => t.id === getPreferredTabId()), problem = ccProblem, results = batchTestResults) {
    if (!window.FileExplorer) return;
    if (!tab || !tab.path) return;

    if (!problem || !problem.tests || problem.tests.length === 0) return;

    // Check if we have results
    if (!results || results.length === 0) return;
    const ccProblem = problem;
    const batchTestResults = results;

    // Determine overall status
    let overallEvent = null;

    const totalCount = ccProblem.tests.filter(t => !t.disabled).length;

    // Find if there is any failure in the current results
    // The explorer has no MLE state; a memory verdict shows as a runtime error there.
    const hasRE = batchTestResults.some(r => r.status === 'RE' || r.status === 'MLE');
    const hasTLE = batchTestResults.some(r => r.status === 'TLE');
    const hasWA = batchTestResults.some(r => r.status === 'WA');
    const allAC = batchTestResults.filter(r => r.status === 'AC').length === totalCount;

    if (hasRE) {
        overallEvent = 'judge-re';
    } else if (hasTLE) {
        overallEvent = 'judge-tle';
    } else if (hasWA) {
        overallEvent = 'judge-wa';
    } else if (allAC) {
        overallEvent = 'judge-ac';
    } else {
        // Some tests run and passed, but not all. Keep status as testing/run-start.
        overallEvent = 'run-start';
    }

    if (overallEvent) {
        window.FileExplorer.notifyBuildEvent(tab.path, overallEvent);
    }
}

/** The current text of a tab, read from its own model (whichever pane shows it). */
function tabSourceText(tab) {
    return tab.model && !tab.model.isDisposed() ? tab.model.getValue() : (tab.content || '');
}

/**
 * Results of a test run belong to the tab that was tested. If that tab is still
 * focused they go to the live list; otherwise into the state it saved when the
 * user switched away, so they never land on another tab's tests.
 * @returns {boolean} true when the live list was updated
 */
function storeTestResults(tab, problem, results) {
    if (getPreferredTabId() === tab.id && ccProblem === problem) {
        batchTestResults = results;
        return true;
    }
    if (tab.testState && tab.testState.problem === problem) {
        tab.testState.results = results;
    }
    return false;
}

/**
 * Run All: build the judge variant, run every enabled test, report the verdicts.
 * Everything one Run All owns lives in its `run` object (see takeRunAllSnapshot);
 * each step below reads and writes only that object, plus the global/DOM effects
 * it names. Only this function touches isBatchTesting and the run button.
 */
async function runAllTests() {
    const run = takeRunAllSnapshot();
    if (!run) return;

    const runAllBtn = document.getElementById('btn-run-all-tests');
    if (runAllBtn) {
        runAllBtn.classList.add('running');
    }

    isBatchTesting = true;
    batchTestResults = [];

    showRunAllOutput();
    log('=== Run All Tests ===', 'system');
    setStatus('Compiling...', '');

    try {
        if (!await prepareRunAll(run)) return;
        await warmUpRunAll(run);
        await runCountedTests(run);
        await recheckTimeSensitiveTests(run);
        const finalResults = reportRunAllResults(run);
        publishRunAllResults(run, finalResults);
    } catch (e) {
        log(`Error running tests: ${e.message}`, 'error');
        setStatus('Test Error', 'error');
    } finally {
        isBatchTesting = false;
        runAllBtn?.classList.remove('running');
    }
}

/**
 * Checks that a Run All can start and takes everything it depends on now: the user
 * may switch tabs while g++ is busy, and the program must be judged with its own tests.
 * @returns {object|null} the state of this one run, or null (already logged) when it cannot start.
 *   Filled in by later steps: buildId, judge, runOptions, timeLimit, totalTests, sourceDir
 *   (prepareRunAll); exePath, poolSize, runId, results, nextIndex, finished (runCountedTests);
 *   passedCount, ranCount (reportRunAllResults).
 */
function takeRunAllSnapshot() {
    if (!ccProblem || !ccProblem.tests || ccProblem.tests.length === 0) {
        log('No test cases to run. Get test cases from OJ first!', 'warning');
        return null;
    }

    if (isBatchTesting) {
        log('Tests are already running...', 'warning');
        return null;
    }
    if (isBuilding) {   // a second build would cancel it
        log('Build in progress...', 'warning');
        return null;
    }

    if (blockedByDebugSession('Running tests')) return null;

    const tab = App.tabs.find(t => t.id === getPreferredTabId());
    if (!tab) {
        log('No file is currently open!', 'error');
        return null;
    }
    if (!isBuildableTab(tab)) {
        log(notBuildableMessage(tab), 'warning');
        return null;
    }
    const changedOnDisk = externalChangeBlocksBuild(tab.path);
    if (changedOnDisk) { log(changedOnDisk, 'warning'); return null; }
    const problem = ccProblem;
    const tests = problem.tests.slice();
    // Positions of the tests that are turned on; results keep each test's own number.
    const order = tests.map((_, i) => i).filter(i => !tests[i].disabled);
    if (!order.length) {
        log('Every test is turned off. Tick one in the TESTS list.', 'warning');
        return null;
    }
    const content = tabSourceText(tab);
    return { tab, problem, tests, order, content };
}

/** The results show in TESTS; the log in the terminal, if that is a card of its own. */
function showRunAllOutput() {
    showTestsTab();
    if (!Dock.isShared('terminal') && App.settings.execution.showTerminalOnRun !== false) Dock.show('terminal');
    showOutputPage();   // the log goes to the OUTPUT page, not to a shell tab
}

/**
 * Compiles the program, prepares the checker and the run options, and fills in
 * what every test run shares. Sets App.exePath and run.tab.exePath on success.
 * @returns {Promise<boolean>} false (already logged) when the run must stop here.
 */
async function prepareRunAll(run) {
    const compileResult = await compileForRunAll(run.tab, run.content);
    if (!compileResult) return false;
    run.buildId = compileResult.buildId;

    // The problem's checker (checker.js): a testlib program is compiled now.
    const judging = await prepareChecker(run.problem);
    if (judging.error) {
        reportRunAllSetupError(judging.error);
        return false;
    }
    run.judge = { ...judgeOptions(run.problem), ...judging };

    // Input and output files, or a testlib interactor (test-manager.js).
    const runOptions = await problemRunOptions(run.problem, run.content);
    if (runOptions.error) {
        reportRunAllSetupError(runOptions.error);
        return false;
    }
    if (runOptions.fileIO) {
        log(I18n.t('Judging through files: {0}', [runOptions.fileIO.input, runOptions.fileIO.output].filter(Boolean).join(' → ')), 'info');
    }
    run.runOptions = runOptions;

    run.timeLimit = run.problem.timeLimit || (App.settings.execution.timeLimitSeconds * 1000) || 3000;
    run.totalTests = run.order.length;
    run.sourceDir = sourceDirOf(run.tab.path);
    return true;
}

/**
 * Builds the `-judge` variant of the tab's program.
 * @returns {Promise<object|null>} the compile result, or null (already logged) on a compile error
 */
async function compileForRunAll(tab, content) {
    const compileFlags = buildCompileFlags({ judge: true });

    const compileResult = await window.electronAPI.compile({
        filePath: tab.path,
        untitledId: tab.path ? '' : tab.id,
        untitledExt: tab.path ? '' : fileExtension(tab.name),
        content: content,
        flags: compileFlags,
        singleFileMode: App.settings.compiler.singleFileMode !== false,
        useLLD: App.settings.compiler.useLLD !== false,
        // Judged like an online judge: buffered output (the realtime shim makes a million lines ~20x slower).
        realtimeOutput: false,
        variant: 'judge'
    });

    if (!compileResult.success) {
        log('Compile Error!', 'error');
        log(compileResult.error, 'error');
        setStatus('Compile Error', 'error');
        return null;
    }

    App.exePath = compileResult.outputPath;
    tab.exePath = compileResult.outputPath;
    log(compileResult.cached ? 'Source unchanged: reused the last build' : `Compiled in ${compileResult.time}ms`, 'success');
    return compileResult;
}

/** A checker or run-options failure ({ title, detail }), as the log and the status bar show it. */
function reportRunAllSetupError(error) {
    log(`${error.title}!`, 'error');
    if (error.detail) log(error.detail, 'error');
    setStatus(error.title, 'error');
}

/** The folder of a saved source file (tests run there), or null for an untitled tab. */
function sourceDirOf(path) {
    const lastSlash = path ? Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) : -1;
    return lastSlash !== -1 ? path.substring(0, lastSlash) : null;
}

/**
 * Warm-up run (not counted) to reduce first-test cold-start skew on Windows.
 * This improves consistency of displayed timings between test cases. Once this exact
 * C/C++ artifact was warmed recently, skip the duplicate process launch. Interactors
 * retain their existing no-warm-up behavior.
 */
async function warmUpRunAll(run) {
    const { tab, totalTests, runOptions } = run;
    const canReuseWarmup = totalTests > 0
        && !runOptions.interactor
        && hasRecentBatchWarmBuild(tab, run.buildId);
    if (!(totalTests > 0 && !runOptions.interactor && !canReuseWarmup)) return;
    try {
        setStatus('Warming up...', '');
        const warmupTest = run.tests[run.order[0]] || { input: '' };
        const warmupResult = await window.electronAPI.runTest({
            exePath: tab.exePath,
            ...testRunArgs(warmupTest),
            expectedOutput: null,
            expectedPath: undefined,
            timeLimit: run.timeLimit,
            ...judgeOptions(run.problem),
            ...runOptions,
            cwd: run.sourceDir,
            outputMode: 'discard'
        });
        if (warmupResult?.status === 'AC' || warmupResult?.status === 'RAN') {
            rememberBatchWarmBuild(tab, run.buildId);
        }
    } catch (_) {
        // Ignore warm-up failures and continue with actual judged runs.
    }
}

/**
 * Runs the tests on a small pool of workers instead of one after the
 * other. Each test is its own process and measures its own time, so
 * running a few side by side changes the total, not the per-test
 * numbers — as long as the pool stays well below the core count.
 * Fills run.results in `order` positions, whatever order they finish in.
 * Not async: it returns Promise.all itself, so a failing test reaches runAllTests' catch
 * as soon as it did when this code was inline (the other workers keep running).
 */
function runCountedTests(run) {
    run.exePath = run.tab.exePath;
    run.poolSize = App.settings.execution.parallelTests === false
        ? 1
        : Math.max(1, Math.min(4, run.totalTests, Math.floor((navigator.hardwareConcurrency || 2) / 2)));
    run.results = new Array(run.totalTests);
    run.runId = newTestRunId();
    run.nextIndex = 0;
    run.finished = 0;
    setStatus(`Testing 0/${run.totalTests}...`, '');
    return Promise.all(Array.from({ length: run.poolSize }, () => runTestsWorker(run)));
}

/** One pool worker: takes the next untaken position until none is left. */
async function runTestsWorker(run) {
    while (run.nextIndex < run.totalTests) {
        const position = run.nextIndex++;
        const i = run.order[position];
        const result = await window.electronAPI.runTest(countedTestRequest(run, i));
        run.results[position] = tagTestResult(result, i);
        run.finished++;
        setStatus(`Testing ${run.finished}/${run.totalTests}...`, '');
    }
}

/** The runTest payload for counted test i (its index in run.tests). */
function countedTestRequest(run, i) {
    return {
        exePath: run.exePath,
        ...testRunArgs(run.tests[i]),
        timeLimit: run.timeLimit,
        ...run.judge,
        ...run.runOptions,
        cwd: run.sourceDir,
        runId: run.runId,
        store: true,
        ...batchTestTransportOptions(i)
    };
}

/**
 * Tests sharing the machine run a little slower (memory-heavy ones by
 * up to ~35%). So a verdict that hinges on time is never taken from a
 * crowded run: anything that timed out or came close to the limit is
 * run again on its own and that result is the one reported.
 */
async function recheckTimeSensitiveTests(run) {
    if (!(run.poolSize > 1)) return;
    for (let position = 0; position < run.totalTests; position++) {
        const i = run.order[position];
        const first = run.results[position];
        if (first.status !== 'TLE' && !(first.executionTime > run.timeLimit * 0.6)) continue;
        setStatus(`Re-checking test ${i + 1} alone...`, '');
        const again = await window.electronAPI.runTest(countedTestRequest(run, i));
        run.results[position] = tagTestResult(again, i);
    }
}

/**
 * Logs each verdict in test order, whatever order they finished in, then the summary.
 * Sets run.passedCount and run.ranCount.
 * @returns {object[]} the results in test order
 */
function reportRunAllResults(run) {
    const finalResults = [];
    run.passedCount = 0;
    run.ranCount = 0;
    for (let position = 0; position < run.totalTests; position++) {
        const i = run.order[position];
        const result = run.results[position];
        finalResults.push(result);

        if (result.status === 'AC') {
            run.passedCount++;
            log(`  Test ${i + 1}: AC (${result.executionTime}ms)`, 'success');
        } else if (result.status === 'RAN') {
            run.ranCount++;
            log(`  Test ${i + 1}: RAN (${result.executionTime}ms), no expected output`, 'info');
        } else {
            log(`  Test ${i + 1}: ${result.status} (${result.executionTime}ms)`,
                result.status === 'WA' ? 'error' : 'warning');
            if (result.debug) log(`    debug: ${formatBatchDebugLine(result.debug)}`, 'info');
        }
    }

    const { passedCount, ranCount, totalTests } = run;
    const allPassed = passedCount === totalTests;
    const notJudged = ranCount ? `, ${ranCount} not judged (no expected output)` : '';
    log(`\n=== ${run.tab.name}: ${passedCount}/${totalTests} AC${notJudged} ===`, allPassed ? 'success' : 'warning');
    setStatus(`${passedCount}/${totalTests} AC`, allPassed ? 'success' : '');
    return finalResults;
}

/** The one-line summary of a result's `debug` hashes (settings.execution.batchDebug). */
function formatBatchDebugLine(dbg) {
    return [
        `pid=${dbg.pid ?? 'n/a'}`,
        `exit=${dbg.exitCode ?? 'n/a'}`,
        `signal=${dbg.signal ?? 'none'}`,
        `timeout=${dbg.timeoutKilled ? 'yes' : 'no'}`,
        `in#${dbg.inputHash || 'n/a'}`,
        `exp#${dbg.expectedNormHash || dbg.expectedHash || 'n/a'}`,
        `act#${dbg.actualNormHash || dbg.actualHash || 'n/a'}`,
    ].join(' | ');
}

/** Hands the results to the tested tab (storeTestResults), the TESTS list and the explorer. */
function publishRunAllResults(run, finalResults) {
    finalResults = renumberResults(run.problem, run.tests, finalResults);
    // Update UI
    if (storeTestResults(run.tab, run.problem, finalResults)) {
        renderTestResults();
        if (typeof showTestsTab === 'function') showTestsTab();
    }

    // Sync status with explorer
    syncProblemStatusWithExplorer(run.tab, run.problem, finalResults);
}

async function runSingleTestByIndex(testIndex) {
    if (!ccProblem || !ccProblem.tests || !ccProblem.tests[testIndex]) {
        log('Test case does not exist.', 'warning');
        return;
    }

    if (isBatchTesting) {
        log('Batch tests are running. Please wait.', 'warning');
        return;
    }
    if (isBuilding) {
        log('Build in progress...', 'warning');
        return;
    }

    const problem = ccProblem;
    const test = problem.tests[testIndex];
    const tab = App.tabs.find(t => t.id === getPreferredTabId());
    if (!tab) {
        log('No file is currently open!', 'error');
        return;
    }
    if (!isBuildableTab(tab)) {
        log(notBuildableMessage(tab), 'warning');
        return;
    }

    const changedOnDisk = externalChangeBlocksBuild(tab.path);
    if (changedOnDisk) { log(changedOnDisk, 'warning'); return; }

    const runBtn = document.querySelector(`.test-run-btn[data-run-index="${testIndex}"]`);
    if (runBtn) runBtn.classList.add('running');
    isBatchTesting = true;

    try {
        setStatus(`Single test ${testIndex + 1}: compiling...`, '');
        const content = tabSourceText(tab);
        const compileFlags = buildCompileFlags({ judge: true });
        const compileResult = await window.electronAPI.compile({
            filePath: tab.path,
            untitledId: tab.path ? '' : tab.id,
            untitledExt: tab.path ? '' : fileExtension(tab.name),
            content: content,
            flags: compileFlags,
            singleFileMode: App.settings.compiler.singleFileMode !== false,
            useLLD: App.settings.compiler.useLLD !== false,
            // Judged like an online judge: buffered output (the realtime shim makes a million lines ~20x slower).
            realtimeOutput: false,
            variant: 'judge'
        });

        if (!compileResult.success) {
            log('Compile Error!', 'error');
            log(compileResult.error, 'error');
            setStatus('Compile Error', 'error');
            return;
        }

        App.exePath = compileResult.outputPath;
        tab.exePath = compileResult.outputPath;

        const judging = await prepareChecker(problem);
        if (judging.error) {
            log(`${judging.error.title}!`, 'error');
            if (judging.error.detail) log(judging.error.detail, 'error');
            setStatus(judging.error.title, 'error');
            return;
        }

        const runOptions = await problemRunOptions(problem, content);
        if (runOptions.error) {
            log(`${runOptions.error.title}!`, 'error');
            if (runOptions.error.detail) log(runOptions.error.detail, 'error');
            setStatus(runOptions.error.title, 'error');
            return;
        }

        const timeLimit = problem.timeLimit || (App.settings.execution.timeLimitSeconds * 1000) || 3000;
        const lastSlash = tab.path ? Math.max(tab.path.lastIndexOf('/'), tab.path.lastIndexOf('\\')) : -1;
        const sourceDir = lastSlash !== -1 ? tab.path.substring(0, lastSlash) : null;

        setStatus(`Running test ${testIndex + 1}...`, '');
        const result = tagTestResult(await window.electronAPI.runTest({
            exePath: tab.exePath,
            ...testRunArgs(test),
            timeLimit: timeLimit,
            ...judgeOptions(problem),
            ...judging,
            ...runOptions,
            cwd: sourceDir,
            runId: newTestRunId(),
            store: true,
            ...batchTestTransportOptions(testIndex)
        }), testIndex);

        const live = getPreferredTabId() === tab.id && ccProblem === problem;
        const owned = live ? batchTestResults : (tab.testState && tab.testState.problem === problem ? tab.testState.results : null);
        const list = Array.isArray(owned) ? owned.slice() : [];
        const index = problem.tests.indexOf(test);   // -1: deleted meanwhile
        if (index >= 0) {
            tagTestResult(result, index);
            const existingIdx = list.findIndex(r => r.testIndex === index);
            if (existingIdx >= 0) list.splice(existingIdx, 1, result);
            else list.push(result);

            if (storeTestResults(tab, problem, list)) {
                renderTestResults();
                switchTestCase(index);
            }
        }

        const timeStr = result.executionTime >= 1000
            ? (result.executionTime / 1000).toFixed(2) + 's'
            : result.executionTime + 'ms';

        if (result.status === 'AC') {
            log(`Single Test ${testIndex + 1}: AC (${timeStr})`, 'success');
            setStatus(`Test ${testIndex + 1}: AC`, 'success');
        } else if (result.status === 'RAN') {
            log(`Single Test ${testIndex + 1}: RAN (${timeStr}), no expected output`, 'info');
            setStatus(`Test ${testIndex + 1}: RAN`, '');
        } else {
            log(`Single Test ${testIndex + 1}: ${result.status} (${timeStr})`, result.status === 'WA' ? 'error' : 'warning');
            setStatus(`Test ${testIndex + 1}: ${result.status}`, 'warning');
        }

        // Sync status with explorer
        syncProblemStatusWithExplorer(tab, problem, list);
    } catch (e) {
        log(`Single test error: ${e.message}`, 'error');
        setStatus('Single Test Error', 'error');
    } finally {
        isBatchTesting = false;
        if (runBtn) runBtn.classList.remove('running');
    }
}

/** "23 ms", "1.01 s" for a test's run time. */
function formatTestTime(ms) {
    return ms >= 1000 ? (ms / 1000).toFixed(2) + ' s' : Math.round(ms) + ' ms';
}

/** Highlights the TESTS row of the test shown in the Input/Expected boxes (ccTestIndex). */
function markSelectedTestRow() {
    document.querySelectorAll('#tests-results-list .test-result-item').forEach(item => {
        item.classList.toggle('selected', Number(item.dataset.index) === ccTestIndex);
    });
}

function renderTestResults() {
    const container = document.getElementById('tests-results-list');
    const countEl = document.getElementById('test-results-count');

    if (!container) return;

    // Use ccProblem.tests as base if available, otherwise fall back to batch results
    const tests = ccProblem && ccProblem.tests ? ccProblem.tests : [];
    const results = batchTestResults || [];
    const resultOf = new Map();   // by test index; the first one counts, as find() had it
    for (const r of results) if (!resultOf.has(r.testIndex)) resultOf.set(r.testIndex, r);
    const total = tests.filter(t => !t.disabled).length;   // the tests a run covers

    // Counted as a run counts them: a test turned off after a run keeps its verdict in its row but
    // leaves the count ("Turn off passed tests" showed 2/1, 2 passed, 1 failed).
    const counted = [...resultOf.values()].filter(r => tests[r.testIndex] && !tests[r.testIndex].disabled);
    const passed = counted.filter(r => r.status === 'AC').length;
    const notJudged = counted.filter(r => r.status === 'RAN').length;   // no expected output
    const executed = counted.length;


    if (countEl) {
        // Show Passed/Total if run, or just Total count if not
        if (executed > 0) {
            countEl.textContent = `${passed}/${total}`;
        } else {
            countEl.textContent = String(total);
        }
        countEl.style.display = tests.length > 0 ? 'inline' : 'none';
    }

    let html = '';

    // Summary if run
    if (executed > 0) {
        const allPassed = passed === total && total > 0;
        const totalTime = counted.reduce((s, r) => s + (r.executionTime || 0), 0);
        const summaryClass = allPassed ? 'test-results-summary all-passed' : 'test-results-summary has-failed';
        // One segment per test, in its verdict's color.
        const bar = tests.flatMap((t, idx) => {
            if (t.disabled) return [];
            const r = resultOf.get(idx);
            return [`<span class="${r ? escHtml(r.status) : 'pending'}"></span>`];
        }).join('');
        html += `
                <div class="${summaryClass}">
                    <span class="test-summary-ratio">${passed}/${total}</span>
                    <span class="test-summary-stat passed">✓ ${passed} passed</span>
                    <span class="test-summary-stat failed">✗ ${executed - passed - notJudged} failed</span>
                    ${notJudged ? `<span class="test-summary-stat">${notJudged} not judged</span>` : ''}
                    <span class="test-summary-stat total">${formatTestTime(totalTime)}</span>
                    <div class="test-summary-bar">${bar}</div>
                </div>
                `;
    }

    // List Tests
    const tab = App.tabs.find(t => t.id === getPreferredTabId());
    tests.forEach((test, idx) => {
        // Find result for this test index
        const result = resultOf.get(idx);

        let status = test.disabled ? 'OFF' : 'PENDING';
        let timeStr = '';
        let memStr = '';
        let details = '';
        let statusClass = test.disabled ? 'off' : 'pending';

        if (result) {
            status = result.status;
            statusClass = result.status;
            timeStr = formatTestTime(result.executionTime || 0);
            if (result.peakMemoryKB > 0) memStr = (result.peakMemoryKB / 1024).toFixed(1) + ' MB';
            details = translateTestDetails(result);
        } else {
            // Format sample inputs for display if no result
            const inputPreview = (test.input || '').replace(/\n/g, ' ').substring(0, 20);
            details = test.inputPath ? `File: ${test.source || test.inputPath}`
                : inputPreview ? `In: ${inputPreview}...` : 'Empty input';
        }

        const isAC = result && result.status === 'AC';
        const selected = typeof ccTestIndex === 'number' && ccTestIndex === idx;
        const itemClass = `test-result-item status-${escHtml(statusClass)}${isAC ? ' item-ac' : ''}${test.disabled ? ' item-off' : ''}${selected ? ' selected' : ''}`;

        html += `
                <div class="${itemClass}" data-index="${idx}">
                    <input type="checkbox" class="test-enable" data-enable-index="${idx}" ${test.disabled ? '' : 'checked'}
                        title="Include in Run All" aria-label="Include in Run All">
                    <span class="test-result-status ${escHtml(statusClass)}">${escHtml(status)}</span>
                    <div class="test-result-info">
                        <span class="test-result-title">Test ${idx + 1}</span>
                        <span class="test-result-details" title="${escHtml(details)}">${escHtml(details)}</span>
                    </div>
                    <span class="test-result-meta">
                        <span class="test-result-time">${timeStr}</span>
                        <span class="test-result-mem">${memStr}</span>
                    </span>
                    <div class="test-row-actions">
                    <button class="test-run-btn" data-run-index="${idx}" title="Run this test case">
                        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2">
                            <polygon points="8 5 19 12 8 19 8 5"></polygon>
                        </svg>
                    </button>
                    ${TestRowTools.buttons(tab, result)}
                    ${result && result.status !== 'AC' && hasTestOutput(result) ? `<button type="button" class="test-tool-btn test-use-output" data-use-output="${idx}" title="Use this output as expected" aria-label="Use this output as expected">
                        <svg class="ico" width="16" height="16" viewBox="0 0 256 256" aria-hidden="true"><use href="#i-download-simple"/></svg>
                    </button>` : ''}
                    <button class="test-delete-btn" data-delete-index="${idx}" title="Delete this test case">
                        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2">
                            <polyline points="3 6 5 6 21 6"></polyline>
                            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                        </svg>
                    </button>
                    </div>
                </div>
                `;
    });

    // Add "Add Test" button
    html += `
            <div class="test-result-add-btn" id="btn-list-add-test">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2">
                    <line x1="12" y1="5" x2="12" y2="19"></line>
                    <line x1="5" y1="12" x2="19" y2="12"></line>
                </svg>
                Add New Test Case
            </div>
        `;

    container.innerHTML = html;
    container.classList.toggle('hide-ac', !!ccProblem?.hideAC);
    bindTestResults(container);
    renderIOAllTests();
}

/** One set of listeners for all the rows: they are drawn anew after every run and tab switch. */
function bindTestResults(container) {
    if (container.dataset.bound) return;
    container.dataset.bound = '1';
    container.addEventListener('change', e => {
        const box = e.target.closest('.test-enable');
        if (box) setTestEnabled(Number(box.dataset.enableIndex), box.checked);
    });
    container.addEventListener('click', e => {
        const at = selector => e.target.closest(selector);
        const item = at('.test-result-item');
        if (!item) {
            if (at('#btn-list-add-test')) addTestCaseForEditing();
            return;
        }
        const index = Number(item.dataset.index);
        const tool = at('.test-tool-btn[data-test-tool]');
        const button = tool || at('.test-enable, .test-use-output, .test-run-btn, .test-delete-btn');
        if (button) e.stopPropagation();
        if (tool) TestRowTools.runAction(tool.dataset.testTool, index);
        else if (at('.test-use-output')) useOutputAsExpected(index);
        else if (at('.test-run-btn')) runSingleTestByIndex(index);
        else if (at('.test-delete-btn')) deleteTestCaseByIndex(index);
        else if (!button && ccProblem && ccProblem.tests[index]) {
            switchTestCase(index);
            Dock.show('io');
        }
    });
}

function showTestsTab() {
    if (!ccProblem) ccProblem = { name: 'Manual Problem', tests: [] };
    Dock.show('tests');
    renderTestResults();
}

/**
 * How a test is judged besides its time limit: the problem's memory limit (Competitive Companion
 * sends one), else the one in Settings › Execution (0 = none); and the output comparison.
 */
function judgeOptions(problem) {
    const fromProblem = Number(problem && problem.memoryLimit);
    const fromSettings = Number(App.settings.execution.memoryLimitMB ?? 256);
    return {
        memoryLimit: fromProblem > 0 ? fromProblem : (fromSettings > 0 ? fromSettings : 0),
        compare: typeof checkerCompareMode === 'function' ? checkerCompareMode(problem) : 'tokens'
    };
}

/**
 * A test's details in the interface language. They are built in the main process from fixed
 * English pieces (crash name and cause from app/shared/exit-codes.js, verdict texts), which have
 * locale entries; the values around them (exit code, stderr) stay as they are.
 */
function translateTestDetails(result) {
    let text = result.details || '';
    if (typeof I18n === 'undefined' || !text) return text;
    // Whole templates with a folder or a size in them (locale files).
    if (/^(The program built a moment ago is gone|Windows or an antivirus blocked|Expected output file is too large|Test file not found:|Cannot read this file:)/.test(text)) return I18n.t(text);
    const pieces = [result.crash && result.crash.name, result.crash && result.crash.hint, result.startErrorMessage,
        'Runtime error', 'Time limit exceeded', 'Memory limit exceeded', 'No expected output to compare with',
        'Output limit exceeded (more than 16 MB printed)', 'Wrong answer', 'Partial points', 'Checker failed',
        'Expected output file changed during the test'];
    for (const piece of pieces) {
        if (piece && text.includes(piece)) text = text.replace(piece, I18n.t(piece));
    }
    return text;
}

/**
 * @param {{judge?: boolean}} [options] judge: for Run All Tests and single tests. Judges compile
 *   with -O2, and STL-heavy code runs ~3x slower at -O0 (sort + set + map + Dijkstra on n = 2e5
 *   with the bundled GCC: 760-870 ms at -O0, 270-330 ms at -O2), so a time verdict from the
 *   default -O0 build misled. The tests get -O2 unless a higher level is set.
 */
function buildCompileFlags(options = {}) {
    const flags = [];
    if (App.settings.compiler.cppStandard) {
        flags.push(`-std=${App.settings.compiler.cppStandard}`);
        if (['c++23', 'c++26'].includes(App.settings.compiler.cppStandard)) {
            flags.push('-lstdc++exp');
        }
    }

    const hasUserOptimization = !!App.settings.compiler.optimization;

    if (options.judge && (!hasUserOptimization || App.settings.compiler.optimization === '-O0')) {
        flags.push('-O2');
    } else if (hasUserOptimization) {
        flags.push(App.settings.compiler.optimization);
    } else {
        flags.push('-O0', '-g0');
    }

    if (App.settings.compiler.warnings) {
        flags.push('-Wall', '-Wextra');
    }

    // Windows gives a program 2 MB of stack, so a DFS 100,000 levels deep (a path-shaped tree,
    // n = 1e5) crashes with 0xC00000FD here while Codeforces, which allows 256 MB, accepts it.
    // Only address space is reserved; memory is used as the stack actually grows. Before the
    // extra flags, so a user's own -Wl,--stack=… wins (ld takes the last one).
    // macOS gives 8 MB and its linker spells the option differently. Linux takes the stack size
    // from a limit, which the run launcher sets (run-launcher.js), so no flag is needed there.
    if (App.settings.compiler.largeStack !== false) {
        if (IS_MAC_UI) flags.push('-Wl,-stack_size,0x10000000');
        else if (/^win/i.test(navigator.platform || '')) flags.push('-Wl,--stack=268435456');
    }

    if (App.settings.compiler.extraFlags) {
        flags.push(App.settings.compiler.extraFlags.trim());
    }

    return flags.join(' ');
}


initBatchTesting();
