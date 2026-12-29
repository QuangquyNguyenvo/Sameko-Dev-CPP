'use strict';

// theme-server/api.mjs, the server of the community themes: what it lets in, who may see or decide
// what, what every app is given, and what is left of a theme afterwards. SQLite and a Map stand in for
// Cloudflare's stores.

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { KEYS, makeEnv } = require('../helpers/theme-server');
const packages = require('../../app/shared/theme-package');
const { gate, bundled, readSeed } = require('../../theme-server/seed');

const WEBP = Buffer.from('UklGRjAAAABXRUJQVlA4ICQAAABwAQCdASoQABAABUB8JaACdAFAAAD+4cNztWx+Fbqqnr5TAAA=', 'base64');
const KEY_FRAME = Uint8Array.from([0x82, 0x49, 0x83, 0x42, 0x00, 0x13, 0xf0, 0x0b, 0x30, 0, 0, 1]);   // 320 x 180
const VIDEO = Buffer.from(packages.writeVideo({ width: 320, height: 180, duration: 70, frames: [{ time: 0, data: KEY_FRAME }, { time: 33, data: Uint8Array.from([0x86, 1, 2]) }] }));
const OTHER = Buffer.from(WEBP); OTHER.writeUInt16LE(20, 26);   // 20 pixels wide
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const theme = ({ colors, ...over } = {}) => ({
    name: 'Trời Đêm', author: 'Bống', description: 'Xanh đậm', type: 'dark', tags: ['Anime'],
    colors: { accent: '#ffaacc', textPrimary: '#ffffff', textSecondary: '#dddddd', bgPanel: '#101020', editorBg: '#101020', ...colors },
    editor: { base: 'vs-dark', background: '#101020', foreground: '#ffffff', syntax: { keyword: { color: 'ffaacc' } } },
    ...over,
});
const filesOf = (pictures) => Object.fromEntries(Object.entries(pictures).map(([kind, bytes]) => [kind, { sha256: sha256(bytes), bytes: bytes.length }]));
const PICTURED = { colors: { appBackground: 'app.webp' } };
const PICTURES = { appBackground: WEBP, thumb: WEBP };
// Alice and Bob had a theme taken down before, so theirs wait for the reviewer; Carol's and Dan's do not.
const [ALICE, BOB, CAROL, DAN] = ['a', 'b', 'c', 'd'].map(letter => letter.repeat(64));

let passed = 0;
let failed = 0;
const realNow = Date.now;

(async () => {
    const { handle, LIMITS } = await import('../../theme-server/api.mjs');

    async function check(name, fn) {
        const env = makeEnv();
        for (const key of [ALICE, BOB]) env.sqlite.prepare('INSERT INTO watched VALUES (?)').run(sha256(key));
        const call = async (method, address, { key, bearer, body, headers = {}, ip = '1.2.3.4' } = {}) => {
            const isJson = body && !(body instanceof Uint8Array) && typeof body !== 'string';
            const response = await handle(new Request('https://sameko.dev/api/themes' + address, {
                method, body: isJson ? JSON.stringify(body) : body,
                headers: { 'cf-connecting-ip': ip, ...(isJson ? { 'content-type': 'application/json' } : {}), ...(key ? { 'x-sender-key': key } : {}), ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...headers },
            }), env);
            const bytes = Buffer.from(await response.arrayBuffer());
            let told = null;
            try { told = JSON.parse(bytes); } catch (_) { /* a picture */ }
            return { ...told, status: response.status, headers: response.headers, bytes };
        };
        /** Send a whole theme; the id it got. */
        const send = async (sent = theme(), pictures = {}, options = {}) => {
            const answer = await call('POST', '', { key: ALICE, body: { theme: sent, files: filesOf(pictures), source: 'me' }, ...options });
            assert.strictEqual(answer.status, 201, JSON.stringify(answer));
            for (const [kind, bytes] of Object.entries(pictures)) assert.strictEqual((await call('PUT', `/${answer.id}/${kind}`, { key: ALICE, ...options, body: bytes })).status, 200);
            return answer.id;
        };
        const review = (method = 'GET', address = '', body) => call(method, '/review' + address, { bearer: KEYS.REVIEW_KEY, body });
        const approve = async (id) => { const { status, state } = await review('POST', '/' + id, { approve: true }); assert.deepStrictEqual([status, state], [200, 'published']); };
        /** The themes as the app reads them. */
        const listed = async () => {
            const { themes, dropped } = gate.readIndex((await call('GET', '/index.json')).bytes);
            assert.strictEqual(dropped, 0, 'the app shows every one');
            return themes;
        };
        const publicFiles = () => [...env.files.keys()].filter(name => name.startsWith('files/')).sort();
        const stateOf = async (id, key = ALICE) => (await call('GET', '/' + id, { key })).state;
        try { await fn({ env, call, send, review, approve, listed, publicFiles, stateOf }); passed++; console.log('  PASS  ' + name); }
        catch (error) { failed++; console.log('  FAIL  ' + name + '\n        ' + String(error.stack).replace(/\n/g, '\n        ')); }
        finally { Date.now = realNow; env.sqlite.close(); }
    }

    await check('a theme is sent, looked at and approved; then every app gets it, pictures included', async ({ env, call, send, review, approve, listed, publicFiles, stateOf }) => {
        const id = await send(theme(PICTURED), PICTURES);
        assert.strictEqual(await stateOf(id), 'waiting');
        const [shown, ...more] = (await review()).themes;
        assert.deepStrictEqual([shown.id, shown.themeId, shown.name, shown.source, shown.isUpdate, more.length], [id, 'troi-dem', 'Trời Đêm', 'me', false, 0]);
        assert.match(shown.preview, /^<svg /);
        assert.ok((await review('GET', `/${id}/appBackground`)).bytes.equals(WEBP));
        assert.deepStrictEqual([await listed(), publicFiles()], [[], []], 'nothing of it is public yet');
        assert.strictEqual((await call('GET', `/files/${sha256(WEBP)}.webp`)).status, 404);

        await approve(id);
        assert.strictEqual(await stateOf(id), 'published');
        const [{ id: themeId, added, theme: got, images }, ...others] = await listed();
        assert.deepStrictEqual([themeId, added, got.name, got.author, others.length], ['troi-dem', new Date().toISOString().slice(0, 10), 'Trời Đêm', 'Bống', 0]);
        const file = await call('GET', `/files/${images.appBackground.sha256}.webp`);
        assert.ok(file.bytes.equals(WEBP));
        assert.deepStrictEqual(['content-type', 'x-content-type-options'].map(name => file.headers.get(name)), ['image/webp', 'nosniff']);
        assert.match(file.headers.get('cache-control'), /immutable/);
        assert.deepStrictEqual([...env.files.keys()], publicFiles(), 'the copies for the reviewer are gone');
        assert.deepStrictEqual((await review()).themes, []);
        assert.strictEqual((await call('GET', '/' + id, { key: BOB })).status, 404, 'only its sender may ask');
        const answer = (await call('GET', '/index.json')).bytes.toString();
        assert.ok(!answer.includes(sha256(ALICE)) && !answer.includes('"me"'), 'the list says nothing about the sender');
    });

    await check('a shared theme is there for every app at once', async ({ env, call, review, listed, publicFiles, stateOf }) => {
        const plain = await call('POST', '', { key: CAROL, body: { theme: theme({ name: 'Plain' }), files: {}, source: 'x' } });
        assert.deepStrictEqual([plain.status, plain.state], [201, 'published']);
        const { id, state } = await call('POST', '', { key: CAROL, body: { theme: theme(PICTURED), files: filesOf(PICTURES), source: 'me' } });
        const put = async (kind) => (await call('PUT', `/${id}/${kind}`, { key: CAROL, body: PICTURES[kind] })).state;
        assert.deepStrictEqual([state, await put('thumb'), (await listed()).length], ['uploading', 'uploading', 1], 'not before all of it is here');
        assert.deepStrictEqual([await put('appBackground'), await put('appBackground'), await stateOf(id, CAROL)], ['published', 'published', 'published'], 'a picture sent twice says the same');
        assert.deepStrictEqual([(await listed()).map(entry => entry.id).sort(), [...env.files.keys()]], [['plain', 'troi-dem'], publicFiles()]);
        const { themes, published } = await review();
        assert.deepStrictEqual([themes, published.find(one => one.id === 'troi-dem').source], [[], 'me']);
        assert.ok(Math.abs(published[0].changed - Date.now()) < 60000);
    });

    await check('a renamed theme stays the same theme, and no two themes have one name', async ({ call, send, review, listed }) => {
        const share = async (key, name, updates) => { const { status, themeId, reason } = await call('POST', '', { key, ip: String(Math.random()), body: { theme: theme({ name }), files: {}, updates } }); return status === 201 ? themeId : reason; };
        const names = async () => (await listed()).map(one => `${one.id}: ${one.theme.name}`).sort();
        assert.strictEqual(await share(CAROL, 'Moon'), 'moon');
        assert.strictEqual(await share(CAROL, 'Night Star', 'moon'), 'moon');
        assert.deepStrictEqual(await names(), ['moon: Night Star']);
        assert.strictEqual(await share(DAN, 'night-star!'), 'taken', 'the name it has');
        assert.strictEqual(await share(DAN, 'Moon'), 'taken', 'the name it had: people may still know it by that');
        assert.strictEqual(await share(CAROL, 'Moon'), 'taken', 'a new theme does not replace the renamed one');
        assert.strictEqual(await share(CAROL, 'Night Star'), 'moon', 'its present name is enough');
        assert.strictEqual(await share(DAN, 'Mine', 'moon'), 'mine', 'nobody renames a theme of somebody else');
        assert.strictEqual(await share(DAN, 'Night Star', 'mine'), 'taken');
        assert.strictEqual(await share(CAROL, 'Mine', 'moon'), 'taken');
        for (const odd of [7, null, {}, ['moon'], 'x'.repeat(9999), "moon' OR 1", 'gone']) assert.strictEqual(await share(DAN, 'Mine', odd), 'mine');
        assert.deepStrictEqual(await names(), ['mine: Mine', 'moon: Night Star']);
        assert.strictEqual(await share(CAROL, 'Moon', 'moon'), 'moon', 'and back');
        assert.strictEqual(await share(DAN, 'Night Star'), 'night-star', 'the name is free again');
        const taken = (await review('POST', '/published/moon', { refuse: 'x' })).taken;
        assert.deepStrictEqual((await call('GET', '/mine', { key: CAROL })).down.map(one => one.name), ['Moon'], 'told by the name it had last');
        assert.strictEqual(await share(DAN, 'Moon', 'night-star'), 'night-star', 'so is that of one that was taken down');
        assert.deepStrictEqual([(await review('POST', '/taken/' + taken, {})).reason, await names()], ['name-used', ['mine: Mine', 'night-star: Moon']]);
    });

    await check('a theme that still waits can be renamed too', async ({ call, review, approve, listed }) => {
        const share = async (key, name, updates) => (await call('POST', '', { key, ip: String(Math.random()), body: { theme: theme({ name }), files: {}, updates } }));
        await share(ALICE, 'Moon');
        assert.strictEqual((await share(BOB, 'Sun', 'moon')).themeId, 'sun', 'not by somebody else');
        const { id, themeId } = await share(ALICE, 'Star', 'moon');
        assert.strictEqual(themeId, 'moon');
        assert.deepStrictEqual((await review()).themes.map(one => one.name).sort(), ['Star', 'Sun'], 'in place of the first version');
        await approve(id);
        assert.deepStrictEqual((await listed()).map(one => one.id + one.theme.name), ['moonStar']);
        const again = await share(ALICE, 'Dusk');
        assert.strictEqual((await share(ALICE, 'Star', 'dusk')).reason, 'taken', 'it does not become the other theme of that name');
        await share(CAROL, 'Dusk');
        assert.deepStrictEqual([(await review('POST', '/' + again.id, { approve: true })).reason, (await share(ALICE, 'Dusk 2', 'dusk')).themeId], ['taken', 'dusk-2'], 'the id went to somebody else');
    });

    await check('after one of theirs was taken down or refused, a sender\'s themes wait', async ({ env, send, review, listed, stateOf }) => {
        const options = { key: CAROL };
        await send(theme(), {}, options);
        await review('POST', '/published/troi-dem', { refuse: 'Không hợp' });
        assert.strictEqual(await stateOf(await send(theme(), {}, options), CAROL), 'waiting', 'the same one again');
        assert.strictEqual(await stateOf(await send(theme({ name: 'Another' }), {}, options), CAROL), 'waiting');
        assert.deepStrictEqual(await listed(), []);
        assert.strictEqual(await stateOf(await send(theme({ name: 'Mine' }), {}, { key: DAN }), DAN), 'published', 'others are not concerned');
        const [{ id }] = (await review()).themes;
        env.sqlite.exec('DELETE FROM watched');
        await review('POST', '/' + id, { refuse: 'Không' });
        assert.strictEqual(await stateOf(await send(theme({ name: 'Third' }), {}, options), CAROL), 'waiting', 'a refusal counts too');
    });

    await check('a sender sees which are theirs, and takes one back; nobody else can', async ({ env, call, send, listed, stateOf }) => {
        const mine = async (key) => (await call('GET', '/mine', { key })).ids;
        const back = (id, key) => call('DELETE', '/mine/' + id, { key });
        const id = await send(theme(PICTURED), PICTURES, { key: CAROL });
        await send(theme({ ...PICTURED, name: 'Same picture' }), PICTURES, { key: DAN });
        assert.deepStrictEqual([await mine(CAROL), await mine(DAN), await mine(ALICE)], [['troi-dem'], ['same-picture'], []]);
        assert.deepStrictEqual([(await call('GET', '/mine')).status, (await call('DELETE', '/mine/troi-dem')).status], [401, 401]);
        assert.deepStrictEqual([(await back('troi-dem', DAN)).status, (await back('nothing', CAROL)).status, (await listed()).length], [404, 404, 2]);
        const files = env.files.size;
        assert.strictEqual((await back('troi-dem', CAROL)).status, 200);
        assert.deepStrictEqual([(await listed()).map(entry => entry.id), await mine(CAROL), await stateOf(id, CAROL)], [['same-picture'], [], 'removed']);
        assert.strictEqual(env.files.size, files, 'the other theme shows the same pictures');
        await back('same-picture', DAN);
        assert.strictEqual(env.files.size, 0);
        assert.strictEqual(await stateOf(await send(theme(), {}, { key: DAN }), DAN), 'published', 'the name is free, and nobody is watched for this');
    });

    await check('one that waits is taken back too, with its pictures', async ({ env, call, send, review, stateOf }) => {
        const id = await send(theme(PICTURED), PICTURES);
        assert.strictEqual((await call('DELETE', '/mine/troi-dem', { key: ALICE })).status, 200);
        assert.deepStrictEqual([await stateOf(id), (await review()).themes, env.files.size], ['removed', [], 0]);
    });

    await check('two people send one name at the same time: the second is told, and nothing of theirs stays', async ({ env, call, listed, stateOf }) => {
        const start = async (key) => (await call('POST', '', { key, body: { theme: theme(PICTURED), files: filesOf(PICTURES) } })).id;
        const [first, second] = [await start(CAROL), await start(DAN)];
        const finish = async (id, key) => { await call('PUT', `/${id}/thumb`, { key, body: WEBP }); return call('PUT', `/${id}/appBackground`, { key, body: WEBP }); };
        assert.strictEqual((await finish(first, CAROL)).state, 'published');
        const answer = await finish(second, DAN);
        assert.deepStrictEqual([answer.status, answer.reason, await stateOf(second, DAN)], [409, 'taken', 'replaced']);
        assert.deepStrictEqual([(await listed()).length, [...env.files.keys()]], [1, [`files/${sha256(WEBP)}.webp`]]);
    });

    await check('when publishing fails on the way, the theme waits instead of being lost', async ({ env, call, stateOf, listed }) => {
        const { DB } = env;
        const real = console.error;
        console.error = () => { };
        let batches = 0;
        env.DB = { ...DB, batch: (list) => (++batches === 3 ? Promise.reject(new Error('D1 is busy')) : DB.batch(list)) };
        try {
            const { id, state } = await call('POST', '', { key: CAROL, body: { theme: theme(), files: {} } });
            assert.deepStrictEqual([state, await stateOf(id, CAROL), (await listed()).length], ['waiting', 'waiting', 0]);
        } finally { console.error = real; }
    });

    await check('the list is sent again only when it changed', async ({ call, send, approve }) => {
        const tag = async (known) => { const { status, headers } = await call('GET', '/index.json', { headers: known ? { 'if-none-match': known } : {} }); return [status, headers.get('etag')]; };
        const [, empty] = await tag();
        await approve(await send());
        const [status, first] = await tag(empty);
        assert.deepStrictEqual([status, await tag(first), (await tag(`W/${first}`))[0]], [200, [304, first], 304]);
        await approve(await send(theme({ colors: { accent: '#ffaacd' } })));
        assert.strictEqual((await tag(first))[0], 200);
    });

    await check('a video as background', async ({ send, review }) => {
        const id = await send(theme({ colors: { appBackground: 'app.webm' } }), { appBackground: VIDEO, thumb: WEBP });
        const answer = await review('GET', `/${id}/appBackground`);
        assert.strictEqual(answer.headers.get('content-type'), 'video/webm');
        assert.ok(answer.bytes.equals(VIDEO));
        assert.deepStrictEqual((await review()).themes[0].files, [{ kind: 'appBackground', video: true }, { kind: 'thumb', video: false }]);
    });

    await check('what the gate refuses is not kept', async ({ env, call }) => {
        const bad = [
            [theme({ colors: { accent: 'url(https://evil.example/x)' } }), {}],
            [theme({ name: '<img src=x>' }), {}],
            [{ ...theme(), script: 1 }, {}],
            [null, {}],
            [theme(PICTURED), {}],
            [theme(), PICTURES],
            [theme({ colors: { appBackground: 'app.webm' } }), { appBackground: { ...filesOf(PICTURES).thumb, bytes: 9e6 }, thumb: filesOf(PICTURES).thumb }],
            [theme(PICTURED), { ...filesOf(PICTURES), thumb: { sha256: '../x', bytes: 9 } }],
            [theme(PICTURED), []],
        ];
        for (const [sent, files] of bad) {
            const answer = await call('POST', '', { key: ALICE, body: { theme: sent, files: Buffer.isBuffer(Object.values(files)[0]) ? filesOf(files) : files } });
            assert.deepStrictEqual([answer.status, answer.reason, answer.problems.length > 0], [422, 'problems', true], JSON.stringify(sent));
        }
        assert.strictEqual(env.sqlite.prepare('SELECT COUNT(*) AS n FROM sent').get().n, 0);
    });

    await check('a picture other than the announced kind and size is refused', async ({ env, call }) => {
        const { id } = await call('POST', '', { key: ALICE, body: { theme: theme(PICTURED), files: filesOf(PICTURES) } });
        const page = Buffer.from('<script>alert(1)</script>'.padEnd(WEBP.length, ' '));
        const { id: posing } = await call('POST', '', { key: ALICE, body: { theme: theme({ ...PICTURED, name: 'Posing' }), files: { ...filesOf(PICTURES), thumb: { sha256: sha256(page), bytes: page.length } } } });
        assert.strictEqual((await call('PUT', `/${posing}/thumb`, { key: ALICE, body: page })).status, 422);
        const put = (kind, body, key = ALICE) => call('PUT', `/${id}/${kind}`, { key, body });
        assert.strictEqual((await put('thumb', page)).status, 400);
        assert.strictEqual((await put('thumb', Buffer.concat([WEBP, WEBP]))).status, 413);
        assert.strictEqual((await put('thumb', WEBP.subarray(0, 20))).status, 400);
        const other = Buffer.from(WEBP); other[40] ^= 1;
        assert.strictEqual((await put('thumb', other)).status, 400, 'another picture than announced');
        assert.strictEqual((await put('editorBackground', WEBP)).status, 404);
        assert.strictEqual((await put('__proto__', WEBP)).status, 404);
        assert.strictEqual((await put('thumb', WEBP, BOB)).status, 404);
        assert.strictEqual(env.files.size, 0);
        assert.deepStrictEqual((await call('GET', '/review', { bearer: KEYS.REVIEW_KEY })).themes, [], 'nobody is shown half a theme');
    });

    await check('nobody but the reviewer sees, decides or takes down', async ({ env, call, send, approve, listed }) => {
        const id = await send(theme(PICTURED), PICTURES);
        await approve(await send(theme({ name: 'Plain' })));
        const tries = [['GET', ''], ['GET', `/${id}/thumb`], ['POST', '/' + id], ['POST', '/published/plain']];
        for (const bearer of [undefined, 'x'.repeat(40), KEYS.REVIEW_KEY.slice(1), KEYS.REVIEW_KEY + 'r', ALICE]) {
            for (const [method, address] of tries) {
                const answer = await call(method, '/review' + address, { bearer, key: ALICE, body: method === 'POST' ? { approve: true, refuse: 'x' } : undefined });
                assert.strictEqual(answer.status, 401, `${method} ${address} with ${bearer}`);
            }
        }
        assert.deepStrictEqual((await listed()).map(entry => entry.id), ['plain']);
        env.REVIEW_KEY = 'short';
        assert.strictEqual((await call('GET', '/review', { bearer: 'short' })).status, 401, 'a key that is too short opens nothing');
        for (const key of [undefined, '', 'a', 'A'.repeat(64)]) assert.strictEqual((await call('GET', '/' + id, { key })).status, 401);
    });

    await check('a published theme can be changed by its sender only; its old pictures go, those still shown stay', async ({ env, send, call, review, approve, listed, publicFiles }) => {
        await approve(await send(theme(PICTURED), PICTURES));
        await approve(await send(theme({ ...PICTURED, name: 'Same picture' }), PICTURES));
        env.sqlite.exec("UPDATE themes SET added = '2026-01-02' WHERE id = 'troi-dem'");
        const [{ rev }] = (await listed()).filter(entry => entry.id === 'troi-dem');
        const other = await call('POST', '', { key: BOB, body: { theme: theme({ name: 'troi dem' }), files: {} } });
        assert.deepStrictEqual([other.status, other.reason], [409, 'taken']);

        const id = await send(theme({ description: 'Mới hơn', colors: { appBackground: 'app.webm' } }), { appBackground: VIDEO, thumb: WEBP });
        assert.strictEqual((await review()).themes[0].isUpdate, true);
        assert.strictEqual((await listed()).at(-1).theme.description, 'Xanh đậm', 'the old version stays until then');
        await approve(id);
        const now = (await listed()).at(-1);
        assert.deepStrictEqual([now.id, now.theme.description, now.added], ['troi-dem', 'Mới hơn', '2026-01-02'], 'an update does not jump to the front');
        assert.notStrictEqual(now.rev, rev);
        assert.deepStrictEqual(publicFiles(), [`files/${sha256(VIDEO)}.webm`, `files/${sha256(WEBP)}.webp`].sort());
        await approve(await send(theme({ description: 'Không ảnh' })));
        assert.deepStrictEqual(publicFiles(), [`files/${sha256(WEBP)}.webp`], 'another theme shows this one');
    });

    await check('two people with one name: the first one approved has it', async ({ send, review, approve, stateOf, listed }) => {
        const [first, second] = [await send(), await send(theme({ author: 'Khác' }), {}, { key: BOB })];
        await approve(first);
        const answer = await review('POST', '/' + second, { approve: true });
        assert.deepStrictEqual([answer.status, answer.reason, await stateOf(second, BOB)], [409, 'taken', 'waiting']);
        assert.strictEqual((await listed())[0].theme.author, 'Bống');
    });

    await check('a theme taken down is gone for every app, its sender reads why, and the name is free', async ({ call, send, review, approve, listed, publicFiles, stateOf }) => {
        const id = await send(theme(PICTURED), PICTURES);
        await approve(id);
        assert.strictEqual((await review('POST', '/' + id, { refuse: 'x' })).status, 409, 'it is no longer waiting');
        assert.strictEqual(await stateOf(id), 'published');
        assert.strictEqual((await review('POST', '/published/troi-dem', { refuse: ' ' })).status, 400);
        assert.strictEqual((await listed()).length, 1);
        assert.strictEqual((await review('POST', '/published/troi-dem', { refuse: 'Ảnh của người khác' })).status, 200);
        assert.deepStrictEqual([await listed(), publicFiles()], [[], []]);
        const { state, note } = await call('GET', '/' + id, { key: ALICE });
        assert.deepStrictEqual([state, note], ['taken-down', 'Ảnh của người khác']);
        const mine = async key => { const { ids, down } = await call('GET', '/mine', { key }); return { ids, down: down.map(({ at, ...one }) => { assert.ok(Math.abs(at - Date.now()) < 60000); return one; }) }; };
        assert.deepStrictEqual(await mine(ALICE), { ids: [], down: [{ id, state: 'taken-down', name: 'Trời Đêm', note: 'Ảnh của người khác' }] });
        assert.deepStrictEqual((await mine(BOB)).down, [], 'nobody else is told');
        assert.strictEqual((await review('POST', '/published/troi-dem', { refuse: 'x' })).status, 404);
        const next = await send(theme(), {}, { key: BOB });
        assert.strictEqual(await stateOf(next, BOB), 'waiting');
    });

    await check('one taken down by mistake comes back as it was, pictures, dates and all; nobody else sees it meanwhile', async ({ env, call, review, listed, publicFiles }) => {
        const rows = () => env.sqlite.prepare('SELECT * FROM themes ORDER BY id').all().map(row => ({ ...row }));
        // One of somebody's, and one of the maintainer's own, which has no sender.
        const { id } = await call('POST', '', { key: CAROL, body: { theme: theme(PICTURED), files: filesOf(PICTURES), source: 'me' } });
        for (const kind of Object.keys(PICTURES)) await call('PUT', `/${id}/${kind}`, { key: CAROL, body: PICTURES[kind] });
        const seed = readSeed();
        for (const row of seed.rows) env.sqlite.prepare(`INSERT INTO themes (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => '?')})`).run(...Object.values(row));
        for (const [name, bytes] of seed.files) env.files.set(name, new Uint8Array(bytes));
        env.sqlite.exec("UPDATE themes SET added = '2025-01-02', changed = 5 WHERE id = 'troi-dem'");
        const before = [rows(), await listed(), publicFiles().sort()];
        for (const themeId of before[0].map(row => row.id)) {
            const { taken } = await review('POST', '/published/' + themeId, { refuse: 'Oops' });
            assert.ok(!(await listed()).some(one => one.id === themeId));
            const { images, theme: { colors } } = before[1].find(one => one.id === themeId);
            for (const [kind, { sha256: hash }] of Object.entries(images)) {
                const ending = colors[kind]?.endsWith('.webm') ? 'webm' : 'webp';
                if (!publicFiles().some(name => name.includes(hash))) assert.strictEqual((await call('GET', `/files/${hash}.${ending}`)).status, 404, 'its pictures are not public');
                assert.strictEqual(sha256((await review('GET', `/${taken}/${kind}`)).bytes), hash, 'the reviewer sees them');
                for (const who of [{}, { key: CAROL }, { bearer: 'x'.repeat(40) }]) assert.strictEqual((await call('GET', `/review/${taken}/${kind}`, who)).status, 401);
            }
            const [shown, ...more] = (await review()).taken;
            assert.deepStrictEqual([shown.id, shown.taken.id, shown.taken.note, more.length], [themeId, taken, 'Oops', 0]);
            assert.ok(Math.abs(shown.taken.until - Date.now() - 30 * 24 * 60 * 60 * 1000) < 60000);
            assert.strictEqual((await call('POST', '/review/taken/' + taken, { key: CAROL, body: {} })).status, 401, 'only the reviewer puts it back');
            assert.strictEqual((await review('POST', '/taken/' + taken, {})).status, 200);
            assert.strictEqual((await review('POST', '/taken/' + taken, {})).status, 404, 'once');
        }
        assert.deepStrictEqual([rows(), await listed(), publicFiles().sort()], before);
        assert.strictEqual(env.sqlite.prepare("SELECT 1 FROM watched WHERE sender = ?").get(sha256(CAROL)), undefined, 'the next ones of its sender do not wait');
        assert.deepStrictEqual((await call('GET', '/mine', { key: CAROL })).down, []);
        assert.strictEqual((await call('GET', '/' + id, { key: CAROL })).state, 'published');
    });

    await check('after 30 days, or without its pictures, it cannot be put back; it is taken down all the same', async ({ env, call, review, listed }) => {
        const share = async (name) => {
            const { id } = await call('POST', '', { key: CAROL, ip: name, body: { theme: theme({ ...PICTURED, name }), files: filesOf(PICTURES), source: '' } });
            for (const kind of Object.keys(PICTURES)) await call('PUT', `/${id}/${kind}`, { key: CAROL, body: PICTURES[kind] });
        };
        await share('Old');
        const { taken } = await review('POST', '/published/old', { refuse: 'x' });
        const days = async (n) => { Date.now = () => realNow() + n * 24 * 60 * 60 * 1000; return [(await review()).taken.length, (await review('GET', `/${taken}/thumb`)).status]; };
        assert.deepStrictEqual([await days(29), await days(31)], [[1, 200], [0, 404]]);
        assert.strictEqual((await review('POST', '/taken/' + taken, {})).status, 404);
        await call('POST', '', { key: DAN, body: { theme: theme({ name: 'Later' }), files: {} } });
        assert.strictEqual(env.sqlite.prepare('SELECT COUNT(*) AS n FROM taken').get().n, 0, 'nor is it kept');
        Date.now = realNow;
        env.sqlite.exec('DELETE FROM watched');
        await share('Lost');
        env.files.delete([...env.files.keys()].find(name => name.startsWith('files/')));
        const real = console.error;
        console.error = () => { };   // it says so in the log
        try { assert.strictEqual((await review('POST', '/published/lost', { refuse: 'x' })).taken, null); } finally { console.error = real; }
        assert.deepStrictEqual([(await listed()).map(one => one.id), (await review()).taken, [...env.files.keys()].filter(name => !name.startsWith('files/') && !name.startsWith(taken))], [['later'], [], []]);
    });

    await check('the list says which themes were taken down, for the apps that have them, and nothing more about it', async ({ env, call, send, review, approve }) => {
        const read = async (headers = {}) => { const { status, bytes, headers: got } = await call('GET', '/index.json', { headers }); return { status, tag: got.get('etag'), text: bytes.toString(), down: status === 200 && gate.readIndex(bytes).down }; };
        const empty = await read();
        await approve(await send(theme({ name: 'Brief' })));
        await review('POST', '/published/brief', { refuse: 'x' });
        const brief = await read({ 'if-none-match': empty.tag });
        assert.deepStrictEqual([brief.status, brief.down?.map?.(one => one.id)], [200, ['brief']], 'also when the themes are the same as before');
        env.sqlite.exec('DELETE FROM sent; DELETE FROM taken');
        await approve(await send());
        env.sqlite.exec("INSERT INTO themes SELECT 'own', NULL, rev, added, changed, theme, images, bytes, '' FROM themes");
        const before = await read();
        assert.deepStrictEqual(before.down, []);
        const { taken } = await review('POST', '/published/troi-dem', { refuse: 'Between us' });
        const after = await read({ 'if-none-match': before.tag });
        assert.deepStrictEqual([after.status, after.down.map(one => one.id)], [200, ['troi-dem']]);
        assert.ok(Math.abs(after.down[0].at - Date.now()) < 60000);
        assert.ok(!after.text.includes('Between us') && !after.text.includes(sha256(ALICE)));
        assert.strictEqual((await read({ 'if-none-match': after.tag })).status, 304);
        await review('POST', '/published/own', { refuse: 'x' });
        const both = await read({ 'if-none-match': after.tag });
        assert.deepStrictEqual(both.down.map(one => one.id).sort(), ['own', 'troi-dem'], 'one of the maintainer too');
        await review('POST', '/taken/' + taken, {});
        assert.deepStrictEqual((await read({ 'if-none-match': both.tag })).down.map(one => one.id), ['own']);
        await call('DELETE', '/mine/troi-dem', { key: ALICE });
        assert.deepStrictEqual((await read()).down.map(one => one.id), ['own'], 'one its sender took back was not taken down');
    });

    await check('a taking down that fails leaves the theme as it was, and no copy of its pictures', async ({ env, call, review, listed }) => {
        const { id } = await call('POST', '', { key: CAROL, body: { theme: theme(PICTURED), files: filesOf(PICTURES), source: '' } });
        for (const kind of Object.keys(PICTURES)) await call('PUT', `/${id}/${kind}`, { key: CAROL, body: PICTURES[kind] });
        const before = [await listed(), [...env.files.keys()].sort()];
        const { DB } = env;
        const real = console.error;
        console.error = () => { };
        let copies = 0;
        env.DB = { ...DB, batch: async () => { copies = env.files.size - before[1].length; throw new Error('broken'); } };
        try { assert.strictEqual((await review('POST', '/published/troi-dem', { refuse: 'x' })).status, 500); } finally { console.error = real; env.DB = DB; }
        assert.strictEqual(copies, 2, 'they were there');
        assert.deepStrictEqual([await listed(), [...env.files.keys()].sort(), (await review()).taken], [...before, []]);
    });

    await check('one that was refused tells its sender too, until the theme is there after all', async ({ call, send, review, approve }) => {
        const down = async () => (await call('GET', '/mine', { key: ALICE })).down.map(({ state, name, note }) => [state, name, note]);
        await review('POST', '/' + await send(), { refuse: 'Chữ khó đọc' });
        assert.deepStrictEqual(await down(), [['refused', 'Trời Đêm', 'Chữ khó đọc']]);
        const next = await send();
        assert.strictEqual((await down()).length, 1);
        await approve(next);
        assert.deepStrictEqual(await down(), []);
    });

    await check('without its pictures a theme is not approved', async ({ env, send, review, listed, stateOf }) => {
        const id = await send(theme(PICTURED), PICTURES);
        env.files.delete(`${id}/thumb`);
        const answer = await review('POST', '/' + id, { approve: true });
        assert.deepStrictEqual([answer.status, answer.reason, await stateOf(id), await listed()], [410, 'gone', 'waiting', []]);
    });

    await check('a newer version takes the place of the one that waits, not of the one published or somebody else\'s', async ({ env, send, approve, stateOf, listed }) => {
        const first = await send(theme(PICTURED), PICTURES);
        const second = await send(theme(PICTURED), PICTURES);
        assert.deepStrictEqual([await stateOf(first), await stateOf(second), env.files.size], ['replaced', 'waiting', 2]);
        const someoneElse = await send(theme(), {}, { key: BOB });
        assert.strictEqual(await stateOf(second), 'waiting', 'the same name from another person replaces nothing');
        assert.strictEqual(await stateOf(someoneElse, BOB), 'waiting');
        await approve(second);
        const third = await send(theme(PICTURED), PICTURES);
        assert.deepStrictEqual([await stateOf(second), await stateOf(third), (await listed()).length], ['published', 'waiting', 1]);
    });

    await check('a refusal carries its reason to the sender; a theme is decided once', async ({ env, send, review, call }) => {
        const id = await send(theme(PICTURED), PICTURES);
        assert.strictEqual((await review('POST', '/' + id, { refuse: '  ' })).status, 400);
        assert.strictEqual((await review('POST', '/' + id, { refuse: 'Chữ khó đọc' })).state, 'refused');
        const { state, note } = await call('GET', '/' + id, { key: ALICE });
        assert.deepStrictEqual([state, note, env.files.size], ['refused', 'Chữ khó đọc', 0]);
        assert.strictEqual((await review('POST', '/' + id, { approve: true })).status, 409);
    });

    await check('two tabs decide at once: only one of them does', async ({ env, send, review, listed, publicFiles, stateOf }) => {
        for (const other of [{ approve: true }, { refuse: 'Không' }]) {
            const id = await send(theme({ ...PICTURED, name: other.approve ? 'Twice' : 'Both ways' }), other.approve ? PICTURES : { appBackground: OTHER, thumb: WEBP });
            const { DB } = env;
            // The other tab decides after this one has read the theme.
            env.DB = { ...DB, batch: async (list) => { env.DB = DB; assert.strictEqual((await review('POST', '/' + id, other)).status, 200); return DB.batch(list); } };
            assert.strictEqual((await review('POST', '/' + id, { approve: true })).status, 409);
            assert.strictEqual(await stateOf(id), other.approve ? 'published' : 'refused');
        }
        assert.deepStrictEqual((await listed()).map(entry => entry.id), ['twice'], 'what was refused is not listed');
        assert.deepStrictEqual(publicFiles(), [`files/${sha256(WEBP)}.webp`], 'nor are its pictures left');
    });

    await check('limits: a day\'s themes from one network, from everybody, and what is stored', async ({ env, call, send, approve }) => {
        const post = (ip, over) => call('POST', '', { key: ALICE, ip, body: { theme: theme(), files: {} }, ...over });
        for (let n = 0; n < LIMITS.perPerson; n++) assert.strictEqual((await post(`2001:db8:0:1::${n + 1}`)).status, 201);
        assert.strictEqual((await post('2001:0db8::1:ffff:0:0:1')).reason, 'too-many', 'the same network, written another way');
        assert.strictEqual((await post('2001:db8:0:2::1')).status, 201);
        assert.ok(!JSON.stringify(env.sqlite.prepare('SELECT * FROM counts').all()).includes('2001'), 'no address is kept');

        env.sqlite.prepare("UPDATE counts SET n = ? WHERE who = 'all'").run(LIMITS.perDay);
        assert.strictEqual((await post('9.9.9.9')).reason, 'full');
        Date.now = () => realNow() + 24 * 60 * 60 * 1000;
        assert.strictEqual((await post('9.9.9.9')).status, 201, 'the next day');
        await approve(await send(theme({ name: 'Large' }), {}, { ip: '8.8.8.8' }));
        for (const [table, which] of [['sent', "state = 'waiting'"], ['themes', "id = 'large'"]]) {
            env.sqlite.exec(`UPDATE ${table} SET bytes = ${LIMITS.storedBytes + 1} WHERE ${which}`);
            assert.strictEqual((await post('9.9.9.9')).reason, 'full', table);
            env.sqlite.exec(`UPDATE ${table} SET bytes = 0`);
        }
        assert.strictEqual(env.sqlite.prepare('SELECT COUNT(DISTINCT day) AS n FROM counts').get().n, 1, 'yesterday is forgotten');
    });

    await check('a try that is turned away for want of room is not counted, and room that was only announced comes back', async ({ env, call }) => {
        const video = { theme: theme({ colors: { appBackground: 'app.webm' } }), files: { appBackground: { sha256: sha256('x'), bytes: 8e6 }, thumb: filesOf(PICTURES).thumb } };
        const post = (ip, body = { theme: theme(), files: {} }) => call('POST', '', { key: ALICE, ip, body });
        const { id } = await post('5.5.5.5', video);
        env.sqlite.prepare('UPDATE sent SET bytes = ? WHERE id = ?').run(LIMITS.storedBytes + 1, id);
        for (let n = 0; n <= LIMITS.perPerson; n++) assert.strictEqual((await post('6.6.6.6')).reason, 'full');
        Date.now = () => realNow() + 2 * 60 * 60 * 1000;
        assert.strictEqual((await post('6.6.6.6')).status, 201, 'nothing of it was ever uploaded');
    });

    await check('the list stays small enough for the app to read', async ({ env, call }) => {
        const put = env.sqlite.prepare("INSERT INTO themes VALUES (?, ?, 'r', '2026-01-02', 0, ?, '{}', 0, '')");
        const post = (name) => call('POST', '', { key: CAROL, ip: name, body: { theme: theme({ name }), files: {} } });
        assert.strictEqual((await post('First')).state, 'published');
        env.sqlite.exec('BEGIN');
        for (let n = 1; n < LIMITS.themes; n++) put.run('t-' + n, null, JSON.stringify(theme({ name: 'T ' + n })));
        env.sqlite.exec('COMMIT');
        assert.deepStrictEqual([(await post('Second')).reason, (await post('First')).state], ['full', 'published'], 'a listed one can still be changed');
        env.sqlite.exec("DELETE FROM themes WHERE id <> 'first'");
        put.run('large', null, JSON.stringify({ x: '夜'.repeat(LIMITS.listBytes / 3) }));
        assert.strictEqual((await post('Third')).reason, 'full', 'bytes are counted, not letters');
        assert.ok(LIMITS.themes < 2000 && LIMITS.listBytes < packages.MAX_INDEX_BYTES);
    });

    await check('names the list cannot show as they are do not replace each other', async ({ call, listed }) => {
        const names = ['夜 Night', '星 Night', '星 2', '海洋 2', 'Ночь 2', '夜', '星', 'Night', '2', 'Trời Đêm', 'Trời Đêm!', '夜'.repeat(8) + ' long'.repeat(6)];
        const ids = [];
        for (const [n, name] of names.entries()) ids.push((await call('POST', '', { key: CAROL, ip: '7.7.7.' + n, body: { theme: theme({ name }), files: {} } })).themeId);
        assert.deepStrictEqual([ids[7], ids[8], ids[9], ids[10]], ['night', '2', 'troi-dem', 'troi-dem']);
        assert.strictEqual(new Set(ids).size, names.length - 1, 'only the two that read the same are one theme');
        assert.ok(ids.every(packages.isId), ids.join());
        assert.strictEqual((await listed()).length, names.length - 1);
        assert.strictEqual((await call('POST', '', { key: CAROL, ip: '7.7.8.1', body: { theme: theme({ name: '夜 Night' }), files: {} } })).themeId, ids[0], 'the same name is an update');
    });

    await check('whoever shared a theme long ago is still told when it is taken down', async ({ call, send, review }) => {
        const id = await send(theme(), {}, { key: CAROL });
        const gone = await send(theme({ name: 'Taken back' }), {}, { key: CAROL });
        await call('DELETE', '/mine/taken-back', { key: CAROL });
        Date.now = () => realNow() + 200 * 24 * 60 * 60 * 1000;
        await send(theme({ name: 'Later' }), {}, { key: DAN });
        assert.strictEqual((await review('POST', '/published/troi-dem', { refuse: 'Không' })).status, 200);
        const { down } = await call('GET', '/mine', { key: CAROL });
        assert.deepStrictEqual(down.map(({ at, ...one }) => one), [{ id, state: 'taken-down', name: 'Trời Đêm', note: 'Không' }]);
        assert.strictEqual((await call('GET', '/' + gone, { key: CAROL })).status, 404, 'other old rows go');
    });

    await check('one picture is written once, however often it is sent at the same time', async ({ env, call }) => {
        const { id } = await call('POST', '', { key: ALICE, body: { theme: theme(PICTURED), files: filesOf(PICTURES) } });
        let writes = 0;
        const { put } = env.FILES;
        env.FILES.put = (...values) => { writes++; return put(...values); };
        const answers = await Promise.all(Array.from({ length: 100 }, () => call('PUT', `/${id}/thumb`, { key: ALICE, body: WEBP })));
        assert.deepStrictEqual([writes, answers.filter(one => one.status === 200).length > 0, answers.some(one => one.status >= 500)], [1, true, false]);
    });

    await check('the reviewer takes down the version on the page, not a newer one of somebody else', async ({ env, call, send, review, listed }) => {
        await send(theme(), {}, { key: CAROL });
        const [{ rev }] = await listed();
        await call('DELETE', '/mine/troi-dem', { key: CAROL });
        const id = await send(theme({ author: 'Khác' }), {}, { key: DAN });
        const answer = await review('POST', '/published/troi-dem', { refuse: 'Không', rev });
        assert.deepStrictEqual([answer.status, answer.reason, (await listed()).length], [409, 'changed', 1]);
        assert.strictEqual((await call('GET', '/' + id, { key: DAN })).state, 'published');
        assert.strictEqual(env.sqlite.prepare('SELECT COUNT(*) AS n FROM watched WHERE sender IN (?, ?)').get(sha256(CAROL), sha256(DAN)).n, 0);
        assert.strictEqual((await review('POST', '/published/troi-dem', { refuse: 'Không', rev: (await listed())[0].rev })).status, 200);
    });

    await check('a theme of the maintainer has no sender to watch', async ({ env, review, call }) => {
        env.sqlite.prepare("INSERT INTO themes VALUES ('ours', NULL, 'r', '2026-01-02', 0, ?, '{}', 0, '')").run(JSON.stringify(theme()));
        const before = env.sqlite.prepare('SELECT COUNT(*) AS n FROM watched').get().n;
        assert.strictEqual((await review('POST', '/published/ours', { refuse: 'Không' })).status, 200);
        assert.strictEqual(env.sqlite.prepare('SELECT COUNT(*) AS n FROM watched').get().n, before);
        assert.strictEqual((await call('GET', '/index.json')).themes.length, 0);
    });

    await check('a page on another site cannot send, and a huge body is given up', async ({ call }) => {
        const body = JSON.stringify({ theme: theme(), files: {} });
        assert.strictEqual((await call('POST', '', { key: ALICE, body, headers: { 'content-type': 'text/plain' } })).status, 415);
        const json = { 'content-type': 'application/json' };
        assert.strictEqual((await call('POST', '', { key: ALICE, body: 'x'.repeat(LIMITS.json + 1), headers: json })).status, 413);
        for (const broken of ['{', 'null', '[]', '"x"']) assert.strictEqual((await call('POST', '', { key: ALICE, body: broken, headers: json })).status, 400);
        const answer = await call('OPTIONS', '');
        assert.deepStrictEqual([answer.status, answer.headers.get('access-control-allow-origin')], [404, null]);
    });

    await check('without its stores it says so, and an unknown address finds nothing', async ({ env, call }) => {
        env.files.set('files/x', WEBP);
        for (const [method, address] of [['DELETE', '/x'], ['GET', '/x/y/z/w'], ['POST', '/review'], ['GET', ''], ['POST', '/index.json'], ['GET', '/files'], ['GET', '/files/x'], ['GET', '/files/..%2Freview'], ['GET', `/files/${'a'.repeat(64)}.html`]]) assert.ok([401, 404].includes((await call(method, address, { key: ALICE })).status), address);
        delete env.DB;
        assert.deepStrictEqual((await call('GET', '/x', { key: ALICE })).reason, 'not-set-up');
    });

    await check('it knows the backgrounds that come with the app', async () => {
        assert.deepStrictEqual([...(await import('../../theme-server/bundled.mjs')).default].sort(), [...bundled].sort());
    });

    await check('the small window on the review page has the styles and the icons of the app\'s', async () => {
        const read = (file) => fs.readFileSync(path.join(__dirname, '..', '..', file), 'utf8').replace(/\r\n/g, '\n');
        const rules = (file) => read(file).match(/^\.tp[^{]*\{[^}]*\}/gm);
        assert.ok(rules('docs/assets/css/theme-window.css').length > 30);
        assert.deepStrictEqual(rules('docs/assets/css/theme-window.css'), rules('src/styles/themes/themes-marketplace.css'));
        const icons = read('docs/theme-review.html').match(/<symbol [\s\S]*?<\/symbol>/g);
        const app = read('src/index.html');
        for (const icon of icons) assert.ok(app.includes(icon), icon.slice(0, 40));
        const used = [...read('docs/assets/js/theme-window.js').matchAll(/icon\('(i-[\w-]+)'/g)].map(([, id]) => id);
        assert.deepStrictEqual([...new Set(used)].sort(), icons.map(icon => /id="([^"]+)"/.exec(icon)[1]).sort());
    });

    await check('the themes it starts with are good, and nobody can replace one', async ({ env, call, listed }) => {
        const { rows, files } = readSeed();
        assert.ok(rows.length > 0);
        for (const row of rows) env.sqlite.prepare(`INSERT INTO themes (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => '?')})`).run(...Object.values(row));
        const themes = await listed();
        assert.strictEqual(themes.length, rows.length);
        for (const { theme: { colors }, images } of themes) for (const { sha256: hash } of Object.values(images)) assert.ok(files.has(`files/${hash}.webp`) || files.has(`files/${hash}.webm`), colors.appBackground);
        assert.strictEqual((await call('POST', '', { key: ALICE, body: { theme: theme({ name: themes[0].theme.name }), files: {} } })).reason, 'taken');
    });

    await check('the form for reporting a theme has the field the app fills in', async () => {
        const { THEME_STORE } = require('../../app/shared/constants');
        const { template } = Object.fromEntries(new URL(THEME_STORE.REPORT).searchParams);
        const form = require('js-yaml').load(fs.readFileSync(path.join(__dirname, '../../.github/ISSUE_TEMPLATE', template), 'utf8'));
        assert.ok(form.body.some(field => field.id === 'theme'));
        assert.match(THEME_STORE.REPORT, /&theme=$/);
    });

    console.log(`\n${passed} passed, ${failed} failed`);
    process.exitCode = failed ? 1 : 0;
})();
