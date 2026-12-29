#!/usr/bin/env node
'use strict';

/*
 * Outputs of Run All Tests kept on disk (app/services/competitive/test-output-store.js), and
 * runTest with `store`: results without large text, expected files read under a budget.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { work, nodeProgram, cleanup, sleep, until } = require('../helpers/test-run');
const { checker } = require('../helpers/app');
const { sweepFilesOfGoneProcesses } = require('../../app/shared/platform');
const { createStore, getStore, readHead } = require('../../app/services/competitive/test-output-store');
const { runTest, createTextBudget } = require('../../app/services/competitive/batch-tester');

const { stopTestRun } = require('../../app/services/competitive/test-runs');

const MB = 1024 * 1024;
let stores = 0;
const newStore = (limits) => createStore({ root: path.join(work, 'store' + ++stores), limits });
const big = (n, c = 'x') => c.repeat(n);

async function main() {
    const t = checker();

    await t.check('small outputs stay inline until the run has used its budget', async () => {
        const store = newStore({ inlineChars: 100, runInlineChars: 250 });
        const a = await store.pack({ status: 'AC', output: big(100) }, 'r');
        const b = await store.pack({ status: 'AC', output: big(100), error: big(40) }, 'r');
        const c = await store.pack({ status: 'WA', output: big(100) }, 'r');
        const other = await store.pack({ status: 'WA', output: big(100) }, 'other');
        assert.deepEqual([a, b, other].map(r => r.output.length), [100, 100, 100]);
        assert.equal(c.output, undefined);
        assert.equal(c.outputLength, 100);
        assert.match(c.outputRef, /^[0-9a-f]{32}$/);
        assert.equal(await store.read(c.outputRef), big(100));
        store.dispose();
    });

    await t.check('a large output comes back exactly: CRLF, BOM, accents, emoji', async () => {
        const store = newStore();
        const text = '﻿dòng một\r\nline 2\n\u{1f600} end\r' + '\u{1f600}é\r\n'.repeat(20000);
        const r = await store.pack({ status: 'WA', output: text, error: big(9000), expectedPreview: 'gone' }, 'r');
        assert.equal(r.output, undefined);
        assert.equal(r.expectedPreview, undefined);
        assert.equal(r.error.length, 4096);
        assert.equal(r.outputLength, text.length);
        assert.ok(r.outputHead.length > 1000 && r.outputHead.length <= 1024 && text.startsWith(r.outputHead));
        assert.deepEqual(await store.readForView({ ref: r.outputRef }), { success: true, output: text });
        const view = await store.readForView({ ref: r.outputRef, preview: true });
        assert.ok(view.output.length > 65000 && view.output.length <= 65536 && text.startsWith(view.output));
        store.dispose();
    });

    await t.check('the least recently used outputs go first when the disk budget is full', async () => {
        const store = newStore({ inlineChars: 10, diskBytes: 1000 });
        const put = (c) => store.pack({ output: big(300, c) }, 'r').then(r => r.outputRef);
        const [a, b, c] = [await put('a'), await put('b'), await put('c')];
        assert.equal((await store.read(a)).length, 300);   // used again
        const d = await put('d');
        assert.equal(await store.read(b), null);
        assert.equal(store.bytesUsed, 900);
        for (const ref of [a, c, d]) assert.equal((await store.read(ref)).length, 300);
        await sleep(50);
        assert.equal(fs.readdirSync(store.dir).length, 3);
        const tooBig = await store.pack({ output: big(2000) }, 'r');
        assert.equal(tooBig.outputUnavailable, true);
        assert.equal(tooBig.outputRef, undefined);
        store.dispose();
    });

    await t.check('a bad or unknown ref reads nothing', async () => {
        const store = newStore();
        await store.pack({ output: big(50000) }, 'r');
        for (const request of [undefined, null, false, [], {}, { expectedPath: 42 }]) {
            assert.deepEqual(await store.readForView(request), { success: false });
        }
        assert.deepEqual(await store.readForView({ expectedPath: path.join(work, 'absent.ans') }), { success: false, missing: true });
        for (const ref of ['', '../x', 'g'.repeat(32), '0'.repeat(32), 5, {}, ['0']]) {
            assert.deepEqual(await store.readForView({ ref }), { success: false, missing: true });
        }
        store.dispose();
    });

    await t.check('a disk that cannot be written to keeps the head and says so', async () => {
        const root = path.join(work, 'a-file');
        fs.writeFileSync(root, '');
        const store = createStore({ root });
        const warn = console.warn;
        console.warn = () => { };
        const r = await store.pack({ status: 'AC', output: big(50000) }, 'r');
        console.warn = warn;
        assert.equal(r.status, 'AC');
        assert.equal(r.outputUnavailable, true);
        assert.equal(r.outputHead.length, 1024);
        assert.equal(store.bytesUsed, 0);
    });

    await t.check('the folder is private to the process, removed at the end, and leftovers are swept', async () => {
        const root = path.join(work, 'sweep');
        const dead = require('node:child_process').spawnSync(process.execPath, ['-e', '']).pid;
        const leftover = path.join(root, `${dead}-abc123`);
        const running = path.join(root, `${process.ppid}-abc123`);
        for (const d of [leftover, running]) fs.mkdirSync(d, { recursive: true });
        const store = createStore({ root });
        assert.equal(store.dir, null, 'nothing is made before it is needed');
        await store.pack({ output: big(50000) }, 'r');
        assert.ok(path.basename(store.dir).startsWith(process.pid + '-'));
        await sleep(100);
        assert.equal(fs.existsSync(leftover), false);
        assert.equal(fs.existsSync(running), true);
        const { dir } = store;
        store.dispose();
        assert.equal(fs.existsSync(dir), false);
    });

    await t.check('two live stores under the same root keep each other’s files', async () => {
        const root = path.join(work, 'shared-store');
        const a = createStore({ root });
        const b = createStore({ root });
        try {
            const kept = await a.pack({ output: big(50000) });
            await b.pack({ output: big(50000) });
            await sleep(50);
            assert.equal(await a.read(kept.outputRef), big(50000));
        } finally {
            a.dispose();
            b.dispose();
        }
    });

    await t.check('readHead reads the start only and never half a character', async () => {
        const file = path.join(work, 'head.txt');
        const text = 'ab\u{1f600}' + 'é'.repeat(100);
        fs.writeFileSync(file, text);
        assert.equal(await readHead(file, 3), 'ab');
        assert.equal(await readHead(file, 4), 'ab\u{1f600}');
        assert.equal(await readHead(file, 1000), text);
        const open = fs.promises.open;
        let bytes = 0;
        fs.promises.open = async (...args) => {
            const handle = await open(...args);
            const read = handle.read.bind(handle);
            handle.read = async (...args) => {
                const result = await read(...args);
                bytes += result.bytesRead;
                return result;
            };
            return handle;
        };
        try {
            assert.equal(await readHead(file, 4), 'ab\u{1f600}');
            assert.ok(bytes > 0 && bytes <= 12, bytes + ' bytes read');
        } finally {
            fs.promises.open = open;
        }
    });

    await t.check('the text budget lets in what fits, in order, and an oversized one alone', async () => {
        const take = createTextBudget(100);
        const order = [];
        const release = await take(60);
        take(60).then((r) => { order.push('b'); setTimeout(r, 10); });
        take(500).then((r) => { order.push('c'); setTimeout(r, 10); });
        take(10).then((r) => { order.push('d'); r(); });
        await sleep(20);
        assert.deepEqual(order, []);
        release();
        await sleep(150);
        assert.deepEqual(order, ['b', 'c', 'd']);
    });

    // Prints as many words as its input says.
    const print = nodeProgram(`process.stdout.write('12345678 '.repeat(Number(require('fs').readFileSync(0, 'utf8'))));`);
    const base = { exePath: print, timeLimit: 20000, memoryLimit: 0, store: true, runId: 'unit', cwd: work };

    await t.check('AC with 5 MB of output returns no large string', async () => {
        const n = Math.ceil(5 * MB / 9);
        const expectedPath = path.join(work, 'five.ans');
        fs.writeFileSync(expectedPath, '12345678\n'.repeat(n));
        const r = await runTest({ ...base, input: String(n), expectedPath });
        assert.equal(r.status, 'AC');
        assert.ok(JSON.stringify(r).length < 6000);
        assert.equal(r.outputLength, n * 9);
    });

    await t.check('WA keeps the whole output and the start of the expected one loadable', async () => {
        const expectedPath = path.join(work, 'wrong.ans');
        fs.writeFileSync(expectedPath, '1'.repeat(200000));
        const r = await runTest({ ...base, input: '100000', expectedPath });
        assert.equal(r.status, 'WA');
        assert.match(r.details, /^Expected: 1111/);
        assert.equal(r.expectedPreview, undefined);
        const view = await getStore().readForView({ ref: r.outputRef, expectedPath });
        assert.equal(view.output, '12345678 '.repeat(100000));
        assert.equal(view.expectedPreview, '1'.repeat(64 * 1024));
    });

    await t.check('without store the result is whole, with the expected preview', async () => {
        const expectedPath = path.join(work, 'small.ans');
        fs.writeFileSync(expectedPath, '12345678 12345678');
        const r = await runTest({ ...base, store: false, input: '2', expectedPath });
        assert.equal(r.status, 'AC');
        assert.equal(r.output, '12345678 12345678 ');
        assert.equal(r.expectedPreview, '12345678 12345678');
        fs.writeFileSync(expectedPath, ' \n');
        assert.equal((await runTest({ ...base, input: '2', expectedPath })).status, 'RAN');
        const missing = await runTest({ ...base, input: '2', expectedPath: path.join(work, 'nope.ans') });
        assert.equal(missing.status, 'RE');
        assert.match(missing.details, /^Test file not found: /);
    });

    await t.check('an expected file over the limit is not read', async () => {
        const expectedPath = path.join(work, 'huge.ans');
        fs.writeFileSync(expectedPath, '');
        fs.truncateSync(expectedPath, 65 * MB);
        const r = await runTest({ ...base, input: '1', expectedPath });
        assert.equal(r.status, 'FAIL');
        assert.equal(r.details, 'Expected output file is too large to compare (65 MB, the limit is 64 MB)');
        const crash = await runTest({ ...base, exePath: nodeProgram('process.exit(3)'), input: '1', expectedPath });
        assert.equal(crash.status, 'RE', 'a program that failed is reported as before');
        fs.rmSync(expectedPath);
    });

    await t.check('deleting an answer during the program gives a verdict and leaves the other run intact', async () => {
        const expectedPath = path.join(work, 'deleted.ans');
        fs.writeFileSync(expectedPath, 'x');
        const exePath = nodeProgram(`require('fs').unlinkSync(${JSON.stringify(expectedPath)}); process.stdout.write('x');`);
        const [removed, valid] = await Promise.all([
            runTest({ ...base, exePath, expectedPath }),
            runTest({ ...base, input: '1', expectedOutput: '12345678' }),
        ]);
        assert.equal(removed.status, 'RE');
        assert.equal(removed.details, 'Test file not found: ' + expectedPath);
        assert.equal(valid.status, 'AC');
    });

    await t.check('a changed answer cannot exceed the admitted size and exactly 64 MiB is accepted', async () => {
        const expectedPath = path.join(work, 'growing.ans');
        fs.writeFileSync(expectedPath, '12345678');
        const stat = fs.promises.stat;
        fs.promises.stat = async (file, ...args) => {
            const info = await stat(file, ...args);
            if (file === expectedPath) fs.appendFileSync(file, '\n');
            return info;
        };
        try {
            const result = await runTest({ ...base, input: '1', expectedPath });
            assert.equal(result.status, 'FAIL');
            assert.match(result.details, /changed during the test/);
        } finally {
            fs.promises.stat = stat;
        }
        const limit = Buffer.alloc(64 * MB, 32);
        limit.write('12345678');
        fs.writeFileSync(expectedPath, limit);
        assert.equal((await runTest({ ...base, input: '1', expectedPath })).status, 'AC');
        fs.rmSync(expectedPath);
    });

    await t.check('file-judged output keeps line, token and case semantics for non-UTF-8 answer bytes', async () => {
        const exePath = nodeProgram(`require('fs').writeFileSync('solution.out', 'Yes   \ufffd\\nnext');`);
        const expectedPath = path.join(work, 'encoding.ans');
        fs.writeFileSync(expectedPath, Buffer.concat([Buffer.from('\ufeffYes '), Buffer.from([0xff]), Buffer.from('\r\nnext\r\n')]));
        const opts = { ...base, exePath, expectedPath, fileIO: { output: 'solution.out' } };
        assert.equal((await runTest({ ...opts, compare: 'tokens' })).status, 'AC');
        assert.equal((await runTest({ ...opts, compare: 'lines' })).status, 'WA');
        fs.writeFileSync(expectedPath, 'yes \ufffd\nnext');
        assert.equal((await runTest({ ...opts, compare: 'nocase' })).status, 'AC');
        assert.equal((await runTest({ ...opts, compare: 'tokens' })).status, 'WA');
    });

    await t.check('Stop while output is being saved cannot publish a verdict', async () => {
        const store = getStore();
        const pack = store.pack;
        let release;
        store.pack = () => new Promise(resolve => { release = resolve; });
        const runId = 'stop-while-packing';
        try {
            const pending = runTest({ ...base, runId, input: '1', expectedOutput: '12345678' });
            await until(() => release, 'output write');
            stopTestRun(runId);
            release({ status: 'AC' });
            assert.equal((await pending).status, 'STOPPED');
        } finally {
            store.pack = pack;
        }
    });

    await t.check('a checker gets the files of a test kept on disk', async () => {
        const inputPath = path.join(work, 'chk.in');
        const expectedPath = path.join(work, 'chk.ans');
        fs.writeFileSync(inputPath, `const f = n => require('fs').readFileSync(n, 'utf8'); process.stderr.write('got ' + f('output.txt') + ' want ' + f('answer.txt')); process.exitCode = 1;`);
        fs.writeFileSync(expectedPath, 'forty-two');
        const r = await runTest({ ...base, exePath: nodeProgram(`process.stdin.resume(); process.stdout.write('41')`), inputPath, expectedPath, checker: process.execPath });
        assert.equal(r.status, 'WA');
        assert.equal(r.details, 'got 41 want forty-two');
    });

    await t.check('an interactor gets the answer file', async () => {
        const expectedPath = path.join(work, 'inter.ans');
        fs.writeFileSync(expectedPath, '99');
        const input = `process.stderr.write(require('fs').readFileSync('answer.txt', 'utf8')); process.exitCode = 1;`;
        const r = await runTest({ ...base, exePath: nodeProgram(''), input, expectedPath, interactor: process.execPath });
        assert.equal(r.status, 'WA');
        assert.equal(r.details, '99');
    });

    await t.check('a warm-up brings no output, and stderr is bounded', async () => {
        const warm = await runTest({ ...base, input: '5000', expectedOutput: null, outputMode: 'discard' });
        assert.equal(warm.status, 'AC');
        assert.equal(warm.output, undefined);
        assert.equal(warm.outputRef, undefined);
        const noisy = await runTest({ ...base, store: false, exePath: nodeProgram(`process.stderr.write('e'.repeat(3000000))`), input: '', expectedOutput: null });
        assert.ok(noisy.error.length >= MB && noisy.error.length < 1.5 * MB, String(noisy.error.length));
    });

    await t.check('only files of programs that are gone, or too old, are swept', () => {
        const gone = require('node:child_process').spawnSync(process.execPath, ['-e', '']).pid;
        const HOUR = 60 * 60 * 1000;
        const pids = { mine: process.pid, running: process.ppid, gone };
        const names = { ours: pid => `std.gch.${pid}-12.tmp`, 'no number': () => 'std.gch.tmp', 'a finished one': pid => `std-${pid}-12.gch` };
        for (const limit of [HOUR, Infinity]) for (const [who, pid] of Object.entries(pids)) for (const old of [false, true]) for (const [kind, name] of Object.entries(names)) {
            const dir = fs.mkdtempSync(path.join(work, 'sweep-'));
            const file = path.join(dir, name(pid));
            fs.writeFileSync(file, 'x');
            if (old) fs.utimesSync(file, new Date(Date.now() - 2 * HOUR), new Date(Date.now() - 2 * HOUR));
            sweepFilesOfGoneProcesses(dir, /\.(\d+)-\d+\.tmp$/, limit);
            const swept = kind === 'ours' && (who === 'gone' || (who === 'running' && old && limit === HOUR));
            assert.equal(fs.existsSync(file), !swept, [who, old ? 'old' : 'new', kind, limit].join(', '));
        }
        sweepFilesOfGoneProcesses(path.join(work, 'no-such-folder'), /(\d+)/);
    });

    const { dir } = getStore();
    getStore().dispose();
    await t.check('nothing is left on disk', async () => {
        assert.ok(dir);
        assert.equal(fs.existsSync(dir), false);
    });

    cleanup();
    t.finish();
}

main().catch((err) => { console.error(err); cleanup(); process.exit(1); });
