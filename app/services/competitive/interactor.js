/**
 * Sameko Dev C++ IDE - interactive problems judged by a testlib interactor.
 *
 * The solution's stdout goes to the interactor's stdin and back. The interactor runs as
 * `interactor input.txt output.txt answer.txt` and its exit code is the verdict, as on Codeforces.
 * A wrong answer is reported even if the solution then dies on the closed pipe.
 * @module app/services/competitive/interactor
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { getCompilerEnv } = require('../compiler/toolchain/detector');
const languages = require('../compiler/toolchain/languages');
const { getLauncherIfReady, launcherEnv, newStatsFile, readStats } = require('../compiler/run/run-launcher');
const { describeExit, describeStartError } = require('../../shared/exit-codes');
const { IS_WIN, appTempDir, ensurePrivateDir, killProcessTree } = require('../../shared/platform');
const { verdictOf } = require('./checker');
const { openRun, stoppedResult, STOP_GRACE_MS } = require('./test-runs');

const TRANSCRIPT_CHARS = 256 * 1024;
const MESSAGE_CHARS = 2000;
const EXIT_GRACE_MS = 2000;           // a solution still running after the interactor refused it
const JUDGE_GRACE_MS = 10000;         // the interactor, once the solution has ended (a checker gets as long)
const PIPE_LIMIT = 4 * 1024 * 1024;   // what one side may print ahead of the other's reading

/** Turns the two processes' outcome into a verdict. Exported for the unit tests. */
function interactiveVerdict({ timedOut, memoryHit, solutionCode, solutionSignal, interactorCode, interactorKilled, crashedFirst = false }) {
    if (timedOut) return 'TLE';
    if (memoryHit) return 'MLE';
    const crashed = !!solutionSignal || (solutionCode !== 0 && solutionCode !== null);
    if (interactorKilled) return crashed ? 'RE' : 'TLE';
    // It crashed in the middle of the game: the interactor only complains about the missing rest.
    if (crashedFirst) return 'RE';
    const judged = verdictOf(interactorCode);
    if (judged === 'WA' || judged === 'PC') return 'WA';
    if (crashed) return 'RE';
    return judged === 'AC' ? 'AC' : 'FAIL';
}

function appendCapped(current, text) {
    return current.length < TRANSCRIPT_CHARS ? current + text.slice(0, TRANSCRIPT_CHARS - current.length) : current;
}

/**
 * Passes a text stream on to the other program, holding at most about `limit` for it: the source
 * is paused while its reader is behind. Once the reader is gone the rest is read and dropped, so
 * the source still ends.
 * @returns {{release: () => void, flush: () => void}} release: the reader is gone; flush: the
 *   source's program has exited, so the little it left behind is passed on without pausing
 */
function pipeBounded(source, dest, onText, limit = PIPE_LIMIT) {
    let open = true;
    let pausing = true;
    let paused = false;
    const resume = () => {
        if (!paused) return;
        paused = false;
        source.resume();
    };
    const release = () => { open = false; resume(); };
    source.on('data', (text) => {
        if (onText) onText(text);
        if (!open || !dest.writable) return;
        dest.write(text);
        if (pausing && !paused && dest.writableLength > limit) {
            paused = true;
            source.pause();
        }
    });
    source.on('end', () => { try { dest.end(); } catch (_) { } });
    dest.on('drain', resume);
    dest.on('error', release);
    dest.on('close', release);
    return { release, flush: () => { pausing = false; resume(); } };
}

function play({ exePath, interactor, dir, timeLimit, memoryLimit, run }) {
    return new Promise((resolve) => {
        let command;
        try {
            command = languages.runCommand(exePath, { memoryLimit, interactive: true });
        } catch (err) {
            resolve({ status: 'RE', error: err.message, details: err.message, executionTime: 0 });
            return;
        }
        const env = { ...getCompilerEnv(), ...command.env };
        const launcher = getLauncherIfReady();
        const statsFile = launcher ? newStatsFile() : null;
        const options = { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: !IS_WIN };
        let solution;
        let judge;
        try {
            solution = launcher
                ? spawn(launcher, [statsFile, command.file, String(Math.round(timeLimit)), String(memoryLimit), ...command.args], { ...options, env: { ...env, ...launcherEnv() } })
                : spawn(command.file, command.args, { ...options, env });
            judge = spawn(interactor, ['input.txt', 'output.txt', 'answer.txt'], { ...options, env: getCompilerEnv() });
        } catch (err) {
            readStats(statsFile);
            if (solution) killProcessTree(solution);
            resolve({ status: 'RE', error: err.message, details: `Could not start the program: ${err.message}`, executionTime: 0 });
            return;
        }

        const startedAt = Date.now();
        let transcript = '';
        let solutionErr = '';
        let judgeErr = '';
        let solutionExit = null;
        let judgeExit = null;
        let timedOut = false;
        let judgeKilled = false;
        let crashedFirst = false;
        let endedFirst = false;   // its output ended while the interactor was still there
        let stats = null;   // what the launcher measured, once the solution has ended
        let settled = false;
        let graceTimer = null;

        solution.stdout.setEncoding('utf8');
        judge.stdout.setEncoding('utf8');
        solution.stderr.setEncoding('utf8');
        judge.stderr.setEncoding('utf8');
        const record = (text) => { transcript = appendCapped(transcript, text); };
        const toJudge = pipeBounded(solution.stdout, judge.stdin, record);
        const toSolution = pipeBounded(judge.stdout, solution.stdin, record);
        const judgeIsThere = () => judge.exitCode === null && judge.signalCode === null;
        // Linux may tell of the end of the output first, and the interactor be gone before the exit is told.
        solution.stdout.on('end', () => { endedFirst = judgeIsThere(); });
        solution.on('exit', (code, signal) => {
            crashedFirst = (endedFirst || judgeIsThere()) && !!describeExit(code, signal);
            toSolution.release();
            toJudge.flush();
        });
        judge.on('exit', () => { toJudge.release(); toSolution.flush(); });
        solution.stderr.on('data', (text) => { solutionErr = appendCapped(solutionErr, text); });
        judge.stderr.on('data', (text) => { judgeErr = appendCapped(judgeErr, text); });

        const unwatch = [solution, judge].map(child => run.watch(child, () => {
            clearTimeout(graceTimer);
            graceTimer = setTimeout(finish, STOP_GRACE_MS);
        }));

        // The launcher enforces the limit on the program; this also ends two processes that
        // wait for each other, or a run without the launcher.
        const limitTimer = setTimeout(() => {
            timedOut = true;
            killProcessTree(solution);
            killProcessTree(judge);
            graceTimer = setTimeout(finish, 500);
        }, launcher ? timeLimit + 1500 : timeLimit);

        const waitForOther = () => {
            if (solutionExit && judgeExit) { finish(); return; }
            if (graceTimer) return;
            // The interactor accepted: the solution has the rest of its own time limit.
            if (judgeExit && verdictOf(judgeExit.code) === 'AC') return;
            // The limit is the solution's. The interactor may still be checking.
            if (solutionExit) clearTimeout(limitTimer);
            // Over a limit already: the verdict is known, whatever the interactor would say.
            if (solutionExit) stats = readStats(statsFile);   // reading removes the file
            const judging = solutionExit && !(stats && (stats.timedOut || stats.memLimitHit));
            graceTimer = setTimeout(() => {
                if (!judgeExit) { judgeKilled = true; killProcessTree(judge); }
                if (!solutionExit) killProcessTree(solution);
                graceTimer = setTimeout(finish, 300);
            }, judging ? JUDGE_GRACE_MS : EXIT_GRACE_MS);
        };
        solution.on('close', (code, signal) => { solutionExit = { code, signal }; waitForOther(); });
        judge.on('close', (code, signal) => { judgeExit = { code, signal }; waitForOther(); });
        for (const child of [solution, judge]) {
            child.on('error', (err) => {
                solutionErr = appendCapped(solutionErr, `${err.message}\n`);
                if (child === solution) solutionExit = solutionExit || { code: -1, signal: null };
                else judgeExit = judgeExit || { code: 3, signal: null };
                waitForOther();
            });
        }

        function finish() {
            if (settled) return;
            settled = true;
            clearTimeout(limitTimer);
            clearTimeout(graceTimer);
            unwatch.forEach(off => off());
            killProcessTree(solution);
            killProcessTree(judge);
            toJudge.release();
            toSolution.release();
            stats = stats || readStats(statsFile);
            if (run.stopped) { resolve(stoppedResult(Date.now() - startedAt)); return; }
            const timed = stats && Number.isFinite(stats.wallMs) ? stats : null;
            const code = solutionExit ? solutionExit.code : null;
            const signal = solutionExit ? solutionExit.signal : null;
            const executionTime = timed ? Math.round(timed.wallMs) : Date.now() - startedAt;
            const peakMemoryKB = timed ? timed.peakKB : 0;
            const startError = stats && Number.isFinite(stats.startError) ? stats.startError : null;
            const memoryHit = memoryLimit > 0 && ((timed && timed.memLimitHit) || peakMemoryKB > memoryLimit * 1024);
            const status = startError !== null ? 'RE' : interactiveVerdict({
                timedOut: timedOut || !!(timed && timed.timedOut),
                memoryHit,
                solutionCode: code,
                solutionSignal: signal,
                interactorCode: judgeExit ? judgeExit.code : null,
                interactorKilled: judgeKilled || !judgeExit,
                crashedFirst,
            });
            const message = judgeErr.trim().split(/\r?\n/)[0].slice(0, MESSAGE_CHARS);
            const crash = status === 'RE' ? describeExit(code, signal) : null;
            let details = message;
            if (startError !== null) details = describeStartError(startError);
            else if (status === 'TLE') details = 'Time limit exceeded';
            else if (status === 'MLE') details = `Memory limit exceeded (${memoryLimit} MB)`;
            else if (status === 'FAIL') details = `Checker failed${judgeExit && judgeExit.code !== null ? ` (exit code ${judgeExit.code})` : ''}${message ? `: ${message}` : ''}`;
            else if (status === 'RE') {
                const reason = crash ? `${crash.name}, ${crash.hex}` : signal ? `signal: ${signal}` : `exit code: ${code}`;
                details = `Runtime error (${reason})${crash && crash.hint ? `\n${crash.hint}` : ''}`;
            } else if (status === 'WA' && !message) details = 'Wrong answer';
            resolve({
                status, output: transcript, error: solutionErr, executionTime, peakMemoryKB, details,
                exitCode: code, crash, checkerMessage: judgeErr.slice(0, MESSAGE_CHARS),
            });
        }
    });
}

/**
 * @param {{exePath: string, interactor: string, input?: string, inputPath?: string,
 *   expectedOutput?: string, expectedPath?: string, timeLimit: number, memoryLimit: number,
 *   run?: object}} options - run: the test run it belongs to (test-runs.js)
 */
async function runInteractive({ exePath, interactor, input = '', inputPath = '', expectedOutput = '', expectedPath = '', timeLimit = 3000, memoryLimit = 0, run = openRun('') }) {
    if (!exePath || !fs.existsSync(exePath) || !interactor || !fs.existsSync(interactor)) {
        return { status: 'RE', error: 'Executable not found', details: 'Executable not found', executionTime: 0 };
    }
    const root = appTempDir('cpp-ide-interact');
    ensurePrivateDir(root);
    const dir = await fs.promises.mkdtemp(path.join(root, 'run-'));
    try {
        const put = (name, text, file) => file
            ? fs.promises.copyFile(file, path.join(dir, name))
            : fs.promises.writeFile(path.join(dir, name), text ?? '');
        if (!run.stopped) await put('input.txt', input, inputPath);
        if (!run.stopped) await put('answer.txt', expectedOutput, expectedPath);
        if (run.stopped) return stoppedResult();
        return await play({ exePath, interactor, dir, timeLimit, memoryLimit, run });
    } finally {
        await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => { });
    }
}

module.exports = { runInteractive, interactiveVerdict, pipeBounded };
