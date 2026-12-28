'use strict';

/**
 * The community themes store on this computer, for the gui suite and `npm run dev:preview --
 * marketplace`: theme-store/ built the way its repository publishes it. Start it before the app;
 * a development build reads the address from SAMEKO_THEME_STORE (app/services/theme-store.js).
 */

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { build } = require('../../theme-store/tools/build');

const THEMES = path.join(__dirname, '..', '..', 'theme-store', 'themes');

/**
 * @returns {Promise<{site: string, requests: string[], down: boolean, hold: ((url: string) => Promise|undefined)|null,
 *   close: () => Promise<void>}>} an answer waits for the promise that hold() gives for its address
 */
async function startThemeStore() {
    const site = fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-store-site-'));
    build(THEMES, site);
    const store = { site, requests: [], down: false, hold: null };
    const server = http.createServer(async (req, res) => {
        store.requests.push(req.url);
        await store.hold?.(req.url);
        const file = path.join(site, path.normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)));
        if (store.down || !file.startsWith(site) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(store.down ? 503 : 404); res.end(); return; }
        res.end(fs.readFileSync(file));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    process.env.SAMEKO_THEME_STORE = `http://127.0.0.1:${server.address().port}/`;
    store.close = async () => {
        delete process.env.SAMEKO_THEME_STORE;
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        fs.rmSync(site, { recursive: true, force: true });
    };
    return store;
}

module.exports = { startThemeStore };
