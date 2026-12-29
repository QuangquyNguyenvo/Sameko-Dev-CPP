/**
 * Sameko Dev C++ IDE - Competitive Programming IPC Handlers
 * Handles CP Companion and batch testing
 * @module app/ipc/competitive-handlers
 */

'use strict';

const { ipcMain, app } = require('electron');
const path = require('path');
const fs = require('fs');
const competitive = require('../services/competitive');
const { bundleIncludes } = require('../services/competitive/source-bundler');
const { IPC } = require('../shared/constants');
// Synchronous like the reads, so a read-sameko that follows a write-sameko
// always sees it (an async write could still be pending when the read runs).
const { writeFileAtomicSync } = require('../shared/fs-atomic');

/** A .sameko saved by Notepad starts with a byte order mark, which JSON.parse refuses. */
const readSamekoText = (file) => fs.readFileSync(file, 'utf-8').replace(/^\uFEFF/, '');

let mainWindow = null;

function setMainWindow(window) {
    mainWindow = window;

    // Setup callbacks
    competitive.setOnProblemReceived((problem) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('problem-received', problem);
        }
    });

    competitive.setOnFocusWindow(() => {
        if (mainWindow) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.setAlwaysOnTop(true);
            mainWindow.show();
            mainWindow.focus();
            mainWindow.setAlwaysOnTop(false);
            if (!mainWindow.isFocused()) mainWindow.flashFrame(true);
        }
    });
}

/**
 * Register all competitive programming IPC handlers
 */
function send(channel, data) {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, data);
}

function registerHandlers() {
    // Sameko Companion extension: lives on the CC server, so it starts with it.
    // Creating it does no I/O (approved origins are read on the first request).
    competitive.configureBridge({
        stateDir: path.join(app.getPath('userData'), 'state'),
        appInfo: { name: 'Sameko Dev C++', version: app.getVersion() },
        onStatusChange: (status) => send(IPC.EVENTS.OJ_BRIDGE_STATUS, status),
        onSubmitStatus: (ev) => send(IPC.EVENTS.OJ_SUBMIT_STATUS, ev),
        onFetchFailed: (ev) => send(IPC.EVENTS.OJ_FETCH_FAILED, ev),
        onPairRequest: (req) => send(IPC.EVENTS.OJ_PAIR_REQUEST, req),
    });

    ipcMain.handle(IPC.OJ.STATUS, async () => competitive.getBridge().getStatus());
    ipcMain.handle(IPC.OJ.SUBMIT, async (event, job) => {
        // A judge takes one file: paste the solution's own headers (#include "lib/x.hpp") in.
        let merged = [];
        if (job && (job.language === 'cpp' || job.language === 'c') && typeof job.filePath === 'string') {
            const bundled = bundleIncludes(job.source, job.filePath, { openFiles: job.openFiles });
            merged = bundled.merged;
            job = { ...job, source: bundled.source };
        }
        const result = competitive.getBridge().submit(job);
        return result && result.success && merged.length ? { ...result, merged } : result;
    });
    ipcMain.handle(IPC.OJ.FETCH_PROBLEM, async (event, req) => competitive.getBridge().fetchProblem(req));
    ipcMain.handle(IPC.OJ.PAIR_RESPOND, async (event, r) => competitive.getBridge().respondPair(r));
    ipcMain.handle(IPC.OJ.SET_THEME, async (event, t) => competitive.getBridge().setTheme(t));

    // CP Companion server control
    ipcMain.handle('cc-start-server', async () => {
        // A profile under the temp folder is a test or probe run (see AGENTS.md "Verifying a
        // change"). It must not listen on the real port: the developer's own browser extension
        // would connect to it, and a test that exercises Submit could reach a real judge.
        const profile = path.resolve(app.getPath('userData')).toLowerCase();
        const temp = path.resolve(require('os').tmpdir()).toLowerCase();
        if (profile.startsWith(temp + path.sep)) return await competitive.startServer({ port: 0 });
        return await competitive.startServer();
    });

    ipcMain.handle('cc-open-extension-page', async () => {
        return competitive.openExtensionPage();
    });

    // Batch testing
    // args: a stress-test generator's seed (plain words only, see batch-tester.js).
    // checker: a compiled testlib checker that judges instead (competitive/checker.js).
    // inputPath / expectedPath: a test kept on disk. fileIO: a problem judged through files.
    // interactor: a compiled testlib interactor (competitive/interactor.js).
    // runId: the run STOP ends (competitive/test-runs.js). store: large output stays in main
    // until OUTPUT asks for it (competitive/test-output-store.js).
    ipcMain.handle(IPC.TESTS.RUN, async (event, options = {}) => {
        const { exePath, input, expectedOutput, timeLimit, memoryLimit, compare, checker, cwd, args,
            inputPath, expectedPath, fileIO, interactor, debug, testMeta, profiling, outputMode, runId, store } = options;
        return await competitive.runTest({
            exePath, input, expectedOutput, timeLimit, memoryLimit, compare, checker, cwd, args,
            inputPath, expectedPath, fileIO, interactor, debug, testMeta, profiling, outputMode, runId, store
        });
    });
    ipcMain.handle(IPC.TESTS.STOP, (event, runId) => competitive.stopTestRun(runId));
    ipcMain.handle(IPC.TESTS.OUTPUT, (event, request) => competitive.readTestOutput(request));

    ipcMain.handle(IPC.TESTS.IMPORT, (event, folder) => require('../services/competitive/test-files').importTests(folder));
    ipcMain.handle(IPC.TESTS.EXPORT, (event, options) => require('../services/competitive/test-files').exportTests(options));
    ipcMain.handle(IPC.TESTS.DEBUG_DIR, (event, options) => require('../services/competitive/test-files').prepareDebugDir(options));

    // ==================== .sameko file handlers ====================

    /**
     * Read .sameko metadata file from a folder
     */
    ipcMain.handle('read-sameko', async (event, folderPath) => {
        try {
            const samekoPath = path.join(folderPath, '.sameko');
            if (!fs.existsSync(samekoPath)) {
                return { exists: false, data: null };
            }
            const content = readSamekoText(samekoPath);
            if (!content.trim()) return { exists: false, data: null };   // nothing in it to lose
            return { exists: true, data: JSON.parse(content) };
        } catch (err) {
            console.error('[Competitive] Failed to read .sameko:', err);
            return { exists: false, data: null, error: err.message };
        }
    });

    /**
     * Write .sameko metadata file to a folder
     */
    ipcMain.handle('write-sameko', async (event, { folderPath, data }) => {
        try {
            const samekoPath = path.join(folderPath, '.sameko');
            const content = JSON.stringify(data, null, 2);
            writeFileAtomicSync(samekoPath, content, 'utf-8');
            return { success: true };
        } catch (err) {
            console.error('[Competitive] Failed to write .sameko:', err);
            return { success: false, error: err.message };
        }
    });

    /**
     * Create a new contest folder with problem files and .sameko metadata.
     * contents: problem ID → text of its new file (the user's template, filled in by the renderer).
     */
    ipcMain.handle('create-contest', async (event, { parentDir, name, problemIds, platform, contents = {} }) => {
        try {
            const contestDir = path.join(parentDir, name);
            const samekoPath = path.join(contestDir, '.sameko');

            // A contest of this name already exists: keep its statuses, times and
            // approaches, and only add the problems it does not have yet.
            let existing = null;
            if (fs.existsSync(samekoPath)) {
                try {
                    existing = JSON.parse(readSamekoText(samekoPath));
                } catch (err) {
                    return { success: false, error: `"${name}" already has a .sameko file that could not be read (${err.message}). It was left unchanged.` };
                }
                if (!existing || typeof existing !== 'object' || (existing.type && existing.type !== 'contest')) {
                    return { success: false, error: `"${name}" already exists and is not a contest. Nothing was changed.` };
                }
            }

            // Create contest directory
            if (!fs.existsSync(contestDir)) {
                fs.mkdirSync(contestDir, { recursive: true });
            }

            // Create .cpp files for each problem
            const problems = existing && Array.isArray(existing.problems) ? existing.problems : [];
            const known = new Set(problems.map(p => p && p.id));
            const added = [];
            for (const id of problemIds) {
                const filePath = path.join(contestDir, `${id}.cpp`);
                if (!fs.existsSync(filePath)) {
                    fs.writeFileSync(filePath, contents[id] ?? '', 'utf-8');
                }
                if (known.has(id)) continue;
                known.add(id);
                added.push(id);
                problems.push({
                    id,
                    label: '',
                    status: 'todo',
                    timeSpentMs: 0,
                    activeApproach: null,
                    approaches: []
                });
            }

            // Create .sameko metadata, or add the new problems to the existing one.
            const samekoData = existing
                ? { ...existing, type: 'contest', problems }
                : {
                    type: 'contest',
                    name,
                    platform: platform || 'Other',
                    date: new Date().toISOString().split('T')[0],
                    problems
                };
            if (!existing || added.length) {
                writeFileAtomicSync(samekoPath, JSON.stringify(samekoData, null, 2), 'utf-8');
            }

            return { success: true, contestDir: contestDir.replace(/\\/g, '/'), existed: !!existing, added };
        } catch (err) {
            console.error('[Competitive] Failed to create contest:', err);
            return { success: false, error: err.message };
        }
    });

}

module.exports = {
    registerHandlers,
    setMainWindow,
};
