/**
 * Sameko Dev C++ IDE - outputs of Run All Tests, kept on disk.
 *
 * The renderer used to hold every test's whole output. With `store` a result carries small
 * outputs as they are, up to a budget per run; the others go to files in a private temp folder
 * of this process and the result carries an opaque ref, the length and the first characters.
 * The text is read back when its test is opened.
 * @module app/services/competitive/test-output-store
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { StringDecoder } = require('string_decoder');
const { appTempDir, ensurePrivateDir } = require('../../shared/platform');

const REF = /^[0-9a-f]{32}$/;
const EXPECTED_PREVIEW_CHARS = 64 * 1024;
const BUDGETS_KEPT = 64;

const LIMITS = {
    inlineChars: 16 * 1024,              // one output sent as it is
    runInlineChars: 4 * 1024 * 1024,     // all of a run's outputs, stderr and heads together
    stderrChars: 4 * 1024,
    headChars: 1024,
    diskBytes: 512 * 1024 * 1024,
};

/** The first `max` characters, not ending in half a surrogate pair. */
function head(text, max) {
    if (text.length <= max) return text;
    const last = text.charCodeAt(max - 1);
    return text.slice(0, last >= 0xD800 && last <= 0xDBFF ? max - 1 : max);
}

/** The first `chars` characters of a UTF-8 file, reading no more than they can take. */
async function readPreview(file, chars = EXPECTED_PREVIEW_CHARS) {
    const stat = await fs.promises.stat(file);
    if (!stat.isFile()) throw new Error('Expected a regular file');
    const handle = await fs.promises.open(file, 'r');
    try {
        const buffer = Buffer.alloc(chars * 3);   // UTF-8 takes at most 3 bytes per UTF-16 unit
        let length = 0;
        while (length < buffer.length) {
            const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
            if (!bytesRead) break;
            length += bytesRead;
        }
        // The decoder holds back a character the read cut in two.
        const decoder = new StringDecoder('utf8');
        const text = decoder.write(buffer.subarray(0, length)) + (length < buffer.length ? decoder.end() : '');
        return { text: head(text, chars), size: stat.size, truncated: length < stat.size || text.length > chars };
    } finally {
        await handle.close();
    }
}

async function readHead(file, chars) {
    return (await readPreview(file, chars)).text;
}

/**
 * @param {{root: string, limits?: object}} options - root: the folder shared by all app processes
 */
function createStore({ root, limits = {} }) {
    const max = { ...LIMITS, ...limits };
    const entries = new Map();    // ref -> {file, bytes}, least recently used first
    const budgets = new Map();    // run id -> {left: inline characters}
    let bytesUsed = 0;
    let dir = null;

    /** Removes the folders of app processes that are gone (a crash, a kill). */
    function sweep() {
        let names = [];
        try { names = fs.readdirSync(root); } catch (_) { }
        for (const name of names) {
            const pid = Number((/^(\d+)-[0-9a-f]+$/.exec(name) || [])[1]);
            if (!pid) continue;
            if (pid === process.pid) continue;
            try { process.kill(pid, 0); continue; } catch (err) { if (err.code !== 'ESRCH') continue; }
            fs.promises.rm(path.join(root, name), { recursive: true, force: true }).catch(() => { });
        }
    }

    function folder() {
        if (dir) {
            if (!fs.existsSync(dir)) ensurePrivateDir(dir);   // a temp cleaner took it
            return dir;
        }
        ensurePrivateDir(root);
        sweep();
        const own = path.join(root, `${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
        ensurePrivateDir(own);
        dir = own;
        process.on('exit', dispose);   // Electron emits it on quit too
        return dir;
    }

    function drop(ref) {
        const entry = entries.get(ref);
        if (!entry) return;
        entries.delete(ref);
        bytesUsed -= entry.bytes;
        fs.promises.rm(entry.file, { force: true }).catch(() => { });
    }

    /** Writes a text to disk. @returns {Promise<string>} its ref, '' when it could not be kept */
    async function write(text) {
        const bytes = Buffer.byteLength(text, 'utf8');
        if (bytes > max.diskBytes) return '';
        const ref = crypto.randomBytes(16).toString('hex');
        try {
            const file = path.join(folder(), ref);
            // Counted before the write, so texts written side by side share the budget.
            entries.set(ref, { file, bytes });
            bytesUsed += bytes;
            while (bytesUsed > max.diskBytes) drop(entries.keys().next().value);
            await fs.promises.writeFile(file, text, { encoding: 'utf8', mode: 0o600 });
            if (entries.has(ref)) return ref;
            await fs.promises.rm(file, { force: true });   // pushed out while it was written
        } catch (err) {
            console.warn('[TestOutputs] could not keep an output:', err.message);
            drop(ref);
        }
        return '';
    }

    /** @returns {Promise<string|null>} null when it is not kept (any more) */
    async function read(ref, preview = false) {
        const entry = typeof ref === 'string' && REF.test(ref) ? entries.get(ref) : null;
        if (!entry) return null;
        entries.delete(ref);      // the newest use
        entries.set(ref, entry);
        try {
            return preview ? await readHead(entry.file) : await fs.promises.readFile(entry.file, 'utf8');
        } catch (_) {
            drop(ref);
            return null;
        }
    }

    function budgetOf(runId) {
        if (!runId) return { left: max.runInlineChars };
        let budget = budgets.get(runId);
        if (!budget) {
            budgets.set(runId, budget = { left: max.runInlineChars });
            while (budgets.size > BUDGETS_KEPT) budgets.delete(budgets.keys().next().value);
        }
        return budget;
    }

    /** A runTest result as the renderer keeps it: no large text in it. */
    async function pack(result, runId) {
        const { expectedPreview, ...packed } = result;   // read when its test is opened
        const budget = budgetOf(runId);
        const within = (text) => {
            if (text.length > budget.left) return '';
            budget.left -= text.length;
            return text;
        };
        if (typeof packed.error === 'string') packed.error = within(head(packed.error, max.stderrChars));
        const output = result.output;
        if (typeof output !== 'string') return packed;
        if (output.length <= max.inlineChars && output.length <= budget.left) {
            budget.left -= output.length;
            return packed;
        }
        delete packed.output;
        packed.outputLength = output.length;
        packed.outputHead = within(head(output, max.headChars));
        const ref = await write(output);
        if (ref) packed.outputRef = ref;
        else packed.outputUnavailable = true;
        return packed;
    }

    /** For the renderer: the output of a ref, and the start of an expected output kept on disk. */
    async function readForView(request) {
        if (!request || typeof request !== 'object' || Array.isArray(request)) return { success: false };
        const { ref, expectedPath, preview } = request;
        if (ref === undefined && (typeof expectedPath !== 'string' || !expectedPath)) return { success: false };
        const answer = { success: true };
        if (ref !== undefined) {
            const output = await read(ref, preview === true);
            if (output === null) return { success: false, missing: true };
            answer.output = output;
        }
        if (typeof expectedPath === 'string' && expectedPath) {
            const expected = await readPreview(expectedPath).catch(() => null);
            if (!expected) return { success: false, missing: true };
            answer.expectedPreview = expected.text;
            answer.expectedSize = expected.size;
            answer.expectedTruncated = expected.truncated;
        }
        return answer;
    }

    function dispose() {
        process.removeListener('exit', dispose);
        entries.clear();
        bytesUsed = 0;
        if (!dir) return;
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { }
        dir = null;
    }

    return { pack, read, readForView, dispose, get dir() { return dir; }, get bytesUsed() { return bytesUsed; } };
}

let shared = null;
function getStore() {
    return shared || (shared = createStore({ root: appTempDir('cpp-ide-results') }));
}

module.exports = {
    createStore,
    readHead,
    EXPECTED_PREVIEW_CHARS,
    getStore,
};
