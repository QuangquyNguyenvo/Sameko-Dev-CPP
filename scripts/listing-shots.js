'use strict';

// Screenshots for sameko.dev and the store listings, taken from the real app on a temp profile.
//   node scripts/listing-shots.js <outDir> [scene ...]
// Each scene gets its own launch, so themes and languages do not leak between shots.

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { ROOT, launchApp, sleep } = require('../test/helpers/app');

const SIZE = { width: 1440, height: 900 };

const CODE = `#include <bits/stdc++.h>
using namespace std;

const long long INF = 4e18;
vector<pair<int, int>> adj[200005];

// Shortest path from node 1 to every other node
vector<long long> dijkstra(int n, int src) {
    vector<long long> dist(n + 1, INF);
    priority_queue<pair<long long, int>, vector<pair<long long, int>>, greater<>> pq;
    dist[src] = 0;
    pq.push({0, src});
    while (!pq.empty()) {
        auto [d, u] = pq.top();
        pq.pop();
        if (d != dist[u]) continue;
        for (auto [v, w] : adj[u]) {
            if (d + w < dist[v]) {
                dist[v] = d + w;
                pq.push({dist[v], v});
            }
        }
    }
    return dist;
}

int main() {
    ios::sync_with_stdio(false);
    cin.tie(nullptr);
    int n, m;
    cin >> n >> m;
    for (int i = 0; i < m; i++) {
        int u, v, w;
        cin >> u >> v >> w;
        adj[u].push_back({v, w});
    }
    auto dist = dijkstra(n, 1);
    for (int i = 1; i <= n; i++) cout << dist[i] << ' ';
}
`;
const TESTS = [
    { input: '5 6\n1 2 7\n1 3 2\n2 3 3\n2 4 5\n3 5 4\n4 5 1\n', output: '0 7 2 12 6\n' },
    { input: '3 2\n1 2 5\n2 3 6\n', output: '0 5 11\n' },
    { input: '4 4\n1 2 1\n2 3 1\n3 4 1\n1 4 9\n', output: '0 1 2 3\n' },
    { input: '2 1\n1 2 1000000000\n', output: '0 1000000000\n' },
];
const GRAPH = '7 9\n1 2 4\n1 3 2\n2 4 5\n3 4 8\n3 5 10\n4 6 6\n5 6 3\n5 7 1\n6 7 2\n';
const MATRIX = '6\n010011\n101000\n010110\n001011\n101101\n100110\n';

async function openSample(page, profile) {
    const file = path.join(profile, 'dijkstra.cpp');
    fs.writeFileSync(file, CODE);
    await page.evaluate(p => openFileFromPath(p), file);
}

async function runTests(page, profile) {
    await openSample(page, profile);
    await page.evaluate(async tests => {
        ccProblem = { name: 'Shortest Routes', timeLimit: 1000, tests };
        ccTestIndex = 0;
        batchTestResults = [];
        updateTestNavUI();
        showTestsTab();
        setBottomPanelCollapsed(false);
        renderTestResults();
        await runAllTests();
    }, TESTS);
}

async function graph(page, profile, text, directed) {
    await openSample(page, profile);
    await page.evaluate(t => TestRowTools.showGraph(t), text);
    const dialog = page.locator('.test-tool-dialog');
    if (directed) await dialog.locator('select[name="direction"]').selectOption('directed');
    await dialog.locator('#test-graph-input').evaluate(el => { el.setSelectionRange(0, 0); el.scrollTop = 0; });
    await dialog.locator('svg[role="img"], [role="img"]').first().waitFor();
    await sleep(800);
}

const SCENES = {
    'judge-dark': { theme: 'kawaii-dark', run: runTests },
    'judge-light-zh': { theme: 'kawaii-light', language: 'zh-CN', run: runTests },
    'judge-vi': { theme: 'kawaii-dark', language: 'vi', run: runTests },
    'judge-zh': { theme: 'kawaii-dark', language: 'zh-CN', run: runTests },
    'graph-weighted': { theme: 'kawaii-dark', run: (p, d) => graph(p, d, GRAPH, true) },
    'graph-matrix': { theme: 'kawaii-light', run: (p, d) => graph(p, d, MATRIX, false) },
    'graph-zh': { theme: 'kawaii-dark', language: 'zh-CN', run: (p, d) => graph(p, d, GRAPH, true) },
    'marketplace': { theme: 'kawaii-dark', run: async (p, d) => { await openSample(p, d); await p.evaluate(() => ThemeMarketplace.openMarketplace()); } },
    'customizer': { theme: 'event-horizon', run: async (p, d) => { await openSample(p, d); await p.evaluate(() => ThemeCustomizer.open('event-horizon')); } },
    'customizer-zh': { theme: 'event-horizon', language: 'zh-CN', run: async (p, d) => { await openSample(p, d); await p.evaluate(() => ThemeCustomizer.open('event-horizon')); } },
    'theme-event-horizon': { theme: 'event-horizon', run: runTests },
    'theme-pixel-night': { theme: 'pixel-night', run: runTests },
    'theme-crimson': { theme: 'crimson', run: runTests },
    'theme-sakura': { theme: 'sakura', run: runTests },
};

async function shoot(name, out) {
    const { theme, language = 'en', run } = SCENES[name];
    const { page, profile, pageErrors, close } = await launchApp({
        settings: { appearance: { theme, language }, windowBounds: SIZE, editor: { liveCheck: true } },
    });
    try {
        page.setDefaultTimeout(30000);
        await page.setViewportSize(SIZE);
        await page.waitForFunction(id => ThemeManager.themes.has(id), theme);
        await run(page, profile);
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        await sleep(2500);
        await page.mouse.move(0, 0);
        const file = path.join(out, `${name}.png`);
        await page.screenshot({ path: file, animations: 'disabled', caret: 'hide', scale: 'css' });
        console.log(file + (pageErrors.length ? '  page errors: ' + pageErrors.join(' | ') : ''));
    } finally {
        await close();
    }
}

async function main() {
    const [out, ...names] = process.argv.slice(2);
    if (!out) {
        console.log('Usage: node scripts/listing-shots.js <outDir> [scene ...]\nScenes: ' + Object.keys(SCENES).join(', '));
        return;
    }
    const unknown = names.filter(n => !SCENES[n]);
    if (unknown.length) throw new Error('Unknown scene: ' + unknown.join(', '));
    fs.mkdirSync(out, { recursive: true });
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-monaco.js'), '--if-stale'], { cwd: ROOT, stdio: 'inherit' });
    for (const name of names.length ? names : Object.keys(SCENES)) {
        try { await shoot(name, out); } catch (error) {
            console.error(`${name}: ${error.message}`);
            process.exitCode = 1;
        }
    }
}

main();
