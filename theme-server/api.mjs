/**
 * sameko.dev/api/themes: takes in the themes people share from the app and holds them until the
 * maintainer has looked at each one. It is a Cloudflare Pages Function
 * (functions/api/themes/[[path]].js) with a D1 database (schema.sql) and a KV store for pictures.
 *
 * Nothing sent in is ever served to anybody but the maintainer. An approved theme goes to the themes
 * repository (theme-store/), whose workflow fetches it from here, checks it once more and publishes
 * it; the app reads the published list, never this server. So this can be down without anyone noticing.
 *
 * Who may do what:
 *   a sender      has a random key that the app made (x-sender-key). Only its sha256 is kept.
 *   the reviewer  REVIEW_KEY, typed into sameko.dev/theme-review
 *   the workflow  PUBLISH_KEY, a secret of the themes repository
 */

import packages from '../app/shared/theme-package.js';
import ThemeTokens from '../src/renderer/ui/theme-tokens.js';
import preview from '../theme-store/tools/preview.js';
import bundled from './bundled.mjs';

const gate = packages.createThemePackage({ definitions: ThemeTokens.definitions, tags: Object.keys(ThemeTokens.tags), bundled });

const DAY = 24 * 60 * 60 * 1000;
export const LIMITS = {
    perPerson: 5,                      // themes a day from one network
    perDay: 150,                       // from everybody: KV takes 1000 writes a day for free, a theme needs up to 3
    waitingBytes: 800 * 1024 * 1024,   // KV holds 1 GB for free
    json: 64 * 1024,
    source: 200,
    note: 300,
};
/** Pictures nobody decided about go away by themselves; so does the row, later. */
const KEEP_FILES = 60 * DAY;
const KEEP_ROWS = 180 * DAY;
/** The workflow takes about a minute. After this long it failed, and the theme can be decided again. */
export const STUCK = 10 * 60 * 1000;
const KINDS = Object.keys(packages.IMAGES);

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
    const owner = await env.DB.prepare('SELECT sender FROM owners WHERE theme_id = ?').bind(themeId).first();
    if (owner && owner.sender !== sender) throw new Refusal(409, 'taken');

    const now = Date.now();
    const day = new Date(now).toISOString().slice(0, 10);
    // The secret in it keeps the few possible addresses from being tried out against the table.
    const who = (await sha256(`${env.REVIEW_KEY}|${day}|${networkOf(request)}`)).slice(0, 32);
    if (await count(env, day, who) > LIMITS.perPerson) throw new Refusal(429, 'too-many');
    if (await count(env, day, 'all') > LIMITS.perDay) throw new Refusal(503, 'full');

    const bytes = Object.values(files).reduce((sum, file) => sum + file.bytes, 0);
    const [{ results: [{ held }] }] = await env.DB.batch([
        env.DB.prepare("SELECT COALESCE(SUM(bytes), 0) AS held FROM sent WHERE state IN ('uploading', 'waiting', 'publishing')"),
        env.DB.prepare("DELETE FROM sent WHERE state = 'uploading' AND at < ?").bind(now - DAY),
        env.DB.prepare('DELETE FROM sent WHERE at < ?').bind(now - KEEP_ROWS),
        env.DB.prepare("UPDATE sent SET state = 'refused', note = 'Nobody could look at it in time. Please send it again.' WHERE state = 'waiting' AND at < ?").bind(now - KEEP_FILES),
        env.DB.prepare('DELETE FROM counts WHERE day <> ?').bind(day),
    ]);
    if (held + bytes > LIMITS.waitingBytes) throw new Refusal(503, 'full');

    const id = newId();
    await env.DB.prepare("INSERT INTO sent (id, theme_id, sender, state, at, theme, files, bytes, source) VALUES (?, ?, ?, 'uploading', ?, ?, ?, ?, ?)")
        .bind(id, themeId, sender, now, JSON.stringify(theme), JSON.stringify(files), bytes, plain(body.source, LIMITS.source)).run();
    if (!Object.keys(files).length) await arrived(env, id, themeId, sender);
    return json({ id, themeId }, 201);
}

async function upload(request, env, id, kind) {
    const sender = await senderOf(request);
    const sent = await row(env, id);
    if (sent.sender !== sender) throw new Refusal(404, 'not-found');
    if (!KINDS.includes(kind) || !sent.files[kind]) throw new Refusal(404, 'not-found');
    if (sent.files[kind].here) return json({});
    if (sent.state !== 'uploading') throw new Refusal(409, 'closed');
    const bytes = await readBody(request, sent.files[kind].bytes);
    if (bytes.length !== sent.files[kind].bytes) throw new Refusal(400, 'damaged');
    try { gate.checkPicture(bytes, kind, sent.theme); } catch (error) { throw new Refusal(422, 'problems', { problems: [`images.${kind}: ${error.message}`] }); }
    await env.FILES.put(`${id}/${kind}`, bytes, { expirationTtl: KEEP_FILES / 1000 });
    // In one statement: two pictures may arrive at the same time. `kind` is one of KINDS here.
    const { files } = await env.DB.prepare(`UPDATE sent SET files = json_set(files, '$.${kind}.here', 1) WHERE id = ? RETURNING files`).bind(id).first();
    if (Object.values(JSON.parse(files)).every(file => file.here)) await arrived(env, id, sent.theme_id, sender);
    return json({});
}

/** All of it is here: it waits for the reviewer, in place of an earlier version that still does. */
async function arrived(env, id, themeId, sender) {
    const { results } = await env.DB.prepare("SELECT id, files FROM sent WHERE theme_id = ? AND sender = ? AND id <> ? AND state IN ('uploading', 'waiting')")
        .bind(themeId, sender, id).all();
    await env.DB.batch([
        ...results.map(old => env.DB.prepare("UPDATE sent SET state = 'replaced', at = ? WHERE id = ? AND state IN ('uploading', 'waiting')").bind(Date.now(), old.id)),
        env.DB.prepare("UPDATE sent SET state = 'waiting', at = ? WHERE id = ? AND state = 'uploading'").bind(Date.now(), id),
    ]);
    for (const old of results) await dropFiles(env, old.id, JSON.parse(old.files));
}

async function status(request, env, id) {
    const sender = await senderOf(request);
    const { sender: owner, state, note } = await row(env, id);
    if (owner !== sender) throw new Refusal(404, 'not-found');
    return json({ state, note });
}

// ---------------------------------------------------------------- the reviewer and the workflow
async function file(env, sent, kind) {
    if (!KINDS.includes(kind) || !sent.files[kind]) throw new Refusal(404, 'not-found');
    const bytes = await env.FILES.get(`${sent.id}/${kind}`, { type: 'arrayBuffer' });
    if (!bytes) throw new Refusal(410, 'gone');
    const video = packages.fileOf(sent.theme, kind) === packages.VIDEO.file;
    return new Response(bytes, { headers: { ...HEADERS, 'content-type': video ? 'video/webm' : 'image/webp', 'content-disposition': 'attachment' } });
}

async function waiting(env) {
    const { results } = await env.DB.prepare(`SELECT sent.*, owners.theme_id IS NOT NULL AS is_update FROM sent
        LEFT JOIN owners ON owners.theme_id = sent.theme_id WHERE state IN ('waiting', 'publishing') ORDER BY at LIMIT 50`).all();
    return json({
        themes: results.map(({ id, theme_id: themeId, state, at, theme, files, source, is_update: isUpdate }) => {
            const parsed = JSON.parse(theme);
            const kinds = Object.keys(JSON.parse(files)).map(kind => ({ kind, video: packages.fileOf(parsed, kind) === packages.VIDEO.file }));
            const { name, author, description, type, tags } = parsed;
            return { id, themeId, state, at, name, author, description, type, tags, source, isUpdate: !!isUpdate, files: kinds, preview: preview.drawPreview(parsed) };
        }),
    });
}

/** Changes the state only if it still is `from`: another tab may have decided meanwhile. */
async function move(env, id, from, to, note = '') {
    const changed = await env.DB.prepare('UPDATE sent SET state = ?, at = ?, note = ? WHERE id = ? AND state = ? RETURNING id')
        .bind(to, Date.now(), note, id, from).first();
    if (!changed) throw new Refusal(409, 'closed');
}

async function decide(request, env, id) {
    const body = await readJson(request);
    const sent = await row(env, id);
    if (sent.state === 'publishing' && sent.at > Date.now() - STUCK) throw new Refusal(409, 'closed');
    const from = sent.state === 'publishing' ? 'publishing' : 'waiting';
    if (body.approve !== true) {
        const note = plain(body.refuse, LIMITS.note);
        if (!note) throw new Refusal(400, 'no-reason');
        await move(env, id, from, 'refused', note);
        await dropFiles(env, id, sent.files);
        return json({ state: 'refused' });
    }
    await move(env, id, from, 'publishing');
    // This needs a token that can start workflows there, not one that can change the repository.
    const answer = await fetch(`https://api.github.com/repos/${env.THEMES_REPO}/actions/workflows/approved.yml/dispatches`, {
        method: 'POST',
        headers: { authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json', 'user-agent': 'sameko-themes', 'content-type': 'application/json' },
        body: JSON.stringify({ ref: 'main', inputs: { theme: id } }),
    }).catch(() => null);
    if (!answer?.ok) {
        await move(env, id, 'publishing', 'waiting');
        throw new Refusal(502, 'github', { status: answer?.status || 0 });
    }
    return json({ state: 'publishing' });
}

async function forWorkflow(env, id) {
    const { theme_id: themeId, theme, files, sender, state } = await row(env, id);
    if (state !== 'publishing') throw new Refusal(409, 'closed');
    return json({ id, themeId, theme, sender, files: Object.fromEntries(Object.entries(files).map(([kind, { sha256: hash, bytes }]) => [kind, { sha256: hash, bytes }])) });
}

async function published(request, env, id) {
    const body = await readJson(request);
    const sent = await row(env, id);
    if (body.published === true) {
        await move(env, id, 'publishing', 'published');
        await env.DB.prepare('INSERT OR IGNORE INTO owners (theme_id, sender) VALUES (?, ?)').bind(sent.theme_id, sent.sender).run();
    } else await move(env, id, 'publishing', 'refused', plain(body.refused, LIMITS.note) || 'It did not pass the last check.');
    await dropFiles(env, id, sent.files);
    return json({});
}

// ---------------------------------------------------------------- addresses
async function route(request, env) {
    if (!env.DB || !env.FILES || !env.REVIEW_KEY) throw new Refusal(503, 'not-set-up');
    const [first, second, third, ...rest] = new URL(request.url).pathname.replace(/^\/api\/themes\/?/, '').split('/').filter(Boolean);
    const is = (method, ...present) => request.method === method && !rest.length && [first, second, third].filter(Boolean).length === present.length;

    if (first === 'review') {
        await requireKey(request, env.REVIEW_KEY);
        if (is('GET', first)) return waiting(env);
        if (is('GET', first, second, third)) return file(env, await row(env, second), third);
        if (is('POST', first, second)) return decide(request, env, second);
    } else if (first === 'publish') {
        await requireKey(request, env.PUBLISH_KEY);
        if (is('GET', first, second)) return forWorkflow(env, second);
        if (is('GET', first, second, third)) return file(env, await row(env, second), third);
        if (is('POST', first, second)) return published(request, env, second);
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
