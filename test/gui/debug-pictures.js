#!/usr/bin/env node
'use strict';

/*
 * Pictures of variables in the debugger panel, with the real gdb: graph, table and tree, what
 * changes from step to step, values next to the nodes, and stepping back through the recording.
 *   SHOT_DIR=<dir> saves screenshots; SHOT_THEME picks the theme.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchApp, checker } = require('../helpers/app');

const SOURCE = `#include <vector>
#include <bitset>
#include <queue>
#include <stack>
#include <string>
using namespace std;
struct Second { bool operator()(pair<int, int> a, pair<int, int> b) const { return a.second < b.second; } };
int dp[1005][1005];
int par[100005];
void grow(vector<vector<int>> &ref) {
    ref[4].push_back(5);
    ref[5].push_back(4);
    par[1] = 7;
    par[2] = 8;
}
int main() {
    int n = 5;
    vector<vector<int>> adj(n + 1);
    int e[4][2] = {{1, 2}, {1, 3}, {3, 4}, {3, 5}};
    for (auto &x : e) { adj[x[0]].push_back(x[1]); adj[x[1]].push_back(x[0]); }
    vector<int> dist(n + 1, 1000000000), parent = {0, 1, 1, 1, 3, 3};
    stack<int> st;
    for (int i = 0; i < 150; i++) st.push(i);
    priority_queue<long long> pq;
    for (int i : {1, 3, 2}) pq.push(1000000000000000000LL + i);
    priority_queue<pair<int, int>, vector<pair<int, int>>, Second> own;
    own.push({9, 1}); own.push({1, 2});
    bitset<4> bits(4);
    vector<string> names = {"Đường", "tiếng Việt"};
    dist[1] = 0;
    dist[2] = 1;
    dist[3] = 1;
    dp[2][3] = 7;
    dp[2][4] = 9;
    grow(adj);
    return 0;
}
`;

async function main() {
    const t = checker();
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-pictures-')));
    const file = path.join(dir, 'pic.cpp');
    fs.writeFileSync(file, SOURCE);
    const lineOf = (text) => SOURCE.split('\n').findIndex(l => l.includes(text)) + 1;
    const { app, page, pageErrors, close } = await launchApp({ settings: { appearance: { theme: process.env.SHOT_THEME || 'kawaii-dark', language: 'en' } } });
    page.setDefaultTimeout(10000);
    const shot = async name => { if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, name + '.png') }); };
    const card = (expr) => page.locator('.dbg-pic').filter({ has: page.locator('.dbg-pic-name', { hasText: new RegExp(`^${expr}$`) }) });
    const stoppedAt = (line) => page.waitForFunction(l => window.stops.at(-1) === l, line, { timeout: 60000 });
    /** One line further; the pictures are drawn after the trees, so callers wait for what they expect. */
    const step = async (line) => { await page.evaluate(() => Debugger.stepOver()); await stoppedAt(line); };
    try {
        await page.evaluate(async (f) => {
            localStorage.setItem('sameko-debug-guide-seen', '1');
            window.stops = [];
            window.electronAPI.onDebugStopped(d => window.stops.push(d.frame?.line));
            await openFileFromPath(f);
        }, file);
        await page.evaluate(line => { getActiveEditor().setPosition({ lineNumber: line, column: 1 }); Debugger.toggleBreakpointAtCursor(); }, lineOf('dist[1] = 0'));
        await page.evaluate(() => { Debugger.start(); });
        await stoppedAt(lineOf('dist[1] = 0'));

        await t.check('a graph from vector<vector<int>>, with the nodes the program counts', async () => {
            assert.equal(await page.locator('#sdbg-locals .sdbg-row', { has: page.locator('.sdbg-picture[data-expr="adj"]') }).locator('.sdbg-val').textContent(), 'vector (6)');
            await page.locator('.sdbg-picture[data-expr="adj"]').click();
            await card('adj').locator('.test-graph').waitFor();
            assert.deepEqual(await card('adj').locator('.test-graph-node text').allTextContents(), ['1', '2', '3', '4', '5']);
            assert.equal(await card('adj').locator('.test-graph-edge').count(), 4);
            assert.equal(await card('adj').locator('[marker-end]').count(), 0);
        });
        await t.check('boxes: the top of a long stack, orders of priority_queue, all bits, Vietnamese', async () => {
            const want = {
                st: ['149', '148'], pq: ['1000000000000000003', '1000000000000000002', '1000000000000000001'],
                own: ['(1, 2)', '(9, 1)'], bits: ['0', '1', '0', '0'], names: ['Đường', 'tiếng Việt'],
            };
            for (const expr of Object.keys(want)) await page.locator(`.sdbg-picture[data-expr="${expr}"]`).click();
            for (const [expr, texts] of Object.entries(want)) {
                await card(expr).locator('.dbg-pic-box').first().waitFor();
                assert.deepEqual((await card(expr).locator('.dbg-pic-box').allTextContents()).slice(0, texts.length), texts, expr);
            }
            assert.equal(await card('st').locator('.dbg-pic-names').textContent(), 'top');
            // Each kind has its own colour, which the user can change for all pictures of that kind.
            const color = (expr) => card(expr).evaluate(el => getComputedStyle(el.querySelector('.dbg-pic-kind'), '::before').backgroundColor);
            const [stack, queue] = [await color('st'), await color('pq')];
            assert.notEqual(stack, queue, 'a stack and a queue differ');
            await card('pq').locator('.dbg-pic-kind').click();
            await page.locator('.dbg-pic-own-color').fill('#12ab34');
            assert.equal(await color('pq'), 'rgb(18, 171, 52)');
            assert.equal(await color('own'), 'rgb(18, 171, 52)', 'every queue');
            assert.equal(await color('st'), stack, 'only queues');
            await page.waitForFunction(() => window.electronAPI.loadSettings().debugger?.pictureColors?.queue === '#12ab34');
            await page.locator('.dbg-pic-reset').click();
            assert.equal(await color('pq'), queue);
            await page.locator('.dbg-pic-colors').waitFor({ state: 'detached' });
            for (const expr of Object.keys(want)) await card(expr).getByRole('button', { name: 'Close picture' }).click();
        });
        await t.check('values next to the nodes; the ones a step changes are marked', async () => {
            await card('adj').locator('.dbg-pic-values').fill('dist');
            await card('adj').locator('.dbg-pic-values').press('Enter');
            await card('adj').locator('.test-graph-value').first().waitFor();
            assert.deepEqual(await card('adj').locator('.test-graph-value').allTextContents(), ['∞', '∞', '∞', '∞', '∞']);
            await step(lineOf('dist[2] = 1'));
            await card('adj').locator('.test-graph-node.changed').waitFor();
            assert.deepEqual(await card('adj').locator('.test-graph-value').allTextContents(), ['0', '∞', '∞', '∞', '∞']);
        });
        await t.check('a node put somewhere stays there at the next step', async () => {
            const node = card('adj').locator('.test-graph-layer .test-graph-node').first();
            await node.scrollIntoViewIfNeeded();
            const box = await node.locator('circle').boundingBox();
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await page.mouse.down();
            await page.mouse.move(box.x + 40, box.y + 30, { steps: 4 });
            await page.mouse.up();
            const at = await node.getAttribute('transform');
            await step(lineOf('dist[3] = 1'));
            await page.waitForFunction(() => document.querySelectorAll('.test-graph-value')[1]?.textContent === '1');
            assert.equal(await card('adj').locator('.test-graph-layer .test-graph-node').first().getAttribute('transform'), at);
        });
        await t.check('a tree from parent[], and switching to a table', async () => {
            await page.locator('.sdbg-picture[data-expr="parent"]').click();
            await card('parent').locator('.test-graph').waitFor();
            assert.equal(await card('parent').locator('.test-graph-edge').count(), 4);
            await shot('graph-tree');
            await card('parent').getByRole('button', { name: 'Boxes' }).click();
            assert.deepEqual(await card('parent').locator('.dbg-pic-box').allTextContents(), ['0', '1', '1', '1', '3', '3']);
            await card('parent').getByRole('button', { name: 'Close picture' }).click();
        });
        await t.check('a large global table from Watch, changed cell marked, within a second a step', async () => {
            await page.locator('#sdbg-watchin').fill('dp');
            await page.locator('#sdbg-watchin').press('Enter');
            // In a small window too the row can be reached: Pictures used to lie over it.
            const size = await app.evaluate(({ BrowserWindow }) => {
                const win = BrowserWindow.getAllWindows().find(w => w.isVisible()) || BrowserWindow.getAllWindows()[0];
                const before = win.getSize();
                win.setSize(1024, 674);
                return before;
            });
            await page.waitForFunction(() => innerHeight < 690);
            await page.locator('.sdbg-picture[data-expr="dp"]').waitFor();
            await page.waitForTimeout(300);
            await shot('small');
            const rows = await page.evaluate(() => ['.sdbg-row', '.sdbg-secbody'].map(s => document.querySelector(`.sdbg-sec[data-sec="watch"] ${s}`).getBoundingClientRect()).map(r => [r.top, r.bottom]));
            assert.ok(rows[0][1] <= rows[1][1] + 1, `the watched value is cut off: ${JSON.stringify(rows)}`);
            await page.locator('.sdbg-picture[data-expr="dp"]').click();
            await app.evaluate(({ BrowserWindow }, [w, h]) => (BrowserWindow.getAllWindows().find(x => x.isVisible()) || BrowserWindow.getAllWindows()[0]).setSize(w, h), size);
            await card('dp').locator('td').first().waitFor();
            assert.equal(await card('dp').locator('td').count(), 10000);
            await step(lineOf('dp[2][3] = 7'));
            // A step taken before the pictures are read is not recorded, and Back below looks at this one.
            await page.waitForTimeout(800);
            await step(lineOf('dp[2][4] = 9'));
            const started = Date.now();
            await card('dp').locator('td.changed').waitFor();
            assert.ok(Date.now() - started < 1500, `took ${Date.now() - started} ms`);
            assert.equal(await card('dp').locator('td.changed').textContent(), '7');
            await shot('table');
        });
        await t.check('Back shows the pictures as they were, Back to live returns', async () => {
            await page.locator('[data-act="back"]').click();
            await page.waitForFunction(() => !document.querySelector('.dbg-pic-table td.changed'));
            assert.equal(await card('dp').locator('tbody tr').nth(2).locator('td').nth(3).textContent(), '0');
            await page.locator('.sdbg-hist-live').click();
            await page.waitForFunction(() => document.querySelector('.dbg-pic-table td.changed')?.textContent === '7');
        });
        await t.check('a name that does not exist here says so', async () => {
            await card('adj').locator('.dbg-pic-values').fill('nothere');
            await card('adj').locator('.dbg-pic-values').press('Enter');
            await card('adj').getByText(/nothere/).waitFor();
            assert.equal(await card('adj').locator('.test-graph-node').count(), 5);
        });
        await t.check('a reference parameter has a button; one new edge is marked, without arrows', async () => {
            await page.evaluate(line => { getActiveEditor().setPosition({ lineNumber: line, column: 1 }); Debugger.toggleBreakpointAtCursor(); }, lineOf('ref[4].push_back'));
            await page.evaluate(() => Debugger.continue());
            await stoppedAt(lineOf('ref[4].push_back'));
            await page.locator('.sdbg-picture[data-expr="ref"]').click();
            await card('ref').locator('.test-graph').waitFor();
            await step(lineOf('ref[5].push_back'));
            await card('ref').locator('.test-graph-edge.changed').waitFor();
            assert.equal(await card('ref').locator('.test-graph-edge.changed').count(), 1);
            assert.equal(await card('ref').locator('[marker-end]').count(), 0);
        });
        await t.check('a large int array in Watch does not hold up the pictures', async () => {
            await page.locator('#sdbg-watchin').fill('par');
            await page.locator('#sdbg-watchin').press('Enter');
            await page.locator('.sdbg-array-cell').first().waitFor();
            assert.equal(await page.locator('.sdbg-array-cell').count(), 200);
            await page.locator('.sdbg-picture[data-expr="par"]').click();
            await card('par').getByRole('button', { name: 'Boxes' }).click();
            await step(lineOf('par[1] = 7'));
            await page.waitForTimeout(800);   // both compare with the values read at this stop
            const started = Date.now();
            await step(lineOf('par[2] = 8'));
            await card('par').locator('.dbg-pic-box.changed').waitFor();
            await page.locator('.sdbg-array-cell.changed').waitFor();
            const took = Date.now() - started;
            console.log(`        step with int[100005] watched and drawn: ${took} ms`);
            assert.ok(took < 2000, `took ${took} ms`);
            await shot('par');
        });
        await page.evaluate(() => Debugger.stop());
        await t.check('no page errors', async () => assert.deepEqual(pageErrors, []));
    } finally {
        await close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
    t.finish();
}

main().catch(err => { console.error(err); process.exit(1); });
