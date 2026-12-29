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
    themes: 1900,                      // the app reads at most 2000 (MAX_THEMES) and 8 MB of list (MAX_INDEX_BYTES)
    listBytes: 6 * 1024 * 1024,
    json: 64 * 1024,
    source: 200,
    note: 300,
    retry: 1100,                       // milliseconds until KV takes the same name again
};
/** Pictures nobody decided about go away by themselves; so does the row, later. */
const KEEP_FILES = 60 * DAY;
const KEEP_ROWS = 180 * DAY;
/** So long the reviewer can put back what was taken down. */
const KEEP_TAKEN = 30 * DAY;
/** The app is done with an upload after 24 minutes at the latest; a picture is written, or given up, within one. */
const KEEP_UPLOADS = DAY / 24;
const CLAIM = 60 * 1000;
/** Publishing takes seconds. If it was cut off, its public copies go after this. */
const HOLD = 10 * CLAIM;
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

/** The decision stands in the database already; tidying up after it must not turn the answer into a failure. */
const quietly = (work) => work.catch(error => console.error(error));

/** The private pictures. One that stays by mistake is seen by nobody and expires. */
const dropFiles = (env, id, files) => quietly(Promise.all(Object.keys(files).map(kind => env.FILES.delete(`${id}/${kind}`))));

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

/**
 * The id a new theme gets in the list, and what its name is compared by: the same name gives the same one. A name with
 * letters that a slug cannot show ("夜 Night") gets a piece of its hash too, or "星 Night" would replace it.
 */
async function idOf(name) {
    const slug = packages.slugOf(name);
    const isWhole = !/[^a-z0-9]/.test(name.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd').toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''));
    if (slug && isWhole) return slug;
    return `${slug.slice(0, 29).replace(/-+$/, '') || 'theme'}-${(await sha256(name)).slice(0, 10)}`;
}

/**
 * The id a theme that is sent goes by: that of the sender's theme it updates, which it says itself or which has
 * this name, and otherwise one made from the name. A renamed theme keeps its id, so whoever has it gets the
 * update. No two themes have one name, and the name a theme started with stays its own.
 */
async function idFor(env, sender, name, updates) {
    const nameId = await idOf(name);
    const { results: near } = await env.DB.prepare(`SELECT themes.id, sender, COALESCE(name_id, themes.id) AS name_id FROM themes
        LEFT JOIN names ON names.theme_id = themes.id WHERE themes.id = ? OR ? IN (themes.id, name_id)`).bind(updates, nameId).all();
    const own = near.filter(one => one.sender === sender);
    let old = own.find(one => one.id === updates);
    // Its first version may still wait.
    const isWaiting = !old && !near.some(one => one.id === updates)
        && await env.DB.prepare("SELECT 1 FROM sent WHERE theme_id = ? AND sender = ? AND state IN ('uploading', 'waiting')").bind(updates, sender).first();
    if (!isWaiting) old ||= own.find(one => one.name_id === nameId);
    const themeId = old?.id || (isWaiting ? updates : nameId);
    if (near.some(one => one !== old && [one.id, one.name_id].includes(nameId))) throw new Refusal(409, 'taken');
    return { themeId, isNew: !old };
}

async function submit(request, env) {
    const sender = await senderOf(request);
    const body = await readJson(request);
    const { theme, problems } = gate.checkTheme(body.theme);
    if (problems.length) throw new Refusal(422, 'problems', { problems: problems.slice(0, 20) });
    const files = gate.readListed(theme, body.files);
    if (!files) throw new Refusal(422, 'problems', { problems: ['the pictures do not fit the theme'] });

    const { themeId, isNew } = await idFor(env, sender, theme.name, typeof body.updates === 'string' ? body.updates : '');

    const now = Date.now();
    const day = new Date(now).toISOString().slice(0, 10);
    // The secret in it keeps the few possible addresses from being tried out against the table.
    const who = (await sha256(`${env.REVIEW_KEY}|${day}|${networkOf(request)}`)).slice(0, 32);
    await sweep(env);
    const bytes = Object.values(files).reduce((sum, file) => sum + file.bytes, 0);
    const { results: [{ held, themes, listBytes }] } = (await env.DB.batch([
        env.DB.prepare("DELETE FROM sent WHERE state = 'uploading' AND at < ?").bind(now - KEEP_UPLOADS),
        // The row of a theme that is still listed stays: the sender is told there if it is taken down.
        env.DB.prepare(`DELETE FROM sent WHERE at < ? AND NOT (state = 'published'
            AND EXISTS (SELECT 1 FROM themes WHERE themes.id = sent.theme_id AND themes.sender = sent.sender))`).bind(now - KEEP_ROWS),
        env.DB.prepare("UPDATE sent SET state = 'refused', note = 'Nobody could look at it in time. Please send it again.' WHERE state = 'waiting' AND at < ?").bind(now - KEEP_FILES),
        env.DB.prepare('DELETE FROM counts WHERE day <> ?').bind(day),
        env.DB.prepare('DELETE FROM taken WHERE at < ?').bind(now - KEEP_TAKEN),
        env.DB.prepare(`SELECT COUNT(*) AS themes, COALESCE(SUM(LENGTH(CAST(theme AS BLOB)) + LENGTH(CAST(images AS BLOB))), 0) AS listBytes,
            COALESCE(SUM(bytes), 0) + (SELECT COALESCE(SUM(bytes), 0) FROM sent WHERE state IN ('uploading', 'waiting'))
            + (SELECT COALESCE(SUM(bytes), 0) FROM taken) AS held FROM themes`),
    ])).at(-1);
    if (held + bytes > LIMITS.storedBytes || listBytes > LIMITS.listBytes || (isNew && themes >= LIMITS.themes)) throw new Refusal(503, 'full');
    // Counted last: a try that was turned away for want of room is not one of the person's.
    if (await count(env, day, who) > LIMITS.perPerson) throw new Refusal(429, 'too-many');
    if (await count(env, day, 'all') > LIMITS.perDay) throw new Refusal(503, 'full');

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
    if (sent.files[kind].here) {
        // All here and still uploading: the last step of it failed, and this is the next try.
        const isStuck = sent.state === 'uploading' && Object.values(sent.files).every(file => file.here);
        return json({ state: isStuck ? await arrived(env, id, sent.theme_id, sender) : sent.state });
    }
    if (sent.state !== 'uploading') throw new Refusal(409, 'closed');
    const bytes = await readBody(request, sent.files[kind].bytes);
    if (bytes.length !== sent.files[kind].bytes || await sha256(bytes) !== sent.files[kind].sha256) throw new Refusal(400, 'damaged');
    try { gate.checkPicture(bytes, kind, sent.theme); } catch (error) { throw new Refusal(422, 'problems', { problems: [`images.${kind}: ${error.message}`] }); }
    // One request at a time writes it: KV takes 1000 writes a day, and the same picture could be sent a
    // thousand times at once. `kind` is one of KINDS here.
    const claim = await env.DB.prepare(`UPDATE sent SET files = json_set(files, '$.${kind}.claimed', ?) WHERE id = ? AND state = 'uploading'
        AND json_extract(files, '$.${kind}.here') IS NULL AND COALESCE(json_extract(files, '$.${kind}.claimed'), 0) < ? RETURNING id`)
        .bind(Date.now(), id, Date.now() - CLAIM).first();
    if (!claim) return json({ state: await openState(env, id) });
    let now;
    try {
        await env.FILES.put(`${id}/${kind}`, bytes, { expirationTtl: KEEP_FILES / 1000 });
        // In one statement: two pictures may arrive at the same time.
        now = await env.DB.prepare(`UPDATE sent SET files = json_set(files, '$.${kind}.here', 1) WHERE id = ? AND state = 'uploading' RETURNING files`).bind(id).first();
    } catch (error) {
        await quietly(env.DB.prepare(`UPDATE sent SET files = json_remove(files, '$.${kind}.claimed') WHERE id = ?`).bind(id).run());
        throw error;
    }
    if (!now) {
        // A newer version took its place meanwhile, or the sender took it back.
        const state = await openState(env, id).catch(() => 'closed');
        if (state !== 'waiting') await dropFiles(env, id, { [kind]: 1 });
        if (state === 'closed') throw new Refusal(409, 'closed');
        return json({ state });
    }
    const isWhole = Object.values(JSON.parse(now.files)).every(file => file.here);
    return json({ state: isWhole ? await arrived(env, id, sent.theme_id, sender) : 'uploading' });
}

/** The state of a theme that is still on its way or published; one that was decided otherwise is closed. */
async function openState(env, id) {
    const { state } = await env.DB.prepare('SELECT state FROM sent WHERE id = ?').bind(id).first() || {};
    if (!['waiting', 'published'].includes(state)) throw new Refusal(409, 'closed');
    return state;
}

/** All of it is here: it is published, or waits in place of an earlier version that still does. The state it has then. */
async function arrived(env, id, themeId, sender) {
    // Earlier ones only: of two that finish at the same moment, each would take the place of the other.
    const { results } = await env.DB.prepare(`SELECT id, files FROM sent WHERE theme_id = ? AND sender = ? AND state IN ('uploading', 'waiting')
        AND rowid < (SELECT rowid FROM sent WHERE id = ?)`).bind(themeId, sender, id).all();
    await env.DB.batch([
        ...results.map(old => env.DB.prepare("UPDATE sent SET state = 'replaced', at = ? WHERE id = ? AND state IN ('uploading', 'waiting')").bind(Date.now(), old.id)),
        env.DB.prepare("UPDATE sent SET state = 'waiting', at = ? WHERE id = ? AND state = 'uploading'").bind(Date.now(), id),
    ]);
    for (const old of results) await dropFiles(env, old.id, JSON.parse(old.files));
    if (await env.DB.prepare('SELECT 1 FROM watched WHERE sender = ?').bind(sender).first()) return openState(env, id);
    const sent = await row(env, id);
    try {
        await publish(env, sent, true);
        return 'published';
    } catch (error) {
        if (!(error instanceof Refusal)) console.error(error);
        // Somebody else was quicker with this name.
        const taken = await env.DB.prepare(`UPDATE sent SET state = 'replaced' WHERE id = ? AND state = 'waiting' AND ${IS_TAKEN} RETURNING id`)
            .bind(id, await idOf(sent.theme.name)).first();
        if (!taken) return openState(env, id);   // the reviewer can still publish one that waits
        await dropFiles(env, id, sent.files);
        throw new Refusal(409, 'taken');
    }
}

/**
 * The published themes of one sender, which the app marks, and those that were taken down or refused, which it
 * tells the person. `at` sets one that was taken down twice apart. One that is in the list again is no news.
 */
async function ownList(request, env) {
    const sender = await senderOf(request);
    const [{ results: own }, { results: down }] = await env.DB.batch([
        env.DB.prepare('SELECT id FROM themes WHERE sender = ?').bind(sender),
        // The last decision about each; all versions of a theme that is taken down have the same time.
        env.DB.prepare(`SELECT id, state, theme, note, at FROM sent WHERE sender = ?1 AND state IN ('taken-down', 'refused')
            AND theme_id NOT IN (SELECT id FROM themes WHERE sender = ?1)
            AND NOT EXISTS (SELECT 1 FROM sent AS other WHERE other.sender = ?1 AND other.theme_id = sent.theme_id
                AND other.state IN ('taken-down', 'refused') AND (other.at, other.rowid) > (sent.at, sent.rowid)) ORDER BY at DESC`).bind(sender),
    ]);
    return json({ ids: own.map(({ id }) => id), down: down.map(({ id, state, theme, note, at }) => ({ id, state, name: JSON.parse(theme).name, note, at })) });
}

/** The sender takes a theme back, also a version that still waits. Whoever installed it keeps their copy. */
async function takeBack(request, env, themeId) {
    const sender = await senderOf(request);
    const { results: open } = await env.DB.prepare("SELECT id, files FROM sent WHERE theme_id = ? AND sender = ? AND state IN ('uploading', 'waiting')")
        .bind(themeId, sender).all();
    const { results: [gone] } = (await env.DB.batch([
        env.DB.prepare("UPDATE sent SET state = 'removed', at = ? WHERE theme_id = ? AND sender = ? AND state IN ('uploading', 'waiting', 'published')").bind(Date.now(), themeId, sender),
        env.DB.prepare(`${DROP} WHERE themes.id = ? AND themes.sender = ?`).bind(Date.now(), themeId, sender),
        env.DB.prepare('DELETE FROM themes WHERE id = ? AND sender = ? RETURNING id').bind(themeId, sender),
    ])).at(-1);
    if (!gone && !open.length) throw new Refusal(404, 'not-found');
    for (const old of open) await dropFiles(env, old.id, JSON.parse(old.files));
    await sweep(env);
    return json({});
}

async function status(request, env, id) {
    const sender = await senderOf(request);
    const { sender: owner, state, note } = await row(env, id);
    if (owner !== sender) throw new Refusal(404, 'not-found');
    return json({ state, note });
}

// ---------------------------------------------------------------- the published themes
/**
 * The list every app reads. The rows are JSON already; taking them apart would cost time for each reader.
 * `down`: what was taken down and is not back, for the apps that have it; why is only for its sender (ownList()).
 */
async function list(request, env) {
    const [{ results }, { results: down }] = await env.DB.batch([
        env.DB.prepare('SELECT id, rev, added, theme, images FROM themes ORDER BY added DESC, id'),
        env.DB.prepare(`SELECT theme_id AS id, MAX(at) AS at FROM (SELECT theme_id, at FROM sent WHERE state = 'taken-down' UNION ALL SELECT theme_id, at FROM taken)
            WHERE theme_id NOT IN (SELECT id FROM themes) GROUP BY theme_id ORDER BY at DESC, id LIMIT 1000`),
    ]);
    const tag = await sha256(JSON.stringify([results.map(({ id, rev }) => id + rev), down]));
    const headers = { ...HEADERS, 'cache-control': 'no-cache', etag: `"${tag}"`, 'content-type': 'application/json; charset=utf-8' };
    if (request.headers.get('if-none-match')?.includes(tag)) return new Response(null, { status: 304, headers });
    const themes = results.map(({ id, rev, added, theme, images }) => `{"id":"${id}","rev":"${rev}","added":"${added}","theme":${theme},"images":${images}}`);
    return new Response(`{"format":"${packages.INDEX_FORMAT}","formatVersion":${packages.FORMAT_VERSION},"themes":[${themes.join()}],"down":${JSON.stringify(down)}}`, { headers });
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
const publicName = (theme, kind, hash) => `${hash}.${extOf(theme, kind)}`;

/**
 * Note the public pictures of themes for deletion: in the batch that removes or changes the row, because
 * nothing else says which they were. Needs the time and a condition on `themes`. The ending is extOf() in SQL.
 */
const DROP = `INSERT OR REPLACE INTO dropped (name, hold, until)
    SELECT json_extract(picture.value, '$.sha256') || CASE json_extract(themes.theme, '$.colors.' || picture.key)
        WHEN '${packages.VIDEO.file}' THEN '.webm' ELSE '.webp' END, '', ? FROM themes, json_each(themes.images) AS picture`;

/** Delete the public pictures whose time has come. What fails is still noted, and tried again next time. */
async function sweep(env) {
    await quietly((async () => {
        const now = Date.now();
        const { results } = await env.DB.prepare('SELECT name FROM dropped WHERE until <= ? GROUP BY name ORDER BY MAX(until) DESC LIMIT 20').bind(now).all();
        for (const { name } of results) {
            // Claimed and checked in one step. publish() notes a picture before it copies it and gives up on
            // a claimed one, so a picture never goes while a theme with it is being published.
            const [{ results: [claimed] }] = await env.DB.batch([
                env.DB.prepare(`UPDATE dropped SET going = 1 WHERE name = ?1 AND until <= ?2
                    AND NOT EXISTS (SELECT 1 FROM dropped AS other WHERE other.name = ?1 AND other.until > ?2)
                    AND NOT EXISTS (SELECT 1 FROM themes WHERE instr(images, ?3)) RETURNING name`).bind(name, now, name.split('.')[0]),
                env.DB.prepare('DELETE FROM dropped WHERE name = ? AND until <= ? AND going = 0').bind(name, now),
            ]);
            if (!claimed) continue;
            await env.FILES.delete(`files/${name}`);
            await env.DB.prepare('DELETE FROM dropped WHERE name = ? AND going = 1').bind(name).run();
        }
    })());
}

// ---------------------------------------------------------------- the reviewer
/** One that was taken down and can still be put back, in the shape of a row of `sent`. */
async function takenRow(env, id) {
    const found = await env.DB.prepare('SELECT * FROM taken WHERE id = ? AND at >= ?').bind(id, Date.now() - KEEP_TAKEN).first();
    if (!found) throw new Refusal(404, 'not-found');
    return { ...found, theme: JSON.parse(found.theme), files: JSON.parse(found.images) };
}

async function file(env, sent, kind) {
    if (!KINDS.includes(kind) || !sent.files[kind]) throw new Refusal(404, 'not-found');
    const bytes = await env.FILES.get(`${sent.id}/${kind}`, { type: 'arrayBuffer' });
    if (!bytes) throw new Refusal(410, 'gone');
    return picture(bytes, TYPES[extOf(sent.theme, kind)]);
}

/** What waits, what was taken down lately, and of the published ones what the list of the apps does not say. */
async function overview(env) {
    const { results: published } = await env.DB.prepare('SELECT id, changed, source FROM themes').all();
    const { results } = await env.DB.prepare(`SELECT sent.*, themes.id IS NOT NULL AS is_update FROM sent
        LEFT JOIN themes ON themes.id = sent.theme_id WHERE state = 'waiting' ORDER BY at LIMIT 50`).all();
    const { results: taken } = await env.DB.prepare('SELECT * FROM taken WHERE at >= ? ORDER BY at DESC LIMIT 50').bind(Date.now() - KEEP_TAKEN).all();
    return json({
        published,
        taken: taken.map(({ id, at, note, theme_id: themeId, rev, changed, theme, images, source }) => ({ id: themeId, rev, changed, source, theme: JSON.parse(theme), images: JSON.parse(images), taken: { id, note, until: at + KEEP_TAKEN } })),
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
    const [{ results: [refused] }] = await env.DB.batch([
        env.DB.prepare("UPDATE sent SET state = 'refused', at = ?, note = ? WHERE id = ? AND state = 'waiting' RETURNING id").bind(Date.now(), reasonIn(body), id),
        // From now on the themes of this sender wait for the reviewer: sending one again must not undo the decision.
        env.DB.prepare("INSERT OR IGNORE INTO watched (sender) SELECT sender FROM sent WHERE id = ? AND state = 'refused'").bind(id),
    ]);
    if (!refused) throw new Refusal(409, 'closed');
    await dropFiles(env, id, sent.files);
    await sweep(env);
    return json({ state: 'refused' });
}

/**
 * From here on every app shows it.
 * @param {boolean} [isUnseen] nobody looked at it: only if its sender is not watched at that very moment
 */
async function publish(env, sent, isUnseen = false) {
    if (sent.state !== 'waiting') throw new Refusal(409, 'closed');
    if (await env.DB.prepare(`SELECT 1 FROM sent WHERE id = ? AND ${IS_TAKEN}`).bind(sent.id, await idOf(sent.theme.name)).first()) throw new Refusal(409, 'taken');
    const hold = newId();
    try {
        await copyPictures(env, sent, hold);   // first: a listed theme always has them
        await enlist(env, sent, hold, isUnseen);
    } catch (error) {
        await letGo(env, hold);
        // Often it failed because it was decided meanwhile.
        if ((await row(env, sent.id)).state !== 'waiting') throw new Refusal(409, 'closed');
        throw error;
    }
    await dropFiles(env, sent.id, sent.files);
    await sweep(env);   // those of the version before
}

/** Whether another theme has the name of the one in `table`, or started with it. Needs its idOf(). */
const isNameUsed = (table) => `EXISTS (SELECT 1 FROM themes AS other LEFT JOIN names ON names.theme_id = other.id
    WHERE other.id <> ${table}.theme_id AND ? IN (other.id, names.name_id))`;
/** Whether one that was sent cannot be published under its id or its name. Needs the idOf() of its name. */
const IS_TAKEN = `(EXISTS (SELECT 1 FROM themes WHERE themes.id = sent.theme_id AND themes.sender IS NOT sent.sender) OR ${isNameUsed('sent')})`;

/** Nothing came of publishing: what was copied for it belongs to no theme. */
async function letGo(env, hold) {
    await quietly(env.DB.prepare('UPDATE dropped SET until = ? WHERE hold = ?').bind(Date.now(), hold).run());
    await sweep(env);
}

const pause = () => new Promise(resolve => setTimeout(resolve, LIMITS.retry));

/** Make the pictures public, noted under `hold` so that they are deleted if nothing comes of it. */
async function copyPictures(env, { id, theme, files }, hold) {
    // By name: KV refuses to write one name twice in a second, and two kinds may show the same picture.
    const kinds = Object.entries(Object.fromEntries(Object.entries(files).map(([kind, { sha256: hash }]) => [`${hash}.${extOf(theme, kind)}`, kind])));
    if (!kinds.length) return;
    const going = env.DB.prepare('SELECT 1 FROM dropped WHERE going = 1 AND name IN (SELECT name FROM dropped WHERE hold = ?)').bind(hold);
    const { results: [isGoing] } = (await env.DB.batch([
        ...kinds.map(([name]) => env.DB.prepare('INSERT INTO dropped (name, hold, until) VALUES (?, ?, ?)').bind(name, hold, Date.now() + HOLD)),
        going,
    ])).at(-1);
    if (isGoing) {
        await pause();
        if (await going.first()) throw new Error('this picture is just being deleted');
    }
    // All of them end before the first failure is told: a copy still on its way would come after the cleaning up.
    const copies = await Promise.allSettled(kinds.map(async ([name, kind]) => {
        const bytes = await env.FILES.get(`${id}/${kind}`, { type: 'arrayBuffer' });
        if (!bytes) throw new Refusal(410, 'gone');
        const copy = () => env.FILES.put(`files/${name}`, bytes);
        // Another theme with this picture may be published in the same second, and KV takes one write in it.
        await copy().catch(() => pause().then(copy));
    }));
    const failed = copies.find(({ status }) => status === 'rejected');
    if (failed) throw failed.reason;
}

async function enlist(env, { id, theme_id: themeId, sender, theme, files }, hold, isUnseen) {
    const images = Object.fromEntries(Object.entries(files).map(([kind, { sha256: hash, bytes }]) => [kind, { sha256: hash, bytes }]));
    // The rev changes when anything a person would see changes: the app then offers an update.
    const rev = await sha256(JSON.stringify([theme, images]));
    const now = Date.now();
    const nameId = await idOf(theme.name);
    // Only if it still waits: another tab may have decided meanwhile, or the sender was put on the list.
    const isOpen = `sent.id = ? AND sent.state = 'waiting' AND NOT ${isNameUsed('sent')}${isUnseen ? ' AND NOT EXISTS (SELECT 1 FROM watched WHERE watched.sender = sent.sender)' : ''}`;
    const [, , { results: [done] }] = await env.DB.batch([
        env.DB.prepare(`${DROP} WHERE themes.id = ? AND themes.sender = ?`).bind(now, themeId, sender),
        env.DB.prepare(`INSERT INTO themes (id, sender, rev, added, changed, theme, images, bytes, source)
            SELECT theme_id, sender, ?, ?, ?, theme, ?, bytes, source FROM sent WHERE ${isOpen}
            ON CONFLICT (id) DO UPDATE SET rev = excluded.rev, changed = excluded.changed, theme = excluded.theme,
                images = excluded.images, bytes = excluded.bytes, source = excluded.source
            WHERE themes.sender = excluded.sender`).bind(rev, new Date(now).toISOString().slice(0, 10), now, JSON.stringify(images), id, nameId),
        env.DB.prepare(`UPDATE sent SET state = 'published', at = ? WHERE ${isOpen}
            AND EXISTS (SELECT 1 FROM themes WHERE themes.id = sent.theme_id AND themes.sender = sent.sender) RETURNING id`).bind(now, id, nameId),
        env.DB.prepare("INSERT OR REPLACE INTO names (theme_id, name_id) SELECT theme_id, ? FROM sent WHERE id = ? AND state = 'published'").bind(nameId, id),
        env.DB.prepare("DELETE FROM dropped WHERE hold = ? AND EXISTS (SELECT 1 FROM sent WHERE id = ? AND state = 'published')").bind(hold, id),
    ]);
    if (!done) throw new Refusal(409, 'closed');
}

/**
 * Whoever installed it keeps their copy. The name is free again.
 * The page says which version it showed (`rev`): another one may have come under this name meanwhile.
 * The answer has the id under which restore() finds it, or null if its pictures could not be kept.
 */
async function takeDown(request, env, themeId) {
    const body = await readJson(request);
    const note = reasonIn(body);
    const rev = typeof body.rev === 'string' ? body.rev : null;
    const isIt = 'themes.id = ? AND themes.rev = COALESCE(?, themes.rev)';
    const shown = await env.DB.prepare(`SELECT rev, theme, images FROM themes WHERE ${isIt}`).bind(themeId, rev).first();
    const refuse = async () => {
        const isOther = await env.DB.prepare('SELECT 1 FROM themes WHERE id = ?').bind(themeId).first();
        throw isOther ? new Refusal(409, 'changed') : new Refusal(404, 'not-found');
    };
    if (!shown) return refuse();
    const id = newId();
    const images = JSON.parse(shown.images);
    // That it can be put back is worth less than that it goes: without its pictures it goes all the same.
    const isKept = await keepPictures(env, id, JSON.parse(shown.theme), images);
    const now = Date.now();
    let gone;
    let taken;
    try {
        [{ results: [taken] }, , , , { results: [gone] }] = await env.DB.batch([
            env.DB.prepare(`INSERT INTO taken (id, at, note, theme_id, sender, rev, added, changed, theme, images, bytes, source)
                SELECT ?, ?, ?, id, sender, rev, added, changed, theme, images, bytes, source FROM themes WHERE id = ? AND rev = ? AND ? RETURNING id`)
                .bind(id, now, note, themeId, shown.rev, isKept ? 1 : 0),
            env.DB.prepare(`UPDATE sent SET state = 'taken-down', at = ?, note = ? WHERE theme_id = ? AND state = 'published' AND EXISTS (SELECT 1 FROM themes WHERE ${isIt})`)
                .bind(now, note, themeId, themeId, rev),
            env.DB.prepare(`INSERT OR IGNORE INTO watched (sender) SELECT sender FROM themes WHERE ${isIt} AND sender IS NOT NULL`).bind(themeId, rev),
            env.DB.prepare(`${DROP} WHERE ${isIt}`).bind(now, themeId, rev),
            env.DB.prepare(`DELETE FROM themes WHERE ${isIt} RETURNING id`).bind(themeId, rev),
        ]);
    } finally {
        if (!taken) await dropFiles(env, id, images);
    }
    if (!gone) return refuse();
    await sweep(env);
    return json({ taken: taken ? id : null, until: now + KEEP_TAKEN });
}

/** Copy the public pictures of a theme to where only the reviewer sees them. @returns {Promise<boolean>} whether all are there */
async function keepPictures(env, id, theme, images) {
    const copies = await Promise.allSettled(Object.entries(images).map(async ([kind, { sha256: hash }]) => {
        const bytes = await env.FILES.get(`files/${publicName(theme, kind, hash)}`, { type: 'arrayBuffer' });
        if (!bytes) throw new Error(`${kind} is not there`);
        await env.FILES.put(`${id}/${kind}`, bytes, { expirationTtl: KEEP_TAKEN / 1000 });
    }));
    for (const { reason } of copies) if (reason) console.error(reason);
    return copies.every(({ status }) => status === 'fulfilled');
}

/** Put a theme back as it was before it was taken down. Its sender is told nothing bad any more. */
async function restore(env, id) {
    const taken = await takenRow(env, id);
    const nameId = await idOf(taken.theme.name);
    const hold = newId();
    let back;
    try {
        await copyPictures(env, taken, hold);   // first: a listed theme always has them
        // The row that came back with the first statement, not another theme that has the name now.
        const isBack = 'EXISTS (SELECT 1 FROM taken JOIN themes ON themes.id = taken.theme_id AND themes.rev = taken.rev AND themes.changed = taken.changed WHERE taken.id = ?)';
        [, , , , , { results: [back] }] = await env.DB.batch([
            env.DB.prepare(`INSERT INTO themes (id, sender, rev, added, changed, theme, images, bytes, source)
                SELECT theme_id, sender, rev, added, changed, theme, images, bytes, source FROM taken WHERE id = ? AND NOT ${isNameUsed('taken')}
                ON CONFLICT (id) DO NOTHING`).bind(id, nameId),
            env.DB.prepare(`INSERT OR REPLACE INTO names (theme_id, name_id) SELECT theme_id, ? FROM taken WHERE id = ? AND ${isBack}`).bind(nameId, id, id),
            env.DB.prepare(`UPDATE sent SET state = 'published', note = '' WHERE theme_id = ? AND state = 'taken-down' AND at = ? AND ${isBack}`).bind(taken.theme_id, taken.at, id),
            // Watched because of this one only: then its sender is free again.
            env.DB.prepare(`DELETE FROM watched WHERE sender = ? AND ${isBack}
                AND NOT EXISTS (SELECT 1 FROM sent WHERE sent.sender = watched.sender AND state IN ('taken-down', 'refused'))`).bind(taken.sender, id),
            env.DB.prepare(`DELETE FROM dropped WHERE hold = ? AND ${isBack}`).bind(hold, id),
            env.DB.prepare(`DELETE FROM taken WHERE id = ? AND ${isBack} RETURNING id`).bind(id, id),
        ]);
        if (!back) {
            await takenRow(env, id);   // another tab was quicker
            throw new Refusal(409, 'name-used');
        }
    } catch (error) {
        await letGo(env, hold);
        throw error;
    }
    await dropFiles(env, id, taken.files);
    await sweep(env);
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
        if (is('POST', first, second, third) && second === 'taken') { await readJson(request); return restore(env, third); }
        if (is('GET', first, second, third)) return file(env, await row(env, second).catch(() => takenRow(env, second)), third);
        if (is('POST', first, second)) return decide(request, env, second);
    } else {
        if (is('POST')) return submit(request, env);
        if (is('GET', first) && first === 'mine') return ownList(request, env);
        if (is('DELETE', first, second) && first === 'mine') return takeBack(request, env, second);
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
