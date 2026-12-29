/**
 * Sameko Dev C++ IDE - renderer: Session checkpoint: save, restore prompt, reopening tabs.
 *
 * One of the files that used to be the single renderer/app.js. They are plain
 * <script> files sharing one global scope and are loaded by index.html in a
 * fixed order (see CODEBASE.md); nothing here may run at load time that needs
 * a function from a later file.
 */

// ============================================================================
// SESSION PERSISTENCE (Checkpoint for unsaved files)
// ============================================================================
const SESSION_STORAGE_KEY = 'ide-session-checkpoint';
const SESSION_SAVE_DEBOUNCE = 5000; // 5 seconds debounce
const SESSION_PERIODIC_INTERVAL = 30000; // 30 seconds periodic save
const SESSION_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const STARTUP_BEHAVIORS = Object.freeze({
    EMPTY: 'empty',
    REOPEN_SAVED: 'reopen-saved-tabs',
    RESTORE_PREVIOUS: 'restore-previous-session'
});

// NOTE: only 'JetBrains Mono' is bundled (src/assets/fonts.css). The others fall back to
// the generic monospace face when the user's OS doesn't ship them — very likely on Linux.
const BUILTIN_FONT_FAMILIES = new Set([
    "'JetBrains Mono', monospace",
    "'Fira Code', monospace",
    'Consolas, monospace',
    "'Cascadia Code', monospace"
]);
let sessionSaveTimer = null;
let sessionPeriodicTimer = null;
let sessionRestored = false;
let sessionRestorePending = false;   // the restore prompt is waiting for an answer
let pendingStoredSession = null;     // the last run's session while that prompt waits
// What session.json last received (a snapshot of everything but `timestamp`) and when. An
// unchanged session is not rewritten until the timestamp nears staleness, so an
// idle IDE no longer rewrites the file every 30 s.
const SESSION_REFRESH_AGE = 60 * 60 * 1000;
let lastSessionSnapshot = null;
let lastSessionWriteTime = 0;
let sessionWriteSeq = 0;
let sessionTexts = new WeakMap();   // model -> { version, text } read by the last checkpoint
let sessionClearGeneration = 0;

function normalizeTabPath(filePath) {
    return filePath ? pathKey(filePath) : null;
}

function createRestoredTabId() {
    return 'tab_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4);
}

function getStartupBehavior() {
    return App.settings?.startup?.behavior || DEFAULT_SETTINGS.startup.behavior;
}

/**
 * Read the session checkpoint. It lives in userData/state/session.json; a
 * checkpoint left in localStorage by an older version is picked up once.
 */
async function getStoredSession() {
    try {
        let session = null;
        if (window.electronAPI?.stateRead) session = await window.electronAPI.stateRead('session');
        if (!session) {
            const legacy = localStorage.getItem(SESSION_STORAGE_KEY);
            if (legacy) session = JSON.parse(legacy);
        }
        try { localStorage.removeItem(SESSION_STORAGE_KEY); } catch (_) { }

        if (!session || !Array.isArray(session.tabs) || session.tabs.length === 0) {
            clearSession();
            return null;
        }

        if (session.timestamp && (Date.now() - session.timestamp) > SESSION_MAX_AGE) {
            clearSession();
            return null;
        }

        return session;
    } catch (e) {
        console.error('[Session] Failed to parse stored session:', e);
        clearSession();
        return null;
    }
}

/** A saved tab that only the session has: changed text, or an untitled tab with tests typed for it. */
function onlyInSession(t) {
    return t.modified || (!t.path && ((t.content || '') !== (t.original || '') || t.tests?.tests?.length > 0));
}

function buildSessionRestoreSummary(session) {
    const unsavedTabs = session.tabs.filter(onlyInSession);
    const untitledCount = unsavedTabs.filter(t => !t.path).length;
    const modifiedCount = unsavedTabs.filter(t => t.path && t.modified).length;
    const parts = [];
    // Translated here, piece by piece: the page translator only sees the finished sentence,
    // whose counted parts no locale key matches (#74).
    const t = (s, ...a) => (typeof I18n !== 'undefined' ? I18n.t(s, ...a) : a.reduce((r, v, i) => r.replace(`{${i}}`, v), s));

    if (untitledCount > 0) parts.push(t(untitledCount > 1 ? '{0} unsaved files' : '{0} unsaved file', untitledCount));
    if (modifiedCount > 0) parts.push(t(modifiedCount > 1 ? '{0} modified files' : '{0} modified file', modifiedCount));

    if (parts.length > 1) return t('Your previous session contains {0} and {1}. Restore now?', ...parts);
    return parts.length ? t('Your previous session contains {0}. Restore now?', parts[0]) : t('Restore previous session?');
}

/** A problem worth keeping across a restart: it has tests, or a checker was chosen for it. */
function problemWorthSaving(p) {
    return !!(p && ((Array.isArray(p.tests) && p.tests.length) || p.checker || p.url || p.stopwatch));
}

function restoredTestState(tabData) {
    const p = tabData && tabData.tests;
    const isTime = value => Number.isFinite(value) && value >= 0;
    if (p?.stopwatch && !(isTime(p.stopwatch.ms) && isTime(p.stopwatch.startedAt))) delete p.stopwatch;
    if (!problemWorthSaving(p)) return null;
    if (!Array.isArray(p.tests)) p.tests = [];
    return { problem: p, index: -1, results: [] };   // no test selected: the Input box stays the user's
}

/** Gives a tab the tests it had before, unless it has some of its own by now. */
function giveTabItsTests(tab, state) {
    const focused = tab.id === getPreferredTabId();
    if (!state || problemWorthSaving(focused ? ccProblem : tab.testState?.problem)) return;
    tab.testState = state;
    if (focused) loadTestStateFromTab(tab);
}

/** The text the user had typed in the Input and Expected boxes, for the tab made from `tabData`. */
function restoreTabBoxes(tab, tabData) {
    const { input, expected } = tabData.boxes || {};
    if (typeof input === 'string' && typeof expected === 'string') App.ioByTab[tab.id] = { input, expected, inputFile: null };
}

/**
 * The file is already open in `existing` (opened again before Restore was
 * accepted): that tab shows the file on disk, so the last session's unsaved
 * text goes into a copy (the session file is deleted after this).
 * The tests go with that copy, else to the open tab.
 */
function recoverIntoCopy(existing, tabData, includeUnsaved) {
    const current = existing.model && !existing.model.isDisposed() ? existing.model.getValue() : existing.content;
    if (!includeUnsaved || !tabData.modified || tabData.content == null || tabData.content === current) {
        giveTabItsTests(existing, restoredTestState(tabData));
        return;
    }
    const name = tabData.name || existing.name;
    const dot = name.lastIndexOf('.');
    App.tabs.push({
        id: createRestoredTabId(),
        name: dot > 0 ? `${name.slice(0, dot)} (recovered)${name.slice(dot)}` : `${name} (recovered)`,
        path: null,
        untitledHistoryKey: createUntitledHistoryKey(),
        content: tabData.content,
        original: '',
        modified: true,
        testState: restoredTestState(tabData),
    });
}

async function reopenSessionTabs(session, { includeUnsaved }) {
    const restoredIds = new Map();

    for (const tabData of session.tabs) {
        const normalizedPath = normalizeTabPath(tabData.path);

        if (normalizedPath) {
            const existing = App.tabs.find(t => normalizeTabPath(t.path) === normalizedPath);
            if (existing) {
                restoredIds.set(tabData.id, existing.id);
                recoverIntoCopy(existing, tabData, includeUnsaved);
                continue;
            }

            try {
                let diskContent = '';
                if (window.electronAPI?.readFile) {
                    diskContent = await window.electronAPI.readFile(tabData.path);
                }
                // Opened by another route while the file was being read.
                const openedMeanwhile = App.tabs.find(t => normalizeTabPath(t.path) === normalizedPath);
                if (openedMeanwhile) {
                    restoredIds.set(tabData.id, openedMeanwhile.id);
                    recoverIntoCopy(openedMeanwhile, tabData, includeUnsaved);
                    continue;
                }

                const isModified = includeUnsaved && tabData.modified && tabData.content != null;
                const restoredTab = {
                    id: createRestoredTabId(),
                    name: tabData.name,
                    path: tabData.path,
                    untitledHistoryKey: tabData.untitledHistoryKey || null,
                    content: isModified ? tabData.content : diskContent,
                    original: diskContent,
                    modified: isModified,
                    testState: restoredTestState(tabData),
                };

                App.tabs.push(restoredTab);
                restoreTabBoxes(restoredTab, tabData);
                restoredIds.set(tabData.id, restoredTab.id);
                startFileWatch(tabData.path);
            } catch (_) {
                if (!includeUnsaved || tabData.content == null) continue;

                const fallbackTab = {
                    id: createRestoredTabId(),
                    name: tabData.name,
                    path: null,
                    untitledHistoryKey: tabData.untitledHistoryKey || createUntitledHistoryKey(),
                    content: tabData.content,
                    original: '',
                    modified: true,
                    testState: restoredTestState(tabData),
                };

                App.tabs.push(fallbackTab);
                restoreTabBoxes(fallbackTab, tabData);
                restoredIds.set(tabData.id, fallbackTab.id);
            }
            continue;
        }

        if (!includeUnsaved || !onlyInSession(tabData)) continue;

        const restoredTab = {
            id: createRestoredTabId(),
            name: tabData.name,
            path: null,
            untitledHistoryKey: tabData.untitledHistoryKey || createUntitledHistoryKey(),
            content: tabData.content || '',
            original: tabData.original || '',
            modified: tabData.modified ?? true,
            testState: restoredTestState(tabData),
        };

        App.tabs.push(restoredTab);
        restoreTabBoxes(restoredTab, tabData);
        restoredIds.set(tabData.id, restoredTab.id);
    }

    const preferredActiveId = restoredIds.get(session.activeTabId) || App.tabs[0]?.id || null;
    if (preferredActiveId) {
        setActive(preferredActiveId);
    }

    // Split view comes back too, once the editor exists (Monaco loads late).
    const splitTab = session.isSplit ? App.tabs.find(t => t.id === restoredIds.get(session.splitTabId)) : null;
    if (splitTab) {
        ensureMonaco().then(() => {
            if (App.isSplit || !App.tabs.includes(splitTab)) return;
            openSplit({ tabId: splitTab.id, direction: session.splitDirection, ratio: session.splitRatio });
        }).catch(() => { });
    }

    updateUI();
    return restoredIds.size;
}

const SNAPSHOT_ARRAY = Symbol('array');
const SNAPSHOT_OBJECT = Symbol('object');
const SNAPSHOT_END = Symbol('end');

/**
 * The value as JSON would write it, flattened into one array of primitives, keys and markers.
 * It shares the value's strings, so comparing unchanged data costs no reading of them, and it
 * notices data that was edited in place.
 */
function sessionSnapshot(value) {
    const out = [];
    const omitted = v => v === undefined || typeof v === 'function' || typeof v === 'symbol';
    const visit = (v) => {
        if (v && typeof v.toJSON === 'function') v = v.toJSON();
        if (omitted(v) || (typeof v === 'number' && !Number.isFinite(v))) v = null;
        if (Array.isArray(v)) {
            out.push(SNAPSHOT_ARRAY, v.length);
            for (let i = 0; i < v.length; i++) visit(v[i]);
        } else if (v && typeof v === 'object') {
            out.push(SNAPSHOT_OBJECT);
            for (const key of Object.keys(v)) {
                if (omitted(v[key])) continue;
                out.push(key);
                visit(v[key]);
            }
            out.push(SNAPSHOT_END);
        } else {
            out.push(v);
        }
    };
    visit(value);
    return out;
}

function sameSessionSnapshot(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
}

/** A tab's text; the string the last checkpoint read when the model has not changed since. */
function sessionText(tab, texts) {
    const model = tab.model;
    if (!model || model.isDisposed()) return tab.content;
    const version = model.getVersionId();
    let known = texts.get(model) || sessionTexts.get(model);
    if (!known || known.version !== version) known = { version, text: model.getValue() };
    texts.set(model, known);
    return known.text;
}

/**
 * Save recoverable tabs to userData/state/session.json.
 * @param {boolean} [sync] - block until written (used while the window closes)
 * This keeps saved files and real unsaved work, but ignores untouched generated untitled tabs.
 */
function saveSession(sync = false) {
    // Until the restore prompt is answered the stored session is the only copy
    // of the last run's unsaved work: never clear it (the 30 s checkpoint used
    // to). New work done meanwhile is saved together with it, not dropped.
    if (sessionRestorePending && !pendingStoredSession) return;
    try {
        if (App.tabs.length === 0) {
            if (sessionRestorePending) return;
            clearSession();
            return;
        }

        // Sync current editor content to active tab
        const texts = new WeakMap();
        for (const [id, editor] of [[App.activeTabId, App.editor], [App.splitTabId, App.editor2]]) {
            const tab = id && editor && App.ready ? App.tabs.find(t => t.id === id) : null;
            if (!tab) continue;
            tab.content = tab.model && editor.getModel() === tab.model ? sessionText(tab, texts) : editor.getValue();
        }

        // Test cases are edited in place; make sure the active tab carries them.
        saveTestStateToTab(App.tabs.find(t => t.id === getPreferredTabId()));

        const tabsForSession = App.tabs.filter(t => t.path || t.modified || ((sessionText(t, texts) || '') !== (t.original || ''))
            || t.testState?.problem?.tests?.length > 0);
        if (tabsForSession.length === 0) {
            if (!sessionRestorePending) clearSession();
            return;
        }

        const session = {
            tabs: tabsForSession.map(t => ({
                id: t.id,
                name: t.name,
                path: t.path || null,
                untitledHistoryKey: t.untitledHistoryKey || null,
                // Always save content for unsaved/modified tabs; for saved unmodified tabs, skip content (re-read from disk)
                content: (!t.path || t.modified) ? (sessionText(t, texts) || '') : null,
                // A file on disk is re-read on restore, so its baseline text is
                // not stored (it doubled the checkpoint for every open file).
                original: t.path ? '' : (t.original || ''),
                modified: t.modified || false,
                tests: problemWorthSaving(t.testState && t.testState.problem) ? t.testState.problem : null,
                boxes: ownBoxesOf(t),
            })),
            activeTabId: App.activeTabId,
            splitTabId: App.splitTabId,
            isSplit: App.isSplit,
            splitDirection: App.splitDirection,
            splitRatio: App.splitRatio,
            timestamp: Date.now(),
        };
        if (sessionRestorePending && pendingStoredSession) {
            // Keep the unanswered session's tabs first, minus any now open again. A file
            // opened again still keeps its unsaved text from that session: dropping it lost
            // the edits when the app was closed before Restore was answered. On restore the
            // later entry for the same file goes into a "(recovered)" copy if it differs.
            const ids = new Set(session.tabs.map(t => t.id));
            const paths = new Set(session.tabs.filter(t => t.path).map(t => normalizeTabPath(t.path)));
            const kept = (pendingStoredSession.tabs || []).filter(t => t && !ids.has(t.id)
                && !(t.path && paths.has(normalizeTabPath(t.path)) && !(t.modified && t.content != null)));
            session.tabs = kept.concat(session.tabs);
        }
        sessionTexts = texts;

        const { timestamp, ...content } = session;
        // Taken in the same turn as the copy IPC makes, so both hold the same data.
        const snapshot = sessionSnapshot(content);

        if (sync && window.electronAPI?.stateWriteSync) {
            sessionWriteSeq++;
            lastSessionSnapshot = null;
            if (window.electronAPI.stateWriteSync('session', session) === false) return;
            lastSessionSnapshot = snapshot;
            lastSessionWriteTime = timestamp;
        } else if (window.electronAPI?.stateWrite) {
            if (sameSessionSnapshot(snapshot, lastSessionSnapshot) && (timestamp - lastSessionWriteTime) < SESSION_REFRESH_AGE) return;
            const generation = sessionClearGeneration;
            const seq = ++sessionWriteSeq;
            // What the file holds is unknown until the newest write has answered.
            lastSessionSnapshot = null;
            window.electronAPI.stateWrite('session', session).then((result) => {
                if (generation !== sessionClearGeneration) return; // cleared meanwhile
                if (seq !== sessionWriteSeq || result?.success === false) return;
                lastSessionSnapshot = snapshot;
                lastSessionWriteTime = timestamp;
            }).catch(() => { });
        }
    } catch (e) {
        console.warn('[Session] Failed to save session checkpoint:', e);
    }
}

/**
 * Schedule a debounced session save (called on every content change)
 */
function scheduleSessionSave() {
    if (sessionSaveTimer) clearTimeout(sessionSaveTimer);
    sessionSaveTimer = setTimeout(() => {
        saveSession();
    }, SESSION_SAVE_DEBOUNCE);
}

/**
 * Start periodic session saves
 */
function startSessionPeriodicSave() {
    if (sessionPeriodicTimer) clearInterval(sessionPeriodicTimer);
    sessionPeriodicTimer = setInterval(() => {
        saveSession();
    }, SESSION_PERIODIC_INTERVAL);
}

/**
 * Clear saved session (called after successful restore or when user explicitly closes all tabs)
 */
function clearSession() {
    lastSessionSnapshot = null;
    lastSessionWriteTime = 0;
    sessionClearGeneration++;
    try { localStorage.removeItem(SESSION_STORAGE_KEY); } catch (_) { }
    window.electronAPI?.stateDelete?.('session')?.catch?.(() => { });
}

function showSessionRestoreNotification(summary) {
    return new Promise((resolve) => {
        const existing = document.getElementById('session-restore-notification');
        if (existing) existing.remove();

        const notification = document.createElement('div');
        notification.id = 'session-restore-notification';
        notification.className = 'session-restore-notification';
        notification.innerHTML = `
            <div class="session-restore-content">
                <div class="session-restore-icon">
                    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"></path>
                        <path d="M3 3v5h5"></path>
                    </svg>
                </div>
                <div class="session-restore-text">
                    <div class="session-restore-title">Restore previous session</div>
                    <div class="session-restore-desc">${summary}</div>
                </div>
                <div class="session-restore-actions">
                    <button class="session-restore-btn secondary" data-action="dismiss">Dismiss</button>
                    <button class="session-restore-btn primary" data-action="restore">Restore</button>
                </div>
            </div>
        `;

        const cleanup = (result) => {
            notification.classList.remove('show');
            setTimeout(() => notification.remove(), 180);
            resolve(result);
        };

        notification.querySelector('[data-action="dismiss"]').onclick = () => cleanup(false);
        notification.querySelector('[data-action="restore"]').onclick = () => cleanup(true);

        document.body.appendChild(notification);
        requestAnimationFrame(() => notification.classList.add('show'));
    });
}

/**
 * Restore session from localStorage on app startup.
 * Recovers all open tabs including unsaved files with their content.
 */
async function restoreSession() {
    if (sessionRestored) return;
    sessionRestored = true;
    sessionRestorePending = true;
    try {
        await restoreStoredSession();
    } finally {
        sessionRestorePending = false;
        pendingStoredSession = null;
    }
    // The answer cleared the stored session: checkpoint what is open now.
    if (App.tabs.length) scheduleSessionSave();
}

async function restoreStoredSession() {
    const behavior = getStartupBehavior();
    const session = await getStoredSession();

    if (!session) return;
    pendingStoredSession = session;

    if (behavior === STARTUP_BEHAVIORS.EMPTY) {
        clearSession();
        return;
    }

    try {
        if (behavior === STARTUP_BEHAVIORS.REOPEN_SAVED) {
            const reopenedCount = await reopenSessionTabs(session, { includeUnsaved: false });
            clearSession();
            if (reopenedCount > 0) {
                log(`Reopened ${reopenedCount} file(s) from previous session ✓`, 'success');
            }
            return;
        }

        const unsavedTabs = session.tabs.filter(onlyInSession);
        if (unsavedTabs.length > 0) {
            const confirmed = await showSessionRestoreNotification(buildSessionRestoreSummary(session));

            if (!confirmed) {
                clearSession();
                return;
            }
        }

        const restoredCount = await reopenSessionTabs(session, { includeUnsaved: true });
        if (restoredCount > 0) {
            log('Previous session restored ✓', 'success');
        }

        clearSession();
    } catch (e) {
        console.error('[Session] Failed to restore session:', e);
        clearSession();
    }
}

/**
 * Initialize session persistence system
 */
function initSessionPersistence() {
    // Start periodic saves
    startSessionPeriodicSave();

    // Save session before window unloads
    window.addEventListener('beforeunload', () => {
        saveSession(true);
    });

    // Restore previous session if any (delayed to ensure Monaco is ready), then open the files
    // the app was launched with ("Open with"), so they end up as the active tab.
    setTimeout(async () => {
        try { await restoreSession(); } catch (_) { /* logged inside */ }
        const files = await window.electronAPI?.getLaunchFiles?.().catch(() => []) || [];
        for (const filePath of files) await openFileFromPath(filePath);
    }, 300);
}
