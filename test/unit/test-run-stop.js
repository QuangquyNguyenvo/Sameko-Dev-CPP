#!/usr/bin/env node
'use strict';

/*
 * Stopping a test run (app/services/competitive/test-runs.js and the stress test's Stop): the
 * running program is killed, nothing more of that run starts, other runs go on. Real processes,
 * Node scripts instead of compiled programs.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const vm = require('node:vm');
const { work, nodeProgram, cleanup, sleep, alive, until } = require('../helpers/test-run');
const { checker } = require('../helpers/app');
const { runTest } = require('../../app/services/competitive/batch-tester');
const { stopTestRun, stopAllTestRuns } = require('../../app/services/competitive/test-runs');
const { appTempDir, killProcessTree } = require('../../app/shared/platform');
const { ensureLauncher } = require('../../app/services/compiler/run/run-launcher');

const CHECKER_DIR = appTempDir('cpp-ide-checker');
const list = (dir) => { try { return fs.readdirSync(dir); } catch (_) { return []; } };

/** A program that writes its pid to <name>.pid and runs for 20 s. */
const pidFile = (name) => path.join(work, name + '.pid');
const script = (name) => `require('fs').writeFileSync(${JSON.stringify(pidFile(name))}, String(process.pid)); setTimeout(() => {}, 20000);`;
const started = (name) => until(() => {
    try { return Number(fs.readFileSync(pidFile(name), 'utf8')); } catch (_) { return 0; }
}, name + ' started');
const gone = (pid) => until(() => !alive(pid), `process ${pid} gone`, 3000);

const quick = nodeProgram('console.log(7);');
const base = { input: '', expectedOutput: null, timeLimit: 30000, memoryLimit: 0, cwd: work };

/** The renderer's stress-test.js with `api` behind it. */
function loadStress(api, parallelTests = false) {
    const context = vm.createContext({
        window: { electronAPI: api }, document: { getElementById: () => null }, navigator: { hardwareConcurrency: 4 },
        App: { tabs: [], settings: { execution: { parallelTests } } }, Dock: { isShown: () => false },
        getPreferredTabId: () => 't', translateTestDetails: r => r.details, setTimeout, clearTimeout, console,
    });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../../src/renderer/app/stress-test.js'), 'utf8'), context);
    return {
        /** The tests of a run, once everything is compiled. */
        start(exes, runId, total = 1000) {
            context.run = { total, seconds: 60, done: 0, startedAt: Date.now(), genName: 'gen', bruteName: 'brute', solMax: 0, bruteMax: 0, runId };
            context.ctx = { exes, cwd: work, timeLimit: 30000, judge: {}, bruteFileIO: null, runId };
            return vm.runInContext('Stress.run = run; Stress.running = true; Stress.stopping = false; runStressTests(run, ctx)', context);
        },
        stop: () => vm.runInContext('stopStressTest()', context),
        get done() { return context.run.done; },
    };
}

async function main() {
    const t = checker();
    const launcher = await ensureLauncher().catch(() => null);
    console.log(`  (${launcher ? 'through the run launcher' : 'without the run launcher'})`);

    await t.check('a running program is killed and its test resolves STOPPED at once', async () => {
        const result = runTest({ ...base, exePath: nodeProgram(script('one')), runId: 'one' });
        const pid = await started('one');
        const t0 = Date.now();
        assert.equal(stopTestRun('one'), true);
        const r = await result;
        assert.ok(Date.now() - t0 < 1500, `${Date.now() - t0} ms`);
        assert.equal(r.status, 'STOPPED');
        await gone(pid);
    });

    await t.check('a stopped id starts nothing any more; another id runs', async () => {
        const marker = path.join(work, 'marker');
        const exe = nodeProgram(`require('fs').writeFileSync(${JSON.stringify(marker)}, '1')`);
        assert.equal((await runTest({ ...base, exePath: exe, runId: 'one' })).status, 'STOPPED');
        assert.equal(fs.existsSync(marker), false);
        assert.equal((await runTest({ ...base, exePath: exe, runId: 'two' })).status, 'AC');
        assert.equal(fs.existsSync(marker), true);
    });

    await t.check('stopping one run leaves another and a run without an id alone', async () => {
        const a = runTest({ ...base, exePath: nodeProgram(script('a')), runId: 'a' });
        const b = runTest({ ...base, exePath: nodeProgram(script('b')), runId: 'b' });
        const pids = [await started('a'), await started('b')];
        const c = runTest({ ...base, exePath: quick, runId: '../bad id' });
        stopTestRun('a');
        assert.equal((await a).status, 'STOPPED');
        assert.equal((await c).status, 'AC');
        await sleep(300);
        assert.equal(alive(pids[1]), true);
        stopTestRun('b');
        assert.equal((await b).status, 'STOPPED');
        await gone(pids[1]);
    });

    await t.check('closing the app kills every program, also one without an id', async () => {
        const runs = [runTest({ ...base, exePath: nodeProgram(script('q1')), runId: 'q1' }), runTest({ ...base, exePath: nodeProgram(script('q2')) })];
        const pids = [await started('q1'), await started('q2')];
        stopAllTestRuns();
        for (const pid of pids) await gone(pid);
        await Promise.all(runs);
    });

    await t.check('ending a process ends what it started', async () => {
        const child = spawn(process.execPath, ['-e', `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(script('grandchild'))}], { stdio: 'ignore', detached: process.platform === 'win32' }); setTimeout(() => {}, 20000);`],
            { stdio: 'ignore', detached: process.platform !== 'win32' });
        const pid = await started('grandchild');
        killProcessTree(child);
        await gone(pid);
        await gone(child.pid);
    });

    await t.check('invalid ids are refused and stopped ids are forgotten after a while', async () => {
        for (const bad of [undefined, '', 'a b', 'x'.repeat(65), 5, {}]) assert.equal(stopTestRun(bad), false);
        stopTestRun('old');
        for (let i = 0; i < 70; i++) stopTestRun('n' + i);
        assert.equal((await runTest({ ...base, exePath: quick, runId: 'old' })).status, 'AC');
        assert.equal((await runTest({ ...base, exePath: quick, runId: 'n69' })).status, 'STOPPED');
    });

    await t.check('a run judged through files stops and removes its folder', async () => {
        const root = appTempDir('cpp-ide-fileio');
        const before = new Set(list(root));
        const result = runTest({ ...base, exePath: nodeProgram(script('io')), fileIO: { input: 'sameko-unit.inp', output: 'a.out' }, runId: 'io', input: '1\n' });
        const pid = await started('io');
        const mine = list(root).filter(d => !before.has(d) && fs.existsSync(path.join(root, d, 'sameko-unit.inp')));
        stopTestRun('io');
        assert.equal((await result).status, 'STOPPED');
        await gone(pid);
        assert.equal(mine.length, 1);
        assert.equal(fs.existsSync(path.join(root, mine[0])), false);
    });

    await t.check('a running checker is killed and its folder removed', async () => {
        const source = script('checker');
        const result = runTest({ ...base, exePath: quick, input: source, expectedOutput: '7', checker: process.execPath, runId: 'chk' });
        const pid = await started('checker');
        const mine = list(CHECKER_DIR).filter(d => {
            try { return fs.readFileSync(path.join(CHECKER_DIR, d, 'input.txt'), 'utf8') === source; } catch (_) { return false; }
        });
        const t0 = Date.now();
        stopTestRun('chk');
        assert.equal((await result).status, 'STOPPED');
        assert.ok(Date.now() - t0 < 1500);
        await gone(pid);
        assert.equal(mine.length, 1);
        assert.equal(fs.existsSync(path.join(CHECKER_DIR, mine[0])), false);
    });

    await t.check('both sides of an interactive run are killed', async () => {
        const result = runTest({ ...base, exePath: nodeProgram(script('solution')), input: script('judge'), interactor: process.execPath, runId: 'inter' });
        const pids = [await started('solution'), await started('judge')];
        const t0 = Date.now();
        stopTestRun('inter');
        assert.equal((await result).status, 'STOPPED');
        assert.ok(Date.now() - t0 < 1500);
        for (const pid of pids) await gone(pid);
    });

    const steps = ['gen', 'brute', 'sol'];
    for (const role of steps) {
        await t.check(`stress test: Stop while the ${role} runs starts no further step`, async () => {
            const name = 'stress-' + role;
            const calls = [];
            const exes = { gen: quick, brute: quick, sol: quick, [role]: nodeProgram(script(name)) };
            const stress = loadStress({
                runTest: (o) => { calls.push(o.exePath === quick ? 'quick' : role); return runTest(o); },
                stopTestRun: async (id) => { calls.push('stop ' + id); return stopTestRun(id); },
            });
            const result = stress.start(exes, name);
            const pid = await started(name);
            const t0 = Date.now();
            stress.stop();
            stress.stop();   // a double click
            assert.equal((await result).kind, 'stopped');
            assert.ok(Date.now() - t0 < 1500, `${Date.now() - t0} ms`);
            await gone(pid);
            assert.equal(stress.done, 0);
            assert.deepEqual(calls, [...Array(steps.indexOf(role)).fill('quick'), role, 'stop ' + name]);
            // A new run has a new id.
            const again = await stress.start({ gen: quick, brute: quick, sol: quick }, name + '-2', 1);
            assert.equal(again.kind, 'pass');
            assert.equal(stress.done, 1);
        });
    }

    await t.check('stress test: a failure found before Stop is still reported', async () => {
        let n = 0;
        const stress = loadStress({
            stopTestRun: async () => true,
            runTest: async (o) => {
                // Two workers: test 1 is still at its generator when Stop comes.
                if (++n === 1) { await sleep(80); return { status: 'STOPPED', output: '' }; }
                return { status: o.expectedOutput === null ? 'AC' : 'WA', output: '1', executionTime: 1 };
            },
        }, true);
        const result = stress.start({ gen: 'g', brute: 'b', sol: 's' }, 'r');
        await sleep(30);
        stress.stop();
        const r = await result;
        assert.deepEqual([r.kind, r.verdict, r.testNo], ['fail', 'WA', 2]);
    });

    await t.check('stress test: Stop during the re-run of a TLE', async () => {
        let solutions = 0;
        const stress = loadStress({
            stopTestRun: async () => true,
            runTest: async (o) => {
                if (o.expectedOutput === null) return { status: 'AC', output: '1', executionTime: 1 };
                if (++solutions <= 2) return { status: 'TLE', output: '', executionTime: 1 };
                stress.stop();
                return { status: 'STOPPED', output: '' };
            },
        }, true);
        const r = await stress.start({ gen: 'g', brute: 'b', sol: 's' }, 'r');
        assert.equal(r.kind, 'stopped');
        assert.equal(solutions, 3);
        assert.equal(stress.done, 0);
    });

    cleanup();
    t.finish();
}

main().catch((err) => { console.error(err); cleanup(); process.exit(1); });
