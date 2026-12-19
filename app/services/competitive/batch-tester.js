/**
 * Sameko Dev C++ IDE - Batch Tester
 * Run test cases against compiled executables
 * @module app/services/competitive/batch-tester
 */

'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn, exec } = require('child_process');
const { getCompilerEnv } = require('../compiler/toolchain/detector');
const { normalizeOutput, compareOutputs } = require('../../shared/judge');
const { runChecker } = require('./checker');
const { openRun, stoppedResult, STOP_GRACE_MS } = require('./test-runs');
const { getStore, readHead } = require('./test-output-store');
const { describeExit, describeStartError, startErrorCode } = require('../../shared/exit-codes');
const { wasBuiltThisSession } = require('../compiler/executor');
const { blockedStartMessage, IS_WIN, IS_LINUX, readProcMemoryKB, killProcessTree, appTempDir, ensurePrivateDir } = require('../../shared/platform');
const { normalizeFileIO } = require('./test-files');
const { ensureLauncher, getLauncherIfReady, launcherEnv, newStatsFile, readStats } = require('../compiler/run/run-launcher');
const languages = require('../compiler/toolchain/languages');

const MAX_EXPECTED_BYTES = 64 * 1024 * 1024;   // an expected output file compared as text
const MAX_STDERR_CHARS = 1024 * 1024;
// Cap what is kept: a runaway print loop inside the time limit would
// otherwise build a string of hundreds of MB and ship it to the renderer.
const MAX_CAPTURE_CHARS = 16 * 1024 * 1024;

/**
 * Expected files are compared as text, up to four tests at once: together they hold at most
 * `total` bytes, and a text larger than that waits until it is alone.
 */
function createTextBudget(total) {
    let used = 0;
    const waiting = [];
    const admit = () => {
        while (waiting.length && (used === 0 || used + waiting[0].bytes <= total)) {
            const { bytes, resolve } = waiting.shift();
            used += bytes;
            resolve(() => { used -= bytes; admit(); });
        }
    };
    return (bytes) => new Promise((resolve) => {
        waiting.push({ bytes, resolve });
        admit();
    });
}
const takeTextBudget = createTextBudget(96 * 1024 * 1024);

/**
 * Run a single test case
 * 
 * @param {Object} options
 * @param {string} options.exePath - Path to executable
 * @param {string} options.input - Test input
 * @param {string} [options.expectedOutput] - Expected output for comparison
 * @param {number} [options.timeLimit=3000] - Time limit in ms
 * @param {number} [options.memoryLimit] - Memory limit in MB (peak commit, as judges count it); none if 0
 * @param {string} [options.compare] - how output is judged ('tokens' by default, see app/shared/judge.js)
 * @param {string} [options.checker] - a compiled testlib checker that judges the output instead
 *   (competitive/checker.js); it also judges a test without an expected output
 * @param {string} [options.cwd] - Working directory
 * @param {string[]} [options.args] - command-line arguments for the program (a stress-test
 *   generator's seed): plain words only, anything else is dropped
 * @param {string} [options.inputPath] - the test's input is this file (a large test kept on disk)
 * @param {string} [options.expectedPath] - the expected output is this file
 * @param {{input?: string, output?: string}} [options.fileIO] - a problem judged through files:
 *   the program runs in a private folder holding the input file, and the output file is judged
 * @param {string} [options.interactor] - a compiled testlib interactor that plays and judges
 * @param {string} [options.runId] - the run this test belongs to, for stopTestRun (test-runs.js);
 *   a stopped test has status 'STOPPED'
 * @param {boolean} [options.store] - large output stays on disk, see test-output-store.js
 * @returns {Promise<import('../../shared/types').BatchTestResult>}
 */
async function runTest(options) {
    const run = openRun(options.runId);
    try {
        const finished = await judgeTest(options, run);
        if (run.stopped) return stoppedResult(finished.executionTime);
        // A warm-up result is intentionally not used by the renderer.
        if (options.outputMode === 'discard' && typeof finished.output === 'string') {
            const { output, ...withoutOutput } = finished;
            return withoutOutput;
        }
        if (options.store !== true || finished.status === 'STOPPED') return finished;
        const packed = await getStore().pack(finished, run.id);
        return run.stopped ? stoppedResult(finished.executionTime) : packed;
    } catch (err) {
        if (run.stopped) return stoppedResult();
        throw err;
    }
}

async function judgeTest({ exePath, input, expectedOutput, timeLimit = 3000, memoryLimit = 0, compare, checker = '', cwd, args = [], debug = false, testMeta = null, profiling = false, inputPath = '', expectedPath = '', fileIO = null, interactor = '', store = false }, run) {
    memoryLimit = Number.isFinite(+memoryLimit) && +memoryLimit > 0 ? Math.round(+memoryLimit) : 0;
    const programArgs = programArguments(args);
    // Linux judges memory and gives Large Stack only through the launcher: wait for its first build.
    if (IS_LINUX) await ensureLauncher();
    if (run.stopped) return stoppedResult();

    // A test kept on disk: its file may have been moved since it was imported.
    const missing = missingTestFile(inputPath, expectedPath);
    if (missing) return missing;
    let expectedPreview;
    if (expectedPath && !store) {
        expectedPreview = await readHead(expectedPath).catch(() => undefined);
        if (run.stopped) return stoppedResult();
    }
    if (interactor) {
        const { runInteractive } = require('./interactor');
        const played = await runInteractive({ exePath, interactor, input, inputPath, expectedOutput, expectedPath, timeLimit, memoryLimit, run });
        return expectedPreview === undefined ? played : { ...played, expectedPreview };
    }

    // Judged through files: a folder of its own per run, so tests running side by side and the
    // user's own BAI.INP next to the source are never touched.
    const io = normalizeFileIO(fileIO);
    let ioDir = null;
    try {
        if (io) {
            ioDir = await createFileIODir(profiling, cwd);
            cwd = ioDir;
            await writeFileIOInput(io, ioDir, input, inputPath, run);
        }
        if (run.stopped) return stoppedResult();
        return await executeTest({ exePath, input, expectedOutput, timeLimit, memoryLimit, compare, checker, cwd, programArgs, debug, testMeta, profiling, inputPath, expectedPath, io, ioDir, expectedPreview, run });
    } finally {
        await cleanupFileIO(ioDir, profiling);
    }
}

/** The result for a test whose input or expected file is gone, or null when both are there. */
function missingTestFile(inputPath, expectedPath) {
    for (const file of [inputPath, expectedPath]) {
        if (file && !fs.existsSync(file)) {
            return { status: 'RE', error: 'Test file not found', details: `Test file not found: ${file}`, executionTime: 0 };
        }
    }
    return null;
}

/** The folder a file-based test runs in: a profiling run's own cwd, or a new private one. */
async function createFileIODir(profiling, cwd) {
    if (profiling && cwd) return cwd;
    const root = appTempDir('cpp-ide-fileio');
    ensurePrivateDir(root);
    return fs.promises.mkdtemp(path.join(root, 'run-'));
}

/** Puts the test's input in the file the program reads. */
async function writeFileIOInput(io, ioDir, input, inputPath, run) {
    if (io.input && !run.stopped) {
        const target = path.join(ioDir, io.input);
        if (inputPath) await fs.promises.copyFile(inputPath, target);
        else await fs.promises.writeFile(target, input || '');
    }
}

function cleanupFileIO(ioDir, profiling) {
    // A profiling run's folder belongs to its caller, which reads gmon.out from it.
    // Retried: Windows may take a moment to let go of a killed program's folder.
    if (ioDir && !profiling) return fs.promises.rm(ioDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => { });
}

/**
 * Runs the program on one test and judges it.
 * @param {Object} ctx - judgeTest's options after defaults, plus programArgs, io, ioDir,
 *   expectedPreview and run
 */
function executeTest(ctx) {
    return new Promise((resolve, reject) => runTestProcess(ctx, resolve, reject));
}

function runTestProcess(ctx, resolve, reject) {
    const { exePath, input, timeLimit, memoryLimit, cwd, profiling, inputPath, run } = ctx;
    if (!exePath || !fs.existsSync(exePath)) {
        resolve(missingExecutableResult(exePath));
        return;
    }

    const debugInfo = createDebugInfo(ctx);

    // Python/Java/Node: the interpreter and its arguments (languages.js); C++: the exe itself.
    let command;
    try {
        command = languages.runCommand(exePath, { memoryLimit });
    } catch (err) {
        resolve({ status: 'RE', error: err.message, details: err.message, executionTime: 0 });
        return;
    }
    const runEnv = { ...getCompilerEnv(), ...command.env };
    // The profile reader expects gmon.out in this run's private working directory.
    if (profiling) delete runEnv.GMON_OUT_PREFIX;

    const workingDir = cwd || path.dirname(exePath);
    const started = spawnTest(ctx, command, runEnv, workingDir);
    if (started.result) {
        resolve(started.result);
        return;
    }
    const { testProcess, launcher } = started;

    // Everything the running test changes; settleTest reads it once the program is done.
    const state = {
        testProcess,
        launcher,
        statsFile: started.statsFile,
        debugInfo,
        output: '',
        errorOutput: '',
        outputTruncated: false,
        killed: false,
        peakMemoryKB: 0,
        memoryPollInterval: null,
        settled: false,
        exitGrace: null,
        forceFinish: null,
        unwatch: null,
        timeout: null,
        inputStream: null,
        startTime: undefined,
    };

    const pid = testProcess.pid;
    debugInfo.pid = pid || null;
    startMemoryPolling(state, pid);

    // 'close' waits until every copy of the output pipe is closed, so a process
    // the program started (system(), a forgotten child) could hold the test
    // open long past its limit, or forever. The whole tree is killed on
    // timeout, and the result no longer waits for the pipe once the program
    // itself has exited.
    const settle = (code, signal) => settleTest(ctx, state, code, signal, resolve, reject);
    const forceFinishAfter = (ms) => {
        state.forceFinish = setTimeout(() => settle(testProcess.exitCode, testProcess.signalCode || 'SIGKILL'), ms);
    };
    state.unwatch = run.watch(testProcess, () => {
        clearTimeout(state.forceFinish);
        forceFinishAfter(STOP_GRACE_MS);
    });
    // The launcher stops the program at the limit itself, counted from the program's start;
    // this timer is then only a backstop for a launcher that hangs.
    state.timeout = setTimeout(() => {
        state.killed = true;
        debugInfo.timeoutKilled = true;
        killProcessTree(testProcess);
        forceFinishAfter(1000);
    }, launcher ? timeLimit + 3000 : timeLimit);

    // Send input and start timing
    state.inputStream = sendInput(testProcess, input, inputPath);
    state.startTime = Date.now();

    captureOutput(state);

    testProcess.on('exit', (code, signal) => {
        if (state.settled) return;
        // Output still in the pipe arrives before 'close'; a process left
        // running may keep the pipe open, so stop waiting after a moment.
        state.exitGrace = setTimeout(() => settle(code, signal), 500);
    });

    testProcess.on('close', (code, signal) => settle(code, signal));

    testProcess.on('error', (err) => settleSpawnError(ctx, state, err, resolve));
}

function missingExecutableResult(exePath) {
    // Built a moment ago and gone now: an antivirus quarantined it (executor.js).
    const gone = wasBuiltThisSession(exePath);
    return {
        status: gone ? 'RE' : 'CE',
        error: 'Executable not found',
        details: gone
            ? `The program built a moment ago is gone: an antivirus most likely quarantined it. Add this folder to its exclusions: ${path.dirname(exePath)}`
            : 'Executable not found',
        executionTime: 0
    };
}

function createDebugInfo({ debug, testMeta, input, expectedOutput }) {
    return {
        enabled: !!debug,
        testMeta,
        pid: null,
        exitCode: null,
        signal: null,
        timeoutKilled: false,
        inputHash: debug ? hashText(input || '') : null,
        expectedHash: debug && expectedOutput !== undefined && expectedOutput !== null ? hashText(expectedOutput) : null,
        actualHash: null,
        expectedNormHash: null,
        actualNormHash: null,
        hadStderr: false,
        stderrPreview: '',
    };
}

/**
 * Starts the test's process.
 * @returns {{testProcess: import('child_process').ChildProcess, launcher: string|null, statsFile: string|null}
 *   | {result: Object}} the process, or the result of a test Windows refused to start
 */
function spawnTest({ exePath, timeLimit, memoryLimit, programArgs }, command, runEnv, workingDir) {
    // Create test process. On Windows it goes through the native launcher,
    // which measures the program's own wall time and peak memory exactly.
    // POSIX: its own process group, so a timeout can stop whatever it started.
    const launcher = getLauncherIfReady();
    const statsFile = launcher ? newStatsFile() : null;
    try {
        const testProcess = launcher
            ? spawn(launcher, [statsFile, command.file, String(Math.round(timeLimit)), String(memoryLimit), ...command.args, ...programArgs], { cwd: workingDir, env: { ...runEnv, ...launcherEnv() }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: !IS_WIN })
            : spawn(command.file, [...command.args, ...programArgs], { cwd: workingDir, env: runEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: !IS_WIN });
        return { testProcess, launcher, statsFile };
    } catch (err) {
        // Windows refused to create the process; Node throws ("spawn UNKNOWN") rather than
        // emitting 'error', which used to reject the whole Run All Tests.
        readStats(statsFile);
        const blocked = err && ['UNKNOWN', 'EACCES', 'EPERM'].includes(err.code);
        return {
            result: {
                status: 'RE',
                error: err && err.message,
                executionTime: 0,
                details: blocked
                    ? blockedStartMessage(path.dirname(launcher || exePath))
                    : `Could not start the program: ${err && err.message}`
            }
        };
    }
}

/** The peak memory in KB from one `tasklist /FO CSV` line, or 0 when it has none. */
function tasklistMemoryKB(stdout) {
    const match = stdout.match(/"([0-9][0-9.,\s]*)\s*K"/i);
    return match ? parseInt(match[1].replace(/[,.\s]/g, ''), 10) : 0;
}

function startMemoryPolling(state, pid) {
    const { testProcess, launcher } = state;
    // Memory polling. Windows: tasklist (instantaneous, keep running max).
    // Linux: /proc/<pid>/status VmHWM = kernel-tracked peak.
    const pollMemory = () => {
        if (!testProcess || !pid) return;
        if (IS_WIN) {
            exec(`tasklist /FI "PID eq ${pid}" /FO CSV /NH`, (err, stdout) => {
                const memKB = !err && stdout ? tasklistMemoryKB(stdout) : 0;
                if (memKB > state.peakMemoryKB) state.peakMemoryKB = memKB;
            });
        } else {
            const memKB = readProcMemoryKB(pid);
            if (memKB > state.peakMemoryKB) state.peakMemoryKB = memKB;
        }
    };

    // Windows samples by spawning `tasklist` (~150 ms). Sampling at t=0 made
    // every test pay for a process that finished long after a typical
    // test did, so the first sample waits for the interval. Linux reads
    // /proc (cheap, and VmHWM is the true peak), so it samples at once.
    if (pid && IS_LINUX) pollMemory();
    if (pid && !launcher && (IS_WIN || IS_LINUX)) {
        state.memoryPollInterval = setInterval(pollMemory, IS_WIN ? 500 : 100);
    }
}

/** Writes the test's input to the program; returns the file stream feeding it, if any. */
function sendInput(testProcess, input, inputPath) {
    // A program that exits without reading its input closes the pipe; the
    // resulting EPIPE must not surface as an uncaught exception.
    testProcess.stdin.on('error', () => { });
    let inputStream = null;
    if (inputPath) {
        inputStream = fs.createReadStream(inputPath);
        inputStream.on('error', () => { try { testProcess.stdin.end(); } catch (_) { } });
        inputStream.pipe(testProcess.stdin);
    } else {
        if (input) {
            testProcess.stdin.write(input);
        }
        testProcess.stdin.end();
    }
    return inputStream;
}

function captureOutput(state) {
    const { testProcess } = state;
    // Decoded as a stream: a character split between two chunks (😀 is four
    // bytes) must not turn into two replacement characters and a false WA.
    testProcess.stdout.setEncoding('utf8');
    testProcess.stderr.setEncoding('utf8');
    testProcess.stdout.on('data', (data) => {
        if (state.output.length < MAX_CAPTURE_CHARS) state.output += data;
        else state.outputTruncated = true;
    });

    testProcess.stderr.on('data', (data) => {
        if (state.errorOutput.length < MAX_STDERR_CHARS) state.errorOutput += data;
    });
}

/** Stops the timers, the memory poll and the input stream of a test that is done. */
function clearRunTimers(state) {
    state.unwatch();
    clearTimeout(state.timeout);
    if (state.exitGrace) clearTimeout(state.exitGrace);
    if (state.forceFinish) clearTimeout(state.forceFinish);
    if (state.memoryPollInterval) clearInterval(state.memoryPollInterval);
    if (state.inputStream) state.inputStream.destroy();
}

function settleTest(ctx, state, code, signal, resolve, reject) {
    if (state.settled) return;
    state.settled = true;
    clearRunTimers(state);
    const { testProcess, debugInfo } = state;
    const { run, memoryLimit } = ctx;
    // Release pipes another process may still hold, and stop that process
    // (POSIX: the group; the program itself has already exited).
    try { testProcess.stdout.destroy(); } catch (_) { }
    try { testProcess.stderr.destroy(); } catch (_) { }
    if (!IS_WIN) killProcessTree(testProcess);

    const stats = readStats(state.statsFile); // also removes the file
    if (run.stopped) { resolve(stoppedResult(Date.now() - state.startTime)); return; }
    // startError: the launcher could not start the program at all (antivirus, policy…).
    const startError = stats && Number.isFinite(stats.startError) ? stats.startError : null;
    const timed = stats && Number.isFinite(stats.wallMs) ? stats : null;
    const executionTime = timed ? Math.round(timed.wallMs) : Date.now() - state.startTime;
    if (timed) state.peakMemoryKB = timed.peakKB;
    if (timed && timed.timedOut) { state.killed = true; debugInfo.timeoutKilled = true; }
    const outputFileMissing = readOutputFile(ctx, state);
    // Over the limit: the job refused an allocation (the program then crashes or exits
    // with bad_alloc), or it stayed under the job's cap but peaked past the limit.
    const overMemory = memoryLimit > 0 && ((timed && timed.memLimitHit) || state.peakMemoryKB > memoryLimit * 1024);

    debugInfo.exitCode = code;
    debugInfo.signal = signal || null;
    if (debugInfo.enabled) debugInfo.actualHash = hashText(state.output || '');

    const judging = { output: state.output, compare: ctx.compare, io: ctx.io, outputFileMissing, debugInfo };
    const verdict = decideVerdict(ctx, state, { code, signal, startError, overMemory }, judging);

    const response = {
        status: verdict.status,
        output: state.output,
        error: state.errorOutput,
        executionTime,
        peakMemoryKB: state.peakMemoryKB,
        details: verdict.details,
        exitCode: code,
        crash: verdict.crash,
        expectedPreview: ctx.expectedPreview,
        startErrorMessage: startError !== null ? describeStartError(startError) : undefined
    };

    const finish = () => {
        if (run.stopped) { resolve(stoppedResult(executionTime)); return; }
        if (debugInfo.enabled) {
            response.debug = {
                ...debugInfo,
                status: response.status,
                executionTime,
                peakMemoryKB: state.peakMemoryKB,
            };
        }
        resolve(response);
    };
    if (verdict.useFile) {
        judgeFile(verdict, ctx.expectedPath, run, judging).then(() => {
            response.status = verdict.status;
            response.details = verdict.details;
            finish();
        }).catch(reject);
        return;
    }
    if (!verdict.useChecker) { finish(); return; }
    const { checker, input, inputPath, expectedOutput, expectedPath } = ctx;
    runChecker({ checkerPath: checker, input: input || '', inputPath, output: state.output, answer: String(expectedOutput ?? ''), answerPath: expectedPath, run })
        .then((judged) => {
            applyCheckerVerdict(response, judged);
            finish();
        }).catch(reject);
}

function settleSpawnError(ctx, state, err, resolve) {
    if (state.settled) return;
    state.settled = true;
    clearRunTimers(state);
    readStats(state.statsFile);
    if (ctx.run.stopped) { resolve(stoppedResult()); return; }

    const response = { status: 'RE', error: err.message, executionTime: 0 };
    // "spawn UNKNOWN": Windows or an antivirus refused to start the file (launcher or program).
    if (err && ['UNKNOWN', 'EACCES', 'EPERM'].includes(err.code)) {
        response.details = blockedStartMessage(path.dirname(state.launcher || ctx.exePath));
    }
    if (state.debugInfo.enabled) {
        response.debug = {
            ...state.debugInfo,
            status: 'RE',
            spawnError: err.message,
        };
    }
    resolve(response);
}

/**
 * Reads a file-based problem's output file into state.output.
 * @returns {boolean} the file is missing and the program printed nothing either
 */
function readOutputFile({ io, ioDir }, state) {
    // The answer of a file-based problem is its output file. A program that printed to
    // stdout instead (the freopen is under #ifdef) is judged on what it printed.
    let outputFileMissing = false;
    if (io && io.output) {
        const file = path.join(ioDir, io.output);
        try {
            if (fs.statSync(file).size > MAX_CAPTURE_CHARS) state.outputTruncated = true;
            else state.output = fs.readFileSync(file, 'utf8');
        } catch (_) {
            outputFileMissing = !state.output;
        }
    }
    return outputFileMissing;
}

/**
 * Determine status. A clean run is judged here when the expected text is in memory; otherwise
 * useChecker or useFile says what judges it next.
 * @returns {{status: string, details: string, crash: Object|null, useChecker: boolean, useFile: boolean}}
 */
function decideVerdict({ exePath, memoryLimit, checker, expectedOutput, expectedPath }, state, { code, signal, startError, overMemory }, judging) {
    const verdict = {
        status: 'AC',
        details: '',
        crash: null,
        useChecker: false,   // the program ran cleanly: the checker decides
        useFile: false,      // the same, and the expected output is still on disk
    };
    const toJudge = !!expectedPath || (expectedOutput !== undefined && expectedOutput !== null);

    if (startError !== null) {
        verdict.status = 'RE';
        verdict.details = `${describeStartError(startError)} (${startErrorCode(startError)}; build folder: ${path.dirname(exePath)})`;
    } else if (state.killed) {
        verdict.status = 'TLE';
        verdict.details = 'Time limit exceeded';
    } else if (overMemory) {
        verdict.status = 'MLE';
        verdict.details = `Memory limit exceeded (${memoryLimit} MB)`;
    } else if (state.outputTruncated) {
        verdict.status = 'RE';
        verdict.details = 'Output limit exceeded (more than 16 MB printed)';
    } else if (code !== 0) {
        verdict.status = 'RE';
        verdict.crash = describeCrash(state, code, signal, verdict);
    } else if (checker && toJudge) {
        verdict.useChecker = true;
    } else if (expectedPath) {
        verdict.useFile = true;
    } else if (toJudge) {
        judgeText(verdict, String(expectedOutput), judging);
    }
    return verdict;
}

/** Sets the details of a run that exited with an error; returns what the exit code means. */
function describeCrash({ errorOutput, debugInfo }, code, signal, verdict) {
    // 3221225725 tells a student nothing; "Stack overflow, 0xC00000FD" and what
    // usually causes it does (app/shared/exit-codes.js).
    const crash = describeExit(code, signal);
    const reason = crash
        ? `${crash.name}, ${crash.hex}`
        : signal ? `signal: ${signal}` : `exit code: ${code}`;
    const errPreview = truncate(normalizeOutput(errorOutput || ''), 160);
    debugInfo.hadStderr = !!(errorOutput && errorOutput.length > 0);
    debugInfo.stderrPreview = errPreview;
    verdict.details = `Runtime error (${reason})${crash && crash.hint ? `\n${crash.hint}` : ''}${errPreview ? `\nStderr: ${errPreview}` : ''}`;
    return crash;
}

/** Judges the output against an expected text, setting verdict.status and verdict.details. */
function judgeText(verdict, expectedText, { output, compare, io, outputFileMissing, debugInfo }) {
    const hasExpected = expectedText.trim().length > 0;

    // A blank expected output means run-only: nothing to judge. It used to
    // count as AC, so a test with only an input showed a green AC and could mark
    // a contest problem solved; RAN says it ran cleanly and was not judged.
    if (!hasExpected) {
        verdict.status = 'RAN';
        verdict.details = 'No expected output to compare with';
        return;
    }
    // Compare output using shared judge rules
    const compared = compareOutputs(output, expectedText, compare);
    // Debug is opt-in and logged only for a failed test, so an AC never
    // normalizes its whole output just to hash it.
    if (debugInfo.enabled && !compared.matched) {
        debugInfo.expectedNormHash = hashText(compared.expectedNorm);
        debugInfo.actualNormHash = hashText(compared.actualNorm);
    }

    if (!compared.matched) {
        verdict.status = 'WA';
        verdict.details = outputFileMissing
            ? `The program did not create ${io.output}`
            : `Expected: ${preview(expectedText, 100)}\nGot: ${preview(output, 100)}`;
    }
}

/** Compares with the expected file, one that fits in memory next to the other tests'. */
async function judgeFile(verdict, expectedPath, run, judging) {
    const { output, debugInfo } = judging;
    let release;
    try {
        const info = await fs.promises.stat(expectedPath);
        if (!info.isFile()) throw new Error('Expected a regular file');
        const { size } = info;
        if (size > MAX_EXPECTED_BYTES) {
            verdict.status = 'FAIL';
            verdict.details = `Expected output file is too large to compare (${Math.ceil(size / 1024 / 1024)} MB, the limit is ${MAX_EXPECTED_BYTES / 1024 / 1024} MB)`;
            return;
        }
        release = await takeTextBudget(size + 1 + output.length);
        if (run.stopped) return;
        const expectedText = await readExpectedFile(expectedPath, size, run);
        if (expectedText === null) {
            verdict.status = 'FAIL';
            verdict.details = 'Expected output file changed during the test';
            return;
        }
        if (run.stopped) return;
        if (debugInfo.enabled) debugInfo.expectedHash = hashText(expectedText);
        judgeText(verdict, expectedText, judging);
    } catch (err) {
        verdict.status = 'RE';
        verdict.details = err.code === 'ENOENT'
            ? 'Test file not found: ' + expectedPath
            : 'Cannot read this file: ' + expectedPath;
    } finally {
        release?.();
    }
}

/**
 * Reads the expected file whose size was admitted to the text budget.
 * @returns {Promise<string|null|undefined>} its text; null if its size changed; undefined if the
 *   run was stopped meanwhile
 */
async function readExpectedFile(expectedPath, size, run) {
    // Read at most the admitted size, plus one byte to detect growth.
    const file = await fs.promises.open(expectedPath, 'r');
    try {
        const buffer = Buffer.allocUnsafe(size + 1);
        let length = 0;
        while (length < buffer.length && !run.stopped) {
            const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
            if (!bytesRead) break;
            length += bytesRead;
        }
        if (run.stopped) return undefined;
        if (length !== size) return null;
        return buffer.toString('utf8', 0, length);
    } finally {
        await file.close();
    }
}

/** Puts a testlib checker's verdict on the response. */
function applyCheckerVerdict(response, judged) {
    // The checker's own line ("wrong answer 1st numbers differ - expected: '3',
    // found: '4'") is the detail shown in TESTS, so it is kept as written.
    const msg = judged.message.split(/\n/)[0];
    response.checkerMessage = judged.message;
    if (judged.verdict === 'AC') {
        response.status = 'AC';
        response.details = msg;
    } else if (judged.verdict === 'FAIL') {
        response.status = 'FAIL';
        const code = judged.exitCode !== null && judged.exitCode !== undefined ? ` (exit code ${judged.exitCode})` : '';
        response.details = `Checker failed${code}${msg ? `: ${msg}` : ''}`;
    } else if (judged.verdict === 'PC') {
        response.status = 'WA';
        response.details = `Partial points${msg ? `: ${msg}` : ''}`;
    } else {
        response.status = 'WA';
        response.details = msg || 'Wrong answer';
    }
}

/**
 * Run multiple test cases
 * 
 * @param {Object} options
 * @param {string} options.exePath - Path to executable
 * @param {Array<{input: string, expectedOutput: string}>} options.tests - Test cases
 * @param {number} [options.timeLimit=3000] - Time limit per test
 * @param {string} [options.cwd] - Working directory
 * @param {Function} [options.onProgress] - Progress callback
 * @returns {Promise<import('../../shared/types').BatchTestResult[]>}
 */
async function runBatchTests({ exePath, tests, timeLimit = 3000, cwd, onProgress, debug = false }) {
    const results = [];

    for (let i = 0; i < tests.length; i++) {
        const test = tests[i];

        if (onProgress) {
            onProgress({ current: i + 1, total: tests.length, testId: test.id || i });
        }

        const result = await runTest({
            exePath,
            input: test.input,
            expectedOutput: test.expectedOutput,
            timeLimit,
            cwd,
            debug,
            testMeta: { index: i, id: test.id || String(i) },
        });

        results.push({
            testId: test.id || String(i),
            ...result
        });
    }

    return results;
}

/**
 * The arguments a test may pass to the program: at most 8 plain words (letters, digits, _ . + -),
 * which the Windows launcher can quote without escaping anything.
 * @param {unknown} args
 * @returns {string[]}
 */
function programArguments(args) {
    if (!Array.isArray(args)) return [];
    return args.map(a => String(a)).filter(a => /^[\w.+-]{1,64}$/.test(a)).slice(0, 8);
}

/**
 * Truncate string
 * @param {string} s
 * @param {number} maxLen
 * @returns {string}
 */
/**
 * The start of an output, normalized and cut to maxLen like truncate(normalizeOutput(text)),
 * without normalizing a 16 MB output to show 100 characters of it.
 */
function preview(text, maxLen) {
    const head = String(text ?? '').trimStart();
    const cut = head.slice(0, maxLen * 4);   // room for the \r and trailing spaces normalizing drops
    const norm = normalizeOutput(cut);
    if (norm.length > maxLen || /\S/.test(head.slice(cut.length))) return norm.substring(0, maxLen) + '...';
    return norm;
}

function truncate(s, maxLen) {
    if (s.length <= maxLen) return s;
    return s.substring(0, maxLen) + '...';
}

function hashText(text) {
    return crypto
        .createHash('sha256')
        .update(String(text ?? ''), 'utf8')
        .digest('hex')
        .slice(0, 12);
}

module.exports = {
    runTest,
    runBatchTests,
    createTextBudget,
    programArguments,
    normalizeOutput,
    compareOutputs,
};
