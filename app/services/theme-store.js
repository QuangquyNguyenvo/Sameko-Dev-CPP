'use strict';

/**
 * Community themes: the list of published ones, their pictures, and the themes people share, sent in or
 * saved as a file. The server is theme-server/.
 *
 * Anybody can get a theme into that list. Nothing here trusts it: whatever arrives, or
 * comes back from the disk, goes through the gate (app/shared/theme-package.js), and a picture must
 * have the sha256 the list gives. So even a server in the wrong hands can only offer colours,
 * pictures and a silent video.
 *
 * Nothing is requested until the person opens the community page, and nothing is sent until they
 * press Share.
 */

const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { app, net } = require('electron');
const { THEME_STORE } = require('../shared/constants');
const { saveAsset } = require('../shared/theme-assets');
const packages = require('../shared/theme-package');

/** A download is given up when nothing arrives for this long. */
const STALL_MS = 15000;
/** Sending one picture may take this long: 8 MB over a slow line. */
const SEND_MS = 4 * 60 * 1000;

/** The list as last read: theme id -> entry. */
let entries = new Map();
let listing = null;
let gate = null;

function packageGate() {
    if (gate) return gate;
    const src = path.join(__dirname, '..', '..', 'src');
    const { definitions, tags } = require(path.join(src, 'renderer', 'ui', 'theme-tokens.js'));
    const bundled = fs.readdirSync(path.join(src, 'assets', 'backgrounds'))
        .filter(name => path.extname(name)).map(name => 'assets/backgrounds/' + name);
    gate = packages.createThemePackage({ definitions, tags: Object.keys(tags), bundled });
    return gate;
}

/** A development build may use another server, for trying things out. */
const serverUrl = (address = THEME_STORE.SERVER) => (!app.isPackaged && process.env.SAMEKO_THEME_SERVER) || address;
const cacheDir = () => path.join(app.getPath('userData'), 'theme-store');
const listFile = () => path.join(cacheDir(), 'index.json');
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

async function download(name, maxBytes) {
    const stop = new AbortController();
    let timer;
    const wait = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(), STALL_MS); };
    wait();
    try {
        // no-cache asks the server whether the copy Chromium kept is still the current one.
        const response = await net.fetch(`${serverUrl()}/${name}`, { signal: stop.signal, credentials: 'omit', cache: 'no-cache' });
        if (response.status !== 200 || !response.body) throw new Error(`${name}: HTTP ${response.status}`);
        const parts = [];
        let size = 0;
        for await (const part of response.body) {
            size += part.length;
            if (size > maxBytes) throw new Error(`${name}: too large`);
            parts.push(part);
            wait();
        }
        return Buffer.concat(parts);
    } finally {
        clearTimeout(timer);
        stop.abort();   // stops the rest of a download that was given up
    }
}

/** Written beside and moved into place, so a crash never leaves half a file under the real name. */
async function writeCache(file, bytes) {
    await fsp.mkdir(cacheDir(), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    await fsp.writeFile(temp, bytes);
    await fsp.rename(temp, file);
}

/**
 * The published themes, newest list first; without a connection, the ones from last time.
 * `down`: the ids of those that were taken down, and when.
 * @returns {Promise<{themes?: object[], down?: {id: string, at: number}[], offline?: boolean, error?: 'offline'|'newer'}>}
 */
function list() {
    listing ||= readList().finally(() => { listing = null; });
    return listing;
}

async function readList() {
    let offline = false;
    let found = null;
    try {
        const text = await download('index.json', packages.MAX_INDEX_BYTES);
        found = packageGate().readIndex(text);
        await writeCache(listFile(), text).catch(error => console.warn('[ThemeStore] Cannot keep the list:', error.message));
    } catch (error) {
        if (error.code === 'newer') return { error: 'newer' };
        console.warn('[ThemeStore] Cannot read the list:', error.message);
        offline = true;
        try { found = packageGate().readIndex(await fsp.readFile(listFile())); } catch (_) { return { error: 'offline' }; }
    }
    if (found.dropped) console.warn(`[ThemeStore] ${found.dropped} theme(s) did not pass the check and are not shown`);
    entries = new Map(found.themes.map(entry => [entry.id, entry]));
    if (!offline) sweepThumbs().catch(() => { });
    return {
        offline,
        down: found.down,
        themes: found.themes.map(({ id, rev, added, theme, images }) => ({ id, rev, added, theme, thumb: !!images.thumb })),
    };
}

/** Small pictures of themes that left the list, or were replaced. */
async function sweepThumbs() {
    const used = new Set([...entries.values()].map(entry => entry.images.thumb && entry.images.thumb.sha256 + '.webp'));
    for (const name of await fsp.readdir(cacheDir())) {
        if (name.endsWith('.webp') && !used.has(name)) await fsp.rm(path.join(cacheDir(), name), { force: true });
    }
}

/** The entry of a listed theme. An id is only ever looked up, never put in a path or an address. */
function entryOf(id) {
    const entry = entries.get(id);
    if (!entry) throw Object.assign(new Error('not in the list'), { code: 'gone' });
    return entry;
}

function verify(bytes, kind, entry) {
    const expected = entry.images[kind];
    if (bytes.length !== expected.bytes || sha256(bytes) !== expected.sha256) throw new Error('the picture is not the listed one');
    packages.checkPicture(bytes, kind, entry.theme);
    return bytes;
}

async function picture(entry, kind) {
    const expected = entry.images[kind];
    const ext = path.extname(packages.fileOf(entry.theme, kind));
    return verify(await download(`files/${expected.sha256}${ext}`, expected.bytes), kind, entry);
}

/** The small picture of a listed theme as a data: URL. */
async function thumb(id) {
    const entry = entryOf(id);
    const expected = entry.images.thumb;
    if (!expected) throw new Error('no picture');
    const file = path.join(cacheDir(), expected.sha256 + '.webp');
    let bytes;
    try {
        bytes = verify(await fsp.readFile(file), 'thumb', entry);
    } catch (_) {
        bytes = await picture(entry, 'thumb');
        await writeCache(file, bytes).catch(() => { });
    }
    return 'data:image/webp;base64,' + bytes.toString('base64');
}

/** The theme with its pictures saved on this computer. */
async function withAssets(theme, pictures) {
    const colors = { ...theme.colors };
    for (const kind of packages.BACKGROUNDS) {
        if (pictures[kind]) colors[kind] = await saveAsset(pictures[kind], path.extname(packages.fileOf(theme, kind)).slice(1));
    }
    return { ...theme, colors };
}

/** Download a listed theme, ready to be added to the person's own. */
async function install(id) {
    const entry = entryOf(id);
    const pictures = {};
    for (const kind of packages.BACKGROUNDS) if (entry.images[kind]) pictures[kind] = await picture(entry, kind);
    return { rev: entry.rev, theme: await withAssets(entry.theme, pictures) };
}

/**
 * Read a shared theme file.
 * @param {string} text
 * @returns {Promise<{theme?: object, problems: string[]}>}
 */
async function openPackage(text) {
    const { theme, images, problems } = packageGate().readPackage(String(text));
    return problems.length ? { problems } : { theme: await withAssets(theme, images), problems };
}

/** What the Share dialog made, as files: a picture comes as WebP, a video as its frames (packages.writeVideo). */
function filesOf(images) {
    return Object.fromEntries(Object.entries(images || {}).map(([kind, made]) => [kind,
        made.frames ? Buffer.from(packages.writeVideo(made).buffer) : packages.plainWebp(Buffer.from(made))]));
}

/**
 * The text of a shared theme file and the name to save it under.
 * @param {object} theme
 * @param {Object<string, Uint8Array|object>} images
 */
function makePackage(theme, images) {
    const text = packageGate().writePackage(theme, filesOf(images));
    return { text, fileName: `${packages.slugOf(theme.name) || 'theme'}.sameko-theme.json` };
}

/**
 * The key that says a theme was sent from this computer: only it can send a new version or ask what
 * became of one. It is random and says nothing about the person.
 */
async function senderKey({ make = false } = {}) {
    const file = path.join(app.getPath('userData'), 'state', 'theme-sender.json');
    try {
        const { key } = JSON.parse(await fsp.readFile(file, 'utf8'));
        if (/^[0-9a-f]{64}$/.test(key)) return key;
    } catch (error) {
        // One that is there but cannot be read now must not be replaced: the themes would be lost to the person.
        if (error.code && error.code !== 'ENOENT') throw error;
    }
    if (!make) return null;
    const key = crypto.randomBytes(32).toString('hex');
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, JSON.stringify({ key }), { mode: 0o600 });
    return key;
}

const REASONS = ['problems', 'taken', 'too-many', 'full'];

/** Ask the server; its refusal becomes an Error with a `reason` the Share dialog has words for. */
async function ask(address, key, { method = 'GET', type, body, server } = {}) {
    const response = await net.fetch(serverUrl(server) + address, {
        method, body, credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(SEND_MS),
        headers: { 'x-sender-key': key, ...(type ? { 'content-type': type } : {}) },
    }).catch(error => { throw Object.assign(error, { reason: 'offline' }); });
    const told = await response.json().catch(() => ({}));
    if (response.ok) return told;
    const problems = (Array.isArray(told.problems) ? told.problems : []).filter(problem => typeof problem === 'string');
    throw Object.assign(new Error(`the server answered ${response.status} ${told.reason || ''}`),
        { status: response.status, reason: REASONS.includes(told.reason) ? told.reason : 'offline', problems });
}

/**
 * Send a theme in. Its state is 'published', or 'waiting' when somebody has to look at it first.
 * @param {object} theme
 * @param {Object<string, Uint8Array|object>} images
 * @param {string} source where the picture is from
 * @param {string} [updates] the listed theme of the person that this is a new version of, whatever its name is now
 * @returns {Promise<{id: string, themeId: string, state: string}>} the id is for sent(), themeId the one in the list
 */
async function send(theme, images, source, updates) {
    const pictures = filesOf(images);
    const { theme: checked, problems } = packageGate().checkTheme(theme);
    if (problems.length) throw Object.assign(new Error('the theme cannot be shared'), { reason: 'problems', problems });
    for (const [kind, bytes] of Object.entries(pictures)) packages.checkPicture(bytes, kind, checked);
    const files = Object.fromEntries(Object.entries(pictures).map(([kind, bytes]) => [kind, { sha256: sha256(bytes), bytes: bytes.length }]));

    const key = await senderKey({ make: true });
    let { id, themeId, state } = await ask('', key, { method: 'POST', type: 'application/json', body: JSON.stringify({ theme: checked, files, source: String(source || ''), ...(packages.isId(updates) ? { updates } : {}) }) });
    if (!isSentId(id) || !packages.isId(themeId)) throw Object.assign(new Error('not an answer of the server'), { reason: 'offline' });
    for (const [kind, bytes] of Object.entries(pictures)) {
        const put = (server) => ask(`/${id}/${kind}`, key, { method: 'PUT', type: 'application/octet-stream', body: bytes, server });
        // Starting over would count as another theme, so a line that broke once is tried again, at the
        // usual address: a network may block the fast one.
        ({ state } = await put(THEME_STORE.UPLOADS).catch(error => { if (error.status) throw error; return put(); }));
    }
    return { id, themeId, state: String(state) };
}

const isSentId = (id) => typeof id === 'string' && /^[0-9a-f]{32}$/.test(id);

/** What became of a theme that was sent: {state, note}. */
async function sent(id) {
    const key = await senderKey();
    if (!key || !isSentId(id)) throw new Error('nothing was sent');
    const { state, note } = await ask(`/${id}`, key);
    return { state: String(state), note: String(note || '') };
}

/**
 * The themes that came from this computer: the ids of the published ones, and those that were taken down or refused.
 * Who never sent one asks nothing.
 * @returns {Promise<{ids: string[], down: {id: string, at: number, state: string, name: string, note: string}[]}>}
 */
async function mine() {
    const key = await senderKey();
    if (!key) return { ids: [], down: [] };
    const { ids, down } = await ask('/mine', key);
    return {
        ids: (Array.isArray(ids) ? ids : []).filter(packages.isId),
        down: (Array.isArray(down) ? down : []).filter(one => isSentId(one?.id))
            .map(({ id, at, state, name, note }) => ({ id, at: Number(at) || 0, state: String(state), name: String(name || ''), note: String(note || '') })),
    };
}

/** Take a theme that was sent from this computer out of the list. One that is gone already is no failure. */
async function takeBack(id) {
    const key = await senderKey();
    if (!key || !packages.isId(id)) throw new Error('nothing was sent');
    await ask(`/mine/${id}`, key, { method: 'DELETE' }).catch(error => { if (error.status !== 404) throw error; });
}

/** The form for reporting a theme. */
function pageUrl(page, id) {
    if (page !== 'report' || !packages.isId(id)) return null;
    return THEME_STORE.REPORT + id;
}

module.exports = { list, thumb, install, openPackage, makePackage, send, sent, mine, takeBack, pageUrl };
