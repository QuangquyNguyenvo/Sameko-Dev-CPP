'use strict';

// Node's own V8 code cache for the main-process modules (Electron 45 ships Node 24);
// it replaces the v8-compile-cache package. Cache dir: <os temp>/node-compile-cache.
try { require('module').enableCompileCache?.(); } catch (_) { /* no cache: slower start only */ }

const __T0 = process.hrtime.bigint();
const __ms = () => Number(process.hrtime.bigint() - __T0) / 1e6;

const { app } = require('electron');
// The zip build keeps its data next to the exe; before anything reads userData (the lock too).
require('./core/portable').setup();
const { initializeApp, setupAppEvents, startDeferredCompilerWork } = require('./core/app-lifecycle');

if (process.platform === 'win32') {
    app.setAppUserModelId('com.quangquy.cppide');
}
if (process.platform === 'darwin') {
    process.env.PATH = require('./shared/platform').macToolPath(process.env.PATH, app.getPath('home'));
}

// The first <video> (the theme's background) made Chromium ask every video encoder on the machine
// what it can do; their drivers stayed loaded and took ~110 MB of the GPU process. Nothing here
// encodes on the GPU: sharing a theme (theme-share.js) asks for a software encoder. Decoding is separate.
app.commandLine.appendSwitch('disable-accelerated-video-encode');

const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
    console.log('[App] Another instance is already running. Quitting...');
    app.quit();
    process.exit(0);
}

setupAppEvents();
require('./core/app-protocol').registerScheme();

// Files from "Open with" / the command line; the renderer asks for them after its session restore.
require('./services/launch-files').add(process.argv, process.cwd());

app.whenReady().then(async () => {
    // Show splash screen immediately
    const { createSplashWindow, closeSplashWindow } = require('./windows/splash-window');
    createSplashWindow();

    console.log(`[PERF] whenReady @ ${__ms().toFixed(0)}ms`);
    await initializeApp();
    console.log(`[PERF] initializeApp done @ ${__ms().toFixed(0)}ms`);
    
    // Lazy load window & handlers
    const { createMainWindow, getAppRoot } = require('./windows/main-window');
    // Once, after updating from a version that ran the page from file://.
    await require('./core/app-protocol').migrateFileOriginStorage(getAppRoot());
    const mainWindow = createMainWindow();
    console.log(`[PERF] createMainWindow done @ ${__ms().toFixed(0)}ms`);
    
    const registerAllHandlers = require('./ipc');
    registerAllHandlers(mainWindow);

    // None of this is needed to show the editor: the compiler warm-up and PCH
    // build (g++ processes), and the updater and Discord RPC (~170 ms of module
    // loading). They start once the page has loaded, so a slow machine spends
    // its first seconds on the UI.
    let deferredStarted = false;
    const startDeferredWork = () => {
        if (deferredStarted) return;
        deferredStarted = true;
        startDeferredCompilerWork();
        require('./core/url-scheme').register();
        require('./shared/theme-assets').importMissing();
        setTimeout(() => {
            require('./services/auto-update-service').initialize(mainWindow);
            require('./services/discord-rpc-service').connect();
        }, 1500);
    };

    let revealed = false;
    const revealMainWindow = (reason) => {
        if (revealed) return;
        revealed = true;
        closeSplashWindow();
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.show();
            mainWindow.focus();
        }
        console.log(`[PERF] main window shown @ ${__ms().toFixed(0)}ms (${reason})`);
    };

    // Not on 'ready-to-show': that fires on the first paint, before the renderer has read the
    // settings and applied the theme, so the window opened in the default colours and then
    // switched. By 'did-finish-load' the DOMContentLoaded handlers (applySettings) have run.
    mainWindow.webContents.once('did-finish-load', () => {
        console.log(`[PERF] renderer did-finish-load @ ${__ms().toFixed(0)}ms`);
        revealMainWindow('did-finish-load');
        startDeferredWork();
    });
    mainWindow.webContents.once('dom-ready', () => {
        console.log(`[PERF] renderer dom-ready @ ${__ms().toFixed(0)}ms`);
    });

    // Safety net: never let the splash hang longer than 10s.
    setTimeout(() => {
        revealMainWindow('fallback-timeout');
        startDeferredWork();
    }, 10000);

    console.log('[App] Sameko Dev C++ is ready!');
});

// Interactive shells are children of the main process: do not leave them
// running (and holding their PTYs) after the window is gone.
app.on('before-quit', () => {
    try { require('./services/terminal/pty-service').disposeAll(); } catch (_) { }
});

app.on('will-quit', (event) => {
    // Require on demand to avoid blocking startup
    const discordRPC = require('./services/discord-rpc-service');
    try { require('./services/competitive/test-runs').stopAllTestRuns(); } catch (_) { }
    try { require('./services/compiler').stopProcess(); } catch (_) { }
    if (!discordRPC.isRpcConnected()) return; // nothing to clear, let quit proceed
    event.preventDefault();
    discordRPC.destroy().finally(() => {
        app.quit();
    });
});

process.on('uncaughtException', (error) => {
    console.error('[App] Uncaught Exception:', error);
});

process.on('unhandledRejection', (reason, promise) => {
    console.error('[App] Unhandled Rejection at:', promise, 'reason:', reason);
});
