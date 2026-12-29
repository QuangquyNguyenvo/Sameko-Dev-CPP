'use strict';

/*
 * The Theme Marketplace in the real app: its community page, search, kinds and tags, putting a theme on
 * and undoing it, updating and deleting one, a store that is gone or turned hostile, and sharing a theme
 * and opening its file again. The server is theme-server/, running on this computer (helpers/theme-server.js).
 *   node test/gui/theme-store.js
 */

const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { launchApp, checker, ROOT } = require('../helpers/app');
const { KEYS, startThemeServer } = require('../helpers/theme-server');
const { gate, packages } = require('../../theme-server/seed');

const t = checker();
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

/** How many frames a shared video has (theme-package.js, writeVideo). */
function countFrames(bytes) {
    let count = 0;
    // The first block follows the head and the cluster's time, E7 81 00.
    for (let at = bytes.indexOf(Buffer.from([0xe7, 0x81, 0x00, 0xa3])) + 3; at < bytes.length; count++) at += 5 + bytes.readUInt32BE(at + 1) - 0x10000000;
    return count;
}

/** A GIF of 64 x 64 whose frames are one colour each, shown for `hundredths`. */
function gif(colors, hundredths) {
    const pixels = [];   // LZW with codes of 3 bits, started anew before the codes would grow
    for (let i = 0; i < 64 * 64; i += 2) pixels.push(4, 0, 0);
    const codes = [...pixels, 5];
    const packed = [];
    let bits = 0;
    let held = 0;
    for (const code of codes) { held |= code << bits; bits += 3; while (bits >= 8) { packed.push(held & 255); held >>= 8; bits -= 8; } }
    if (bits) packed.push(held);
    const blocks = [];
    for (let i = 0; i < packed.length; i += 255) { const part = packed.slice(i, i + 255); blocks.push(part.length, ...part); }
    const side = [64, 0, 64, 0];
    return Buffer.from([...Buffer.from('GIF89a'), ...side, 0, 0, 0,
        ...(colors.length > 1 ? [0x21, 0xff, 11, ...Buffer.from('NETSCAPE2.0'), 3, 1, 0, 0, 0] : []),
        ...colors.flatMap(color => [0x21, 0xf9, 4, 4, hundredths, 0, 0, 0, 0x2c, 0, 0, 0, 0, ...side, 0x81, ...color, ...Array(9).fill(0), 2, ...blocks, 0]), 0x3b]);
}

(async () => {
    const server = await startThemeServer();
    const { app, page, profile, pageErrors, close } = await launchApp({ settings: { appearance: { theme: 'kawaii-dark' } } });
    page.setDefaultTimeout(15000);

    // Every address the page asks for that is not the app's own.
    const outside = [];
    page.on('request', request => { if (/^(https?|wss?):/.test(request.url())) outside.push(request.url()); });
    await app.evaluate(({ dialog, shell }) => {
        global.opened = [];
        dialog.showSaveDialog = async () => (global.saveTo ? { filePath: global.saveTo } : { canceled: true });
        shell.openExternal = async url => { global.opened.push(url); };
        shell.showItemInFolder = file => { global.opened.push(file); };
    });
    const saveTo = (file) => app.evaluate((_, to) => { global.saveTo = to; }, file);
    const opened = () => app.evaluate(() => global.opened.splice(0));

    const original = await (await fetch(process.env.SAMEKO_THEME_SERVER + '/index.json')).text();
    server.requests.length = 0;
    const themes = JSON.parse(original).themes;
    /** What the server lists from now on: the original with a change. */
    const publish = (change) => { const list = JSON.parse(original); change(list, id => list.themes.find(theme => theme.id === id)); server.list = JSON.stringify(list); };
    const recolour = (color) => publish((_, find) => { const entry = find('everforest'); entry.theme.colors.accent = color; entry.rev = sha256(color); });

    /** The community page after ten minutes: the list is read again. */
    const comeBack = () => page.evaluate(async () => {
        const now = window.realNow ||= Date.now.bind(Date);
        window.skew = (window.skew || 0) + 11 * 60 * 1000;
        Date.now = () => now() + window.skew;
        ThemeMarketplace.openMarketplace();
        await ThemeMarketplace.showPage('mine');
        await ThemeMarketplace.showPage('community');
    });
    const card = (id) => `[data-store-id="${id}"]`;
    const main = (id) => `${card(id)} [data-does]`;
    const undo = (id) => `${card(id)} [data-action="undo"]`;
    const does = (id, what) => page.waitForFunction(([button, action]) => document.querySelector(button)?.dataset.does === action, [main(id), what]);
    const cards = () => page.locator('[data-store-id]').count();
    const active = () => page.evaluate(() => App.settings.appearance.theme);
    const has = (id) => page.evaluate(theme => ThemeManager.themes.has(theme), 'community--' + id);
    /** Press what puts a theme on, and wait until it is. */
    const wear = async (id, on = main(id)) => { await page.click(on); await does(id, 'on'); assert.strictEqual(await active(), 'community--' + id); };
    const colorOf = (id) => page.evaluate(theme => ThemeManager.themes.get(theme)?.colors.accent, 'community--' + id);
    const ask = page.locator('#confirm-dialog.active');
    const said = async () => { await page.waitForSelector('.mp-message'); return page.$eval('.mp-message', pill => `${pill.dataset.type}: ${pill.textContent}`); };
    const count = () => page.evaluate(() => ThemeManager.getThemeList().length);

    // ------------------------------------------------------------------ the page
    await t.check('nothing is asked of the server until the marketplace is opened, nor by My themes', async () => {
        await page.evaluate(async () => { await ThemeMarketplace.showPage('mine'); ThemeMarketplace.openMarketplace(); });
        await page.waitForSelector('#marketplace-themes-list .mp-card.active');
        await page.evaluate(() => { ThemeMarketplace.closeMarketplace(); ThemeMarketplace._page = 'community'; });
        assert.deepStrictEqual(server.requests, []);
    });

    await t.check('it opens on the community; a server that cannot be reached says so, and can be tried again', async () => {
        server.down = true;
        await page.evaluate(() => ThemeMarketplace.openMarketplace());
        await page.waitForSelector('.store-empty');
        assert.match(await page.textContent('.store-empty'), /Could not reach the community themes/);
        assert.ok(await page.isHidden('.mp-filter'), 'there is nothing to narrow');
        server.down = false;
        await page.click('[data-action="retry"]');
        await page.waitForSelector('[data-store-id]');
        assert.ok(await page.isVisible('.mp-filter'));
        assert.strictEqual(await cards(), themes.length);
    });

    await t.check('a plain theme file is refused if any color, shadow or position names an address; its texts stay text', async () => {
        const before = outside.length;
        const result = await page.evaluate(async () => {
            const theme = () => ({ meta: { id: 'plain-file', name: 'Plain file', type: 'dark' }, ...ThemeManager._clone({ colors: ThemeManager.themes.get('dracula').colors, editor: ThemeManager.themes.get('dracula').editor }) });
            const values = ['url(https://a.invalid/x)', 'var(--x, url(https://a.invalid/x))', 'image-set("https://a.invalid/x" 1x)'];
            const fields = Object.entries(ThemeTokens.definitions).filter(([, def]) => def.type !== 'image').map(([key]) => ['colors', key])
                .concat(['background', 'foreground', 'lineHighlight', 'selection', 'cursor', 'lineNumber', 'lineNumberActive', 'scrollbar', 'scrollbarHover', 'scrollbarActive'].map(key => ['editor', key]));
            const passed = [];
            for (const [part, key] of fields) for (const value of values) {
                const file = theme();
                file[part][key] = value;
                if (ThemeManager.importTheme(JSON.stringify(file)).success || ThemeManager.themes.has('plain-file')) { passed.push(part + '.' + key); ThemeManager.themes.delete('plain-file'); }
            }
            const markup = '<img src=x class=planted>';
            const file = theme();
            Object.assign(file.meta, { name: markup, author: markup, description: markup });
            const added = ThemeManager.importTheme(JSON.stringify(file));
            await added.persistence;
            const wasOpen = ThemeMarketplace.isOpen();
            await ThemeMarketplace.showPage('mine');
            ThemeMarketplace.openMarketplace();
            ThemeMarketplace.refreshCatalog();
            await new Promise(resolve => setTimeout(resolve, 300));
            const shown = [...document.querySelectorAll('#marketplace-popup .mp-card')].some(card => card.textContent.includes(markup));
            const planted = document.querySelectorAll('.planted').length;
            await ThemeManager.deleteTheme('plain-file');
            ThemeMarketplace.refreshCatalog();
            if (!wasOpen) ThemeMarketplace.closeMarketplace();
            await ThemeMarketplace.showPage('community');
            return { fields: fields.length, passed, added: added.success, shown, planted };
        });
        assert.ok(result.fields > 60, 'every field was tried: ' + result.fields);
        assert.deepEqual(result.passed, []);
        assert.deepEqual([result.added, result.shown, result.planted], [true, true, 0]);
        assert.deepEqual(outside.slice(before), [], 'nothing was asked of another computer');
    });
    await t.check('Settings is out of sight behind the marketplace, and back when it closes', async () => {
        const seen = () => page.evaluate(() => getComputedStyle(document.getElementById('settings-overlay')).visibility);
        const wasOpen = await page.evaluate(() => { const open = ThemeMarketplace.isOpen(); ThemeMarketplace.closeMarketplace(); openSettings(); return open; });
        assert.equal(await seen(), 'visible');
        await page.evaluate(() => ThemeMarketplace.openMarketplace());
        assert.equal(await seen(), 'hidden');
        await page.keyboard.press('Escape');
        assert.equal(await page.evaluate(() => ThemeMarketplace.isOpen()), false);
        assert.equal(await seen(), 'visible', 'the first Escape closes only the marketplace');
        await page.evaluate(open => { closeSettings(); if (open) ThemeMarketplace.openMarketplace(); }, wasOpen);
    });
    await t.check('the approved pictures are shown, and fetched by the main process only', async () => {
        const pictured = themes.filter(theme => theme.images.thumb);
        assert.ok(pictured.length);
        for (const { id } of pictured) {
            const picture = page.locator(`${card(id)} img.tp-wall`);
            await picture.waitFor();
            assert.match(await picture.getAttribute('src'), /^data:image\/webp;base64,/);
            assert.ok(await picture.evaluate(img => img.decode().then(() => img.naturalWidth > 100)));
        }
        assert.deepStrictEqual(outside, []);
    });

    /** The themes that can be seen, by the end of their id. */
    const seen = () => page.locator('.mp-card[data-theme-id]:visible').evaluateAll(found => found.map(node => node.dataset.themeId.replace('community--', '')).sort());
    const idsWith = (fits) => themes.filter(({ theme }) => fits(theme)).map(({ id }) => id).sort();
    const tagButton = (tag) => `#mp-tags [data-tag="${tag}"]`;
    const tagsOffered = () => page.locator('#mp-tags button:visible').evaluateAll(found => found.map(node => node.dataset.tag));

    await t.check('search, kinds and tags narrow the community; Escape clears the search first', async () => {
        await page.fill('#mp-search', 'TIDE');
        assert.deepStrictEqual(await seen(), ['moonlit-tide']);
        await page.fill('#mp-search', 'no such theme');
        assert.ok(await page.isVisible('#mp-nothing'));
        await page.keyboard.press('Escape');
        assert.deepStrictEqual(await seen(), idsWith(() => true));
        assert.ok(await page.evaluate(() => ThemeMarketplace.isOpen()));
        await page.click('[data-mp-type="light"]');
        assert.deepStrictEqual(await seen(), idsWith(theme => theme.type === 'light'));
        await page.click('[data-mp-type=""]');
        await page.fill('#mp-search', 'neon');
        assert.deepStrictEqual(await seen(), idsWith(theme => theme.tags.includes('Neon')), 'a tag is found by its name');
        await page.fill('#mp-search', '');
        await page.click(tagButton('Pastel'));
        assert.deepStrictEqual(await seen(), idsWith(theme => theme.tags.includes('Pastel')));
        await page.click('[data-mp-type="dark"]');
        assert.deepStrictEqual(await seen(), idsWith(theme => theme.tags.includes('Pastel') && theme.type === 'dark'));
        await page.fill('#mp-search', 'zzz');
        await page.click('[data-mp-clear]');
        assert.deepStrictEqual(await seen(), idsWith(() => true));
        assert.strictEqual(await page.inputValue('#mp-search'), '');
    });

    await t.check('My themes is narrowed the same way; each page offers the tags its themes have', async () => {
        assert.deepStrictEqual((await tagsOffered()).sort(), [...new Set(themes.flatMap(({ theme }) => theme.tags))].sort());
        await page.click('[data-mp-page="mine"]');
        const builtins = await page.evaluate(() => [...ThemeManager.themes.values()].map(({ id, type, tags }) => ({ id, type, tags })));
        const ids = (fits) => builtins.filter(fits).map(({ id }) => id).sort();
        assert.deepStrictEqual((await tagsOffered()).sort(), [...new Set(builtins.flatMap(({ tags }) => tags))].sort());
        await page.click('.mp-card[data-theme-id="nord"] [data-tag="Pixel art"]');
        assert.deepStrictEqual(await seen(), ids(({ tags }) => tags.includes('Pixel art')), 'a tag on a card does what the one in the list does');
        assert.strictEqual(await page.getAttribute(tagButton('Pixel art'), 'aria-pressed'), 'true');
        await page.click(tagButton('Pixel art'));
        assert.deepStrictEqual(await seen(), ids(() => true), 'a second press lets go');
        await page.click('[data-mp-type="light"]');
        assert.deepStrictEqual(await seen(), ids(({ type }) => type === 'light'));
        await page.click('[data-mp-type=""]');
        await page.click(tagButton('Galaxy'));
        await page.click('[data-mp-page="community"]');
        await page.waitForSelector('[data-store-id]');
        assert.deepStrictEqual(await seen(), idsWith(() => true), 'no theme here has that tag, so it does not hold here');
    });

    await t.check('a tag is found by its translated name too, also right after the cards are drawn anew', async () => {
        await page.evaluate(() => I18n.setLanguage('vi'));
        await page.fill('#mp-search', 'thien nhien');
        const natural = idsWith(theme => theme.tags.includes('Nature'));
        assert.deepStrictEqual(await seen(), natural);
        await page.evaluate(() => { ThemeMarketplace.closeMarketplace(); ThemeMarketplace.openMarketplace(); });
        await page.waitForSelector('[data-store-id]:not([hidden])');
        assert.deepStrictEqual(await seen(), natural);
        await page.evaluate(() => { I18n.setLanguage('en'); ThemeMarketplace.showOnly(); });
    });

    // ------------------------------------------------------------------ putting on, undoing, updating, deleting
    await t.check('one press gets a theme and puts it on; Undo goes back and takes it away again', async () => {
        await wear('moonlit-tide');
        const picture = await page.evaluate(async () => {
            const url = ThemeManager.themes.get('community--moonlit-tide').colors.appBackground;
            const response = await fetch(url);
            return { url, status: response.status, type: response.headers.get('content-type') };
        });
        assert.match(picture.url, /^app:\/\/app\/@asset\/[0-9a-f]{40}\.webp$/);
        assert.deepStrictEqual([picture.status, picture.type], [200, 'image/webp']);
        await page.click(undo('moonlit-tide'));
        await page.waitForFunction(() => !ThemeManager.themes.has('community--moonlit-tide'));
        assert.strictEqual(await active(), 'kawaii-dark');
        assert.ok(await page.isHidden(undo('moonlit-tide')));
        assert.strictEqual(await page.getAttribute(main('moonlit-tide'), 'data-does'), 'use');
    });

    await t.check('one Undo leads back past every theme that was tried, also after a look at the window', async () => {
        await wear('moonlit-tide', `${card('moonlit-tide')} .mp-card-picture`);
        await wear('tokyo-night');
        await page.keyboard.press('Escape');
        assert.ok(!await page.evaluate(() => ThemeMarketplace.isOpen()));
        await page.evaluate(() => ThemeMarketplace.openMarketplace());
        await page.waitForFunction(() => !ThemeManager.themes.has('community--moonlit-tide'));   // it was only tried
        assert.ok(await has('tokyo-night'), 'the one that is on stays');
        assert.strictEqual(await page.innerText('#btn-theme-back'), 'Kawaii Dark');
        await page.fill('#mp-search', 'nothing like this');
        await page.click('#btn-theme-back');   // the card is out of sight
        await page.waitForFunction(() => !ThemeManager.themes.has('community--tokyo-night'));
        assert.strictEqual(await active(), 'kawaii-dark');
        await page.fill('#mp-search', '');
        assert.strictEqual(await page.locator('[data-action="undo"]:visible, #btn-theme-back:visible').count(), 0);
    });

    await t.check('a theme that was used for a while is the one Undo leads back to', async () => {
        await wear('moonlit-tide');
        await page.evaluate(() => ThemeMarketplace.closeMarketplace());
        await comeBack();
        await wear('tokyo-night');
        assert.strictEqual(await page.innerText('#btn-theme-back'), 'Moonlit Tide');
        await page.click(undo('tokyo-night'));
        await page.waitForFunction(() => !ThemeManager.themes.has('community--tokyo-night'));
        assert.strictEqual(await active(), 'community--moonlit-tide');
        await page.evaluate(async () => {
            await ThemeMarketplace._selectTheme('kawaii-dark');
            await ThemeManager.deleteTheme('community--moonlit-tide');
            ThemeMarketplace.refreshCatalog();
        });
    });

    await t.check('dark and light can be searched for by name', async () => {
        await page.fill('#mp-search', 'light');
        const kinds = await page.locator('[data-store-id]:visible').evaluateAll(found => found.map(node => node.dataset.type));
        assert.ok(kinds.filter(kind => kind === 'light').length === themes.filter(theme => theme.theme.type === 'light').length, String(kinds));
        await page.fill('#mp-search', '');
    });

    await t.check('Undo is gone once the theme was changed elsewhere, and keeps a theme the person changed', async () => {
        await wear('tokyo-night');
        await page.evaluate(async () => {
            await ThemeMarketplace._selectTheme('sakura');
            ThemeMarketplace.closeMarketplace();
        });
        await page.waitForTimeout(300);
        assert.ok(await has('tokyo-night'), 'who changes the theme elsewhere has not called it back');
        await page.evaluate(async () => {
            ThemeMarketplace.openMarketplace();
            await ThemeMarketplace._selectTheme('community--tokyo-night');
        });
        await page.waitForSelector(card('tokyo-night'));
        assert.ok(await page.isHidden(undo('tokyo-night')));
        await wear('rose-pine-dawn');
        await page.evaluate(async () => {
            const own = JSON.parse(ThemeManager.exportTheme('community--rose-pine-dawn'));
            own.colors.accent = '#123456';
            await ThemeManager.importTheme(JSON.stringify(own)).persistence;
        });
        await page.click(undo('rose-pine-dawn'));
        await does('tokyo-night', 'on');
        assert.strictEqual(await colorOf('rose-pine-dawn'), '#123456');
    });

    await t.check('a double click on Use, which leaves the mouse on Undo, undoes nothing', async () => {
        await page.dblclick(main('rose-pine-dawn'), { position: { x: 6, y: 20 } });
        assert.ok(await page.locator(undo('rose-pine-dawn')).evaluate(button => button.matches(':hover')));
        assert.strictEqual(await active(), 'community--rose-pine-dawn');
        await page.click(undo('rose-pine-dawn'));
        await does('tokyo-night', 'on');
        assert.ok(await has('rose-pine-dawn'), 'it was here before the press');
    });

    await t.check('a slow download does not take the place of a later choice', async () => {
        const { sha256: name } = themes.find(theme => theme.id === 'peach-hills').images.appBackground;
        let arrive;
        server.hold = url => (url.includes(name) ? new Promise(resolve => { arrive = resolve; }) : undefined);
        await page.click(main('peach-hills'));
        await does('peach-hills', 'wait');
        await wear('moonlit-tide');
        arrive();
        server.hold = null;
        await does('peach-hills', 'use');
        assert.ok(await has('peach-hills'));
        assert.strictEqual(await active(), 'community--moonlit-tide');
    });

    await t.check('My themes shows them with the person\'s own, and what can be done with each', async () => {
        await page.click('[data-mp-page="mine"]');
        const mine = page.locator('#marketplace-themes-list [data-theme-id="community--moonlit-tide"]');
        assert.ok(await mine.isVisible());
        const tools = (which) => which.locator('.mp-tool').evaluateAll(buttons => buttons.map(button => button.dataset.action));
        assert.deepStrictEqual(await tools(mine), ['edit', 'export', 'delete']);
        assert.deepStrictEqual(await tools(page.locator('#marketplace-themes-list [data-theme-id="sakura"]')), ['edit', 'export']);
        const isBuiltin = await page.locator('#marketplace-themes-list .mp-card').evaluateAll(found => found.map(node => ThemeManager.builtinThemeIds.includes(node.dataset.themeId)));
        assert.ok(!isBuiltin[0] && isBuiltin.at(-1) && isBuiltin.lastIndexOf(false) < isBuiltin.indexOf(true), 'the person\'s own come first');
        assert.strictEqual(await page.locator('[data-action="tags"]').count(), 0, 'their tags are not the person\'s to change');
        await page.click('[data-mp-page="community"]');
    });

    await t.check('after a restart of the window it is still the installed version', async () => {
        await page.reload();
        await page.waitForFunction(() => typeof App !== 'undefined' && App.ready === true && ThemeManager.themes.has('community--moonlit-tide'));
        assert.strictEqual(await active(), 'community--moonlit-tide');
        await comeBack();
        await does('moonlit-tide', 'on');
    });

    await t.check('a new version is offered, and takes effect at once on a theme in use', async () => {
        await wear('everforest');
        recolour('#ff8844');
        await comeBack();
        await does('everforest', 'update');
        await page.click(main('everforest'));
        await does('everforest', 'on');
        assert.strictEqual(await colorOf('everforest'), '#ff8844');
        assert.strictEqual(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()), '#ff8844');
    });

    await t.check('an update asks before it replaces what the person changed', async () => {
        await page.evaluate(async () => {
            const own = JSON.parse(ThemeManager.exportTheme('community--everforest'));
            own.colors.accent = '#abcdef';
            await ThemeManager.importTheme(JSON.stringify(own)).persistence;
        });
        recolour('#44ff88');
        await comeBack();
        await does('everforest', 'update');
        await page.click(main('everforest'));
        await ask.waitFor();
        await page.keyboard.press('Escape');
        await ask.waitFor({ state: 'detached' });
        assert.strictEqual(await colorOf('everforest'), '#abcdef');
        assert.ok(await page.evaluate(() => ThemeMarketplace.isOpen()), 'Escape answers the question only');
        await page.click(main('everforest'));
        await ask.waitFor();
        await page.click('#confirm-dialog-confirm');
        await does('everforest', 'on');
        assert.strictEqual(await colorOf('everforest'), '#44ff88');
    });

    await t.check('without a connection the list from last time stays, and installed themes work', async () => {
        server.down = true;
        try {
            await comeBack();
            await page.waitForSelector('.store-offline');
            assert.strictEqual(await cards(), themes.length);
            await wear('moonlit-tide');
            await page.evaluate(() => ThemeManager.deleteTheme('community--peach-hills').then(() => ThemeMarketplace.refreshCatalog()));
            await page.click(main('peach-hills'));
            assert.match(await said(), /^error: Could not get the theme/, 'its picture cannot be fetched');
            assert.ok(!await has('peach-hills'));
            assert.strictEqual(await active(), 'community--moonlit-tide');
        } finally { server.down = false; }
    });

    await t.check('deleting asks first; then the window goes back to a theme of the app, and Escape still works', async () => {
        await comeBack();
        await page.click('[data-mp-page="mine"]');
        const mine = '#marketplace-themes-list [data-theme-id="community--moonlit-tide"]';
        await page.hover(mine);
        await page.click(`${mine} [data-action="delete"]`);
        await ask.waitFor();
        await page.click('#confirm-dialog-confirm');
        await page.waitForSelector(mine, { state: 'detached' });
        assert.ok(await page.evaluate(() => ThemeManager.builtinThemeIds.includes(App.settings.appearance.theme)));
        assert.strictEqual(await page.locator('[data-action="undo"]:visible').count(), 0, 'there is nothing to go back to');
        await page.click('[data-mp-page="community"]');
        await does('moonlit-tide', 'use');
        await page.click('.fullscreen-popup-header h2');
        assert.ok(await page.evaluate(() => document.activeElement === document.body));
        await page.keyboard.press('Escape');
        assert.ok(!await page.evaluate(() => ThemeMarketplace.isOpen()));
        await page.evaluate(() => ThemeMarketplace.openMarketplace());
        await does('moonlit-tide', 'use');
    });

    await t.check('Report opens the form with the theme filled in', async () => {
        await opened();
        await page.click(`${card('tokyo-night')} [data-action="report"]`);
        await page.waitForTimeout(200);
        const [url, ...more] = await opened();
        assert.match(url, /^https:\/\/github\.com\/[\w-]+\/[\w-]+\/issues\/new\?template=report-theme\.yml&theme=tokyo-night$/);
        assert.deepStrictEqual(more, []);
    });

    // ------------------------------------------------------------------ a store in the wrong hands
    await t.check('spoiled themes in the list are not shown, the others are', async () => {
        publish((_, find) => {
            find('everforest').theme.colors.accent = 'url(https://a.invalid/x)';
            find('tokyo-night').theme.name = '<img src=x onerror=alert(1)>';
            find('rose-pine-moon').theme.colors.appBackground = 'https://a.invalid/x.png';
            find('peach-hills').id = '../peach-hills';
        });
        await comeBack();
        assert.strictEqual(await cards(), themes.length - 4);
        assert.ok(await page.locator(card('moonlit-tide')).isVisible());
    });

    await t.check('a swapped picture is refused and nothing is installed', async () => {
        publish(() => { });
        await comeBack();
        const { sha256: name } = themes.find(theme => theme.id === 'peach-hills').images.appBackground;
        const file = `files/${name}.webp`;
        const good = Buffer.from(server.env.files.get(file));
        const before = await count();
        for (const bytes of [Buffer.from('<html><script>alert(1)</script></html>'), Buffer.concat([good, Buffer.from('more')]), Buffer.alloc(good.length)]) {
            server.env.files.set(file, new Uint8Array(bytes));
            await page.evaluate(() => ThemeMarketplace._say(''));
            await page.click(main('peach-hills'));
            assert.match(await said(), /^error: Could not get the theme/);
        }
        assert.strictEqual(await count(), before);
        server.env.files.set(file, new Uint8Array(good));
        await wear('peach-hills');
        await page.click(undo('peach-hills'));
        await does('peach-hills', 'use');
    });

    await t.check('a list that is no list, or from a newer app, breaks nothing', async () => {
        server.list = '<html>moved</html>';
        await comeBack();
        assert.strictEqual(await cards(), themes.length, 'the list from last time');
        publish(list => { list.formatVersion = 2; });
        await comeBack();
        assert.match(await page.textContent('.store-empty'), /Update Sameko Dev C\+\+/);
        publish(() => { });
        await comeBack();
        assert.strictEqual(await cards(), themes.length);
    });

    // ------------------------------------------------------------------ sharing
    const shared = path.join(profile, 'shared.sameko-theme.json');
    const step = (n) => ['.ts-send', '.ts-file'][n - 1];
    /** Open the dialog on a theme that has these colours and editor values. */
    const share = (colors, editor = {}) => page.evaluate(async change => {
        const theme = structuredClone(ThemeManager.getEffectiveTheme('kawaii-dark'));
        Object.assign(theme.colors, change.colors);
        Object.assign(theme.editor, change.editor);
        Object.assign(theme, { id: 'mine', name: 'Trời Đêm', author: 'Bống', isBuiltin: false });
        await ThemeMarketplace.shareTheme(theme);
    }, { colors, editor });
    /** Save the theme as a file; what the dialog says then. */
    const pack = async () => {
        await page.click(step(2));
        await page.waitForSelector(`${step(2)}[aria-disabled="false"] .ico use[href="#i-check"], .ts-message[data-type="error"]`);
        return page.textContent('.ts-message');
    };
    /** Send the theme in; what the dialog says then. */
    const send = async () => {
        await page.click(step(1));
        await page.waitForSelector(`${step(1)}[data-done="true"], .ts-message[data-type="error"]`, { timeout: 60000 });
        return page.textContent('.ts-message');
    };
    const sentRows = () => server.env.sqlite.prepare('SELECT * FROM sent ORDER BY rowid').all();
    const leave = async () => { await page.keyboard.press('Escape'); await page.waitForSelector('.ts-overlay', { state: 'detached' }); };
    const picks = (within) => page.locator(`${within} [data-pick][aria-pressed="true"]`).evaluateAll(found => found.map(node => node.dataset.pick));
    const tagsKept = (id) => page.evaluate(theme => ThemeManager.themes.get(theme).tags, id);

    await t.check('Share a theme packs one of the person\'s own, picture included', async () => {
        await page.evaluate(async picture => {
            const own = JSON.parse(ThemeManager.exportTheme('kawaii-dark'));
            Object.assign(own.meta, { id: 'my-night', name: 'Trời Đêm', author: 'Unknown', description: '' });
            own.colors.appBackground = (await electronAPI.saveThemeAsset(picture)).url;
            await ThemeManager.importTheme(JSON.stringify(own)).persistence;
            ThemeMarketplace.refreshCatalog();
        }, 'data:image/webp;base64,' + fs.readFileSync(path.join(ROOT, 'theme-server', 'themes', 'peach-hills', 'app.webp')).toString('base64'));
        await page.click('#btn-share-theme');
        await page.waitForSelector('.ts-dialog');
        assert.strictEqual(await page.inputValue('[data-field="name"]'), 'Trời Đêm');
        await saveTo(shared);
        assert.match(await pack(), /Write who made the theme/);
        assert.strictEqual(await page.evaluate(() => document.activeElement.dataset.field), 'author');
        await page.fill('[data-field="author"]', 'Bống');
        assert.deepStrictEqual(await picks('.ts-dialog'), ['Anime', 'Cute'], 'those the theme had');
        for (const tag of ['Anime', 'Cute']) await page.click(`.ts-dialog [data-pick="${tag}"]`);
        assert.match(await pack(), /Pick at least one tag/);
        for (const tag of ['Pastel', 'Nature', 'Cute']) await page.click(`.ts-dialog [data-pick="${tag}"]`);
        assert.ok(await page.isDisabled('.ts-dialog [data-pick="Neon"]'), 'three is all');
        assert.strictEqual(await page.innerText('.ts-card .mp-card-tags'), 'Cute\nPastel\nNature');
        assert.strictEqual(await pack(), '');
        const { theme, images, problems } = gate.readPackage(fs.readFileSync(shared));
        assert.deepStrictEqual(problems, []);
        assert.deepStrictEqual(theme.tags, ['Cute', 'Pastel', 'Nature']);
        assert.deepStrictEqual(await tagsKept('my-night'), ['Cute', 'Pastel', 'Nature'], 'and here it can be found by them');
        assert.deepStrictEqual([theme.name, theme.author, theme.colors.appBackground], ['Trời Đêm', 'Bống', 'app.webp']);
        assert.deepStrictEqual(Object.keys(images).sort(), ['appBackground', 'thumb']);
    });

    await t.check('Share sends it to the server, says what became of it, and Escape closes the dialog alone', async () => {
        server.list = null;   // the real one again
        await opened();
        await page.click(step(2));
        assert.deepStrictEqual(await opened(), [shared], 'the saved file is shown in its folder');
        await page.fill('[data-field="source"]', 'Bống, example.com/me');
        assert.match(await send(), /Thank you! Your theme is in Community now/);
        assert.ok(await page.evaluate(() => document.activeElement === document.querySelector('.ts-send')), 'the focus stays there');
        assert.strictEqual(await page.textContent(step(1)), 'See it');
        const [row, ...more] = sentRows();
        assert.deepStrictEqual([row.theme_id, row.state, row.source, more.length], ['troi-dem', 'published', 'Bống, example.com/me', 0]);
        assert.ok([...server.env.files.keys()].every(name => name.startsWith('files/')), 'nothing is left of the way there');
        await page.fill('[data-field="description"]', 'Ít chói');
        assert.strictEqual(await page.getAttribute(step(1), 'data-done'), 'false', 'after a change it can be sent again');
        await leave();
        assert.ok(await page.evaluate(() => ThemeMarketplace.isOpen()));
        assert.ok(await page.evaluate(() => document.activeElement.id === 'btn-share-theme'));

        const reopened = async (state, note = '') => {
            server.env.sqlite.prepare('UPDATE sent SET state = ?, note = ?').run(state, note);
            await page.click('#btn-share-theme');
            await page.waitForFunction(() => document.querySelector('.ts-message')?.textContent);
            const text = await page.textContent('.ts-message');
            await page.fill('[data-field="description"]', 'Đã sửa');
            assert.strictEqual(await page.textContent('.ts-message'), text, 'the reason stays while the person mends the theme');
            assert.strictEqual(await page.locator('.ts-message *').count(), 0, 'a note is text');
            await leave();
            return text;
        };
        assert.strictEqual(await reopened('taken-down', 'Too dark'), 'This theme was taken down: Too dark');
        assert.match(await reopened('waiting'), /You sent this theme/);
        assert.strictEqual(await reopened('refused', 'Too <b>dark</b>'), 'This theme was not taken: Too <b>dark</b>');
        assert.match(await reopened('published'), /is in Community/);
    });

    await t.check('it is in Community at once, at the top, with its picture; when it is taken down it is gone', async () => {
        await page.waitForSelector(`${card('troi-dem')} img.tp-wall`);
        assert.strictEqual(await page.locator('[data-store-id]').first().getAttribute('data-store-id'), 'troi-dem');
        await wear('troi-dem');
        await page.click(undo('troi-dem'));
        await does('troi-dem', 'use');
        const badge = id => page.isVisible(`${card(id)} .mp-badge`);
        assert.deepStrictEqual([await badge('troi-dem'), await badge('everforest')], [true, false]);
        const review = async (address, body) => {
            const answer = await fetch(process.env.SAMEKO_THEME_SERVER + '/review' + address, { method: 'POST', headers: { authorization: `Bearer ${KEYS.REVIEW_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
            assert.strictEqual(answer.status, 200);
            return answer.json();
        };
        const box = page.locator('.store-news:visible');
        const words = () => box.locator('p').allTextContents();
        const NEWS = ['"Trời Đêm" was taken down from Community', 'Reason: Too <b>dark</b>', 'Your next themes appear once someone has looked at them.'];
        const { taken } = await review('/published/troi-dem', { refuse: 'Too <b>dark</b>' });
        const other = await review('/published/peach-hills', { refuse: 'Not here' });
        assert.strictEqual(await has('peach-hills'), false);
        await comeBack();
        await page.waitForSelector(card('troi-dem'), { state: 'detached' });
        await box.waitFor();
        assert.deepStrictEqual(await words(), NEWS, 'nothing about a theme the person never had');
        await comeBack();
        await box.waitFor();
        assert.strictEqual(await box.count(), 1, 'it stays until it was read');
        await box.locator('button').click();
        assert.strictEqual(await box.count(), 0);
        await comeBack();
        await page.waitForTimeout(300);
        assert.strictEqual(await box.count(), 0, 'what was read is over');

        // Put back, it is there again; taken down once more, that is news again.
        await review('/taken/' + taken, {});
        await review('/taken/' + other.taken, {});
        await comeBack();
        await page.waitForSelector(card('troi-dem'));
        assert.deepStrictEqual([await badge('troi-dem'), await box.count()], [true, 0]);
        await wear('troi-dem');
        await review('/published/troi-dem', { refuse: 'Again' });
        await comeBack();
        await box.waitFor();
        assert.deepStrictEqual(await words(), [NEWS[0], 'Reason: Again', NEWS[2]], 'once, although they have it from Community too');
        await page.evaluate(() => ThemeManager.deleteTheme('community--troi-dem').then(() => ThemeMarketplace.refreshCatalog()));
        await box.locator('button').click();
        assert.strictEqual(await box.count(), 0);
        await comeBack();
        await page.waitForTimeout(300);
        assert.strictEqual(await box.count(), 0);
        await share({});
        assert.match(await send(), /It appears in Community once someone has looked at it/, 'from then on somebody looks first');
        await leave();
        server.env.sqlite.exec('DELETE FROM watched; DELETE FROM sent; DELETE FROM taken');
    });

    await t.check('who has a theme that was taken down is told so, once, and keeps it; who does not is told nothing', async () => {
        const review = async (address, body) => {
            const answer = await fetch(process.env.SAMEKO_THEME_SERVER + '/review' + address, { method: 'POST', headers: { authorization: `Bearer ${KEYS.REVIEW_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
            assert.strictEqual(answer.status, 200);
            return (await answer.json()).taken;
        };
        const box = page.locator('.store-news:visible');
        const settled = async () => { await comeBack(); await page.waitForTimeout(300); return box.count(); };
        const before = await active();
        await comeBack();
        await wear('moonlit-tide');
        assert.strictEqual(await has('peach-hills'), false);
        const never = await review('/published/peach-hills', { refuse: 'Not here' });
        assert.strictEqual(await settled(), 0);
        const first = await review('/published/moonlit-tide', { refuse: 'Between us' });
        assert.strictEqual(await settled(), 1);
        assert.deepStrictEqual(await box.locator('p').allTextContents(), ['"Moonlit Tide" was taken down from Community', 'You can keep using it.']);
        assert.ok(!(await (await fetch(process.env.SAMEKO_THEME_SERVER + '/index.json')).text()).includes('Between us'), 'why is for its sender');
        assert.ok(await has('moonlit-tide'));
        await review('/taken/' + first, {});
        assert.strictEqual(await settled(), 0, 'a slip that was put right is no news');
        const again = await review('/published/moonlit-tide', { refuse: 'x' });
        assert.strictEqual(await settled(), 1);
        await box.locator('button').click();
        assert.deepStrictEqual([await box.count(), await settled()], [0, 0]);
        await page.evaluate(() => ThemeMarketplace.closeMarketplace());
        assert.strictEqual(await page.locator('.store-news').count(), 0, 'nothing outside Community');
        for (const id of [never, again]) await review('/taken/' + id, {});
        await comeBack();
        await page.waitForSelector(card('moonlit-tide'));
        await page.evaluate(async theme => {
            await ThemeMarketplace.wear(theme);
            await ThemeManager.deleteTheme('community--moonlit-tide');
            ThemeMarketplace.refreshCatalog();
        }, before);
    });

    await t.check('sharing again starts from what was shared; what waits can be taken back', async () => {
        await page.evaluate(async () => {
            const own = JSON.parse(ThemeManager.exportTheme('my-night'));
            own.meta.id = 'my-sky';
            await ThemeManager.importTheme(JSON.stringify(own)).persistence;
        });
        const open = async () => {
            await page.evaluate(() => ThemeMarketplace.shareTheme(structuredClone(ThemeManager.themes.get('my-sky'))));
            await page.waitForSelector('.ts-dialog');
        };
        const words = () => page.evaluate(() => ['name', 'description', 'source'].map(field => document.querySelector(`[data-field="${field}"]`).value));
        server.env.sqlite.exec('DELETE FROM watched; DELETE FROM sent');
        await open();
        await page.fill('[data-field="name"]', 'Sky at Night');
        await page.fill('[data-field="description"]', 'Soft and dark');
        await page.fill('[data-field="source"]', 'my own');
        assert.match(await send(), /in Community now/);
        await leave();
        await open();
        assert.deepStrictEqual(await words(), ['Sky at Night', 'Soft and dark', 'my own']);
        await page.waitForFunction(() => /is in Community/.test(document.querySelector('.ts-message').textContent));
        assert.ok(await page.isHidden('.ts-remove'), 'that one has its card in Community');
        server.env.sqlite.exec("UPDATE sent SET state = 'waiting'; DELETE FROM themes WHERE id = 'sky-at-night'");
        await leave();
        await open();
        await page.click('.ts-remove');
        await page.keyboard.press('Escape');
        assert.ok(await page.isVisible('.ts-dialog'), 'Escape answers the question alone');
        const remove = async () => { await page.click('.ts-remove'); await ask.getByRole('button', { name: 'Remove', exact: true }).click(); };
        server.env.sqlite.exec("CREATE TRIGGER broken BEFORE UPDATE ON sent WHEN NEW.state = 'removed' BEGIN SELECT RAISE(ABORT, 'broken'); END");
        await remove();
        assert.match(await said(), /error: Could not remove it/);
        assert.ok(await page.isVisible('.ts-remove'), 'it can be tried again');
        server.env.sqlite.exec('DROP TRIGGER broken');
        await remove();
        await page.waitForFunction(() => /Removed from Community/.test(document.querySelector('.ts-message').textContent));
        assert.strictEqual(sentRows()[0].state, 'removed');
        assert.ok(await page.isHidden('.ts-remove'));
        await leave();
        await page.evaluate(async () => { await ThemeManager.deleteTheme('my-sky'); ThemeMarketplace.refreshCatalog(); });
        server.env.sqlite.exec('DELETE FROM sent; DELETE FROM counts');
    });

    await t.check('closing while it is sent does not call it back, and the person is told', async () => {
        await share({});
        let go;
        await page.evaluate(() => {
            const real = ThemeMarketplace._notify;
            window.told = [];
            ThemeMarketplace._notify = function (words, type) { window.told.push(type + ': ' + words); return real.call(this, words, type); };
        });
        server.hold = url => (url === '/' || url === '' || /themes\/?$/.test(url) ? new Promise(resolve => { go = resolve; }) : undefined);
        await page.click(step(1));
        await page.waitForFunction(() => document.querySelector('.ts-send').textContent === 'Sending…');
        await leave();
        server.hold = null;
        go?.();
        await page.waitForFunction(() => window.told.length);
        assert.deepStrictEqual(await page.evaluate(() => window.told), ['success: Thank you! Your theme is in Community now.']);
        await page.waitForSelector(card('troi-dem'));
        server.env.sqlite.exec("DELETE FROM themes WHERE id = 'troi-dem'; DELETE FROM sent; DELETE FROM counts");
    });

    await t.check('a draft of a theme of the app gets no name of its own', async () => {
        await page.evaluate(() => ThemeMarketplace.shareTheme(structuredClone(ThemeManager.getEffectiveTheme('kawaii-dark'))));
        assert.strictEqual(await page.inputValue('[data-field="name"]'), '');
        await leave();
    });

    await t.check('See it leads to the shared theme past every filter; its sender can take it back', async () => {
        await page.click('[data-mp-page="mine"]');
        await page.fill('#mp-search', 'nothing like this');
        await share({});
        await send();
        const count = sentRows().length;
        await page.click(step(1));
        await page.waitForSelector('.ts-overlay', { state: 'detached' });
        await page.waitForFunction(() => document.activeElement.closest('[data-store-id]')?.dataset.storeId === 'troi-dem');
        assert.deepStrictEqual([await page.inputValue('#mp-search'), await page.isVisible('#theme-store'), sentRows().length], ['', true, count], 'and nothing is sent again');
        const own = `${card('troi-dem')} [data-action="take-back"]`;
        await page.waitForSelector(own, { state: 'visible' });
        assert.deepStrictEqual([await page.isVisible(`${card('troi-dem')} [data-action="report"]`), await page.isVisible(`${card('everforest')} [data-action="take-back"]`)], [false, false]);
        const answerIt = async (button) => { await page.hover(card('troi-dem')); await page.click(own); await page.getByRole('button', { name: button, exact: true }).click(); };
        await answerIt('Cancel');
        assert.ok(await page.isVisible(card('troi-dem')));
        const { DB } = server.env;
        delete server.env.DB;
        await answerIt('Remove');
        await page.waitForSelector('.mp-message[data-type="error"]');
        server.env.DB = DB;
        await comeBack();
        await answerIt('Remove');
        await page.waitForSelector(card('troi-dem'), { state: 'detached' });
        assert.match(await page.textContent('.mp-message'), /Removed from Community/);
        server.env.sqlite.exec('DELETE FROM sent');
    });

    await t.check('Edit on one\'s own card opens the theme it was shared from; under a new name it stays the same theme', async () => {
        server.env.sqlite.exec('DELETE FROM counts');
        const customizer = () => page.waitForSelector('.theme-customizer-view');
        const press = async (id) => { await page.hover(card(id)); await page.click(`${card(id)} [data-action="edit"]`); await customizer(); return page.evaluate(() => [ThemeCustomizer.sourceThemeId, ThemeCustomizer.workingTheme.name, ThemeMarketplace.isOpen()]); };
        const community = async () => { await page.evaluate(async () => { await ThemeCustomizer.close(true); ThemeMarketplace.openMarketplace(); await ThemeMarketplace.showPage('community'); }); await comeBack(); };
        const listed = async () => (await (await fetch(process.env.SAMEKO_THEME_SERVER + '/index.json')).json()).themes.filter(({ id }) => !themes.some(one => one.id === id)).map(({ id, theme }) => `${id}: ${theme.name}`);
        await page.evaluate(() => ThemeMarketplace.shareTheme('my-night'));
        await page.waitForSelector('.ts-dialog');
        await page.fill('[data-field="name"]', 'First Name');
        assert.match(await send(), /Thank you!/);
        await leave();
        await page.click('[data-mp-page="community"]');
        const editOf = (id) => `${card(id)} [data-action="edit"]`;
        await page.waitForSelector(editOf('first-name'), { state: 'visible' });
        assert.ok(await page.isHidden(editOf('everforest')), 'only on one\'s own');
        assert.deepStrictEqual(await press('first-name'), ['my-night', 'Trời Đêm', false]);

        // Renamed in the Customizer, not saved yet: still the same theme.
        await page.evaluate(() => { ThemeCustomizer.workingTheme.name = 'Second Name'; ThemeCustomizer.workingTheme.colors.accent = '#12ab34'; });
        await page.click('[data-tcf-action="share"]');
        await page.waitForSelector('.ts-dialog');
        assert.strictEqual(await page.inputValue('[data-field="name"]'), 'Second Name');
        await page.waitForFunction(() => /update it, also under a new name/.test(document.querySelector('.ts-message').textContent));
        assert.match(await send(), /Thank you!/);
        assert.deepStrictEqual(await listed(), ['first-name: Second Name']);
        await leave();
        await community();
        assert.strictEqual(await page.textContent(`${card('first-name')} .mp-card-name`), 'Second Name');

        // The theme it was shared from is gone: a copy comes back, once, and is the same theme too.
        await page.evaluate(async () => { window.nightBefore = ThemeManager.exportTheme('my-night'); await ThemeManager.deleteTheme('my-night'); ThemeMarketplace.refreshCatalog(); });
        const before = await count();
        server.down = true;
        await page.hover(card('first-name'));
        await page.click(editOf('first-name'));
        await page.waitForSelector('.mp-message[data-type="error"]');
        assert.deepStrictEqual([await count(), await page.evaluate(() => ThemeMarketplace.isOpen())], [before, true], 'without a connection nothing opens');
        server.down = false;
        await comeBack();
        assert.deepStrictEqual(await press('first-name'), ['second-name', 'Second Name', false]);
        assert.match(await page.evaluate(() => ThemeCustomizer.workingTheme.colors.appBackground), /^app:\/\/app\/@asset\//);
        assert.strictEqual(await page.evaluate(() => ThemeCustomizer.workingTheme.colors.accent), '#12ab34');
        await community();
        assert.deepStrictEqual([await press('first-name'), await count()], [['second-name', 'Second Name', false], before + 1]);
        await page.click('[data-tcf-action="share"]');
        await page.waitForSelector('.ts-dialog');
        await page.waitForFunction(() => /is in Community/.test(document.querySelector('.ts-message').textContent));
        await page.fill('[data-field="name"]', 'Third Name');
        assert.match(await send(), /Thank you!/);
        assert.deepStrictEqual(await listed(), ['first-name: Third Name']);
        await leave();

        server.env.sqlite.exec("DELETE FROM themes WHERE id = 'first-name'; DELETE FROM sent; DELETE FROM names; DELETE FROM counts");
        await page.evaluate(async () => {
            await ThemeCustomizer.close(true);
            await ThemeManager.deleteTheme('second-name');
            await ThemeManager.importTheme(window.nightBefore).persistence;
            ThemeMarketplace.refreshCatalog();
            ThemeMarketplace.openMarketplace();
        });
        await comeBack();
    });

    await t.check('everything that is missing is marked at once, before anything is made', async () => {
        await share({});
        await page.fill('[data-field="author"]', '');
        const picked = page.locator('.ts-dialog [data-pick][aria-pressed="true"]');
        while (await picked.count()) await picked.first().click();
        assert.match(await send(), /Fill in the marked fields first/);
        assert.deepStrictEqual(await page.evaluate(() => [...document.querySelectorAll('.ts-dialog [aria-invalid="true"]')].map(el => el.dataset.field)), ['author']);
        assert.strictEqual(await page.getAttribute('.ts-tags', 'data-wrong'), 'true');
        await page.fill('[data-field="author"]', 'Bống');
        await page.click('.ts-dialog [data-pick="Cute"]');
        assert.match(await send(), /Thank you!/);
        await leave();
        server.env.sqlite.exec("DELETE FROM themes WHERE id = 'troi-dem'; DELETE FROM sent");
    });

    await t.check('what the server answers is said in plain words', async () => {
        server.env.sqlite.exec("INSERT INTO themes SELECT 'troi-dem', 'somebody', rev, added, changed, theme, images, bytes, source FROM themes WHERE id = 'everforest'");
        await share({});
        assert.match(await send(), /already taken in Community/);
        assert.strictEqual(await page.evaluate(() => document.activeElement.dataset.field), 'name');
        server.env.sqlite.exec("DELETE FROM themes WHERE id = 'troi-dem'; UPDATE counts SET n = 99");
        assert.match(await send(), /shared a lot today/);
        server.env.sqlite.exec('DELETE FROM counts');
        const { DB } = server.env;
        delete server.env.DB;
        assert.match(await send(), /Could not reach the server/);
        server.env.DB = DB;
        assert.match(await send(), /Thank you!/);
        await leave();
    });

    await t.check('the typed author stays when another theme is picked; closing while it packs saves nothing', async () => {
        await page.evaluate(async () => {
            const other = JSON.parse(ThemeManager.exportTheme('my-night'));
            Object.assign(other.meta, { id: 'my-other', name: 'Other', author: 'Somebody' });
            await ThemeManager.importTheme(JSON.stringify(other)).persistence;
            ThemeMarketplace.refreshCatalog();
        });
        fs.rmSync(shared);
        const offered = async () => { await page.click('#btn-share-theme'); await page.waitForSelector('.ts-dialog'); return page.inputValue('.ts-fields select'); };
        assert.strictEqual(await offered(), 'my-other', 'the newest');
        await leave();
        await page.evaluate(() => ThemeMarketplace._selectTheme('my-night'));
        assert.strictEqual(await offered(), 'my-night', 'the one in use');
        await page.fill('[data-field="author"]', 'Mây');
        for (const [id, name] of [['my-other', 'Other'], ['my-night', 'Trời Đêm']]) {
            await page.selectOption('.ts-fields select', id);
            assert.deepStrictEqual([await page.inputValue('[data-field="name"]'), await page.inputValue('[data-field="author"]')], [name, 'Mây']);
        }
        const fields = await page.evaluate(() => {
            document.querySelector('.ts-file').click();
            const { inert } = document.querySelector('.ts-fields');
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
            return { inert, open: !!document.querySelector('.ts-overlay') };
        });
        assert.deepStrictEqual(fields, { inert: true, open: false });
        await page.click('#btn-share-theme');
        await page.waitForFunction(() => document.querySelector('.ts-send')?.getAttribute('aria-disabled') === 'false');
        assert.ok(!fs.existsSync(shared));
        assert.strictEqual(await page.inputValue('[data-field="author"]'), 'Bống', 'a name is kept once something was saved under it');
        assert.strictEqual(await pack(), '');
        await leave();
    });

    await t.check('what cannot be shared is said in plain words', async () => {
        fs.rmSync(shared);
        const cases = [
            [{ appBackground: 'https://a.invalid/x.png' }, {}, /picture on a website/],
            [{ appBackground: `app://app/@asset/${'0'.repeat(40)}.png` }, {}, /could not be read/],
            [{ textPrimary: '#222233', bgPanel: '#202030' }, {}, /main text is too hard to read/],
            [{}, { foreground: '#151525', background: '#101020' }, /code is too hard to read/],
            [{ accent: 'var(--x)' }, {}, /value that cannot be shared: colors\.accent/],
        ];
        for (const [colors, editor, words] of cases) {
            await share(colors, editor);
            assert.match(await pack(), words);
            await leave();
        }
        await share({});
        await page.fill('[data-field="description"]', 'more at example.com');
        assert.match(await pack(), /A link cannot be shared/);
        await page.fill('[data-field="description"]', 'https://example.com/me');
        assert.match(await pack(), /A link cannot be shared/);
        await page.fill('[data-field="description"]', '50/50 pastel');
        assert.match(await pack(), /“\/” cannot be used here/);
        await leave();
        assert.ok(!fs.existsSync(shared));
    });

    /** What the server holds of the theme sent last. */
    const received = () => {
        const { theme, files } = sentRows().at(-1);
        const { appBackground } = JSON.parse(theme).colors;
        const bytes = Buffer.from(server.env.files.get(`files/${JSON.parse(files).appBackground?.sha256}.${appBackground.split('.').pop()}`) || []);
        return { background: appBackground, bytes };
    };
    /** Play a video in the app: its size, its length, and whether it comes round again. */
    const play = (bytes) => page.evaluate(async data => {
        const { url } = await electronAPI.saveThemeAsset(data);
        const video = Object.assign(document.createElement('video'), { muted: true, loop: true, src: url });
        await new Promise((resolve, reject) => { video.onloadeddata = resolve; video.onerror = () => reject(new Error(video.error.message)); });
        const { videoWidth, videoHeight, duration } = video;
        video.playbackRate = 8;
        let last = 0;
        const loops = new Promise((resolve, reject) => {
            video.ontimeupdate = () => { if (video.currentTime < last) resolve(true); last = video.currentTime; };
            setTimeout(() => reject(new Error('it stopped at ' + video.currentTime)), 15000);
        });
        await video.play();
        await loops;
        const canvas = new OffscreenCanvas(16, 16).getContext('2d');
        canvas.drawImage(video, 0, 0, 16, 16);
        video.pause();
        return { width: videoWidth, height: videoHeight, duration, sound: video.webkitAudioDecodedByteCount, middle: [...canvas.getImageData(8, 8, 1, 1).data] };
    }, 'data:video/webm;base64,' + bytes.toString('base64'));

    await t.check('a video is shared as a short video, which plays and comes round', async () => {
        const video = 'data:video/webm;base64,' + fs.readFileSync(path.join(ROOT, 'src/assets/backgrounds/dracula.webm')).toString('base64');
        const { url, seconds } = await page.evaluate(async data => {
            const { url } = await electronAPI.saveThemeAsset(data);
            const node = Object.assign(document.createElement('video'), { src: url });
            await new Promise(resolve => { node.onloadedmetadata = resolve; });
            return { url, seconds: node.duration };
        }, video);
        await share({ appBackground: url });
        assert.match(await page.textContent('.ts-message'), /first 20 seconds of the video are shared, without sound/);
        const started = Date.now();
        assert.match(await send(), /Thank you!/);
        const { background, bytes } = received();
        assert.strictEqual(background, 'app.webm');
        const about = packages.checkVideo(bytes);
        const frames = countFrames(bytes);
        console.log(`        ${seconds.toFixed(1)} s of video in ${((Date.now() - started) / 1000).toFixed(1)} s: ${about.width}x${about.height}, ${frames} frames, ${(bytes.length / 1e6).toFixed(1)} MB`);
        assert.ok(Math.abs(about.duration / 1000 - Math.min(20, seconds)) < 0.2, `${about.duration} ms of ${seconds} s`);
        assert.ok(frames >= 50, `${frames} of its 60 frames`);
        const shown = await play(bytes);
        assert.deepStrictEqual([shown.width, shown.height, shown.sound], [about.width, about.height, 0]);
        await leave();
    });

    await t.check('a GIF is shared as a video, a still one and an SVG as a picture', async () => {
        const red = gif([[255, 0, 0], [0, 0, 255], [0, 255, 0]], 20);
        const urlOf = (type, bytes) => page.evaluate(async data => (await electronAPI.saveThemeAsset(data)).url, `data:${type};base64,${Buffer.from(bytes).toString('base64')}`);
        const sendWith = async (url) => { server.env.sqlite.exec('DELETE FROM counts'); await share({ appBackground: url }); assert.match(await send(), /Thank you!/); await leave(); return received(); };
        const moving = await sendWith(await urlOf('image/gif', red));
        assert.strictEqual(moving.background, 'app.webm');
        assert.deepStrictEqual(packages.checkVideo(moving.bytes), { width: 64, height: 64, duration: 600 });
        assert.strictEqual(countFrames(moving.bytes), 3);
        for (const still of [await urlOf('image/gif', gif([[255, 0, 0]], 20)),
            await urlOf('image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><script>alert(1)</script><rect width="320" height="180" fill="red"/></svg>')]) {
            const { background, bytes } = await sendWith(still);
            assert.strictEqual(background, 'app.webp');
            packages.checkImage(bytes, 'appBackground');
        }
    });

    await t.check('the tags of one\'s own theme are changed on its card, and kept', async () => {
        await page.click('[data-mp-page="mine"]');
        const mine = '#marketplace-themes-list [data-theme-id="my-night"]';
        const edit = async (...tags) => { await page.click(`${mine} [data-action="tags"]`); for (const tag of tags) await page.click(`[data-pick="${tag}"]`); };
        await edit('Cute');
        await page.keyboard.press('Escape');
        assert.ok(await page.evaluate(() => ThemeMarketplace.isOpen()), 'Escape closes the dialog alone');
        assert.deepStrictEqual(await tagsKept('my-night'), ['Cute', 'Pastel', 'Nature'], 'called off');
        await edit('Cute', 'Pastel', 'Galaxy');
        await page.click('.note-dialog-save');
        assert.strictEqual(await page.innerText(`${mine} .mp-card-tags`), 'Nature\nGalaxy');
        assert.ok(await page.evaluate(() => document.activeElement.dataset.action === 'tags'), 'the focus stays there');
        await page.click(tagButton('Galaxy'));
        assert.deepStrictEqual(await seen(), ['event-horizon', 'my-night']);
        await page.evaluate(() => ThemeMarketplace.showOnly());
        await page.hover(mine);
        await page.click(`${mine} [data-action="share"]`);
        await page.waitForSelector('.ts-dialog');
        await page.click('.ts-dialog [data-pick="Neon"]');
        assert.strictEqual(await pack(), '');
        await leave();
        assert.strictEqual(await page.innerText(`${mine} .mp-card-tags`), 'Nature\nGalaxy\nNeon');
        assert.ok(await page.evaluate(() => document.activeElement.dataset.action === 'share'), 'back on the button it was opened with');
        const stored = await page.evaluate(async () => { await ThemeManager._themeSaveQueue; return JSON.stringify(await electronAPI.stateRead('themes')); });
        assert.match(stored, /"tags":\["Nature","Galaxy","Neon"\]/);
        await page.click('[data-mp-page="community"]');
    });

    await t.check('the question for an address gives what was typed, or nothing when called off', async () => {
        const ask = async (...keys) => {
            const answer = page.evaluate(() => ThemeMarketplace._promptText('Import from GitHub Gist', 'Enter GitHub Gist URL or ID:'));
            await page.waitForSelector('.input-dialog-field:focus');
            for (const key of keys) await page.keyboard.press(key);
            return answer;
        };
        assert.strictEqual(await ask('a', 'b', 'Enter'), 'ab');
        assert.strictEqual(await ask('a', 'Tab', 'Tab', 'Enter'), 'a', 'over Cancel to OK');
        assert.strictEqual(await ask('Enter'), null);
        assert.strictEqual(await ask('a', 'Escape'), null);
        assert.strictEqual(await page.locator('.note-dialog-overlay').count(), 0);
    });

    // ------------------------------------------------------------------ opening a shared file
    const spoiled = (change) => {
        const file = JSON.parse(fs.readFileSync(shared, 'utf8'));
        change(file);
        const name = path.join(profile, `spoiled-${crypto.randomUUID()}.json`);
        fs.writeFileSync(name, JSON.stringify(file));
        return name;
    };
    const bad = () => [
        spoiled(file => { file.theme.colors.accent = 'var(--x, url(https://a.invalid/x))'; }),
        spoiled(file => { file.script = 'alert(1)'; }),
        spoiled(file => { file.theme.name = '<img src=x onerror=alert(1)>'; }),
        spoiled(file => { file.images.appBackground = Buffer.from('<html><script>alert(1)</script>'.repeat(9)).toString('base64'); }),
    ];

    await t.check('Import File opens a shared file, and refuses a spoiled one', async () => {
        const pick = async (file) => {
            await page.evaluate(() => ThemeMarketplace._say(''));
            const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#btn-import-file')]);
            await chooser.setFiles(file);
            return said();
        };
        await page.click('[data-mp-page="mine"]');
        await page.click(tagButton('Retro'));
        const before = await count();
        assert.match(await pick(shared), /^success: Imported/);
        assert.strictEqual(await count(), before + 1);
        assert.strictEqual(await page.locator('.mp-card:visible .mp-card-name').first().innerText(), 'Trời Đêm', 'a filter does not hide what was just added');
        for (const file of bad()) assert.match(await pick(file), /^error: This theme file did not pass the safety check/);
        assert.strictEqual(await count(), before + 1);
    });

    await t.check('so does the Customizer, which can share what is being edited', async () => {
        await page.evaluate(async () => { ThemeMarketplace.closeMarketplace(); await ThemeCustomizer.open('kawaii-dark'); });
        await page.click('[data-tcf-action="share"]');
        assert.strictEqual(await page.locator('.ts-overlay').count(), 0, 'a theme of the app is not the person\'s to share');
        await page.setInputFiles('[data-tcf-import-file]', bad()[0]);
        await page.waitForFunction(() => /did not pass the safety check/.test(document.querySelector('.theme-customizer-view').innerText));
        assert.strictEqual(await page.evaluate(() => ThemeCustomizer.workingTheme.name), 'Kawaii Dark');
        await page.setInputFiles('[data-tcf-import-file]', shared);
        await page.waitForFunction(() => ThemeCustomizer.workingTheme.name === 'Trời Đêm');
        assert.match(await page.evaluate(() => ThemeCustomizer.workingTheme.colors.appBackground), /^app:\/\/app\/@asset\//);
        await page.click('[data-tcf-action="share"]');
        await page.waitForSelector('.ts-dialog');
        assert.strictEqual(await page.inputValue('[data-field="name"]'), 'Trời Đêm');
        assert.strictEqual(await page.inputValue('[data-field="author"]'), 'Bống', 'remembered from last time');
        await leave();
        assert.ok(await page.locator('.tcf-footer').isVisible(), 'the Customizer stays open');
    });

    // ------------------------------------------------------------------ sameko.dev/theme-review
    await t.check('the review page: a theme taken down by a slip is restored on its card, or later from its own page', async () => {
        server.list = null;
        const opened = app.waitForEvent('window');
        await app.evaluate(({ BrowserWindow }, url) => { new BrowserWindow({ show: false, width: 1200, height: 900 }).loadURL(url); }, new URL('/theme-review.html', process.env.SAMEKO_THEME_SERVER).href);
        const site = await opened;
        const errors = [];
        site.on('pageerror', error => errors.push(error.message));
        try {
            await site.fill('#key', KEYS.REVIEW_KEY);
            await site.click('#enter button');
            const one = site.locator('.card', { hasText: 'Peach Hills' });
            const press = (name) => one.getByRole('button', { name, exact: true }).click();
            const title = (words) => site.waitForFunction(right => document.getElementById('title').textContent === right, words);
            const tab = async (name) => { await site.click(`[data-page="${name}"]`); await site.waitForSelector(`[data-page="${name}"][aria-pressed="true"]`); };
            const ids = async () => (await (await fetch(process.env.SAMEKO_THEME_SERVER + '/index.json')).json()).themes.map(theme => theme.id).sort();
            await one.waitFor();
            const all = await ids();
            const without = all.filter(id => id !== 'peach-hills');
            const [many, fewer] = [all.length, without.length].map(n => `${n} themes published`);
            await title(many);
            assert.strictEqual(await one.locator('.pictures img').count(), 2);

            await press('Take down…');
            await press('Take down');
            assert.deepStrictEqual(await ids(), all, 'not without a reason');
            await press('Back');
            await press('Take down…');
            await one.locator('input').fill('Oops');
            await press('Take down');
            await title(fewer);
            assert.deepStrictEqual(await ids(), without);
            assert.match(await one.textContent(), /Taken down: Oops\. You can restore it until /);
            await press('Restore');
            await title(many);
            assert.deepStrictEqual(await ids(), all);

            await press('Take down…');
            await press('Take down');
            await title(fewer);
            assert.strictEqual(await site.textContent('[data-page="taken"]'), 'Taken down (1)');
            await tab('taken');
            await title('1 theme taken down');
            // Its pictures are not public any more; the reviewer still sees them.
            await site.waitForFunction(() => { const list = [...document.querySelectorAll('.card img')]; return list.length === 3 && list.every(img => img.src.startsWith('blob:') && img.naturalWidth > 0); });
            await press('Restore');
            await title('Themes taken down');
            assert.deepStrictEqual(await ids(), all);
            await tab('published');
            await title(many);
            await tab('taken');
            await site.getByText('Nothing was taken down in the last 30 days.').waitFor();
            assert.deepStrictEqual(errors, []);
        } finally { await site.close(); }
    });

    await t.check('the review page draws a theme as its card in the app does, whatever the theme leaves out', async () => {
        let state = 7;
        const random = (n) => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return (state >>> 8) % n; };
        const digits = (n) => Array.from({ length: n }, () => random(16).toString(16)).join('');
        const color = () => [() => '#' + digits([3, 4, 6, 8][random(4)]), () => `rgb(${random(256)}, ${random(256)}, ${random(256)})`, () => `rgba(${random(256)},${random(256)}, ${random(256)}, 0.${random(10)}${1 + random(9)})`][random(3)]();
        const some = (from, needed = []) => Object.fromEntries(Object.entries(from).filter(([key]) => needed.includes(key) || random(2)).map(([key, make]) => [key, make()]));
        const colorKeys = ['accent', 'textPrimary', 'textSecondary', 'bgPanel', 'editorBg', 'bgOceanLight', 'bgOceanMedium', 'bgOceanDeep', 'bgOceanDark', 'textMuted', 'border', 'borderStrong', 'terminalText', 'success', 'warning', 'btnPrimaryBg', 'btnPrimaryText', 'buttonTextOnAccent'];
        const editorKeys = ['background', 'foreground', 'lineHighlight', 'cursor', 'lineNumber', 'lineNumberActive'];
        const drawn = Array.from({ length: 400 }, () => ({
            colors: some({ ...Object.fromEntries(colorKeys.map(key => [key, color])), bgOpacity: () => random(101), bgBrightness: () => random(201), bgPosition: () => ['left top', 'center', '20% 80%'][random(3)], appBackground: () => ['app.webp', 'app.webm', '', 'assets/backgrounds/mocha.webm', 'assets/backgrounds/background.jpg'][random(5)] }, colorKeys.slice(0, 5)),
            editor: { base: ['vs', 'vs-dark'][random(2)], ...some({ ...Object.fromEntries(editorKeys.map(key => [key, color])), bracketPairs: () => Array.from({ length: random(4) }, color) }, ['background', 'foreground']),
                syntax: some(Object.fromEntries(['comment', 'keyword', 'string', 'number', 'type', 'function', 'variable', 'operator', 'bracket'].map(key => [key, () => ({ color: ['', '#'][random(2)] + digits([3, 4, 6, 8][random(4)]), fontStyle: ['', 'italic', 'bold italic', 'bold'][random(4)] })]))) },
        }));
        /** How many of the themes the two draw differently, and the first of those. */
        const compare = (source) => page.evaluate(([code, list]) => {
            (0, eval)(code);
            const tell = (node) => {
                if (node.nodeType === Node.TEXT_NODE) return /^\s*\n\s*$/.test(node.data) ? [] : [node.data];
                const of = (name) => node.style.getPropertyValue(name).trim();
                const own = [...node.style].filter(name => name.startsWith('--')).sort().map(name => name + ': ' + of(name));
                const ink = of('color');
                return [[node.localName, [...node.classList].join(' '), node.getAttribute('href'), ink && (ThemeManager._monacoColor(ink) || ink), of('font-style'), ...own, ...[...node.childNodes].flatMap(tell)]];
            };
            const holder = document.createElement('div');
            const different = [];
            for (const theme of [...ThemeManager.themes.values(), ...list]) {
                holder.innerHTML = ThemeMarketplace._renderPreview(ThemeMarketplace.drawingOf(structuredClone(theme)), '');
                holder.querySelector('.tp-wall')?.remove();   // where the picture is differs by nature
                const [app, web] = [holder.firstElementChild, window.drawThemeWindow(structuredClone(theme))].map(node => JSON.stringify(tell(node)));
                if (app !== web) different.push([app, web]);
            }
            return [different.length, different[0]];
        }, [source, drawn]);
        const source = fs.readFileSync(path.join(ROOT, 'docs', 'assets', 'js', 'theme-window.js'), 'utf8');
        const [count, first] = await compare(source);
        assert.strictEqual(count, 0, JSON.stringify(first));
        for (const [code, mistake] of [['c.textMuted ?? c.textSecondary', 'c.textMuted'], ["css(c.buttonTextOnAccent, '#ffffff')", "'#ffffff'"], ["'#0431fa' : '#ffd700'", "'#ffd700' : '#0431fa'"], ['if (editor.bracketPairs?.length)', 'if (false)'],
            ['? 100 : 50)', '? 50 : 100)'], ["dataset.code === 'type' &&", "dataset.code !== 'type' &&"], ['>main.cpp', '>a.cpp'], ['i === 3', 'i === 2'], ['c.bgOceanDeep ?? c.accent', 'c.accent']]) {
            assert.ok(source.includes(code), code);
            assert.ok((await compare(source.replace(code, () => mistake)))[0] > 0, 'nobody noticed: ' + mistake);
        }
    });

    await t.check('no address outside the app was asked for by the page, and nothing broke', () => {
        assert.deepStrictEqual(outside.filter(url => !url.includes('a.invalid/x.png')), []);
        assert.deepStrictEqual(pageErrors, []);
    });

    await close();
    await server.close();
    t.finish();
})().catch(error => { console.error(error); process.exit(1); });
