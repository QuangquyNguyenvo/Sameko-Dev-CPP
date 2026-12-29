#!/usr/bin/env node
'use strict';

/*
 * The stress test in every order its parts can end, with Start/Stop pressed and the solution
 * typed in and saved at every moment in between (src/renderer/app/stress-test.js with a main
 * process that answers only when told to). Whatever the order: one build and one run at a time,
 * the button never lies, nothing starts after Stop, and what the user saved stays saved.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SCRIPT = new vm.Script(fs.readFileSync(path.join(__dirname, '../../src/renderer/app/stress-test.js'), 'utf8')
    + ';this.Stress = Stress; this.toggle = toggleStressTest;');
const tick = async () => { await new Promise(setImmediate); await new Promise(setImmediate); };

function world({ verdict, pool, tests, interactor }) {
    const pending = [];
    const stopped = new Set();
    const faults = [];
    const disk = { 'C:/x/sol.cpp': 'v0', 'C:/x/gen.cpp': 'g', 'C:/x/brute.cpp': 'b' };
    const tab = { id: 't1', name: 'sol.cpp', path: 'C:/x/sol.cpp', content: 'v0' };
    const later = (name, about, value) => new Promise(done => pending.push({ name, about, go: () => done(value()) }));
    const problem = interactor ? { interactor: 'C:/x/play.cpp', tests: [] } : null;
    let runs = 0;
    const compile = ({ filePath, content }) => {
        disk[filePath] = content;   // as the main process does
        return new Promise(done => pending.push({
            name: 'compile', about: filePath,
            go: () => done({ success: true, outputPath: filePath + '.exe' }),
            cancel: () => done({ success: false, error: 'Compilation cancelled by new request.' }),
        }));
    };
    const context = vm.createContext({
        console, setTimeout: () => 1, clearTimeout() { }, navigator: { hardwareConcurrency: pool * 2 },
        document: { getElementById: () => null }, Dock: { isShown: () => true },
        App: { tabs: [tab], settings: { execution: { stressTests: tests, stressSeconds: 60, timeLimitSeconds: 1 }, compiler: {} } },
        getPreferredTabId: () => 't1', pathKey: p => p.toLowerCase(), isBatchTesting: false, isBuilding: false, blockedByDebugSession: () => false, showToast() { },
        isBuildableTab: () => true, ccProblem: problem, judgeOptions: () => ({}), tabSourceText: t => t.content, newTestRunId: () => 'r' + (++runs), log() { }, setStatus() { },
        buildCompileFlags: () => '', externalChangeBlocksBuild: () => '', problemFileIO: () => null, FileIODetect: { detect: () => null },
        checkerFilePath: () => '', checkerChoice: () => '', checkerBaseName: p => p, prepareChecker: async () => ({ compare: 'tokens' }),
        prepareInteractor: async p => {
            const built = await compile({ filePath: p.interactor, content: 'i' });
            return built.success ? { interactor: 'play.exe' } : { error: { title: 'Compile error in the interactor' } };
        },
        translateTestDetails: () => '', I18n: { t: text => text }, escHtml: String,
    });
    context.window = { electronAPI: {
        readDirectory: () => later('folder', '', () => ['gen.cpp', 'brute.cpp', 'sol.cpp'].map(name => ({ isFile: true, name }))),
        readFile: async file => disk[file],
        compile,
        cancelCompile: async () => { for (const job of pending.filter(p => p.name === 'compile')) { pending.splice(pending.indexOf(job), 1); job.cancel(); } },
        runTest: options => {
            if (stopped.has(options.runId)) faults.push('started after Stop');
            const isSolution = /sol/.test(options.exePath);
            if (!!options.interactor !== (isSolution && !!interactor)) faults.push('the interactor plays with the solution only');
            return later('test', options.runId, () => (stopped.has(options.runId) ? { status: 'STOPPED' } : { status: isSolution ? verdict : 'AC', output: '1', executionTime: 1 }));
        },
        stopTestRun: async id => { stopped.add(id); return true; },
    } };
    SCRIPT.runInContext(context);
    return { context, pending, stopped, faults, disk, tab, saved: 'v0' };
}

async function replay(order, config) {
    const w = world(config);
    const { Stress } = w.context;
    let version = 0;
    for (const action of order) {
        if (action === 'press') w.context.toggle();
        else if (action === 'save') { w.saved = w.disk['C:/x/sol.cpp'] = w.tab.content = 'v' + (++version); } else w.pending.splice(action, 1)[0].go();
        await tick();
        const builds = w.pending.filter(p => p.name === 'compile').length;
        const tests = new Set(w.pending.filter(p => p.name === 'test').map(p => p.about));
        if (builds > 1) w.faults.push('two builds at once');
        if (tests.size > 1) w.faults.push('two runs at once');
        if ((builds || tests.size) && !(Stress.running && w.context.isBatchTesting)) w.faults.push('working, but the button says Start');
        if (Stress.stopping && [...tests].some(id => !w.stopped.has(id))) w.faults.push('Stop leaves the program running');
        if (Stress.run?.result?.kind === 'compile') w.faults.push('a build that was stopped is a compile error');
        if (w.disk['C:/x/sol.cpp'] !== w.saved) w.faults.push('older text over what was saved');
    }
    if (!w.pending.length && (Stress.running || Stress.starting || Stress.stopping || w.context.isBatchTesting)) w.faults.push('stuck');
    return w;
}

/** Every order, depth first; a world is played again from the start for each. */
async function every(config) {
    let count = 0;
    let ends = 0;
    const go = async order => {
        count++;
        const w = await replay(order, config);
        assert.deepEqual(w.faults, [], order.join(' '));
        const next = w.pending.slice(0, 2).map((_, i) => i);   // the workers of a pool are alike
        if (order.filter(a => a === 'press').length < config.presses) next.push('press');
        if (order.length && order.filter(a => a === 'save').length < config.saves && order.at(-1) !== 'save') next.push('save');
        if (!w.pending.length && order.length) ends++;
        for (const action of next) await go([...order, action]);
    };
    await go([]);
    assert.ok(ends > 0);
    return `${count} orders`;
}

(async () => {
    const checks = [
        ['pressed three times', { verdict: 'AC', pool: 1, tests: 1, presses: 3, saves: 0 }],
        ['saved twice', { verdict: 'AC', pool: 1, tests: 1, presses: 2, saves: 2 }],
        ['a wrong answer', { verdict: 'WA', pool: 1, tests: 2, presses: 2, saves: 1 }],
        ['a time limit in a crowded run', { verdict: 'TLE', pool: 2, tests: 2, presses: 2, saves: 0 }],
        ['an interactive problem', { verdict: 'AC', pool: 1, tests: 1, presses: 2, saves: 1, interactor: true }],
    ];
    let failed = 0;
    for (const [name, config] of checks) {
        try { console.log(`  PASS  ${name} (${await every(config)})`); } catch (err) { failed++; console.log(`  FAIL  ${name}\n${err.stack}`); }
    }
    if (failed) process.exitCode = 1;
})();
