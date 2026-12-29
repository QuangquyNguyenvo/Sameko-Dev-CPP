/**
 * Sameko Dev C++ IDE - stopping a test run.
 *
 * Every program, checker and interactor started for a run is listed under the run's id, so Stop
 * kills exactly those processes. A stopped id stays stopped: whatever the run would start next
 * (the brute force after the generator) is refused in batch-tester.js, checker.js and
 * interactor.js, which ask again after every await.
 * @module app/services/competitive/test-runs
 */

'use strict';

const { killProcessTree } = require('../../shared/platform');

const RUN_ID = /^[\w-]{1,64}$/;
const STOPPED_KEPT = 64;      // ids remembered as stopped
const STOP_GRACE_MS = 300;    // a killed program whose pipes another process holds is not waited for longer

const stopped = new Set();
const live = new Map();       // id -> Set<{child, onStop}>
const running = new Set();    // the same entries, and those of runs without an id

/** @returns {string} the id, or '' when it is not a valid one */
function validRunId(runId) {
    return typeof runId === 'string' && RUN_ID.test(runId) ? runId : '';
}

/**
 * @param {unknown} runId - anything but a valid id gives a run that cannot be stopped
 * @returns {{id: string, stopped: boolean, watch: (child: object, onStop: Function) => Function}}
 *   watch lists a process until the function it returns is called
 */
function openRun(runId) {
    const id = validRunId(runId);
    return {
        id,
        get stopped() { return id !== '' && stopped.has(id); },
        watch(child, onStop) {
            const entry = { child, onStop };
            running.add(entry);
            if (!id) return () => running.delete(entry);
            if (!live.has(id)) live.set(id, new Set());
            const entries = live.get(id);
            entries.add(entry);
            return () => {
                running.delete(entry);
                entries.delete(entry);
                if (!entries.size && live.get(id) === entries) live.delete(id);
            };
        },
    };
}

/** Kills every process of a run and lets it start nothing more. */
function stopTestRun(runId) {
    const id = validRunId(runId);
    if (!id) return false;
    stopped.delete(id);   // the newest again
    stopped.add(id);
    while (stopped.size > STOPPED_KEPT) stopped.delete(stopped.values().next().value);
    for (const { child, onStop } of [...(live.get(id) || [])]) {
        killProcessTree(child);
        onStop();
    }
    return true;
}

/** The app closes: no program, checker or interactor outlives it (or keeps it from ending). */
function stopAllTestRuns() {
    for (const { child, onStop } of [...running]) {
        killProcessTree(child);
        onStop();
    }
}

/** What runTest resolves with for a test that was stopped. */
function stoppedResult(executionTime = 0) {
    return { status: 'STOPPED', output: '', error: '', details: 'Stopped', executionTime, peakMemoryKB: 0 };
}

module.exports = { openRun, stopTestRun, stopAllTestRuns, stoppedResult, validRunId, STOP_GRACE_MS };
