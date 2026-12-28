'use strict';

// theme-server/api.mjs, the server people send themes to: what it lets in, who may see or decide
// what, and what is left of a theme afterwards. SQLite and a Map stand in for Cloudflare's stores.

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { KEYS, makeEnv } = require('../helpers/theme-server');
const packages = require('../../app/shared/theme-package');
const { addApproved } = require('../../theme-store/tools/add');
const { bundledBackgrounds, readTheme } = require('../../theme-store/tools/lib');

const WEBP = Buffer.from('UklGRjAAAABXRUJQVlA4ICQAAABwAQCdASoQABAABUB8JaACdAFAAAD+4cNztWx+Fbqqnr5TAAA=', 'base64');
const KEY_FRAME = Uint8Array.from([0x82, 0x49, 0x83, 0x42, 0x00, 0x13, 0xf0, 0x0b, 0x30, 0, 0, 1]);   // 320 x 180
const VIDEO = Buffer.from(packages.writeVideo({ width: 320, height: 180, duration: 70, frames: [{ time: 0, data: KEY_FRAME }, { time: 33, data: Uint8Array.from([0x86, 1, 2]) }] }));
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
const [ALICE, BOB] = ['a', 'b'].map(letter => letter.repeat(64));

let passed = 0;
let failed = 0;
const realFetch = globalThis.fetch;
const realNow = Date.now;

(async () => {
    const { handle, LIMITS, STUCK } = await import('../../theme-server/api.mjs');

    async function check(name, fn) {
        const env = makeEnv();
        const github = [];
        globalThis.fetch = async (url, options) => { github.push({ url, ...options }); return new Response(null, { status: env.githubStatus || 204 }); };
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
        const publish = (method, address, body) => call(method, '/publish' + address, { bearer: KEYS.PUBLISH_KEY, body });
        const stateOf = async (id, key = ALICE) => (await call('GET', '/' + id, { key })).state;
        try { await fn({ env, github, call, send, review, publish, stateOf }); passed++; console.log('  PASS  ' + name); }
        catch (error) { failed++; console.log('  FAIL  ' + name + '\n        ' + String(error.stack).replace(/\n/g, '\n        ')); }
        finally { globalThis.fetch = realFetch; Date.now = realNow; env.sqlite.close(); }
    }

    await check('a theme is sent, seen, approved, fetched by the workflow and published; its pictures are then gone', async ({ env, github, call, send, review, publish, stateOf }) => {
        const id = await send(theme(PICTURED), PICTURES);
        assert.strictEqual(await stateOf(id), 'waiting');
        const [shown, ...more] = (await review()).themes;
        assert.deepStrictEqual([shown.id, shown.themeId, shown.name, shown.source, shown.isUpdate, more.length], [id, 'troi-dem', 'Trời Đêm', 'me', false, 0]);
        assert.match(shown.preview, /^<svg /);
        assert.ok((await review('GET', `/${id}/appBackground`)).bytes.equals(WEBP));
        assert.strictEqual((await publish('GET', '/' + id)).status, 409, 'not approved yet');

        assert.strictEqual((await review('POST', '/' + id, { approve: true })).state, 'publishing');
        assert.strictEqual(github[0].url, 'https://api.github.com/repos/someone/themes/actions/workflows/approved.yml/dispatches');
        assert.deepStrictEqual(JSON.parse(github[0].body), { ref: 'main', inputs: { theme: id } });

        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-approved-'));
        const themes = path.join(folder, 'themes');
        fs.writeFileSync(path.join(folder, 'theme.json'), (await publish('GET', '/' + id)).bytes);
        for (const kind of Object.keys(PICTURES)) fs.writeFileSync(path.join(folder, kind), (await publish('GET', `/${id}/${kind}`)).bytes);
        assert.deepStrictEqual(addApproved(folder, { dir: themes }), { id: 'troi-dem', problems: [] }, 'the repository takes what the server gives');
        assert.deepStrictEqual(readTheme(themes, 'troi-dem').problems, []);
        fs.rmSync(folder, { recursive: true });

        assert.strictEqual((await publish('POST', '/' + id, { published: true })).status, 200);
        assert.strictEqual(await stateOf(id), 'published');
        assert.strictEqual(env.files.size, 0);
        assert.deepStrictEqual((await review()).themes, []);
        assert.strictEqual((await call('GET', '/' + id, { key: BOB })).status, 404, 'only its sender may ask');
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
        const put = (kind, body, key = ALICE) => call('PUT', `/${id}/${kind}`, { key, body });
        assert.strictEqual((await put('thumb', page)).status, 422);
        assert.strictEqual((await put('thumb', Buffer.concat([WEBP, WEBP]))).status, 413);
        assert.strictEqual((await put('thumb', WEBP.subarray(0, 20))).status, 400);
        assert.strictEqual((await put('editorBackground', WEBP)).status, 404);
        assert.strictEqual((await put('__proto__', WEBP)).status, 404);
        assert.strictEqual((await put('thumb', WEBP, BOB)).status, 404);
        assert.strictEqual(env.files.size, 0);
        assert.deepStrictEqual((await call('GET', '/review', { bearer: KEYS.REVIEW_KEY })).themes, [], 'nobody is shown half a theme');
    });

    await check('nobody but the reviewer sees or decides, and nobody but the workflow publishes', async ({ env, call, send }) => {
        const id = await send(theme(PICTURED), PICTURES);
        const keys = [undefined, 'x'.repeat(40), KEYS.REVIEW_KEY.slice(1), KEYS.REVIEW_KEY + 'r'];
        for (const [area, wrong] of [['review', [...keys, KEYS.PUBLISH_KEY]], ['publish', [...keys, KEYS.REVIEW_KEY]]]) {
            for (const bearer of wrong) {
                for (const [method, address] of [['GET', ''], ['GET', '/' + id], ['GET', `/${id}/thumb`], ['POST', '/' + id]]) {
                    const answer = await call(method, `/${area}${address}`, { bearer, body: method === 'POST' ? { approve: true, published: true } : undefined });
                    assert.strictEqual(answer.status, 401, `${method} ${area}${address} with ${bearer}`);
                }
            }
        }
        for (const secret of [undefined, '', 'short']) {
            env.PUBLISH_KEY = secret;
            assert.strictEqual((await call('GET', '/publish/' + id, { bearer: secret })).status, 401, 'a key that was never set opens nothing');
        }
        for (const key of [undefined, '', 'a', 'A'.repeat(64)]) assert.strictEqual((await call('GET', '/' + id, { key })).status, 401);
    });

    await check('a published theme can be changed by its sender only', async ({ send, call, review, publish }) => {
        const first = await send();
        await review('POST', '/' + first, { approve: true });
        await publish('POST', '/' + first, { published: true });
        const other = await call('POST', '', { key: BOB, body: { theme: theme({ name: 'troi dem' }), files: {} } });
        assert.deepStrictEqual([other.status, other.reason], [409, 'taken']);
        await send(theme({ description: 'Mới hơn' }));
        assert.strictEqual((await review()).themes[0].isUpdate, true);
    });

    await check('a newer version takes the place of the one that waits, never of one being published', async ({ env, send, review, stateOf }) => {
        const first = await send(theme(PICTURED), PICTURES);
        const second = await send(theme(PICTURED), PICTURES);
        assert.deepStrictEqual([await stateOf(first), await stateOf(second), env.files.size], ['replaced', 'waiting', 2]);
        await review('POST', '/' + second, { approve: true });
        const third = await send(theme(PICTURED), PICTURES);
        assert.deepStrictEqual([await stateOf(second), await stateOf(third)], ['publishing', 'waiting']);
        const someoneElse = await send(theme(), {}, { key: BOB });
        assert.strictEqual(await stateOf(third), 'waiting', 'the same name from another person replaces nothing');
        assert.strictEqual(await stateOf(someoneElse, BOB), 'waiting');
    });

    await check('a refusal carries its reason to the sender; a theme is decided once', async ({ env, send, review, call }) => {
        const id = await send(theme(PICTURED), PICTURES);
        assert.strictEqual((await review('POST', '/' + id, { refuse: '  ' })).status, 400);
        assert.strictEqual((await review('POST', '/' + id, { refuse: 'Chữ khó đọc' })).state, 'refused');
        const { state, note } = await call('GET', '/' + id, { key: ALICE });
        assert.deepStrictEqual([state, note, env.files.size], ['refused', 'Chữ khó đọc', 0]);
        assert.strictEqual((await review('POST', '/' + id, { approve: true })).status, 409);
    });

    await check('when GitHub does not answer, or the workflow fails, the theme can be approved again', async ({ env, github, send, review, stateOf }) => {
        const id = await send();
        env.githubStatus = 401;
        const answer = await review('POST', '/' + id, { approve: true });
        assert.deepStrictEqual([answer.status, answer.reason, await stateOf(id)], [502, 'github', 'waiting']);
        env.githubStatus = 204;
        assert.strictEqual((await review('POST', '/' + id, { approve: true })).status, 200);
        assert.strictEqual((await review('POST', '/' + id, { approve: true })).status, 409, 'not while it runs');
        Date.now = () => realNow() + STUCK + 1000;
        assert.strictEqual((await review('POST', '/' + id, { approve: true })).status, 200);
        assert.strictEqual(github.length, 3);
    });

    await check('limits: a day\'s themes from one network, from everybody, and what may wait', async ({ env, call }) => {
        const post = (ip, over) => call('POST', '', { key: ALICE, ip, body: { theme: theme(), files: {} }, ...over });
        for (let n = 0; n < LIMITS.perPerson; n++) assert.strictEqual((await post(`2001:db8:0:1::${n + 1}`)).status, 201);
        assert.strictEqual((await post('2001:0db8::1:ffff:0:0:1')).reason, 'too-many', 'the same network, written another way');
        assert.strictEqual((await post('2001:db8:0:2::1')).status, 201);
        assert.ok(!JSON.stringify(env.sqlite.prepare('SELECT * FROM counts').all()).includes('2001'), 'no address is kept');

        env.sqlite.prepare("UPDATE counts SET n = ? WHERE who = 'all'").run(LIMITS.perDay);
        assert.strictEqual((await post('9.9.9.9')).reason, 'full');
        Date.now = () => realNow() + 24 * 60 * 60 * 1000;
        assert.strictEqual((await post('9.9.9.9')).status, 201, 'the next day');
        env.sqlite.exec(`UPDATE sent SET bytes = ${LIMITS.waitingBytes + 1} WHERE state = 'waiting'`);
        assert.strictEqual((await post('9.9.9.9')).reason, 'full');
        assert.strictEqual(env.sqlite.prepare('SELECT COUNT(DISTINCT day) AS n FROM counts').get().n, 1, 'yesterday is forgotten');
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
        for (const [method, address] of [['DELETE', '/x'], ['GET', '/x/y/z/w'], ['POST', '/review'], ['GET', '']]) assert.ok([401, 404].includes((await call(method, address, { key: ALICE })).status), address);
        delete env.DB;
        assert.deepStrictEqual((await call('GET', '/x', { key: ALICE })).reason, 'not-set-up');
    });

    await check('it knows the backgrounds that come with the app', async () => {
        assert.deepStrictEqual([...(await import('../../theme-server/bundled.mjs')).default].sort(), bundledBackgrounds().sort());
    });

    console.log(`\n${passed} passed, ${failed} failed`);
    process.exitCode = failed ? 1 : 0;
})();
