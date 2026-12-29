/**
 * File Explorer Module - CP Edition
 * 
 * Provides a sidebar file tree for navigating and opening files.
 * Features:
 * - Toggle on/off with animation
 * - Folder selection dialog
 * - Tree view with expand/collapse
 * - File icons based on extension
 * - Resizable sidebar
 * - Contest mode with Quick Status Bar & progress
 * - Multi-approach per problem with snapshots
 * - Session timer per problem
 * - New Contest Wizard
 *
 * This file holds state, persistence, open/close, directory loading and contest/approach
 * metadata. The rest of the object is added by the files loaded right after it in index.html:
 *   file-explorer-tree.js — file collection, filtering and rendering of the tree; tree event listeners
 *   file-explorer-menus.js — status and notes, input dialogs, delete/open, file icons
 *   file-explorer-edit.js — naming files in place, opening folders, following the open file, file and folder menus
 *   file-explorer-approaches.js — approach versioning, pinned and recent items
 *   file-explorer-contest.js — contest mode: listeners, context menus, add/delete problem, New Contest wizard
 *   file-explorer-clock.js — contest clock (.sameko, status bar) and the UPSOLVE list
 *   file-explorer-categories.js — categories (collections): data operations and rendering
 *   file-explorer-category-ui.js — categories (collections): listeners, drag and drop, menus, create/save dialogs
 */

// By name as people read it: 2.cpp before 10.cpp.
const EXPLORER_ORDER = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

const FileExplorer = {
    isOpen: false,
    wasOpenBeforeStartup: false,
    startupAutoRevealHandled: false,
    currentFolder: null,
    tree: [],
    expandedFolders: new Set(),
    fileStatuses: {}, // Legacy: { path: 'working' | 'done' | 'stuck' | 'review' }
    fileNotes: {}, // { path: 'note text content' }

    // Approach versioning (legacy localStorage-based, migrated to .sameko in contest mode)
    fileApproaches: {}, // { path: { current: 'id', versions: [...] } }
    expandedFiles: new Set(), // Track which .cpp files show their children

    // Pin & Recent
    pinnedItems: [], // Array of paths
    recentFiles: [], // Last N opened files (FIFO, max 5)
    recentFolders: [], // Folders opened before, the last one first
    _editing: null, // the name box in the tree (file-explorer-edit.js)

    // File selection & keyboard clipboard
    selectedFilePath: null,
    clipboardFile: null, // { path, mode: 'copy' | 'cut' }

    // Chip multi-select (contest mode)
    selectedChips: new Set(),   // Set of problem IDs
    lastChipClickIdx: -1,       // For shift-range selection

    // ==================== CATEGORIES (Collections) STATE ====================
    categories: [],            // Array of category objects
    collapsedCategories: new Set(), // Set of collapsed category IDs
    dragState: null,           // { filePath, fileName } for drag-and-drop
    contestCollapsed: false,   // Whether contest problem list is collapsed
    contestSectionCollapsed: false,
    collectionsSectionCollapsed: false,
    recentSectionCollapsed: true,
    filesSectionCollapsed: false,
    filesSectionOpened: false,   // by the user: see filesFolded()
    showBuildFiles: false,     // compiler output (.exe, .o, .dSYM, ...) is hidden unless asked for
    filterText: '',
    _allFiles: null,           // every file under the folder, for the filter; null = not walked yet
    _allFilesAt: null,         // { gen, root } they were walked at; an older list stays on screen meanwhile
    _allFilesScan: null,       // { gen, root, promise } of the walk in progress
    _allFilesGen: 0,           // bumped on refresh, so an older walk cannot fill the cache

    // ==================== CONTEST MODE STATE ====================
    displayMode: 'normal', // 'normal' | 'contest'
    contestMeta: null,     // Parsed .sameko data for current folder
    contestFolder: null,   // The folder path recognized as contest
    _metaChanges: 0,       // saves of contestMeta: a refresh that read the file before one keeps the memory
    _unreadableMeta: null, // the folder whose broken .sameko was reported

    // CP Status definitions (Lucide-based SVG icons)
    CP_STATUSES: {
        todo: { label: 'Not Started', color: '#555' },
        coding: { label: 'In Progress', color: '#64b5f6' },
        testing: { label: 'Testing', color: '#ffb74d' },
        ac: { label: 'Accepted', color: '#66bb6a' },
        wa: { label: 'Wrong Answer', badge: 'WA', color: '#ef5350' },
        tle: { label: 'Time Limit Exceeded', badge: 'TLE', color: '#ffa726' },
        re: { label: 'Runtime Error', badge: 'RE', color: '#ab47bc' },
    },

    // Lucide-based SVG icon strings for CP statuses
    STATUS_ICONS: {
        todo: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="var(--text-muted)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8" stroke-dasharray="5 5"/></svg>',
        coding: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="#64b5f6" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>',
        testing: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="#ffb74d" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M10 2v7.31M14 9.3V1.99M8.5 2h7"/><path d="M14 9.3a6.5 6.5 0 1 1-4 0"/><circle cx="12" cy="16" r="1" fill="#ffb74d" stroke="none"/></svg>',
        ac: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="#66bb6a" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"><polyline points="5 13 10 18 19 7"/></svg>',
        wa: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="#ef5350" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
        tle: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="#ffa726" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 16 14"/></svg>',
        re: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="#ab47bc" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2L2 20h20L12 2z"/><line x1="12" y1="9" x2="12" y2="14"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>',
    },

    // Session Timer — on-demand, no setInterval
    SessionTimer: {
        accumulated: {},   // { problemId: ms } — loaded from .sameko
        sessionStart: null,
        currentProblem: null,

        onFileOpen(problemId) {
            if (this.currentProblem && this.sessionStart) {
                const elapsed = Date.now() - this.sessionStart;
                this.accumulated[this.currentProblem] = (this.accumulated[this.currentProblem] || 0) + elapsed;
            }
            this.currentProblem = problemId;
            this.sessionStart = Date.now();
        },

        flush() {
            if (this.currentProblem && this.sessionStart) {
                const elapsed = Date.now() - this.sessionStart;
                this.accumulated[this.currentProblem] = (this.accumulated[this.currentProblem] || 0) + elapsed;
                this.sessionStart = Date.now(); // reset start
            }
        },

        getTimeMs(problemId) {
            const saved = this.accumulated[problemId] || 0;
            const live = (problemId === this.currentProblem && this.sessionStart)
                ? Date.now() - this.sessionStart : 0;
            return saved + live;
        },

        getDisplay(problemId) {
            return FileExplorer.formatDuration(this.getTimeMs(problemId));
        },

        loadFromMeta(contestMeta) {
            if (!contestMeta || !contestMeta.problems) return;
            // The file may be older than what was counted since; a deleted problem's time goes.
            const times = Object.create(null);
            for (const p of contestMeta.problems) {
                times[p.id] = Math.max(this.accumulated[p.id] || 0, Number(p.timeSpentMs) || 0);
            }
            this.accumulated = times;
        },

        saveToMeta(contestMeta) {
            this.flush();
            if (!contestMeta || !contestMeta.problems) return;
            for (const p of contestMeta.problems) {
                p.timeSpentMs = this.accumulated[p.id] || 0;
            }
        },

        /** Start over for another contest: problem ids (A, B, …) repeat across contests. */
        reset() {
            this.accumulated = {};
            this.sessionStart = null;
            this.currentProblem = null;
        }
    },

    // SVG Icons - no emojis, all inline SVGs
    ICONS: {
        // Note icon (pencil)
        note: '<svg class="icon-note" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>',

        // Pin icon
        pin: '<svg class="icon-pin" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5M9 10.76V6l-3-3h12l-3 3v4.76l3 3.24H6l3-3.24z"/></svg>',

        // Unpin icon (pin with slash)
        unpin: '<svg class="icon-unpin" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5M9 10.76V6l-3-3h12l-3 3v4.76l3 3.24H6l3-3.24z"/><line x1="2" y1="2" x2="22" y2="22"/></svg>',

        // Save/Approach icon (branch/git)
        approach: '<svg class="icon-approach" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M6 9v6M18 15V6h-9"/></svg>',

        // Checkmark icon
        check: '<svg class="icon-check" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',

        // X mark icon
        cross: '<svg class="icon-cross" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',

        // Clock icon (for working status)
        clock: '<svg class="icon-clock" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',

        // Timer icon (for TLE)
        timer: '<svg class="icon-timer" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2M5 3l2 2M19 3l-2 2M12 2v2"/></svg>',

        // Memory icon (for MLE)
        memory: '<svg class="icon-memory" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><line x1="9" y1="1" x2="9" y2="4"/><line x1="15" y1="1" x2="15" y2="4"/><line x1="9" y1="20" x2="9" y2="23"/><line x1="15" y1="20" x2="15" y2="23"/></svg>',

        // Warning icon (for RTE)
        warning: '<svg class="icon-warning" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',

        // Expand arrow
        arrow: '<svg class="icon-arrow" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>',

        // Recent icon (history)
        recent: '<svg class="icon-recent" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 10"/><path d="M2 12h2M20 12h2"/></svg>',

        // Collection icon
        collection: '<svg class="icon-collection" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/></svg>',

        // Submenu arrow
        submenuArrow: '<svg class="icon-submenu" viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>',

        // Close button (X)
        close: '<svg class="icon-close" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    },

    // Status definitions (colored dots)
    STATUS_TYPES: {
        working: { label: 'Working', color: '#ffc107', dotClass: 'status-working' },
        done: { label: 'Done', color: '#4caf50', dotClass: 'status-done' },
        stuck: { label: 'Stuck', color: '#f44336', dotClass: 'status-stuck' },
        review: { label: 'Review', color: '#2196f3', dotClass: 'status-review' }
    },

    // Approach status definitions - using SVG icons instead of emojis
    APPROACH_STATUS_TYPES: {
        working: { label: 'Working', iconKey: 'clock', color: '#ffc107' },
        ac: { label: 'Accepted', iconKey: 'check', color: '#4caf50' },
        wa: { label: 'Wrong Answer', iconKey: 'cross', color: '#f44336' },
        tle: { label: 'Time Limit Exceeded', iconKey: 'timer', color: '#ff9800' },
        mle: { label: 'Memory Limit Exceeded', iconKey: 'memory', color: '#9c27b0' },
        rte: { label: 'Runtime Error', iconKey: 'warning', color: '#f44336' }
    },

    // DOM Elements
    elements: {
        sidebar: null,
        tree: null,
        toggleBtn: null,
    },

    /**
     * Initialize the file explorer
     */
    async init() {
        this.elements.sidebar = document.getElementById('explorer-sidebar');
        this.elements.tree = document.getElementById('explorer-tree');
        this.elements.toggleBtn = document.getElementById('btn-toggle-explorer');

        if (!this.elements.sidebar) {
            console.error('[FileExplorer] Sidebar element not found!');
            return;
        }

        // Load saved state
        await this.loadStateDoc();
        this.loadState();
        this.resumeClock();

        // Setup event listeners
        this.setupEventListeners();

        // Render empty state initially
        this.renderEmptyState();

        // The dock starts with the explorer closed; it may open later with the first file, if it
        // was open before (handleFileOpened). Sharing a card with other panels, it may show already.
        if (Dock.isShown('explorer')) this.onDockShow();
    },

    // ---- Persistence -------------------------------------------------------
    // Everything below is one document, userData/state/explorer.json:
    //   { state: {...}, categories: { "<folder>" | "__global__": {...} } }
    // It used to be localStorage, rewritten in full on every click; approach
    // snapshots (whole files) could fill the quota and break every later save.
    // Writes are now batched and flushed when the window closes.

    _stateDoc: null,
    _stateSaveTimer: null,

    async loadStateDoc() {
        let doc = null;
        try { doc = await window.electronAPI?.stateRead?.('explorer'); } catch (_) { }
        if (!doc) doc = this.migrateLocalStorageState();
        else this.removeLegacyStateKeys();
        this._stateDoc = { state: doc?.state || null, categories: doc?.categories || {} };
        window.addEventListener('beforeunload', () => {
            if (this.contestMeta && this.SessionTimer.currentProblem) this.saveContestMeta(this.contestFolder, this.contestMeta);
            this.flushStateDoc(true);
        });
    },

    /** One-time import of the old localStorage keys; they are removed once written. */
    migrateLocalStorageState() {
        try {
            const doc = { state: null, categories: {} };
            const legacyKeys = [];
            const saved = localStorage.getItem('explorerState');
            if (saved) { doc.state = JSON.parse(saved); legacyKeys.push('explorerState'); }
            for (let i = 0; i < localStorage.length; i++) {
                const key = localStorage.key(i);
                if (!key || !key.startsWith('explorerCategories:')) continue;
                doc.categories[key.slice('explorerCategories:'.length)] = JSON.parse(localStorage.getItem(key));
                legacyKeys.push(key);
            }
            // Oldest format: one global list, attached to the folder that was open.
            const oldGlobal = localStorage.getItem('explorerCategories');
            if (oldGlobal) {
                const folder = doc.state?.currentFolder ? this.categoriesKey(doc.state.currentFolder) : null;
                if (folder && !doc.categories[folder]) doc.categories[folder] = JSON.parse(oldGlobal);
                legacyKeys.push('explorerCategories');
            }
            if (legacyKeys.length === 0) return null;
            window.electronAPI?.stateWrite?.('explorer', doc).then((r) => {
                if (r?.success) legacyKeys.forEach((k) => localStorage.removeItem(k));
            }).catch(() => { });
            return doc;
        } catch (e) {
            console.error('[FileExplorer] Failed to migrate saved state:', e);
            return null;
        }
    },

    /** The file is authoritative once it exists; old keys are never read again. */
    removeLegacyStateKeys() {
        try {
            const keys = [];
            for (let i = 0; i < localStorage.length; i++) {
                const key = localStorage.key(i);
                if (key === 'explorerState' || key?.startsWith('explorerCategories')) keys.push(key);
            }
            keys.forEach((k) => localStorage.removeItem(k));
        } catch (_) { }
    },

    scheduleStateDocSave() {
        clearTimeout(this._stateSaveTimer);
        this._stateSaveTimer = setTimeout(() => this.flushStateDoc(false), 400);
    },

    flushStateDoc(sync) {
        if (!this._stateDoc) return;
        const pending = this._stateSaveTimer !== null;
        clearTimeout(this._stateSaveTimer);
        this._stateSaveTimer = null;
        if (sync) {
            if (pending) window.electronAPI?.stateWriteSync?.('explorer', this._stateDoc);
        } else {
            window.electronAPI?.stateWrite?.('explorer', this._stateDoc).catch(() => { });
        }
    },

    categoriesKey(folderPath) {
        return folderPath ? folderPath.replace(/\\/g, '/') : '__global__';
    },

    loadState() {
        try {
            const state = this._stateDoc?.state;
            if (state) {
                // Before layouts the explorer kept its own width.
                if (state.width) Dock.adoptWidth('explorer', state.width);
                this.currentFolder = state.currentFolder || null;
                this.expandedFolders = new Set(state.expandedFolders || []);
                this.fileStatuses = state.fileStatuses || {};
                this.fileNotes = state.fileNotes || {};
                this.wasOpenBeforeStartup = !!state.isOpen;
                this.isOpen = false;
                this.fileApproaches = state.fileApproaches || {};
                this.expandedFiles = new Set(state.expandedFiles || []);
                this.pinnedItems = state.pinnedItems || [];
                this.recentFiles = state.recentFiles || [];
                this.recentFolders = state.recentFolders || [];
                if (this.currentFolder) this.noteRecentFolder(this.currentFolder);
                this.contestSectionCollapsed = !!state.contestSectionCollapsed;
                this.collectionsSectionCollapsed = !!state.collectionsSectionCollapsed;
                // Below the files since it no longer is the first thing in the tree; closed until asked for.
                this.recentSectionCollapsed = state.recentFolders ? !!state.recentSectionCollapsed : true;
                this.filesSectionCollapsed = !!state.filesSectionCollapsed;
                this.filesSectionOpened = !!state.filesSectionOpened;
                this.showBuildFiles = !!state.showBuildFiles;
                this.activeContestId = state.activeContestId || null;
                this.upsolve = (Array.isArray(state.upsolve) ? state.upsolve : []).filter(item => item && typeof item.path === 'string');
                this.upsolveSectionCollapsed = !!state.upsolveSectionCollapsed;
                this.runningClock = state.runningClock || null;
                this.clockLength = this.parseClockDuration(String(state.clockLength || '')) ? state.clockLength : '';
            }
            this.loadCategoriesForFolder(this.currentFolder);
        } catch (e) {
            console.error('Failed to load explorer state:', e);
        }
    },

    saveState() {
        // Nothing to save into until the document has loaded; saving defaults
        // here would overwrite the user's state.
        if (!this._stateDoc) return;
        this._stateDoc.state = {
            currentFolder: this.currentFolder,
            expandedFolders: Array.from(this.expandedFolders),
            fileStatuses: this.fileStatuses,
            fileNotes: this.fileNotes,
            isOpen: this.isOpen,
            fileApproaches: this.fileApproaches,
            expandedFiles: Array.from(this.expandedFiles),
            pinnedItems: this.pinnedItems,
            recentFiles: this.recentFiles,
            recentFolders: this.recentFolders,
            contestSectionCollapsed: this.contestSectionCollapsed,
            collectionsSectionCollapsed: this.collectionsSectionCollapsed,
            recentSectionCollapsed: this.recentSectionCollapsed,
            filesSectionCollapsed: this.filesSectionCollapsed,
            filesSectionOpened: this.filesSectionOpened,
            showBuildFiles: this.showBuildFiles,
            activeContestId: this.activeContestId,
            upsolve: this.upsolve,
            upsolveSectionCollapsed: this.upsolveSectionCollapsed,
            runningClock: this.runningClock,
            clockLength: this.clockLength,
        };
        this.saveCategoriesForFolder(this.currentFolder);
    },

    loadCategoriesForFolder(folderPath) {
        this.categories = [];
        this.collapsedCategories = new Set();
        const catData = this._stateDoc?.categories[this.categoriesKey(folderPath)];
        if (!catData) return;
        this.categories = catData.categories || [];
        // Ensure all loaded categories have a color and an item list
        this.categories.forEach((cat, index) => {
            if (!Array.isArray(cat.items)) cat.items = [];
            if (!cat.color) {
                cat.color = this.CATEGORY_COLORS[index % this.CATEGORY_COLORS.length];
            }
        });
        this.collapsedCategories = new Set(catData.collapsedCategories || []);
    },

    saveCategoriesForFolder(folderPath) {
        if (!this._stateDoc) return;
        this._stateDoc.categories[this.categoriesKey(folderPath)] = {
            categories: this.categories,
            collapsedCategories: Array.from(this.collapsedCategories),
        };
        this.scheduleStateDocSave();
    },

    /**
     * Setup event listeners
     */
    setupEventListeners() {
        if (this.elements.toggleBtn) {
            this.elements.toggleBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!Dock.leaveSearch()) this.toggle();
            });
        } else {
            console.warn('[FileExplorer] Toggle button not found!');
        }

        const title = document.getElementById('explorer-title');
        title.addEventListener('click', () => this.showFolderMenu(title));
        title.addEventListener('keydown', (e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
            this.showFolderMenu(title);
        });
        const clock = document.getElementById('status-clock');
        clock?.addEventListener('click', () => this.openClockContest());
        clock?.addEventListener('keydown', (e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
            this.openClockContest();
        });
        document.getElementById('btn-explorer-clock').addEventListener('click', () => this.promptClock());
        this.bindQuickClock();
        document.getElementById('btn-explorer-new-file').addEventListener('click', () => this.promptNewFile());
        document.getElementById('btn-explorer-new-folder').addEventListener('click', () => this.promptNewFolder());
        document.getElementById('btn-explorer-collapse').addEventListener('click', () => this.collapseAll());
        FindInFiles.init(this);
        this.bindTree();

        const filter = document.getElementById('explorer-filter');
        const clear = document.getElementById('explorer-filter-clear');
        if (filter) {
            filter.addEventListener('input', () => this.setFilter(filter.value));
            filter.addEventListener('keydown', (e) => {
                if (e.key === 'Escape') { filter.value = ''; this.setFilter(''); filter.blur(); }
                const first = this.elements.tree.querySelector('.explorer-item.file.filter-hit');
                if (!first) return;
                // Enter opens the first match, the down arrow goes to it.
                if (e.key === 'Enter') this.openFile(first.dataset.path);
                if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    this.selectRow(first, { reveal: true });
                    this.elements.tree.focus({ preventScroll: true });
                }
            });
            clear?.addEventListener('click', (e) => {
                e.preventDefault();
                filter.value = '';
                this.setFilter('');
                filter.focus();
            });
        }

        // Keyboard shortcuts when explorer is open and a file is selected
        document.addEventListener('keydown', (e) => {
            if (!this.isOpen || !this.selectedFilePath) return;
            // Only when the focus is on the explorer itself (or nowhere). Any other focus,
            // the editor above all, keeps Ctrl+C/X/V and Delete. Monaco takes keys in a
            // plain div, so a check for INPUT/TEXTAREA alone let these steal copy and paste.
            const active = document.activeElement;
            if (active && active !== document.body && !this.elements.sidebar?.contains(active)) return;
            const tag = active?.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || active?.isContentEditable) return;
            this.handleExplorerKeydown(e);
        });
    },

    // Where the explorer sits and whether it shows is the dock's business (renderer/app/panel-layout.js).
    toggle() { Dock.toggle('explorer'); },
    open() { Dock.show('explorer'); },
    close() { Dock.hide('explorer'); },

    /** The dock put the explorer on screen. */
    onDockShow() {
        if (!this.elements.sidebar) return;   // before init()
        this.isOpen = true;
        if (this.currentFolder) this.refreshTree().then(() => this.revealFile(App.currentFilePath));
        FindInFiles.resume();
        this.saveState();
    },

    /** The dock took the explorer off screen. */
    onDockHide() {
        if (!this.elements.sidebar) return;
        this.isOpen = false;
        this.watchShownFolders();
        FindInFiles.pause();
        // Flush timer data to .sameko before saving state
        if (this.displayMode === 'contest' && this.contestMeta && this.contestFolder) {
            this.SessionTimer.flush();
            this.SessionTimer.saveToMeta(this.contestMeta);
            this.saveContestMeta(this.contestFolder, this.contestMeta);
        }
        this.saveState();
    },

    /**
     * Refresh the tree view
     * @param {{filesChanged?: boolean}} [options] filesChanged: false when nothing was made,
     *   deleted, renamed or moved on disk, so the filter's list of files still holds
     */
    async refreshTree({ filesChanged = true } = {}) {
        if (!this.currentFolder) {
            this.renderEmptyState();
            return;
        }

        try {
            if (window.electronAPI && window.electronAPI.readDirectory) {
                const folder = this.currentFolder;
                const tree = await this.loadDirectory(folder);
                if (folder !== this.currentFolder) return;   // another folder was opened: its own refresh draws it
                this.tree = tree;
                if (filesChanged) this._allFilesGen++;
                if (this.filterText) await this.collectAllFiles();

                // Determine display mode (contest or normal)
                this.displayMode = this.resolveDisplayMode(this.currentFolder, this.tree);

                if (this.displayMode === 'contest') {
                    if (this.contestFolder !== this.currentFolder) this.leaveContest();
                    this.contestFolder = this.currentFolder;
                    const changes = this._metaChanges;
                    const { meta, error } = await this.readContestMeta(folder);
                    if (folder !== this.currentFolder) return;
                    if (this.contestMeta && (error || changes !== this._metaChanges)) {
                        // What is in memory is newer than the file, or the file cannot be read.
                    } else if (error) {
                        // Nothing is generated: saving it would replace statuses and approaches.
                        this.displayMode = 'normal';
                        this.contestFolder = null;
                        if (this._unreadableMeta !== folder) showToast(I18n.t('The .sameko file of this contest cannot be read, so it is left as it is: {0}', error), 'error');
                        this._unreadableMeta = folder;
                    } else if (meta) {
                        this.contestMeta = meta;
                        this.SessionTimer.loadFromMeta(meta);
                    } else {
                        // Auto-generate .sameko from detected files
                        this.contestMeta = this.generateContestMeta(this.tree);
                        await this.saveContestMeta(folder, this.contestMeta);
                        if (folder !== this.currentFolder) return;
                        this.SessionTimer.loadFromMeta(this.contestMeta);
                    }
                    if (!this.SessionTimer.currentProblem) this.timeFile(App.currentFilePath);
                } else if (this.contestFolder) {
                    this.leaveContest();
                }

                // Sync collection folders with disk contents
                await this.syncAllCategories();

                this.renderTree({ ifChanged: true });
                this.watchShownFolders();
            } else {
                console.warn('Electron API not available for reading directory');
                this.renderEmptyState();
            }
        } catch (e) {
            console.error('Failed to refresh tree:', e);
            this.renderEmptyState();
        }
    },

    /**
     * Auto-generate contest metadata from detected files
     */
    generateContestMeta(items) {
        const problems = [];
        for (const item of items) {
            if (!item.isDirectory && /^[A-Z]\.(cpp|c|cc|cxx)$/i.test(item.name)) {
                const id = item.name.charAt(0).toUpperCase();
                problems.push({
                    id,
                    fileName: item.name,   // A.c / B.cc: not always <id>.cpp
                    label: '',
                    status: 'todo',
                    timeSpentMs: 0,
                    activeApproach: null,
                    approaches: []
                });
            }
        }
        problems.sort((a, b) => a.id.localeCompare(b.id));

        const folderName = this.currentFolder.split(/[/\\]/).pop();
        return {
            type: 'contest',
            name: folderName,
            platform: 'Other',
            date: new Date().toISOString().split('T')[0],
            problems
        };
    },

    /**
     * Load directory contents recursively
     */
    async loadDirectory(dirPath, depth = 0) {
        if (depth > 10) return []; // Max depth protection

        try {
            const items = await window.electronAPI.readDirectory(dirPath);
            const result = [];
            const loading = [];
            let hasSameko = false;

            for (const item of items) {
                const fullPath = `${dirPath}/${item.name}`.replace(/\\/g, '/');

                // Detect .sameko file but don't add to tree
                if (item.name === '.sameko') {
                    hasSameko = true;
                    continue;
                }

                // Skip hidden files and common ignored directories
                if (item.name.startsWith('.') ||
                    item.name === 'node_modules' ||
                    item.name === '__pycache__') {
                    continue;
                }

                // Compiler output is shown only when the user asks for it.
                const isBuild = this.isBuildOutput(item.name, item.isDirectory);
                if (isBuild && !this.showBuildFiles) continue;

                const entry = {
                    name: item.name,
                    path: fullPath,
                    isDirectory: item.isDirectory,
                    isBuild,
                    children: null,
                };

                // Load children if folder is expanded; the folders are read side by side
                if (item.isDirectory && this.expandedFolders.has(fullPath)) {
                    loading.push(this.loadDirectory(fullPath, depth + 1).then(children => { entry.children = children; }));
                }

                result.push(entry);
            }
            await Promise.all(loading);

            // Sort: folders first, then alphabetically
            // Then group companion files (.inp, .out) with their .cpp parent
            const sorted = result.sort((a, b) => {
                if (a.isDirectory !== b.isDirectory) {
                    return a.isDirectory ? -1 : 1;
                }
                return EXPLORER_ORDER.compare(a.name, b.name);
            });

            // Group companion files with their parent .cpp
            const grouped = this.groupCompanionFiles(sorted);

            // Auto-detect contest mode for root-level folder
            if (depth === 0) {
                grouped._hasSameko = hasSameko;
            }

            return grouped;
        } catch (e) {
            console.error('Failed to load directory:', dirPath, e);
            return [];
        }
    },

    /**
     * Detect folder type based on file patterns
     */
    detectFolderType(items) {
        const singleLetterCpp = items.filter(
            i => !i.isDirectory && /^[A-Z]\.(cpp|c|cc|cxx)$/i.test(i.name)
        );
        if (singleLetterCpp.length >= 2) return 'contest';
        return 'normal';
    },

    /**
     * Resolve display mode: .sameko > manual override > auto-detect
     */
    resolveDisplayMode(folderPath, items) {
        if (items._hasSameko) return 'contest';

        const manualOverride = localStorage.getItem(`cp-mode:${folderPath}`);
        if (manualOverride) return manualOverride;

        return this.detectFolderType(items);
    },

    /**
     * Save the active contest's metadata (with the time spent so far) and stop
     * editing it. Called before another contest becomes the active one, so a
     * status change can never write one contest's .sameko into another folder.
     */
    leaveContest() {
        if (this.contestMeta && this.contestFolder && window.electronAPI?.writeSameko) {
            this.SessionTimer.saveToMeta(this.contestMeta);
            window.electronAPI.writeSameko(this.contestFolder, this.contestMeta).catch(() => { });
        }
        this.SessionTimer.reset();
        this.contestMeta = null;
        this.contestFolder = null;
    },

    /**
     * Older versions numbered a new approach by the count of approaches, so
     * after a deletion two could share an id and picking the newer one loaded
     * the older. Give each later duplicate an unused id.
     */
    dedupeApproachIds(meta) {
        for (const prob of (meta && Array.isArray(meta.problems) ? meta.problems : [])) {
            if (!Array.isArray(prob.approaches)) continue;
            const seen = new Set();
            for (const a of prob.approaches) {
                if (!a || !seen.has(a.id)) { if (a) seen.add(a.id); continue; }
                a.id = this.nextApproachId(prob);
                seen.add(a.id);
            }
        }
        return meta;
    },

    /** v1, v2, … : one more than the highest number in use (deleting v2 of v1..v3 gives v4 next). */
    nextApproachId(prob) {
        const used = (prob.approaches || [])
            .map(a => parseInt(String(a && a.id || '').replace(/^v/, ''), 10))
            .filter(n => Number.isFinite(n));
        return 'v' + (Math.max((prob.approaches || []).length, 0, ...used) + 1);
    },

    /**
     * A contest folder's .sameko: `meta` is null when there is none, `error` says why it cannot be read.
     */
    async readContestMeta(folderPath) {
        if (!window.electronAPI || !window.electronAPI.readSameko) return { meta: null };
        try {
            const { exists, data, error } = await window.electronAPI.readSameko(folderPath);
            if (error) return { meta: null, error };
            if (!exists) return { meta: null };
            if (!data || typeof data !== 'object' || Array.isArray(data)) return { meta: null, error: 'not a contest' };
            // Anyone can edit .sameko: what reads it counts on problems with an id and a list of approaches.
            data.problems = (Array.isArray(data.problems) ? data.problems : [])
                .filter(p => p && ((typeof p.id === 'string' && p.id) || Number.isFinite(p.id)));
            for (const p of data.problems) {
                p.id = String(p.id);
                p.approaches = Array.isArray(p.approaches) ? p.approaches.filter(a => a && typeof a === 'object') : [];
            }
            return { meta: this.dedupeApproachIds(data) };
        } catch (e) {
            console.error('[FileExplorer] Failed to load .sameko:', e);
            return { meta: null, error: String(e?.message || e) };
        }
    },

    async loadContestMeta(folderPath) { return (await this.readContestMeta(folderPath)).meta; },

    /**
     * Save .sameko metadata for a contest folder
     */
    async saveContestMeta(folderPath, data) {
        if (!window.electronAPI || !window.electronAPI.writeSameko) return;
        this._metaChanges++;
        try {
            // Flush timer data before saving
            this.SessionTimer.saveToMeta(data);
            await window.electronAPI.writeSameko(folderPath, data);
        } catch (e) {
            console.error('[FileExplorer] Failed to save .sameko:', e);
        }
    },

    /**
     * Get problem metadata by ID from contestMeta
     */
    getProblemMeta(problemId) {
        if (!this.contestMeta || !this.contestMeta.problems) return null;
        return this.contestMeta.problems.find(p => p.id === problemId);
    },

    /**
     * The open contest's problem that `filePath` is the source of: by its recorded name, else by
     * its letter (A.c counts for A). Null for any other file, another contest's A.cpp above all.
     */
    problemOfFile(filePath) {
        if (!filePath || !this.contestFolder || !Array.isArray(this.contestMeta?.problems)) return null;
        const { problems } = this.contestMeta;
        const key = pathKey(filePath);
        const own = problems.find(p => pathKey(this.problemFilePath(p.id)) === key);
        if (own) return own;
        const at = key.lastIndexOf('/');
        if (key.slice(0, at) !== pathKey(this.contestFolder).replace(/\/+$/, '')) return null;
        const letter = /^(.+)\.(cpp|cc|cxx|c)$/i.exec(key.slice(at + 1))?.[1].toUpperCase();
        return (letter && problems.find(p => p.id.toUpperCase() === letter)) || null;
    },

    /** Count the time from now on for the problem of this file; any other file changes nothing. */
    timeFile(filePath) {
        const prob = this.displayMode === 'contest' ? this.problemOfFile(filePath) : null;
        if (prob) this.SessionTimer.onFileOpen(prob.id);
        return prob;
    },

    /** The source file of a contest problem (its recorded name, else <id>.cpp). */
    problemFilePath(problemId) {
        const prob = this.getProblemMeta(problemId);
        // .sameko is untrusted: only a plain file name inside the contest folder
        // (no separators, no "..") is used, so delete cannot reach outside it.
        const recorded = prob && typeof prob.fileName === 'string' ? prob.fileName : '';
        const safe = recorded && !/[\\/:]/.test(recorded) && recorded !== '.' && recorded !== '..';
        const name = safe ? recorded : `${String(problemId).replace(/[\\/:]|\.\./g, '_')}.cpp`;
        return `${this.contestFolder}/${name}`.replace(/\\/g, '/');
    },

    /**
     * Delete one problem's file. True when it is gone (also when it was already
     * missing); a failure is reported and keeps the problem's data.
     */
    async deleteProblemFile(problemId) {
        if (!window.electronAPI || !window.electronAPI.deleteFile) return true;
        try {
            if (!await this.removeFromDisk(this.problemFilePath(problemId))) return false;
            if (this.removeUpsolve(this.problemFilePath(problemId))) this.saveState();
            return true;
        } catch (err) {
            const message = String(err && err.message || err);
            if (/ENOENT/.test(message)) {
                if (this.removeUpsolve(this.problemFilePath(problemId))) this.saveState();
                return true;
            }
            showToast(`Could not delete problem ${problemId}: ${message.replace(/^Error invoking remote method '[^']*': (Error: )?/, '')}`, 'error');
            return false;
        }
    },

    /**
     * Set problem status in contestMeta and save
     */
    async setProblemStatus(problemId, status) {
        if (!this.contestMeta) return;
        let prob = this.contestMeta.problems.find(p => p.id === problemId);
        if (!prob) {
            prob = { id: problemId, label: '', status: 'todo', timeSpentMs: 0, approaches: [] };
            this.contestMeta.problems.push(prob);
        }
        prob.status = status;
        this.noteSolve(prob, status === 'ac', true);
        if (status === 'ac' && this.removeUpsolve(this.problemFilePath(problemId))) this.saveState();
        await this.saveContestMeta(this.contestFolder, this.contestMeta);
        this.renderTree();
    },

    /**
     * Auto-update problem/category item status based on build/run events.
     * Called from app.js when compiling/running files.
     * @param {string} filePath - The file being compiled/run
     * @param {'compile-start'|'compile-ok'|'compile-fail'|'run-start'|'run-exit-0'|'run-exit-fail'} event
     */
    notifyBuildEvent(filePath, event) {
        if (!filePath) return;
        const normalizedPath = filePath.replace(/\\/g, '/');

        // Determine new status from event, considering current status
        const getNewStatus = (currentStatus) => {
            switch (event) {
                case 'compile-start':
                    // Only upgrade from todo
                    return currentStatus === 'todo' ? 'coding' : null;
                case 'compile-ok':
                    return currentStatus === 'todo' ? 'coding' : null;
                case 'compile-fail':
                    // Compile error = still coding
                    return currentStatus === 'todo' ? 'coding' : currentStatus === 'testing' ? 'coding' : null;
                case 'run-start':
                    // Running = testing for any non-testing state
                    return currentStatus === 'testing' ? null : 'testing';
                case 'run-exit-0':
                    // Clean exit — keep testing, compareOutput will determine AC/WA later
                    return null;
                case 'run-exit-fail':
                    // Non-zero exit = RE
                    return 're';
                case 'edit':
                    // Editing means back to in-progress
                    return currentStatus === 'todo' ? 'coding' : currentStatus === 'coding' ? null : 'coding';
                case 'judge-ac':
                    return 'ac';
                case 'judge-wa':
                    return 'wa';
                case 'judge-tle':
                    return 'tle';
                case 'judge-re':
                case 'judge-rte':
                    return 're';
                default:
                    return null;
            }
        };

        let changed = false;

        // 1) The open contest's problem. One the judge accepted stays accepted until the clock ends.
        const prob = this.problemOfFile(normalizedPath);
        if (prob) {
            const ns = getNewStatus(prob.status);
            const held = prob.ojAccepted && ns !== 'ac' && this.isClockOf(this.contestFolder);
            if (ns && prob.status !== ns && !held) {
                prob.status = ns;
                if (event === 'judge-ac') this.noteSolve(prob, true);
                this.saveContestMeta(this.contestFolder, this.contestMeta);
                changed = true;
            }
        }

        if (event === 'judge-ac' && !prob) this.noteClosedContest(normalizedPath, 'ac', false);

        // 2) Update category items that reference this file
        for (const cat of this.categories) {
            for (const item of cat.items) {
                const itemPath = (item.filePath || '').replace(/\\/g, '/');
                if (itemPath === normalizedPath) {
                    const ns = getNewStatus(item.status);
                    if (ns && item.status !== ns) {
                        item.status = ns;
                        changed = true;
                    }
                }
            }
        }

        if (changed) {
            this.saveState();
            this.renderTree();
        }
    },

    /** The open tab of a file, or null. */
    findOpenTab(filePath) {
        const app = window.App;
        if (!app || !Array.isArray(app.tabs) || !filePath) return null;
        const key = (p) => (typeof pathKey === 'function' ? pathKey(p) : String(p || '').replace(/\\/g, '/'));
        const target = key(filePath);
        return app.tabs.find(t => t.path && key(t.path) === target) || null;
    },

    /** Current text of a file: its tab's document when open, else the file on disk (null if unreadable). */
    async readCurrentFileText(filePath) {
        const tab = this.findOpenTab(filePath);
        if (tab) {
            return tab.model && !tab.model.isDisposed() ? tab.model.getValue() : (tab.content || '');
        }
        try {
            return await window.electronAPI.readFile(filePath);
        } catch (err) {
            console.error('[FileExplorer] Could not read file:', err);
            return null;
        }
    },

    /** Replace the whole text of a tab as one undoable edit; the tab becomes modified. */
    replaceTabText(tab, text) {
        const model = tab.model && !tab.model.isDisposed()
            ? tab.model
            : (typeof getTabModel === 'function' ? getTabModel(tab) : null);
        if (model) {
            model.pushStackElement();
            model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null);
            model.pushStackElement();
        }
        tab.content = text;
        tab.modified = text !== tab.original;
        window.App?.renderTabs?.();
    },

    /**
     * Save a problem's current code as a new approach in .sameko.
     * @param {string} [filePath] the problem's source file; its own text is saved,
     *   not whatever the editor happens to show.
     */
    async saveApproachToMeta(problemId, name, filePath) {
        if (!this.contestMeta) return;
        const prob = this.getProblemMeta(problemId);
        if (!prob) return;

        let content = '';
        if (filePath) {
            content = await this.readCurrentFileText(filePath);
            if (content === null) {
                showToast('Cannot save approach - the file could not be read.', 'error');
                return;
            }
        } else if (window.App && window.App.editor) {
            content = window.App.editor.getValue();
        }
        if (!content) return;

        if (!Array.isArray(prob.approaches)) prob.approaches = [];
        const id = this.nextApproachId(prob);
        const approach = {
            id,
            name: name || `Approach ${id.slice(1)}`,
            status: prob.status || 'coding',
            savedAt: new Date().toISOString(),
            snapshot: content
        };
        prob.approaches.push(approach);
        prob.activeApproach = id;

        await this.saveContestMeta(this.contestFolder, this.contestMeta);
        this.renderTree();
    },

    /**
     * Load an approach snapshot into its problem's tab (opened first if needed).
     * Applied as one undoable edit, so Ctrl+Z brings the previous code back.
     */
    async loadApproachFromMeta(problemId, approachId, filePath) {
        if (!this.contestMeta) return;
        const prob = this.getProblemMeta(problemId);
        if (!prob) return;

        const approach = prob.approaches.find(a => a.id === approachId);
        if (!approach || !approach.snapshot) return;

        if (filePath) await this.openFile(filePath);
        const tab = filePath ? this.findOpenTab(filePath) : null;
        if (!tab) return;

        // Unsaved edits are about to be replaced: ask first (Ctrl+Z still undoes it).
        const current = tab.model && !tab.model.isDisposed() ? tab.model.getValue() : (tab.content || '');
        if (current !== approach.snapshot && tab.modified
            && !await this.ask(`Load approach "${approach.name || approach.id}"? Your unsaved changes in ${tab.name} will be replaced (Ctrl+Z can bring them back).`)) {
            return;
        }

        prob.activeApproach = approachId;
        if (current !== approach.snapshot) this.replaceTabText(tab, approach.snapshot);

        this.saveContestMeta(this.contestFolder, this.contestMeta);
        this.renderTree();
    },

    /**
     * Delete approach from .sameko
     */
    async deleteApproachFromMeta(problemId, approachId) {
        if (!this.contestMeta) return;
        const prob = this.getProblemMeta(problemId);
        if (!prob) return;

        const idx = prob.approaches.findIndex(a => a.id === approachId);
        if (idx === -1) return;

        prob.approaches.splice(idx, 1);
        if (prob.activeApproach === approachId) {
            prob.activeApproach = prob.approaches.length > 0 ? prob.approaches[0].id : null;
        }

        await this.saveContestMeta(this.contestFolder, this.contestMeta);
        this.renderTree();
    },

    /**
     * Format milliseconds to human-readable duration
     */
    formatDuration(ms) {
        if (!ms || ms <= 0) return '';
        if (ms < 60000) return `${Math.floor(ms / 1000)}s`;
        if (ms < 3600000) return `${Math.floor(ms / 60000)} min`;
        const h = Math.floor(ms / 3600000);
        const m = Math.floor((ms % 3600000) / 60000);
        return `${h}h ${m}m`;
    },

    /**
     * Format a date string to a relative label (e.g. "today", "3d ago", "Jan 15")
     */
    _formatRelativeDate(dateStr) {
        try {
            const date = new Date(dateStr);
            const now = new Date();
            const diffMs = now - date;
            const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

            if (diffDays === 0) return 'today';
            if (diffDays === 1) return 'yesterday';
            if (diffDays < 7) return `${diffDays}d ago`;
            if (diffDays < 30) return `${Math.floor(diffDays / 7)}w ago`;

            const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
            const sameYear = date.getFullYear() === now.getFullYear();
            if (sameYear) return `${months[date.getMonth()]} ${date.getDate()}`;
            return `${months[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`;
        } catch (_) {
            return '';
        }
    },

};

// Export for use in app.js
window.FileExplorer = FileExplorer;
