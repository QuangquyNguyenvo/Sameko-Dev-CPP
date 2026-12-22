/**
 * Sameko Dev C++ IDE - Interactive terminal configuration helpers.
 *
 * Pure, testable functions: no Electron and no node-pty here. pty-service.js
 * uses them, and test/unit/terminal-shell.js exercises them in plain Node.
 *
 * @module app/services/terminal/shell-config
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

// Never hand credentials of the host process to an interactive shell. The app
// itself never stores a token, but a user's environment might contain one.
const SENSITIVE_ENV = /(?:^|_)(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIALS|PAT)$/i;

const SIZE_LIMITS = { cols: [20, 500], rows: [5, 200] };

/** Clamp renderer-supplied dimensions to something node-pty can always open. */
function clampSize(cols, rows) {
    const limit = (value, [min, max], fallback) => {
        const n = Number(value);
        return Number.isFinite(n) && n > 0 ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
    };
    return {
        cols: limit(cols, SIZE_LIMITS.cols, 80),
        rows: limit(rows, SIZE_LIMITS.rows, 24)
    };
}

/**
 * Choose the shell. A configured path wins if it resolves; otherwise use the
 * platform default. `which` / `exists` are injected so this stays testable.
 *
 * @param {Object} [options]
 * @param {string} [options.configured] shell path from Settings
 * @param {Function} [options.which] lookup by name (app/shared/platform.which)
 * @param {Function} [options.exists] fs.existsSync by default
 * @returns {string} shell executable
 */
function resolveShell(options = {}) {
    const {
        platform = process.platform,
        env = process.env,
        which = () => null,
        exists = fs.existsSync,
        configured = ''
    } = options;

    // platform.which() adds the platform's ".exe" itself, so it is given bare names:
    // "powershell.exe" would be looked up as "powershell.exe.exe" and never found.
    const lookup = name => which(String(name).replace(/\.exe$/i, ''));

    const wanted = String(configured || '').trim();
    if (wanted) {
        const byName = lookup(wanted);
        if (byName) return byName;
        if (path.isAbsolute(wanted) && exists(wanted)) return wanted;
        // An unknown configured shell is ignored rather than failing to start.
    }

    if (platform === 'win32') {
        for (const name of ['pwsh', 'powershell', 'cmd']) {
            const found = lookup(name);
            if (found) return found;
        }
        return env.ComSpec || env.COMSPEC || 'C:\\Windows\\System32\\cmd.exe';
    }

    for (const candidate of [env.SHELL, '/bin/bash', '/bin/zsh', '/bin/sh']) {
        if (candidate && path.isAbsolute(candidate) && exists(candidate)) return candidate;
    }
    for (const name of ['bash', 'zsh', 'sh']) {
        const found = which(name);
        if (found) return found;
    }
    return '/bin/sh';
}

/** Keep the shell quiet without losing the user's profile. */
function shellArgs(shell, platform = process.platform) {
    // Split on both separators: this runs on whichever OS built the path.
    const name = String(shell).split(/[\\/]/).pop().toLowerCase();
    if (platform === 'win32' && (name === 'powershell.exe' || name === 'pwsh.exe')) {
        return ['-NoLogo'];
    }
    // As Terminal.app does: a login shell reads .zprofile, where Homebrew adds itself to PATH.
    if (platform === 'darwin' && ['zsh', 'bash', 'fish', 'sh'].includes(name)) return ['-l'];
    // A PTY makes the shell interactive on its own, so no -i / -l is needed.
    return [];
}

/**
 * Validate the requested working directory. Stale tab paths fall back to home
 * so node-pty never throws at spawn time.
 */
function resolveCwd(options = {}) {
    const { cwd, fallback = os.homedir(), stat = fs.statSync } = options;
    for (const candidate of [cwd, fallback, os.homedir()]) {
        if (!candidate) continue;
        try {
            const resolved = path.resolve(String(candidate));
            if (stat(resolved).isDirectory()) return resolved;
        } catch (_) { /* not there: try the next candidate */ }
    }
    return path.resolve(String(fallback || os.homedir()));
}

/**
 * Build the child environment: copy the host env minus anything credential-ish,
 * add terminal capabilities and extra bin dirs (bundled GCC, system tools).
 * `baseEnv` is normally getCompilerEnv(), which already has the bundled GCC.
 */
function buildEnv(options = {}) {
    const { baseEnv = process.env, extraPath = [], extra = {}, platform = process.platform } = options;
    const env = {};
    for (const [key, value] of Object.entries(baseEnv)) {
        if (value === undefined || SENSITIVE_ENV.test(key)) continue;
        env[key] = String(value);
    }

    const sep = path.delimiter;
    // A copied environment can hold both PATH and Path: keep exactly one entry.
    const pathKeys = Object.keys(env).filter(k => k.toUpperCase() === 'PATH');
    const pathKey = pathKeys[0] || 'PATH';
    for (const key of pathKeys.slice(1)) delete env[key];
    const parts = String(env[pathKey] || '').split(sep).filter(Boolean);
    const add = extraPath.filter(dir => dir && !parts.includes(dir));
    env[pathKey] = [...add, ...parts].join(sep);

    // An app opened from Finder has no locale, and the shell would garble every accented letter.
    if (platform === 'darwin' && !env.LANG && !env.LC_ALL && !env.LC_CTYPE) env.LANG = 'en_US.UTF-8';

    env.TERM = 'xterm-256color';
    env.COLORTERM = 'truecolor';
    return Object.assign(env, extra);
}

module.exports = {
    SENSITIVE_ENV,
    clampSize,
    resolveShell,
    shellArgs,
    resolveCwd,
    buildEnv
};
