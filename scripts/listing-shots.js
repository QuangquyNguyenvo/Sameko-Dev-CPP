'use strict';

// Screenshots for sameko.dev and the store listings, taken from the real app on a temp profile.
//   node scripts/listing-shots.js <outDir> [scene ...]
// Each scene gets its own launch, so themes and languages do not leak between shots.

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { ROOT, launchApp, sleep } = require('../test/helpers/app');

// 16:10 by default. LISTING_SIZE=1440x810 takes 16:9 shots (Unikorn), 1600x900 the README set.
const [width, height] = (process.env.LISTING_SIZE || '1440x900').split('x').map(Number);
const SIZE = { width, height };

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

async function customizer(page, profile) {
    await openSample(page, profile);
    await page.evaluate(() => ThemeCustomizer.open('kawaii-dark'));
    await page.locator('[data-tcf-panel="colors"]').click();
    await sleep(800);
}

// A small program whose vector changes line by line, paused in the debugger.
const DEBUG_CODE = `#include <bits/stdc++.h>
using namespace std;

int main() {
    vector<int> a = {7, 3, 9, 1, 5};
    int n = a.size(), swaps = 0;
    for (int i = 0; i < n; i++) {
        for (int j = 0; j + 1 < n - i; j++) {
            if (a[j] > a[j + 1]) {
                swap(a[j], a[j + 1]);
                swaps++;
            }
        }
    }
    for (int x : a) cout << x << ' ';
    cout << swaps;
}
`;

async function debug(page, profile) {
    const file = path.join(profile, 'bubble_sort.cpp');
    fs.writeFileSync(file, DEBUG_CODE);
    await page.evaluate(p => openFileFromPath(p), file);
    await page.evaluate(() => Debugger.startTest(App.tabs.find(t => t.path.endsWith('bubble_sort.cpp')), ''));
    await page.waitForFunction(() => Debugger.isActive(), null, { timeout: 60000 });
    await sleep(6000);
    for (let i = 0; i < 9; i++) {
        await page.evaluate(() => Debugger.stepOver());
        await sleep(700);
    }
    // First-run help, then open the vector.
    const got = page.getByRole('button', { name: 'Got it', exact: true });
    if (await got.count()) await got.first().click();
    await page.getByText('std::vector of length', { exact: false }).first().click();
    await sleep(1500);
}

// BFS paused half way: the graph with the distances beside its nodes.
const PICTURE_CODE = `#include <bits/stdc++.h>
using namespace std;

int main() {
    int n = 7;
    vector<vector<int>> adj = {{}, {2, 3}, {1, 4, 5}, {1, 6, 7}, {2}, {2}, {3}, {3}};
    vector<int> dist(n + 1, -1);
    queue<int> q;
    dist[1] = 0;
    q.push(1);
    while (!q.empty()) {
        int u = q.front();
        q.pop();
        for (int i = 0; i < adj[u].size(); i++) {
            int v = adj[u][i];
            if (dist[v] != -1) continue;
            dist[v] = dist[u] + 1;
            q.push(v);
        }
    }
    for (int i = 1; i <= n; i++) cout << dist[i] << ' ';
}
`;
// Longest common subsequence: the dp table filling up.
const TABLE_CODE = `#include <bits/stdc++.h>
using namespace std;

int main() {
    string a = "SAMEKO", b = "SMOKE";
    int n = a.size(), m = b.size();
    vector<vector<int>> dp(n + 1, vector<int>(m + 1));
    for (int i = 1; i <= n; i++) {
        for (int j = 1; j <= m; j++) {
            if (a[i - 1] == b[j - 1]) dp[i][j] = dp[i - 1][j - 1] + 1;
            else dp[i][j] = max(dp[i - 1][j], dp[i][j - 1]);
        }
    }
    cout << dp[n][m];
}
`;

/** Paused in the debugger with the variables in `pictures` drawn, after `steps` more lines. */
async function pictures(page, profile, { name, code, at, pictures: names, steps, values }) {
    const file = path.join(profile, name);
    fs.writeFileSync(file, code);
    await page.evaluate(async p => {
        localStorage.setItem('sameko-debug-guide-seen', '1');
        window.stops = 0;
        window.electronAPI.onDebugStopped(() => window.stops++);
        await openFileFromPath(p);
    }, file);
    const line = code.split('\n').findIndex(l => l.includes(at)) + 1;
    await page.evaluate(l => { getActiveEditor().setPosition({ lineNumber: l, column: 1 }); Debugger.toggleBreakpointAtCursor(); Debugger.start(); }, line);
    await page.waitForFunction(() => window.stops >= 1, null, { timeout: 60000 });
    for (const expr of names) {
        await page.locator(`.sdbg-picture[data-expr="${expr}"]`).click();
        await sleep(500);
    }
    if (values) {
        await page.locator('.dbg-pic input').first().fill(values);
        await page.keyboard.press('Enter');
    }
    for (let i = 0; i < steps; i++) {
        const before = await page.evaluate(() => window.stops);
        await page.evaluate(() => Debugger.stepOver());
        await page.waitForFunction(n => window.stops > n, before);
        await sleep(250);
    }
    await sleep(1200);
}

// One of every container the debugger draws, with one change to each between the two stops.
const GALLERY_CODE = `#include <bits/stdc++.h>
using namespace std;

struct Node { int val; Node *next; };
struct Tree { int val; Tree *left, *right; };
struct Trie { Trie *ch[26] = {}; bool end = false; };

int main() {
    vector<vector<int>> adj = {{}, {2, 3}, {1, 4, 5}, {1, 5, 6}, {2, 7}, {2, 3, 7}, {3}, {4, 5}};
    vector<int> dist = {-1, 0, 1, 1, 2, 2, 2, -1};
    Tree *root = new Tree{8, new Tree{3, new Tree{1}, new Tree{6}}, new Tree{10, nullptr, new Tree{14}}};
    Trie *trie = new Trie;
    auto add = [&](string w) {
        Trie *x = trie;
        for (char c : w) { if (!x->ch[c - 'a']) x->ch[c - 'a'] = new Trie; x = x->ch[c - 'a']; }
        x->end = true;
    };
    for (string w : {"cat", "car", "do"}) add(w);
    string a = "SAMEKO", b = "SMOKE";
    vector<vector<int>> dp(a.size() + 1, vector<int>(b.size() + 1));
    auto fill = [&](int i, int j) { dp[i][j] = a[i - 1] == b[j - 1] ? dp[i - 1][j - 1] + 1 : max(dp[i - 1][j], dp[i][j - 1]); };
    for (int i = 1; i < 6; i++) for (int j = 1; j < 6; j++) fill(i, j);
    Node *head = new Node{4, new Node{8, new Node{15, new Node{16}}}}, *cur = head->next;
    stack<int> st({3, 7, 12});
    queue<int> q({5, 2, 9, 4});
    priority_queue<int> pq(less<int>(), {20, 11, 6, 3});
    map<string, int> cnt = {{"cat", 2}, {"dog", 1}, {"fox", 5}};
    set<int> seen = {1, 4, 9, 16};
    vector<int> v = {7, 3, 9, 1, 5, 8};
    int ready = 1;
    dist[7] = 3;
    root->right->left = new Tree{9};
    add("dot");
    for (int j = 1; j < 4; j++) fill(6, j);
    cur = cur->next;
    st.push(18);
    q.push(6);
    pq.push(15);
    cnt["dog"]++;
    seen.insert(12);
    swap(v[1], v[3]);
    return 0;
}
`;
// Three columns of pictures: what takes the most room on top.
const GALLERY = [['adj', 'st', 'q'], ['root', 'dp', 'pq'], ['trie', 'head', 'v', 'cnt', 'seen']];

/** Every picture side by side, copied out of the debugger panel, at twice the size. */
async function gallery(page, profile) {
    const line = GALLERY_CODE.split('\n').findIndex(l => l.includes('return 0;')) + 1;
    await pictures(page, profile, { name: 'containers.cpp', code: GALLERY_CODE, at: 'int ready', pictures: GALLERY.flat(), steps: 0, values: 'dist' });
    await page.evaluate(l => { getActiveEditor().setPosition({ lineNumber: l, column: 1 }); Debugger.toggleBreakpointAtCursor(); }, line);
    await sleep(800);
    await page.evaluate(() => Debugger.continue());
    await page.waitForFunction(() => window.stops >= 2);
    await sleep(2500);
    await page.evaluate(columns => {
        const cards = new Map([...document.querySelectorAll('.dbg-pic')].map(c => [c.querySelector('.dbg-pic-name').textContent, c]));
        const sheet = document.createElement('div');
        sheet.id = 'listing-gallery';
        for (const names of columns) {
            const column = document.createElement('div');
            for (const name of names) column.append(cards.get(name).cloneNode(true));
            sheet.append(column);
        }
        const style = document.createElement('style');
        style.textContent = `
            #listing-gallery { position: fixed; z-index: 99999; top: 0; left: 0; display: flex; gap: 14px; width: 1120px; padding: 18px; box-sizing: border-box; zoom: 2; background: color-mix(in srgb, var(--accent) 13%, #14183a); }
            #listing-gallery > div { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; gap: 14px; }
            #listing-gallery .dbg-pic { margin: 0; padding: 10px 14px 14px; flex: 1 0 auto; display: flex; flex-direction: column; }
            #listing-gallery .dbg-pic:first-child { flex: none; }
            #listing-gallery .dbg-pic-body { flex: 1; display: grid; align-content: center; }
            #listing-gallery :is(.dbg-pic-boxes:not([data-shape="stack"]), .dbg-pic-list) { justify-content: center; }
            #listing-gallery .dbg-pic-table { margin: 0 auto; }
            #listing-gallery .dbg-pic-head { padding-right: 0; }
            #listing-gallery .dbg-pic-name { font-size: 17px; }
            #listing-gallery .dbg-pic-kind { font-size: 14px; }
            #listing-gallery :is(.dbg-pic-views, .dbg-pic-values, .dbg-pic-large, .dbg-pic-close, .test-graph-tools) { display: none; }
            #listing-gallery .test-graph { height: 250px; }`;
        document.head.append(style);
        document.body.append(sheet);
    }, GALLERY);
    await page.setViewportSize({ width: 2240, height: 1800 });
    return page.locator('#listing-gallery');
}

/** A contest with its clock running and a few problems solved. */
async function contest(page, profile) {
    const dir = path.join(profile, 'Weekly Round 12');
    fs.mkdirSync(dir);
    const names = { A: 'Two Fish', B: 'Coral Paths', C: 'Shortest Routes', D: 'Tide Tables', E: 'Harbor Lights' };
    const problems = Object.entries(names).map(([id, label]) => ({ id, label, status: 'todo', timeSpentMs: 0, approaches: [], fileName: `${id}.cpp` }));
    for (const { fileName } of problems) fs.writeFileSync(path.join(dir, fileName), CODE);
    fs.writeFileSync(path.join(dir, '.sameko'), JSON.stringify({ name: 'Weekly Round 12', problems }));
    const slash = dir.split(path.sep).join('/');
    await page.evaluate(async d => { await FileExplorer.openFolder(d); FileExplorer.open(); }, slash);
    await page.locator('#btn-explorer-clock').click();
    await page.locator('#cp-clock-length').fill('2:30');
    await page.locator('#cp-clock-length').press('Enter');
    await page.locator('.cp-clock.running').waitFor();
    for (const [minutes, id, code] of [[9, 'A', 'AC'], [21, 'B', 'AC'], [16, 'D', 'WA']]) {
        await page.evaluate(([m, file, c]) => { FileExplorer.runningClock.startedAt -= m * 60000; return FileExplorer.notifyOjVerdict(file, c); }, [minutes, `${slash}/${id}.cpp`, code]);
        await sleep(400);
    }
    await page.evaluate(f => openFileFromPath(f), `${slash}/C.cpp`);
    await sleep(600);
    await page.locator('#status-clock').click();
    await page.locator('.cp-timer').waitFor();
}

/** A shell tab beside OUTPUT. The prompt is a short one: the real one shows the user's folders. */
async function terminal(page, profile) {
    await openSample(page, profile);
    const id = await page.evaluate(async () => { Dock.show('terminal'); await ShellTerminal.newTerminal(); return ShellTerminal.activeId; });
    const lines = () => page.evaluate(i => ShellTerminal.getLines(i).map(l => l.text).join('\n'), id);
    const ready = async end => { for (let i = 0; i < 100 && !(await lines()).trimEnd().endsWith(end); i++) await sleep(200); };
    await ready('>');
    await page.keyboard.type("function prompt { 'PS contest> ' }; cls\r");
    await ready('PS contest>');
    for (const command of ['git --version', '1..5 | % { "$_ $(Get-Random -Maximum 100)" }']) {
        await page.keyboard.type(command + '\r');
        await sleep(1500);
    }
}

const SCENES = {
    'debug-gallery': { theme: 'kawaii-dark', run: gallery },
    'contest-clock': { theme: 'kawaii-dark', run: contest },
    'terminal': { theme: 'kawaii-dark', run: terminal },
    'debug-pictures': { theme: 'kawaii-dark', run: (p, d) => pictures(p, d, { name: 'bfs.cpp', code: PICTURE_CODE, at: 'dist[1] = 0', pictures: ['adj'], steps: 27, values: 'dist' }) },
    'debug-zh': { theme: 'kawaii-dark', language: 'zh-CN', run: (p, d) => pictures(p, d, { name: 'bfs.cpp', code: PICTURE_CODE, at: 'dist[1] = 0', pictures: ['adj'], steps: 27, values: 'dist' }) },
    'debug-table': { theme: 'kawaii-dark', run: (p, d) => pictures(p, d, { name: 'lcs.cpp', code: TABLE_CODE, at: 'for (int i = 1', pictures: ['dp'], steps: 60 }) },
    'debugger': { theme: 'kawaii-dark', run: debug },
    'welcome-kawaii-dark': { theme: 'kawaii-dark', run: async () => {} },
    'welcome-zh': { theme: 'kawaii-dark', language: 'zh-CN', run: async () => {} },
    'judge-dark': { theme: 'kawaii-dark', run: runTests },
    'judge-light-zh': { theme: 'kawaii-light', language: 'zh-CN', run: runTests },
    'judge-vi': { theme: 'kawaii-dark', language: 'vi', run: runTests },
    'judge-zh': { theme: 'kawaii-dark', language: 'zh-CN', run: runTests },
    'graph-weighted': { theme: 'kawaii-dark', run: (p, d) => graph(p, d, GRAPH, true) },
    'graph-matrix': { theme: 'kawaii-light', run: (p, d) => graph(p, d, MATRIX, false) },
    'graph-zh': { theme: 'kawaii-dark', language: 'zh-CN', run: (p, d) => graph(p, d, GRAPH, true) },
    'marketplace': { theme: 'kawaii-dark', run: async (p, d) => { await openSample(p, d); await p.evaluate(async () => { await ThemeMarketplace.showPage('mine'); ThemeMarketplace.openMarketplace(); }); } },
    'customizer': { theme: 'kawaii-dark', run: customizer },
    'customizer-zh': { theme: 'kawaii-dark', language: 'zh-CN', run: customizer },
    'theme-event-horizon': { theme: 'event-horizon', run: runTests },
    'theme-pixel-night': { theme: 'pixel-night', run: runTests },
    'theme-crimson': { theme: 'crimson', run: runTests },
    'theme-sakura': { theme: 'sakura', run: runTests },
    'theme-plain-dark': { theme: 'plain-dark', run: runTests },
    'customizer-plain-dark': { theme: 'plain-dark', run: customizer },
};

// A welcome-screen shot per builtin theme, the pieces of the themes collage.
for (const theme of ['kawaii-light', 'sakura', 'dracula', 'nord', 'catppuccin-mocha', 'gruvbox-dark', 'monokai', 'crimson', 'event-horizon', 'pixel-night']) {
    SCENES['welcome-' + theme] = { theme, run: async () => {} };
}

async function shoot(name, out) {
    const { theme, language = 'en', run } = SCENES[name];
    const { app, page, profile, pageErrors, close } = await launchApp({ visible: true,
        settings: { appearance: { theme, language }, windowBounds: SIZE, editor: { liveCheck: true } },
    });
    try {
        page.setDefaultTimeout(30000);
        await page.setViewportSize(SIZE);
        await page.waitForFunction(id => ThemeManager.themes.has(id), theme);
        const part = await run(page, profile);   // a locator: only that
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        await sleep(2500);
        await page.mouse.move(0, 0);
        const file = path.join(out, `${name}.png`);
        // The debuggee's console takes the foreground, and an occluded window does not paint.
        await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find(x => x.webContents.getURL().includes('index.html')); w.restore(); w.show(); w.setAlwaysOnTop(true); w.moveTop(); w.focus(); });
        await (part || page).screenshot({ path: file, animations: 'disabled', caret: 'hide', scale: 'css' });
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
