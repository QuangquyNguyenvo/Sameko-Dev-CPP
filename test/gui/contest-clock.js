#!/usr/bin/env node
'use strict';

/*
 * The contest clock and the UPSOLVE list: starting, counting, solving, ending, what is left to
 * catch up on, and the clock outliving a change of folder and a restart of the state. Then the
 * Stopwatch and Timer button beside Run.
 *   SHOT_DIR=<dir> saves screenshots; SHOT_THEME picks the theme.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchApp, checker } = require('../helpers/app');

async function main() {
    const t = checker();
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-clock-')));
    const dir = path.join(root, 'Round 1');
    const other = path.join(root, 'other');
    fs.mkdirSync(dir);
    fs.mkdirSync(other);
    const slash = p => p.split(path.sep).join('/');
    const problems = ['A', 'B', 'C', 'D'].map(id => ({ id, label: `Task <${id}>`, status: 'todo', timeSpentMs: 0, approaches: [], fileName: `${id}.cpp` }));
    for (const { fileName } of problems) fs.writeFileSync(path.join(dir, fileName), 'int main() {}\n');
    fs.writeFileSync(path.join(dir, '.sameko'), JSON.stringify({ name: 'Round 1', problems }));
    const meta = () => JSON.parse(fs.readFileSync(path.join(dir, '.sameko'), 'utf8'));

    const { page, pageErrors, close } = await launchApp({ settings: { appearance: { theme: process.env.SHOT_THEME || 'kawaii-dark', language: 'en' } } });
    page.setDefaultTimeout(8000);
    const shot = async name => { if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, name + '.png') }); };
    const strip = page.locator('.cp-clock.running');
    const status = page.locator('#status-clock');
    const upsolveIds = () => page.locator('.upsolve-id').allTextContents();
    const verdict = (id, code) => page.evaluate(([p, c]) => FileExplorer.notifyOjVerdict(p, c), [`${slash(dir)}/${id}.cpp`, code]);
    try {
        await page.evaluate(async d => { await FileExplorer.openFolder(d); FileExplorer.open(); }, slash(dir));

        await t.check('lengths and start times as people write them', async () => {
            const got = await page.evaluate(() => {
                const now = new Date(2026, 0, 2, 0, 30).getTime();
                const start = s => FileExplorer.parseClockStart(s, now);
                return {
                    lengths: ['2:30', '2:30:00', '0:00:45', '150', '0', 'x', '2:75', '99999'].map(s => FileExplorer.parseClockDuration(s)),
                    lastNight: (now - start('23:50')) / 60000, soon: (start('0:35') - now) / 60000, empty: start('') === now, bad: start('25:00'),
                    texts: [FileExplorer.clockText(3723000), FileExplorer.clockText(61000), FileExplorer.solveText(3900000)],
                };
            });
            assert.deepEqual(got, { lengths: [9000000, 9000000, 45000, 9000000, null, null, null, null], lastNight: 40, soon: 5, empty: true, bad: null, texts: ['01:02:03', '00:01:01', '1:05'] });
        });
        await t.check('a plain timer, with no contest and with no folder at all', async () => {
            await page.evaluate(d => FileExplorer.openFolder(d), slash(other));
            await page.locator('#btn-explorer-clock').click();
            assert.equal(await page.locator('.cp-clock-dialog h3').textContent(), 'Timer');
            assert.equal(await page.locator('.cp-clock-switch').isVisible(), false);
            await page.locator('#cp-clock-length').fill('45');
            await shot('timer-set');
            await page.locator('#cp-clock-length').press('Enter');
            await strip.waitFor();
            assert.match(await strip.locator('.cp-clock-time').textContent(), /^00:4[45]:\d\d$/);
            await shot('timer');
            assert.ok(parseFloat(await strip.locator('.cp-clock-fill').evaluate(el => el.style.width)) > 99, 'the bar empties like the ring');
            await strip.locator('.cp-clock-time').click();
            await page.locator('.cp-timer').waitFor();
            await page.mouse.click(5, 300);
            await page.locator('.cp-timer').waitFor({ state: 'detached' });
            await page.evaluate(d => FileExplorer.openFolder(d), slash(dir));
            assert.equal(await strip.count(), 1, 'goes on in a contest, which it does not belong to');
            assert.equal(meta().clock, undefined);
            await status.click();
            await page.locator('.cp-timer [data-timer-end]').click();
            await page.getByText('Stop the timer?').waitFor();
            await page.locator('#confirm-dialog-message').locator('xpath=ancestor::*[.//button][1]').getByRole('button', { name: 'End' }).click();
            await strip.waitFor({ state: 'detached' });
            assert.deepEqual([await status.isVisible(), await upsolveIds()], [false, []]);
            await page.evaluate(() => FileExplorer.closeFolder());
            await page.locator('#btn-explorer-clock').click();
            await page.locator('#cp-clock-length').press('Enter');
            await strip.waitFor();
            await page.evaluate(() => { FileExplorer.runningClock.startedAt -= 24 * 3600000; });
            await page.getByText('Time is up').waitFor();
            assert.equal(await strip.count(), 0);
            await page.evaluate(d => FileExplorer.openFolder(d), slash(dir));
        });
        await t.check('the dialog refuses a length it cannot read, then starts the clock', async () => {
            await page.locator('#btn-explorer-clock').click();
            await page.locator('#cp-clock-length').fill('abc');
            const sum = page.locator('.cp-clock-sum'), save = page.locator('.cp-clock-dialog .note-dialog-save');
            const length = () => page.locator('#cp-clock-length').inputValue();
            assert.match(await sum.textContent(), /2:30/);
            assert.equal(await save.isDisabled(), true);
            // − and + go by quarters of an hour, also from a length between two of them.
            await page.locator('#cp-clock-length').fill('100');
            await page.locator('[data-step="15"]').click();
            assert.equal(await length(), '01:45:00');
            await page.locator('#cp-clock-length').press('ArrowUp');
            assert.equal(await length(), '02:00:00');
            assert.match(await sum.textContent(), /\d\d:\d\d$/);
            // Dragging the end of the band, which starts at the top: a full round is six hours.
            const knob = async () => { const b = await page.locator('.cp-clock-face .knob').boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
            const face = await page.locator('.cp-clock-face').boundingBox();
            const at = (minutes) => {
                const a = minutes / 180 * Math.PI, r = face.width * 104 / 240;
                return [face.x + face.width / 2 + r * Math.sin(a), face.y + face.height / 2 - r * Math.cos(a)];
            };
            await page.mouse.move(...await knob());
            await page.mouse.down();
            await page.mouse.move(...await at(180), { steps: 5 });
            assert.equal(await length(), '03:00:00');
            await page.mouse.move(...await at(300), { steps: 5 });
            assert.equal(await length(), '05:00:00');
            await page.mouse.move(...await at(355), { steps: 5 });
            await page.mouse.move(...await at(20), { steps: 5 });
            assert.equal(await length(), '06:00:00', 'a full round does not become a quarter of an hour');
            await page.mouse.up();
            await page.mouse.click(...await at(120));
            assert.equal(await length(), '02:00:00');
            assert.equal(await page.locator('#explorer-title-name').evaluate(el => el.scrollWidth <= el.clientWidth), true, 'the title is not cut');
            assert.ok(await page.locator('#btn-explorer-clock use').evaluate(u => !!document.querySelector(u.getAttribute('href'))), 'has its icon');
            await shot('clock-dialog');
            await page.locator('[data-from="earlier"]').click();
            assert.match(await page.locator('#cp-clock-start').inputValue(), /^\d\d:\d[05]$/);
            assert.match(await sum.textContent(), /\d\d:\d\d.*(1:5\d|2:00)/);
            await page.locator('#cp-clock-start').fill(await page.evaluate(() => FileExplorer.hourText(Date.now() - 45 * 60000)));
            assert.match(await sum.textContent(), /1:1\d/);
            assert.equal(await page.locator('.cp-clock-face .gone').isVisible(), true);
            await shot('clock-started');
            await page.locator('#cp-clock-start').fill('25:00');
            assert.equal(await save.isDisabled(), true);
            await page.locator('#cp-clock-start').fill(await page.evaluate(() => { const d = new Date(Date.now() - 3 * 3600000); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; }));
            assert.equal(await save.isDisabled(), true, 'over already');
            await page.locator('[data-from="now"]').click();
            await page.locator('#cp-clock-length').fill('2:30');
            await page.locator('#cp-clock-length').blur();
            assert.equal(await length(), '02:30:00', 'written out');
            await page.locator('#cp-clock-length').press('Enter');
            await strip.waitFor();
            assert.match(await strip.locator('.cp-clock-time').textContent(), /^02:(30:00|29:5\d)$/);
            assert.match(await status.textContent(), /2:(30:00|29:5\d)/);
            assert.equal(meta().clock.durationMs, 9000000);
            const first = await status.textContent();
            await page.waitForFunction(old => document.getElementById('status-clock').textContent !== old, first);
        });
        await t.check('accepted counts once, a refused submission takes back a pass on the samples', async () => {
            await page.evaluate(() => { FileExplorer.runningClock.startedAt -= 42 * 60000; });
            await verdict('A', 'AC');
            await page.locator('.cp-row-solved', { hasText: '+0:42' }).waitFor();
            const at = await page.evaluate(() => FileExplorer.getProblemMeta('A').solvedAtMs);
            await verdict('A', 'WA');
            await verdict('A', 'AC');
            assert.equal(await page.evaluate(() => FileExplorer.getProblemMeta('A').solvedAtMs), at);
            const solved = () => page.evaluate(() => Number.isFinite(FileExplorer.getProblemMeta('B').solvedAtMs));
            await page.evaluate(p => FileExplorer.notifyBuildEvent(p, 'judge-ac'), `${slash(dir)}/B.cpp`);
            assert.equal(await solved(), true);
            await verdict('B', 'WA');
            assert.equal(await solved(), false);
            assert.equal(await page.locator('.cp-clock-end').evaluate(b => getComputedStyle(b).borderTopWidth), '0px', 'styled as a pill');
            assert.equal(await strip.locator('.cp-clock-solved').evaluate(el => el.scrollWidth <= el.clientWidth), true, 'the count is not cut');
            await shot('clock');
        });
        await t.check('the timer, opened from either clock: the ring empties, End asks first', async () => {
            const timer = page.locator('.cp-timer');
            await page.locator('#btn-explorer-clock').click();
            await timer.waitFor();
            assert.match(await timer.locator('.cp-clock-digits').textContent(), /^01:4\d:\d\d$/);
            assert.match(await timer.locator('.cp-timer-solved').textContent(), /^1 \/ 4 solved$/);
            const left = parseFloat(await timer.locator('.span').getAttribute('stroke-dasharray'));
            assert.ok(left > 700 && left < 730, `${left} of 1000 left`);
            await shot('clock-timer');
            await page.keyboard.press('Escape');
            await timer.waitFor({ state: 'detached' });
            await status.click();
            await timer.locator('[data-timer-end]').click();
            await page.getByText('End the contest now?').waitFor();
            await page.keyboard.press('Escape');
            await page.getByText('End the contest now?').waitFor({ state: 'hidden' });
            assert.equal(await strip.isVisible(), true, 'still running');
        });
        await t.check('the clock goes on with another folder open; its click comes back', async () => {
            await page.evaluate(d => FileExplorer.openFolder(d), slash(other));
            assert.equal(await strip.count(), 0);
            assert.equal(await status.isVisible(), true);
            await status.click();
            await strip.waitFor();
        });
        await t.check('time up while another folder is open: the rest goes to UPSOLVE', async () => {
            await page.evaluate(d => FileExplorer.openFolder(d), slash(other));
            // The timer is open meanwhile: yellow from fifteen minutes, red for the last five minutes, gone when the time is up.
            await page.evaluate(() => {
                const clock = FileExplorer.runningClock;
                clock.startedAt = Date.now() - clock.durationMs + 12 * 60000;
                FileExplorer.showTimer();
            });
            await page.locator('.cp-timer.soon:not(.low)').waitFor();
            await shot('clock-soon');
            await page.evaluate(() => { FileExplorer.runningClock.startedAt -= 8 * 60000; });
            await page.locator('.cp-timer.low:not(.soon)').waitFor();
            await shot('clock-low');
            await page.evaluate(() => { FileExplorer.runningClock.startedAt -= 3 * 3600000; });
            await page.locator('.upsolve-item').first().waitFor();
            assert.equal(await page.locator('.cp-timer').count(), 0);
            assert.deepEqual(await upsolveIds(), ['B', 'C', 'D']);
            assert.equal(await status.isVisible(), false);
            assert.ok(Number.isFinite(meta().clock.endedAt));
            assert.equal(await page.locator('.upsolve-item').first().locator('.explorer-item-name').textContent(), 'Task <B>');
        });
        await t.check('a click opens the problem, ✕ removes it, Accepted removes it, samples do not', async () => {
            await page.locator('.upsolve-item').first().click();
            await page.waitForFunction(() => App.tabs.some(tab => tab.name === 'B.cpp'));
            await page.locator('.upsolve-item', { hasText: 'Task <C>' }).hover();
            await page.locator('.upsolve-item', { hasText: 'Task <C>' }).locator('.upsolve-remove').click();
            assert.deepEqual(await upsolveIds(), ['B', 'D']);
            await page.evaluate(p => FileExplorer.notifyBuildEvent(p, 'judge-ac'), `${slash(dir)}/D.cpp`);
            assert.deepEqual(await upsolveIds(), ['B', 'D']);
            await verdict('D', 'AC');
            assert.deepEqual(await upsolveIds(), ['B']);
        });
        await t.check('the contest shows its result; its files keep their place in the list when renamed', async () => {
            await page.evaluate(d => FileExplorer.openFolder(d), slash(dir));
            await page.getByText(/Contest over: 1 of 4 solved in 2:30/).waitFor();
            assert.deepEqual(await upsolveIds(), ['B']);
            await shot('upsolve');
            assert.equal(await page.evaluate(d => {
                FileExplorer.moveFolderState(d, d + ' x');
                const p = FileExplorer.upsolve[0].path;
                FileExplorer.moveFolderState(d + ' x', d);
                return p;
            }, slash(dir)), `${slash(dir)} x/B.cpp`);
        });
        await t.check('a clock kept in the saved state is taken up again; a broken one is dropped', async () => {
            const got = await page.evaluate(async d => {
                await FileExplorer.startClock(Date.now(), 3600000);
                const saved = JSON.parse(JSON.stringify(FileExplorer.runningClock));
                clearInterval(FileExplorer._clockTimer);
                FileExplorer.runningClock = saved;
                FileExplorer.resumeClock();
                const running = !document.getElementById('status-clock').classList.contains('hidden');
                clearInterval(FileExplorer._clockTimer);
                FileExplorer.runningClock = { folder: d, startedAt: 'x', durationMs: -1 };
                FileExplorer.resumeClock();
                return [running, FileExplorer.runningClock];
            }, slash(dir));
            assert.deepEqual(got, [true, null]);
        });
        await t.check('verdicts count with another folder open; accepted before the start is not left to catch up on', async () => {
            await page.evaluate(async d => {
                FileExplorer.upsolve = [];
                await FileExplorer.openFolder(d);
                for (const [id, status] of [['A', 'ac'], ['B', 'todo'], ['C', 'todo'], ['D', 'todo']]) await FileExplorer.setProblemStatus(id, status);
                await FileExplorer.startClock(Date.now() - 60000, 3600000);
            }, slash(dir));
            assert.match(await strip.locator('.cp-clock-solved').textContent(), /^1 \/ 4/);
            await page.evaluate(d => FileExplorer.openFolder(d), slash(other));
            await verdict('B', 'AC');
            await verdict('B', 'WA');
            await page.evaluate(p => FileExplorer.notifyBuildEvent(p, 'judge-ac'), `${slash(dir)}/C.cpp`);
            await page.evaluate(() => FileExplorer.endClock());
            assert.deepEqual(await upsolveIds(), ['D']);
            const saved = meta();
            assert.equal(saved.clock.solved, 3);
            assert.equal(saved.problems.find(p => p.id === 'B').status, 'ac');
        });
        await t.check('time running out while the contest is being opened keeps the result', async () => {
            await page.evaluate(async ([d, o]) => {
                await FileExplorer.openFolder(d);
                await FileExplorer.startClock(Date.now(), 3600000);
                await FileExplorer.openFolder(o);
                await Promise.all([FileExplorer.openFolder(d), FileExplorer.endClock()]);
                await FileExplorer.saveContestMeta(FileExplorer.contestFolder, FileExplorer.contestMeta);
            }, [slash(dir), slash(other)]);
            assert.ok(Number.isFinite(meta().clock.endedAt));
        });
        await t.check('a folder deleted from its parent takes its clock and its entries along; broken problems do no harm', async () => {
            const got = await page.evaluate(async ([d, parent]) => {
                await FileExplorer.openFolder(d);
                await FileExplorer.startClock(Date.now(), 3600000);
                const before = FileExplorer.upsolve.length;
                FileExplorer.forgetContestFolder(parent);
                return [before > 0, FileExplorer.runningClock, FileExplorer.upsolve.length];
            }, [slash(dir), slash(root)]);
            assert.deepEqual(got, [true, null, 0]);
            for (const problems of [null, 'x', [null, 5]]) {
                fs.writeFileSync(path.join(dir, '.sameko'), JSON.stringify({ name: 'Broken', problems, clock: { startedAt: 1, durationMs: 60000, endedAt: 60001 } }));
                await page.evaluate(async ([o, d]) => { FileExplorer.contestMeta = null; await FileExplorer.openFolder(o); await FileExplorer.openFolder(d); }, [slash(other), slash(dir)]);
                await page.locator('.cp-contest-name', { hasText: 'Broken' }).waitFor();
            }
        });
        await t.check('the stopwatch beside Run counts up, pauses, resumes and resets', async () => {
            await page.evaluate(async d => { await FileExplorer.openFolder(d); if (FileExplorer.runningClock) await FileExplorer.endClock(); resetStopwatch(); }, slash(other));
            const button = page.locator('#btn-header-clock');
            const time = page.locator('#header-clock-time');
            const pop = page.locator('.quick-clock-pop');
            const toggle = pop.locator('[data-sw="toggle"]');
            assert.equal(await time.textContent(), '');
            await button.click();
            await pop.waitFor();
            assert.equal(await pop.locator('[data-tab="stopwatch"]').getAttribute('aria-selected'), 'true');
            assert.equal(await toggle.textContent(), 'Start');
            await toggle.click();
            assert.equal(await toggle.textContent(), 'Pause');
            // Started 65 seconds ago, as if it had been running.
            await page.evaluate(() => { ccProblem.stopwatch.startedAt -= 65000; renderStopwatch(); });
            assert.match(await time.textContent(), /^00:01:0[56]$/);
            assert.match(await pop.locator('[data-pane="stopwatch"] .quick-clock-digits').textContent(), /^00:01:0[56]$/);
            await shot('stopwatch-running');
            await toggle.click();
            assert.equal(await toggle.textContent(), 'Resume');
            assert.equal(await button.evaluate(el => el.classList.contains('paused')), true);
            const paused = await page.evaluate(() => ccProblem.stopwatch);
            assert.equal(paused.startedAt, 0);
            assert.ok(paused.ms >= 65000 && paused.ms < 70000);
            await toggle.click();
            assert.equal(await toggle.textContent(), 'Pause');
            await pop.locator('[data-sw="reset"]').click();
            assert.equal(await toggle.textContent(), 'Start');
            assert.equal(await time.textContent(), '');
            await page.keyboard.press('Escape');
            await pop.waitFor({ state: 'detached' });
        });
        await t.check('the Timer tab starts the explorer\'s clock and ends it', async () => {
            const button = page.locator('#btn-header-clock');
            const pop = page.locator('.quick-clock-pop');
            await button.click();
            await pop.locator('[data-tab="timer"]').click();
            await shot('timer-tab');
            await pop.locator('[data-minutes="15"]').click();
            await pop.waitFor({ state: 'detached' });
            const clock = await page.evaluate(() => FileExplorer.runningClock);
            assert.equal(clock.folder, '');
            assert.equal(clock.durationMs, 900000);
            assert.match(await page.locator('#header-clock-time').textContent(), /^00:1[45]:\d\d$/);
            assert.equal(await status.isVisible(), true);
            await button.click();
            assert.equal(await pop.locator('[data-tab="timer"]').getAttribute('aria-selected'), 'true');
            assert.equal(await pop.locator('[data-timer="end"]').isVisible(), true);
            assert.equal(await pop.locator('[data-minutes="15"]').isVisible(), false);
            await pop.locator('[data-timer="end"]').click();
            await page.locator('#confirm-dialog-confirm').click();
            await page.waitForFunction(() => !FileExplorer.runningClock);
            assert.equal(await page.locator('#header-clock-time').textContent(), '');
        });
        await t.check('a narrow window keeps the clock button, clear of Run', async () => {
            const button = page.locator('#btn-header-clock');
            const pop = page.locator('.quick-clock-pop');
            const full = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
            for (const width of [840, 640]) {
                await page.setViewportSize({ width, height: 700 });
                assert.equal(await button.isVisible(), true, `at rest, ${width}px`);
                await button.click();
                await pop.locator('[data-tab="stopwatch"]').click();
                await pop.locator('[data-sw="toggle"]').click();
                await shot('narrow-' + width);
                const box = await page.evaluate(() => {
                    const rect = s => { const r = document.querySelector(s).getBoundingClientRect(); return [r.left, r.right]; };
                    return { clock: rect('#btn-header-clock'), time: rect('#header-clock-time'), run: rect('#btn-buildrun'), pop: rect('.quick-clock-pop') };
                });
                assert.ok(box.time[1] <= box.clock[1] && box.clock[1] <= box.run[0], JSON.stringify(box));
                assert.ok(box.clock[0] >= 0 && box.run[1] <= width && box.pop[0] >= 0 && box.pop[1] <= width, JSON.stringify(box));
                await pop.locator('[data-sw="reset"]').click();
                await page.keyboard.press('Escape');
                await pop.waitFor({ state: 'detached' });
            }
            await page.setViewportSize(full);
        });
        await t.check('no page errors', async () => assert.deepEqual(pageErrors, []));
    } finally {
        await close();
        fs.rmSync(root, { recursive: true, force: true });
    }
    t.finish();
}

main().catch(err => { console.error(err); process.exit(1); });
