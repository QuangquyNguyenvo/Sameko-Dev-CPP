'use strict';

/**
 * Tells the explorer when files appear in or disappear from the folders it shows.
 *
 * Windows and macOS watch the opened folder once, with everything below it: a handle on a
 * subfolder would keep Windows from renaming or deleting the folder above it. Linux, where that is
 * emulated with a watch per folder anyway, watches only the folders shown.
 */
const fs = require('fs');
const path = require('path');

const RECURSIVE = process.platform === 'win32' || process.platform === 'darwin';
const MAX_FOLDERS = 64;
const DELAY = 200;
// What the explorer hides, and files that come and go while a build or a save runs.
const IGNORED = /^\.|~$|\.(exe|o|obj|ilk|pdb|gch|tmp|crswap)$/i;

let watchers = [];
let shown = new Set();
let key = '';
let timer = null;
let current = null;   // the arguments of the last watch()

const norm = (p) => {
    const full = path.resolve(p);
    return process.platform === 'linux' ? full : full.toLowerCase();
};

function stop() {
    clearTimeout(timer);
    timer = null;
    for (const watcher of watchers) { try { watcher.close(); } catch (_) { } }
    watchers = [];
    shown = new Set();
    key = '';
    current = null;
}

/**
 * Watches these folders instead of the previous ones; none stops watching.
 * @param {string|null} root the opened folder
 * @param {string[]} folders the folders whose content is on screen (root among them)
 * @param {() => void} notify called a moment after something changed, once for a burst
 */
function watch(root, folders, notify) {
    const list = root ? [...new Set(folders.map(norm))].slice(0, MAX_FOLDERS) : [];
    const next = list.length ? norm(root) + '|' + (RECURSIVE ? '' : list.join('|')) : '';
    const same = next === key && watchers.length > 0;
    if (!same) stop();
    shown = new Set(list);
    key = next;
    current = list.length ? { root, folders, notify } : null;
    if (same || !list.length) return;

    const changed = (folder) => (type, name) => {
        // "change" is new content of a file that is there already.
        if (type !== 'rename') return;
        if (name) {
            const full = path.join(folder, String(name));
            if (IGNORED.test(path.basename(full)) || !shown.has(norm(path.dirname(full)))) return;
        }
        clearTimeout(timer);
        timer = setTimeout(notify, DELAY);
    };
    for (const folder of RECURSIVE ? [root] : list) {
        try {
            const watcher = fs.watch(folder, { recursive: RECURSIVE, persistent: false }, changed(folder));
            // The folder is gone, or the drive does not report changes: Refresh still works.
            watcher.on('error', () => { try { watcher.close(); } catch (_) { } });
            watchers.push(watcher);
        } catch (_) { /* as above */ }
    }
}

/**
 * Stops watching when the opened folder is somewhere below `folder`, which is about to be moved.
 * @returns {() => void} watches again, unless another folder is watched by then
 */
function pauseBelow(folder) {
    if (!current || !norm(current.root).startsWith(norm(folder) + path.sep)) return () => { };
    const { root, folders, notify } = current;
    stop();
    return () => { if (!current) watch(root, folders, notify); };
}

module.exports = { watch, stop, pauseBelow };
