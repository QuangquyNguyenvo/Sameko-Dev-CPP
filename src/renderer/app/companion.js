/**
 * Sameko Dev C++ IDE - renderer: Competitive Companion, test-case state per tab, test navigation.
 *
 * One of the files that used to be the single renderer/app.js. They are plain
 * <script> files sharing one global scope and are loaded by index.html in a
 * fixed order (see CODEBASE.md); nothing here may run at load time that needs
 * a function from a later file.
 */

// ============================================================================
// COMPETITIVE COMPANION
// ============================================================================
let ccConnected = false;
// The problem/test cases, selected test and last results of the ACTIVE tab.
// They are swapped in and out by setActive() (saveTestStateToTab /
// loadTestStateFromTab), so each tab keeps its own set.
let ccProblem = null;
let ccTestIndex = 0;
let ccHasReceivedProblem = false;

function saveTestStateToTab(tab) {
    if (!tab) return;
    tab.testState = (ccProblem || batchTestResults.length)
        ? { problem: ccProblem, index: ccTestIndex, results: batchTestResults }
        : null;
}

function loadTestStateFromTab(tab) {
    const st = tab && tab.testState;
    ccProblem = st ? st.problem : null;
    ccTestIndex = st ? (st.index ?? 0) : 0;   // -1: no test selected (boxes are the user's own)
    batchTestResults = st ? (st.results || []) : [];
    const count = ccProblem?.tests?.length || 0;
    if (count > 0) ccTestIndex = Math.min(ccTestIndex, count - 1);
    updateTestNavUI();
    renderTestResults();
    // The STRESS tab lists the files next to the focused tab (stress-test.js).
    if (typeof onStressTabChanged === 'function') onStressTabChanged();
    // The checker selects show this tab's problem and the checkers next to it (checker.js).
    if (typeof refreshCheckerFiles === 'function') refreshCheckerFiles();
    // The verdict chip shows this tab's last submission (oj-submit.js).
    if (typeof renderOjVerdictChip === 'function') renderOjVerdictChip();
    if (typeof renderStopwatch === 'function') renderStopwatch();

    // Show the selected test (and its last result) without taking keyboard
    // focus away from the editor — this runs on every tab switch.
    const inputArea = document.getElementById('input-area');
    const expectedArea = document.getElementById('expected-area');
    const diffDisplay = document.getElementById('expected-diff');
    if (count > 0 && ccTestIndex >= 0) {
        const test = ccProblem.tests[ccTestIndex];
        showTestInBoxes(test);
        const result = batchTestResults.find(r => r.testIndex === ccTestIndex);
        if (result && showTestRunResult(test, result)) return;
    } else {
        showTestInBoxes(null);
    }
    if (expectedArea && diffDisplay) {
        expectedArea.style.display = 'block';
        diffDisplay.style.display = 'none';
    }
}

function initCompetitiveCompanion() {
    const btn = document.getElementById('btn-cc');
    if (!btn) return;


    ccHasReceivedProblem = App.settings?.oj?.verified || false;


    startCCServer(true);


    btn.onclick = () => {
        showCCPopup();
    };


    document.getElementById('btn-prev-test')?.addEventListener('click', prevTestCase);
    document.getElementById('btn-next-test')?.addEventListener('click', nextTestCase);
    const navLabel = document.getElementById('test-nav-label');
    navLabel?.addEventListener('click', toggleTestSelection);
    navLabel?.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleTestSelection(); }
    });
    document.getElementById('btn-add-test')?.addEventListener('click', () => addTestCase());
    document.getElementById('btn-delete-test')?.addEventListener('click', deleteTestCase);

    TestRowTools.init();

    // Save changes to current test case
    const inputArea = document.getElementById('input-area');
    const expectedArea = document.getElementById('expected-area');

    const saveCurrentTest = () => {
        if (ccProblem && ccProblem.tests && ccProblem.tests[ccTestIndex]) {
            storeBoxesInTest(ccProblem.tests[ccTestIndex]);
        }
        scheduleSessionSave();
    };

    inputArea?.addEventListener('input', saveCurrentTest);
    expectedArea?.addEventListener('input', saveCurrentTest);


    document.getElementById('cc-close')?.addEventListener('click', hideCCPopup);
    document.getElementById('cc-retry-server')?.addEventListener('click', () => startCCServer(false));
    document.getElementById('cc-install')?.addEventListener('click', () => {
        window.electronAPI?.ccOpenExtensionPage?.();
        hideCCPopup();
    });

    const importTargetSelect = document.getElementById('cc-import-target');
    const importMergeSelect = document.getElementById('cc-import-merge');
    const importMergeRow = document.getElementById('cc-import-merge-row');
    const afterImportSelect = document.getElementById('cc-after-import');

    if (!App.settings.oj) App.settings.oj = {};
    if (!App.settings.oj.importTarget) App.settings.oj.importTarget = 'new-tab';
    if (!App.settings.oj.importMerge) App.settings.oj.importMerge = 'replace';

    const updateCCImportUI = () => {
        if (importTargetSelect) importTargetSelect.value = App.settings.oj.importTarget || 'new-tab';
        if (importMergeSelect) importMergeSelect.value = App.settings.oj.importMerge || 'replace';
        if (afterImportSelect) afterImportSelect.value = App.settings.oj.afterImport === 'first-test' ? 'first-test' : 'keep-input';
        if (importMergeRow) {
            importMergeRow.style.display = (App.settings.oj.importTarget === 'current-tab') ? 'flex' : 'none';
        }
    };

    importTargetSelect?.addEventListener('change', () => {
        App.settings.oj.importTarget = importTargetSelect.value;
        updateCCImportUI();
        saveSettings();
    });

    importMergeSelect?.addEventListener('change', () => {
        App.settings.oj.importMerge = importMergeSelect.value;
        saveSettings();
    });

    afterImportSelect?.addEventListener('change', () => {
        App.settings.oj.afterImport = afterImportSelect.value;
        saveSettings();
    });

    updateCCImportUI();

    document.getElementById('cc-overlay')?.addEventListener('click', (e) => {
        if (e.target.id === 'cc-overlay') hideCCPopup();
    });

    window.electronAPI?.onProblemReceived?.(handleProblemReceived);
}

function addTestCase(input = '') {
    if (!ccProblem) {
        ccProblem = { name: 'Manual Problem', tests: [] };
    }
    if (!ccProblem.tests) ccProblem.tests = [];

    // Save current before adding
    const inputArea = document.getElementById('input-area');
    const expectedArea = document.getElementById('expected-area');
    if (ccProblem.tests.length > 0 && ccProblem.tests[ccTestIndex]) {
        storeBoxesInTest(ccProblem.tests[ccTestIndex]);
    } else if (inputArea.value || expectedArea.value) {
        // No test selected (none yet, or after an import or a restored session) but text in the
        // boxes: keep it as a test of its own instead of losing it to the new empty one.
        ccProblem.tests.push({
            input: inputArea.value,
            output: expectedArea.value
        });
    }

    ccProblem.tests.push({ input, output: '' });
    resetTestRunResults();
    ccTestIndex = ccProblem.tests.length - 1;
    switchTestCase(ccTestIndex);
    updateTestNavUI();
    renderTestResults(); // Refresh list
    touchProblem();
    log(`Test Case ${ccTestIndex + 1} added`, 'info');
}

function addTestCaseForEditing(input = '') {
    addTestCase(input);
    if (input && getTabInputFile(getPreferredTabId())) setInputFile(null);
    Dock.show('io');
}

/** Asks, then says where the test is by now; -1 when it stays, or another problem arrived meanwhile. */
async function confirmDeleteTest(index) {
    const problem = ccProblem;
    const test = problem.tests[index];
    const confirmed = await showConfirmDialog({
        title: 'Delete Test Case',
        message: `Delete Test Case ${index + 1}?`,
        confirmText: 'Delete',
        danger: true
    });
    return confirmed && ccProblem === problem ? problem.tests.indexOf(test) : -1;
}

async function deleteTestCase() {
    if (!ccProblem || !ccProblem.tests || ccProblem.tests.length === 0 || ccTestIndex < 0) return;

    const deleted = await confirmDeleteTest(ccTestIndex);
    if (deleted < 0) return;

    ccTestIndex = deleted;
    ccProblem.tests.splice(deleted, 1);
    resetTestRunResults();

    if (ccProblem.tests.length === 0) {
        unselectTestCase();
    } else {
        ccTestIndex = Math.max(0, ccTestIndex - 1);
        switchTestCase(ccTestIndex);
    }
    updateTestNavUI();
    renderTestResults();
    touchProblem();

    setTimeout(() => {
        if (App.editor) App.editor.focus();
    }, 50);
}

async function deleteTestCaseByIndex(index) {
    if (!ccProblem || !ccProblem.tests || index < 0 || index >= ccProblem.tests.length) return;

    index = await confirmDeleteTest(index);
    if (index < 0) return;

    ccProblem.tests.splice(index, 1);
    resetTestRunResults();

    if (ccProblem.tests.length === 0) {
        if (ccTestIndex >= 0) unselectTestCase();
    } else {
        // The selected test stays selected; if it is the deleted one, the next takes its place.
        if (ccTestIndex > index || ccTestIndex >= ccProblem.tests.length) ccTestIndex--;
        switchTestCase(ccTestIndex);
    }
    updateTestNavUI();
    renderTestResults();
    touchProblem();

    setTimeout(() => {
        if (App.editor) App.editor.focus();
    }, 50);
}

async function deleteAllTestCases() {
    if (!ccProblem || !ccProblem.tests || ccProblem.tests.length === 0) return;

    const { tests } = ccProblem;
    const confirmed = await showConfirmDialog({
        title: 'Delete All Test Cases',
        message: `Delete all ${ccProblem.tests.length} test cases? This action cannot be undone.`,
        confirmText: 'Delete All',
        danger: true
    });
    if (!confirmed || ccProblem?.tests !== tests) return;   // other tests arrived meanwhile

    ccProblem.tests = [];
    if (ccTestIndex >= 0) unselectTestCase();

    resetTestRunResults();
    updateTestNavUI();
    renderTestResults();

    setTimeout(() => {
        if (App.editor) App.editor.focus();
    }, 50);

    touchProblem();
    log('All test cases deleted', 'info');
}

function showCCPopup() {
    document.getElementById('cc-overlay')?.classList.add('show');
    document.getElementById('btn-cc')?.classList.add('active');
}

function hideCCPopup() {
    document.getElementById('cc-overlay')?.classList.remove('show');
    document.getElementById('btn-cc')?.classList.remove('active');
}

function setCCPortWarning(port, message) {
    const btn = document.getElementById('btn-cc');
    const warnBadge = document.getElementById('btn-cc-warn');
    const banner = document.getElementById('cc-port-warning');
    const bannerText = document.getElementById('cc-port-warning-text');

    if (port) {
        if (warnBadge) warnBadge.classList.remove('hidden');
        if (btn) {
            btn.classList.add('cc-warning');
            btn.title = message || `Competitive Companion port ${port} is already in use — click to retry`;
        }
        if (bannerText) {
            bannerText.textContent = message
                || `Port ${port} is already in use by another app (such as VS Code CPH). Close the other app, then click Retry.`;
        }
        if (banner) banner.hidden = false;
    } else {
        if (warnBadge) warnBadge.classList.add('hidden');
        if (btn) {
            btn.classList.remove('cc-warning');
            btn.title = 'Get test cases from Online Judge';
        }
        if (banner) banner.hidden = true;
    }
}

async function startCCServer(silent = false) {
    const btn = document.getElementById('btn-cc');
    if (!btn || !window.electronAPI?.ccStartServer) return;

    const hadWarning = btn.classList.contains('cc-warning');

    try {
        const result = await window.electronAPI.ccStartServer();

        if (result?.success) {
            ccConnected = true;
            setCCPortWarning(null);

            if (!silent) {
                log('OJ: Ready to receive test cases', 'success');
                if (hadWarning && typeof showToast === 'function') {
                    showToast('Competitive Companion is now connected.', 'success');
                }

                if (!ccHasReceivedProblem) {
                    log('    Install extension: Chrome Web Store > "Competitive Companion"', 'info');
                    log('    Then go to VNOI/Codeforces and click the extension icon', 'info');
                }
            }
        } else {
            ccConnected = false;
            const port = result?.port || 27121;
            const isPortInUse = result?.code === 'EADDRINUSE' || /EADDRINUSE/i.test(result?.error || '');
            const msg = isPortInUse
                ? `Port ${port} is already in use by another app (e.g. VS Code CPH). Close it and click Retry in "Get Tests from OJ".`
                : `Unable to start Competitive Companion server on port ${port}${result?.error ? `: ${result.error}` : ''}.`;

            setCCPortWarning(port, msg);

            // Always surface port conflicts, even on silent startup, so users know why
            // Competitive Companion isn't sending problems into Sameko.
            if (isPortInUse || !silent) {
                log(`OJ: ${msg}`, 'warning');
                if (typeof showToast === 'function') {
                    showToast(msg, 'warning');
                }
            }
        }
    } catch (e) {
        console.error('CC Server error:', e);
    }
}

// Competitive Companion sends a contest's problems one after another, the next as soon as the app
// has answered, before the last one's file is written. Imported side by side, the first contest
// made two "Fetched Problems" categories and its tabs came out of order (B before A).
let problemImports = Promise.resolve();

function handleProblemReceived(problem) {
    const imported = problemImports.then(() => importReceivedProblem(problem));
    problemImports = imported.catch(() => { });
    return imported;
}

async function importReceivedProblem(problem) {
    // From the Sameko extension (oj-submit.js): drop the transport fields, and a problem sent
    // automatically for a page an open tab already has. An automatic one leaves the panels and focus alone.
    const quiet = problem?.auto === true;
    if (problem?.via === 'sameko') {
        problem = ojAcceptProblem(problem);
        if (!problem) return;
    }

    if (!ccHasReceivedProblem) {
        ccHasReceivedProblem = true;
        if (!App.settings.oj) App.settings.oj = {};
        App.settings.oj.verified = true;
        saveSettings();
    }

    const importTarget = App.settings.oj?.importTarget || 'new-tab';
    const importMerge = App.settings.oj?.importMerge || 'replace';
    const useCurrentTab = importTarget === 'current-tab' && App.activeTabId && App.tabs.length > 0;

    if (useCurrentTab) {
        // Import tests into the current active tab \u2014 don't create a new tab
        if (importMerge === 'append' && ccProblem && ccProblem.tests) {
            // Append new tests to existing ones
            ccProblem.tests = ccProblem.tests.concat(problem.tests || []);
            ccProblem.name = problem.name;
            ccProblem.timeLimit = problem.timeLimit;
            ccProblem.memoryLimit = problem.memoryLimit;
            ccProblem.url = problem.url;
            ccProblem.group = problem.group;
        } else {
            // Replace all tests
            ccProblem = problem;
            renderStopwatch();   // the new problem has its own time
        }
        ccTestIndex = -1;
    } else {
        // Create a new tab that owns this problem's tests (setActive() below
        // makes them the live ones).

        const removeVietnameseDiacritics = (str) => {
            return str
                .normalize('NFD')
                .replace(/[\u0300-\u036f]/g, '')
                .replace(/\u0111/g, 'd')
                .replace(/\u0110/g, 'D');
        };

        const safeName = removeVietnameseDiacritics(problem.name)
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '')
            .substring(0, 50);
        const fileName = safeName + '.cpp';

        const id = createRestoredTabId();
        const template = applyHeadComment(App.settings.template?.code || DEFAULT_CODE, problem);

        let targetPath = null;
        let finalFileName = fileName;

        if (typeof FileExplorer !== 'undefined' && FileExplorer.currentFolder) {
            // Find or create "Fetched Problems" category
            let targetCategory = FileExplorer.categories.find(c => c.name === 'Fetched Problems');
            if (!targetCategory) {
                const catId = 'cat_' + Date.now();
                const colors = ['#ff9800', '#2196f3', '#4caf50', '#e91e63', '#9c27b0', '#00bcd4'];
                const randomColor = colors[Math.floor(Math.random() * colors.length)];
                const folderPath = `${FileExplorer.currentFolder}/Fetched Problems`.replace(/\\/g, '/');

                // Create physical directory
                try {
                    if (window.electronAPI && window.electronAPI.createDirectory) {
                        await window.electronAPI.createDirectory(folderPath);
                    }
                } catch (err) {
                    console.error('Failed to create Fetched Problems folder:', err);
                }

                targetCategory = {
                    id: catId,
                    name: 'Fetched Problems',
                    type: 'collection',
                    color: randomColor,
                    folderPath: folderPath,
                    items: [],
                    createdAt: Date.now()
                };
                FileExplorer.categories.push(targetCategory);
                FileExplorer.saveState();
            }

            const folder = targetCategory.folderPath || FileExplorer.currentFolder;
            // Pick a free name from the folder listing. Reading each candidate failed for
            // files over 16 MB or unreadable ones, which then counted as free and were
            // overwritten with the template.
            let counter = 1;
            while (await FileExplorer.fileExistsIn(folder, finalFileName)) {
                counter++;
                finalFileName = `${safeName}_${counter}.cpp`;
            }
            targetPath = `${folder}/${finalFileName}`.replace(/\\/g, '/');

            // Save file physically to disk
            try {
                const r = await window.electronAPI.saveFile({ path: targetPath, content: template });
                if (r.success) {
                    // Add to category in file explorer
                    FileExplorer.addFileToCategory(targetCategory.id, targetPath, finalFileName.replace(/\.[^.]+$/, ''));
                    FileExplorer.saveState();

                    // Expose to file watcher
                    if (typeof startFileWatch === 'function') {
                        startFileWatch(targetPath);
                    }

                    // If FileExplorer is open, refresh it
                    if (typeof FileExplorer.refreshTree === 'function') {
                        await FileExplorer.refreshTree();
                    }
                } else {
                    // Not written: keep the problem as an unsaved tab instead of
                    // pointing it at a file that does not exist.
                    console.error('Failed to auto-save fetched problem:', r && r.error);
                    targetPath = null;
                }
            } catch (err) {
                console.error('Failed to auto-save fetched problem:', err);
                targetPath = null; // fallback to untitled tab
            }
        }

        App.tabs.push({
            id,
            name: targetPath ? finalFileName : fileName,
            path: targetPath,
            untitledHistoryKey: targetPath ? null : createUntitledHistoryKey(),
            content: template,
            original: targetPath ? template : '',
            modified: !targetPath,
            testState: { problem, index: -1, results: [] }
        });

        // setActive() saves the tab being left (text, scroll position, I/O
        // panels) and attaches this tab's own model; assigning activeTabId
        // directly used to skip all of that.
        setActive(id);
        updateUI();
    }

    // By default the tests go to the TESTS panel only. The Input / Expected boxes are left alone
    // and no test is selected, so Run still reads what the user types in the console; a test is
    // used when the user picks it (TESTS row, the arrows) or presses Run All. "After import ›
    // Select test 1" (#93) selects the first test instead, below.
    const testCount = ccProblem?.tests?.length || 0;
    ccTestIndex = -1;

    const focused = document.activeElement;
    // Clear any stale Expected/Actual comparison from a previous problem/run
    resetTestRunResults();

    updateTestNavUI();
    renderTestResults(); // Initialize list
    if (App.settings.oj?.afterImport === 'first-test' && testCount > 0) switchTestCase(0);
    if (quiet && focused?.isConnected && document.activeElement !== focused) focused.focus({ preventScroll: true });

    if (!quiet) Dock.open('io');

    const timeLimit = problem.timeLimit ? `${problem.timeLimit}ms` : '-';
    const memLimit = problem.memoryLimit ? `${problem.memoryLimit}MB` : '-';

    log(`[OJ] ${problem.name}`, 'success');
    log(`     ${testCount} test | ${timeLimit} | ${memLimit}`, 'info');
    if (useCurrentTab) {
        log(`     Imported to current tab (${importMerge})`, 'info');
    }

    // Update status
    setStatus(`${problem.name}`, 'success');

    const btn = document.getElementById('btn-cc');
    if (btn) {
        btn.classList.add('cc-flash');
        setTimeout(() => btn.classList.remove('cc-flash'), 1000);
    }

    setTimeout(() => {
        if (App.editor) {
            if (!quiet) App.editor.focus();
            App.editor.layout();
        }
    }, 100);
}

// Update test navigation UI
function updateTestNavUI() {
    const testNav = document.getElementById('test-nav');
    const testLabel = document.getElementById('test-nav-label');
    const runAllBtn = document.getElementById('btn-run-all-tests');
    const deleteBtn = document.getElementById('btn-delete-test');

    const testCount = ccProblem?.tests?.length || 0;

    // Show/hide Run All button in header
    if (runAllBtn) {
        runAllBtn.style.display = testCount > 0 ? 'flex' : 'none';
    }

    if (!testNav || !testLabel) return;

    // Always show nav if we have any tests, OR if we want to allow adding
    // Showing it always (except completely empty startup) allows adding
    const hasTests = testCount > 0;

    // But we need to allow adding manual tests even if none exist yet.
    // So we should check if I/O panel is open or file is open?
    // Let's just default to showing it if I/O is active? 
    // Actually, simply: If there are tests, show navigation. If not, show "Add" button only?
    // For simplicity, let's keep it visible but maybe simplified if 0 tests.

    if (hasTests) {
        testNav.style.display = 'flex';
        // "-/N": no test selected, Run uses the Input box as typed (not an empty "test 0").
        testLabel.textContent = `${ccTestIndex >= 0 ? ccTestIndex + 1 : '-'}/${testCount}`;
        testLabel.classList.toggle('off', ccTestIndex < 0);
        testLabel.title = I18n.t(ccTestIndex >= 0
            ? 'Click: no test, Run uses your own input (or type in the terminal)'
            : 'Click: back to the test');
        if (deleteBtn) deleteBtn.style.display = 'flex';
    } else {
        // Show only the "Add" button area?
        // For now, let's show it so user can click Add.
        testNav.style.display = 'flex';
        testLabel.textContent = '0/0';
        // Hide nav arrows if 0
        document.getElementById('btn-prev-test').style.display = 'none';
        document.getElementById('btn-next-test').style.display = 'none';
        if (deleteBtn) deleteBtn.style.display = 'none';
        return;
    }

    document.getElementById('btn-prev-test').style.display = 'flex';
    document.getElementById('btn-next-test').style.display = 'flex';
}


// What the boxes held while no test was selected, per tab ({ input, expected }): unselecting a test
// brings it back.
const ownInputByTab = new Map();
// The test that was selected before unselecting, per tab: selecting again returns to it.
const lastTestByTab = new Map();

/**
 * The test counter (1/3) as a switch: off, no test is selected and Run reads the Input box as the
 * user left it (empty: type in the terminal); on again, the test that was selected comes back.
 */
function toggleTestSelection() {
    const count = ccProblem?.tests?.length || 0;
    if (!count) return;
    if (ccTestIndex >= 0) unselectTestCase();
    else switchTestCase(Math.min(lastTestByTab.get(getPreferredTabId()) ?? 0, count - 1));
}

function unselectTestCase() {
    if (ccTestIndex >= 0) lastTestByTab.set(getPreferredTabId(), ccTestIndex);
    ccTestIndex = -1;
    showTestInBoxes(null);   // lets go of an input file the test had attached
    const inputArea = document.getElementById('input-area');
    const expectedArea = document.getElementById('expected-area');
    const own = ownInputByTab.get(getPreferredTabId());
    if (inputArea) inputArea.value = own?.input ?? '';
    if (expectedArea) {
        expectedArea.readOnly = false;
        expectedArea.value = own?.expected ?? '';
    }
    switchToExpectedEdit();
    updateTestNavUI();
    if (typeof markSelectedTestRow === 'function') markSelectedTestRow();
}

function typedBoxes() {
    return { input: document.getElementById('input-area')?.value || '', expected: document.getElementById('expected-area')?.value || '' };
}

/** The user's own text for the boxes of a tab, not a test's, or null: what a restart brings back. */
function ownBoxesOf(tab) {
    const live = tab.id === getPreferredTabId();
    const own = selectedTestOf(tab) ? ownInputByTab.get(tab.id) : live ? typedBoxes() : App.ioByTab[tab.id];
    const { input = '', expected = '' } = own || {};
    return (input || expected) && input.length + expected.length <= MAX_KEPT_BOXES ? { input, expected } : null;
}
const MAX_KEPT_BOXES = 256 * 1024;   // characters; the session is written every few seconds

function switchTestCase(index) {
    if (!ccProblem || !ccProblem.tests || index < 0 || index >= ccProblem.tests.length) return;

    if (ccTestIndex < 0) ownInputByTab.set(getPreferredTabId(), typedBoxes());
    ccTestIndex = index;
    const test = ccProblem.tests[index];

    showTestInBoxes(test);

    updateTestNavUI();
    if (typeof markSelectedTestRow === 'function') markSelectedTestRow();

    // Show diff if we have batch test result for this test
    const result = batchTestResults?.find(r => r.testIndex === index);
    // Reset to edit mode if no result
    if (!result || !showTestRunResult(test, result)) switchToExpectedEdit();
}

function showTestResultDiff(expectedText, actualText, accepted = false) {
    const diffDisplay = document.getElementById('expected-diff');
    const textarea = document.getElementById('expected-area');

    if (!String(expectedText || '').trim() && !String(actualText || '').trim()) {
        switchToExpectedEdit();
        return;
    }

    const diff = judgedDiff(ccProblem, expectedText, actualText, accepted);

    if (diffDisplay && textarea) {
        diffDisplay.innerHTML = diff.html;
        diffDisplay.style.display = 'block';
        textarea.style.display = 'none';
    }
}

// The arrows go round "-", 1 … N: "-" is no test, Run reads the Input box as the user typed it
// (empty: type in the terminal). It sits before test 1, so one step back from the first test
// checks the program by hand and one step forward compares it with the tests.
function nextTestCase() {
    const n = ccProblem?.tests?.length || 0;
    if (!n) return;
    if (ccTestIndex === n - 1) unselectTestCase();
    else switchTestCase(ccTestIndex + 1);
}

function prevTestCase() {
    const n = ccProblem?.tests?.length || 0;
    if (!n) return;
    if (ccTestIndex === 0) unselectTestCase();
    else switchTestCase(ccTestIndex < 0 ? n - 1 : ccTestIndex - 1);
}
