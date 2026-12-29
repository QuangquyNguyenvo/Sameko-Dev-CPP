/**
 * Sameko Dev C++ IDE - Shared Constants (main process)
 *
 * Channel names used by the handlers in app/ipc/. `preload.js` runs sandboxed
 * and cannot import this file, so it repeats the literal strings — keep the two
 * in step (plans/code-audit/tools/ipc-check.js verifies). Channels registered
 * with a literal string in their handler file are not listed here.
 *
 * @module shared/constants
 */

'use strict';

/**
 * IPC Channel names for inter-process communication
 * Group by feature area for easier navigation
 */
const IPC = {
    // File Operations
    FILE: {
        OPEN_DIALOG: 'open-file-dialog',
        LAUNCH_FILES: 'get-launch-files',
        SAVE: 'save-file',
        SAVE_DIALOG: 'save-file-dialog',
        READ: 'read-file',
        READ_DIR: 'read-directory',
        SEARCH: 'search-in-files',
        CANCEL_SEARCH: 'cancel-search-in-files',
        LIST_FILES: 'list-workspace-files',
        LIST_FILTER_FILES: 'list-filter-files',
        DELETE: 'delete-file',
        RENAME: 'rename-file',
        WATCH: 'watch-file',
        UNWATCH: 'unwatch-file',
        WATCH_FOLDERS: 'watch-folders',
        RELOAD: 'reload-file',
        SHOW_IN_FOLDER: 'show-item-in-folder',
        OPEN_LINK: 'open-external-link',
    },

    // Compiler & Build
    COMPILER: {
        RUN_INSTRUMENTED_TEST: 'run-instrumented-test',
        COMPILE: 'compile',
        RUN: 'run',
        STOP: 'stop-process',
        CANCEL_COMPILE: 'cancel-compile',
        OUTPUT_ACK: 'process-output-ack',
        SEND_INPUT: 'send-input',
        CLOSE_INPUT: 'close-input',
        SEND_INPUT_FILE: 'send-input-file',
        INPUT_FILE_INFO: 'input-file-info',
        LANGUAGES: 'languages-list',
    },

    // Debugger (GDB/MI)
    DEBUG: {
        START: 'debug:start',
        STOP: 'debug:stop',
        SET_BREAKPOINT: 'debug:setBreakpoint',
        SET_WATCHPOINT: 'debug:setWatchpoint',
        REMOVE_BREAKPOINT: 'debug:removeBreakpoint',
        ENABLE_BREAKPOINT: 'debug:enableBreakpoint',
        DISABLE_BREAKPOINT: 'debug:disableBreakpoint',
        SET_BREAKPOINT_CONDITION: 'debug:setBreakpointCondition',
        RUN_TO_LINE: 'debug:runToLine',
        VAR_SET_FORMAT: 'debug:varSetFormat',
        CONTINUE: 'debug:continue',
        INTERRUPT: 'debug:interrupt',
        STEP_OVER: 'debug:stepOver',
        STEP_INTO: 'debug:stepInto',
        STEP_OUT: 'debug:stepOut',
        SELECT_FRAME: 'debug:selectFrame',
        EVALUATE: 'debug:evaluate',
        VAR_CHILDREN: 'debug:varChildren',
        VAR_UPDATE: 'debug:varUpdate',
        VAR_CREATE_MANY: 'debug:varCreateMany',
        VAR_DELETE_MANY: 'debug:varDeleteMany',
        VAR_ASSIGN: 'debug:varAssign',
        SELECT_THREAD: 'debug:selectThread',
        READ_TREE: 'debug:readTree',
        READ_INLINE: 'debug:readInline',
    },

    // Tests as files
    TESTS: {
        RUN: 'run-test',
        STOP: 'stop-test-run',
        OUTPUT: 'test-output-read',
        IMPORT: 'tests-import',
        EXPORT: 'tests-export',
        DEBUG_DIR: 'tests-debug-dir',
    },

    // Window Management
    WINDOW: {
        MINIMIZE: 'window-minimize',
        MAXIMIZE: 'window-maximize',
        CLOSE: 'window-close',
    },

    // Settings
    SETTINGS: {
        SAVE: 'save-settings',
        LOAD: 'load-settings',
    },

    // Dialog
    DIALOG: {
        SHOW_OPEN: 'show-open-dialog',
    },

    // Formatting, live check, IntelliSense
    FORMAT: {
        CODE: 'format-code',
        SYNTAX_CHECK: 'syntax-check',
        CLANGD_WARMUP: 'clangd-warmup',
        CLANGD_COMPLETIONS: 'get-clangd-completions',
        CLANGD_HOVER: 'get-clangd-hover',
        CLANGD_DEFINITION: 'get-clangd-definition',
        CLANGD_REFERENCES: 'get-clangd-references',
        CLANGD_CODE_ACTIONS: 'get-clangd-code-actions',
        CLANGD_SIGNATURE_HELP: 'get-clangd-signature-help',
        CLANGD_SYMBOLS: 'get-clangd-symbols',
        CLANGD_PREPARE_RENAME: 'clangd-prepare-rename',
        CLANGD_RENAME: 'clangd-rename',
    },

    // Theme assets (backgrounds picked in the Theme Customizer), community themes and shared theme files
    THEME: {
        ASSET_IMPORT: 'theme-asset-import',
        STORE_LIST: 'theme-store-list',
        STORE_THUMB: 'theme-store-thumb',
        STORE_INSTALL: 'theme-store-install',
        STORE_VISIT: 'theme-store-visit',
        STORE_SEND: 'theme-store-send',
        STORE_SENT: 'theme-store-sent',
        STORE_MINE: 'theme-store-mine',
        STORE_TAKE_BACK: 'theme-store-take-back',
        PACKAGE_OPEN: 'theme-package-open',
        PACKAGE_SAVE: 'theme-package-save',
    },

    // Sameko Companion browser extension (online judge submit / fetch, extension/PROTOCOL.md §5)
    OJ: {
        STATUS: 'oj-bridge-status',
        SUBMIT: 'oj-submit',
        FETCH_PROBLEM: 'oj-fetch-problem',
        PAIR_RESPOND: 'oj-pair-respond',
        SET_THEME: 'oj-set-theme',
    },

    // Interactive terminal (PTY-backed shell sessions)
    PTY: {
        CREATE: 'pty:create',
        WRITE: 'pty:write',
        ACK: 'pty:ack',
        RESIZE: 'pty:resize',
        KILL: 'pty:kill',
        DATA: 'pty:data',
        EXIT: 'pty:exit',
    },

    // Renderer Events (Main -> Renderer)
    EVENTS: {
        FILE_OPENED: 'file-opened',
        FILE_CHANGED_EXTERNAL: 'file-changed-external',
        FOLDERS_CHANGED: 'folders-changed',
        OJ_BRIDGE_STATUS: 'oj-bridge-status-changed',
        OJ_SUBMIT_STATUS: 'oj-submit-status',
        OJ_FETCH_FAILED: 'oj-fetch-failed',
        OJ_PAIR_REQUEST: 'oj-pair-request',
    },
};

/**
 * Compiler-related constants
 */
const COMPILER = {
    // Used when the renderer sends no flags at all.
    DEFAULT_FLAGS: '-O0 -w',
};

/**
 * Competitive Companion listener (read by services/competitive/companion-server.js)
 */
const COMPETITIVE_COMPANION = {
    PORT: 27121,
    LISTEN_ADDRESS: '127.0.0.1',
};

/**
 * Community themes (services/theme-store.js): the server that lists them and takes in
 * those people share (theme-server/), and the form for reporting one.
 */
const THEME_STORE = {
    SERVER: 'https://sameko.dev/api/themes',
    // The same server at its other address, for sending pictures: Cloudflare takes sameko.dev from Vietnam
    // by way of Tokyo at 30-110 KB/s, where a video of 8 MB does not arrive in time; this one took 900 KB/s.
    UPLOADS: 'https://sameko-dev-cpp.pages.dev/api/themes',
    REPORT: 'https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/new?template=report-theme.yml&theme=',
};

/**
 * Window defaults
 */
const WINDOW = {
    DEFAULT_WIDTH: 1400,
    DEFAULT_HEIGHT: 900,
    BACKGROUND_COLOR: '#1e1e1e',
};

module.exports = {
    IPC,
    COMPILER,
    COMPETITIVE_COMPANION,
    THEME_STORE,
    WINDOW,
};
