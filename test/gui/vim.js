#!/usr/bin/env node
'use strict';

/*
 * Vim Mode: the commands listed in Settings › Keybindings do what the list says, in the real app.
 *   node test/gui/vim.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchApp, checker } = require('../helpers/app');
const K = require('../../src/renderer/keymaps.js');

const TEXT = ['one two three', 'foo(bar, baz);', 'int n = 41;', '', 'last "quoted" line', ...Array.from({ length: 200 }, (_, i) => 'row ' + i)].join('\n');

async function main() {
    const t = checker();
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-vim-')));
    const P = dir.split(path.sep).join('/');
    for (const name of ['alpha.cpp', 'bravo.cpp', 'charlie.cpp']) fs.writeFileSync(path.join(dir, name), TEXT);
    const { page, pageErrors, close } = await launchApp({ settings: { appearance: { theme: 'kawaii-dark', language: 'en' }, editor: { vimMode: true } } });
    page.setDefaultTimeout(8000);

    /** Starts over: alpha and bravo open on their text, alpha active, Normal mode at 1:1. */
    const reset = async (names = ['bravo.cpp', 'alpha.cpp']) => {
        await page.keyboard.press('Escape');
        await page.evaluate(async ({ names, P, TEXT }) => {
            if (App.isSplit) closeSplit();
            for (const tab of [...App.tabs]) await closeTab(tab.id, { quiet: true });
            for (const name of names) await openFileFromPath(`${P}/${name}`);
            await ensureMonaco();
            App.editor.getModel().setValue(TEXT);
            App.editor.setPosition({ lineNumber: 1, column: 1 });
            App.editor.setScrollTop(0);
            App.editor.focus();
        }, { names, P, TEXT });
        await page.waitForFunction(() => vimEditors.size > 0);
        await page.keyboard.press('Escape');
    };
    /** 'dd', 'ciw' … typed; <C-d>, <Esc>, <CR> pressed. */
    const type = async keys => {
        for (const key of keys.match(/<[^>]+>|./g)) {
            const named = /^<(.+)>$/.exec(key);
            if (named) await page.keyboard.press(named[1].replace('C-', 'Control+').replace('CR', 'Enter').replace('Esc', 'Escape'));
            else await page.keyboard.type(key);
        }
        await page.waitForTimeout(60);
    };
    const line = n => page.evaluate(i => App.editor.getModel().getLineContent(i), n);
    const at = () => page.evaluate(() => { const { lineNumber, column } = App.editor.getPosition(); return `${lineNumber}:${column}`; });
    const names = () => page.evaluate(() => App.tabs.map(tab => tab.name));
    const panes = () => page.evaluate(() => {
        const name = id => App.tabs.find(tab => tab.id === id)?.name;
        return App.isSplit ? [App.splitDirection, name(App.activeTabId), name(App.splitTabId), App.activeEditor] : name(App.activeTabId);
    });
    const until = async (read, expected) => {
        for (let i = 0; i < 40; i++) {
            try { assert.deepEqual(await read(), expected); return; } catch (_) { await page.waitForTimeout(50); }
        }
        assert.deepEqual(await read(), expected);
    };

    try {
        await t.check('the Vim profile lists the commands first, to look up but not to change; other profiles do not', async () => {
            await page.evaluate(() => { openSettings(); document.querySelector('.settings-tab[data-tab="keybindings"]').click(); });
            const shown = () => page.evaluate(() => [...document.querySelectorAll('.keybinding-item')].filter(row => !row.hidden)
                .map(row => [row.querySelector('.keybinding-key').textContent, row.querySelector('.keybinding-name').textContent, row.matches('.fixed')]));
            const listed = Object.values(K.VIM_COMMANDS).flat();
            assert.deepEqual((await shown()).filter(row => row[2]).map(row => row.slice(0, 2)), listed);
            assert.equal((await shown())[0][2], true);
            assert.equal(await page.locator('.keybinding-item.fixed button').count(), 0);
            for (const [query, keys] of [['gcc', 'gcc gc'], ['half a page', 'Ctrl+D Ctrl+U'], [':make', ':make']]) {
                await page.locator('#keybindings-filter').fill(query);
                assert.ok((await shown()).some(row => row[0] === keys), query);
            }
            await page.evaluate(() => { clearKeybindingFilter(); I18n.setLanguage('vi'); });
            const wide = await page.evaluate(() => [...document.querySelectorAll('.keybinding-item.fixed')].filter(row => row.scrollWidth > row.clientWidth
                || row.querySelector('.keybinding-name').scrollWidth > row.querySelector('.keybinding-name').clientWidth).map(row => row.textContent));
            assert.deepEqual(wide, [], 'nothing is cut off in Vietnamese');
            assert.equal(await page.locator('.keybinding-item.fixed .keybinding-name').first().textContent(), 'Trái, xuống, lên, phải');
            await page.evaluate(() => { I18n.setLanguage('en'); setKeymap('default'); });
            assert.equal(await page.locator('.keybinding-item.fixed').count(), 0);
            await page.evaluate(() => { setKeymap('vim'); closeSettings(); });
        });

        await t.check('moving', async () => {
            await reset();
            for (const [keys, where] of [['l', '1:2'], ['h', '1:1'], ['j', '2:1'], ['k', '1:1'], ['w', '1:5'], ['b', '1:1'], ['e', '1:3'], ['$', '1:13'], ['0', '1:1'], ['w0^', '1:1'],
                ['ft', '1:5'], [';', '1:9'], [',', '1:5'], ['0te', '1:2'], ['G', '205:1'], ['gg', '1:1'], ['42G', '42:1'], ['gg}', '4:1'], ['{', '1:1'],
                ['jfb', '2:5'], ['F(%', '2:13'], ['gg', '1:1'], ['ma', '1:1'], ['20G`a', '1:1'], ['50G<C-o>', '1:1'], ['<C-i>', '50:1']]) {
                await type(keys);
                assert.equal(await at(), where, keys);
            }
            for (const [there, back] of [['<C-d>', '<C-u>'], ['<C-f>', '<C-b>']]) {
                await type('gg' + there);
                const down = parseInt(await at(), 10);
                assert.ok(down > 8, there + ' ' + down);
                await type(back);
                assert.ok(parseInt(await at(), 10) < down, back);
            }
            const tops = [];
            for (const keys of ['100Gzt', 'zz', 'zb']) { await type(keys); tops.push(await page.evaluate(() => App.editor.getScrollTop())); }
            assert.ok(tops[0] > tops[1] && tops[1] > tops[2], 'zt zz zb ' + tops);
            const rows = [];
            for (const keys of ['H', 'M', 'L']) { await type(keys); rows.push(parseInt(await at(), 10)); }
            assert.ok(rows[0] < rows[1] && rows[1] < rows[2], 'H M L ' + rows);
        });

        await t.check('editing', async () => {
            for (const [keys, first, second] of [
                ['iX<Esc>', 'Xone two three'], ['aX<Esc>', 'oXne two three'], ['wIX<Esc>', 'Xone two three'], ['AX<Esc>', 'one two threeX'],
                ['oX<C-[>', 'one two three', 'X'], ['OX<Esc>', 'X', 'one two three'], ['x', 'ne two three'], ['rZ', 'Zne two three'], ['~', 'One two three'],
                ['dw', 'two three'], ['ccX<Esc>', 'X', 'foo(bar, baz);'], ['dd', 'foo(bar, baz);'], ['yyp', 'one two three', 'one two three'], ['ddP', 'one two three'],
                ['wciwX<Esc>', 'one X three'], ['jfrci(X<Esc>', 'one two three', 'foo(X);'], ['ddu', 'one two three'], ['ddu<C-r>', 'foo(bar, baz);'], ['x.', 'e two three'],
                ['>>', '    one two three'], ['>><<', 'one two three'], ['==', 'one two three'], ['J', 'one two three foo(bar, baz);', 'int n = 41;'],
                ['ved', ' two three'], ['Vjd', 'int n = 41;'], ['<C-v>jld', 'e two three', 'o(bar, baz);'], ['"ayyj"ap', 'one two three', 'foo(bar, baz);'],
                ['qaxq@a', 'e two three'], ['gcc', '// one two three'], ['Vjgc', '// one two three', '// foo(bar, baz);'], ['gccgcc', 'one two three']
            ]) {
                await reset();
                await type(keys);
                assert.equal(await line(1), first, keys);
                if (second !== undefined) assert.equal(await line(2), second, keys);
                assert.match(await page.locator('#vim-status').textContent(), /NORMAL/, keys);
            }
            await reset();
            await type('jj<C-a>');
            assert.equal(await line(3), 'int n = 42;');
            await type('<C-x><C-x>');
            assert.equal(await line(3), 'int n = 40;');
            await type('jjfqci"X<Esc>');
            assert.equal(await line(5), 'last "X" line');
        });

        await t.check('searching', async () => {
            await reset();
            await type('/row<CR>');
            assert.equal(await at(), '6:1');
            for (const [keys, where] of [['n', '7:1'], ['N', '6:1'], ['*', '7:1'], ['#', '6:1'], ['?two<CR>', '1:5']]) {
                await type(keys);
                assert.equal(await at(), where, keys);
            }
            await type(':%s/row/ROW/g<CR>');
            assert.equal(await line(6), 'ROW 0');
            assert.equal(await line(205), 'ROW 199');
            await type(':noh<CR>');
        });

        await t.check('the code commands reach the editor and the app', async () => {
            await reset();
            const ran = await page.evaluate(() => {
                window.ran = [];
                const actions = ['editor.action.showHover', 'editor.action.marker.next', 'editor.action.marker.prev', 'editor.toggleFold', 'editor.unfoldAll', 'editor.foldAll'];
                window.wasAction = App.editor.getAction;
                const missing = actions.filter(id => !App.editor.getAction(id));
                App.editor.getAction = id => (actions.includes(id) ? { run: () => window.ran.push(id) } : window.wasAction.call(App.editor, id));
                window.wasTrigger = App.editor.trigger;
                App.editor.trigger = (source, id, ...rest) => (/revealDefinition|referenceSearch/.test(id) ? window.ran.push(id) : window.wasTrigger.call(App.editor, source, id, ...rest));
                window.wasCompile = ACTION_HANDLERS.compile;
                ACTION_HANDLERS.compile = () => window.ran.push('compile');
                return missing;
            });
            assert.deepEqual(ran, [], 'the bundle has these actions');
            await type('gdgrK]d[dzazRzM:make<CR>');
            await until(() => page.evaluate(() => window.ran), ['editor.action.revealDefinition', 'editor.action.referenceSearch.trigger', 'editor.action.showHover',
                'editor.action.marker.next', 'editor.action.marker.prev', 'editor.toggleFold', 'editor.unfoldAll', 'editor.foldAll', 'compile']);
            assert.equal(await line(1), 'one two three');
            await page.evaluate(() => { App.editor.getAction = window.wasAction; App.editor.trigger = window.wasTrigger; ACTION_HANDLERS.compile = window.wasCompile; });
        });

        await t.check('files: save, open, next and previous, new', async () => {
            await reset();
            await type('x:w<CR>');
            await until(() => fs.readFileSync(path.join(dir, 'alpha.cpp'), 'utf8').split('\n')[0], 'ne two three');
            await type('x:bn<CR>');
            await until(panes, 'bravo.cpp');
            await type('gT');
            await until(panes, 'alpha.cpp');
            await type('gt');
            await until(panes, 'bravo.cpp');
            await type('x');
            await type(':wa<CR>');
            await until(() => ['alpha.cpp', 'bravo.cpp'].map(name => fs.readFileSync(path.join(dir, name), 'utf8').split('\n')[0]), ['e two three', 'ne two three']);
            await until(() => page.evaluate(() => App.tabs.some(tab => tab.modified)), false);
            await type(':bp<CR>');
            await until(panes, 'alpha.cpp');
            await type(':e charlie.cpp<CR>');
            await until(panes, 'charlie.cpp');
            await until(() => page.evaluate(() => App.editor.hasTextFocus()), true);
            await type(`:e ${P}/bravo.cpp<CR>`);
            await until(panes, 'bravo.cpp');
            await type(':e nothing.cpp<CR>');
            await page.waitForTimeout(200);
            assert.deepEqual(await names(), ['bravo.cpp', 'alpha.cpp', 'charlie.cpp']);
            await type(':tabnew<CR>');
            await until(names, ['bravo.cpp', 'alpha.cpp', 'charlie.cpp', 'untitled.cpp']);
        });

        await t.check('closing: :q, :x, :wqa', async () => {
            await reset(['charlie.cpp', 'bravo.cpp', 'alpha.cpp']);
            await page.evaluate(() => save());
            await type(':q<CR>');
            await until(names, ['charlie.cpp', 'bravo.cpp']);
            await page.evaluate(() => App.editor.focus());
            await type('rQ:x<CR>');
            await until(names, ['charlie.cpp']);
            assert.equal(fs.readFileSync(path.join(dir, 'bravo.cpp'), 'utf8')[0], 'Q');
            await page.evaluate(() => App.editor.focus());
            await type('rQ:wqa<CR>');
            await until(names, []);
            assert.equal(fs.readFileSync(path.join(dir, 'charlie.cpp'), 'utf8')[0], 'Q');
        });

        await t.check('panes: :sp, :vs and Ctrl+W', async () => {
            await reset();
            await type(':vs<CR>');
            await until(panes, ['row', 'alpha.cpp', 'alpha.cpp', 1]);
            for (const [keys, expected] of [
                ['<C-w>l', ['row', 'alpha.cpp', 'alpha.cpp', 2]], ['<C-w>j', ['row', 'alpha.cpp', 'alpha.cpp', 2]], ['<C-w>h', ['row', 'alpha.cpp', 'alpha.cpp', 1]],
                ['<C-w><C-w>', ['row', 'alpha.cpp', 'alpha.cpp', 2]], [':e bravo.cpp<CR>', ['row', 'alpha.cpp', 'bravo.cpp', 2]], ['<C-w>x', ['row', 'bravo.cpp', 'alpha.cpp', 2]],
                ['<C-w>s', ['column', 'bravo.cpp', 'alpha.cpp', 2]], ['<C-w>k', ['column', 'bravo.cpp', 'alpha.cpp', 1]], ['<C-w>w', ['column', 'bravo.cpp', 'alpha.cpp', 2]],
                ['<C-w>c', 'bravo.cpp'], ['<C-w>v', ['row', 'bravo.cpp', 'bravo.cpp', 1]], [':sp charlie.cpp<CR>', ['column', 'bravo.cpp', 'charlie.cpp', 2]], ['<C-w>o', 'charlie.cpp']
            ]) {
                await type(keys);
                await until(panes, expected);
                const focused = await page.evaluate(() => getActiveEditor().hasTextFocus());
                assert.equal(focused, true, keys + ' keeps the focus in the editor');
                assert.match(await page.locator('#vim-status').textContent(), /NORMAL/, keys);
            }
            await type('<C-w>v<C-w>=');
            assert.equal(await page.evaluate(() => App.splitRatio), 0.5);
            assert.doesNotMatch(await page.locator('#vim-status').textContent(), /VISUAL/);
        });

        await t.check('no page errors', () => assert.deepEqual(pageErrors, []));
    } finally {
        await close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
    t.finish();
}

main().catch(error => { console.error(error); process.exit(1); });
