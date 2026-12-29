'use strict';

// The community themes service (app/services/theme-store.js) against a real HTTP server that
// misbehaves in every way a broken or hostile store could. Electron is stubbed; the data folder is
// a temp folder.

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const Module = require('module');

const userData = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-store-')));
const electron = { app: { getPath: () => userData, isPackaged: false }, net: { fetch: (...args) => fetch(...args) } };
const load = Module._load;
Module._load = function (request, ...rest) {
    return request === 'electron' ? electron : load.call(this, request, ...rest);
};
const warnings = [];
console.warn = (...args) => { warnings.push(args.join(' ')); };

const gate = require('../../app/shared/theme-package');
const { THEME_STORE } = require('../../app/shared/constants');
const { startThemeServer } = require('../helpers/theme-server');
const servicePath = require.resolve('../../app/services/theme-store');
const freshService = () => { delete require.cache[servicePath]; return require(servicePath); };

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const WEBP = Buffer.from('UklGRjAAAABXRUJQVlA4ICQAAABwAQCdASoQABAABUB8JaACdAFAAAD+4cNztWx+Fbqqnr5TAAA=', 'base64');
const pictureOfWidth = (width) => { const b = Buffer.from(WEBP); b.writeUInt16LE(width, 26); return b; };
const WALLPAPER = pictureOfWidth(20);
const THUMB = pictureOfWidth(21);

const theme = (name, background = '') => ({
    name, author: 'Someone', description: '', type: 'dark', tags: ['Anime', 'Galaxy'],
    colors: { accent: '#ffaacc', textPrimary: '#ffffff', textSecondary: '#dddddd', bgPanel: '#101020', editorBg: '#101020', appBackground: background },
    editor: { base: 'vs-dark', background: '#101020', foreground: '#ffffff', syntax: { keyword: { color: 'ffaacc' } } },
});
const listed = (bytes) => ({ sha256: sha256(bytes), bytes: bytes.length });
const plain = { id: 'plain', rev: sha256('1'), added: '2026-12-24', theme: theme('Plain'), images: {} };
const pictured = { id: 'pictured', rev: sha256('2'), added: '2026-12-24', theme: theme('Pictured', 'app.webp'), images: { appBackground: listed(WALLPAPER), thumb: listed(THUMB) } };
const indexOf = (...themes) => JSON.stringify({ format: gate.INDEX_FORMAT, formatVersion: 1, themes });

/** What the server does: path -> (request, response). */
let routes = {};
let requests = [];
const send = (body, status = 200, headers = {}) => (req, res) => { res.writeHead(status, headers); res.end(body); };
const goodStore = () => ({
    '/store/index.json': send(indexOf(plain, pictured)),
    [`/store/files/${sha256(WALLPAPER)}.webp`]: send(WALLPAPER),
    [`/store/files/${sha256(THUMB)}.webp`]: send(THUMB),
});
const server = http.createServer((req, res) => {
    requests.push(req);
    (routes[req.url] || send('not found', 404))(req, res);
});
const clearData = () => { for (const name of fs.readdirSync(userData)) fs.rmSync(path.join(userData, name), { recursive: true, force: true }); };
const files = (dir) => { try { return fs.readdirSync(path.join(userData, dir)); } catch (_) { return []; } };

let failed = 0;
let passed = 0;
async function check(name, fn) {
    clearData();
    routes = goodStore();
    requests = [];
    try { await fn(freshService()); passed++; console.log('  PASS  ' + name); }
    catch (error) { failed++; console.log('  FAIL  ' + name + '\n        ' + String(error.stack).replace(/\n/g, '\n        ')); }
}

(async () => {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    process.env.SAMEKO_THEME_SERVER = `http://127.0.0.1:${server.address().port}/store`;

    await check('loading the service asks for nothing', async () => {
        await new Promise(resolve => setTimeout(resolve, 100));
        assert.strictEqual(requests.length, 0);
    });

    await check('the list, a small picture and an install', async (store) => {
        const { themes, offline } = await store.list();
        assert.deepStrictEqual([themes.map(t => [t.id, t.thumb]), offline], [[['plain', false], ['pictured', true]], false]);
        assert.ok(!('images' in themes[1]), 'hashes stay in the main process');
        assert.strictEqual(await store.thumb('pictured'), 'data:image/webp;base64,' + THUMB.toString('base64'));

        const { theme: got, rev } = await store.install('pictured');
        const asset = /^app:\/\/app\/@asset\/([0-9a-f]{40}\.webp)$/.exec(got.colors.appBackground);
        assert.ok(asset, got.colors.appBackground);
        assert.ok(fs.readFileSync(path.join(userData, 'theme-assets', asset[1])).equals(WALLPAPER));
        assert.strictEqual(rev, pictured.rev);
        assert.strictEqual((await store.install('plain')).theme.colors.appBackground, '');
    });

    await check('small pictures are downloaded once and swept when they leave the list', async (store) => {
        await store.list();
        await store.thumb('pictured');
        await store.thumb('pictured');
        const later = freshService();
        await later.list();
        await later.thumb('pictured');
        assert.strictEqual(requests.filter(r => r.url.includes('/files/')).length, 1);
        routes['/store/index.json'] = send(indexOf(plain));
        await later.list();
        await new Promise(resolve => setTimeout(resolve, 100));
        assert.deepStrictEqual(files('theme-store'), ['index.json']);
    });

    await check('no cookies or other traces are sent', async (store) => {
        await store.list();
        const { cookie, authorization, referer } = requests[0].headers;
        assert.deepStrictEqual([cookie, authorization, referer], [undefined, undefined, undefined]);
    });

    await check('without a connection the last list is shown, and nothing without one', async (store) => {
        routes = {};
        assert.deepStrictEqual(await store.list(), { error: 'offline' });
        routes = goodStore();
        await store.list();
        for (const down of [send('', 500), send('', 404), send('<html>Sign in to Wi-Fi</html>'), send('{"format":'), (req) => req.socket.destroy()]) {
            routes['/store/index.json'] = down;
            const { themes, offline } = await freshService().list();
            assert.deepStrictEqual([themes.length, offline], [2, true]);
        }
    });

    await check('a list made for a newer app says so', async (store) => {
        routes['/store/index.json'] = send(indexOf().replace('"formatVersion":1', '"formatVersion":2'));
        assert.deepStrictEqual(await store.list(), { error: 'newer' });
    });

    await check('a list changed on the disk is checked again', async (store) => {
        await store.list();
        const file = path.join(userData, 'theme-store', 'index.json');
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"accent":"#ffaacc"', '"accent":"url(https://evil.example)"'));
        routes = {};
        assert.deepStrictEqual((await freshService().list()).themes.map(t => t.id), ['pictured']);
    });

    await check('an endless answer is cut off', async (store) => {
        let sent = 0;
        let closed = false;
        const endless = (req, res) => {
            res.writeHead(200);
            const block = Buffer.alloc(1024 * 1024, 32);
            const more = () => { while (!closed && res.write(block)) sent++; };
            res.on('drain', () => { sent++; more(); });
            res.on('close', () => { closed = true; });
            more();
        };
        routes['/store/index.json'] = endless;
        assert.deepStrictEqual(await store.list(), { error: 'offline' });
        await new Promise(resolve => setTimeout(resolve, 200));
        assert.ok(closed && sent < 64, `closed ${closed} after ${sent} MB`);
    });

    await check('a picture other than the approved one is never saved', async (store) => {
        await store.list();
        const evil = {
            'another picture': pictureOfWidth(22), 'a page': Buffer.from('<script>alert(1)</script>'), 'nothing': Buffer.alloc(0),
            'the picture and more': Buffer.concat([WALLPAPER, Buffer.from('x')]), 'half of it': WALLPAPER.subarray(0, 30),
        };
        for (const [name, bytes] of Object.entries(evil)) {
            routes[`/store/files/${sha256(WALLPAPER)}.webp`] = send(bytes);
            routes[`/store/files/${sha256(THUMB)}.webp`] = send(bytes);
            await assert.rejects(store.install('pictured'), Error, name);
            await assert.rejects(store.thumb('pictured'), Error, name);
        }
        assert.deepStrictEqual([files('theme-assets'), files('theme-store')], [[], ['index.json']]);
    });

    await check('an approved hash of something that is not a picture is still refused', async (store) => {
        const page = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>');
        const entry = JSON.parse(JSON.stringify(pictured));
        entry.images.appBackground = listed(page);
        routes['/store/index.json'] = send(indexOf(entry));
        routes[`/store/files/${sha256(page)}.webp`] = send(page);
        await store.list();
        await assert.rejects(store.install('pictured'), /not a/);
        assert.deepStrictEqual(files('theme-assets'), []);
    });

    await check('a small picture changed on the disk is downloaded again', async (store) => {
        await store.list();
        await store.thumb('pictured');
        fs.writeFileSync(path.join(userData, 'theme-store', sha256(THUMB) + '.webp'), 'not it');
        assert.ok((await store.thumb('pictured')).endsWith(THUMB.toString('base64')));
    });

    await check('only a listed id is looked up', async (store) => {
        await store.list();
        const before = requests.length;
        for (const id of ['../index', '../../settings', '__proto__', 'constructor', '', null, undefined, {}, ['plain']]) {
            await assert.rejects(store.install(id), error => error.code === 'gone', String(id));
            await assert.rejects(store.thumb(id), error => error.code === 'gone', String(id));
        }
        assert.strictEqual(requests.length, before);
    });

    await check('a shared file is written, and opens as the same theme', async (store) => {
        const { text, fileName } = store.makePackage(theme('Hoa Đào', 'app.webp'), { appBackground: new Uint8Array(WALLPAPER), thumb: new Uint8Array(THUMB) });
        assert.strictEqual(fileName, 'hoa-dao.sameko-theme.json');
        const { theme: got, problems } = await store.openPackage(text);
        assert.deepStrictEqual(problems, []);
        assert.match(got.colors.appBackground, /^app:\/\/app\/@asset\/[0-9a-f]{40}\.webp$/);
        assert.strictEqual(files('theme-assets').length, 1);

        const evil = JSON.parse(text);
        evil.theme.colors.accent = 'url(https://evil.example/x.png)';
        const refused = await store.openPackage(JSON.stringify(evil));
        assert.ok(refused.problems.length === 1 && !refused.theme);
        assert.throws(() => store.makePackage(evil.theme, {}), error => error.problems.length > 0);
    });

    await check('a theme is sent with one key for good, and asked about with it', async (store) => {
        const server = await startThemeServer();
        try {
            await assert.rejects(store.sent('0'.repeat(32)), /nothing was sent/);
            assert.deepStrictEqual([server.requests, files('state')], [[], []], 'no key is made by asking');
            assert.deepStrictEqual([await store.mine(), server.requests.length], [{ ids: [], down: [] }, 0], 'who never sent one asks nothing');
            const { id, themeId, state } = await store.send(theme('Hoa Đào', 'app.webp'), { appBackground: new Uint8Array(WALLPAPER), thumb: new Uint8Array(THUMB) }, 'https://example.com/me');
            assert.deepStrictEqual([state, themeId, (await store.mine()).ids], ['published', 'hoa-dao', ['hoa-dao']]);
            assert.deepStrictEqual(await store.sent(id), { state: 'published', note: '' });
            const row = server.env.sqlite.prepare('SELECT * FROM sent').get();
            assert.strictEqual(row.source, 'https://example.com/me');
            assert.ok(Buffer.from(server.env.files.get(`files/${sha256(WALLPAPER)}.webp`)).equals(WALLPAPER));

            const at = Date.now();
            server.env.sqlite.prepare("UPDATE sent SET state = 'taken-down', at = ?, note = 'Why'").run(at);
            server.env.sqlite.exec("CREATE TABLE kept AS SELECT * FROM themes WHERE id = 'hoa-dao'; DELETE FROM themes WHERE id = 'hoa-dao'");
            assert.deepStrictEqual(await store.mine(), { ids: [], down: [{ id, at, state: 'taken-down', name: 'Hoa Đào', note: 'Why' }] });
            server.env.sqlite.exec("INSERT INTO themes SELECT * FROM kept; DROP TABLE kept; UPDATE sent SET state = 'published'");

            await assert.rejects(store.takeBack('../review'), /nothing was sent/);
            server.env.sqlite.exec("CREATE TRIGGER broken BEFORE UPDATE ON sent WHEN NEW.state = 'removed' BEGIN SELECT RAISE(ABORT, 'broken'); END");
            await assert.rejects(store.takeBack('hoa-dao'), /500/, 'nobody is told it is gone while it is not');
            server.env.sqlite.exec('DROP TRIGGER broken');
            await store.takeBack('hoa-dao');
            await store.takeBack('hoa-dao');   // gone already
            assert.deepStrictEqual([await store.mine(), (await store.sent(id)).state], [{ ids: [], down: [] }, 'removed']);

            const again = freshService();
            assert.strictEqual((await again.send(theme('Other'), {}, '')).themeId, 'other');
            assert.strictEqual((await again.send(theme('New name'), {}, '', 'other')).themeId, 'other', 'the same theme under a new name');
            assert.strictEqual((await again.send(theme('Next'), {}, '', '../x')).themeId, 'next');
            const senders = server.env.sqlite.prepare('SELECT DISTINCT sender FROM sent').all();
            assert.strictEqual(senders.length, 1);
            const { key } = JSON.parse(fs.readFileSync(path.join(userData, 'state', 'theme-sender.json'), 'utf8'));
            assert.strictEqual(senders[0].sender, sha256(key), 'the server keeps only a hash of it');
        } finally { await server.close(); }
    });

    await check('a video is sent as the one kind of WebM and comes back from the server as a video', async (store) => {
        const server = await startThemeServer();
        const frames = [{ time: 0, data: Uint8Array.from([0x82, 0x49, 0x83, 0x42, 0x00, 0x13, 0xf0, 0x0b, 0x30, 0, 0, 1]) }, { time: 40, data: Uint8Array.from([0x86, 1, 2]) }];
        try {
            const ids = async () => (await store.list()).themes.map(entry => entry.id);
            assert.ok(!(await ids()).includes('moving'));
            const { id } = await store.send(theme('Moving', 'app.webm'), { appBackground: { width: 320, height: 180, duration: 80, frames }, thumb: new Uint8Array(THUMB) }, '');
            const bytes = Buffer.from(server.env.files.get([...server.env.files.keys()].find(name => name.endsWith('.webm'))));
            assert.deepStrictEqual(gate.checkVideo(bytes), { width: 320, height: 180, duration: 80 });
            assert.strictEqual((await ids())[0], 'moving', 'the newest comes first');
            const { colors } = (await store.install('moving')).theme;
            assert.match(colors.appBackground, /^app:\/\/app\/@asset\/[0-9a-f]{40}\.webm$/);
            assert.ok(fs.readFileSync(path.join(userData, 'theme-assets', colors.appBackground.split('/').pop())).equals(bytes));
            assert.strictEqual(await store.thumb('moving'), 'data:image/webp;base64,' + THUMB.toString('base64'));
            assert.strictEqual((await store.sent(id)).state, 'published');
        } finally { await server.close(); }
    });

    await check('why a theme was not taken is passed on; a line that breaks once is tried again', async (store) => {
        const server = await startThemeServer();
        const real = electron.net.fetch;
        try {
            await assert.rejects(store.send({ ...theme('x'), name: '' }, {}, ''), error => error.reason === 'problems' && error.problems.length === 1);
            assert.strictEqual(server.requests.length, 0, 'the check here comes first');
            server.env.sqlite.exec("UPDATE themes SET id = 'hoa-dao' WHERE id = 'everforest'");
            await assert.rejects(store.send(theme('Hoa Đào'), {}, ''), error => error.reason === 'taken');
            let broken = 0;
            electron.net.fetch = (url, options) => (options.method === 'PUT' && !broken++ ? Promise.reject(new Error('reset')) : fetch(url, options));
            const { id } = await store.send(theme('Once', 'app.webp'), { appBackground: new Uint8Array(WALLPAPER), thumb: new Uint8Array(THUMB) }, '');
            assert.strictEqual((await store.sent(id)).state, 'published');
            electron.net.fetch = () => Promise.reject(new Error('offline'));
            await assert.rejects(store.send(theme('Never'), {}, ''), error => error.reason === 'offline');
        } finally { electron.net.fetch = real; await server.close(); }
    });

    await check('the only page it opens is the form for reporting a theme', async (store) => {
        assert.strictEqual(store.pageUrl('report', 'plain'), THEME_STORE.REPORT + 'plain');
        for (const [page, id] of [['submit'], ['report', '../x'], ['report', 'a&b=c'], ['report', ['plain']], ['https://evil.example'], ['constructor'], [undefined]]) {
            assert.strictEqual(store.pageUrl(page, id), null);
        }
    });

    await check('pictures go to the fast address, and to the usual one when that breaks, in every combination', async () => {
        const real = electron.net.fetch;
        const FAST = 'https://sameko-dev-cpp.pages.dev/api/themes';
        const USUAL = 'https://sameko.dev/api/themes';
        // What a picture meets at the fast address: it breaks before the server has it, or after.
        const ways = ['works', 'breaks before', 'breaks after', 'refused'];
        for (const first of ways) for (const second of ways) for (const isUsualUp of [true, false]) {
            clearData();
            const server = await startThemeServer();
            const asked = [];
            const met = { appBackground: first, thumb: second };
            electron.app.isPackaged = true;
            electron.net.fetch = async (url, options) => {
                const base = [FAST, USUAL].find(one => url.startsWith(one + '/') || url === one);
                assert.ok(base, 'another server was asked: ' + url);
                const kind = options.method === 'PUT' ? url.split('/').pop() : '';
                asked.push([options.method, kind, base === FAST ? 'fast' : 'usual'].join(' '));
                const way = base === FAST ? met[kind] : kind && !isUsualUp ? 'breaks before' : 'works';
                if (way === 'breaks before') throw new Error('broken');
                if (way === 'refused') return new Response('{"reason":"closed"}', { status: 409 });
                const answer = await real(process.env.SAMEKO_THEME_SERVER + url.slice(base.length), options);
                if (way === 'breaks after') { await answer.text(); throw new Error('broken'); }
                return answer;
            };
            try {
                const wanted = ['POST  usual'];
                let ends = 'published';
                for (const [kind, way] of Object.entries(met)) {
                    if (ends !== 'published') break;
                    wanted.push(`PUT ${kind} fast`);
                    if (way.startsWith('breaks')) { wanted.push(`PUT ${kind} usual`); if (!isUsualUp) ends = 'offline'; }
                    if (way === 'refused') ends = 'closed';
                }
                const pictures = { appBackground: new Uint8Array(WALLPAPER), thumb: new Uint8Array(THUMB) };
                const got = await freshService().send(theme('Fast', 'app.webp'), pictures, '').then(({ state }) => state, error => (error.status === 409 ? 'closed' : error.reason));
                assert.deepStrictEqual([got, asked], [ends, wanted], [first, second, isUsualUp].join(', '));
            } finally { electron.app.isPackaged = false; electron.net.fetch = real; await server.close(); }
        }
    });

    await check('an installed app asks only its own server', async (store) => {
        electron.app.isPackaged = true;
        const asked = [];
        const real = electron.net.fetch;
        electron.net.fetch = async (url) => { asked.push(url); throw new Error('offline'); };
        try { await store.list(); } finally { electron.app.isPackaged = false; electron.net.fetch = real; }
        assert.deepStrictEqual(asked, ['https://sameko.dev/api/themes/index.json']);
    });

    server.closeAllConnections();
    server.close();
    fs.rmSync(userData, { recursive: true, force: true });
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exitCode = failed ? 1 : 0;
})();
