'use strict';

const { lstat, readlink, realpath } = require('fs').promises;
const path = require('path');
const { IS_WIN } = require('./platform');

const EXTENDED_DRIVE = /^[\\/]{2}\?[\\/](?=[a-z]:[\\/])/i;
const DRIVE_PATH = /^[a-z]:[\\/]/i;

function normalizeLocalMediaPath(file) {
    if (typeof file !== 'string' || !file || file.includes('\0')) return null;
    if (!IS_WIN) return file.startsWith('/') && !/^[\\/]{2}/.test(file) ? path.resolve(file) : null;

    file = file.replace(EXTENDED_DRIVE, '');
    if (!DRIVE_PATH.test(file) || file.slice(2).includes(':')) return null;
    const absolute = path.resolve(file);
    // Chromium and Windows file APIs can interpret these aliases differently.
    if (absolute.slice(3).split(path.sep).some(part => /[. ]$/.test(part))) return null;
    return absolute;
}

/** Resolve links before opening media. On Windows, never probe through a link to a network share. */
async function resolveLocalMedia(file) {
    let candidate = normalizeLocalMediaPath(file);
    if (!candidate) return null;
    try {
        if (!IS_WIN) {
            const resolved = await realpath(candidate);
            const info = await lstat(resolved);
            return info.isFile() ? { file: resolved, size: info.size } : null;
        }

        // lstat only avoids following the final component. Inspect each parent directory first.
        for (let hops = 0; hops <= 40; hops++) {
            let current = path.parse(candidate).root;
            const parts = candidate.slice(current.length).split(path.sep);
            for (let i = 0; i < parts.length; i++) {
                current = path.join(current, parts[i]);
                const info = await lstat(current);
                if (info.isSymbolicLink()) {
                    const target = (await readlink(current)).replace(EXTENDED_DRIVE, '');
                    if (/^[\\/]{2}|^[a-z]:(?![\\/])/i.test(target)) return null;
                    const resolved = normalizeLocalMediaPath(path.resolve(path.dirname(current), target));
                    if (!resolved) return null;
                    candidate = path.join(resolved, ...parts.slice(i + 1));
                    break;
                }
                if (i === parts.length - 1) return info.isFile() ? { file: current, size: info.size } : null;
                if (!info.isDirectory()) return null;
            }
        }
    } catch (_) { /* Missing or inaccessible file. */ }
    return null;
}

module.exports = { normalizeLocalMediaPath, resolveLocalMedia };
