'use strict';

/**
 * Community themes and shared theme files. The service is loaded on first use: most sessions never
 * open the community page.
 * @module app/ipc/theme-store-handlers
 */

const fsp = require('fs').promises;
const { ipcMain, dialog, shell, BrowserWindow } = require('electron');
const { IPC } = require('../shared/constants');

const store = () => require('../services/theme-store');

/** A handler that answers { success: true, … }, or { success: false } with a reason the page has words for. */
const answer = (fn) => async (event, arg) => {
    try {
        return { success: true, ...await fn(arg, event) };
    } catch (error) {
        console.warn('[ThemeStore]', error.message);
        return { success: false, reason: error.code === 'gone' ? 'gone' : error.reason || 'failed', problems: error.problems || [] };
    }
};

function registerHandlers() {
    ipcMain.handle(IPC.THEME.STORE_LIST, answer(() => store().list()));
    ipcMain.handle(IPC.THEME.STORE_THUMB, answer(async (id) => ({ url: await store().thumb(id) })));
    ipcMain.handle(IPC.THEME.STORE_INSTALL, answer((id) => store().install(id)));
    ipcMain.handle(IPC.THEME.STORE_VISIT, answer(async ({ page, id }) => {
        const url = store().pageUrl(page, id);
        if (!url) throw new Error('no such page');
        await shell.openExternal(url);
    }));
    ipcMain.handle(IPC.THEME.STORE_SEND, answer(({ theme, images, source, updates }) => store().send(theme, images, source, updates)));
    ipcMain.handle(IPC.THEME.STORE_SENT, answer((id) => store().sent(id)));
    ipcMain.handle(IPC.THEME.STORE_MINE, answer(() => store().mine()));
    ipcMain.handle(IPC.THEME.STORE_TAKE_BACK, answer((id) => store().takeBack(id)));
    ipcMain.handle(IPC.THEME.PACKAGE_OPEN, answer((text) => store().openPackage(text)));
    ipcMain.handle(IPC.THEME.PACKAGE_SAVE, answer(async ({ theme, images }, event) => {
        const { text, fileName } = store().makePackage(theme, images);
        const result = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
            defaultPath: fileName,
            filters: [{ name: 'Sameko theme', extensions: ['json'] }],
        });
        if (result.canceled || !result.filePath) return { canceled: true };
        await fsp.writeFile(result.filePath, text, 'utf-8');
        return { path: result.filePath };
    }));
}

module.exports = { registerHandlers };
