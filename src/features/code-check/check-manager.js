/** CodeCheck follows the focused tab. Two panes sharing a model share one check.
 *  Keep results separate from App.problems, which belongs to builds and syntax checks.
 */
const CodeCheck = (() => {
    // Bound the decoration work on the editor thread. The panel keeps every result.
    const markerLimit = 500;
    const entries = new Map(); // Monaco model -> timers, raw metrics and their current presentation
    let ready = false;
    let visible = false;
    let displayedModel = null;
    let lastView = null;
    let worker = null;
    let serial = 0;

    function activeTab() {
        const tab = getTabForModel(getActiveEditor()?.getModel());
        return tab && tab.id === getPreferredTabId() && isCppTab(tab) && tab.model.getLanguageId() === 'cpp'
            ? tab : null;
    }

    function draw() {
        if (!ready) return;
        const tab = activeTab();
        const entry = entries.get(tab?.model);
        const view = {
            name: tab?.name || '',
            mode: entry?.mode || 'full',
            status: tab ? entry?.status || 'idle' : 'unsupported',
            report: entry?.report || null,
            visible
        };
        // Typing resets the debounce timer a lot more often than it changes the UI.
        if (lastView && Object.keys(view).every(key => view[key] === lastView[key])) return;
        lastView = view;
        CodeCheckUI.render(view);
    }

    function setMarkers(entry) {
        const { model, report } = entry;
        const issues = report && App.settings.codeCheck.markers ? report.issues : [];
        if (model.isDisposed() || (!entry.marked && !issues.length)) return;
        const { Error, Warning, Info } = monaco.MarkerSeverity;
        monaco.editor.setModelMarkers(model, 'code-check', issues.slice(0, markerLimit).map(issue => ({
            source: 'CodeCheck',
            message: issue.message,
            severity: issue.severity === 'error' ? Error : issue.severity === 'warning' ? Warning : Info,
            startLineNumber: issue.line, startColumn: issue.col,
            endLineNumber: issue.endLine, endColumn: issue.endCol
        })));
        entry.marked = !!issues.length;
    }

    function invalidate(entry) {
        clearTimeout(entry.timer);
        entry.request = null;
        entry.raw = entry.report = null;
        entry.status = 'idle';
        setMarkers(entry);
    }

    function stopWorker() {
        worker?.terminate();
        worker = null;
    }

    function releaseWorkerIfIdle() {
        if (!worker || (entries.size && App.settings.codeCheck.live)) return;
        for (const entry of entries.values()) if (entry.request) return;
        stopWorker();
    }

    function release(entry) {
        invalidate(entry);
        entries.delete(entry.model);
        for (const subscription of entry.subscriptions) subscription.dispose();
        releaseWorkerIfIdle();
    }

    function track(tab) {
        const model = tab.model;
        if (entries.has(model)) return entries.get(model);
        const entry = { tab, model, status: 'idle' };
        entries.set(model, entry);
        entry.subscriptions = [
            model.onDidChangeContent(() => {
                if (!App.settings.codeCheck.live) release(entry);
                else {
                    invalidate(entry);
                    if (activeTab() === tab) schedule(entry);
                }
                draw();
            }),
            model.onDidChangeLanguage(() => {
                if (model.getLanguageId() !== 'cpp') release(entry);
                draw();
            }),
            model.onWillDispose(() => release(entry))
        ];
        return entry;
    }

    function schedule(entry) {
        clearTimeout(entry.timer);
        entry.status = 'pending';
        entry.mode = 'live';
        entry.timer = setTimeout(() => {
            if (activeTab() === entry.tab) start(entry, 'live');
            else entry.status = 'idle'; // Will be scheduled again when this tab gets focus.
        }, App.settings.codeCheck.delay);
    }

    function evaluate(entry) {
        entry.report = CodeCheckRules.evaluate(entry.raw, App.settings.codeCheck);
        if (App.settings.codeCheck.markers && entry.report.issues.length > markerLimit) {
            entry.report.markerLimit = markerLimit;
        }
        entry.status = 'ready';
        setMarkers(entry);
    }

    function failed(reason) {
        console.error('[CodeCheck]', reason);
        stopWorker();
        for (const entry of entries.values()) {
            if (entry.status !== 'running') continue;
            invalidate(entry);
            entry.status = 'error';
        }
        draw();
    }

    function receive({ data }) {
        const entry = [...entries.values()].find(item => item.request === data.id);
        if (!entry) return; // edited, closed, disabled or superseded
        if (data.error) return failed(data.error);
        entry.request = null;
        releaseWorkerIfIdle();
        const { tab, model, version } = entry;
        if (model.isDisposed() || tab.model !== model || !isCppTab(tab) || model.getVersionId() !== version) {
            invalidate(entry);
            return;
        }
        entry.raw = data.raw;
        evaluate(entry);
        draw();
    }

    function start(entry, mode) {
        invalidate(entry);
        entry.mode = mode;
        entry.status = 'running';
        entry.version = entry.model.getVersionId();
        entry.request = ++serial;
        try {
            if (!worker) {
                worker = new Worker(new URL('features/code-check/check-worker.js', document.baseURI),
                    { type: 'module', name: 'CodeCheck' });
                worker.onmessage = receive;
                worker.onerror = worker.onmessageerror = failed;
            }
            // Read the buffer on demand, or after the live-check delay.
            worker.postMessage({ id: entry.request, source: entry.model.getValue() });
        } catch (error) {
            failed(error);
        }
        draw();
    }

    function sync() {
        if (!ready) return;
        const tab = activeTab();
        // renderTabs also runs on edits, renames and saves. Only entering the
        // visible panel or switching documents should trigger an on-demand check.
        const model = visible && tab ? tab.model : null;
        const entering = model && displayedModel !== model;
        displayedModel = model;
        if (tab && App.settings.codeCheck.live) {
            const entry = track(tab);
            if (entry.status === 'idle') schedule(entry);
        } else if (entering && !entries.has(model)) start(track(tab), 'full');
        draw();
    }

    function applySettings() {
        if (!ready) return;
        lastView = null;
        for (const entry of entries.values()) {
            if (!App.settings.codeCheck.live && entry.mode === 'live') release(entry);
            else if (entry.raw) evaluate(entry); // Re-score and translate without parsing again.
            else if (entry.status === 'pending') schedule(entry);
        }
        releaseWorkerIfIdle();
        sync();
    }

    async function runFull() {
        if (!ready) await ensureMonaco();
        const tab = activeTab();
        // Start before showing the dock so onShow sees the same in-flight request.
        if (tab) {
            const entry = track(tab);
            if (entry.status !== 'running') start(entry, 'full');
        }
        Dock.show('codeCheck');
    }

    function reveal(item) {
        const tab = activeTab();
        const entry = entries.get(tab?.model);
        const report = entry?.report;
        if (!report || entry.version !== tab.model.getVersionId()) return;
        if (!report.issues.includes(item) && !report.functions.includes(item)) return;
        const editor = getActiveEditor();
        editor.revealLineInCenterIfOutsideViewport(item.line);
        editor.setPosition({ lineNumber: item.line, column: item.col });
        editor.focus();
    }

    return {
        init() { ready = true; sync(); },
        sync, runFull, applySettings, reveal,
        onShow() { visible = true; sync(); },
        onHide() { visible = false; displayedModel = null; draw(); }
    };
})();
