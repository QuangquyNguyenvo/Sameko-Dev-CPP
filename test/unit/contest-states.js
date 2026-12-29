#!/usr/bin/env node
'use strict';

/*
 * The contest explorer against a plain model of what it should remember, in random orders of
 * everything that touches it: opening files, builds, verdicts, refreshes (also with a verdict in
 * the middle of one), another program editing .sameko, changing folder, the clock, a restart.
 * After every step the statuses, the times, UPSOLVE and the files on disk are compared.
 *   RUNS=<n> changes how many orders are tried.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = path.join(__dirname, '../../src');
const read = file => fs.readFileSync(path.join(SRC, file), 'utf8');
const PARTS = ['file-explorer', 'file-explorer-contest', 'file-explorer-clock', 'file-explorer-quick-clock', 'file-explorer-menus', 'file-explorer-tree', 'file-explorer-edit'];
const manager = read('renderer/app/test-manager.js');
const STOPWATCH = manager.slice(manager.indexOf('let stopwatchTimer = null;'), manager.indexOf('// Head comment of a problem'));
const SCRIPT = new vm.Script(PARTS.map(name => read(`features/file-explorer/${name}.js`)).join('\n;\n')
    + `\n;var ccProblem = null;\n${STOPWATCH}\n;globalThis.FE = FileExplorer; globalThis.watch = { renderStopwatch, toggleStopwatch, stopwatchMs, set(p) { ccProblem = p; }, get() { return ccProblem; } };`);

const MIN = 60000;
let now = 0;

/** The app's explorer on a disk of { folder: text of .sameko }. */
function open(disk, state) {
    const listeners = [];
    const toasts = [];
    const intervals = new Map();
    let next = 1;
    const element = () => ({ textContent: '', title: '', classList: { toggle() { }, add() { }, remove() { }, contains: () => false }, addEventListener() { }, querySelectorAll: () => [], querySelector: () => null });
    const context = vm.createContext({
        console: { log() { }, warn() { }, error() { } }, Math, JSON, Promise,
        Date: class extends Date { constructor(...a) { if (a.length) super(...a); else super(now); } static now() { return now; } },
        navigator: { platform: 'Win32' },
        document: { getElementById: element, querySelector: () => null, querySelectorAll: () => [], addEventListener() { } },
        localStorage: { getItem: () => null, removeItem() { }, length: 0 },
        setInterval: fn => { intervals.set(next, fn); return next++; }, clearInterval: id => intervals.delete(id), setTimeout: () => 0, clearTimeout() { },
        I18n: { t: (text, ...args) => text.replace(/\{(\d)\}/g, (m, i) => args[i]) },
        showToast: text => toasts.push(text), escHtml: String, touchProblem() { },
        pathKey: p => String(p || '').replace(/\\/g, '/').toLowerCase(),
        EXPLORER_ORDER: { compare: (a, b) => (a < b ? -1 : 1) }, Dock: { isShown: () => false }, IS_MAC_UI: false,
        App: { tabs: [], currentFilePath: null },
    });
    context.window = context;
    context.addEventListener = (type, fn) => { if (type === 'beforeunload') listeners.push(fn); };
    context.electronAPI = {
        // As the main process does: each request is served in order, its answer comes later.
        readSameko: folder => {
            const text = disk[folder];
            let answer = { exists: false, data: null };
            if (text !== undefined) { try { answer = { exists: true, data: JSON.parse(text) }; } catch (err) { answer = { exists: false, data: null, error: err.message }; } }
            return new Promise(done => setImmediate(done, answer));
        },
        writeSameko: async (folder, data) => { disk[folder] = JSON.stringify(data); return { success: true }; },
        // A big folder answers later than one opened after it.
        readDirectory: folder => new Promise(done => { let turns = folder === 'd:/r2' ? 4 : 1; const wait = () => (turns-- ? setImmediate(wait) : done()); wait(); }).then(() => (disk[folder] === undefined ? [] : [{ name: '.sameko', isDirectory: false }]).concat({ name: 'A.cpp', isDirectory: false }, { name: 'B.cpp', isDirectory: false })),
        stateRead: async () => (state ? JSON.parse(state) : null), stateWrite: async () => ({}), stateWriteSync: () => true,
    };
    SCRIPT.runInContext(context);
    const { FE } = context;
    Object.assign(FE, { renderTree() { this.paintClock(); }, watchShownFolders() { }, async syncAllCategories() { }, highlightFile() { }, revealFile() { }, addToRecent() { }, startupAutoRevealHandled: true, isOpen: true });
    FE.elements.tree = element();
    return { FE, context, toasts, watch: context.watch, tick: () => [...intervals.values()].forEach(fn => fn()), unload: () => listeners.forEach(fn => fn()) };
}
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(setImmediate); };

function random(seed) {
    return () => {
        seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const R1 = 'd:/r1';
const R2 = 'd:/r2';
const PLAIN = 'd:/notes';
// B of the first round was renamed: its file is B_fast.cpp, and .sameko says so.
const OWNER = { 'd:/r1/A.cpp': [R1, 'A'], 'd:/r1/B_fast.cpp': [R1, 'B'], 'd:/r2/A.cpp': [R2, 'A'], 'd:/r2/B.cpp': [R2, 'B'], 'd:/r1/old/A.cpp': null, 'd:/r1/A.inp': null, 'd:/notes/A.cpp': null };
const FILES = Object.keys(OWNER);
const round = name => JSON.stringify({ type: 'contest', name, problems: ['A', 'B'].map(id => ({ id, label: '', status: 'todo', timeSpentMs: 0, approaches: [], ...(name === 'r1' && id === 'B' ? { fileName: 'B_fast.cpp' } : {}) })) });
const EVENTS = {
    'compile-start': st => (st === 'todo' ? 'coding' : st), 'compile-fail': st => (['todo', 'testing'].includes(st) ? 'coding' : st),
    'run-start': () => 'testing', 'run-exit-fail': () => 're', edit: () => 'coding', 'judge-ac': () => 'ac', 'judge-wa': () => 'wa', 'judge-tle': () => 'tle',
};
const VERDICTS = { AC: 'ac', WA: 'wa', TLE: 'tle', RE: 're', MLE: 're' };

class World {
    constructor(broken) {
        this.disk = { [R1]: round('r1'), [R2]: broken || round('r2') };
        this.broken = broken;
        this.model = { [R1]: this.fresh(), [R2]: this.fresh() };
        this.up = new Set();
        this.clock = null;
        this.folder = null;
        this.timed = null;
        this.front = null;
        this.edits = 0;
        this.app = open(this.disk, null);
    }
    fresh() { return { A: { st: 'todo', ms: 0 }, B: { st: 'todo', ms: 0 } }; }
    async start() { await this.app.FE.loadStateDoc(); await settle(); }

    /** The problem of the open contest that a file belongs to. */
    owner(file) {
        const own = OWNER[file];
        return own && own[0] === this.folder && !(this.broken && own[0] === R2) ? this.model[own[0]][own[1]] : null;
    }
    look(file) { this.front = this.app.context.App.currentFilePath = file; this.timed = this.owner(file) || this.timed; }

    async wait(ms) { now += ms; if (this.timed) this.timed.ms += ms; this.app.tick(); }
    async tab(file) { this.look(file); this.app.FE.handleFileOpened(file); }
    async openFile(file) {
        this.look(file);
        const p = this.owner(file);
        if (p?.st === 'todo') p.st = 'coding';
        await this.app.FE.openFile(file.replace(/\//g, '\\'));
    }
    async build(file, event) {
        const p = this.owner(file);
        const running = this.clock && this.clock === this.folder;
        if (p) {
            const st = EVENTS[event](p.st);
            if (!(running && p.oj && st !== 'ac') && st !== p.st) {
                p.st = st;
                if (st === 'ac' && running) p.solved = true;
            }
        } else if (event === 'judge-ac') this.closed(file, 'ac', false);
        this.app.FE.notifyBuildEvent(file, event);
    }
    verdict(file, code) {
        const st = VERDICTS[code];
        const p = this.owner(file);
        const running = this.clock && this.clock === this.folder;
        if (p) this.judge(p, st, true, running);
        else this.closed(file, st, true);
        if (st === 'ac') this.up.delete(file.toLowerCase());
        this.app.FE.notifyOjVerdict(file, code);
    }
    /** The clock runs for a contest that is not open: its file is updated. */
    closed(file, st, oj) {
        const own = OWNER[file];
        if (own && this.clock === own[0] && this.clock !== this.folder) this.judge(this.model[own[0]][own[1]], st, oj, true);
    }
    judge(p, st, oj, running) {
        if (!(running && p.oj && st !== 'ac')) { p.st = st; if (oj && st === 'ac') p.oj = true; }
        if (!running) return;
        if (st === 'ac') p.solved = true;
        else if (!p.oj) p.solved = false;
    }
    async refresh() { await this.app.FE.refreshTree(); }
    async refreshAnd(file, code, turns) {
        const refresh = this.app.FE.refreshTree();
        for (let i = 0; i < turns; i++) await null;
        if (turns % 5 === 4) await new Promise(setImmediate);
        this.verdict(file, code);
        await refresh;
    }
    /** Another program changes a label in the file; the watcher refreshes the tree. */
    async edited(folder) {
        if (this.broken && folder === R2) return;
        const data = JSON.parse(this.disk[folder]);
        data.problems[0].label = `edit ${++this.edits}`;
        this.disk[folder] = JSON.stringify(data);
        this.model[folder].label = data.problems[0].label;
        await this.refresh();
    }
    async go(folder, alsoFrom) {
        const { FE } = this.app;
        if (alsoFrom) { FE.currentFolder = alsoFrom; FE.refreshTree(); }   // clicked away before it was drawn
        FE.currentFolder = folder;
        await FE.refreshTree();
        await settle();
        if (alsoFrom || folder !== this.folder) {
            const same = folder === this.folder;
            this.folder = folder;
            // Leaving through another folder may or may not have got as far as letting the contest go.
            if (!same || !FE.SessionTimer.currentProblem) this.timed = null;
            if (!this.timed) this.timed = this.owner(this.front);
        }
    }
    async startClock() {
        if (this.clock || !this.app.FE.contestMeta || this.folder === PLAIN) return;
        this.clock = this.folder;
        for (const p of ['A', 'B'].map(id => this.model[this.folder][id])) { p.solved = false; p.oj = p.st === 'ac'; }
        await this.app.FE.startClock(now, 300 * 60 * MIN);
    }
    async endClock() {
        if (!this.clock) return;
        for (const [file, own] of Object.entries(OWNER)) {
            if (own?.[0] !== this.clock) continue;
            const p = this.model[own[0]][own[1]];
            if (!p.solved && p.st !== 'ac') this.up.add(file.toLowerCase());
        }
        this.clock = null;
        await this.app.FE.endClock();
    }
    async restart() {
        const { FE } = this.app;
        FE.saveState();
        const state = JSON.stringify(FE._stateDoc);
        this.app.unload();
        this.app = open(this.disk, state);
        await this.start();
        this.app.FE.loadState();
        this.app.FE.resumeClock();
        const { folder } = this;
        this.folder = this.timed = this.front = null;
        if (folder) await this.go(folder);
    }

    check() {
        const { FE, toasts } = this.app;
        if (this.broken) {
            assert.equal(this.disk[R2], this.broken, 'a file that cannot be read is never written');
            assert.ok(toasts.filter(text => /cannot be read/.test(text)).length <= 9);
            if (this.folder === R2) assert.equal(FE.displayMode, 'normal');
        }
        for (const folder of [R1, R2]) {
            if (this.broken && folder === R2) continue;
            const want = ['A', 'B'].map(id => this.model[folder][id].st);
            assert.deepEqual(JSON.parse(this.disk[folder]).problems.map(p => p.status), want, `${folder} on disk`);
            if (folder !== this.folder) {
                assert.deepEqual(JSON.parse(this.disk[folder]).problems.map(p => p.timeSpentMs), ['A', 'B'].map(id => this.model[folder][id].ms), `${folder}: time on disk`);
                continue;
            }
            assert.deepEqual([...FE.contestMeta.problems].map(p => p.status), want, `${folder} in memory`);
            assert.deepEqual(['A', 'B'].map(id => FE.SessionTimer.getTimeMs(id)), ['A', 'B'].map(id => this.model[folder][id].ms), `${folder}: time`);
            assert.equal(FE.contestMeta.problems[0].label, this.model[folder].label || '');
        }
        assert.ok(FE.tree.every(item => item.path.startsWith(this.folder + '/')), 'the tree of the open folder');
        assert.equal(FE.runningClock?.folder || null, this.clock);
        assert.deepEqual([...FE.upsolve].map(item => item.path.toLowerCase()).sort(), [...this.up].sort(), 'UPSOLVE');
    }
}

function step(rnd, folder) {
    const pick = list => list[Math.floor(rnd() * list.length)];
    const file = pick(rnd() < 0.5 ? FILES : FILES.filter(name => name.startsWith(folder)));
    return pick([
        ['wait', pick([1000, 7 * MIN, 40 * MIN])], ['wait', pick([1000, 7 * MIN])], ['tab', file], ['openFile', file], ['openFile', file],
        ['build', file, pick(Object.keys(EVENTS))], ['build', file, pick(Object.keys(EVENTS))], ['verdict', file, pick(Object.keys(VERDICTS))],
        ['refresh'], ['refreshAnd', file, pick(Object.keys(VERDICTS)), Math.floor(rnd() * 20)], ['edited', pick([R1, R2])],
        ['go', pick([R1, R2, PLAIN])], ['go', pick([R1, R2]), pick([R1, R2, PLAIN])], ['startClock'], ['startClock'], ['endClock'], ['restart'],
    ]);
}

async function orders(runs, broken) {
    for (let seed = 1; seed <= runs; seed++) {
        const rnd = random(seed);
        now = new Date(2026, 0, 5, 9).getTime();
        const world = new World(broken);
        const done = [];
        try {
            await world.start();
            await world.go(R1);
            for (let i = 0; i < 25; i++) {
                const [name, ...args] = step(rnd, world.folder);
                done.push(`${name}(${args.join(', ')})`);
                await world[name](...args);
                await settle();
                world.check();
            }
        } catch (err) {
            err.message = `order ${seed}: ${done.join(' ')}\n${err.message}`;
            throw err;
        }
    }
    return `${runs} orders of 25 steps`;
}

async function shapes() {
    const good = { id: 'A', status: 'ac', approaches: [{ id: 'v1' }] };
    // Any .sameko, however odd, either gives problems the tree can draw or is left alone.
    const problems = [null, 5, 'A', {}, { id: '' }, { id: null }, { id: {} }, { id: 3 }, { id: 'B', approaches: null }, { id: 'C', approaches: [null, 4, { id: 'v1' }] }];
    const files = [...problems.map(p => JSON.stringify({ problems: [good, p] })), '{}', '{"problems":7}', '[]', '5', 'null', '"x"', '{', '{"problems":[}', '<<<<<<< HEAD'];
    for (const text of files) {
        const disk = { [R1]: text };
        const { FE } = open(disk, null);
        await FE.loadStateDoc();
        FE.currentFolder = R1;
        await FE.refreshTree();
        if (!text.startsWith('{') || text === '{' || text.includes('[}')) {
            assert.equal(FE.displayMode, 'normal', text);
            assert.equal(disk[R1], text);
            continue;
        }
        assert.equal(FE.displayMode, 'contest', text);
        for (const p of FE.contestMeta.problems) {
            assert.ok(typeof p.id === 'string' && p.id, text);
            assert.ok(Array.isArray(p.approaches) && p.approaches.every(a => a && typeof a === 'object'), text);
        }
        if (text.includes('"ac"')) assert.equal(FE.contestMeta.problems[0].status, 'ac', text);
    }
    return `${files.length} files`;
}

async function clocks() {
    const { FE, context, watch, tick } = open({ [R1]: round('r1') }, null);
    await FE.loadStateDoc();
    // Lengths and start times typed on any keyboard.
    const wide = text => [...text].map(ch => String.fromCharCode(ch.charCodeAt(0) + 0xFEE0)).join('');
    let count = 0;
    for (let h = 0; h < 24; h++) for (let m = 0; m < 60; m++) {
        const text = `${h}:${String(m).padStart(2, '0')}`;
        assert.equal(FE.parseClockDuration(text), h || m ? (h * 60 + m) * MIN : null);
        assert.equal(FE.parseClockDuration(wide(text)), FE.parseClockDuration(text));
        assert.equal(FE.parseClockStart(wide(text), now), FE.parseClockStart(text, now));
        count++;
    }
    // The computer's clock is set back by any amount: the timer and every tab's stopwatch keep theirs.
    for (const back of [2000, 5000, MIN, 65 * MIN, 24 * 60 * MIN, 400 * 24 * 60 * MIN]) for (const runs of [true, false]) {
        const problems = [0, 1, 2].map(i => ({ tests: [], stopwatch: { ms: i * 1000, startedAt: runs && i < 2 ? now : 0 } }));
        context.App.tabs = problems.map(problem => ({ testState: { problem } }));
        watch.set(problems[0]);
        await FE.startClock(now, 90 * MIN);
        watch.renderStopwatch();
        const go = ms => { now += ms; tick(); };
        for (let i = 0; i < 5; i++) go(1000);
        now -= back;
        tick();
        for (let i = 0; i < 5; i++) go(1000);
        assert.deepEqual(problems.map(p => watch.stopwatchMs(p.stopwatch)), runs ? [10000, 11000, 2000] : [0, 1000, 2000], `set back ${back} ms`);
        assert.equal(FE.runningClock.startedAt + FE.runningClock.durationMs - now, 90 * MIN - 10000);
        FE.runningClock = null;
        watch.set(null);
        context.App.tabs = [];
        count++;
    }
    return `${count} times`;
}

function names() {
    const { FE } = open({}, null);
    const odd = ['Div 2: Round?', 'a/b', '..\\x', '../x', '.', '..', ' .. ', 'Round 1.', 'x. . ', '', '   ', 'C:', '/etc', 'tab\tname', 'Vòng 1'];
    for (const name of odd) {
        const folder = FE.folderNameOf(name);
        assert.equal(folder, path.basename(folder), name);
        assert.ok(!/[<>:"/\\|?*\u0000-\u001f]|[. ]$|^ /.test(folder), name);
    }
    assert.equal(FE.folderNameOf('..'), '');
    assert.equal(FE.folderNameOf('Vòng 1'), 'Vòng 1');
    return `${odd.length} names`;
}

(async () => {
    const runs = Number(process.env.RUNS) || 1000;
    const checks = [
        ['random orders keep every status, time and UPSOLVE item', () => orders(runs)],
        ['a contest file that cannot be read is never written', () => orders(Math.ceil(runs / 4), '{"problems": [ {"id": "A", "status": "ac"')],
        ['any contents of .sameko', shapes],
        ['typed times, and a clock set back', clocks],
        ['a contest name is one folder name', names],
    ];
    let failed = 0;
    for (const [name, fn] of checks) {
        try { console.log(`  PASS  ${name} (${await fn()})`); } catch (err) { failed++; console.log(`  FAIL  ${name}\n${err.stack}`); }
    }
    if (failed) process.exitCode = 1;
})();
