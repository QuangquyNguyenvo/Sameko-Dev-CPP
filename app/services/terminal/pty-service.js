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
        return failure('At most {0} terminals can be open at once.', MAX_SESSIONS);
    }

    let backend;
    try {
        backend = impl();
    } catch (err) {
        return failure('The terminal backend is unavailable: {0}', err.message);
    }

    const shell = config.resolveShell({
        configured: request.shellPath,
        which: platform.which
    });
    if (!shell) {
        return failure('PowerShell was not found. Install PowerShell 7 (pwsh.exe) or Windows PowerShell (powershell.exe), or set the shell path in Settings.');
    }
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
        return failure('Could not start {0}: {1}', shell, err.message);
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

/** An error as English text plus its template and values, so the renderer can translate it. */
function failure(template, ...args) {
    const error = template.replace(/\{(\d+)\}/g, (m, i) => String(args[i]));
    return { ok: false, error, template, args };
}

const WRITE_CHUNK = 16384;
const MAX_WRITE = 8 * 1024 * 1024;

function write(id, data) {
    const session = sessions.get(id);
    if (!session || !session.alive || typeof data !== 'string' || data.length > MAX_WRITE) return false;
    // A pasted test can be large: ConPTY and a pty's input queue take it in pieces.
    try {
        for (let i = 0; i < data.length;) {
            let end = Math.min(i + WRITE_CHUNK, data.length);
            // Never cut an emoji (a surrogate pair) in two.
            const last = data.charCodeAt(end - 1);
            if (end < data.length && last >= 0xD800 && last <= 0xDBFF) end--;
            session.proc.write(data.slice(i, end));
            i = end;
        }
        return true;
    } catch (_) { return false; }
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
