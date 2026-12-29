'use strict';

// theme-server/api.mjs when things go wrong or happen at the same time. Three ways through every action:
//   failures  each call to the database or to the picture store fails once, in turn; then the same
//             request is made again, as the app or the maintainer would
//   orders    requests run at the same time, and a seeded scheduler decides which of their calls is next
//   walks     one request after another in any order, next to the rules written down once more, in the
//             simplest way, as a second opinion on what is listed, waits and can be put back
// Whatever happened, the rules in broken() hold afterwards. ORDERS=2000 tries more orders and walks.

const assert = require('assert');
const crypto = require('crypto');
const { KEYS, makeEnv } = require('../helpers/theme-server');
const packages = require('../../app/shared/theme-package');

const ORDERS = Number(process.env.ORDERS) || 60;
const WEBP = Buffer.from('UklGRjAAAABXRUJQVlA4ICQAAABwAQCdASoQABAABUB8JaACdAFAAAD+4cNztWx+Fbqqnr5TAAA=', 'base64');
/** A picture for each number: they differ in their width. */
const pic = (n) => { const bytes = Buffer.from(WEBP); bytes.writeUInt16LE(16 + n, 26); return bytes; };
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const pictured = (over) => ({
    name: 'Night', author: 'Bong', description: 'x', type: 'dark', tags: ['Anime'],
    colors: { accent: '#ffaacc', textPrimary: '#ffffff', textSecondary: '#dddddd', bgPanel: '#101020', editorBg: '#101020', appBackground: 'app.webp' },
    editor: { base: 'vs-dark', background: '#101020', foreground: '#ffffff', syntax: { keyword: { color: 'ffaacc' } } }, ...over,
});
const [ALICE, BOB] = ['a', 'b'].map(letter => letter.repeat(64));
const V1 = [1, 2], V2 = [3, 4];

/** The server as one test sees it. */
function talk(handle, env) {
    let addresses = 0;
    const call = async (method, address, { key, bearer, body } = {}) => {
        const isJson = body && !Buffer.isBuffer(body);
        const response = await handle(new Request('https://sameko.dev/api/themes' + address, {
            method, body: isJson ? JSON.stringify(body) : body,
            headers: { 'cf-connecting-ip': `1.1.${addresses >> 8}.${addresses++ & 255}`, ...(isJson ? { 'content-type': 'application/json' } : {}), ...(key ? { 'x-sender-key': key } : {}), ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
        }), env);
        return { ...await response.json().catch(() => ({})), status: response.status };
    };
    const start = async (key, [app, thumb], over) => {
        const files = Object.fromEntries(Object.entries({ appBackground: pic(app), thumb: pic(thumb) }).map(([kind, bytes]) => [kind, { sha256: sha256(bytes), bytes: bytes.length }]));
        const { id, status } = await call('POST', '', { key, body: { theme: pictured(over), files } });
        assert.strictEqual(status, 201);
        return id;
    };
    const put = (key, id, kind, n) => call('PUT', `/${id}/${kind}`, { key, body: pic(n) });
    const finish = async (key, id, [app, thumb]) => { await put(key, id, 'thumb', thumb); return put(key, id, 'appBackground', app); };
    const send = async (key, pictures, over) => { const id = await start(key, pictures, over); return { id, ...await finish(key, id, pictures) }; };
    const review = (address, body) => call('POST', '/review' + address, { bearer: KEYS.REVIEW_KEY, body });
    return {
        start, put, finish, send, review,
        takeDown: (id = 'night') => review('/published/' + id, { refuse: 'no' }),
        restore: (id) => review('/taken/' + id, {}),
        overview: () => call('GET', '/review', { bearer: KEYS.REVIEW_KEY }),
        mine: (key) => call('GET', '/mine', { key }),
        takeBack: (key, id = 'night') => call('DELETE', '/mine/' + id, { key }),
        list: async () => (await call('GET', '/index.json')).themes,
        gone: async () => (await call('GET', '/index.json')).down.map(({ id }) => id),
        waiting: async () => (await call('GET', '/review', { bearer: KEYS.REVIEW_KEY })).themes,
        state: async (key, id) => (await call('GET', '/' + id, { key })).state,
    };
}

const query = (env, sql, ...values) => env.sqlite.prepare(sql).all(...values);
const isWatched = (env, key) => query(env, 'SELECT 1 FROM watched WHERE sender = ?', sha256(key)).length > 0;
const watch = (env, key) => env.sqlite.prepare('INSERT INTO watched VALUES (?)').run(sha256(key));

/** The rules, whatever happened before. `isTidy`: nothing is left to be cleaned up later either. */
function broken(env, isTidy = true) {
    const bad = [];
    const shown = new Set();
    for (const { id, sender, theme, images } of query(env, 'SELECT * FROM themes')) {
        for (const [kind, { sha256: hash }] of Object.entries(JSON.parse(images))) {
            const name = `${hash}.${packages.fileOf(JSON.parse(theme), kind).split('.').pop()}`;
            shown.add(name);
            if (!env.files.has('files/' + name)) bad.push(`${id} is listed without its ${kind}`);
        }
        if (!query(env, "SELECT 1 FROM sent WHERE theme_id = ? AND sender = ? AND state = 'published'", id, sender).length) bad.push(`${id} is listed, but its sender is not told so`);
    }
    const noted = new Set(query(env, 'SELECT name FROM dropped').map(({ name }) => name));
    const open = new Set(query(env, "SELECT id FROM sent WHERE state IN ('uploading', 'waiting') UNION SELECT id FROM taken").map(({ id }) => id));
    for (const key of env.files.keys()) {
        const [folder, name] = key.split('/');
        if (folder !== 'files') { if (isTidy && !open.has(folder)) bad.push('a private picture stays'); }
        else if (!shown.has(name) && (isTidy || !noted.has(name))) bad.push('a public picture that no theme shows stays');
    }
    for (const { id, files } of query(env, "SELECT id, files FROM sent WHERE state = 'waiting'")) {
        for (const kind of Object.keys(JSON.parse(files))) if (!env.files.has(`${id}/${kind}`)) bad.push(`one that waits has lost its ${kind}`);
    }
    for (const { id, images } of query(env, 'SELECT id, images FROM taken')) {
        for (const kind of Object.keys(JSON.parse(images))) if (!env.files.has(`${id}/${kind}`)) bad.push(`one that can be put back has lost its ${kind}`);
    }
    return bad;
}

/** Let `step` stand between the server and every call to its stores. */
function between(env, step) {
    const { DB, FILES } = env;
    const wrap = (statement, sql) => ({
        statement, bind: (...values) => wrap(statement.bind(...values), sql),
        ...Object.fromEntries(['first', 'all', 'run'].map(how => [how, () => step(sql, () => statement[how]())])),
    });
    env.DB = { prepare: sql => wrap(DB.prepare(sql), sql), batch: list => step('batch', () => DB.batch(list.map(one => one.statement))) };
    env.FILES = Object.fromEntries(['put', 'get', 'delete'].map(how => [how, (...values) => step(`KV ${how} ${values[0]}`, () => FILES[how](...values))]));
    return () => Object.assign(env, { DB, FILES });
}

// what is there before, the request, and what must be true after it was made again
const ACTIONS = {
    'publish': [async s => { const id = await s.start(ALICE, V1); await s.put(ALICE, id, 'thumb', V1[1]); return id; }, (s, id) => s.put(ALICE, id, 'appBackground', V1[0]),
        async (s, env, id) => ['waiting', 'published'].includes(await s.state(ALICE, id))],
    'publish an update': [async s => { await s.send(ALICE, V1); const id = await s.start(ALICE, V2); await s.put(ALICE, id, 'thumb', V2[1]); return id; }, (s, id) => s.put(ALICE, id, 'appBackground', V2[0]),
        async (s, env, id) => ['waiting', 'published'].includes(await s.state(ALICE, id)) && (await s.list()).length === 1],
    'approve': [async (s, env) => { watch(env, ALICE); return (await s.send(ALICE, V1)).id; }, (s, id) => s.review('/' + id, { approve: true }),
        async (s, env, id) => await s.state(ALICE, id) === 'published'],
    'refuse': [async (s, env) => { watch(env, ALICE); const { id } = await s.send(ALICE, V1); env.sqlite.exec('DELETE FROM watched'); return id; }, (s, id) => s.review('/' + id, { refuse: 'no' }),
        async (s, env, id) => await s.state(ALICE, id) === 'refused' && isWatched(env, ALICE)],
    'take down': [async s => (await s.send(ALICE, V1)).id, s => s.takeDown(),
        async (s, env, id) => await s.state(ALICE, id) === 'taken-down' && isWatched(env, ALICE)],
    'put back': [async s => { await s.send(ALICE, V1); return (await s.takeDown()).taken; }, (s, id) => s.restore(id),
        async (s, env, id) => (await s.list()).length === 1 && !isWatched(env, ALICE) && !query(env, 'SELECT 1 FROM taken WHERE id = ?', id).length],
    'take back': [async s => (await s.send(ALICE, V1)).id, s => s.takeBack(ALICE),
        async (s, env, id) => await s.state(ALICE, id) === 'removed'],
};

const same = (told, state) => told.state === state || (told.status === 409 && ['replaced', 'removed'].includes(state));
// what is there before, the requests at the same time, and what is wrong after them
const TOGETHER = {
    'taking a theme back while it is being published': [async s => ({ a: await s.start(ALICE, V1) }), [(s, { a }) => s.finish(ALICE, a, V1), s => s.takeBack(ALICE)]],
    'taking a theme down while its update is being published': [async s => { await s.send(ALICE, V1); const a = await s.start(ALICE, V2); await s.put(ALICE, a, 'thumb', V2[1]); return { a }; }, [(s, { a }) => s.put(ALICE, a, 'appBackground', V2[0]), s => s.takeDown()],
        async (s, env, ids, [, down]) => (down.status === 200 && isWatched(env, ALICE) && !(await s.list()).length ? '' : 'it is listed again')],
    'two versions': [async s => ({ a: await s.start(ALICE, V1), b: await s.start(ALICE, V2, { description: 'v2' }) }), [(s, { a }) => s.finish(ALICE, a, V1), (s, { b }) => s.finish(ALICE, b, V2)],
        async s => ((await s.list())[0]?.theme.description === 'v2' ? '' : 'the newer one is not listed')],
    'two versions of a watched sender': [async (s, env) => { watch(env, ALICE); return { a: await s.start(ALICE, V1), b: await s.start(ALICE, V2) }; }, [(s, { a }) => s.finish(ALICE, a, V1), (s, { b }) => s.finish(ALICE, b, V2)],
        async (s, env, { b }) => ((await s.waiting()).map(one => one.id).join() === b ? '' : 'the newer one does not wait')],
    'the last picture twice': [async s => { const a = await s.start(ALICE, V1); await s.put(ALICE, a, 'thumb', V1[1]); return { a }; }, [1, 2].map(() => (s, { a }) => s.put(ALICE, a, 'appBackground', V1[0])),
        async (s, env, { a }, told) => (await s.state(ALICE, a) === 'published' && told.some(one => one.state === 'published') ? '' : 'it is not published')],
    'one name from two people': [async s => ({ a: await s.start(ALICE, V1), b: await s.start(BOB, V2) }), [(s, { a }) => s.finish(ALICE, a, V1), (s, { b }) => s.finish(BOB, b, V2)],
        async (s, env, { a, b }, told) => {
            const states = [await s.state(ALICE, a), await s.state(BOB, b)];
            return states.slice().sort().join() === 'published,replaced' && told.every((one, n) => same(one, states[n])) ? '' : `${states}, told ${told.map(one => one.state || one.reason)}`;
        }],
    'one picture in two themes, one of them taken back': [async s => { await s.send(ALICE, V1); const b = await s.start(BOB, V1, { name: 'Other' }); await s.put(BOB, b, 'thumb', V1[1]); return { b }; }, [(s, { b }) => s.put(BOB, b, 'appBackground', V1[0]), s => s.takeBack(ALICE)],
        async (s, env, { b }) => (['published', 'waiting'].includes(await s.state(BOB, b)) ? '' : 'the other one is lost')],
    'approving and refusing': [async (s, env) => { watch(env, ALICE); return { a: (await s.send(ALICE, V1)).id }; }, [(s, { a }) => s.review('/' + a, { approve: true }), (s, { a }) => s.review('/' + a, { refuse: 'no' })],
        async (s, env, ids, told) => (told.filter(one => one.status === 200).length === 1 ? '' : `answers ${told.map(one => one.status)}`)],
    'approving in two tabs while it is taken back': [async (s, env) => { watch(env, ALICE); return { a: (await s.send(ALICE, V1)).id }; }, [(s, { a }) => s.review('/' + a, { approve: true }), (s, { a }) => s.review('/' + a, { approve: true }), s => s.takeBack(ALICE)]],
    'putting it back in two tabs': [async s => { await s.send(ALICE, V1); return { a: (await s.takeDown()).taken }; }, [1, 2].map(() => (s, { a }) => s.restore(a)),
        async (s, env, ids, told) => (told.filter(one => one.status === 200).length === 1 && (await s.list()).length === 1 && !isWatched(env, ALICE) ? '' : `answers ${told.map(one => one.status)}`)],
    'putting it back while somebody else takes the name': [async s => { await s.send(ALICE, V1); const a = (await s.takeDown()).taken; const b = await s.start(BOB, V2); await s.put(BOB, b, 'thumb', V2[1]); return { a, b }; }, [(s, { a }) => s.restore(a), (s, { b }) => s.put(BOB, b, 'appBackground', V2[0])],
        async (s, env, { b }, [back]) => {
            const isBobs = query(env, 'SELECT sender FROM themes')[0]?.sender === sha256(BOB);
            return isBobs === (await s.state(BOB, b) === 'published') && isBobs === (back.status === 409) && isBobs === (query(env, 'SELECT 1 FROM taken').length === 1) ? '' : `answer ${back.status}, Bob's: ${isBobs}`;
        }],
    'putting it back while its next version is approved': [async s => { await s.send(ALICE, V1); const a = (await s.takeDown()).taken; return { a, b: (await s.send(ALICE, V2, { description: 'v2' })).id }; }, [(s, { a }) => s.restore(a), (s, { b }) => s.review('/' + b, { approve: true })],
        async s => ((await s.list())[0]?.theme.description === 'v2' ? '' : 'the approved one is not listed')],
    'taking it down again while it is put back': [async s => { await s.send(ALICE, V1); return { a: (await s.takeDown()).taken }; }, [(s, { a }) => s.restore(a), s => s.takeDown()],
        async (s, env, ids, [, down]) => ((await s.list()).length === (down.status === 200 ? 0 : 1) && isWatched(env, ALICE) === (down.status === 200) && query(env, 'SELECT 1 FROM taken').length === (down.status === 200 ? 1 : 0) ? '' : `answer ${down.status}`)],
    'one picture in two themes, one of them put back, the other taken down': [async s => { await s.send(ALICE, V1); const a = (await s.takeDown()).taken; await s.send(BOB, V1, { name: 'Other' }); return { a }; }, [(s, { a }) => s.restore(a), s => s.takeDown('other')],
        async s => ((await s.list()).map(one => one.id).join() === 'night' ? '' : 'the one put back is not listed alone')],
    'taking a theme back and sending it again': [async s => { await s.send(ALICE, V1); }, [s => s.takeBack(ALICE), s => s.send(ALICE, V1)]],
};

/** Numbers between 0 and 1 that are the same for the same seed. */
const random = (seed) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** Run the requests together; whenever all of them wait for a store, one call goes on. */
async function together(env, requests, next) {
    const calls = [];
    const restore = between(env, (what, go) => new Promise((resolve, reject) => calls.push(() => go().then(resolve, reject))));
    let left = requests.length;
    const told = [];
    const late = requests.map((request, n) => () => request().then(answer => { told[n] = answer; }).finally(() => { left--; }));
    while (left) {
        for (let still = 0; still < 4; still++) await new Promise(setImmediate);   // hashing and reading a body take a few turns
        if (late.length && (!calls.length || next() < 0.2)) { late.splice(Math.floor(next() * late.length), 1)[0](); continue; }
        if (calls.length) await calls.splice(Math.floor(next() * calls.length), 1)[0]();
    }
    restore();
    return told;
}

/** Later, somebody else sends something: what could not be cleaned up at once goes now. */
async function later(s) {
    const now = Date.now;
    Date.now = () => now() + 30 * 60 * 1000;
    try { await s.send('c'.repeat(64), [8, 9], { name: 'Later' }); } finally { Date.now = now; }
}

/** One walk of `steps` requests; what went another way than the rules here say. */
async function walk(s, env, next, steps) {
    const pick = (list) => list[Math.floor(next() * list.length)];
    const names = ['Night', 'Day'];
    const people = [ALICE, BOB];
    const listed = {};   // name -> { who, what }
    const waits = {};    // id -> { name, who, what }
    const down = {};     // id -> { name, who, what }
    const against = { [ALICE]: new Set(), [BOB]: new Set() };   // what was held against somebody, and still is
    const bad = [];
    for (let n = 0; n < steps && !bad.length; n++) {
        const [name, who, what] = [pick(names), pick(people), `v${n}`];
        const id = name.toLowerCase();
        const doing = pick(['send', 'send', 'send', 'take down', 'take down', 'put back', 'put back', 'take back', 'approve', 'refuse']);
        const told = (answer, right) => { if (answer.status !== right) bad.push(`step ${n}, ${doing} ${name}: answer ${answer.status}, not ${right}`); };
        if (doing === 'send') {
            if (listed[name] && listed[name].who !== who) continue;
            const mine = Object.keys(waits).find(one => waits[one].name === name && waits[one].who === who);
            const answer = await s.send(who, pick([V1, V2]), { name, description: what });
            delete waits[mine];
            if (against[who].size) waits[answer.id] = { name, who, what }; else listed[name] = { who, what };
            if (answer.state !== (against[who].size ? 'waiting' : 'published')) bad.push(`step ${n}: ${answer.state}`);
        } else if (doing === 'take down') {
            const answer = await s.takeDown(id);
            told(answer, listed[name] ? 200 : 404);
            if (!listed[name]) continue;
            down[answer.taken] = listed[name] && { name, ...listed[name] };
            against[listed[name].who].add(answer.taken);
            delete listed[name];
        } else if (doing === 'put back') {
            const one = pick(Object.keys(down));
            if (!one) continue;
            const { name: its, ...theme } = down[one];
            told(await s.restore(one), listed[its] ? 409 : 200);
            if (listed[its]) continue;
            listed[its] = theme;
            against[theme.who].delete(one);
            delete down[one];
        } else if (doing === 'take back') {
            const open = Object.keys(waits).filter(one => waits[one].name === name && waits[one].who === who);
            told(await s.takeBack(who, id), open.length || listed[name]?.who === who ? 200 : 404);
            for (const one of open) delete waits[one];
            if (listed[name]?.who === who) delete listed[name];
        } else {
            const one = pick(Object.keys(waits));
            if (!one) continue;
            const { name: its, ...theme } = waits[one];
            const isTaken = doing === 'approve' && listed[its] && listed[its].who !== theme.who;
            told(await s.review('/' + one, doing === 'approve' ? { approve: true } : { refuse: 'no' }), isTaken ? 409 : 200);
            if (isTaken) continue;
            delete waits[one];
            if (doing === 'approve') listed[its] = theme; else against[theme.who].add(one);
        }
        const view = await s.overview();
        const same = (which, is, should) => { if (JSON.stringify(is.sort()) !== JSON.stringify(should.sort())) bad.push(`step ${n}, ${doing} ${name}: ${which} ${is.join()}, not ${should.join()}`); };
        same('listed', (await s.list()).map(one => one.theme.name + one.theme.description), Object.entries(listed).map(([its, one]) => its + one.what));
        same('taken down', await s.gone(), [...new Set(Object.values(down).map(one => one.name))].filter(its => !listed[its]).map(its => its.toLowerCase()));
        same('waiting', view.themes.map(one => one.name + one.description), Object.values(waits).map(one => one.name + one.what));
        same('to put back', view.taken.map(one => one.taken.id + one.theme.description), Object.entries(down).map(([one, theme]) => one + theme.what));
        for (const one of people) {
            same('watched', [String(isWatched(env, one))], [String(against[one].size > 0)]);
            const mine = await s.mine(one);
            same('own', mine.ids, Object.keys(listed).filter(its => listed[its].who === one).map(its => its.toLowerCase()));
            // Somebody is told about every name of theirs that was decided against, unless it is listed again.
            for (const { name: its } of Object.values(down).filter(theme => theme.who === one)) if (!(listed[its]?.who === one) && !mine.down.some(told => told.name === its)) bad.push(`step ${n}: nobody is told about ${its}`);
            if (!against[one].size && mine.down.length) bad.push(`step ${n}: told about ${mine.down[0].name}, which is back`);
        }
        bad.push(...broken(env).map(is => `step ${n}, ${doing}: ${is}`));
    }
    return bad;
}

let passed = 0;
let failed = 0;
const check = (name, bad) => {
    if (bad.length) { failed++; console.log(`  FAIL  ${name}\n        ${[...new Set(bad)].slice(0, 6).join('\n        ')}`); } else { passed++; console.log('  PASS  ' + name); }
};

(async () => {
    const { handle, LIMITS } = await import('../../theme-server/api.mjs');
    LIMITS.retry = 1;
    const real = console.error;
    console.error = () => { };   // the failures below are wanted

    for (const [name, [setup, act, isDone]] of Object.entries(ACTIONS)) {
        const bad = [];
        let tried = 0;
        for (let n = 1; ; n++) {
            const env = makeEnv();
            const s = talk(handle, env);
            const id = await setup(s, env);
            let calls = 0;
            let hit = '';
            const restore = between(env, (what, go) => (++calls === n ? (hit = what, Promise.reject(new Error('injected'))) : go()));
            const first = await act(s, id);
            restore();
            if (!hit) { env.sqlite.close(); break; }
            tried++;
            const at = `call ${n} fails (${hit.replace(/\s+/g, ' ').slice(0, 60)})`;
            bad.push(...broken(env, false).map(what => `${at}, answer ${first.status}: ${what}`));
            await act(s, id);
            bad.push(...broken(env, false).map(what => `${at}, and again: ${what}`));
            if (!await isDone(s, env, id)) bad.push(`${at}: asking again does not finish it (${await s.state(ALICE, id)})`);
            await later(s);
            bad.push(...broken(env, false).map(what => `${at}, half an hour later: ${what}`));
            if (query(env, 'SELECT 1 FROM dropped').length) bad.push(`${at}: a picture is still to be deleted half an hour later`);
            env.sqlite.close();
        }
        assert.ok(tried > 2, name);
        check(`${name}: each of its ${tried} calls failed once`, bad);
    }

    for (const [name, [setup, requests, wrong]] of Object.entries(TOGETHER)) {
        const bad = [];
        for (let seed = 1; seed <= ORDERS; seed++) {
            const env = makeEnv();
            const s = talk(handle, env);
            const ids = await setup(s, env);
            const told = await together(env, requests.map(request => () => request(s, ids)), random(seed));
            const what = [...broken(env, false), await wrong?.(s, env, ids, told)].filter(Boolean);
            if (told.some(one => one.status >= 500)) what.push(`an answer is ${told.map(one => one.status)}`);
            await later(s);
            what.push(...broken(env).map(one => `half an hour later: ${one}`));
            bad.push(...what.map(one => `order ${seed}: ${one}`));
            env.sqlite.close();
        }
        check(`${name}: ${ORDERS} orders`, bad);
    }

    const lost = [];
    for (let seed = 1; seed <= ORDERS; seed++) {
        const env = makeEnv();
        lost.push(...(await walk(talk(handle, env), env, random(seed), 40)).map(what => `walk ${seed}, ${what}`));
        env.sqlite.close();
    }
    check(`${ORDERS} walks of 40 requests`, lost);

    console.error = real;
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exitCode = failed ? 1 : 0;
})();
