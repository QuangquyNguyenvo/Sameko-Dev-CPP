#!/usr/bin/env node
'use strict';

/*
 * The pipes between a solution and its interactor hold a bounded amount of text
 * (pipeBounded in app/services/competitive/interactor.js).
 */

const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const { PassThrough, Writable } = require('node:stream');
const { nodeProgram, cleanup, sleep, until } = require('../helpers/test-run');
const { checker } = require('../helpers/app');

// The children of an interactive run, to look at their queues.
const spawned = [];
const spawn = childProcess.spawn;
childProcess.spawn = (...args) => { const child = spawn(...args); spawned.push(child); return child; };
const { runTest } = require('../../app/services/competitive/batch-tester');
const { pipeBounded } = require('../../app/services/competitive/interactor');
const { ensureLauncher } = require('../../app/services/compiler/run/run-launcher');

const KB = 1024;

/** A reader that takes a chunk only when letThrough() is called. */
function slowSink() {
    const held = [];
    const sink = new Writable({ highWaterMark: 16 * KB, write(chunk, enc, done) { held.push({ chunk, done }); } });
    sink.letThrough = () => { const h = held.shift(); if (h) h.done(); return h; };
    return sink;
}
function newSource(chunks) {
    const src = new PassThrough({ highWaterMark: 64 * KB });
    src.setEncoding('utf8');
    for (let i = 0; i < chunks; i++) src.write('x'.repeat(10 * KB));
    src.end();
    return src;
}
const ends = (src) => Promise.race([
    new Promise(r => src.on('end', r)),
    sleep(2000).then(() => { throw new Error('still paused'); }),
]);

async function main() {
    const t = checker();

    await t.check('pauses past the limit, resumes on drain, and loses nothing', async () => {
        const src = newSource(100);
        const sink = slowSink();
        let seen = 0;
        let received = 0;
        let finished = false;
        sink.on('finish', () => { finished = true; });
        pipeBounded(src, sink, (text) => { seen += text.length; }, 100 * KB);
        await sleep(50);
        assert.ok(src.isPaused());
        assert.ok(sink.writableLength > 100 * KB && sink.writableLength <= 200 * KB, String(sink.writableLength));
        for (let i = 0; i < 5000 && !finished; i++) {
            const h = sink.letThrough();
            if (h) received += h.chunk.length;
            assert.ok(sink.writableLength <= 200 * KB);
            await new Promise(setImmediate);
        }
        assert.ok(finished);
        assert.equal(received, 1000 * KB);
        assert.equal(seen, 1000 * KB);
    });

    for (const how of ['close', 'error', 'release']) {
        await t.check(`a reader that is gone (${how}): the source is read to its end`, async () => {
            const src = newSource(50);
            const sink = slowSink();
            const pipe = pipeBounded(src, sink, null, 20 * KB);
            await sleep(30);
            assert.ok(src.isPaused());
            const end = ends(src);
            if (how === 'release') pipe.release();
            else sink.destroy(how === 'error' ? new Error('EPIPE') : undefined);
            await end;
        });
    }

    await t.check('flush: what an exited source left behind is passed on without waiting', async () => {
        const src = newSource(30);
        const sink = slowSink();
        const pipe = pipeBounded(src, sink, null, 20 * KB);
        await sleep(30);
        const end = ends(src);
        pipe.flush();
        await end;
        assert.equal(sink.writableLength, 300 * KB);
    });

    const FLOOD = `const b = 'q'.repeat(65536); (function go() { while (process.stdout.write(b)); process.stdout.once('drain', go); })();`;
    const DEAF = 'setTimeout(() => {}, 20000);';
    for (const [name, solution, judge, reader] of [['solution', FLOOD, DEAF, 1], ['interactor', DEAF, FLOOD, 0]]) {
        await t.check(`the ${name} prints forever and the other never reads: TLE, with a bounded queue`, async () => {
            // The first of them runs without the launcher, unless it is there by now; the second one with it.
            if (name === 'interactor') await ensureLauncher();
            const exePath = nodeProgram(solution);
            let most = 0;
            let children = null;
            const watch = setInterval(() => {
                // The run's own two processes, not the launcher's build.
                children = children || (spawned.length >= 2 && spawned.slice(-2)) || null;
                if (children) most = Math.max(most, children[reader].stdin.writableLength);
            }, 5);
            spawned.length = 0;
            const t0 = Date.now();
            const r = await runTest({ exePath, input: judge, interactor: process.execPath, expectedOutput: '', timeLimit: 1500, memoryLimit: 0 });
            clearInterval(watch);
            assert.equal(r.status, 'TLE');
            assert.ok(Date.now() - t0 < 6000, `${Date.now() - t0} ms`);
            assert.ok(most > 3 * KB * KB, `the buffer is used (${most})`);
            // What was already read when the pipe paused still goes in: a few 64 KB chunks on Linux.
            assert.ok(most <= 4 * KB * KB + 512 * KB, `${most} in the queue`);
        });
    }

    await t.check('a lot printed before reading still gets through', async () => {
        const size = 3 * KB * KB;
        const solution = `process.stdout.write('a'.repeat(${size})); let n = 0;
            process.stdin.on('data', d => { n += d.length; if (n >= ${size}) process.stdout.write('', () => process.exit(0)); });`;
        const judge = `process.stdout.write('b'.repeat(${size})); let n = 0;
            process.stdin.on('data', d => { n += d.length; });
            process.stdin.on('end', () => { process.exitCode = n === ${size} ? 0 : 1; });`;
        const r = await runTest({ exePath: nodeProgram(solution), input: judge, interactor: process.execPath, expectedOutput: '', timeLimit: 10000, memoryLimit: 0 });
        assert.equal(r.status, 'AC', JSON.stringify({ ...r, output: '' }));
    });

    await t.check('either side may need seconds after the other has ended', async () => {
        const say = (text, then) => `process.stdout.write(${JSON.stringify(text)}, () => { ${then} });`;
        const WAIT = 'process.stdin.resume();';
        const CRASH = process.platform === 'win32' ? 'process.exit(0xC0000005);' : "process.kill(process.pid, 'SIGSEGV');";
        const ACCEPT = `process.stdin.once('data', () => { ${say('ok\n', 'process.exit(0);')} });`;
        const REFUSE_AT_END = "process.stdin.resume(); process.stdin.on('end', () => process.exit(1));";
        const cases = [
            ['the interactor checks for 3 s', say('?\n', 'process.exit(0);'), "process.stdin.once('data', () => setTimeout(() => process.exit(0), 3000));", 1500, 'AC'],
            ['the solution works 3 s more', say('?\n', 'setTimeout(() => process.exit(0), 3000);'), ACCEPT, 9000, 'AC'],
            ['the solution never ends', say('?\n', WAIT + 'setInterval(() => {}, 1000);'), ACCEPT, 3500, 'TLE'],
            ['a crash in the middle', say('?\n', CRASH), REFUSE_AT_END, 5000, 'RE'],
            ['a crash after the refusal', `process.stdout.write('?\\n'); process.stdin.resume(); process.stdin.on('end', () => setTimeout(() => { ${CRASH} }, 300));`, "process.stdin.once('data', () => process.exit(1));", 5000, 'WA'],
            ['exit code 1 is no crash', say('?\n', 'process.exit(1);'), REFUSE_AT_END, 5000, 'WA'],
        ];
        const got = await Promise.all(cases.map(([, solution, judge, timeLimit]) => runTest({
            exePath: nodeProgram(solution), input: judge, interactor: process.execPath, expectedOutput: '', timeLimit, memoryLimit: 0 })));
        assert.deepEqual(got.map((r, i) => `${cases[i][0]}: ${r.status}`), cases.map(([name, , , , want]) => `${name}: ${want}`), JSON.stringify(got.map(r => r.details)));
    });

    await t.check('a crash that is told only after the interactor has gone is still a crash', async () => {
        // The solution's exit and close arrive late, as on a busy Linux.
        const late = (child) => {
            const emit = child.emit;
            child.emit = (name, ...args) => {
                if (name !== 'exit' && name !== 'close') return emit.call(child, name, ...args);
                setTimeout(() => emit.call(child, name, ...args), 700);
                return true;
            };
        };
        const crash = process.platform === 'win32' ? 'process.exit(0xC0000005);' : "process.kill(process.pid, 'SIGSEGV');";
        const play = async (solution, judge) => {
            const from = spawned.length;
            const running = runTest({ exePath: nodeProgram(solution), input: judge, interactor: process.execPath, expectedOutput: '', timeLimit: 9000, memoryLimit: 0 });
            // The solution is started first, the interactor right after it.
            const [player, other] = await until(() => { const two = spawned.slice(from).filter(child => child.stdin && child.stdout); return two.length >= 2 && two.slice(-2); }, 'both are started');
            late(player);
            const order = [];
            player.stdout.on('end', () => order.push('output ended'));
            other.on('exit', () => order.push('interactor gone'));
            return { status: (await running).status, order };
        };
        assert.deepEqual(await play(`process.stdout.write('?\\n', () => { ${crash} });`, "process.stdin.resume(); process.stdin.on('end', () => process.exit(1));"),
            { status: 'RE', order: ['output ended', 'interactor gone'] });
        assert.deepEqual(await play(`process.stdout.write('?\\n'); process.stdin.resume(); process.stdin.on('end', () => { ${crash} });`, "process.stdin.once('data', () => process.exit(1));"),
            { status: 'WA', order: ['interactor gone', 'output ended'] }, 'refused before the crash');
    });

    cleanup();
    t.finish();
}

main().catch((err) => { console.error(err); cleanup(); process.exit(1); });
