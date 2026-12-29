#!/usr/bin/env node
'use strict';

/*
 * The total IDE hours tab: summing and formatting sessions (ide-hours-model.js)
 * and the tracker that persists the current session (ide-hours.js).
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const M = require('../../src/renderer/ui/ide-hours-model.js');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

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

/** The time in a saved state, whatever sessions it is in. */
const counted = ({ history, active }) => history.reduce((sum, session) => sum + session.durationMs, active ? active.lastSeenAt - active.startedAt : 0);

const MODEL_SOURCE = fs.readFileSync(path.join(__dirname, '../../src/renderer/ui/ide-hours-model.js'), 'utf8');
const TRACKER_SOURCE = fs.readFileSync(path.join(__dirname, '../../src/renderer/app/ide-hours.js'), 'utf8');

function loadTracker({ stored = null, now = () => 0, readError = false, quiet = false } = {}) {
    const writes = [];
    const syncWrites = [];
    const listeners = {};
    const intervals = new Map();
    let nextInterval = 1;
    let languageListener = null;
    const elements = new Map(['ide-hours-total', 'ide-hours-today', 'ide-hours-streak']
        .map(id => [id, { id, textContent: '' }]));

    const context = vm.createContext({
        console: quiet ? { ...console, warn() { }, error() { }, log() { } } : console,
        Date: class extends Date { static now() { return now(); } },
        Math,
        window: {
            electronAPI: {
                stateRead: name => {
                    assert.equal(name, 'ide-hours');
                    return readError ? Promise.reject(new Error('read failed')) : Promise.resolve(stored);
                },
                stateWrite: (name, data) => {
                    assert.equal(name, 'ide-hours');
                    writes.push(JSON.parse(JSON.stringify(data)));
                    return Promise.resolve({ success: true });
                },
                stateWriteSync: (name, data) => {
                    assert.equal(name, 'ide-hours');
                    syncWrites.push(JSON.parse(JSON.stringify(data)));
                    return true;
                }
            },
            addEventListener: (event, fn) => { listeners[event] = fn; }
        },
        document: { getElementById: id => elements.get(id) || null },
        I18n: {
            t: (text, ...args) => args.length ? text.replace(/\{(\d+)\}/g, (m, i) => args[i] !== undefined ? String(args[i]) : m) : text,
            onChange: fn => { languageListener = fn; }
        },
        setInterval: (fn, ms) => {
            const id = nextInterval++;
            intervals.set(id, { fn, ms });
            return id;
        },
        clearInterval: id => { intervals.delete(id); },
        setTimeout,
        clearTimeout
    });
    vm.runInContext(MODEL_SOURCE, context);
    vm.runInContext(TRACKER_SOURCE, context);
    const IdeHours = vm.runInContext('IdeHours', context);
    return {
        IdeHours,
        elements,
        writes,
        syncWrites,
        intervals,
        listeners,
        heartbeat: () => [...intervals.values()].find(entry => entry.ms === 15000).fn(),
        fire: (event, arg) => listeners[event]?.(arg),
        changeLanguage: () => languageListener?.(),
        text: id => elements.get(id).textContent
    };
}

const session = (startedAt, durationMs, id) => ({ id, startedAt, endedAt: startedAt + durationMs, durationMs });

async function main() {
    await check('units are converted to milliseconds', () => {
        assert.equal(M.UNIT_MS.ms, 1);
        assert.equal(M.UNIT_MS.sec, 1000);
        assert.equal(M.UNIT_MS.min, 60000);
        assert.equal(M.UNIT_MS.hour, 3600000);
        assert.equal(M.toNumber('42'), 42);
        assert.equal(M.toNumber(''), null);
        assert.equal(M.toNumber(NaN), null);
        assert.equal(M.toNumber(Infinity), null);
    });

    await check('sums all sessions and accepts alternative fields and units', () => {
        const raw = {
            history: [
                { id: 'a', startedAt: 0, endedAt: 2 * HOUR },
                { id: 'b', startTime: 1000, endTime: 1000 + 30 * MIN },
                { id: 'c', durationMs: 15 * MIN },
                { id: 'd', durationSec: 120 },
                { id: 'e', durationMin: 5 },
                { id: 'f', duration: '1h 30m' },
                { id: 'g', duration: { value: 2, unit: 'hours' } },
                { id: 'h', duration: 6, durationUnit: 'minutes' },
                { id: 'i', started: 2000, ended: 2000 + 10 * MIN }
            ]
        };
        const summary = M.summarize(raw, 0);
        assert.equal(summary.sessions, 9);
        assert.equal(summary.active, false);
        assert.equal(summary.empty, false);
        assert.equal(summary.historyMs, 2 * HOUR + 30 * MIN + 15 * MIN + 2 * MIN + 5 * MIN + 90 * MIN + 2 * HOUR + 6 * MIN + 10 * MIN);
        assert.equal(summary.totalMs, summary.historyMs);
    });

    await check('drops duplicates, negative deltas and broken records', () => {
        const raw = [
            null, undefined, 'x', 12, [], {},
            { id: 'dup', startedAt: 0, endedAt: HOUR },
            { id: 'dup', startedAt: 0, endedAt: 2 * HOUR },
            { startedAt: 100, endedAt: 100 + MIN },
            { startedAt: 100, endedAt: 100 + MIN },
            { id: 'neg', startedAt: HOUR, endedAt: 0 },
            { id: 'neg2', durationMs: -HOUR },
            { id: 'zero', durationMs: 0 },
            { id: 'nan', durationMs: NaN },
            { id: 'inf', durationMs: Infinity },
            { id: 'badstr', duration: 'soon' },
            { id: 'badunit', duration: { value: 1, unit: 'weeks' } },
            { id: 'badnum', startedAt: 'soon', endedAt: 1000 },
            { id: 'str', durationSec: '120' }
        ];
        const summary = M.summarize(raw, 0);
        assert.equal(summary.sessions, 3);
        assert.equal(summary.historyMs, HOUR + MIN + 2 * MIN);

        const sameLength = M.summarize([
            { id: 'one', durationMs: 30 * MIN },
            { id: 'two', durationMs: 30 * MIN },
            { id: 'one', durationMs: HOUR },
            { durationMs: 10 * MIN },
            { durationMs: 10 * MIN }
        ], 0);
        assert.equal(sameLength.sessions, 3);
        assert.equal(sameLength.historyMs, 2 * 30 * MIN + 10 * MIN);
    });

    await check('counts the active session, skips its duplicate and handles a clock before its start', () => {
        const raw = { history: [session(0, HOUR, 'h1')], active: { id: 'live', startedAt: 10 * HOUR, lastSeenAt: 10 * HOUR } };
        assert.deepEqual(M.summarize(raw, 10 * HOUR + 30 * MIN), {
            totalMs: HOUR + 30 * MIN, historyMs: HOUR, activeMs: 30 * MIN, sessions: 1, active: true, empty: false
        });
        assert.equal(M.summarize(raw, 9 * HOUR).activeMs, 0);
        assert.equal(M.summarize(raw, 9 * HOUR).active, false);
        const dup = { history: [session(0, HOUR, 'same')], active: { id: 'same', startedAt: HOUR, lastSeenAt: HOUR } };
        assert.equal(M.summarize(dup, 5 * HOUR).totalMs, HOUR);
        assert.equal(M.summarize(dup, 5 * HOUR).sessions, 1);
        const noId = { history: [session(0, HOUR)], active: { startedAt: HOUR, lastSeenAt: HOUR } };
        assert.equal(M.summarize(noId, 3 * HOUR).totalMs, 3 * HOUR);
        const noIdDup = { history: [{ startedAt: 0, endedAt: HOUR }], active: { startedAt: 0, lastSeenAt: HOUR } };
        assert.equal(M.summarize(noIdDup, 3 * HOUR).totalMs, HOUR);
        assert.equal(M.summarize(noIdDup, 3 * HOUR).active, false);
    });

    await check('styles use theme tokens only and translations cover the tab', () => {
        const cssPath = path.join(__dirname, '../../src/styles/components/ide-hours.css');
        const css = fs.readFileSync(cssPath, 'utf8');
        assert.equal(/#[0-9a-f]{3,8}\b/i.test(css), false, 'no literal hex colors');
        assert.equal(/\b(?:rgba?|hsla?)\(/i.test(css), false, 'no literal rgb/hsl colors');
        for (const token of ['--text-primary', '--text-secondary', '--accent']) {
            assert.ok(css.includes(`var(${token}`), token);
        }
        for (const file of ['vi.js', 'zh-CN.js']) {
            const locale = fs.readFileSync(path.join(__dirname, '../../src/renderer/locales', file), 'utf8');
            for (const key of ['Time in IDE', 'HOURS', 'Total time spent in the IDE', 'Today', 'Best: {0}', '1 day in a row', '{0} days in a row',
                'Last 7 days', 'Total', 'A usual day: {0}']) {
                assert.ok(locale.includes(`'${key}'`), `${file} ${key}`);
            }
        }
    });

    await check('safe output for empty, zero and invalid values', () => {
        const empty = M.summarize(null, 0);
        assert.deepEqual(empty, { totalMs: 0, historyMs: 0, activeMs: 0, sessions: 0, active: false, empty: true });
        assert.equal(M.formatDuration(0), '0m');
        assert.equal(M.formatDuration(NaN), '—');
        assert.equal(M.formatActive(0), '0s');
        assert.equal(M.formatActive(-MIN), '—');
    });

    await check('formats hours, durations and the live session', () => {
        assert.equal(M.formatDuration(30 * 1000), '<1m');
        assert.equal(M.formatDuration(7 * MIN), '7m');
        assert.equal(M.formatDuration(2 * HOUR), '2h');
        assert.equal(M.formatDuration(2 * HOUR + 7 * MIN), '2h 7m');
        assert.equal(M.formatActive(30 * 1000), '30s');
        assert.equal(M.formatActive(90 * 1000), '1m 30s');
        assert.equal(M.formatActive(2 * HOUR + 15 * MIN), '2h 15m');
    });

    await check('first launch starts tracking and saves the active session', async () => {
        let now = new Date(2026, 0, 5, 9).getTime();
        const t = loadTracker({ now: () => now });
        await t.IdeHours.init();
        assert.equal(t.writes.length, 1);
        assert.equal(t.writes[0].history.length, 0);
        assert.equal(t.writes[0].active.startedAt, now);
        assert.equal(t.writes[0].active.lastSeenAt, now);
        assert.equal(t.text('ide-hours-total'), '0m');
        assert.equal(t.text('ide-hours-today'), '0:00');

        for (const end = now + 2 * HOUR; now < end;) { now += 15000; t.heartbeat(); }
        t.IdeHours.onShown();
        assert.equal(t.text('ide-hours-total'), '2h');
        assert.equal(t.text('ide-hours-today'), '2:00:00');
        assert.equal(t.intervals.size, 2);
        t.IdeHours.onHidden();
        assert.equal(t.intervals.size, 1);

        const heartbeat = [...t.intervals.values()].find(entry => entry.ms === 15000);
        assert.ok(heartbeat);
        now += 1000;
        heartbeat.fn();
        assert.equal(t.writes.at(-1).active.lastSeenAt, now);
    });

    await check('closing finalizes the session and a new launch keeps the history', async () => {
        let now = 5_000_000;
        const t1 = loadTracker({ now: () => now });
        await t1.IdeHours.init();
        for (const end = now + 2 * HOUR; now < end;) { now += 15000; t1.heartbeat(); }
        t1.fire('beforeunload');
        assert.equal(t1.syncWrites.length, 1);
        const saved = t1.syncWrites[0];
        assert.equal(saved.active, null);
        assert.equal(saved.history.length, 1);
        assert.equal(saved.history[0].durationMs, 2 * HOUR);
        assert.equal(saved.history[0].id, t1.writes[0].active.id);

        now += HOUR;
        const t2 = loadTracker({ stored: saved, now: () => now });
        await t2.IdeHours.init();
        assert.equal(t2.writes[0].history.length, 1);
        assert.equal(t2.writes[0].active.startedAt, now);
        assert.equal(t2.text('ide-hours-total'), '2h');

        for (const end = now + 30 * MIN; now < end;) { now += 15000; t2.heartbeat(); }
        t2.IdeHours.render();
        assert.equal(t2.text('ide-hours-total'), '2h 30m');
        t2.changeLanguage();
        assert.equal(t2.text('ide-hours-total'), '2h 30m');
    });

    await check('a crash recovers the previous session up to its last heartbeat, not the idle gap', async () => {
        let now = 10 * HOUR;
        const crashed = { history: [], active: { id: 'old', startedAt: 0, lastSeenAt: HOUR } };
        const t = loadTracker({ stored: crashed, now: () => now });
        await t.IdeHours.init();
        assert.equal(t.writes[0].history.length, 1);
        assert.equal(t.writes[0].history[0].id, 'old');
        assert.equal(t.writes[0].history[0].durationMs, HOUR);
        assert.equal(t.writes[0].history[0].endedAt, HOUR);
        assert.equal(t.writes[0].active.startedAt, 10 * HOUR);
        assert.equal(t.text('ide-hours-total'), '1h');
    });

    await check('time the computer sleeps, or a clock set back, is not counted', async () => {
        let now = new Date(2026, 0, 5, 9).getTime();
        const t = loadTracker({ now: () => now });
        await t.IdeHours.init();
        const work = ms => { for (const end = now + ms; now < end;) { now += 15000; t.heartbeat(); } };
        work(10 * MIN);
        now += 8 * HOUR;
        t.IdeHours.render();
        assert.equal(t.text('ide-hours-today'), '10:00');
        work(5 * MIN);
        assert.equal(counted(t.writes.at(-1)), 15 * MIN);
        now -= 3 * HOUR;
        t.heartbeat();
        work(5 * MIN);
        now += MIN;
        t.heartbeat();
        t.IdeHours.render();
        assert.equal(t.text('ide-hours-today'), '21:00', 'a hidden window beats once a minute');
        now += 8 * HOUR;
        t.fire('beforeunload');
        assert.equal(counted(t.syncWrites[0]), 21 * MIN);
    });

    await check('any order of work and sleep: every hour of every day has the time worked in it', async () => {
        let state = 7;
        const random = n => { state = (state * 48271) % 2147483647; return state % n; };
        for (let order = 0; order < 60; order++) {
            const start = new Date(2026, 0, 5, random(24), random(60)).getTime();
            let now = start;
            const t = loadTracker({ now: () => now });
            await t.IdeHours.init();
            const days = new Map();   // day -> ms worked; the model knows nothing of sessions
            const hours = Array(24).fill(0);
            for (let i = 0; i < 12; i++) {
                if (random(3)) {
                    for (let left = (1 + random(500)) * 15; left > 0; left -= 15) {
                        const at = new Date(now);
                        // A step over the full hour is split there, as the clock on the wall is.
                        const over = Math.max(0, now + 15000 - new Date(now).setMinutes(60, 0, 0));
                        for (const [time, ms] of [[at, 15000 - over], [new Date(now + 15000), over]]) {
                            const day = new Date(time).setHours(0, 0, 0, 0);
                            days.set(day, (days.get(day) || 0) + ms);
                            if (day !== hours.day) { hours.fill(0); hours.day = day; }
                            hours[time.getHours()] += ms;
                        }
                        now += 15000;
                        t.heartbeat();
                    }
                } else {
                    now += (3 + random(1200)) * MIN;
                    t.heartbeat();
                }
            }
            const saved = t.writes.at(-1);
            const stats = M.stats(saved, now, 30);
            for (const { start: day, ms } of stats.days) assert.equal(ms, days.get(day) || 0, `order ${order}`);
            const today = new Date(now).setHours(0, 0, 0, 0);
            assert.deepEqual([...stats.hours], hours.day === today ? [...hours] : Array(24).fill(0), `order ${order}`);
        }
    });

    await check('a sleep past midnight starts a new session, so each day keeps its hours', async () => {
        let now = new Date(2026, 0, 5, 22).getTime();
        const t = loadTracker({ now: () => now });
        await t.IdeHours.init();
        const work = ms => { for (const end = now + ms; now < end;) { now += 15000; t.heartbeat(); } };
        work(HOUR);
        now += 9 * HOUR;
        t.heartbeat();
        work(30 * MIN);
        const saved = t.writes.at(-1);
        assert.equal(saved.history[0].durationMs, HOUR);
        assert.deepEqual(M.stats(saved, now).days.slice(-2).map(day => day.ms), [HOUR, 30 * MIN]);
    });

    await check('days are local, split at midnight and leave out older or undated time', () => {
        const at = (day, hour) => new Date(2026, 0, day, hour).getTime();
        const stats = M.stats({
            history: [session(at(4, 23), 3 * HOUR, 'night'), session(at(1, 9), HOUR, 'old'), session(at(9, 9), 30 * MIN, 'eve'), { id: 'undated', durationMs: 5 * HOUR }],
            active: { id: 'live', startedAt: at(10, 8), lastSeenAt: at(10, 8) }
        }, at(10, 10), 7);
        assert.equal(stats.days[0].start, at(4, 0));
        assert.deepEqual(stats.days.map(day => day.ms / HOUR), [1, 2, 0, 0, 0, 0.5, 2]);
        assert.equal(stats.todayMs, 2 * HOUR);
        assert.deepEqual(stats.hours.map((ms, hour) => (ms ? `${hour}:${ms / MIN}` : '')).filter(Boolean), ['8:60', '9:60']);
        assert.equal(stats.weekMs, 5.5 * HOUR);
        assert.equal(stats.averageMs, 1.125 * HOUR, 'over the four earlier days it was used');
        assert.equal(stats.streak, 2);
        assert.equal(stats.bestStreak, 2);
        const gap = M.stats([1, 2, 3, 7, 10].map(day => session(at(day, 9), HOUR, `d${day}`)), at(10, 12));
        assert.deepEqual([gap.streak, gap.bestStreak], [1, 3]);
        const none = M.stats(null, at(10, 10));
        assert.deepEqual([none.days.length, none.averageMs, none.streak, none.bestStreak], [7, 0, 0, 0]);
        assert.equal(M.formatClock(0), '0:00');
        assert.equal(M.formatClock(2 * HOUR + 5 * MIN + 7000), '2:05:07');
    });

    await check('broken saved state and a failed read leave a clean session', async () => {
        for (const stored of [{ history: 'bad', active: 'bad' }, [], null, { history: [{ durationMs: 'x' }, null], active: { startedAt: NaN } }]) {
            const t = loadTracker({ stored });
            await t.IdeHours.init();
            assert.equal(t.writes[0].history.length, 0);
            assert.ok(t.writes[0].active.startedAt > 0 || t.writes[0].active.startedAt === 0);
            assert.equal(t.text('ide-hours-total'), '0m');
        }
        const broken = loadTracker({ readError: true, quiet: true });
        await broken.IdeHours.init();
        assert.equal(broken.writes[0].history.length, 0);
        assert.equal(broken.text('ide-hours-total'), '0m');
    });

    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
}

main();
