'use strict';

// Real module Worker and offline WASM through app://. Includes unsaved and split tabs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launchApp, checker } = require('../helpers/app');

const team = {
    format: 'sameko-codecheck', version: 1, name: 'Team rules',
    metric: 'cc', callList: 'none', extraCalls: ['scanf'], scoring: true,
    rules: { complexity: { limit: 8 }, trailing: { enabled: true } },
    bands: [{ max: 8, points: 0 }, { max: 12, points: 3 }, { max: 18, points: 6 }, { max: null, points: null }]
};

const sample = [
    'int Pick(int x) {',
    '    switch (x) {',
    ...Array.from({ length: 10 }, (_, i) => '        case ' + i + ': return ' + i + ';'),
    '        default: return 0;',
    '    }',
    '}',
    'int main() {',
    '    int x;',
    '    scanf("%d", &x);',
    '    return Pick(x);',
    '}'
].join('\n');

async function main() {
    const t = checker();
    const { app, page, profile, close, pageErrors } = await launchApp({ settings: {
        editor: { intellisense: false }, appearance: { language: 'zh-CN' }, panels: {}
    } });
    page.setDefaultTimeout(6000);
    const ui = selector => page.locator('#code-check-panel ' + selector);
    const tab = view => page.locator(`#dock-bottom .panel-title[data-panel="${view}"]`);
    const badge = page.locator('#dock-bottom #code-check-count');
    const requests = () => page.evaluate(() => window.checkRequests);
    const score = () => ui('.cc-score b').innerText();
    const settings = () => page.locator('#code-check-config').click();
    const importJSON = async data => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), ui('#cc-import').click()]);
        await chooser.setFiles({ name: 'team.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) });
    };
    const importTeam = async () => {
        await importJSON(team);
        await ui('[name="preset"] option[value="imported"]:checked').waitFor({ state: 'attached' });
    };
    const save = async () => {
        await ui('#cc-save').click();
        await ui('#cc-settings').waitFor({ state: 'detached' });
    };
    const savedConfig = () => page.evaluate(() => settingsFromSaved(window.electronAPI.loadSettings()).codeCheck);
    const checkUnscored = async () => {
        assert.equal(await ui('.cc-score').isVisible(), false);
        assert.equal(await ui('.cc-issue b:visible').count(), 0);
        assert.doesNotMatch(await page.locator('#code-check-panel').innerText(), /预计扣分|分值/);
    };
    const markers = () => page.evaluate(() => monaco.editor.getModelMarkers({
        resource: getActiveEditor().getModel().uri, owner: 'code-check'
    }).map(m => [m.source, m.startLineNumber, m.startColumn]));
    try {
        const id = await page.evaluate(() => {
            // Count requests to the real worker, including superseded ones a final result would hide.
            window.checkRequests = 0;
            const post = Worker.prototype.postMessage;
            Worker.prototype.postMessage = function (data, ...args) {
                if (Number.isInteger(data?.id) && typeof data.source === 'string') ++window.checkRequests;
                return post.call(this, data, ...args);
            };
            newFile('cpp');
            getActiveEditor().setValue('int Pick(int x) { if (x = 1) { return x; } return 0; }');
            return getPreferredTabId();
        });
        await t.check('the collapsed bottom row offers CodeCheck before its first analysis', async () => {
            assert.equal(await page.locator('#dock-bottom.collapsed').isVisible(), true);
            for (const view of ['problems', 'tests', 'codeCheck']) assert.equal(await tab(view).isVisible(), true);
            assert.equal(await requests(), 0);
            await tab('codeCheck').click();
            await ui('.cc-issue').first().waitFor();
            assert.equal(await requests(), 1);
            assert.equal(await badge.innerText(), '1');
        });
        await t.check('switching panels keeps the badge and reuses unchanged results', async () => {
            const before = await requests();
            await tab('problems').click();
            assert.equal(await page.locator('#code-check-panel').isVisible(), false);
            assert.equal(await badge.isVisible(), true);
            assert.equal(await badge.innerText(), '1');
            await tab('codeCheck').click();
            await ui('.cc-issue').first().waitFor();
            assert.equal(await requests(), before);
            assert.equal((await markers()).length, 1);
        });
        await t.check('the visible panel follows the active file and caches each model separately', async () => {
            const before = await requests();
            const other = await page.evaluate(() => {
                newFile('cpp');
                return getPreferredTabId();
            });
            await ui('[data-peak="cc"]').waitFor();
            assert.equal(await requests(), before + 1);
            await page.evaluate(first => setActive(first), id);
            await ui('.cc-issue').first().waitFor();
            assert.equal(await badge.innerText(), '1');
            assert.equal(await requests(), before + 1);
            await page.evaluate(second => closeTab(second), other);
        });
        await t.check('editing with live checks off waits until the panel is shown again', async () => {
            const before = await requests();
            await page.evaluate(() => getActiveEditor().setValue('int Pick(int x) { return x ? x : 0; }'));
            await page.waitForTimeout(650); // Longer than the default live delay.
            assert.equal(await requests(), before);
            assert.equal(await badge.isVisible(), false);
            assert.deepEqual(await markers(), []);
            await tab('problems').click();
            await tab('codeCheck').click();
            await ui('[data-peak="cc"]').waitFor();
            assert.equal(await requests(), before + 1);
            assert.match(await ui('[data-peak="cc"]').innerText(), /2\s*\/\s*20/);
            assert.equal(await ui('.cc-issue').count(), 0);
        });
        await t.check('the View menu restores the hidden bottom panel without a fresh request', async () => {
            const before = await requests();
            await page.locator('#dock-bottom .panel-close').click();
            assert.equal(await tab('codeCheck').isVisible(), false);
            await page.locator('[data-menu="view"]').click();
            await page.locator('#menu-panels [data-view="codeCheck"]').click();
            await page.evaluate(() => closeMenus());
            await ui('[data-peak="cc"]').waitFor();
            assert.equal(await requests(), before);
        });
        await t.check('manual checks load on demand and preserve syntax diagnostics', async () => {
            await tab('problems').click();
            await page.evaluate(source => {
                const model = getActiveEditor().getModel();
                model.setValue(source);
                monaco.editor.setModelMarkers(model, 'live-check', [{
                    message: 'diagnostic', severity: monaco.MarkerSeverity.Warning,
                    startLineNumber: 2, startColumn: 5, endLineNumber: 2, endColumn: 11
                }]);
            }, sample);
            assert.equal(await page.locator('#code-check-panel').isVisible(), false);
            assert.ok(await page.evaluate(() => getActiveEditor().getAction('sameko-code-check')?.isSupported()));
            assert.deepEqual(await markers(), []);
            const before = await requests();
            await page.locator('[data-menu="run"]').click();
            await page.locator('#menu-run [data-action="codecheck"]').click();
            await ui('[data-peak="cc"]').waitFor();
            assert.equal(await requests(), before + 1);
            await checkUnscored();
            assert.match(await ui('[data-peak="cc"]').innerText(), /11\s*\/\s*20/);
            assert.deepEqual(await markers(), []);
            assert.equal(await page.evaluate(() => monaco.editor.getModelMarkers({ owner: 'live-check' }).length), 1);
            assert.equal(await page.evaluate(() => App.problems.length), 0);
        });
        await t.check('standard checks use one editable limit and no scoring controls by default', async () => {
            await settings();
            assert.deepEqual(await ui('[name="preset"] option').evaluateAll(items => items.map(o => o.value)), ['standard', 'competitive']);
            assert.equal(await ui('[name="preset"]').inputValue(), 'standard');
            assert.equal(await ui('[name="callList"]').inputValue(), 'standard');
            assert.equal(await ui('[name="scoring"]').isChecked(), false);
            assert.equal(await ui('.cc-bands').isVisible(), false);
            assert.equal(await ui('[name="dangerous.score"]').isVisible(), false);
            assert.equal(await ui('[name="dangerous.points"]').isVisible(), false);
            await checkUnscored();
            // A hidden grading range must never cap a plain threshold.
            await ui('[name="complexity.limit"]').fill('50');
            await save();
            assert.equal((await savedConfig()).rules.complexity.limit, 50);
            await settings();
            await ui('[name="complexity.limit"]').fill('10');
            await save();
            assert.equal((await savedConfig()).rules.complexity.limit, 10);
            assert.deepEqual(await markers(), [['CodeCheck', 1, 5]]);
            await checkUnscored();
        });
        await t.check('the call list and scoring can change independently of the preset', async () => {
            await settings();
            await ui('[name="callList"]').selectOption('none');
            await ui('[name="extraCalls"]').fill('scanf');
            await ui('[name="scoring"]').check();
            await ui('[name="complexity.score"]').uncheck();
            await ui('[name="dangerous.score"]').check();
            await ui('[name="dangerous.points"]').fill('2');
            await save();
            assert.equal(await score(), '−2');
            const config = await savedConfig();
            assert.equal(config.preset, 'standard');
            assert.equal(config.scoring, true);
            assert.equal(config.callList, 'none');
            await settings();
            await ui('[name="scoring"]').uncheck();
            await save();
            assert.equal((await savedConfig()).scoring, false);
            assert.deepEqual(await markers(), [['CodeCheck', 1, 5], ['CodeCheck', 18, 5]]);
            await checkUnscored();
        });
        await t.check('a rejected import preserves the draft and Cancel discards a valid import', async () => {
            const previous = await savedConfig();
            await settings();
            await ui('[name="delay"]').fill('700');
            await importJSON({ ...team, version: 999 });
            await page.locator('#status-bar.error #status').filter({ hasText: 'CodeCheck JSON' }).waitFor();
            assert.equal(await ui('[name="preset"]').inputValue(), 'standard');
            assert.equal(await ui('[name="delay"]').inputValue(), '700');
            await importTeam();
            assert.equal(await ui('[name="delay"]').inputValue(), '700');
            await ui('#cc-cancel').click();
            assert.deepEqual(await savedConfig(), previous);
            await checkUnscored();
        });
        await t.check('importing and saving a named profile updates existing results without another parse', async () => {
            const before = await requests();
            await settings();
            await importTeam();
            assert.ok((await ui('[name="preset"] option:checked').textContent()).includes(team.name));
            assert.equal(await ui('[name="complexity.limit"]').inputValue(), '8');
            assert.equal(await ui('[name="scoring"]').isChecked(), true);
            assert.equal(await ui('[name="callList"]').inputValue(), 'none');
            await save();
            assert.equal(await requests(), before);
            assert.equal(await score(), '−4');
            assert.deepEqual(await markers(), [['CodeCheck', 1, 5], ['CodeCheck', 18, 5]]);
            assert.match(await ui('.cc-issue').last().innerText(), /scanf.*危险函数/);
        });
        await t.check('a finding, a function and a maximum navigate without changing the code', async () => {
            const position = () => page.evaluate(() => getActiveEditor().getPosition().lineNumber);
            await ui('.cc-issue').last().click();
            assert.equal(await position(), 18);
            await ui('[data-cc-view="functions"]').click();
            assert.equal(await ui('.cc-function').count(), 2);
            await ui('.cc-function').last().click();
            assert.equal(await position(), 16);
            await ui('[data-peak="cc"]').click();
            assert.equal(await position(), 1);
            assert.equal(await page.evaluate(() => getActiveEditor().getValue().replaceAll('\r', '')), sample);
            await ui('[data-cc-view="issues"]').click();
        });
        await t.check('export writes the edited rules without applying changes or sharing editor preferences', async () => {
            const target = path.join(profile, 'exported.json');
            await app.evaluate(({ dialog }, filePath) => {
                dialog.showSaveDialog = async () => ({ filePath });
            }, target);
            await settings();
            await ui('[name="length.limit"]').fill('80');
            await ui('#cc-export').click();
            await page.locator('#status-bar.success #status').filter({ hasText: 'CodeCheck' }).waitFor();
            await ui('#cc-cancel').click();
            const exported = JSON.parse(fs.readFileSync(target, 'utf8'));
            assert.equal(exported.name, team.name);
            assert.equal(exported.rules.length.limit, 80);
            assert.deepEqual(exported.bands, team.bands);
            for (const key of ['live', 'markers', 'delay', 'imported']) assert.ok(!Object.hasOwn(exported, key));
            assert.equal((await savedConfig()).rules.length.limit, 100);
        });
        await t.check('settings save, rescore and hide markers while keeping the original profile', async () => {
            await settings();
            await ui('[name="metric"]').selectOption('cca');
            await ui('[name="markers"]').uncheck();
            await ui('[name="live"]').check();
            await ui('[name="delay"]').fill('100');
            await ui('[name="extraCalls"]').fill('Pick, scanf, Pick');
            await ui('[name="bandPoints3"]').fill('7');
            await save();
            assert.equal(await score(), '−2');
            assert.match(await ui('.cc-issue').last().innerText(), /Pick.*自定义/);
            assert.deepEqual(await markers(), []);
            const saved = await savedConfig();
            assert.equal(saved.preset, 'imported');
            assert.equal(saved.imported.name, team.name);
            assert.deepEqual(saved.imported.extraCalls, team.extraCalls);
            assert.equal(saved.scoring, true);
            assert.equal(saved.metric, 'cca');
            assert.equal(saved.live, true);
            assert.equal(saved.bands[3].points, 7);
            assert.deepEqual(saved.extraCalls, ['Pick', 'scanf']);
        });
        await t.check('live edits keep only the newest version and follow split focus', async () => {
            await page.evaluate(first => {
                newFile('cpp');
                getActiveEditor().setValue('int Old() { if (a = 1); }');
                getActiveEditor().setValue('int Latest() { return 0; }');
                openSplit({ tabId: first });
            }, id);
            await page.waitForFunction(() => document.querySelector('.cc-score b')?.innerText === '0');
            await page.evaluate(() => focusEditorPane(2));
            assert.equal(await score(), '−2');
            await ui('.cc-issue').first().click();
            assert.deepEqual(await page.evaluate(() => [App.activeEditor, getPreferredTabId(), App.editor2.getPosition().lineNumber]), [2, id, 18]);
            await page.evaluate(() => {
                closeSplit({ keep: 2 });
                getActiveEditor().setValue('int Test() {\n' + 'if (n) { ++n; }\n'.repeat(20) + '}');
            });
            await page.waitForFunction(() => document.querySelector('.cc-score b')?.innerText === '−7');
        });
        await t.check('reset restores standard checks and a high CC has no deduction by default', async () => {
            await settings();
            await ui('#cc-reset').click();
            assert.equal(await ui('[name="preset"]').inputValue(), 'standard');
            assert.equal(await ui('[name="scoring"]').isChecked(), false);
            assert.equal(await ui('[name="complexity.limit"]').inputValue(), '20');
            await save();
            await page.locator('#code-check-run').click();
            await ui('.cc-issue').waitFor();
            assert.equal((await markers()).length, 1);
            await checkUnscored();
            assert.doesNotMatch(await page.locator('#code-check-panel').innerText(), /\?/);
        });
        await t.check('unknown deductions in a custom profile and a switch to a non-code document', async () => {
            await settings();
            await importTeam();
            await save();
            assert.equal(await score(), '?');
            assert.equal((await markers()).length, 1);
            await page.evaluate(() => {
                const tab = getTabForModel(getActiveEditor().getModel());
                tab.name = 'notes.md';
                renderTabs();
            });
            assert.deepEqual(await markers(), []);
            assert.equal(await page.locator('#code-check-run').isDisabled(), true);
            assert.equal(await ui('.cc-issue').count(), 0);
            assert.deepEqual(pageErrors, []);
        });
        await t.check('the cap on Monaco decorations never truncates the report or deduction', async () => {
            await tab('problems').click();
            const before = await requests();
            await page.evaluate(() => {
                newFile('cpp');
                getActiveEditor().setValue('// trailing space \n'.repeat(501));
                return getActiveEditor().getAction('sameko-code-check').run();
            });
            assert.equal(await score(), '−501');
            assert.equal(await requests(), before + 1);
            assert.equal((await markers()).length, 500);
            assert.match(await ui('.cc-notes').innerText(), /500/);
            assert.equal(await ui('.cc-issue').count(), 100);
            await ui('#cc-more').click();
            assert.equal(await ui('.cc-issue').count(), 200);
            await page.evaluate(() => {
                getActiveEditor().setValue('void Broken() { if(a && ) { Work(); } }');
                return CodeCheck.runFull();
            });
            assert.equal(await score(), '?');
            assert.deepEqual(await markers(), []);
            assert.deepEqual(pageErrors, []);
        });
        await t.check('the dock layout and a previously imported profile survive a reload', async () => {
            await settings();
            await ui('[name="preset"]').selectOption('standard');
            assert.equal(await ui('[name="extraCalls"]').inputValue(), '');
            await save();
            await tab('problems').click();
            await page.evaluate(() => saveSettings());
            await page.reload();
            await page.waitForFunction(() => typeof App !== 'undefined' && App.ready);
            await page.evaluate(() => newFile('cpp'));
            assert.equal(await tab('codeCheck').isVisible(), true);
            assert.equal(await page.locator('#code-check-panel').isVisible(), false);
            await tab('codeCheck').click();
            await settings();
            assert.equal(await ui('[name="preset"]').inputValue(), 'standard');
            await ui('[name="preset"]').selectOption('imported');
            assert.equal(await ui('[name="extraCalls"]').inputValue(), 'scanf');
            assert.equal(await ui('[name="complexity.limit"]').inputValue(), '8');
            await save();
            assert.equal((await savedConfig()).preset, 'imported');
            assert.deepEqual(pageErrors, []);
        });
    } finally {
        await close();
    }
    t.finish();
}

main().catch(error => { console.error(error); process.exitCode = 1; });
