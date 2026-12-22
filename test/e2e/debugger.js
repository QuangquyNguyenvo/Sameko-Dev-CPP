#!/usr/bin/env node
/**
 * Sameko Dev C++ IDE - Debugger regression tests
 *
 *   Part A     mi-parser.js and gdb-session.js without a gdb — pure, always runs.
 *   Parts B-D  gdb-session.js E2E      — need a real gdb/g++; SKIP if absent.
 *              They run concurrently; each part's lines are printed in order.
 *
 *   node test/e2e/debugger.js          all parts (npm run test:debugger)
 *   node test/e2e/debugger.js --unit   Part A only
 *   node test/e2e/debugger.js --e2e    Parts B-D only
 *
 * Node core only. Exit code is 0 unless something FAILED.
 *
 * @module scripts/test-debugger
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { promisify } = require('util');
const execFile = promisify(require('child_process').execFile);

const ROOT = path.join(__dirname, '..', '..');

// ---- tiny harness ---------------------------------------------------------
// Each part gets its own log buffer so concurrent parts print in order.
let passed = 0, failed = 0, skipped = 0;
const fails = [];

function makeLog(title) {
    const lines = ['\n' + title];
    return {
        lines,
        check(name, fn) {
            try {
                fn();
                passed++;
                lines.push('  PASS  ' + name);
            } catch (err) {
                failed++;
                fails.push(name);
                lines.push('  FAIL  ' + name + '\n        ' + (err && err.message ? err.message : err));
            }
        },
        skip(name, why) {
            skipped++;
            lines.push('  SKIP  ' + name + (why ? '  (' + why + ')' : ''));
        }
    };
}

// ===========================================================================
// PART A — mi-parser (pure unit tests)
// ===========================================================================
function partA(t) {
    const check = t.check;
    const { parseLine } = require(path.join(ROOT, 'app/services/debugger/mi-parser'));

    check('result: ^done', () => {
        const r = parseLine('^done');
        assert.strictEqual(r.type, 'result');
        assert.strictEqual(r.class, 'done');
        assert.strictEqual(r.token, null);
    });

    check('result with token + nested tuple', () => {
        const r = parseLine('42^done,bkpt={number="1",line="10"}');
        assert.strictEqual(r.type, 'result');
        assert.strictEqual(r.token, 42);
        assert.strictEqual(r.results.bkpt.number, '1');
        assert.strictEqual(r.results.bkpt.line, '10');
    });

    check('error with escaped quotes in msg', () => {
        const r = parseLine('^error,msg="No symbol \\"x\\" in current context."');
        assert.strictEqual(r.type, 'result');
        assert.strictEqual(r.class, 'error');
        assert.strictEqual(r.results.msg, 'No symbol "x" in current context.');
    });

    check('exec: *stopped', () => {
        const r = parseLine('*stopped,reason="breakpoint-hit",frame={func="main",line="12"}');
        assert.strictEqual(r.type, 'exec');
        assert.strictEqual(r.class, 'stopped');
        assert.strictEqual(r.results.reason, 'breakpoint-hit');
        assert.strictEqual(r.results.frame.func, 'main');
    });

    check('notify: =breakpoint-modified', () => {
        const r = parseLine('=breakpoint-modified,bkpt={number="1",line="12"}');
        assert.strictEqual(r.type, 'notify');
        assert.strictEqual(r.class, 'breakpoint-modified');
        assert.strictEqual(r.results.bkpt.line, '12');
    });

    check('octal escapes decode as UTF-8 (non-ASCII strings)', () => {
        // gdb prints "chào" as ch\303\240o; \0 and other escapes still work.
        const r = parseLine('^done,value="ch\\303\\240o \\101\\0\\t"');
        assert.strictEqual(r.results.value, 'chào A\0\t');
    });
    check('stream: console / log / target', () => {
        const con = parseLine('~"hello\\n"');
        assert.deepStrictEqual(con, { type: 'stream', stream: 'console', text: 'hello\n' });
        assert.strictEqual(parseLine('&"log"').stream, 'log');
        assert.strictEqual(parseLine('@"prog"').stream, 'target');
    });

    check('prompt: (gdb)', () => {
        assert.strictEqual(parseLine('(gdb)').type, 'prompt');
        assert.strictEqual(parseLine('(gdb) ').type, 'prompt');
    });

    // The core robustness/security invariant: program output that merely looks
    // like MI must NOT be swallowed as protocol.
    check('whitelist: bogus classes fall through to program output', () => {
        assert.strictEqual(parseLine('^garbage').type, 'output');
        assert.strictEqual(parseLine('*bogus').type, 'output');
        assert.strictEqual(parseLine('=unknownclass,x="1"').type, 'output');
        // a real line of program output that starts with a sigil
        assert.strictEqual(parseLine('*** all tests passed ***').type, 'output');
    });

    check('nested list of tuples (children=[child={..},child={..}])', () => {
        const r = parseLine('^done,children=[child={name="v.0",exp="0",value="1"},child={name="v.1",exp="1",value="2"}]');
        assert.ok(Array.isArray(r.results.children));
        assert.strictEqual(r.results.children.length, 2);
        assert.strictEqual(r.results.children[0].exp, '0');
        assert.strictEqual(r.results.children[1].value, '2');
    });

    check('duplicate keys collapse into <name>List', () => {
        const r = parseLine('^done,frame={level="0"},frame={level="1"}');
        assert.ok(Array.isArray(r.results.frameList));
        assert.strictEqual(r.results.frameList.length, 2);
        assert.strictEqual(r.results.frame.level, '1'); // last wins
    });

    // gdb-session.js without a gdb
    const { GdbSession } = require(path.join(ROOT, 'app/services/debugger/gdb-session'));
    check('replies split over chunks arrive whole, in order', () => {
        const session = new GdbSession({ exePath: 'x' });
        const got = [];
        for (const token of [1, 2, 3]) session.pending.set(token, { resolve: r => got.push([token, r.v]), reject: assert.fail });
        for (const chunk of ['1^done,v="a', 'b"\r', '\n2^done,v="c"\n(gdb) \n3^do', 'ne,v="d"', '\n']) session._onStdout(chunk);
        assert.deepStrictEqual(got, [[1, 'ab'], [2, 'c'], [3, 'd']]);
        assert.strictEqual(session.stdoutBuf, '');
    });

    check('output far behind is shown from its end, with a note', () => {
        const session = new GdbSession({ exePath: 'x' });
        const file = path.join(os.tmpdir(), `sameko-dbgout-${process.pid}.txt`);
        let out = '';
        session.on('programOut', text => { out += text; });
        session._pumpTimer = 1;
        try {
            fs.writeFileSync(file, 'start\n');
            session._readDelta(file, 'out');
            assert.strictEqual(out, 'start\n');
            fs.appendFileSync(file, 'x'.repeat(6 * 1024 * 1024) + 'end\n');
            out = '';
            session._readDelta(file, 'out');
            assert.ok(out.length < 300 * 1024, String(out.length));
            assert.match(out, /^\n\[\.\.\. 5\.\d MB of output not shown \.\.\.\]\nx+end\n$/);
            fs.appendFileSync(file, 'y'.repeat(600 * 1024));
            out = '';
            for (let i = 0; i < 4; i++) session._readDelta(file, 'out');
            assert.strictEqual(out, 'y'.repeat(600 * 1024), 'a little behind: nothing is left out');
        } finally {
            fs.rmSync(file, { force: true });
        }
    });
}

async function partFormat(t) {
    const { GdbSession } = require(path.join(ROOT, 'app/services/debugger/gdb-session'));
    const { formatValue, shortValue, toFrame } = require(path.join(ROOT, 'app/services/debugger/lldb-session'));
    const sent = [];
    const session = new GdbSession({ exePath: 'x' });
    session.send = (cmd) => { sent.push(cmd); return Promise.resolve({}); };
    t.check('gdb accepts binary format', () => {
        session.varSetFormat('v1', 'binary');
        assert.ok(/-var-set-format .*v1.* binary$/.test(sent[0]), sent[0]);
    });
    t.check('gdb rejects unknown format', () => assert.throws(() => session.varSetFormat('v1', 'octal')));
    t.check('lldb container values are as short as gdb ones', () => {
        assert.strictEqual(shortValue('std::vector<std::vector<int> >', 'size=6'), 'vector (6)');
        assert.strictEqual(shortValue('std::__cxx11::list<int>', 'size=2'), 'list (2)');
        assert.strictEqual(shortValue('std::stack<int>', 'std::stack<int> @ 0x7fff'), 'stack');
        assert.strictEqual(shortValue('std::string', '"size=6"'), '"size=6"');
        assert.strictEqual(shortValue('N', 'N @ 0x7fff'), 'N @ 0x7fff');
    });
    t.check('lldb code without a source file has no file', () => {
        assert.strictEqual(toFrame({ name: 'start', line: 12, source: { name: 'dyld`start', path: '/usr/lib/dyld`start', sourceReference: 7 } }, 0).file, undefined);
        assert.strictEqual(toFrame({ name: 'main', line: 3, source: { name: 'a.cpp', path: '/tmp/a.cpp', sourceReference: 0 } }, 0).file, '/tmp/a.cpp');
    });
    t.check('lldb binary / hex formatting', () => {
        assert.strictEqual(formatValue('10', 'binary'), '1010');
        assert.strictEqual(formatValue('255', 'hexadecimal'), '0xff');
        assert.strictEqual(formatValue('-1', 'binary'), '1'.repeat(64));
        assert.strictEqual(formatValue('3.5', 'binary'), '3.5');
        assert.strictEqual(formatValue('10', 'natural'), '10');
    });
}

async function partLocals(t) {
    const { GdbSession } = require(path.join(ROOT, 'app/services/debugger/gdb-session'));
    const session = new GdbSession({ exePath: 'x' });
    const limits = [];
    let delay = 0;
    session.send = (cmd) => {
        const m = /print elements (\d+)/.exec(cmd);
        if (m) { limits.push(Number(m[1])); return Promise.resolve({}); }
        return new Promise(resolve => setTimeout(resolve, delay, { variables: [] }));
    };
    const ask = async ms => { limits.length = 0; delay = ms; await session.listLocals(); return [...limits]; };
    const quick = [await ask(0), await ask(0)];
    const slow = [await ask(400), await ask(0), await ask(0)];
    t.check('locals are printed in full when that is quick, and shorter when it is slow', () => {
        assert.deepStrictEqual(quick, [[50, 200], [200, 200]]);
        assert.deepStrictEqual(slow[0], [200, 200]);
        assert.ok(slow[1][0] >= 20 && slow[1][0] <= 40, String(slow[1]));
        assert.deepStrictEqual(slow[2], slow[1], 'and stay so');
    });
}

// ===========================================================================
// PART B — gdb-session (integration; SKIP without gdb)
// ===========================================================================
function locateToolchain() {
    // Bundled MinGW lives at <repo>/Sameko-GCC/bin.
    const bin = path.join(ROOT, 'Sameko-GCC', 'bin');
    const gpp = path.join(bin, 'g++.exe');
    const gdb = path.join(bin, 'gdb.exe');
    if (fs.existsSync(gpp) && fs.existsSync(gdb)) {
        let printerDir = null;
        const shareDir = path.join(ROOT, 'Sameko-GCC', 'share');
        try {
            for (const e of fs.readdirSync(shareDir)) {
                if (/^gcc-/i.test(e)) {
                    const p = path.join(shareDir, e, 'python');
                    if (fs.existsSync(path.join(p, 'libstdcxx', 'v6', 'printers.py'))) { printerDir = p; break; }
                }
            }
        } catch (_) { /* no share dir */ }
        return { gpp, gdb, bin, printerDir };
    }
    // Linux/macOS builds use the system g++ and gdb, so the E2E parts test those there.
    if (process.platform !== 'win32') {
        const { which } = require(path.join(ROOT, 'app/shared/platform'));
        const sysGpp = which('g++');
        const sysGdb = which('gdb');
        if (sysGpp && sysGdb) {
            // Same lookup as detector.getPrinterPythonDir() (which needs Electron's `app`).
            const sysShare = path.join(path.dirname(path.dirname(sysGpp)), 'share');
            let sysPrinters = null;
            try {
                for (const e of fs.readdirSync(sysShare)) {
                    const p = path.join(sysShare, e, 'python');
                    if (/^gcc-/i.test(e) && fs.existsSync(path.join(p, 'libstdcxx', 'v6', 'printers.py'))) { sysPrinters = p; break; }
                }
            } catch (_) { /* no share dir */ }
            return { gpp: sysGpp, gdb: sysGdb, bin: path.dirname(sysGpp), printerDir: sysPrinters };
        }
    }
    return null;
}

function waitForEvent(emitter, event, ms) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { emitter.removeListener(event, onEv); reject(new Error('timeout waiting for ' + event)); }, ms);
        function onEv(payload) { clearTimeout(timer); resolve(payload); }
        emitter.once(event, onEv);
    });
}

const SAMPLE = [
    '#include <bits/stdc++.h>',   // 1
    'using namespace std;',       // 2
    'int main(){',                // 3
    '    vector<int> v={1,2,3};', // 4
    '    int x=41;',              // 5
    '    x++;',                   // 6  <- breakpoint (x still 41 when stopped here)
    '    cout<<x;',               // 7
    '    return 0;',              // 8
    '}',                          // 9
    '',
].join('\n');
const BP_LINE = 6;

// A program that spins forever (no output) so we can verify -exec-interrupt.
const LOOP_SAMPLE = [
    'int main(){',
    '    volatile long long x = 0;',
    '    while (x >= 0) { x++; }',
    '    return 0;',
    '}',
    '',
].join('\n');

async function partB(t) {
    const { check, skip } = t;
    const tc = locateToolchain();
    if (!tc) { skip('gdb-session E2E', 'no gdb/g++ found'); return; }

    const { GdbSession } = require(path.join(ROOT, 'app/services/debugger/gdb-session'));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-dbgtest-'));
    const src = path.join(tmp, 'prog.cpp');
    const exe = path.join(tmp, 'prog.exe');
    fs.writeFileSync(src, SAMPLE, 'utf8');

    const env = { ...process.env, PATH: tc.bin + path.delimiter + process.env.PATH };

    try {
        await execFile(tc.gpp, ['-g', '-O0', '-std=c++17', src, '-o', exe], { env, timeout: 60000 });
    } catch (err) {
        check('compile sample -g', () => { throw new Error('compile failed: ' + (err.message || err)); });
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { }
        return;
    }
    check('compile sample -g', () => { assert.ok(fs.existsSync(exe), 'exe not produced'); });

    const session = new GdbSession({ gdbPath: tc.gdb, exePath: exe, printerPythonDir: tc.printerDir, cwd: tmp, env });
    let outBuf = '';
    session.on('programOut', (t) => { outBuf += t; });
    session.on('error', () => { /* surfaced via assertions below */ });

    try {
        // 1) start
        await Promise.race([session.start(), waitForEvent(session, 'error', 20000).then(() => { throw new Error('gdb error on start'); })]);
        check('start() reaches ready', () => { assert.ok(session.proc, 'gdb process not spawned'); });

        // 2) breakpoint
        const bp = await session.setBreakpoint(src, BP_LINE);
        check('setBreakpoint returns numeric id', () => { assert.ok(Number.isInteger(bp.id), 'id=' + bp.id); });

        // 3) run to breakpoint
        const stoppedP = waitForEvent(session, 'stopped', 20000);
        await session.run();
        const stop = await stoppedP;
        check('run() stops at breakpoint', () => { assert.ok(/break/.test(stop.reason), 'reason=' + stop.reason); });

        // 4) locals + variable objects + STL pretty-print
        const locals = await session.listLocals();
        const names = (locals.variables || []).map((v) => v.name);
        check('listLocals has v and x', () => {
            assert.ok(names.includes('v'), 'locals=' + names.join(','));
            assert.ok(names.includes('x'), 'locals=' + names.join(','));
        });

        const vv = await session.varCreate('t', 'v');
        // A pretty-printed std::vector is a *dynamic* varobj: it reports
        // numchild="0" with dynamic="1"/has_more="1"; children materialize only
        // via -var-list-children. The UI must treat this as expandable.
        check('varCreate(v) is expandable (dynamic container)', () => {
            const expandable = parseInt(vv.numchild || '0', 10) > 0 || vv.dynamic === '1' || vv.has_more === '1';
            assert.ok(expandable, 'not expandable: ' + JSON.stringify(vv));
        });

        const kids = await session.varListChildren('t', 0, 10);
        check('varListChildren(v) yields 1,2,3 (STL pretty-print)', () => {
            const vals = (kids.children || []).map((c) => String(c.value));
            for (const want of ['1', '2', '3']) assert.ok(vals.includes(want), 'children values=' + vals.join(',') + (tc.printerDir ? '' : ' [no printer dir]'));
        });

        // 5) evaluate x (== 41 before x++)
        const ev = await session.evaluate('x');
        check('evaluate(x) == 41', () => { assert.strictEqual(String(ev.value), '41'); });

        // 6) Run to Cursor: temp breakpoint at line 7 (`cout<<x;`) + continue.
        // Verifies the Windows-robust runToLine (temp bp, not -exec-until linespec).
        const stopped2P = waitForEvent(session, 'stopped', 20000);
        await session.runToLine(src, 7);
        const stop2 = await stopped2P;
        check('runToLine stops at line 7', () => {
            assert.strictEqual(parseInt((stop2.frame || {}).line, 10), 7, 'stopped at line ' + ((stop2.frame || {}).line));
        });

        // 6b) Step Into on `cout<<x;` calls std::operator<<. The gdbinit skip
        // rules must keep us in the user's code (main), not inside libstdc++.
        const stopped3P = waitForEvent(session, 'stopped', 20000);
        await session.step();
        const stop3 = await stopped3P;
        check('Step Into skips STL (stays in main)', () => {
            const fn = (stop3.frame || {}).func || '';
            assert.ok(/main/.test(fn), 'stepped into non-main frame: ' + fn);
        });

        // 7) run to completion
        const exitedP = waitForEvent(session, 'programExited', 20000);
        await session.cont();
        const exited = await exitedP;
        check('program exits with code 0', () => { assert.strictEqual(exited.code, 0); });
        check('program output contains "42"', () => { assert.ok(/42/.test(outBuf), 'out=' + JSON.stringify(outBuf)); });
    } catch (err) {
        check('E2E flow completes without fatal error', () => { throw err; });
    } finally {
        try { await session.dispose(); } catch (_) { }
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { }
    }
}

// ===========================================================================
// PART C — interrupt / Pause (Windows sanity: does -exec-interrupt actually stop
// a running inferior?). Bounded timeouts so a broken interrupt FAILS, never hangs.
// ===========================================================================
async function partC(t) {
    const { check, skip } = t;
    const tc = locateToolchain();
    if (!tc) { skip('interrupt E2E', 'no gdb/g++ found'); return; }

    const { GdbSession } = require(path.join(ROOT, 'app/services/debugger/gdb-session'));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-dbgint-'));
    const src = path.join(tmp, 'loop.cpp');
    const exe = path.join(tmp, 'loop.exe');
    fs.writeFileSync(src, LOOP_SAMPLE, 'utf8');
    const env = { ...process.env, PATH: tc.bin + path.delimiter + process.env.PATH };

    try {
        await execFile(tc.gpp, ['-g', '-O0', src, '-o', exe], { env, timeout: 60000 });
    } catch (err) {
        check('compile loop -g', () => { throw new Error('compile failed: ' + (err.message || err)); });
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { }
        return;
    }

    const session = new GdbSession({ gdbPath: tc.gdb, exePath: exe, printerPythonDir: tc.printerDir, cwd: tmp, env });
    session.on('programOut', () => { });
    session.on('error', () => { });
    try {
        await session.start();
        const runningP = waitForEvent(session, 'running', 10000);
        await session.run();
        await runningP;
        await new Promise((r) => setTimeout(r, 400)); // let it spin
        // Fire interrupt without awaiting its ack, and guard both promises so a
        // broken interrupt FAILS the check cleanly instead of crashing the runner
        // with an unhandled rejection.
        const stoppedP = waitForEvent(session, 'stopped', 8000);
        stoppedP.catch(() => { });
        session.interrupt().catch(() => { });
        let stop = null;
        try { stop = await stoppedP; } catch (_) { }
        check('interrupt() pauses a running program', () => {
            assert.ok(stop && stop.reason != null, 'interrupt did not stop the program (mi-async / Windows)');
        });
    } catch (err) {
        check('interrupt E2E completes', () => { throw err; });
    } finally {
        try { await session.dispose(); } catch (_) { }
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { }
    }
}

// A loop whose breakpoint condition is changed while the program runs.
const COND_SAMPLE = [
    'int main(){',                       // 1
    '    volatile long long x = 0;',     // 2
    '    while (x >= 0) {',              // 3
    '        x++;',                      // 4  <- breakpoint
    '    }',                             // 5
    '    return 0;',                     // 6
    '}',                                 // 7
    '',
].join('\n');

async function partD(t) {
    const { check, skip } = t;
    const tc = locateToolchain();
    if (!tc) { skip('condition E2E', 'no gdb/g++ found'); return; }

    const { GdbSession } = require(path.join(ROOT, 'app/services/debugger/gdb-session'));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-dbgcond-'));
    const src = path.join(tmp, 'cond.cpp');
    const exe = path.join(tmp, process.platform === 'win32' ? 'cond.exe' : 'cond');
    fs.writeFileSync(src, COND_SAMPLE, 'utf8');
    const env = { ...process.env, PATH: tc.bin + path.delimiter + process.env.PATH };

    try {
        await execFile(tc.gpp, ['-g', '-O0', src, '-o', exe], { env, timeout: 60000 });
    } catch (err) {
        check('compile cond -g', () => { throw new Error('compile failed: ' + (err.message || err)); });
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { }
        return;
    }

    const session = new GdbSession({ gdbPath: tc.gdb, exePath: exe, printerPythonDir: tc.printerDir, cwd: tmp, env });
    session.on('programOut', () => { });
    session.on('error', () => { });
    try {
        await session.start();
        const bp = await session.setBreakpoint(src, 4, 'x == -5');   // never true
        const runningP = waitForEvent(session, 'running', 10000);
        await session.run();
        await runningP;
        await new Promise((r) => setTimeout(r, 300));
        const stoppedP = waitForEvent(session, 'stopped', 8000);
        stoppedP.catch(() => { });
        let accepted = false;
        try { await session.setCondition(bp.id, 'x >= 1'); accepted = true; } catch (_) { }
        let stop = null;
        try { stop = await stoppedP; } catch (_) { }
        check('-break-condition is accepted while running', () => assert.ok(accepted));
        check('the new condition stops the program', () => {
            assert.ok(stop && stop.reason === 'breakpoint-hit', 'no breakpoint stop after the condition changed');
        });
    } catch (err) {
        check('condition E2E completes', () => { throw err; });
    } finally {
        try { await session.dispose(); } catch (_) { }
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { }
    }
}

// ===========================================================================
(async function main() {
    console.log('Sameko debugger regression tests');
    const unit = !process.argv.includes('--e2e');
    const e2e = !process.argv.includes('--unit');
    const run = async (title, fn) => {
        const t = makeLog(title);
        try { await fn(t); } catch (err) { t.lines.push(title + ' crashed: ' + (err && err.stack || err)); failed++; }
        return t.lines;
    };
    const parts = [];
    if (unit) {
        parts.push(run('Part A — mi-parser.js (unit)', partA));
        parts.push(run('Part A2 — locals (unit)', partLocals));
        parts.push(run('Part A3 — value formats (unit)', partFormat));
    }
    if (e2e) {
        // Independent programs and gdb sessions: run them side by side.
        parts.push(run('Part B — gdb-session.js (integration)', partB));
        parts.push(run('Part C — interrupt / Pause', partC));
        parts.push(run('Part D — breakpoint condition changed while running', partD));
    }
    for (const lines of await Promise.all(parts)) console.log(lines.join('\n'));

    console.log('\n----------------------------------------');
    console.log(`PASSED ${passed} / FAILED ${failed} / SKIPPED ${skipped}`);
    if (fails.length) console.log('Failures: ' + fails.join('; '));
    process.exit(failed ? 1 : 0);
})();
