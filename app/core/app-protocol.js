/**
 * Sameko Dev C++ IDE - app:// protocol for the main window.
 *
 * Chromium keeps a V8 code cache only for http(s) and for custom schemes
 * registered with `codeCache: true`. From file:// the page recompiled all of
 * its JavaScript (Monaco plus the app, ~2.5 MB) on every launch.
 *
 *   app://app/<path>               a file inside the app root (page, scripts, styles)
 *   app://app/@local?u=<file URL>  a picture, video, audio or subtitle file
 *   app://app/@local?p=<path>      a local disk path: theme backgrounds, Markdown
 *                                  media. Network paths (\\server\share, //server)
 *                                  are refused: Windows would send the user's NTLM
 *                                  hash to that server. A page that is not file:// may not load
 *                                  file:// URLs; the renderer rewrites them with
 *                                  localUrl() (src/renderer/boot.js). The path rides
 *                                  in the query so URL normalisation cannot change
 *                                  it; Node resolves it. Same origin as the page, so
 *                                  a canvas can read the image (appearance.js blur).
 *                                  A path ending in theme-assets/<sha1>.<ext> is looked up
 *                                  in the current data folder first.
 *   app://app/@asset/<sha1>.<ext>  a theme background in userData/theme-assets
 *                                  (app/shared/theme-assets.js)
 * @module app/core/app-protocol
 */

'use strict';

const path = require('path');
const fsp = require('fs').promises;
const { pathToFileURL, fileURLToPath } = require('url');
const { normalizeLocalMediaPath, resolveLocalMedia } = require('../shared/local-media');

const SCHEME = 'app';
const APP_HOST = 'app';
const ASSET_PREFIX = '/@asset/';
const MEDIA_EXT = new Set([
    // images
    '.png', '.apng', '.jpg', '.jpeg', '.jpe', '.jfif', '.pjpeg', '.pjp', '.gif', '.webp', '.bmp', '.svg', '.ico', '.cur', '.avif',
    // video
    '.mp4', '.m4v', '.webm', '.ogv', '.mov',
    // audio
    '.mp3', '.wav', '.ogg', '.oga', '.opus', '.flac', '.m4a', '.aac', '.weba',
    // subtitles (<track>)
    '.vtt',
]);

/**
 * The file a @local request names, or null.
 * @param {URLSearchParams} q
 * @returns {string|null}
 */
function localFile(q) {
    let file = null;
    try {
        if (q.has('u')) {
            const u = new URL(q.get('u'));
            // A file URL with a host names a network share.
            if (u.hostname && u.hostname.toLowerCase() !== 'localhost') return null;
            file = fileURLToPath(u);
        }
        else if (q.has('p')) file = q.get('p');
    } catch (_) { return null; }
    const local = normalizeLocalMediaPath(file);
    return local && MEDIA_EXT.has(path.extname(local).toLowerCase()) ? local : null;
}

/**
 * The file that answers a @local or @asset request, or null.
 * @param {URL} url
 * @returns {Promise<string|null>}
 */
async function mediaFile(url) {
    const assets = require('../shared/theme-assets');
    const requested = url.pathname === '/@local' ? localFile(url.searchParams) : null;
    const name = requested ? assets.assetNameOf(requested)
        : url.pathname.startsWith(ASSET_PREFIX) ? assets.assetName(url.pathname.slice(ASSET_PREFIX.length)) : null;
    const media = (name && await assets.resolveThemeAsset(name))
        || (requested && await resolveLocalMedia(requested));
    return media && MEDIA_EXT.has(path.extname(media.file).toLowerCase()) ? media.file : null;
}

/**
 * file:// URL for net.fetch (localFile returns only local paths).
 * @param {string} file - from mediaFile, a local path, or inside the app root
 * @returns {string}
 */
function fetchUrl(file) {
    return pathToFileURL(file).href;
}

/** Must run before app 'ready'. */
function registerScheme() {
    const { protocol } = require('electron');
    protocol.registerSchemesAsPrivileged([{
        scheme: SCHEME,
        privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true, stream: true },
    }]);
}

const notFound = () => new Response(null, { status: 404 });

// The page is some 130 small files, and each net.fetch() crosses to Chromium's file loader and back
// as a stream. These types are read here instead, with the headers net.fetch() gives them. Media
// stays with net.fetch(), which answers range requests.
const TEXT_TYPES = {
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.html': 'text/html',
    '.woff2': 'application/octet-stream',
    '.ttf': 'application/octet-stream',
};

/**
 * A page file read from disk, or null when net.fetch() should answer.
 * @param {string} file - inside the app root
 * @returns {Promise<Response|null>}
 */
async function pageFile(file) {
    const type = TEXT_TYPES[path.extname(file)];
    if (!type) return null;
    try {
        const [body, { mtime }] = await Promise.all([fsp.readFile(file), fsp.stat(file)]);
        return new Response(body, { status: 200, statusText: 'OK', headers: { 'Content-Type': type, 'Last-Modified': mtime.toUTCString() } });
    } catch (_) {
        return null;
    }
}

let handled = false;
/**
 * Serve the scheme. Call after 'ready'; later calls do nothing.
 * @param {string} root - the app root (folder that holds src/ and node_modules/)
 */
function ensureHandled(root) {
    if (handled) return;
    handled = true;
    const { protocol, net } = require('electron');
    const base = path.resolve(root);
    protocol.handle(SCHEME, async (request) => {
        let url;
        try { url = new URL(request.url); } catch (_) { return new Response(null, { status: 400 }); }
        if (url.host !== APP_HOST) return notFound();
        let file;
        const local = url.pathname === '/@local' || url.pathname.startsWith(ASSET_PREFIX);
        if (local) {
            file = await mediaFile(url);
            if (!file) return notFound();
        } else {
            try { file = path.resolve(base, '.' + decodeURIComponent(url.pathname)); } catch (_) { return notFound(); }
            if (file !== base && !file.startsWith(base + path.sep)) return notFound();
            const page = request.headers.has('range') ? null : await pageFile(file);
            if (page) return page;
        }
        // Range requests let a background video seek and loop.
        const res = await net.fetch(fetchUrl(file), { headers: request.headers, bypassCustomProtocolHandlers: true });
        if (!local) return res;
        // Keep user media inert if it is ever rendered as a document (e.g. an SVG).
        const headers = new Headers(res.headers);
        headers.set('X-Content-Type-Options', 'nosniff');
        headers.set('Content-Security-Policy', 'sandbox; script-src \'none\'');
        return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    });
}

const READ_ALL = `(() => { const o = {}; for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i); o[k] = localStorage.getItem(k); } return o; })()`;

/**
 * Versions up to 1.3.x ran the page from file://, and localStorage belongs to
 * the origin: debugger panel state, per-folder CP mode, and data older
 * versions still migrate from there. Copy it to app:// once (keys app://
 * already has win). Two hidden windows, only when the old store exists.
 * @param {string} root
 * @returns {Promise<void>}
 */
async function migrateFileOriginStorage(root) {
    const fs = require('fs');
    const { app, BrowserWindow } = require('electron');
    const userData = app.getPath('userData');
    const marker = path.join(userData, 'state', 'app-origin-storage');
    if (fs.existsSync(marker)) return;
    const done = () => {
        try {
            fs.mkdirSync(path.dirname(marker), { recursive: true });
            fs.writeFileSync(marker, 'localStorage copied from file:// to app://\n');
        } catch (_) { }
    };
    if (!fs.existsSync(path.join(userData, 'Local Storage', 'leveldb'))) return done();

    ensureHandled(root);
    const page = path.join(root, 'src', 'storage-migrate.html');
    const hidden = () => new BrowserWindow({
        show: false, width: 100, height: 100,
        webPreferences: { sandbox: true, contextIsolation: true, spellcheck: false },
    });
    const wins = [];
    const work = (async () => {
        const from = hidden(); wins.push(from);
        await from.loadFile(page);
        const entries = await from.webContents.executeJavaScript(READ_ALL);
        const keys = Object.keys(entries || {});
        if (keys.length) {
            const to = hidden(); wins.push(to);
            await to.loadURL(urlFor(root, page));
            await to.webContents.executeJavaScript(`(() => { const e = ${JSON.stringify(entries)};
                for (const k of Object.keys(e)) if (localStorage.getItem(k) === null) localStorage.setItem(k, e[k]); })()`);
        }
        console.log(`[Startup] Copied ${keys.length} localStorage entries to app://`);
    })();
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), 8000); });
    try {
        await Promise.race([work, timeout]);
        done();
    } catch (err) {
        // Not marked done: tried again on the next launch.
        console.warn('[Startup] localStorage migration failed:', err && err.message);
    } finally {
        clearTimeout(timer);
        for (const w of wins) { try { if (!w.isDestroyed()) w.destroy(); } catch (_) { } }
    }
}

/**
 * URL of a file inside the app root, for BrowserWindow.loadURL.
 * @param {string} root
 * @param {string} file - absolute path inside root
 * @returns {string}
 */
function urlFor(root, file) {
    const rel = path.relative(root, file).split(path.sep).map(encodeURIComponent).join('/');
    return `${SCHEME}://${APP_HOST}/${rel}`;
}

module.exports = { registerScheme, ensureHandled, migrateFileOriginStorage, urlFor, SCHEME, localFile };
