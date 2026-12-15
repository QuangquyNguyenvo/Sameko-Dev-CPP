/**
 * Sameko Dev C++ IDE - Interactive terminal IPC handlers.
 * @module app/ipc/terminal-handlers
 */

'use strict';

const { ipcMain } = require('electron');
const { IPC } = require('../shared/constants');
const ptyService = require('../services/terminal/pty-service');

let mainWindow = null;

function setMainWindow(window) {
    mainWindow = window;
    ptyService.setSendToRendererCallback((channel, ...args) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(channel, ...args);
        }
    });
}

function registerHandlers() {
    ipcMain.handle(IPC.PTY.CREATE, async (event, request) => ptyService.create(request || {}));

    // Keystrokes and resizes are frequent: fire-and-forget, not invoke().
    ipcMain.on(IPC.PTY.WRITE, (event, request) => {
        if (request && typeof request === 'object') ptyService.write(request.id, request.data);
    });
    ipcMain.on(IPC.PTY.RESIZE, (event, request) => {
        if (request && typeof request === 'object') ptyService.resize(request.id, request.cols, request.rows);
    });

    ipcMain.handle(IPC.PTY.KILL, async (event, id) => ({ ok: ptyService.kill(String(id || '')) }));
    ipcMain.handle(IPC.PTY.LIST, async () => ptyService.list());
}

module.exports = { registerHandlers, setMainWindow };
