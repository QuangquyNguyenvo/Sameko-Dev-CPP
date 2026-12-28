'use strict';

/**
 * Pictures and videos picked as theme backgrounds: userData/theme-assets/<sha1>.<ext>.
 *
 * Themes store them as app://app/@asset/<sha1>.<ext>, which names no folder, so a portable
 * copy can be moved. Versions up to 1.5.2 stored the absolute file:// URL instead.
 */

const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');
const { app } = require('electron');
const { resolveLocalMedia } = require('./local-media');

const DIR_NAME = 'theme-assets';
const ASSET_EXT = {
    'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
    'image/svg+xml': 'svg', 'image/avif': 'avif', 'image/bmp': 'bmp',
    'video/webm': 'webm', 'video/mp4': 'mp4',
};
const MAX_IMPORT_BYTES = 512 * 1024 * 1024;
const NAME = `[0-9a-f]{40}\\.(?:${Object.values(ASSET_EXT).join('|')})`;
const NAME_RE = new RegExp(`^${NAME}$`);
const REF_RE = new RegExp(`(?:${DIR_NAME}|@asset|%40asset)(?:[\\\\/]|%2f|%5c)(${NAME})(?![\\w.])`, 'i');

// Temp files carry a tag unique to this run: the startup sweep (state-handlers.js) removes
// only other runs' leftovers.
const RUN_TAG = `${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
let tmpSeq = 0;

const assetDir = () => path.join(app.getPath('userData'), DIR_NAME);
const assetUrl = (name) => `app://app/@asset/${name}`;
const importTmp = () => path.join(assetDir(), `import-${RUN_TAG}-${++tmpSeq}.tmp`);

/** The asset name in an @asset request's path (after `/@asset/`), or null. */
function assetName(name) {
    return NAME_RE.test(name) ? name : null;
}

/** The asset name of a path ending in theme-assets/<sha1>.<ext>, or null. */
function assetNameOf(file) {
    if (path.basename(path.dirname(file)).toLowerCase() !== DIR_NAME) return null;
    return assetName(path.basename(file).toLowerCase());
}

/** theme-assets of the data folder a portable copy replaced, or null. */
function carriedOverDir() {
    const from = require('../core/portable').carriedOverFrom();
    return from ? path.join(from, DIR_NAME) : null;
}

/**
 * The file of an asset: in the current data folder, or (portable copy) still only in the one
 * it replaced.
 * @returns {Promise<{file: string, size: number}|null>}
 */
async function resolveThemeAsset(name) {
    for (const dir of [assetDir(), carriedOverDir()]) {
        const media = dir && await resolveLocalMedia(path.join(dir, name));
        if (media) return media;
    }
    return null;
}

/** Stream a file into theme-assets as a temp file. The hash is of exactly the copied bytes. */
async function copyToTemp(file) {
    const { pipeline } = require('stream/promises');
    await fsp.mkdir(assetDir(), { recursive: true });
    const tmp = importTmp();
    const hash = crypto.createHash('sha1');
    try {
        // pipeline() closes both files on an error, so the temp file can be removed.
        const src = fs.createReadStream(file);
        src.on('data', (chunk) => hash.update(chunk));
        await pipeline(src, fs.createWriteStream(tmp));
        return { tmp, sha1: hash.digest('hex') };
    } catch (error) {
        await fsp.rm(tmp, { force: true }).catch(() => { });
        throw error;
    }
}

/** Move a copyToTemp() file to its final name; the name is a content hash, so an existing one is the same. */
async function commitTemp(tmp, name) {
    const target = path.join(assetDir(), name);
    try {
        if (fs.existsSync(target)) await fsp.rm(tmp, { force: true });
        else await fsp.rename(tmp, target);
    } catch (error) {
        await fsp.rm(tmp, { force: true }).catch(() => { });
        throw error;
    }
}

/**
 * Store a picture or video and return its app://app/@asset URL. The file name is the content hash,
 * so saving the same one twice costs nothing.
 * @param {Buffer} bytes
 * @param {string} ext one of ASSET_EXT's values
 */
async function saveAsset(bytes, ext) {
    await fsp.mkdir(assetDir(), { recursive: true });
    const name = crypto.createHash('sha1').update(bytes).digest('hex') + '.' + ext;
    const file = path.join(assetDir(), name);
    if (!fs.existsSync(file)) await fsp.writeFile(file, bytes);
    return assetUrl(name);
}

/** The local path an older stored value names (file:// URL, path, or app://app/@local), or null. */
function literalFile(value) {
    const { localFile } = require('../core/app-protocol');
    const v = value.trim().replace(/^url\(\s*(['"]?)(.*?)\1\s*\)$/i, '$2');
    try {
        if (/^app:\/\/app\/@local\?/i.test(v)) return localFile(new URL(v).searchParams);
        return localFile(new URLSearchParams(/^file:/i.test(v) ? { u: v } : { p: v }));
    } catch (_) { return null; }
}

/** Asset names the saved themes and settings mention, each with the old paths given for it. */
async function mentionedAssets() {
    const found = new Map();
    const userData = app.getPath('userData');
    for (const file of [path.join(userData, 'state', 'themes.json'), path.join(userData, 'settings.json')]) {
        try {
            JSON.parse(await fsp.readFile(file, 'utf-8'), (key, value) => {
                // Not an embedded data: URL.
                const m = typeof value === 'string' && value.length < 4096 && REF_RE.exec(value);
                if (m) {
                    const name = m[1].toLowerCase();
                    if (!found.has(name)) found.set(name, new Set());
                    const old = literalFile(value);
                    if (old && assetNameOf(old) === name) found.get(name).add(old);
                }
                return value;
            });
        } catch (_) { /* Missing or unreadable: nothing to bring along. */ }
    }
    return found;
}

/**
 * Bring along the backgrounds the settings name that are not here yet: from the data folder a
 * portable copy replaced, or from the place an old file:// URL names. Runs after the window has
 * loaded, since a video may be 512 MB; until then resolveThemeAsset() shows them from the old
 * folder. Never throws.
 * @returns {Promise<number>} files copied
 */
async function importMissing() {
    let copied = 0;
    try {
        for (const [name, oldFiles] of await mentionedAssets()) {
            if (fs.existsSync(path.join(assetDir(), name))) continue;
            const carried = carriedOverDir();
            const sources = carried ? [path.join(carried, name), ...oldFiles] : [...oldFiles];
            for (const source of sources) {
                try {
                    const media = await resolveLocalMedia(source);
                    if (!media || media.size > MAX_IMPORT_BYTES) continue;
                    const { tmp, sha1 } = await copyToTemp(media.file);
                    if (sha1 !== name.slice(0, 40)) {
                        await fsp.rm(tmp, { force: true }).catch(() => { });
                        continue;
                    }
                    await commitTemp(tmp, name);
                    copied++;
                    break;
                } catch (error) {
                    console.warn(`[ThemeAssets] Could not copy ${name}:`, error.message);
                }
            }
        }
        if (copied) console.log(`[ThemeAssets] Copied ${copied} background file(s) to ${assetDir()}`);
    } catch (error) {
        console.warn('[ThemeAssets] Import failed:', error && error.message);
    }
    return copied;
}

module.exports = {
    ASSET_EXT, MAX_IMPORT_BYTES, RUN_TAG, assetDir, assetUrl, assetName, assetNameOf,
    resolveThemeAsset, copyToTemp, commitTemp, saveAsset, importMissing,
};
