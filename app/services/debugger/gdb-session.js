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
    breakAtMain() { return this.send('-break-insert -t main'); }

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
        assertSourcePath(file);
        assertLine(line);
        await this.send(`-break-insert -t --source ${quote(toPosix(file))} --line ${line}`);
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
