'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_RESULTS = 2000;
const MAX_QUERY_LENGTH = 512;
const MAX_LISTED_FILES = 5000;
const EXCLUDED_DIRECTORIES = new Set([
    '.git', 'node_modules', 'build', 'builds', 'dist', 'out', 'bin', 'obj', 'release', 'debug',
    '.next', 'cmakefiles', 'samekodevcpp'
]);
const BINARY_EXTENSION = /\.(?:exe|dll|so|dylib|a|lib|o|obj|gch|pch|class|jar|zip|gz|7z|pdf|png|jpe?g|gif|webp|ico|mp[34]|woff2?)$/i;
const BINARY_CONTROL = /[\x00-\x08\x0b\x0e-\x1f]/;

async function readSearchText(file, decoder, buffer) {
    const handle = await fs.open(file, 'r');
    try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null;
        let size = 0;
        while (size < buffer.length) {
            const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
            if (!bytesRead) break;
            size += bytesRead;
        }
        if (size > MAX_FILE_BYTES) return null;
        const text = decoder.decode(buffer.subarray(0, size));
        return BINARY_CONTROL.test(text) ? null : text;
    } finally {
        await handle.close();
    }
}

async function scan({ folder, query, caseSensitive, regex }) {
    if (!path.isAbsolute(folder) || !query || query.length > MAX_QUERY_LENGTH) return { status: 'invalid-query' };
    let pattern;
    try {
        const source = regex ? query : query.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&');
        pattern = new RegExp(source, caseSensitive ? 'u' : 'iu');
    } catch (_) {
        return { status: 'invalid-regex' };
    }

    const files = [];
    const folders = [folder];
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const buffer = Buffer.allocUnsafe(MAX_FILE_BYTES + 1);
    let count = 0;
    while (folders.length) {
        const dir = folders.pop();
        let entries;
        try {
            entries = await fs.opendir(dir);
        } catch (_) {
            if (dir === folder) return { status: 'unavailable' };
            continue;
        }
        for await (const entry of entries) {
            const file = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                const name = entry.name.toLowerCase();
                if (!EXCLUDED_DIRECTORIES.has(name) && !name.startsWith('cmake-build-')) folders.push(file);
            }
            if (!entry.isFile() || BINARY_EXTENSION.test(entry.name)) continue;
            const text = await readSearchText(file, decoder, buffer).catch(() => null);
            if (text === null) continue;

            const matches = [];
            const lines = text.split(/\r\n|\n|\r/);
            for (let index = 0; index < lines.length; index++) {
                const line = lines[index];
                const match = pattern.exec(line);
                if (!match) continue;
                const start = Math.max(0, match.index - 60);
                const end = start + 220;
                const preview = (start ? '…' : '') + line.slice(start, end) + (line.length > end ? '…' : '');
                matches.push({ line: index + 1, column: match.index + 1, preview });
                if (++count === MAX_RESULTS) break;
            }
            if (matches.length) files.push({ path: file, relativePath: path.relative(folder, file), matches });
            if (count === MAX_RESULTS) return { status: 'ok', count, files, capped: true };
        }
    }
    return { status: 'ok', count, files, capped: false };
}

// Main can read our bundled source from ASAR. Node workers can then start
// without needing an unpacked copy of the module.
let workerSource = null;
function readWorkerSource() {
    if (!workerSource) {
        workerSource = fs.readFile(__filename, 'utf8');
        workerSource.catch(() => { workerSource = null; });
    }
    return workerSource;
}

// The running search of each owner (a window's webContents id).
const searches = new Map();
let liveWorkers = 0;

/** Ends the owner's search, if one runs: it answers 'cancelled' and its worker stops. */
function cancelSearch(owner = null) {
    searches.get(owner)?.({ status: 'cancelled' });
}

/** Search a folder in a worker. Only the owner's newest search runs: it cancels the one before. */
async function searchInFiles(options, owner = null, timeoutMs = 10000) {
    cancelSearch(owner);
    if (typeof options?.folder !== 'string' || typeof options.query !== 'string') {
        return { status: 'invalid-query' };
    }
    return new Promise(resolve => {
        let worker = null;
        let timer = null;
        let done = false;
        const finish = result => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            if (searches.get(owner) === finish) searches.delete(owner);
            void worker?.terminate();
            resolve(result);
        };
        searches.set(owner, finish);
        readWorkerSource().then(source => {
            if (done) return;   // cancelled before its worker started
            // An expensive user regex must never block Electron's main process.
            worker = new Worker(source, { eval: true, workerData: options });
            liveWorkers++;
            worker.once('exit', () => liveWorkers--);
            timer = setTimeout(finish, timeoutMs, { status: 'timeout' });
            worker.once('message', finish);
            worker.on('error', () => finish({ status: 'unavailable' }));
            worker.once('exit', () => finish({ status: 'unavailable' }));
        }).catch(() => finish({ status: 'unavailable' }));
    });
}

/** Source and text files under a folder for Go to File: names only, nothing is read. */
async function listFiles(folder) {
    if (typeof folder !== 'string' || !path.isAbsolute(folder)) return { files: [], capped: false };
    const files = [];
    const folders = [folder];
    const deadline = Date.now() + 3000;
    while (folders.length) {
        const dir = folders.pop();
        let entries;
        try {
            entries = await fs.readdir(dir, { withFileTypes: true });
        } catch (_) {
            continue;
        }
        for (const entry of entries) {
            const file = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                const name = entry.name.toLowerCase();
                if (!EXCLUDED_DIRECTORIES.has(name) && !name.startsWith('cmake-build-')) folders.push(file);
            } else if (entry.isFile() && !BINARY_EXTENSION.test(entry.name)) {
                files.push({ path: file, relativePath: path.relative(folder, file) });
                if (files.length >= MAX_LISTED_FILES) return { files, capped: true };
            }
        }
        if (Date.now() > deadline) return { files, capped: true };
    }
    return { files, capped: false };
}

const FILTER_MAX_FILES = 3000;
const FILTER_MAX_DEPTH = 8;
const FILTER_READS = 16;   // folders read at once

/** Compiler output, as in the explorer (isBuildOutput in file-explorer-tree.js). */
function isBuildOutput(name, isDirectory) {
    if (isDirectory) return /\.dSYM$/i.test(name);
    return /\.(exe|o|obj|ilk|pdb|gch)$/i.test(name);
}

/**
 * The files the explorer's filter searches: depth first, in the order the folders list them,
 * capped. Folders are read ahead, side by side, in that same order.
 * @returns {Promise<Array<{name: string, path: string}>>}
 */
async function listFilterFiles(root) {
    if (typeof root !== 'string' || !path.isAbsolute(root)) return [];
    const out = [];
    const ahead = [];   // folders found and not asked for yet, the next one last
    let reading = 0;
    let seen = 0;
    let done = false;

    const read = async (node) => {
        reading++;
        try {
            for (const entry of await fs.readdir(node.dir, { withFileTypes: true })) {
                const { name } = entry;
                if (name.startsWith('.') || name === 'node_modules' || name === '__pycache__') continue;
                const isDirectory = entry.isDirectory();
                if (isBuildOutput(name, isDirectory)) continue;
                const full = `${node.dir}/${name}`.replace(/\\/g, '/');
                if (!isDirectory) {
                    node.items.push({ name, path: full });
                    seen++;
                } else if (node.depth < FILTER_MAX_DEPTH) {
                    node.items.push({ dir: full, depth: node.depth + 1, items: [], listing: null });
                }
            }
        } catch (_) { /* unreadable: skipped */ }
        reading--;
        for (let i = node.items.length - 1; i >= 0; i--) if (node.items[i].dir) ahead.push(node.items[i]);
        readAhead();
    };
    const list = (node) => (node.listing ??= read(node));
    const readAhead = () => {
        // Enough files are known once the limit is seen: whatever is still missing is read in order.
        while (!done && reading < FILTER_READS && seen < FILTER_MAX_FILES && ahead.length) {
            void list(ahead.pop());
        }
    };
    const walk = async (node) => {
        await list(node);
        for (const item of node.items) {
            if (out.length >= FILTER_MAX_FILES) return;
            if (item.dir) await walk(item);
            else out.push(item);
        }
    };

    await walk({ dir: root.replace(/\\/g, '/'), depth: 0, items: [], listing: null });
    done = true;
    return out;
}

if (isMainThread) {
    module.exports = { searchInFiles, cancelSearch, listFiles, listFilterFiles, liveSearchWorkers: () => liveWorkers };
} else {
    scan(workerData).then(result => parentPort.postMessage(result));
}
