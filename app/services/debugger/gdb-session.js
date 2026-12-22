/**
 * Sameko Dev C++ IDE - GDB/MI Debug Session
 *
 * Owns ONE gdb process driven over Machine Interface v3. Pure Node core
 * (child_process / fs / os / path / events) — no Electron — so it is testable
 * headless and has a single, well-defined lifecycle.
 *
 * Design: every feature (locals, watch, hover, breakpoints, stepping) is a thin
 * wrapper over the same `send()` primitive + variable objects. There is only
 * ONE command/response mechanism (token-correlated promises) and ONE output
 * pump. Nothing bypasses them.
 *
 * Events (EventEmitter):
 *   'ready'        ()                         gdb up, pretty-printing enabled
 *   'stopped'      ({reason,frame,threadId,results})
 *   'running'      ()
 *   'programOut'   (text)                     inferior stdout/stderr
 *   'console'      (text)                     gdb console stream (~)
 *   'log'          (text)                     gdb log stream (&) — dev only
 *   'notify'       ({class,results})          =breakpoint-modified, etc.
 *   'programExited'({code})                   inferior exited
 *   'terminated'   ({code})                   gdb process itself exited
 *   'error'        (Error)
 *
 * @module app/services/debugger/gdb-session
 */

'use strict';

const { spawn, execFile } = require('child_process');
const { EventEmitter } = require('events');
const { StringDecoder } = require('string_decoder');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseLine } = require('./mi-parser');
const { parseValue, memoryReader, addressIn, pointersIn } = require('./value-tree');
const { IS_WIN, killPosixTree } = require('../../shared/platform');

const COMMAND_TIMEOUT_MS = 20000; // guard against a wedged gdb; generous for big containers
const MAX_VAR_CHILDREN = 200;     // what -var-update may walk in one container
const INFERIOR_PID_TIMEOUT_MS = 400; // dispose() must stay snappy; see _inferiorPid()

// How much of a container one value shows. Printing every local at each stop takes gdb a second
// with a few nested containers (its pretty printers are Python), so listLocals() prints as much
// as it can quickly.
const PRINT_ELEMENTS = 200;
const LOCALS_ELEMENTS = 50;       // until the first stop has shown how long it takes
const MIN_LOCALS_ELEMENTS = 20;
const LOCALS_SLOW_MS = 120;
const LOCALS_FAST_MS = 45;

// Pictures (readTree): how much of each container is read, and the time one read may take. The
// first read is small and shows how dear the variable is: the pretty printers need ~0.17 ms per
// element, so 100 x 100 of a vector of vectors would hold up every step for almost two seconds.
const TREE_ELEMENTS = 100;
const TREE_FIRST_ELEMENTS = 12;
const TREE_DEEP_ELEMENTS = 1000;          // a stack or priority_queue is read this far, to have its top
const TREE_CHAIN = 32;                    // nodes of a linked list asked for at once
const TREE_BUDGET_MS = 400;
const TREE_MAX_VALUE = 16 * 1024 * 1024;
// Fields that lead back or across rather than on to the next nodes.
const BACK_LINK = /^_?(?:p|pa|par|parent|fa|father|up|prev|pre|previous|prv|back|bwd|fail|link|slink|suf\w*|head|tail|root|last|front|rear)_?$/i;
const GDB_MAX_VALUE = 65536;              // gdb's own default for max-value-size

// Program output under the debugger comes from a file nothing holds back.
const PUMP_BYTES = 256 * 1024;            // read per tick (120 ms)
const PUMP_BACKLOG = 4 * 1024 * 1024;     // further behind than this, the middle is not shown
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;   // an endless print loop would fill the disk: paused

class GdbSession extends EventEmitter {
    /**
     * @param {Object} cfg
     * @param {string} cfg.gdbPath           absolute path to gdb.exe
     * @param {string} cfg.exePath           absolute path to the (-g compiled) target
     * @param {string} [cfg.printerPythonDir] dir containing libstdcxx/v6/printers.py
     * @param {string} [cfg.cwd]             working dir for the inferior
     * @param {Object} [cfg.env]             environment for gdb
     */
    constructor(cfg) {
        super();
        this.cfg = cfg;
        this.proc = null;
        this.seq = 0;
        this.pending = new Map();       // token -> {resolve,reject,timer}
        this.stdoutBuf = '';
        this.state = 'idle';            // idle|starting|running|stopped|terminated
        this.disposed = false;
        this._initFile = null;
        this._stdinFile = null;
        // Inferior stdout/stderr are redirected to dedicated files so the MI
        // pipe carries ONLY protocol. Sharing the pipe let newline-less program
        // output merge with the next MI record and corrupt both.
        this._stdoutFile = null;
        this._stderrFile = null;
        this._outOffset = 0;
        this._errOffset = 0;
        this._pumpTimer = null;
        this._outputPaused = false;
        this._disposing = false;
        this._localsElements = LOCALS_ELEMENTS;
        this._localsMost = PRINT_ELEMENTS;
        // gdb on Windows looks for commands once per timer tick (~15 ms): those sent together
        // are answered together.
        this.pipelines = true;
    }

    // ---- lifecycle ---------------------------------------------------------

    /** Spawn gdb, load pretty-printers, enable MI pretty-printing. Resolves when ready. */
    async start() {
        if (this.proc) throw new Error('Session already started');
        this.state = 'starting';
        this._initFile = this._writeInitFile();

        const args = ['--interpreter=mi3', '-nx'];
        if (this._initFile) args.push('-x', this._initFile);
        args.push(this.cfg.exePath);

        this.proc = spawn(this.cfg.gdbPath, args, {
            cwd: this.cfg.cwd || path.dirname(this.cfg.exePath),
            env: this.cfg.env || process.env,
            windowsHide: true,
        });

        // A multi-byte character can be split between two chunks.
        this.proc.stdout.setEncoding('utf8');
        this.proc.stderr.setEncoding('utf8');
        this.proc.stdout.on('data', (d) => this._onStdout(d));
        this.proc.stderr.on('data', (d) => this.emit('log', d));
        this.proc.on('error', (err) => {
            this.emit('error', err);
            this._failAllPending(err);
        });
        this.proc.on('exit', (code) => {
            this.state = 'terminated';
            this._failAllPending(new Error('gdb exited'));
            this.emit('terminated', { code });
            this._cleanupTempFiles();
        });

        // Asynchronous MI: gdb keeps reading commands WHILE the inferior runs.
        // Without this, gdb (synchronous mode) ignores stdin until the program
        // stops, so `-exec-interrupt` (Pause) is never processed on Windows and
        // the program can't be paused. Best-effort — ignore if a target refuses.
        const async = this.send('-gdb-set mi-async on').catch(() => { });
        await Promise.all([
            async,
            // Enable pretty-printing for variable objects (REQUIRED for STL trees).
            // Registration of the printers themselves happens in the init file.
            this.send('-enable-pretty-printing'),
            // Sensible, CP-safe defaults.
            this.send(`-gdb-set print elements ${PRINT_ELEMENTS}`),
            this.send('-gdb-set print repeats 100'),
            // Program text is UTF-8, not the Windows code page; bytes past ASCII come as escapes that
            // mi-parser.js puts together again.
            this.send('-gdb-set charset UTF-8').catch(() => { }),
            this.send('-gdb-set print sevenbit-strings on').catch(() => { }),
        ]);
        this.emit('ready');
    }

    _writeInitFile() {
        const lines = [];
        const pdir = this.cfg.printerPythonDir;
        if (pdir && fs.existsSync(pdir)) {
            const posix = pdir.replace(/\\/g, '/');
            lines.push(
                'python',
                'import sys',
                `sys.path.insert(0, r'${posix}')`,
                'try:',
                '    from libstdcxx.v6.printers import register_libstdcxx_printers',
                '    register_libstdcxx_printers(None)',
                'except Exception as e:',
                "    print('sameko: printer registration failed:', e)",
                'end',
            );
        }
        lines.push(
            'set print pretty on',
            'set print static-members off',
            'set print thread-events off',
            'set pagination off',
            'set confirm off',
            // "Step Into" (-exec-step) must not dive into standard-library
            // internals (e.g. std::map operators, ~_Rb_tree destructors at the
            // end of main). Skip STL/implementation code by function-name regex
            // and by header path so stepping stays in the user's own code.
            'skip -rfu ^std::',
            'skip -rfu ^__gnu_cxx::',
            'skip -rfu ^__cxxabiv1::',
            'skip -gfi */bits/*',
            'skip -gfi */include/c++/*',
            'skip -gfi */mingw*/include/*',
            '',
        );
        try {
            const file = path.join(os.tmpdir(), `sameko-gdbinit-${process.pid}-${Date.now()}.gdb`);
            fs.writeFileSync(file, lines.join('\n'), 'utf8');
            return file;
        } catch (_) {
            return null; // gdb still works, just without pretty printers
        }
    }

    // ---- command / response primitive -------------------------------------

    /**
     * Send one MI command; resolve with its result record (`^done` etc.),
     * reject on `^error` or timeout. This is the ONLY way commands are issued.
     * @param {string} cmd  MI command WITHOUT leading token or trailing newline
     * @returns {Promise<Object>} the parsed result-record `results` object
     */
    send(cmd) {
        return new Promise((resolve, reject) => {
            if (!this.proc || this.state === 'terminated' || this.disposed) {
                return reject(new Error('gdb session not running'));
            }
            const token = ++this.seq;
            const timer = setTimeout(() => {
                this.pending.delete(token);
                reject(new Error(`MI command timed out: ${cmd}`));
            }, COMMAND_TIMEOUT_MS);
            this.pending.set(token, { resolve, reject, timer, cmd });
            try {
                this.proc.stdin.write(`${token}${cmd}\n`);
            } catch (err) {
                clearTimeout(timer);
                this.pending.delete(token);
                reject(err);
            }
        });
    }

    _onStdout(chunk) {
        // Only the new text can end a line: a reply of megabytes comes in many chunks.
        let from = this.stdoutBuf.length;
        const text = this.stdoutBuf + chunk.toString();
        let start = 0;
        let idx;
        while ((idx = text.indexOf('\n', from)) !== -1) {
            const line = text.slice(start, idx).replace(/\r$/, '');
            start = from = idx + 1;
            this.stdoutBuf = '';
            if (line.length) this._dispatch(line);
        }
        this.stdoutBuf = text.slice(start);
    }

    _dispatch(line) {
        let rec;
        try { rec = parseLine(line); }
        catch (_) { this.emit('programOut', line + '\n'); return; }

        switch (rec.type) {
            case 'result': {
                const p = this.pending.get(rec.token);
                if (p) {
                    this.pending.delete(rec.token);
                    clearTimeout(p.timer);
                    if (rec.class === 'error') {
                        p.reject(new MiError(rec.results && rec.results.msg, p.cmd, rec.results));
                    } else {
                        p.resolve(rec.results || {});
                    }
                }
                break;
            }
            case 'exec': {
                if (rec.class === 'running') {
                    this.state = 'running';
                    this.emit('running');
                } else if (rec.class === 'stopped') {
                    this._onStopped(rec.results || {});
                }
                break;
            }
            case 'notify':
                this.emit('notify', { class: rec.class, results: rec.results });
                if (rec.class === 'thread-group-exited') { /* handled by *stopped */ }
                break;
            case 'stream':
                if (rec.stream === 'console') this.emit('console', rec.text);
                else if (rec.stream === 'target') this.emit('programOut', rec.text);
                else this.emit('log', rec.text);
                break;
            case 'output':
                // Program I/O is redirected to files, so the MI pipe carries
                // ONLY protocol. A bare/unparsed line here is gdb noise (an
                // async class we don't model) — surface as a log, never as
                // program output, so it can't pollute the terminal.
                this.emit('log', rec.text + '\n');
                break;
            case 'prompt':
            case 'status':
            default:
                break;
        }
    }

    _onStopped(results) {
        const reason = results.reason || '';
        if (reason.startsWith('exited')) {
            this.state = 'stopped';
            this._stopPump(); // flush remaining program output before signalling exit
            // MI prints the exit code in octal ("012" is 10).
            const code = results['exit-code'] !== undefined
                ? parseInt(results['exit-code'], 8)
                : (reason === 'exited-normally' ? 0 : null);
            this.emit('programExited', { code, signal: results['signal-name'] || null, meaning: results['signal-meaning'] || '' });
            return;
        }
        this.state = 'stopped';
        const frame = results.frame || null;
        if (this._atMainOpening(results)) {
            this.send('-exec-next').catch((err) => this.emit('log', `${err.message}\n`));
            return;
        }
        this.emit('stopped', {
            reason,
            frame,
            threadId: results['thread-id'] || null,
            results,
        });
    }

    // ---- high-level operations (all thin wrappers over send) ---------------

    /**
     * Insert a breakpoint using explicit-location options (`--source/--line`),
     * which are unambiguous for Windows paths (spaces and the `C:` drive colon
     * both survive, unlike the `file:line` linespec form).
     * @returns {Promise<{id:number, line:number, raw:Object}>}
     */
    async setBreakpoint(file, line, condition) {
        assertSourcePath(file);
        assertLine(line);
        let cmd = '-break-insert';
        const conditionText = typeof condition === 'string' ? condition.trim() : '';
        if (conditionText) cmd += ` -c ${quoteExpression(conditionText)}`;
        cmd += ` --source ${quote(toPosix(file))} --line ${line}`;
        const r = await this.send(cmd);
        const bkpt = r.bkpt || {};
        return { id: parseInt(bkpt.number, 10), line: parseInt(bkpt.line, 10), raw: bkpt };
    }

    /**
     * Temporary breakpoint on `main`, so a run stops at the program's first line
     * even when the user set no breakpoints. Used by Auto dry run, which has to
     * start somewhere. Auto-deletes when hit; `main` is a function name, not a
     * path, so none of the Windows linespec quoting problems apply.
     */
    async breakAtMain() {
        const r = await this.send('-break-insert -t main');
        this.mainBreakpoint = r.bkpt?.number || null;
        return r;
    }

    /**
     * GCC on Linux often puts the end of main's set-up on the line `int main() {` itself (the stack
     * protector), so the breakpoint stops there and not at the first statement, as on Windows.
     */
    _atMainOpening(results) {
        const own = this.mainBreakpoint && results.bkptno === this.mainBreakpoint;
        if (!own) return false;
        this.mainBreakpoint = null;
        try {
            const line = fs.readFileSync(results.frame.fullname, 'utf8').split('\n')[results.frame.line - 1];
            return /^\s*\{?\s*$|\bmain\s*\([^{}]*\)\s*(noexcept\s*)?\{?\s*(\/\/.*)?$/.test(line.trimEnd());
        } catch (_) { return false; }
    }

    /** Stop there once. */
    breakAtLine(file, line) {
        assertSourcePath(file);
        assertLine(line);
        return this.send(`-break-insert -t --source ${quote(toPosix(file))} --line ${line}`);
    }

    async setWatchpoint(expr) {
        if (this.state !== 'stopped') throw new Error('Pause the debugger first.');
        const expression = requireExpression(expr, 'watch expression');
        const r = await this.send(`-break-watch ${quoteExpression(expression)}`);
        const id = Number(r.wpt?.number);
        if (!Number.isInteger(id) || id < 1) throw new Error('GDB did not return a watchpoint ID.');
        return { id };
    }

    removeBreakpoint(id) { return this.send(`-break-delete ${breakpointId(id)}`); }
    enableBreakpoint(id) { return this.send(`-break-enable ${breakpointId(id)}`); }
    disableBreakpoint(id) { return this.send(`-break-disable ${breakpointId(id)}`); }
    setCondition(id, cond) {
        const condition = cond ? requireExpression(cond, 'breakpoint condition').trim() : '';
        return this.send(`-break-condition ${breakpointId(id)}${condition ? ' ' + quoteExpression(condition) : ''}`);
    }

    /**
     * Run the inferior. stdin (if any) is fed from a temp file, and stdout+stderr
     * are redirected to temp files (`< in > out 2> err`) so program I/O never
     * touches the MI pipe. Output is streamed back by polling those files.
     */
    async run(stdinContent, stdinPath) {
        const stamp = `${process.pid}-${Date.now()}`;
        const redirs = [];
        if (stdinPath) {
            // The user's own test input file: read in place, and not deleted at cleanup.
            redirs.push(`< ${quoteShellPath(stdinPath)}`);
        } else if (typeof stdinContent === 'string') {
            this._stdinFile = path.join(os.tmpdir(), `sameko-stdin-${stamp}.txt`);
            fs.writeFileSync(this._stdinFile, stdinContent, 'utf8');
            redirs.push(`< ${quoteShellPath(this._stdinFile)}`);
        }
        this._stdoutFile = path.join(os.tmpdir(), `sameko-stdout-${stamp}.txt`);
        this._stderrFile = path.join(os.tmpdir(), `sameko-stderr-${stamp}.txt`);
        fs.writeFileSync(this._stdoutFile, '');
        fs.writeFileSync(this._stderrFile, '');
        this._outOffset = 0;
        this._errOffset = 0;
        // The files are read in pieces as they grow; a character whose bytes
        // arrive in two polls must be decoded as one.
        this._outDecoder = new StringDecoder('utf8');
        this._errDecoder = new StringDecoder('utf8');
        redirs.push(`> ${quoteShellPath(this._stdoutFile)}`, `2> ${quoteShellPath(this._stderrFile)}`);

        await this.send(`-exec-arguments ${redirs.join(' ')}`);
        this._startPump();
        return this.send('-exec-run');
    }

    _startPump() {
        if (this._pumpTimer) return;
        this._pumpTimer = setInterval(() => this._pump(), 120);
    }
    _stopPump() {
        if (this._pumpTimer) { clearInterval(this._pumpTimer); this._pumpTimer = null; }
        this._pump(); // final flush
        for (const key of ['_outDecoder', '_errDecoder']) {
            const rest = this[key] ? this[key].end() : '';
            this[key] = null;
            if (rest) this.emit('programOut', rest);
        }
    }
    _pump() {
        this._readDelta(this._stdoutFile, 'out');
        this._readDelta(this._stderrFile, 'err');
    }
    _readDelta(file, which) {
        if (!file) return;
        try {
            const size = fs.statSync(file).size;
            let off = which === 'out' ? this._outOffset : this._errOffset;
            if (size <= off) return;
            let note = '';
            const behind = size - off;
            // The last look at the files shows how the output ended.
            if (behind > (this._pumpTimer ? PUMP_BACKLOG : PUMP_BYTES)) {
                off = size - PUMP_BYTES;
                note = `\n[... ${((behind - PUMP_BYTES) / 1048576).toFixed(1)} MB of output not shown ...]\n`;
            }
            const len = Math.min(size - off, PUMP_BYTES);
            const buf = Buffer.alloc(len);
            const fd = fs.openSync(file, 'r');
            let read;
            try { read = fs.readSync(fd, buf, 0, len, off); } finally { fs.closeSync(fd); }
            if (which === 'out') this._outOffset = off + read; else this._errOffset = off + read;
            const decoder = which === 'out' ? this._outDecoder : this._errDecoder;
            const bytes = buf.subarray(0, read);
            const text = decoder ? decoder.write(bytes) : bytes.toString();
            if (note || text) this.emit('programOut', note + text);
            if (size > MAX_OUTPUT_BYTES && !this._outputPaused && this.state === 'running') {
                this._outputPaused = true;
                this.emit('programOut', `\n[The program printed more than ${MAX_OUTPUT_BYTES / 1048576} MB and was paused.]\n`);
                this.interrupt().catch(() => { });
            }
        } catch (_) { /* file not ready / race — next tick */ }
    }

    cont() { return this.send('-exec-continue'); }
    next() { return this.send('-exec-next'); }
    step() { return this.send('-exec-step'); }
    finish() { return this.send('-exec-finish'); }
    interrupt() { return this.send('-exec-interrupt'); }
    /**
     * Run to a specific line ("Run to Cursor"). Implemented as a *temporary*
     * breakpoint at the explicit location (`--source/--line`) followed by
     * continue, which is far more robust on Windows than an `-exec-until`
     * linespec — the latter has to parse a `file:line` string whose `C:` drive
     * colon is ambiguous. The temp breakpoint auto-deletes when hit, and unlike
     * `-exec-until` it reliably stops on the target even across loop iterations.
     */
    async runToLine(file, line) {
        await this.breakAtLine(file, line);
        return this.send('-exec-continue');
    }

    // Capped: a stack overflow has hundreds of thousands of frames, and listing them all
    // kept gdb busy past the command timeout, so the panel looked frozen at the crash.
    listFrames() { return this.send(`-stack-list-frames 0 ${MAX_LISTED_FRAMES - 1}`); }
    async stackDepth() {
        const r = await this.send(`-stack-info-depth ${MAX_COUNTED_FRAMES}`);
        return parseInt(r.depth, 10) || 0;
    }
    listThreads() { return this.send('-thread-info'); }
    framesOfThread(id) { return this.send(`-stack-list-frames --thread ${threadId(id)} 0 31`); }
    selectThread(id) {
        if (!/^\d+$/.test(String(id))) throw new Error('Invalid thread ID');
        return this.send(`-thread-select ${id}`);
    }
    selectFrame(n) {
        if (!Number.isInteger(n) || n < 0) throw new Error('Invalid frame level');
        return this.send(`-stack-select-frame ${n}`);
    }

    /** The selected frame's variables with their values, containers cut short when they are slow to print. */
    async listLocals() {
        const limit = this._localsElements;
        const started = Date.now();
        this.send(`-gdb-set print elements ${limit}`).catch(() => { });
        const listed = this.send('-stack-list-variables --all-values');
        this.send(`-gdb-set print elements ${PRINT_ELEMENTS}`).catch(() => { });
        const r = await listed;
        const took = Date.now() - started;
        if (took > LOCALS_SLOW_MS) {
            this._localsElements = this._localsMost = Math.max(MIN_LOCALS_ELEMENTS, Math.floor(limit * LOCALS_SLOW_MS / 2 / took));
        } else if (took < LOCALS_FAST_MS) {
            this._localsElements = this._localsMost;
        }
        return r;
    }
    listLocalNames() { return this.send('-stack-list-variables --no-values'); }

    /** One-shot evaluate (hover / quick watch). Never creates a varobj. */
    evaluate(expr) { return this.send(`-data-evaluate-expression ${quoteExpression(expr)}`); }

    /**
     * The values of simple expressions ("sum", "a[i]", "dp[i][j - 1]") for the end of a line of code;
     * null for one that has none. An element of a vector or string is read from its memory: gdb would
     * call the program's operator[], and a map's adds the key.
     */
    async readInline(expressions) {
        const items = expressions.filter((e) => /^[A-Za-z_]\w*(?:\[[\w\s+\-*%]+\])*$/.test(e) && !/\+\+|--/.test(e)).slice(0, 16)
            .map((e) => ({ e, path: /^\w+/.exec(e)[0], indexes: [...e.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1]) }));
        const values = Object.fromEntries(expressions.map((e) => [e, null]));
        for (let open = items; open.length;) {
            const printed = await this._printPlain(open.map((item) => item.path), 1, true);
            const next = [];
            for (const [k, item] of open.entries()) {
                const text = printed[k]?.replace(/^@0x[0-9a-f]+: /, '');
                if (text == null) continue;
                if (!item.indexes.length) continue;
                const length = /^std::vector of length (\d+),/.exec(text);
                const at = item.indexes.shift();
                if (length) item.path = `${item.path}._M_impl._M_start[${at}]`;
                else if (/^\{_M_elems = /.test(text)) item.path = `${item.path}._M_elems[${at}]`;
                else if (text.startsWith('"')) { item.string = `${item.path}._M_dataplus._M_p[${at}]`; item.path = `${item.path}[${at}]`; }
                else if (/^\{(?!\w+ = )|^0x|^\([^)]*\*\) 0x/.test(text)) item.path = `${item.path}[${at}]`;
                else continue;
                if (length) {
                    // Past the end there is only whatever the memory holds.
                    const i = Number((await this.evaluate(`(long long)(${at})`).catch(() => null))?.value);
                    if (!(i >= 0 && i < Number(length[1]))) continue;
                }
                if (item.string) {
                    const type = await this._typeOf(item.string).catch(() => null);
                    if (type) item.path = item.string;
                    item.string = null;
                }
                if (item.indexes.length) next.push(item);
                else item.ready = true;
            }
            open = next;
        }
        const ready = items.filter((item) => item.ready || item.path === item.e);
        const texts = await this._printPlain(ready.map((item) => item.path), LOCALS_ELEMENTS, true);
        ready.forEach((item, k) => { values[item.e] = texts[k]; });
        return values;
    }

    // ---- pictures ----------------------------------------------------------

    /**
     * A variable as plain data (value-tree.js), at most TREE_ELEMENTS per container.
     * A table of numbers is read straight from memory; everything else is printed by gdb, with as
     * many elements as it can print quickly.
     */
    readTree(expr) {
        // One at a time: a read is measured, and must not pay for those it waits for.
        const turn = (this._treeTurn || Promise.resolve()).then(() => this._readTree(expr));
        this._treeTurn = turn.catch(() => { });
        return turn;
    }

    async _readTree(expr) {
        const e = `(${requireExpression(expr, 'expression')})`;
        this._treePlans ||= new Map();
        const plan = this._treePlans.get(expr) || { limit: TREE_FIRST_ELEMENTS, table: false };
        this._treePlans.set(expr, plan);
        if (plan.table) {
            const table = await this._readTable(e, plan.table).catch(() => null);
            if (table) return table;
            plan.table = false;
        }
        for (;;) {
            const started = Date.now();
            const tree = await this._printTree(e, plan.limit);
            const took = Date.now() - started;
            const linked = await this._readLinked(e, tree).catch((err) => { if (err.unreadable) throw err; return null; });
            if (linked) return linked;
            const kind = tableKind(tree);
            if (kind && isCut(tree)) {
                const table = await this._readTable(e, kind).catch(() => null);
                if (table) { plan.table = kind; return table; }
            }
            if (took > TREE_BUDGET_MS) plan.limit = Math.max(TREE_FIRST_ELEMENTS, Math.floor(plan.limit / 2));
            // Doubling the limit makes a table of tables eight times as long; ~15 ms is gdb's own tick.
            if (plan.limit >= TREE_ELEMENTS || !isCut(tree) || (took - 15) * 8 > TREE_BUDGET_MS) return this._adapted(e, tree, plan);
            plan.limit = Math.min(TREE_ELEMENTS, plan.limit * 2);
        }
    }

    /**
     * What the printed elements do not say: the top of a long stack, the order of a priority_queue
     * (`order`: 'less', 'greater' or null for one of the program's own), all bits of a bitset.
     */
    async _adapted(e, tree, plan) {
        if (tree?.t === 'bitset' || /^std::(?:__\w+::)?bitset$/.test(tree)) {
            plan.bits ??= Number(/bitset<(\d+)/.exec(await this._typeOf(e).catch(() => ''))?.[1] || 0);
            if (!plan.bits) return tree;
            const on = new Set((tree.entries || []).map(([key]) => Number(key)));
            const items = Array.from({ length: Math.min(plan.bits, TREE_ELEMENTS) }, (_, i) => (on.has(i) ? '1' : '0'));
            return { k: 'seq', t: 'bitset', items, n: plan.bits, more: plan.bits > items.length };
        }
        if (tree?.t !== 'stack' && tree?.t !== 'priority_queue') return tree;
        let whole = tree;
        if (tree.more && tree.n <= TREE_DEEP_ELEMENTS) whole = await this._printTree(e, TREE_DEEP_ELEMENTS).catch(() => tree);
        if (tree.t === 'stack') {
            const skipped = whole.more ? 0 : Math.max(0, whole.items.length - TREE_ELEMENTS);
            return skipped ? { ...whole, items: whole.items.slice(skipped), skipped, more: true } : whole;
        }
        plan.order ??= /^std::(less|greater)</.exec(await this._typeOf(`${e}.comp`).catch(() => ''))?.[1] || '';
        return { ...whole, order: plan.order || null };
    }

    /**
     * What a pointer, or a struct that owns one (`list.head`), leads to; null when `tree` is neither.
     * A pointer to a struct without links gives that struct.
     */
    async _readLinked(e, tree, depth = 0) {
        const address = addressIn(tree);
        if (address === undefined) {
            if (tree?.k !== 'rec' || depth > 1) return null;
            const owned = tree.fields.map(([name, value]) => [name, addressIn(value)]).filter(([, a]) => a !== undefined);
            if (!/"(?:0x|std::\w+_ptr\b)/.test(JSON.stringify(tree.fields))) return null;   // no pointer anywhere in it
            // `ListNode dummy(0)`: the struct is itself the first node.
            const where = (await this._linksOf(this._bareType(await this._typeOf(e)), e))?.length ? /0x[0-9a-f]+/.exec((await this.evaluate(`&${e}`)).value) : null;
            if (where) return this._readLinked(`(&${e})`, where[0], depth + 1);
            for (const [name, value] of tree.fields) {
                if (addressIn(value) === undefined || !/^[A-Za-z_]\w*$/.test(name)) continue;
                const linked = await this._readLinked(`${e}.${name}`, value, depth + 1).catch(() => null);
                if (linked?.k === 'link') return { ...linked, names: owned.filter(([, a]) => a) };
            }
            return null;
        }
        const smart = /^std::/.test(tree);
        let target = e;
        if (smart) {
            const type = /_ptr<(.*)>$/.exec(await this._typeOf(e))?.[1].replace(/, std::(?:default_delete|__\w+)<.*$/, '').trim();
            if (!type) return null;
            target = `((${type} *)${address || '0x0'})`;
        }
        const type = this._bareType(await this._typeOf(`*${target}`));
        const links = await this._linksOf(type, `*${target}`);
        if (!links) return null;
        if (!links.length) {
            if (!address) return null;
            const [text] = await this._printPlain([`*${target}`], TREE_ELEMENTS);
            const value = parseValue(text);
            return value?.k === 'rec' ? (await this._readLinked(`(*${target})`, value, depth + 1)) || value : null;
        }
        const ahead = links.filter((l) => !BACK_LINK.test(l.name));
        const forward = (ahead.length ? ahead : links.slice(0, 1)).map((l) => l.name);
        const walked = address ? await this._walk(type, target, address, links, forward) : { nodes: [], more: false };
        if (walked.nodes[0]?.bad) throw Object.assign(new Error(`Cannot access memory at address ${address}`), { unreadable: true });
        return { k: 'link', t: type, root: address, forward, single: forward.length === 1 && links.find((l) => l.name === forward[0]).plain, names: [], ...walked };
    }

    _bareType(type) { return type.replace(/\b(?:const|volatile|struct|class)\b/g, '').replace(/\s+/g, ' ').trim(); }

    /** The fields of a struct that point to the same struct: [{ name, plain }]; null when it has no
     * fields. plain: one pointer, not an array of them. */
    async _linksOf(type, expr) {
        this._linkTypes ||= new Map();
        if (this._linkTypes.has(type)) return this._linkTypes.get(type);
        const fields = await this._fieldsOf(expr);
        const bare = this._bareType;
        const text = (list) => list.map((f) => `${f.name} ${bare(f.type)}`).join(';');
        const links = [];
        const name = new RegExp(`(?:^|[^\\w:])${type.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w:<])`);
        for (const field of fields) {
            const t = bare(field.type);
            const pointer = /^([^*]+?) \*(?: ?\[\d+\])*$/.exec(t);
            if (!pointer && !/^std::/.test(t)) continue;
            const same = pointer ? pointer[1] === type : name.test(t) && /\*|_ptr</.test(t);
            // `typedef struct node { struct node *next; } Node`: one struct, two names.
            const alias = !same && pointer && !/\[/.test(t) && text(await this._fieldsOf(`*(${expr}).${field.name}`).catch(() => [])) === text(fields);
            if (same || alias) links.push({ name: field.name, raw: !!pointer && !/\[/.test(t), plain: pointer ? !/\[/.test(t) : /^std::\w+_ptr</.test(t) });
        }
        const found = fields.length ? links : null;
        this._linkTypes.set(type, found);
        return found;
    }

    /** The fields of a struct with their types, through a variable object. */
    async _fieldsOf(expr) {
        const r = await this.send(`-var-create - * ${quoteExpression(expr)}`);
        try {
            const list = async (name) => {
                const kids = (await this.send(`-var-list-children --no-values ${variableName(name)}`)).children || [];
                return kids.map((kid) => kid.child || kid);
            };
            const kids = Number(r.numchild) ? await list(r.name) : [];
            const all = await Promise.all(kids.map((kid) => (/^(?:public|private|protected)$/.test(kid.exp) && !kid.type ? list(kid.name) : [kid])));
            return all.flat().map((kid) => ({ name: kid.exp, type: String(kid.type || '') }));
        } finally {
            this.varDelete(r.name).catch(() => { });
        }
    }

    /** Every node from `root` on, nearest first, at most TREE_ELEMENTS of them. */
    async _walk(type, root, address, links, forward) {
        // By address where gdb knows the type by name; a struct declared inside a function is reached by path.
        this._linkWays ||= new Map();
        let way = this._linkWays.get(type);
        if (!way) {
            way = { width: await this.evaluate(`sizeof(${type} *)`).then((r) => Number(r.value), () => 0), offset: NaN };
            // A list is followed by address: gdb takes ~9 ms to look up a field called `next` (std::next).
            if (way.width === 8 && forward.length === 1 && links.find((l) => l.name === forward[0]).raw) {
                way.offset = await this.evaluate(`(unsigned long long)&((${type} *)0)->${forward[0]}`).then((r) => Number(r.value), () => NaN);
            }
            this._linkWays.set(type, way);
        }
        const cast = way.width > 0;
        const chain = way.offset;
        // From here: the first question about a type may take gdb long, once.
        const deadline = Date.now() + TREE_BUDGET_MS;
        const seen = new Set([address]);
        const nodes = [];
        let cutShort = false;
        let queue = [{ id: address, path: root }];
        while (queue.length && nodes.length < TREE_ELEMENTS && Date.now() < deadline) {
            cutShort = queue.length > TREE_ELEMENTS - nodes.length;
            queue = queue.slice(0, TREE_ELEMENTS - nodes.length);
            // A list has one node to ask for at a time: ask for those after it too, by way of it.
            const ahead = Number.isInteger(chain) && nodes.length && queue.length === 1 ? Math.min(TREE_CHAIN, TREE_ELEMENTS - nodes.length) : 1;
            const texts = ahead > 1
                ? (await this._printPlain([`$sameko_at = ${queue[0].id}`, ...Array.from({ length: ahead },
                    () => [`*((${type} *)$sameko_at)`, `$sameko_at = *(unsigned long long *)($sameko_at + ${chain})`]).flat()], TREE_ELEMENTS, true)).filter((_, i) => i % 2)
                : await this._printPlain(queue.map((item) => `*${item.path}`), TREE_ELEMENTS, true);
            let next = [];
            for (let k = 0; k < texts.length; k++) {
                if (ahead > 1 && k) {
                    if (!next.length || texts[k] === null) break;
                    queue = next;
                    next = [];
                }
                const { id, path } = queue[ahead > 1 ? 0 : k];
                const value = texts[k] === null ? null : parseValue(texts[k]);
                if (value?.k !== 'rec') { nodes.push({ id, bad: true, fields: [], links: [] }); continue; }
                const node = { id, fields: [], links: [] };
                nodes.push(node);
                for (const [name, v] of value.fields) {
                    if (!links.some((l) => l.name === name)) { node.fields.push([name, v]); continue; }
                    for (const [label, to, suffix] of pointersIn(name, v)) {
                        node.links.push([name, label, to ?? null]);
                        if (!to || seen.has(to) || !forward.includes(name)) continue;
                        seen.add(to);
                        next.push({ id: to, path: cast || !suffix ? `((${type} *)${to})` : `${path}->${suffix}` });
                    }
                }
            }
            queue = next;
        }
        return { nodes, more: queue.length > 0 || cutShort };
    }

    async _printTree(e, limit) {
        try {
            return parseValue((await this._printPlain([e], limit))[0]);
        } catch (err) {
            if (!/max-value-size/.test(err.message)) throw err;
        }
        // Too large for gdb to hold at once: row by row.
        const total = Number((await this.evaluate(`sizeof(${e}) / sizeof(${e}[0])`)).value);
        const rows = Array.from({ length: Math.min(total, limit) }, (_, i) => `${e}[${i}]`);
        const items = (await this._printPlain(rows, limit)).map(parseValue);
        return { k: 'seq', t: 'array', items, n: total, more: total > items.length };
    }

    /** Print on one line, without folding repeats. Sent in one go, so nothing else sees these settings. */
    async _printPlain(expressions, limit, lenient = false) {
        const set = (name, value) => this.send(`-gdb-set ${name} ${value}`).catch(() => { });
        set('print elements', limit);
        set('print repeats', 'unlimited');
        set('print pretty', 'off');
        set('max-value-size', TREE_MAX_VALUE);
        const printed = Promise.all(expressions.map(x => (lenient ? this.evaluate(x).catch(() => null) : this.evaluate(x))));
        set('print elements', PRINT_ELEMENTS);
        set('print repeats', 100);
        set('print pretty', 'on');
        set('max-value-size', GDB_MAX_VALUE);
        return (await printed).map(r => (r ? String(r.value ?? '') : null));
    }

    /** The type of an expression, through a variable object that lives for this one question. */
    async _typeOf(expr) {
        const r = await this.send(`-var-create - * ${quoteExpression(expr)}`);
        this.varDelete(r.name).catch(() => { });
        return String(r.type || '');
    }

    async _readMemory(address, size) {
        const r = await this.send(`-data-read-memory-bytes 0x${address.toString(16)} ${size}`);
        return Buffer.from(r.memory[0].contents, 'hex');
    }

    /** The numbers of a vector of vectors or a two-dimensional array; null when they are something else. */
    async _readTable(e, kind) {
        const vector = kind === 'vector';
        const impl = `${e}._M_impl`;
        const [where, type, length] = await Promise.all([
            this.evaluate(vector ? `${impl}._M_start` : `&${e}[0][0]`),
            this._typeOf(vector ? `*${impl}._M_start->_M_impl._M_start` : e),
            this.evaluate(vector ? `${impl}._M_finish - ${impl}._M_start` : `sizeof(${e}) / sizeof(${e}[0])`),
        ]);
        const shape = vector ? [type, type] : /^(.*?) \[\d+\]\[(\d+)\]$/.exec(type);
        const reader = shape && memoryReader(shape[1]);
        const address = /0x[0-9a-f]+(?!.*0x)/.exec(where.value);
        const total = Number(length.value);
        if (!reader || !address || !(total >= 0 && total < 1e9)) return null;
        const start = BigInt(address[0]);
        const count = Math.min(total, TREE_ELEMENTS);

        let rows;
        if (vector) {
            // Each row is a vector of its own: three pointers (start, finish, end of storage).
            const heads = count ? await this._readMemory(start, count * 24) : Buffer.alloc(0);
            rows = Array.from({ length: count }, (_, i) => {
                const from = heads.readBigUInt64LE(i * 24);
                return { from, n: Number(heads.readBigUInt64LE(i * 24 + 8) - from) / reader.size };
            });
        } else {
            const n = Number(shape[2]);
            rows = Array.from({ length: count }, (_, i) => ({ from: start + BigInt(i * n * reader.size), n }));
        }
        // A vector that is not constructed yet holds garbage pointers.
        if (rows.some(row => !Number.isInteger(row.n) || row.n < 0 || row.n > 1e9)) return null;
        const items = await Promise.all(rows.map(async ({ from, n }) => {
            const shown = Math.min(n, TREE_ELEMENTS);
            const bytes = shown ? await this._readMemory(from, shown * reader.size) : null;
            const values = Array.from({ length: shown }, (_, i) => reader.read(bytes, i * reader.size));
            return { k: 'seq', t: kind, items: values, n, more: n > shown };
        }));
        return { k: 'seq', t: kind, items, n: total, more: total > count };
    }

    // Variable objects — the engine behind Locals / Watch trees.
    async varCreate(name, expr) {
        const varName = variableName(name);
        const r = await this.send(`-var-create ${varName} * ${quoteExpression(expr)}`);
        if (r && String(r.dynamic) === '1') await this._capVarUpdate(name);
        return r;
    }

    /**
     * Without a range, -var-update walks every child of a container. A std::vector that is not
     * constructed yet holds garbage pointers, so that walk can keep gdb busy for minutes.
     */
    _capVarUpdate(name) {
        return this.send(`-var-set-update-range ${variableName(name)} 0 ${MAX_VAR_CHILDREN}`).catch(() => { });
    }
    varDelete(name) { return this.send(`-var-delete ${variableName(name)}`); }
    async varListChildren(name, from, to) {
        const varName = variableName(name);
        const ranged = Number.isInteger(from) && Number.isInteger(to);
        if (ranged && (from < 0 || to < from || to - from > MAX_VAR_CHILDREN)) {
            throw new Error('Invalid variable child range');
        }
        const cmd = `-var-list-children --all-values ${varName} ${ranged ? from : 0} ${ranged ? to : MAX_VAR_CHILDREN}`;
        const r = await this.send(cmd);
        const kids = Array.isArray(r && r.children) ? r.children : [];
        await Promise.all(kids.map((kid) => {
            const child = kid && kid.child ? kid.child : kid;
            return child && String(child.dynamic) === '1' && child.name ? this._capVarUpdate(child.name) : null;
        }));
        return r;
    }
    varUpdate() { return this.send('-var-update --all-values *'); }
    varSetFormat(name, fmt) {
        const format = String(fmt);
        if (!['natural', 'decimal', 'hexadecimal', 'binary'].includes(format)) throw new Error('Invalid variable format');
        return this.send(`-var-set-format ${variableName(name)} ${format}`);
    }

    /** Gives a variable a new value while paused. */
    varAssign(name, expr) {
        if (this.state !== 'stopped') throw new Error('Pause the debugger first.');
        const value = requireExpression(expr, 'value');
        return this.send(`-var-assign ${variableName(name)} ${quoteExpression(value)}`);
    }

    // ---- teardown ----------------------------------------------------------

    /**
     * Best-effort: ask gdb for the inferior's OS pid via -list-thread-groups.
     * Races the reply against a short deadline of its own -- send()'s normal
     * 20s timeout is far too long to sit inside dispose(), and a wedged gdb
     * (target running, MI not answering) would otherwise stall Stop.
     * Returns null when there is no running inferior or the query fails.
     * @returns {Promise<number|null>}
     */
    async _inferiorPid() {
        try {
            const r = await Promise.race([
                this.send('-list-thread-groups'),
                new Promise((resolve) => setTimeout(() => resolve(null), INFERIOR_PID_TIMEOUT_MS)),
            ]);
            const groups = r && r.groups;
            const list = Array.isArray(groups) ? groups : (groups ? [groups] : []);
            for (const g of list) {
                const p = parseInt(g && g.pid, 10);
                if (Number.isInteger(p) && p > 0) return p;
            }
        } catch (_) { /* gdb already gone / MI error */ }
        return null;
    }

    /** Gracefully quit gdb, then hard-kill the process tree so no inferior leaks. */
    async dispose() {
        if (this.disposed || this._disposing) return;
        this._disposing = true;
        this._stopPump();
        const pid = this.proc && this.proc.pid;

        // POSIX has no `taskkill /t`, and with startup-with-shell the inferior is a
        // grandchild of gdb -- so SIGKILLing gdb alone can leave the program running.
        // Ask gdb for the inferior pid while it is still alive. This MUST happen
        // before `disposed` is set, because send() rejects once that flag is true.
        let inferiorPid = null;
        if (!IS_WIN && this.proc && this.state !== 'terminated') {
            inferiorPid = await this._inferiorPid();
        }

        this.disposed = true;
        try { if (this.proc && this.proc.stdin.writable) this.proc.stdin.write('-gdb-exit\n'); } catch (_) { }

        await new Promise((resolve) => {
            let done = false;
            const finish = () => { if (!done) { done = true; resolve(); } };
            if (this.proc) this.proc.once('exit', finish);
            setTimeout(finish, 800);
        });

        if (pid && IS_WIN) {
            // /t kills the whole tree (gdb + inferior); ignore errors.
            try { execFile('taskkill', ['/pid', String(pid), '/f', '/t']); } catch (_) { }
        }
        try { if (this.proc) this.proc.kill('SIGKILL'); } catch (_) { }
        if (inferiorPid) killPosixTree(inferiorPid);
        this._failAllPending(new Error('session disposed'));
        this._cleanupTempFiles();
        this.proc = null;
        this.state = 'terminated';
    }

    _failAllPending(err) {
        for (const { reject, timer } of this.pending.values()) {
            clearTimeout(timer);
            try { reject(err); } catch (_) { }
        }
        this.pending.clear();
    }

    _cleanupTempFiles() {
        for (const f of [this._initFile, this._stdinFile, this._stdoutFile, this._stderrFile]) {
            if (f) { try { fs.unlinkSync(f); } catch (_) { } }
        }
        this._initFile = null;
        this._stdinFile = null;
        this._stdoutFile = null;
        this._stderrFile = null;
    }
}

/** 'vector' or 'array' for rows of single values that memory may be read for, else null. */
function tableKind(tree) {
    if (tree?.k !== 'seq' || !['vector', 'array'].includes(tree.t) || !tree.items.length) return null;
    const plain = tree.items.every(row => row?.k === 'seq' && row.t === tree.t && row.items.every(v => typeof v === 'string'));
    return plain ? tree.t : null;
}

const isCut = (node) => !!node && typeof node === 'object' && (node.more
    || (node.items || node.entries || node.fields || []).some(child => (Array.isArray(child) ? child.some(isCut) : isCut(child))));

/** Error carrying the raw MI message + failing command for precise UI feedback. */
class MiError extends Error {
    constructor(msg, cmd, results) {
        super(msg || 'GDB MI error');
        this.name = 'MiError';
        this.cmd = cmd;
        this.results = results;
    }
}

/**
 * Quote an MI argument. MI uses c-string quoting; wrap in double quotes and
 * escape backslashes + quotes so paths with spaces and expressions with quotes
 * (e.g. m["a"]) survive intact.
 */
const MAX_LISTED_FRAMES = 200;
const MAX_COUNTED_FRAMES = 2001;

function quote(s) {
    return '"' + String(s)
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .replace(/\0/g, '\\0')
        .replace(/\r/g, '\\r')
        .replace(/\n/g, '\\n') + '"';
}

/** MI expressions are user-entered, but must remain one command line. */
function requireExpression(value, label) {
    const text = String(value ?? '');
    if (!text.trim() || /[\0\r\n]/.test(text)) throw new Error(`Invalid ${label}`);
    return text;
}

/** Expressions and conditions use the same MI c-string representation. */
function quoteExpression(value) {
    return quote(requireExpression(value, 'expression'));
}

/** Breakpoint locations are numeric MI arguments, never arbitrary text. */
function breakpointId(value) {
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid breakpoint ID');
    return String(id);
}

function threadId(value) {
    const id = String(value);
    if (!/^\d+$/.test(id)) throw new Error('Invalid thread ID');
    return id;
}

function assertLine(value) {
    if (!Number.isSafeInteger(value) || value < 1) throw new Error('Invalid source line');
}

function assertSourcePath(value) {
    if (typeof value !== 'string' || !value || !path.isAbsolute(value) || /[\0\r\n]/.test(value)) {
        throw new Error('Invalid source path');
    }
}

/** GDB varobj names are generated identifiers, with dots for child objects. */
function variableName(value) {
    const name = String(value ?? '');
    if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name)) throw new Error('Invalid variable name');
    return name;
}

/**
 * Paths used in `-exec-arguments` are parsed again by the inferior shell.
 * GDB's MI quoting is not a shell-quoting layer, and the shell expands `$`,
 * backticks, `%VAR%` and delayed-expansion `!VAR!` even inside double quotes.
 * Reject those ambiguous paths instead of turning an input filename into a
 * second command language. Ordinary spaces and Windows backslashes continue
 * through the existing MI quoting path.
 */
function quoteShellPath(value) {
    const text = String(value ?? '');
    if (!text || /[\0\r\n$`%!\"]/.test(text)) throw new Error('Invalid debugger redirection path');
    return quote(text);
}

/** GDB accepts forward slashes on Windows; use them to dodge backslash escaping. */
function toPosix(p) {
    return String(p).replace(/\\/g, '/');
}

module.exports = { GdbSession, MiError };
