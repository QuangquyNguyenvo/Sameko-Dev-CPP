'use strict';

/*
 * Loaded into the app's main process by the gui suites (electron -r). Keeps a test run out of the
 * way of whoever is using the computer: the app and everything it starts (g++, gdb, clangd) runs
 * below normal priority, and its windows open off screen, without taking the focus or a taskbar
 * button. They still paint and run at full speed, and the real mouse cannot reach them.
 *   TEST_SHOW=1 npm test -- docking     to watch a suite
 */

const os = require('node:os');

try { os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (_) { /* not allowed here */ }

// The app opens files named on its command line, and this one is.
const at = process.argv.indexOf(__filename);
if (at > 0) process.argv.splice(at - 1, 2);

if (!process.env.TEST_SHOW) {
    const { app } = require('electron');
    // An off-screen window counts as covered, and Chromium would stop painting it.
    app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
    app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
    app.commandLine.appendSwitch('disable-renderer-backgrounding');
    app.on('browser-window-created', (event, win) => {
        const away = () => { if (!win.isDestroyed()) win.setPosition(-20000, -20000); };
        win.setSkipTaskbar(true);
        win.show = () => { away(); win.showInactive(); away(); };
        win.focus = () => { };
        win.webContents.setBackgroundThrottling(false);
        win.on('maximize', away);
    });
}
