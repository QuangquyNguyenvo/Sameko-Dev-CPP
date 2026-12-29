#!/usr/bin/env node
'use strict';

/*
 * The session checkpoint (src/renderer/app/session.js): when a session counts as unchanged, and
 * which writes are remembered. No Electron: the script runs in a vm with a fake App.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

let passed = 0;
let failed = 0;
async function check(name, fn) {
    try {
        await fn();
        passed++;
        console.log(`  PASS  ${name}`);
    } catch (err) {
        failed++;
        console.log(`  FAIL  ${name}\n        ${String(err.stack || err).split('\n').join('\n        ')}`);
    }
}

const SOURCE = fs.readFileSync(path.join(__dirname, '../../src/renderer/app/session.js'), 'utf8');

/** A fresh session.js; `writes` gets every async write with the function that answers it. */
function load() {
    const writes = [];
    const syncWrites = [];
    const App = { tabs: [], activeTabId: null, splitTabId: null, isSplit: false, splitDirection: 'row', splitRatio: 0.5, settings: {}, ready: true };
    const context = vm.createContext({
        App,
        console,
        localStorage: { removeItem() { }, getItem: () => null },
        window: {
            electronAPI: {
                stateWrite: (name, session) => new Promise((resolve) => {
                    writes.push({ session: structuredClone(session), answer: resolve });
                }),
                stateWriteSync: (name, session) => { syncWrites.push(session); return true; },
                stateDelete: () => Promise.resolve(),
            }
        },
        saveTestStateToTab() { },
        ownBoxesOf: () => null,
        getPreferredTabId: () => App.activeTabId,
        pathKey: p => p.toLowerCase(),
        setTimeout, clearTimeout, setInterval, clearInterval,
    });
    vm.runInContext(SOURCE, context);
    const setPending = vm.runInContext('(s) => { sessionRestorePending = !!s; pendingStoredSession = s; }', context);
    const { saveSession, clearSession, sessionSnapshot, sameSessionSnapshot } = context;
    return { App, writes, syncWrites, setPending, saveSession, clearSession, sessionSnapshot, sameSessionSnapshot };
}

const answer = async (write, result = { success: true }) => {
    write.answer(result);
    await new Promise(resolve => setImmediate(resolve));
};

/** A tab with a fake Monaco model that counts how often its text is built. */
function tabWithModel(id, text) {
    const model = { text, version: 1, reads: 0, isDisposed: () => false, getVersionId() { return this.version; }, getValue() { this.reads++; return this.text; } };
    const tab = { id, name: id + '.cpp', path: null, original: '', modified: true, model };
    Object.defineProperty(tab, 'content', { enumerable: true, get: () => model.getValue(), set() { } });
    return { tab, model, edit(next) { model.text = next; model.version++; } };
}

async function main() {
    const { sessionSnapshot, sameSessionSnapshot } = load();
    const same = (a, b) => sameSessionSnapshot(sessionSnapshot(a), sessionSnapshot(b));

    await check('equal exactly when the JSON is equal', () => {
        const values = [
            {}, [], null, 0, '', false, 'null', [null], [[]], [{}], { a: [] }, { a: {} }, [1, 2], [1, [2]], [[1], 2], [[1, 2]],
            { a: 1 }, { a: '1' }, { a: true }, { a: null }, { a: undefined }, { a: 1, b: 2 }, { b: 2, a: 1 }, { a: { b: 2 } }, { a: { b: 2 }, c: 3 },
            { a: { b: 2, c: 3 } }, { 0: 'x' }, ['x'], ['x', undefined], ['x', null], ['x', 'y'], { a: () => 1 }, { a: NaN }, { a: Infinity }, { a: -0 }, { a: 0 },
            [undefined], [() => 1], { a: 'b' }, { ab: '' }, { a: '', b: '' }, ['a', 'b'], ['ab'], { a: new Date(0) }, { a: new Date(1) }, { a: '1970-01-01T00:00:00.000Z' },
            { a: [1], b: 2 }, { a: [1, 'b', 2] }, { length: 1 }, [1],
        ];
        for (const a of values) {
            for (const b of values) {
                const want = JSON.stringify(a) === JSON.stringify(b);
                assert.equal(same(a, b), want, `${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
            }
        }
    });

    await check('undefined is the same as missing; key order counts', () => {
        assert.equal(same({ a: undefined, b: 1 }, { b: 1 }), true);
        assert.equal(same({ a: 1, b: 2 }, { b: 2, a: 1 }), false);
        assert.equal(sameSessionSnapshot(sessionSnapshot({}), null), false);
    });

    await check('a test edited, added or removed in place is noticed', () => {
        const session = { tabs: [{ tests: { tests: [{ input: '1', output: '1' }, { input: '2', output: '2' }] } }] };
        const { tests } = session.tabs[0].tests;
        const before = sessionSnapshot(session);
        const unchanged = () => sameSessionSnapshot(sessionSnapshot(session), before);
        assert.equal(unchanged(), true);
        tests[1].output = '3';
        assert.equal(unchanged(), false);
        tests[1].output = '2';
        assert.equal(unchanged(), true);
        tests.push({ input: '', output: '' });
        assert.equal(unchanged(), false);
        tests.pop();
        assert.equal(unchanged(), true);
        tests.shift();
        assert.equal(unchanged(), false);
    });

    await check('12 MiB of tests: an unchanged session costs almost nothing', () => {
        const session = { tabs: [{ tests: { tests: Array.from({ length: 12 }, (_, i) => ({ input: 'x'.repeat(512 * 1024) + i, output: 'y'.repeat(512 * 1024) + i })) } }] };
        const t = performance.now();
        const key = JSON.stringify(session);
        const jsonMs = performance.now() - t;
        const before = sessionSnapshot(session);
        const times = [];
        for (let i = 0; i < 20; i++) {
            const t0 = performance.now();
            assert.equal(sameSessionSnapshot(sessionSnapshot(session), before), true);
            times.push(performance.now() - t0);
        }
        const median = times.sort((a, b) => a - b)[10];
        console.log(`        (${(key.length / 1048576).toFixed(1)} MiB: JSON ${jsonMs.toFixed(1)} ms, snapshot ${median.toFixed(3)} ms)`);
        assert.ok(median < 10, `${median} ms`);
    });

    await check('an unchanged session is not written again and does not read the model again', async () => {
        const s = load();
        const { tab, model, edit } = tabWithModel('t1', 'int main() {}');
        s.App.tabs.push(tab);
        s.App.activeTabId = 't1';
        s.App.editor = { getModel: () => model, getValue: () => model.getValue() };
        s.saveSession();
        assert.equal(s.writes.length, 1);
        assert.equal(s.writes[0].session.tabs[0].content, 'int main() {}');
        assert.ok(s.writes[0].session.timestamp > 0);
        await answer(s.writes[0]);
        const reads = model.reads;
        s.saveSession();
        s.saveSession();
        assert.equal(s.writes.length, 1);
        assert.equal(model.reads, reads);
        edit('int main() { return 1; }');
        s.saveSession();
        assert.equal(s.writes.length, 2);
        assert.equal(s.writes[1].session.tabs[0].content, 'int main() { return 1; }');
    });

    await check('a failed write is written again', async () => {
        const s = load();
        s.App.tabs.push(tabWithModel('t1', 'x').tab);
        s.saveSession();
        await answer(s.writes[0], { success: false });
        s.saveSession();
        assert.equal(s.writes.length, 2);
        await answer(s.writes[1]);
        s.saveSession();
        assert.equal(s.writes.length, 2);
    });

    await check('only the newest of two writes counts, whatever order they answer in', async () => {
        const s = load();
        const { tab, edit } = tabWithModel('t1', 'A');
        s.App.tabs.push(tab);
        s.saveSession();
        edit('B');
        s.saveSession();
        await answer(s.writes[1]);
        await answer(s.writes[0]);
        s.saveSession();
        assert.equal(s.writes.length, 2, 'B is written');
        edit('A');
        s.saveSession();
        assert.equal(s.writes.length, 3, 'going back to A is a change');
        edit('C');
        s.saveSession();
        await answer(s.writes[2]);
        await answer(s.writes[3], { success: false });
        edit('B');
        s.saveSession();
        assert.equal(s.writes.length, 5, 'after a failed write nothing counts as written');
    });

    await check('a write answered after the session was cleared does not count; closing always writes', async () => {
        const s = load();
        s.App.tabs.push(tabWithModel('t1', 'A').tab);
        s.saveSession();
        s.clearSession();
        await answer(s.writes[0]);
        s.saveSession();
        assert.equal(s.writes.length, 2);
        await answer(s.writes[1]);
        s.saveSession(true);
        s.saveSession(true);
        assert.equal(s.syncWrites.length, 2);
        s.saveSession();
        assert.equal(s.writes.length, 2);
    });

    await check('a session waiting for its restore answer is merged in', async () => {
        const s = load();
        s.App.tabs.push(tabWithModel('t1', 'A').tab);
        s.setPending({ tabs: [{ id: 'old', name: 'old.cpp', path: null, content: 'old text', modified: true }] });
        s.saveSession();
        assert.deepEqual(s.writes[0].session.tabs.map(t => t.id), ['old', 't1']);
        await answer(s.writes[0]);
        s.saveSession();
        assert.equal(s.writes.length, 1);
    });

    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
}

main();
