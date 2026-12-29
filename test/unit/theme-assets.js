'use strict';

// Theme backgrounds on disk: their URLs, how the app:// protocol finds them after a portable
// folder moved, and the deferred copy. Electron is stubbed; everything is in a temp folder.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { pathToFileURL, fileURLToPath } = require('url');

let failed = 0;
function check(name, ok) {
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
    if (!ok) failed++;
}

// realpath: a TEMP given as an 8.3 name or through a link.
const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-backgrounds-')));
const current = path.join(dir, 'new', 'data');
const replaced = path.join(dir, 'AppData', 'sameko');
let carried = null;
let serve;

const electron = {
    app: { getPath: () => current, isPackaged: false },
    ipcMain: { handle() { }, on() { } },
    protocol: { handle: (scheme, handler) => { serve = handler; } },
    net: {
        fetch: async (url, { headers }) => {
            const file = fileURLToPath(url);
            return fs.existsSync(file) ? new Response(fs.readFileSync(file), { status: headers.get('range') ? 206 : 200 })
                : new Response(null, { status: 404 });
        },
    },
};
const load = Module._load;
Module._load = function (request, ...rest) {
    return request === 'electron' ? electron : load.call(this, request, ...rest);
};

const portable = require('../../app/core/portable');
portable.carriedOverFrom = () => carried;
const themeAssets = require('../../app/shared/theme-assets');
const state = require('../../app/ipc/state-handlers');
require('../../app/core/app-protocol').ensureHandled(path.join(__dirname, '..', '..'));

const sha1 = (text) => crypto.createHash('sha1').update(text).digest('hex');
function put(base, text, ext = 'png', name = sha1(text) + '.' + ext) {
    const file = path.join(base, 'theme-assets', name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
}
async function get(url, headers = {}) {
    const res = await serve({ url, headers: new Headers(headers) });
    return { status: res.status, text: res.status < 300 ? await res.text() : '', headers: res.headers };
}
const local = (file) => 'app://app/@local?u=' + encodeURIComponent(pathToFileURL(file).href);
const localPath = (file) => 'app://app/@local?p=' + encodeURIComponent(file);
const asset = (name) => 'app://app/@asset/' + name;
const here = (name) => path.join(current, 'theme-assets', name);
function saveThemes(data) {
    fs.mkdirSync(path.join(current, 'state'), { recursive: true });
    fs.writeFileSync(path.join(current, 'state', 'themes.json'), JSON.stringify(data));
}
const temps = () => fs.readdirSync(path.join(current, 'theme-assets')).filter((n) => n.endsWith('.tmp'));

(async () => {
    // Saving
    const url = await state.saveThemeAsset('data:image/png;base64,' + Buffer.from('saved').toString('base64'));
    check('a saved asset gets a URL that names no folder', url === asset(sha1('saved') + '.png'));
    let r = await get(url);
    check('and is served from it', r.status === 200 && r.text === 'saved');
    check('inert', r.headers.get('X-Content-Type-Options') === 'nosniff' && /sandbox/.test(r.headers.get('Content-Security-Policy')));
    r = await get(url, { Range: 'bytes=0-1' });
    check('with range requests passed on', r.status === 206);
    r = await get(url + '#t=1');
    check('with a fragment', r.status === 200);
    const picked = path.join(dir, 'clip.webm');
    fs.writeFileSync(picked, 'video');
    const videoUrl = await state.importThemeAsset(picked);
    check('an imported file too', videoUrl === asset(sha1('video') + '.webm') && (await get(videoUrl)).text === 'video');
    check('importing it again gives the same URL', await state.importThemeAsset(picked) === videoUrl && temps().length === 0);

    // The page's own files
    const boot = path.join(__dirname, '..', '..', 'src', 'renderer', 'boot.js');
    r = await get('app://app/src/renderer/boot.js');
    check('a script of the page is read whole, with its type and date', r.status === 200 && r.text === fs.readFileSync(boot, 'utf8')
        && r.headers.get('Content-Type') === 'text/javascript' && r.headers.get('Last-Modified') === fs.statSync(boot).mtime.toUTCString());
    check('a range of one still goes to net.fetch', (await get('app://app/src/renderer/boot.js', { Range: 'bytes=0-1' })).status === 206);
    check('a missing one too', (await get('app://app/src/renderer/none.js')).status === 404);
    check('nothing outside the app root', (await get('app://app/..%5C..%5Cnone.js')).status === 404);

    // Old absolute URLs
    const moved = path.join(dir, 'old', 'data', 'theme-assets', sha1('saved') + '.png');
    check('an old URL of a folder that moved finds the asset', (await get(local(moved))).text === 'saved');
    check('an old path too', (await get(localPath(moved))).text === 'saved');
    check('but not under another folder name', (await get(local(moved.replace('theme-assets', 'pictures')))).status === 404);
    const elsewhere = put(path.join(dir, 'elsewhere'), 'literal');
    check('an old URL that still exists is served', (await get(local(elsewhere))).text === 'literal');
    fs.writeFileSync(path.join(dir, 'plain.png'), 'plain');
    check('other local pictures work as before', (await get(local(path.join(dir, 'plain.png')))).text === 'plain');

    // Refused
    check('a network URL is refused, whatever its name', (await get('app://app/@local?u='
        + encodeURIComponent(`file://server/share/theme-assets/${sha1('saved')}.png`))).status === 404);
    check('a network path too', (await get(localPath(`\\\\server\\share\\theme-assets\\${sha1('saved')}.png`))).status === 404);
    put(current, 'secret', 'txt');
    fs.writeFileSync(path.join(current, 'settings.json'), '{}');
    fs.mkdirSync(here(sha1('folder') + '.png'), { recursive: true });
    for (const name of ['../settings.json', '..%2Fsettings.json', '..%5C..%5Cplain.png', sha1('secret') + '.txt',
        'plain.png', '', sha1('saved') + '.png/', sha1('saved') + '.png::$DATA', sha1('saved').slice(1) + '.png',
        sha1('folder') + '.png', sha1('none') + '.png']) {
        check(`@asset/${name || '(empty)'} is refused`, (await get(asset(name))).status === 404);
    }

    // A copy whose assets are still only in the data folder it replaced
    carried = replaced;
    const bg = path.basename(put(replaced, 'carried'));
    const clip = path.basename(put(replaced, 'clip', 'mp4'));
    put(replaced, 'unused');
    const bad = path.basename(put(replaced, 'tampered', 'png', sha1('original') + '.png'));
    check('the replaced data folder is a fallback', (await get(asset(bg))).text === 'carried');
    check('also for an old URL', (await get(local(path.join(replaced, 'theme-assets', bg)))).text === 'carried');
    saveThemes({
        version: 1,
        themes: [
            { id: 'a', colors: { appBackground: pathToFileURL(path.join(replaced, 'theme-assets', bg)).href, editorBackground: asset(bad) } },
            { id: 'b', colors: { appBackground: `url("${pathToFileURL(elsewhere).href}")`, editorBackground: 'assets/backgrounds/x.webm' } },
            { id: 'c', colors: { appBackground: 'file:///' + replaced.replace(/[\\/]/g, '%5C') + '%5Ctheme-assets%5C' + clip } },
            { id: 'd', colors: { appBackground: `file://server/share/theme-assets/${sha1('remote')}.png` } },
            { id: 'e', colors: { appBackground: asset(sha1('secret') + '.txt') } },
        ],
        backgrounds: {},
    });
    const other = put(path.join(dir, 'other'), 'from settings', 'gif');
    fs.writeFileSync(path.join(current, 'settings.json'), JSON.stringify({ appearance: { perTheme: { nord: { bgUrl: other } } } }));
    const stale = here('import-1-abcdef-1.tmp');
    fs.writeFileSync(stale, '');
    const copying = themeAssets.importMissing();
    await state.sweepStaleState();
    check('copies every mentioned asset that is missing', await copying === 4);
    check('from the replaced data folder', fs.readFileSync(here(bg), 'utf8') === 'carried');
    check('named with encoded separators', fs.existsSync(here(clip)));
    check('from its old path', fs.existsSync(here(path.basename(elsewhere))) && fs.existsSync(here(path.basename(other))));
    check('not one that does not match its name', !fs.existsSync(here(bad)));
    check('not one nothing mentions', !fs.existsSync(here(sha1('unused') + '.png')));
    check('no temp file is left, and the sweep removed an old one', temps().length === 0);
    check('a second run copies nothing', await themeAssets.importMissing() === 0);
    fs.rmSync(path.join(dir, 'AppData'), { recursive: true });
    fs.rmSync(path.join(dir, 'elsewhere'), { recursive: true });
    check('the assets outlive the folders they came from', (await get(asset(bg))).text === 'carried'
        && (await get(local(elsewhere))).text === 'literal');

    fs.writeFileSync(path.join(current, 'state', 'themes.json'), '{broken');
    fs.rmSync(path.join(current, 'settings.json'));
    check('unreadable settings are ignored', await themeAssets.importMissing() === 0);

    // portable.js: what setup() replaced
    delete require.cache[require.resolve('../../app/core/portable')];
    const fresh = require('../../app/core/portable');
    check('nothing was replaced before setup()', fresh.carriedOverFrom() === null);
    if (process.platform === 'win32') {
        const realExe = process.execPath;
        const exe = path.join(dir, 'zip', 'App.exe');
        fs.mkdirSync(path.dirname(exe));
        const was = path.join(dir, 'was');
        put(was, 'large');
        let userData = was;
        electron.app = { isPackaged: true, commandLine: { hasSwitch: () => false }, getPath: () => userData, setPath: (n, v) => { userData = v; } };
        delete require.cache[require.resolve('../../app/core/portable')];
        const zip = require('../../app/core/portable');
        const log = console.log;
        process.execPath = exe;
        console.log = () => { };
        try { zip.setup(); } finally {
            console.log = log;
            process.execPath = realExe;
        }
        check('setup() remembers the data folder it replaced', zip.carriedOverFrom() === was && userData === path.join(dir, 'zip', 'data'));
        check('and copies no background while the app starts', !fs.existsSync(path.join(userData, 'theme-assets')));
    }
})().catch((error) => {
    console.error(error);
    failed++;
}).finally(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    process.exit(failed ? 1 : 0);
});
