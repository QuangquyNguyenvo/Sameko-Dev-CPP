'use strict';

/**
 * The server of the community themes (theme-server/api.mjs) on this computer, for the unit and gui
 * suites: SQLite stands in for Cloudflare D1 and a Map for KV. startThemeServer() also puts it behind
 * a real address, next to the pages of the website, and gives it the themes it starts with; a development build reads the address from
 * SAMEKO_THEME_SERVER.
 */

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { readSeed } = require('../../theme-server/seed');

const SERVER = path.join(__dirname, '..', '..', 'theme-server');
const KEYS = { REVIEW_KEY: 'r'.repeat(40) };

/** What the server finds in `env` on Cloudflare. */
function makeEnv() {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(fs.readFileSync(path.join(SERVER, 'schema.sql'), 'utf8'));
    const statement = (sql, values = []) => {
        const all = () => ({ results: sqlite.prepare(sql).all(...values).map(row => ({ ...row })) });
        return { all: async () => all(), run: async () => all(), first: async () => all().results[0] ?? null, bind: (...bound) => statement(sql, bound), now: all };
    };
    const files = new Map();
    const writing = new Set();
    return {
        ...KEYS, sqlite, files,
        DB: {
            prepare: (sql) => statement(sql),
            async batch(statements) {
                sqlite.exec('BEGIN');
                try { const results = statements.map(one => one.now()); sqlite.exec('COMMIT'); return results; }
                catch (error) { sqlite.exec('ROLLBACK'); throw error; }
            },
        },
        FILES: {
            // KV refuses a second write to one key within a second.
            put: async (key, bytes) => {
                if (writing.has(key)) throw new Error(`KV PUT failed: 429 Too Many Requests (${key})`);
                writing.add(key);
                try { await new Promise(setImmediate); files.set(key, new Uint8Array(bytes).slice()); } finally { writing.delete(key); }
            },
            get: async (key) => files.get(key)?.slice().buffer ?? null,
            delete: async (key) => { files.delete(key); },
        },
    };
}

/** Put the themes the community starts with in. */
function addSeed({ sqlite, files }) {
    const { rows, files: pictures } = readSeed();
    for (const row of rows) sqlite.prepare(`INSERT INTO themes (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => '?')})`).run(...Object.values(row));
    for (const [name, bytes] of pictures) files.set(name, new Uint8Array(bytes));
}

const PAGE_TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.png': 'image/png' };

/** A file of the website, docs/. */
function sendPage(req, res) {
    const docs = path.join(__dirname, '..', '..', 'docs');
    const file = path.join(docs, new URL(req.url, 'http://localhost').pathname);
    const type = PAGE_TYPES[path.extname(file)];
    if (!type || !file.startsWith(docs) || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': type }).end(fs.readFileSync(file));
}

/**
 * `down` answers nothing but 503, `list` is said in place of the real list, and an answer waits for
 * the promise that hold() gives for its address.
 * @returns {Promise<{env: object, requests: string[], down: boolean, list: string|null,
 *   hold: ((url: string) => Promise|undefined)|null, close: () => Promise<void>}>}
 */
async function startThemeServer() {
    const { handle } = await import('../../theme-server/api.mjs');
    const env = makeEnv();
    addSeed(env);
    const requests = [];
    const running = { env, requests, down: false, list: null, hold: null };
    const before = process.env.SAMEKO_THEME_SERVER;
    const server = http.createServer(async (req, res) => {
        requests.push(`${req.method} ${req.url}`);
        await running.hold?.(req.url);
        if (running.down) { res.writeHead(503).end(); return; }
        if (!req.url.startsWith('/api/')) { sendPage(req, res); return; }
        if (running.list !== null && req.url.endsWith('/index.json')) { res.end(running.list); return; }
        const parts = [];
        for await (const part of req) parts.push(part);
        const body = ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(parts);
        const answer = await handle(new Request('http://localhost' + req.url, { method: req.method, headers: req.headers, body }), env);
        res.writeHead(answer.status, Object.fromEntries(answer.headers));
        res.end(Buffer.from(await answer.arrayBuffer()));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    process.env.SAMEKO_THEME_SERVER = `http://127.0.0.1:${server.address().port}/api/themes`;
    return Object.assign(running, {
        close: async () => {
            if (before === undefined) delete process.env.SAMEKO_THEME_SERVER; else process.env.SAMEKO_THEME_SERVER = before;
            server.closeAllConnections();
            await new Promise(resolve => server.close(resolve));
            env.sqlite.close();
        },
    });
}

module.exports = { KEYS, makeEnv, startThemeServer };
