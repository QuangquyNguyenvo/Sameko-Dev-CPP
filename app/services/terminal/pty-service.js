/**
 * Sameko Dev C++ IDE - PTY-backed interactive shell sessions (main process).
 *
 * One node-pty process per shell tab. The renderer never sees Node or the PTY
 * handle: it only gets an opaque session id, data events and exit events.
 *
 * @module app/services/terminal/pty-service
 */

'use strict';

const os = require('os');
const config = require('./shell-config');
const platform = require('../../shared/platform');

const MAX_SESSIONS = 8;
const CHANNEL_DATA = 'pty:data';
const CHANNEL_EXIT = 'pty:exit';

let ptyImpl = null;               // loaded on the first shell, not at startup
let sendToRenderer = () => { };
const sessions = new Map();
let nextId = 1;

function impl() {
    if (!ptyImpl) ptyImpl = require('@lydell/node-pty');
    return ptyImpl;
}

/**
 * The compiler env (bundled MinGW GCC on PATH). Loaded lazily: the detector
 * needs Electron, so this module must stay requireable from plain Node tests.
 */
function baseEnv() {
    try {
        return require('../compiler/toolchain/detector').getCompilerEnv();
    } catch (_) {
        return process.env;
    }
}

/** Point main -> renderer events at the current (possibly recreated) window. */
function setSendToRendererCallback(cb) {
    sendToRenderer = typeof cb === 'function' ? cb : () => { };
}

function create(request = {}) {
    if (sessions.size >= MAX_SESSIONS) {
        return { ok: false, error: `At most ${MAX_SESSIONS} terminals can be open at once.` };
    }

    let backend;
    try {
        backend = impl();
    } catch (err) {
        return { ok: false, error: `The terminal backend is unavailable: ${err.message}` };
    }

    const shell = config.resolveShell({
        configured: request.shellPath,
        which: platform.which
    });
    const cwd = config.resolveCwd({ cwd: request.cwd, fallback: os.homedir() });
    const size = config.clampSize(request.cols, request.rows);

    // baseEnv() puts the bundled MinGW GCC on PATH (one PATH key only).
    // Filter credentials and add the system bin dirs for a GUI-launched app.
    const env = config.buildEnv({ baseEnv: baseEnv(), extraPath: platform.systemBinDirs() });

    let proc;
    try {
        proc = backend.spawn(shell, config.shellArgs(shell), {
            name: 'xterm-256color',
            cols: size.cols,
            rows: size.rows,
            cwd,
            env
        });
    } catch (err) {
        return { ok: false, error: `Could not start ${shell}: ${err.message}` };
    }

    const id = `shell-${nextId++}`;
    const session = { id, proc, shell, cwd, alive: true, ...size };
    sessions.set(id, session);

    proc.onData((data) => {
        if (session.alive) sendToRenderer(CHANNEL_DATA, { id, data });
    });
    proc.onExit(({ exitCode, signal }) => {
        session.alive = false;
        sendToRenderer(CHANNEL_EXIT, { id, exitCode, signal });
    });

    return { ok: true, id, shell, cwd, cols: size.cols, rows: size.rows };
}

function write(id, data) {
    const session = sessions.get(id);
    if (!session || !session.alive || typeof data !== 'string' || data.length > 65536) return false;
    try { session.proc.write(data); return true; } catch (_) { return false; }
}

function resize(id, cols, rows) {
    const session = sessions.get(id);
    if (!session || !session.alive) return false;
    const size = config.clampSize(cols, rows);
    try {
        session.proc.resize(size.cols, size.rows);
        session.cols = size.cols;
        session.rows = size.rows;
        return true;
    } catch (_) {
        return false;
    }
}

function kill(id) {
    const session = sessions.get(id);
    if (!session) return false;
    sessions.delete(id);
    session.alive = false;
    try { session.proc.kill(); } catch (_) { /* already gone */ }
    return true;
}

function list() {
    return [...sessions.values()].map(s => ({
        id: s.id, shell: s.shell, cwd: s.cwd, alive: s.alive,
        cols: s.cols, rows: s.rows, pid: s.proc.pid
    }));
}

/** No shell survives the app. Called from app 'before-quit'. */
function disposeAll() {
    for (const id of [...sessions.keys()]) kill(id);
}

module.exports = {
    create,
    write,
    resize,
    kill,
    list,
    disposeAll,
    setSendToRendererCallback,
    MAX_SESSIONS
};
