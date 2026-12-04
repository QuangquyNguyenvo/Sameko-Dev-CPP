#!/usr/bin/env node
'use strict';

/*
 * app/services/file-search.js: the explorer filter's list of files against a plain serial walk,
 * and ending a Find in Files search early.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { searchInFiles, cancelSearch, listFilterFiles, liveSearchWorkers } = require('../../app/services/file-search');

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

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const isBuildOutput = (name, isDirectory) => (isDirectory ? /\.dSYM$/i.test(name) : /\.(exe|o|obj|ilk|pdb|gch)$/i.test(name));

/** The walk the renderer used to do, one folder after the other. */
async function serialWalk(root) {
    const out = [];
    const walk = async (dir, depth) => {
        if (depth > 8 || out.length >= 3000) return;
        let items = [];
        try { items = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (_) { return; }
        for (const item of items) {
            if (out.length >= 3000) return;
            if (item.name.startsWith('.') || item.name === 'node_modules' || item.name === '__pycache__') continue;
            if (isBuildOutput(item.name, item.isDirectory())) continue;
            const full = `${dir}/${item.name}`.replace(/\\/g, '/');
            if (item.isDirectory()) await walk(full, depth + 1);
            else out.push({ name: item.name, path: full });
        }
    };
    await walk(root.replace(/\\/g, '/'), 0);
    return out;
}

async function main() {
    const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-file-search-')));
    const folder = (name) => {
        const dir = path.join(temp, name);
        fs.mkdirSync(dir, { recursive: true });
        return dir;
    };
    const write = (dir, name, text = '') => {
        const file = path.join(dir, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
    };
    const sameAsSerial = async (dir) => {
        const want = await serialWalk(dir);
        assert.deepEqual(await listFilterFiles(dir), want);
        return want;
    };

    try {
        await check('filter: the serial order, without hidden files and build output', async () => {
            const dir = folder('mixed');
            const kept = ['z.cpp', 'a.cpp', 'm/b.cpp', 'm/a/deep.cpp', 'm/z.txt', 'b/c.cpp', 'Bài tập/tổng.cpp', '题目/解.cpp', 'emoji 😀/x.cpp',
                'dir.exe/in.cpp', 'out/kept.cpp', 'x.exe.txt'];
            const skipped = ['.hidden.cpp', '.git/config', 'node_modules/x/i.js', '__pycache__/x.pyc', 'm/node_modules/y.js', 'prog.exe', 'PROG2.EXE',
                'x.o', 'x.obj', 'x.ilk', 'x.pdb', 'x.gch', 'app.dSYM/Contents/x.cpp', 'm/prog.DSYM/y.cpp'];
            for (const name of [...kept, ...skipped]) write(dir, name);
            fs.mkdirSync(path.join(dir, 'empty'));
            const files = await sameAsSerial(dir);
            const prefix = dir.split(path.sep).join('/') + '/';
            assert.deepEqual(files.map(f => f.path.slice(prefix.length)).sort(), kept.sort());
        });

        await check('filter: eight folders deep and no deeper', async () => {
            const dir = folder('deep');
            let sub = '';
            for (let i = 0; i <= 10; i++) {
                write(dir, `${sub}f${i}.cpp`);
                sub += `d${i}/`;
            }
            const files = await sameAsSerial(dir);
            assert.deepEqual(files.map(f => f.name).sort(), [0, 1, 2, 3, 4, 5, 6, 7, 8].map(i => `f${i}.cpp`));
        });

        await check('filter: the first 3000 files, the same ones', async () => {
            const dir = folder('many');
            for (let d = 0; d < 40; d++) {
                for (let i = 0; i < 60; i++) write(dir, `d${d}/f${i}.cpp`);
                for (let i = 0; i < 50; i++) write(dir, `d${d}/sub/g${i}.cpp`);
            }
            const files = await sameAsSerial(dir);
            assert.equal(files.length, 3000);
        });

        await check('filter: a link to a folder is listed, not followed', async () => {
            const dir = folder('links');
            write(dir, 'real/a.cpp');
            fs.symlinkSync(path.join(dir, 'real'), path.join(dir, 'link'), 'junction');
            fs.symlinkSync(dir, path.join(dir, 'real', 'loop'), 'junction');
            const files = await sameAsSerial(dir);
            assert.deepEqual(files.map(f => f.name).sort(), ['a.cpp', 'link', 'loop']);
        });

        await check('filter: a missing folder or a bad argument gives nothing', async () => {
            for (const bad of [path.join(temp, 'gone'), 'relative', '', null, undefined, 7, {}]) assert.deepEqual(await listFilterFiles(bad), []);
        });

        await check('filter: 400 folders', async () => {
            const dir = folder('wide');
            for (let i = 0; i < 400; i++) fs.mkdirSync(path.join(dir, `empty${i}`));
            write(dir, 'one.cpp');
            await sameAsSerial(dir);
            const time = async (fn) => {
                const t0 = performance.now();
                for (let i = 0; i < 5; i++) await fn(dir);
                return (performance.now() - t0) / 5;
            };
            const serial = await time(serialWalk);
            const now = await time(listFilterFiles);
            console.log(`        (serial reads ${serial.toFixed(1)} ms, now ${now.toFixed(1)} ms)`);
        });

        const noWorkers = async () => {
            for (let i = 0; i < 100 && liveSearchWorkers(); i++) await wait(20);
            assert.equal(liveSearchWorkers(), 0);
        };
        const slow = folder('slow');
        write(slow, 'slow.txt', 'a'.repeat(60) + '!\nneedle\n');
        const forever = { folder: slow, query: '(a+)+$', regex: true };

        await check('search: a new one ends the one before', async () => {
            const first = searchInFiles(forever, 1);
            for (let i = 0; i < 100 && !liveSearchWorkers(); i++) await wait(10);
            await wait(150);   // now inside the regex
            assert.equal(liveSearchWorkers(), 1);
            const t0 = performance.now();
            const second = searchInFiles({ folder: slow, query: 'needle' }, 1);
            assert.deepEqual(await first, { status: 'cancelled' });
            assert.ok(performance.now() - t0 < 200, 'at once');
            const result = await second;
            assert.equal(result.status, 'ok');
            assert.equal(result.count, 1);
            assert.equal(result.files[0].matches[0].line, 2);
            await noWorkers();
        });

        await check('search: cancelled before its worker starts, it never starts', async () => {
            const search = searchInFiles(forever, 1);
            cancelSearch(1);
            assert.deepEqual(await search, { status: 'cancelled' });
            await wait(100);
            assert.equal(liveSearchWorkers(), 0);
            cancelSearch(1);   // nothing runs: nothing happens
        });

        await check('search: many in a row leave only the last', async () => {
            const searches = Array.from({ length: 20 }, () => searchInFiles(forever, 1));
            const last = await searchInFiles({ folder: slow, query: 'needle' }, 1);
            assert.equal(last.count, 1);
            for (const search of searches) assert.equal((await search).status, 'cancelled');
            await noWorkers();
        });

        await check('search: two windows do not end each other', async () => {
            const other = searchInFiles({ folder: slow, query: 'needle' }, 2);
            const mine = searchInFiles({ folder: slow, query: 'a!' }, 1);
            assert.equal((await other).status, 'ok');
            assert.equal((await mine).count, 1);
            await noWorkers();
        });

        await check('search: times out, and works again after', async () => {
            assert.deepEqual(await searchInFiles(forever, 1, 300), { status: 'timeout' });
            await noWorkers();
            assert.equal((await searchInFiles({ folder: slow, query: 'needle' }, 1)).count, 1);
            assert.equal((await searchInFiles({ folder: path.join(temp, 'gone'), query: 'x' }, 1)).status, 'unavailable');
            assert.equal((await searchInFiles({ folder: slow }, 1)).status, 'invalid-query');
            await noWorkers();
        });
    } finally {
        fs.rmSync(temp, { recursive: true, force: true });
    }

    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
}

main();
