#!/usr/bin/env node
'use strict';

/*
 * The test runner. Every suite is its own script in a child process; one line per suite, and a
 * suite's whole output only when it fails (or with --verbose).
 *
 * Without selectors it runs the unit suites and, of the others, those that cover a file changed
 * since the last commit; --all runs everything. Everything runs below normal priority and the app's
 * windows open off screen (helpers/quiet.js), so the computer stays usable meanwhile.
 *
 * Run with --help for suite selection. A suite prints
 * "  PASS  <name>" / "  FAIL  <name>" lines for its checks and exits non-zero on a failure.
 * To add one: write the script in test/<group>/, then add a line to SUITES. `covers`: the paths it is
 * about; a changed script no suite covers is left to the general gui suite.
 */

const { execFileSync, spawn } = require('child_process');
const os = require('os');
const path = require('path');
const { parseArgs } = require('util');
const ROOT = path.resolve(__dirname, '..');

const SUITES = [
    // unit
    { name: 'theme tokens', group: 'unit', file: 'unit/theme-tokens.js' },
    { name: 'theme manager', group: 'unit', file: 'unit/theme-manager.js' },
    { name: 'customizer state', group: 'unit', file: 'unit/theme-customizer-state.js' },
    { name: 'judge', group: 'unit', file: 'unit/judge.js' },
    { name: 'random checks', group: 'unit', file: 'unit/random-checks.js' },
    { name: 'run checks', group: 'unit', file: 'unit/run-checks.js' },
    { name: 'test row tools unit', group: 'unit', file: 'unit/test-row-tools.js' },
    { name: 'source bundler', group: 'unit', file: 'unit/source-bundler.js' },
    { name: 'debug inline values', group: 'unit', file: 'unit/debug-inline.js' },
    { name: 'debug pictures unit', group: 'unit', file: 'unit/debug-pictures.js' },
    { name: 'editor batch unit', group: 'unit', file: 'unit/editor-batch.js' },
    { name: 'test manager unit', group: 'unit', file: 'unit/test-manager.js' },
    { name: 'test run stop', group: 'unit', file: 'unit/test-run-stop.js' },
    { name: 'test outputs', group: 'unit', file: 'unit/test-outputs.js' },
    { name: 'interactor pipe', group: 'unit', file: 'unit/interactor-pipe.js' },
    { name: 'function prototypes', group: 'unit', file: 'unit/function-prototypes.js' },
    { name: 'code check analysis', group: 'unit', file: 'unit/code-check-analysis.js' },
    { name: 'code check scoring', group: 'unit', file: 'unit/code-check-scoring.js' },
    { name: 'quick fix order', group: 'unit', file: 'unit/quick-fix-order.js' },
    { name: 'dock model', group: 'unit', file: 'unit/dock-model.js' },
    { name: 'ide hours', group: 'unit', file: 'unit/ide-hours.js' },
    { name: 'keymaps', group: 'unit', file: 'unit/keymaps.js' },
    { name: 'session snapshot', group: 'unit', file: 'unit/session-snapshot.js' },
    { name: 'file search', group: 'unit', file: 'unit/file-search.js' },
    { name: 'vscode snippets', group: 'unit', file: 'unit/vscode-snippets.js' },
    { name: 'mi-parser', group: 'unit', file: 'e2e/debugger.js', args: ['--unit'] },
    { name: 'oj bridge', group: 'unit', file: 'unit/oj-bridge.js' },
    { name: 'oj round trip', group: 'unit', file: 'unit/oj-roundtrip.js' },
    { name: 'companion port warning', group: 'unit', file: 'unit/companion-port-warning.js' },
    { name: 'update asset', group: 'unit', file: 'unit/update-asset.js' },
    { name: 'url scheme', group: 'unit', file: 'unit/url-scheme.js' },
    { name: 'theme assets', group: 'unit', file: 'unit/theme-assets.js' },
    { name: 'theme package', group: 'unit', file: 'unit/theme-package.js' },
    { name: 'theme store', group: 'unit', file: 'unit/theme-store.js' },
    { name: 'theme server', group: 'unit', file: 'unit/theme-server.js' },
    { name: 'theme server, failures and orders', group: 'unit', file: 'unit/theme-server-orders.js' },
    { name: 'theme trying', group: 'unit', file: 'unit/theme-trying.js' },
    { name: 'locales', group: 'unit', file: 'unit/locales.js' },
    { name: 'code tools', group: 'unit', file: 'unit/code-tools.js' },
    { name: 'stress orders', group: 'unit', file: 'unit/stress-orders.js' },
    { name: 'contest states', group: 'unit', file: 'unit/contest-states.js' },
    { name: 'theme editing', group: 'unit', file: 'unit/theme-editing.js' },
    { name: 'readme badges', group: 'unit', file: 'unit/badges.js' },
    { name: 'terminal shell', group: 'unit', file: 'unit/terminal-shell.js', covers: ['app/services/terminal/'] },
    { name: 'terminal ui', group: 'unit', file: 'unit/terminal-ui.js', covers: ['src/features/terminal/'] },
    { name: 'css cost', group: 'unit', file: 'unit/css-cost.js', covers: ['src/styles/'] },
    { name: 'renderer globals', group: 'unit', file: 'unit/renderer-globals.js', covers: ['src/'] },
    { name: 'extension', group: 'unit', file: '../extension/test/run.js' },
    { name: 'extension adapters', group: 'unit', file: '../extension/test/adapter-fixtures.js' },
    // gui
    { name: 'gui', group: 'gui', file: 'gui/app.js', fallback: true,
        covers: ['preload.js', 'app/core/', 'app/windows/', 'src/index.html', 'src/renderer/app/core.js', 'src/renderer/app/tabs.js',
            'src/renderer/app/session.js', 'src/renderer/app/settings.js', 'src/renderer/app/shortcuts.js', 'src/renderer/app/build.js'] },
    { name: 'theme customizer gui', group: 'gui', file: 'gui/theme-customizer.js',
        covers: ['src/renderer/ui/theme-', 'src/styles/themes/theme-customizer.css', 'src/renderer/app/appearance.js'] },
    { name: 'theme colours gui', group: 'gui', file: 'gui/theme-colours.js', covers: ['src/renderer/ui/theme-', 'src/renderer/app/build.js'] },
    { name: 'theme store gui', group: 'gui', file: 'gui/theme-store.js',
        covers: ['src/renderer/ui/theme-store.js', 'src/renderer/ui/theme-share.js', 'src/renderer/ui/theme-marketplace.js', 'src/styles/themes/themes-marketplace.css',
            'app/services/theme-store.js', 'app/ipc/theme-store-handlers.js', 'app/shared/theme-', 'theme-server/'] },
    { name: 'checker gui', group: 'gui', file: 'gui/checker.js',
        covers: ['src/renderer/app/checker.js', 'src/renderer/app/stress-test.js', 'src/renderer/app/batch-tests.js', 'app/services/competitive/checker.js', 'app/shared/judge.js'] },
    { name: 'function prototypes gui', group: 'gui', file: 'gui/function-prototypes.js', covers: ['src/features/suggestions/function-prototypes.js'] },
    { name: 'code check gui', group: 'gui', file: 'gui/code-check.js',
        covers: ['src/features/code-check/', 'src/styles/components/code-check.css', 'scripts/build-code-check.js'] },
    { name: 'editor batch gui', group: 'gui', file: 'gui/editor-batch.js',
        covers: ['src/features/suggestions/cpp-', 'src/features/file-explorer/find-in-files.js', 'src/renderer/app/compile-hints.js', 'src/renderer/app/live-check.js', 'app/services/syntax/'] },
    { name: 'run fixes gui', group: 'gui', file: 'gui/run-fixes.js',
        covers: ['src/renderer/app/build.js', 'src/renderer/app/ipc-events.js', 'src/renderer/app/terminal-input.js', 'src/renderer/app/file-watch.js', 'app/services/compiler/'] },
    { name: 'terminal gui', group: 'gui', file: 'gui/terminal.js',
        covers: ['src/features/terminal/', 'src/renderer/app/build.js', 'src/styles/components/shell-terminal.css'] },
    { name: 'test row tools gui', group: 'gui', file: 'gui/test-row-tools.js', covers: ['src/renderer/app/test-row-tools.js', 'src/features/debugger/'] },
    { name: 'debug pictures gui', group: 'gui', file: 'gui/debug-pictures.js', covers: ['src/features/debugger/', 'app/services/debugger/', 'src/styles/components/debug-pictures.css'] },
    { name: 'linked pictures gui', group: 'gui', file: 'gui/debug-linked.js', covers: ['src/features/debugger/debug-pictures.js', 'app/services/debugger/'] },
    { name: 'debug beginner gui', group: 'gui', file: 'gui/debug-beginner.js', covers: ['src/features/debugger/', 'app/services/debugger/'] },
    { name: 'editor actions gui', group: 'gui', file: 'gui/editor-actions.js',
        covers: ['src/renderer/app/core.js', 'src/renderer/app/live-check.js', 'src/renderer/app/tabs.js', 'src/features/terminal/terminal-manager.js', 'src/features/suggestions/', 'app/services/syntax/'] },
    { name: 'input output gui', group: 'gui', file: 'gui/input-output.js',
        covers: ['src/renderer/app/build.js', 'src/renderer/app/batch-tests.js', 'src/renderer/app/companion.js', 'src/renderer/app/session.js', 'src/renderer/app/tabs.js'] },
    { name: 'test manager gui', group: 'gui', file: 'gui/test-manager.js',
        covers: ['src/renderer/app/test-manager.js', 'src/renderer/app/batch-tests.js', 'app/services/competitive/batch-tester.js', 'app/shared/'] },
    { name: 'docking gui', group: 'gui', file: 'gui/docking.js',
        covers: ['src/renderer/app/panel-', 'src/renderer/app/layout.js', 'src/renderer/ui/dock-model.js', 'src/renderer/ui/layout-picker.js',
            'src/styles/components/panel-layout.css', 'src/styles/components/layout-picker.css', 'src/styles/components/islands.css', 'src/styles/themes/theme-dock.css',
            'src/renderer/app/ide-hours.js', 'src/renderer/ui/ide-hours-model.js', 'src/styles/components/ide-hours.css'] },
    { name: 'contest clock gui', group: 'gui', file: 'gui/contest-clock.js', covers: ['src/features/file-explorer/', 'src/styles/themes/theme-contest.css', 'src/styles/components/quick-clock.css', 'src/renderer/app/oj-submit.js'] },
    { name: 'explorer gui', group: 'gui', file: 'gui/explorer.js', covers: ['src/features/file-explorer/', 'src/styles/themes/theme-explorer.css', 'app/ipc/file-handlers.js', 'app/services/folder-watch.js'] },
    { name: 'settings gui', group: 'gui', file: 'gui/settings.js', covers: ['src/renderer/app/settings.js', 'src/styles/components/settings.css', 'src/styles/components/settings-languages.css', 'src/index.html'] },
    { name: 'keybindings gui', group: 'gui', file: 'gui/keybindings.js', covers: ['src/renderer/app/shortcuts.js', 'src/renderer/app/vim-mode.js', 'src/renderer/keymaps.js'] },
    { name: 'split gui', group: 'gui', file: 'gui/split.js', covers: ['src/renderer/app/split.js', 'src/renderer/app/editor-drop.js', 'src/styles/themes/theme-editor.css'] },
    { name: 'vim gui', group: 'gui', file: 'gui/vim.js', covers: ['src/renderer/app/vim-mode.js', 'src/renderer/keymaps.js'] },
    // e2e
    { name: 'gdb e2e', group: 'e2e', file: 'e2e/debugger.js', args: ['--e2e'], covers: ['app/services/debugger/', 'app/ipc/debug-handlers.js'] },
].map((suite, index) => ({ ...suite, id: index + 1, file: path.posix.normalize(`test/${suite.file}`) }));
const GROUPS = ['unit', 'gui', 'e2e'];

function selectSuites(selectors) {
    const groups = selectors.filter(selector => GROUPS.includes(selector));
    const matches = selectors.filter(selector => !GROUPS.includes(selector)).map(selector => {
        if (!selector) throw new Error('Empty suite selector. Run npm test -- --list to see the catalog.');
        if (!/^\d/.test(selector)) {
            return suite => suite.name.includes(selector) || path.basename(suite.file, '.js') === selector ||
                suite.file === selector;
        }
        const range = /^(\d+)(?:-(\d+))?$/.exec(selector);
        const first = Number(range?.[1]);
        const last = Number(range?.[2] ?? range?.[1]);
        if (!range || first < 1 || last < first || last > SUITES.length) {
            throw new Error(`Invalid suite number or range ${selector}. Use 1 through ${SUITES.length} from --list.`);
        }
        return suite => suite.id >= first && suite.id <= last;
    });
    return SUITES.filter(suite => (!groups.length || groups.includes(suite.group)) &&
        (!matches.length || matches.some(match => match(suite))));
}

/** Files changed since the last commit, new ones included; null when git cannot say. */
function changedFiles() {
    try {
        return execFileSync('git', ['status', '--porcelain', '-uall', '-z'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
            .split('\0').filter(Boolean).map(entry => entry.slice(3).replaceAll('\\', '/'));
    } catch (_) {
        return null;
    }
}

function affectedSuites(files) {
    if (!files) return SUITES;
    const picked = new Set(SUITES.filter(suite => suite.group === 'unit'));
    for (const file of files) {
        const hits = SUITES.filter(suite => file === suite.file || suite.covers?.some(prefix => file.startsWith(prefix)));
        // Shared test code can break any of them.
        if (file.startsWith('test/helpers/')) for (const suite of SUITES) if (suite.group === 'gui') hits.push(suite);
        if (!hits.length && /^(app|src)\/.*\.(js|html)$/.test(file) && !file.startsWith('src/renderer/locales/')) {
            hits.push(...SUITES.filter(suite => suite.fallback));
        }
        for (const suite of hits) picked.add(suite);
    }
    return SUITES.filter(suite => picked.has(suite));
}

/** Runs the suites, at most `limit` at a time. */
async function runPool(suites, limit, verbose) {
    const results = [];
    const queue = [...suites];
    await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, async () => {
        while (queue.length) results.push(await runSuite(queue.shift(), verbose));
    }));
    return results;
}

function runSuite(suite, verbose) {
    const t0 = Date.now();
    return new Promise((resolve) => {
        const child = spawn(process.execPath, [path.join(ROOT, suite.file), ...(suite.args || [])],
            { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        child.stdout.on('data', d => { out += d; });
        child.stderr.on('data', d => { out += d; });
        child.on('error', err => { out += String(err); });
        child.on('close', (code) => {
            const pass = (out.match(/^\s*PASS\b/gm) || []).length;
            const fail = (out.match(/^\s*FAIL\b/gm) || []).length;
            const skip = (out.match(/^\s*SKIP\b/gm) || []).length;
            const ok = code === 0;
            const counts = pass + fail ? `${pass} passed${fail ? `, ${fail} failed` : ''}${skip ? `, ${skip} skipped` : ''}` : (ok ? 'ok' : 'failed');
            console.log(`${ok ? 'ok  ' : 'FAIL'}  ${String(suite.id).padStart(2)}  ${suite.group.padEnd(5)} ${suite.name.padEnd(22)} ${counts.padEnd(22)} ${((Date.now() - t0) / 1000).toFixed(1)}s`);
            if (verbose) console.log(out.trimEnd().replace(/^/gm, '      ') + '\n');
            resolve({ name: suite.name, ok, out });
        });
    });
}

async function main() {
    const { values, positionals } = parseArgs({
        allowPositionals: true,
        options: {
            help: { type: 'boolean', short: 'h' },
            list: { type: 'boolean' },
            all: { type: 'boolean' },
            verbose: { type: 'boolean', short: 'v' },
            parallel: { type: 'boolean' },
        },
    });

    if (values.help) {
        console.log(`Usage: npm test -- [unit|gui|e2e] [name|number|first-last ...] [options]
With no selectors, run the unit suites and those that cover a file changed since the last commit.
Multiple selectors match any name or number within the selected groups.
  --all       Run every suite (npm run test:all)
  --list      Show suite numbers and files for this selection without running tests
  -v          Show each suite's output (--verbose)
  --parallel  Run selected GUI suites together (uses more memory)
  -h          Show this help (--help)`);
        return;
    }

    const picked = positionals.length || values.all || values.list
        ? selectSuites(positionals.map(selector => selector.trim().toLowerCase().replaceAll('\\', '/')))
        : affectedSuites(changedFiles());
    if (!picked.length) {
        throw new Error(`No suites match ${positionals.join(' ')}. Run npm test -- --list to see the catalog.`);
    }

    if (values.list) {
        for (const suite of picked) {
            const args = suite.args?.join(' ') ?? '';
            console.log(`${String(suite.id).padStart(2)}  ${suite.group.padEnd(5)} ${suite.name.padEnd(22)} ${suite.file}${args ? ' ' + args : ''}`);
        }
        return;
    }

    // Unit suites first (fast, and a broken build is caught before Electron starts), a few at a
    // time. Then the others one by one, so only one app (~500 MB) runs at once. --parallel runs
    // every gui suite at once. What a suite starts inherits the priority.
    const { parallel, verbose } = values;
    try { os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (_) { /* not allowed here */ }
    const stages = [picked.filter(s => s.group === 'unit'), picked.filter(s => s.group !== 'unit')].filter(st => st.length);
    const t0 = Date.now();
    const failures = [];
    console.log(`Running ${picked.length} of ${SUITES.length} suites`
        + (positionals.length || picked.length === SUITES.length ? '' : ' (npm run test:all for every one)'));
    for (const stage of stages) {
        if (failures.length) { console.log(`skipped ${stage.length} suite(s): an earlier stage failed`); break; }
        const gui = stage.filter(s => s.group === 'gui');
        if (gui.length) {
            execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-monaco.js'), '--if-stale'],
                { cwd: ROOT, stdio: 'inherit' });
        }
        const limit = stage[0].group === 'unit' ? 4 : parallel ? stage.length : 1;
        const results = await runPool(stage, limit, verbose);
        failures.push(...results.filter(r => !r.ok));
    }
    if (!verbose) for (const f of failures) console.log(`\n===== ${f.name} =====\n${f.out.trimEnd()}`);
    console.log(`\n${failures.length ? 'FAILED' : 'all passed'} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    process.exitCode = failures.length ? 1 : 0;
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
