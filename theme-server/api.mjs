/**
 * sameko.dev/api/themes: the community themes. It takes in the ones people share from the app and lists
 * them for every app at once; the maintainer takes down what does not belong there. It is a
 * Cloudflare Pages Function (functions/api/themes/[[path]].js) with a D1 database (schema.sql) for
 * the themes and a KV store for their pictures.
 *
 * A theme waits for the maintainer only if its sender had one refused or taken down before (the table
 * `watched`); until then it is served to nobody else. The gate below lets nothing in that could run, and
 * the app does not trust the list for that: it checks all of it again (app/services/theme-store.js).
 *
 * Who may do what:
 *   anybody       reads the list (index.json) and the pictures it names (files/)
 *   a sender      has a random key that the app made (x-sender-key). Only its sha256 is kept.
 *   the reviewer  REVIEW_KEY, typed into sameko.dev/theme-review
 */

import packages from '../app/shared/theme-package.js';
import ThemeTokens from '../src/renderer/ui/theme-tokens.js';
import preview from './preview.js';
import bundled from './bundled.mjs';

const gate = packages.createThemePackage({ definitions: ThemeTokens.definitions, tags: Object.keys(ThemeTokens.tags), bundled });

const DAY = 24 * 60 * 60 * 1000;
export const LIMITS = {
    perPerson: 5,                      // themes a day from one network
    perDay: 150,                       // from everybody: KV takes 1000 writes a day for free, a theme needs up to 6
    storedBytes: 900 * 1024 * 1024,    // KV holds 1 GB for free, waiting and published together
    json: 64 * 1024,
    source: 200,
    note: 300,
};
/** Pictures nobody decided about go away by themselves; so does the row, later. */
const KEEP_FILES = 60 * DAY;
const KEEP_ROWS = 180 * DAY;
const KINDS = Object.keys(packages.IMAGES);
const TYPES = { webp: 'image/webp', webm: 'video/webm' };

const HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...HEADERS, 'content-type': 'application/json; charset=utf-8' } });

/** An answer other than success, thrown from anywhere below. */
class Refusal extends Error {
    constructor(status, reason, more = {}) { super(reason); Object.assign(this, { status, more }); }
}

async function sha256(data) {
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
}

const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');

/** The body, given up as soon as it is longer than allowed, whatever its headers say. */
async function readBody(request, max) {
    if (Number(request.headers.get('content-length')) > max) throw new Refusal(413, 'too-large');
    const parts = [];
    let size = 0;
    for (const reader = request.body?.getReader(); reader;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > max) { await reader.cancel(); throw new Refusal(413, 'too-large'); }
        parts.push(value);
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const part of parts) { bytes.set(part, at); at += part.length; }
    return bytes;
}

async function readJson(request) {
    // A web page can post plain text to another site without asking it first, but not JSON.
    if (!/^application\/json\b/i.test(request.headers.get('content-type') || '')) throw new Refusal(415, 'not-json');
    let body;
    try { body = JSON.parse(new TextDecoder().decode(await readBody(request, LIMITS.json))); } catch (error) {
        if (error instanceof Refusal) throw error;
        throw new Refusal(400, 'not-json');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Refusal(400, 'not-json');
    return body;
}

const plain = (text, max) => (typeof text === 'string' ? [...text.replace(/\p{C}+/gu, ' ').trim()].slice(0, max).join('') : '');

async function senderOf(request) {
    const key = request.headers.get('x-sender-key') || '';
    if (!/^[0-9a-f]{64}$/.test(key)) throw new Refusal(401, 'no-key');
    return sha256(key);
}

/** Compares hashes, so how long it takes says nothing about the key. */
async function requireKey(request, secret) {
    const given = /^Bearer (\S{32,200})$/.exec(request.headers.get('authorization') || '')?.[1];
    if (!secret || secret.length < 32 || !given || await sha256(given) !== await sha256(secret)) throw new Refusal(401, 'no-key');
}

// ---------------------------------------------------------------- sending
async function row(env, id) {
    const found = /^[0-9a-f]{32}$/.test(id) && await env.DB.prepare('SELECT * FROM sent WHERE id = ?').bind(id).first();
    if (!found) throw new Refusal(404, 'not-found');
    return { ...found, theme: JSON.parse(found.theme), files: JSON.parse(found.files) };
}

async function dropFiles(env, id, files) {
    await Promise.all(Object.keys(files).map(kind => env.FILES.delete(`${id}/${kind}`)));
}

/** One more in today's count; the number it has now. */
async function count(env, day, who) {
    const { n } = await env.DB.prepare('INSERT INTO counts (day, who, n) VALUES (?, ?, 1) ON CONFLICT (day, who) DO UPDATE SET n = n + 1 RETURNING n')
        .bind(day, who).first();
    return n;
}

/** The network a request comes from. A household has a whole /64 of IPv6 addresses. */
function networkOf(request) {
    const address = request.headers.get('cf-connecting-ip') || 'unknown';
    if (!address.includes(':')) return address;
    const [head, tail] = address.split('::');
    const groups = head ? head.split(':') : [];
    if (tail !== undefined) while (groups.length + (tail ? tail.split(':').length : 0) < 8) groups.push('0');
    return groups.concat(tail ? tail.split(':') : []).slice(0, 4).map(group => group.replace(/^0+(?=.)/, '')).join(':');
}

async function submit(request, env) {
    const sender = await senderOf(request);
    const body = await readJson(request);
    const { theme, problems } = gate.checkTheme(body.theme);
    if (problems.length) throw new Refusal(422, 'problems', { problems: problems.slice(0, 20) });
    const files = gate.readListed(theme, body.files);
    if (!files) throw new Refusal(422, 'problems', { problems: ['the pictures do not fit the theme'] });

    // A name without Latin letters has no folder name of its own; this one stays the same for an update.
    const themeId = packages.slugOf(theme.name) || `theme-${(await sha256(theme.name)).slice(0, 10)}`;
    const owner = await env.DB.prepare('SELECT sender FROM themes WHERE id = ?').bind(themeId).first();
    if (owner && owner.sender !== sender) throw new Refusal(409, 'taken');

    const now = Date.now();
    const day = new Date(now).toISOString().slice(0, 10);
    // The secret in it keeps the few possible addresses from being tried out against the table.
    const who = (await sha256(`${env.REVIEW_KEY}|${day}|${networkOf(request)}`)).slice(0, 32);
    if (await count(env, day, who) > LIMITS.perPerson) throw new Refusal(429, 'too-many');
    if (await count(env, day, 'all') > LIMITS.perDay) throw new Refusal(503, 'full');

    const bytes = Object.values(files).reduce((sum, file) => sum + file.bytes, 0);
    const [{ results: [{ held }] }] = await env.DB.batch([
        env.DB.prepare("SELECT (SELECT COALESCE(SUM(bytes), 0) FROM sent WHERE state IN ('uploading', 'waiting')) + (SELECT COALESCE(SUM(bytes), 0) FROM themes) AS held"),
        env.DB.prepare("DELETE FROM sent WHERE state = 'uploading' AND at < ?").bind(now - DAY),
        env.DB.prepare('DELETE FROM sent WHERE at < ?').bind(now - KEEP_ROWS),
        env.DB.prepare("UPDATE sent SET state = 'refused', note = 'Nobody could look at it in time. Please send it again.' WHERE state = 'waiting' AND at < ?").bind(now - KEEP_FILES),
        env.DB.prepare('DELETE FROM counts WHERE day <> ?').bind(day),
    ]);
    if (held + bytes > LIMITS.storedBytes) throw new Refusal(503, 'full');

    const id = newId();
    await env.DB.prepare("INSERT INTO sent (id, theme_id, sender, state, at, theme, files, bytes, source) VALUES (?, ?, ?, 'uploading', ?, ?, ?, ?, ?)")
        .bind(id, themeId, sender, now, JSON.stringify(theme), JSON.stringify(files), bytes, plain(body.source, LIMITS.source)).run();
    const state = Object.keys(files).length ? 'uploading' : await arrived(env, id, themeId, sender);
    return json({ id, themeId, state }, 201);
}

async function upload(request, env, id, kind) {
    const sender = await senderOf(request);
    const sent = await row(env, id);
    if (sent.sender !== sender) throw new Refusal(404, 'not-found');
    if (!KINDS.includes(kind) || !sent.files[kind]) throw new Refusal(404, 'not-found');
    if (sent.files[kind].here) return json({ state: sent.state });
    if (sent.state !== 'uploading') throw new Refusal(409, 'closed');
    const bytes = await readBody(request, sent.files[kind].bytes);
    if (bytes.length !== sent.files[kind].bytes || await sha256(bytes) !== sent.files[kind].sha256) throw new Refusal(400, 'damaged');
    try { gate.checkPicture(bytes, kind, sent.theme); } catch (error) { throw new Refusal(422, 'problems', { problems: [`images.${kind}: ${error.message}`] }); }
    await env.FILES.put(`${id}/${kind}`, bytes, { expirationTtl: KEEP_FILES / 1000 });
    // In one statement: two pictures may arrive at the same time. `kind` is one of KINDS here.
    const { files } = await env.DB.prepare(`UPDATE sent SET files = json_set(files, '$.${kind}.here', 1) WHERE id = ? RETURNING files`).bind(id).first();
    const isWhole = Object.values(JSON.parse(files)).every(file => file.here);
    return json({ state: isWhole ? await arrived(env, id, sent.theme_id, sender) : 'uploading' });
}

/** All of it is here: it is published, or waits in place of an earlier version that still does. The state it has then. */
async function arrived(env, id, themeId, sender) {
    const { results } = await env.DB.prepare("SELECT id, files FROM sent WHERE theme_id = ? AND sender = ? AND id <> ? AND state IN ('uploading', 'waiting')")
        .bind(themeId, sender, id).all();
    await env.DB.batch([
        ...results.map(old => env.DB.prepare("UPDATE sent SET state = 'replaced', at = ? WHERE id = ? AND state IN ('uploading', 'waiting')").bind(Date.now(), old.id)),
        env.DB.prepare("UPDATE sent SET state = 'waiting', at = ? WHERE id = ? AND state = 'uploading'").bind(Date.now(), id),
    ]);
    for (const old of results) await dropFiles(env, old.id, JSON.parse(old.files));
    if (await env.DB.prepare('SELECT 1 FROM watched WHERE sender = ?').bind(sender).first()) return 'waiting';
    const sent = await row(env, id);
    try {
        await publish(env, sent);
        return 'published';
    } catch (error) {
        if (error.message !== 'taken') { console.error(error); return 'waiting'; }   // the reviewer can still publish it
        // Somebody else was quicker with this name.
        await env.DB.prepare("UPDATE sent SET state = 'replaced' WHERE id = ? AND state = 'waiting'").bind(id).run();
        await dropFiles(env, id, sent.files);
        throw error;
    }
}

/** From now on the themes of this sender wait for the reviewer: sending one again must not undo the decision. */
const watch = (env, sender) => env.DB.prepare('INSERT OR IGNORE INTO watched (sender) VALUES (?)').bind(sender).run();

async function status(request, env, id) {
    const sender = await senderOf(request);
    const { sender: owner, state, note } = await row(env, id);
    if (owner !== sender) throw new Refusal(404, 'not-found');
    return json({ state, note });
}

// ---------------------------------------------------------------- the published themes
/** The list every app reads. The rows are JSON already; taking them apart would cost time for each reader. */
async function list(request, env) {
    const { results } = await env.DB.prepare('SELECT id, rev, added, theme, images FROM themes ORDER BY added DESC, id').all();
    const tag = await sha256(results.map(({ id, rev }) => id + rev).join());
    const headers = { ...HEADERS, 'cache-control': 'no-cache', etag: `"${tag}"`, 'content-type': 'application/json; charset=utf-8' };
    if (request.headers.get('if-none-match')?.includes(tag)) return new Response(null, { status: 304, headers });
    const themes = results.map(({ id, rev, added, theme, images }) => `{"id":"${id}","rev":"${rev}","added":"${added}","theme":${theme},"images":${images}}`);
    return new Response(`{"format":"${packages.INDEX_FORMAT}","formatVersion":${packages.FORMAT_VERSION},"themes":[${themes.join()}]}`, { headers });
}

const picture = (bytes, type, cache = 'no-store') => new Response(bytes, { headers: { ...HEADERS, 'cache-control': cache, 'content-type': type, 'content-disposition': 'attachment' } });

/** A picture of a published theme. Its name is its content, so a copy of it never gets old. */
async function publicFile(env, name) {
    const ext = /^[0-9a-f]{64}\.(webp|webm)$/.exec(name)?.[1];
    const bytes = ext && await env.FILES.get(`files/${name}`, { type: 'arrayBuffer' });
    if (!bytes) throw new Refusal(404, 'not-found');
    return picture(bytes, TYPES[ext], 'public, max-age=31536000, immutable');
}

const extOf = (theme, kind) => packages.fileOf(theme, kind).split('.').pop();
/** The names under which the pictures of a theme are public. */
const publicNames = (theme, images) => Object.entries(images).map(([kind, { sha256: hash }]) => `${hash}.${extOf(theme, kind)}`);

/** Forget the public pictures of a theme that was changed or taken down, except those another one shows. */
async function dropPublic(env, names) {
    for (const name of names) {
        const used = await env.DB.prepare('SELECT 1 FROM themes WHERE instr(images, ?) LIMIT 1').bind(name.split('.')[0]).first();
        if (!used) await env.FILES.delete(`files/${name}`);
    }
}

// ---------------------------------------------------------------- the reviewer
async function file(env, sent, kind) {
    if (!KINDS.includes(kind) || !sent.files[kind]) throw new Refusal(404, 'not-found');
    const bytes = await env.FILES.get(`${sent.id}/${kind}`, { type: 'arrayBuffer' });
    if (!bytes) throw new Refusal(410, 'gone');
    return picture(bytes, TYPES[extOf(sent.theme, kind)]);
}

/** What waits; and of the published ones what the list of the apps does not say. */
async function overview(env) {
    const { results: published } = await env.DB.prepare('SELECT id, changed, source FROM themes').all();
    const { results } = await env.DB.prepare(`SELECT sent.*, themes.id IS NOT NULL AS is_update FROM sent
        LEFT JOIN themes ON themes.id = sent.theme_id WHERE state = 'waiting' ORDER BY at LIMIT 50`).all();
    return json({
        published,
        themes: results.map(({ id, theme_id: themeId, at, theme, files, source, is_update: isUpdate }) => {
            const parsed = JSON.parse(theme);
            const kinds = Object.keys(JSON.parse(files)).map(kind => ({ kind, video: extOf(parsed, kind) === 'webm' }));
            const { name, author, description, type, tags } = parsed;
            return { id, themeId, at, name, author, description, type, tags, source, isUpdate: !!isUpdate, files: kinds, preview: preview.drawPreview(parsed) };
        }),
    });
}

/** The reason the reviewer wrote; the sender reads it in the app. */
function reasonIn({ refuse }) {
    const note = plain(refuse, LIMITS.note);
    if (!note) throw new Refusal(400, 'no-reason');
    return note;
}

async function decide(request, env, id) {
    const body = await readJson(request);
    const sent = await row(env, id);
    if (body.approve === true) {
        await publish(env, sent);
        return json({ state: 'published' });
    }
    const refused = await env.DB.prepare("UPDATE sent SET state = 'refused', at = ?, note = ? WHERE id = ? AND state = 'waiting' RETURNING id")
        .bind(Date.now(), reasonIn(body), id).first();
    if (!refused) throw new Refusal(409, 'closed');
    await watch(env, sent.sender);
    await dropFiles(env, id, sent.files);
    return json({ state: 'refused' });
}

/** From here on every app shows it. The pictures come first: a listed theme always has them. */
async function publish(env, { id, theme_id: themeId, sender, state, theme, files }) {
    if (state !== 'waiting') throw new Refusal(409, 'closed');
    const before = await env.DB.prepare('SELECT sender, theme, images FROM themes WHERE id = ?').bind(themeId).first();
    if (before && before.sender !== sender) throw new Refusal(409, 'taken');
    const images = Object.fromEntries(Object.entries(files).map(([kind, { sha256: hash, bytes }]) => [kind, { sha256: hash, bytes }]));
    await Promise.all(Object.keys(images).map(async kind => {
        const bytes = await env.FILES.get(`${id}/${kind}`, { type: 'arrayBuffer' });
        if (!bytes) throw new Refusal(410, 'gone');
        await env.FILES.put(`files/${images[kind].sha256}.${extOf(theme, kind)}`, bytes);
    }));
    // The rev changes when anything a person would see changes: the app then offers an update.
    const rev = await sha256(JSON.stringify([theme, images]));
    const now = Date.now();
    // Both or neither, and only if it still waits: another tab may have decided meanwhile.
    const [, { results: [done] }] = await env.DB.batch([
        env.DB.prepare(`INSERT INTO themes (id, sender, rev, added, changed, theme, images, bytes, source)
            SELECT theme_id, sender, ?, ?, ?, theme, ?, bytes, source FROM sent WHERE id = ? AND state = 'waiting'
            ON CONFLICT (id) DO UPDATE SET rev = excluded.rev, changed = excluded.changed, theme = excluded.theme,
                images = excluded.images, bytes = excluded.bytes, source = excluded.source
            WHERE themes.sender = excluded.sender`).bind(rev, new Date(now).toISOString().slice(0, 10), now, JSON.stringify(images), id),
        env.DB.prepare(`UPDATE sent SET state = 'published', at = ? WHERE id = ? AND state = 'waiting'
            AND EXISTS (SELECT 1 FROM themes WHERE themes.id = sent.theme_id AND themes.sender = sent.sender) RETURNING id`).bind(now, id),
    ]);
    if (!done) {
        await dropPublic(env, publicNames(theme, images));
        throw new Refusal(409, 'closed');
    }
    await dropFiles(env, id, files);
    if (before) await dropPublic(env, publicNames(JSON.parse(before.theme), JSON.parse(before.images)));
}

/** Whoever installed it keeps their copy. The name is free again. */
async function takeDown(request, env, themeId) {
    const note = reasonIn(await readJson(request));
    const [, { results: [gone] }] = await env.DB.batch([
        env.DB.prepare("UPDATE sent SET state = 'refused', at = ?, note = ? WHERE theme_id = ? AND state = 'published'").bind(Date.now(), note, themeId),
        env.DB.prepare('DELETE FROM themes WHERE id = ? RETURNING sender, theme, images').bind(themeId),
    ]);
    if (!gone) throw new Refusal(404, 'not-found');
    if (gone.sender) await watch(env, gone.sender);
    await dropPublic(env, publicNames(JSON.parse(gone.theme), JSON.parse(gone.images)));
    return json({});
}

// ---------------------------------------------------------------- addresses
async function route(request, env) {
    if (!env.DB || !env.FILES || !env.REVIEW_KEY) throw new Refusal(503, 'not-set-up');
    const [first, second, third, ...rest] = new URL(request.url).pathname.replace(/^\/api\/themes\/?/, '').split('/').filter(Boolean);
    const is = (method, ...present) => request.method === method && !rest.length && [first, second, third].filter(Boolean).length === present.length;

    if (is('GET', first) && first === 'index.json') return list(request, env);
    if (is('GET', first, second) && first === 'files') return publicFile(env, second);
    if (first === 'review') {
        await requireKey(request, env.REVIEW_KEY);
        if (is('GET', first)) return overview(env);
        if (is('POST', first, second, third) && second === 'published') return takeDown(request, env, third);
        if (is('GET', first, second, third)) return file(env, await row(env, second), third);
        if (is('POST', first, second)) return decide(request, env, second);
    } else {
        if (is('POST')) return submit(request, env);
        if (is('GET', first)) return status(request, env, first);
        if (is('PUT', first, second)) return upload(request, env, first, second);
    }
    throw new Refusal(404, 'not-found');
}

export async function handle(request, env) {
    try {
        return await route(request, env);
    } catch (error) {
        if (error instanceof Refusal) return json({ reason: error.message, ...error.more }, error.status);
        console.error(error);
        return json({ reason: 'failed' }, 500);
    }
}
