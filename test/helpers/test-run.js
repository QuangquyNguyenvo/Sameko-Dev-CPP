'use strict';

/**
 * For unit suites that run real programs through batch-tester.js without a compiler: the
 * programs are Node scripts (a built run.json, see languages.js). A checker or an interactor is
 * Node itself, which then runs its input.txt: the test's input is the script.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-run-'));
// The app's own temporary folders are made in here too: another suite running now has its own.
process.env.TEMP = process.env.TMP = process.env.TMPDIR = work;
const load = Module._load;
Module._load = function (request, ...rest) {
    if (request === 'electron') return { app: { getPath: () => work, isPackaged: false, on() { } } };
    return load.call(this, request, ...rest);
};

const { appTempDir } = require('../../app/shared/platform');
const buildRoot = path.join(appTempDir('cpp-ide-builds'), 'lang');
const built = [];

/** @returns {string} the artifact of a Node program, as runTest's exePath */
function nodeProgram(source) {
    fs.mkdirSync(buildRoot, { recursive: true });
    const dir = fs.mkdtempSync(path.join(buildRoot, 'unit-'));
    built.push(dir);
    const script = path.join(dir, 'main.js');
    fs.writeFileSync(script, source);
    const artifact = path.join(dir, 'run.json');
    fs.writeFileSync(artifact, JSON.stringify({ tool: 'node', args: [script] }));
    return artifact;
}

function cleanup() {
    for (const dir of [work, ...built]) {
        try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (_) { }
    }
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function alive(pid) {
    try { process.kill(pid, 0); return true; } catch (_) { return false; }
}

async function until(test, what, ms = 8000) {
    const end = Date.now() + ms;
    for (;;) {
        const value = await test();
        if (value) return value;
        if (Date.now() > end) throw new Error('timed out: ' + what);
        await sleep(20);
    }
}

module.exports = { work, nodeProgram, cleanup, sleep, alive, until };
