/**
 * C++ IDE - Preload Script
 * 
 * Exposes a secure API to the renderer process via contextBridge.
 * All IPC communication between main and renderer is handled here.
 * 
 * API Categories:
 * - File operations (open, save, save-as)
 * - Build operations (compile, run, stop)
 * - Window controls (minimize, maximize, close)
 * - Event listeners (process output, file events)
 * 
 * @author Project IDE Team
 * @license MIT
 */

const { contextBridge, ipcRenderer, webUtils } = require('electron');

let judge = null;
try {
    judge = require('./app/shared/judge');
} catch (err) {
    // Do not crash preload if optional/shared judge module fails to load.
    // Core APIs (compile/run/...) must still be exposed.
    console.warn('[preload] Failed to load shared judge module:', err?.message || err);
}

// A numeric revision reuses the source already in clangd; null sends a snapshot
// and asks for an acknowledgement. Four-argument callers keep the raw reply.
function clangdPositionPayload(filePath, content, line, character, knownRevision) {
    const payload = { filePath, line, character };
    if (knownRevision !== undefined) payload.knownRevision = knownRevision;
    if (knownRevision == null) payload.content = content;
    return payload;
}

contextBridge.exposeInMainWorld('electronAPI', {
    // File operations
    openFile: (options) => ipcRenderer.invoke('open-file-dialog', options),
    getLaunchFiles: () => ipcRenderer.invoke('get-launch-files'),
    saveFile: (data) => ipcRenderer.invoke('save-file', data),
    saveFileDialog: (payload) => ipcRenderer.invoke('save-file-dialog', payload),

    // Path of a File from a drop or an <input type="file">. File.path was removed in Electron 32.
    getPathForFile: (file) => { try { return webUtils.getPathForFile(file) || ''; } catch (_) { return ''; } },

    // File Explorer operations
    showOpenDialog: (options) => ipcRenderer.invoke('show-open-dialog', options),
    readDirectory: (dirPath) => ipcRenderer.invoke('read-directory', dirPath),
    watchFolders: (root, folders) => ipcRenderer.invoke('watch-folders', { root, folders }),
    onFoldersChanged: (callback) => ipcRenderer.on('folders-changed', () => callback()),
    searchInFiles: (options) => ipcRenderer.invoke('search-in-files', options),
    cancelSearchInFiles: () => ipcRenderer.invoke('cancel-search-in-files'),
    listFilterFiles: (folder) => ipcRenderer.invoke('list-filter-files', folder),
    listWorkspaceFiles: (folder) => ipcRenderer.invoke('list-workspace-files', folder),
    readFile: (filePath) => ipcRenderer.invoke('read-file', filePath),
    renameFile: (oldPath, newPath) => ipcRenderer.invoke('rename-file', { oldPath, newPath }),
    deleteFile: (filePath, options) => ipcRenderer.invoke('delete-file', filePath, options),
    copyFile: (src, dest, overwrite = false) => ipcRenderer.invoke('copy-file', { src, dest, overwrite }),
    moveFile: (src, dest, overwrite = false) => ipcRenderer.invoke('move-file', { src, dest, overwrite }),
    deleteFolder: (folderPath, options) => ipcRenderer.invoke('delete-folder', folderPath, options),
    createDirectory: (dirPath) => ipcRenderer.invoke('create-directory', dirPath),
    showItemInFolder: (filePath) => ipcRenderer.invoke('show-item-in-folder', filePath),
    openExternalLink: (url) => ipcRenderer.invoke('open-external-link', url),

    // Settings operations
    saveSettings: (settings) => ipcRenderer.invoke('save-settings', settings),
    loadSettings: () => ipcRenderer.sendSync('load-settings'),

    // Build operations
    compile: (data) => ipcRenderer.invoke('compile', data),
    run: (data) => ipcRenderer.invoke('run', data),
    sendInput: (input) => ipcRenderer.invoke('send-input', input),
    closeInput: () => ipcRenderer.invoke('close-input'),
    sendInputFile: (filePath, runId) => ipcRenderer.invoke('send-input-file', filePath, runId),
    inputFileInfo: (filePath) => ipcRenderer.invoke('input-file-info', filePath),
    testsImport: (folder) => ipcRenderer.invoke('tests-import', folder),
    testsExport: (options) => ipcRenderer.invoke('tests-export', options),
    testsDebugDir: (options) => ipcRenderer.invoke('tests-debug-dir', options),
    listLanguages: (typed) => ipcRenderer.invoke('languages-list', typed),
    stopProcess: () => ipcRenderer.invoke('stop-process'),
    cancelCompile: () => ipcRenderer.invoke('cancel-compile'),
    // Flow control: the terminal has processed this much of the run's output (no reply).
    ackProcessOutput: (runId, chars) => ipcRenderer.send('process-output-ack', runId, chars),
    getCompilerStatus: () => ipcRenderer.invoke('get-compiler-status'),
    cleanPCHCache: (options) => ipcRenderer.invoke('clean-pch-cache', options),

    // Window controls (for frameless window)
    minimizeWindow: () => ipcRenderer.invoke('window-minimize'),
    maximizeWindow: () => ipcRenderer.invoke('window-maximize'),
    closeWindow: () => ipcRenderer.invoke('window-close'),

    // Event listeners
    onFileOpened: (callback) => ipcRenderer.on('file-opened', (event, data) => callback(data)),

    // Process events
    onProcessStarted: (callback) => ipcRenderer.on('process-started', (event, runId) => callback(runId)),
    onProcessExternalStarted: (callback) => ipcRenderer.on('process-external-started', () => callback()),
    onProcessExternalExit: (callback) => ipcRenderer.on('process-external-exit', (event, data) => callback(data)),
    onProcessOutput: (callback) => ipcRenderer.on('process-output', (event, data, runId) => callback(data, runId)),
    onProcessError: (callback) => ipcRenderer.on('process-error', (event, data, runId) => callback(data, runId)),
    onProcessExit: (callback) => ipcRenderer.on('process-exit', (event, data) => callback(data)),
    onProcessStopped: (callback) => ipcRenderer.on('process-stopped', (event, runId) => callback(runId)),

    // Debugger (GDB/MI)
    debugStart: (data) => ipcRenderer.invoke('debug:start', data),
    debugStop: () => ipcRenderer.invoke('debug:stop'),
    debugSetBreakpoint: (data) => ipcRenderer.invoke('debug:setBreakpoint', data),
    debugSetWatchpoint: (expr) => ipcRenderer.invoke('debug:setWatchpoint', { expr }),
    runInstrumentedTest: (options) => ipcRenderer.invoke('run-instrumented-test', options),
    debugRemoveBreakpoint: (id) => ipcRenderer.invoke('debug:removeBreakpoint', { id }),
    debugEnableBreakpoint: (id) => ipcRenderer.invoke('debug:enableBreakpoint', { id }),
    debugDisableBreakpoint: (id) => ipcRenderer.invoke('debug:disableBreakpoint', { id }),
    debugSetBreakpointCondition: (id, condition) => ipcRenderer.invoke('debug:setBreakpointCondition', { id, condition }),
    debugRunToLine: (file, line) => ipcRenderer.invoke('debug:runToLine', { file, line }),
    debugVarSetFormat: (name, fmt) => ipcRenderer.invoke('debug:varSetFormat', { name, fmt }),
    debugContinue: () => ipcRenderer.invoke('debug:continue'),
    debugInterrupt: () => ipcRenderer.invoke('debug:interrupt'),
    debugStepOver: () => ipcRenderer.invoke('debug:stepOver'),
    debugStepInto: () => ipcRenderer.invoke('debug:stepInto'),
    debugStepOut: () => ipcRenderer.invoke('debug:stepOut'),
    debugSelectFrame: (level) => ipcRenderer.invoke('debug:selectFrame', { level }),
    debugEvaluate: (expr) => ipcRenderer.invoke('debug:evaluate', { expr }),
    debugVarChildren: (name, from, to) => ipcRenderer.invoke('debug:varChildren', { name, from, to }),
    debugVarUpdate: () => ipcRenderer.invoke('debug:varUpdate'),
    debugVarCreateMany: (items) => ipcRenderer.invoke('debug:varCreateMany', { items }),
    debugVarDeleteMany: (names) => ipcRenderer.invoke('debug:varDeleteMany', { names }),
    debugVarAssign: (name, expr) => ipcRenderer.invoke('debug:varAssign', { name, expr }),
    debugSelectThread: (id) => ipcRenderer.invoke('debug:selectThread', { id }),
    debugReadTree: (expr) => ipcRenderer.invoke('debug:readTree', { expr }),
    debugReadInline: (expressions) => ipcRenderer.invoke('debug:readInline', { expressions }),
    onDebugStopped: (cb) => ipcRenderer.on('debug:stopped', (e, d) => cb(d)),
    onDebugRunning: (cb) => ipcRenderer.on('debug:running', (e, d) => cb(d)),
    onDebugOutput: (cb) => ipcRenderer.on('debug:output', (e, d) => cb(d)),
    onDebugConsole: (cb) => ipcRenderer.on('debug:console', (e, d) => cb(d)),
    onDebugNotify: (cb) => ipcRenderer.on('debug:notify', (e, d) => cb(d)),
    onDebugProgramExited: (cb) => ipcRenderer.on('debug:programExited', (e, d) => cb(d)),
    onDebugTerminated: (cb) => ipcRenderer.on('debug:terminated', (e, d) => cb(d)),
    onDebugError: (cb) => ipcRenderer.on('debug:error', (e, d) => cb(d)),

    // Competitive Companion
    ccStartServer: () => ipcRenderer.invoke('cc-start-server'),
    ccOpenExtensionPage: () => ipcRenderer.invoke('cc-open-extension-page'),
    onProblemReceived: (callback) => ipcRenderer.on('problem-received', (event, data) => callback(data)),

    // Sameko Companion browser extension: submit to online judges, fetch problems (extension/PROTOCOL.md §5)
    ojBridgeStatus: () => ipcRenderer.invoke('oj-bridge-status'),
    onOjBridgeStatus: (cb) => ipcRenderer.on('oj-bridge-status-changed', (e, d) => cb(d)),
    ojSubmit: (job) => ipcRenderer.invoke('oj-submit', job),
    ojFetchProblem: (req) => ipcRenderer.invoke('oj-fetch-problem', req),
    onOjSubmitStatus: (cb) => ipcRenderer.on('oj-submit-status', (e, d) => cb(d)),
    onOjFetchFailed: (cb) => ipcRenderer.on('oj-fetch-failed', (e, d) => cb(d)),
    onOjPairRequest: (cb) => ipcRenderer.on('oj-pair-request', (e, d) => cb(d)),
    ojPairRespond: (r) => ipcRenderer.invoke('oj-pair-respond', r),
    ojSetTheme: (t) => ipcRenderer.invoke('oj-set-theme', t),

    // File watcher - detect external changes
    watchFile: (filePath) => ipcRenderer.invoke('watch-file', filePath),
    unwatchFile: (filePath) => ipcRenderer.invoke('unwatch-file', filePath),
    reloadFile: (filePath) => ipcRenderer.invoke('reload-file', filePath),
    onFileChangedExternal: (callback) => ipcRenderer.on('file-changed-external', (event, data) => callback(data)),

    // System messages
    onSystemMessage: (callback) => ipcRenderer.on('system-message', (event, data) => callback(data)),

    // Batch testing - run single test case
    runTest: (data) => ipcRenderer.invoke('run-test', data),
    stopTestRun: (runId) => ipcRenderer.invoke('stop-test-run', runId),
    readTestOutput: (request) => ipcRenderer.invoke('test-output-read', request),

    // Shared judge utils (same rules as main process batch judge)
    judgeNormalizeOutput: (text) => {
        const fallback = String(text ?? '')
            .replace(/\r\n/g, '\n')
            .replace(/\r/g, '\n')
            .split('\n')
            .map(l => l.trimEnd())
            .join('\n')
            .trim();

        if (judge && typeof judge.normalizeOutput === 'function') {
            return judge.normalizeOutput(text);
        }
        return fallback;
    },

    // Auto-update
    checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
    getCurrentVersion: () => ipcRenderer.invoke('get-current-version'),
    openReleasePage: (url) => ipcRenderer.invoke('open-release-page', url),
    onUpdateStatus: (callback) => ipcRenderer.on('update-status', (event, data) => callback(data)),
    getAppInfo: () => ipcRenderer.invoke('get-app-info'),
    downloadUpdate: () => ipcRenderer.invoke('download-update'),
    quitAndInstall: () => ipcRenderer.invoke('quit-and-install'),

    // Code formatting (AStyle)
    formatCode: (code, style) => ipcRenderer.invoke('format-code', { code, style }),

    // Real-time syntax checking
    syntaxCheck: (content, filePath, docId) => ipcRenderer.invoke('syntax-check', { content, filePath, docId }),
    // document (optional): { filePath, content } for clangd to open right away.
    warmupClangd: (filePath, document) => ipcRenderer.invoke('clangd-warmup', { filePath, document }),
    getClangdCompletions: (filePath, content, line, character, knownRevision) =>
        ipcRenderer.invoke('get-clangd-completions', clangdPositionPayload(filePath, content, line, character, knownRevision)),
    getClangdHover: (filePath, content, line, character, knownRevision) =>
        ipcRenderer.invoke('get-clangd-hover', clangdPositionPayload(filePath, content, line, character, knownRevision)),
    getClangdDefinition: (request) => ipcRenderer.invoke('get-clangd-definition', request),
    getClangdReferences: (request) => ipcRenderer.invoke('get-clangd-references', request),
    getClangdCodeActions: (request) => ipcRenderer.invoke('get-clangd-code-actions', request),
    getClangdSignatureHelp: (request) => ipcRenderer.invoke('get-clangd-signature-help', request),
    getClangdSymbols: (request) => ipcRenderer.invoke('get-clangd-symbols', request),
    clangdPrepareRename: (request) => ipcRenderer.invoke('clangd-prepare-rename', request),
    clangdRename: (request) => ipcRenderer.invoke('clangd-rename', request),
    clangdCloseDocument: (filePath) => ipcRenderer.invoke('clangd-close-document', filePath),

    // Local History - backup before save
    createHistoryBackup: (data) => ipcRenderer.invoke('create-history-backup', data),
    getFileHistory: (filePath) => ipcRenderer.invoke('get-file-history', filePath),
    getHistoryContent: (backupPath) => ipcRenderer.invoke('get-history-content', backupPath),
    clearFileHistory: (filePath) => ipcRenderer.invoke('clear-file-history', filePath),

    // Small JSON documents kept under userData/state (session, untitled checkpoints)
    stateRead: (name) => ipcRenderer.invoke('state-read', name),
    stateWrite: (name, data) => ipcRenderer.invoke('state-write', { name, data }),
    stateWriteSync: (name, data) => ipcRenderer.sendSync('state-write-sync', { name, data }),
    stateDelete: (name) => ipcRenderer.invoke('state-delete', name),
    saveThemeAsset: (dataUrl) => ipcRenderer.invoke('theme-asset-save', dataUrl),
    saveThemeAssetFromPath: (filePath) => ipcRenderer.invoke('theme-asset-import', filePath),

    // Community themes (theme-store.js) and shared theme files (theme-share.js)
    themeStoreList: () => ipcRenderer.invoke('theme-store-list'),
    themeStoreThumb: (id) => ipcRenderer.invoke('theme-store-thumb', id),
    themeStoreInstall: (id) => ipcRenderer.invoke('theme-store-install', id),
    themeStoreVisit: (page, id) => ipcRenderer.invoke('theme-store-visit', { page, id }),
    themeStoreSend: (theme, images, source) => ipcRenderer.invoke('theme-store-send', { theme, images, source }),
    themeStoreSent: (id) => ipcRenderer.invoke('theme-store-sent', id),
    themeStoreMine: () => ipcRenderer.invoke('theme-store-mine'),
    themeStoreTakeBack: (id) => ipcRenderer.invoke('theme-store-take-back', id),
    themePackageOpen: (text) => ipcRenderer.invoke('theme-package-open', text),
    themePackageSave: (theme, images) => ipcRenderer.invoke('theme-package-save', { theme, images }),

    // Discord Rich Presence
    discordUpdatePresence: (data) => ipcRenderer.invoke('discord-update-presence', data),
    discordEnable: () => ipcRenderer.invoke('discord-enable'),
    discordDisable: () => ipcRenderer.invoke('discord-disable'),

    // .sameko contest metadata
    readSameko: (folderPath) => ipcRenderer.invoke('read-sameko', folderPath),
    writeSameko: (folderPath, data) => ipcRenderer.invoke('write-sameko', { folderPath, data }),
    createContest: (opts) => ipcRenderer.invoke('create-contest', opts),

    // Interactive terminal (PTY-backed shell sessions)
    shellCreate: (request) => ipcRenderer.invoke('pty:create', request),
    shellWrite: (id, data) => ipcRenderer.send('pty:write', { id, data }),
    shellAck: (id, chars) => ipcRenderer.send('pty:ack', { id, chars }),
    shellResize: (id, cols, rows) => ipcRenderer.send('pty:resize', { id, cols, rows }),
    shellKill: (id) => ipcRenderer.invoke('pty:kill', id),
    onShellData: (callback) => {
        const handler = (event, data) => callback(data);
        ipcRenderer.on('pty:data', handler);
        return () => ipcRenderer.removeListener('pty:data', handler);
    },
    onShellExit: (callback) => {
        const handler = (event, data) => callback(data);
        ipcRenderer.on('pty:exit', handler);
        return () => ipcRenderer.removeListener('pty:exit', handler);
    },

    // System info
    getSystemVersions: () => process.versions
});

