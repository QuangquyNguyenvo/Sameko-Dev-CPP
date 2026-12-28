'use strict';

/**
 * The server that takes themes in (theme-server/api.mjs) on this computer, for the unit and gui
 * suites: SQLite stands in for Cloudflare D1 and a Map for KV. startThemeServer() also puts it behind
 * a real address; a development build reads that from SAMEKO_THEME_SERVER.
 */

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const SERVER = path.join(__dirname, '..', '..', 'theme-server');
const KEYS = { REVIEW_KEY: 'r'.repeat(40), PUBLISH_KEY: 'p'.repeat(40), GITHUB_TOKEN: 'github-token', THEMES_REPO: 'someone/themes' };

/** What the server finds in `env` on Cloudflare. */
function makeEnv() {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(fs.readFileSync(path.join(SERVER, 'schema.sql'), 'utf8'));
    const statement = (sql, values = []) => {
        const all = () => ({ results: sqlite.prepare(sql).all(...values).map(row => ({ ...row })) });
        return { all: async () => all(), run: async () => all(), first: async () => all().results[0] ?? null, bind: (...bound) => statement(sql, bound), now: all };
    };
    const files = new Map();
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
            put: async (key, bytes) => { files.set(key, new Uint8Array(bytes).slice()); },
            get: async (key) => files.get(key)?.slice().buffer ?? null,
            delete: async (key) => { files.delete(key); },
        },
    };
}

/** @returns {Promise<{env: object, requests: string[], close: () => Promise<void>}>} */
async function startThemeServer() {
    const { handle } = await import('../../theme-server/api.mjs');
    const env = makeEnv();
    const requests = [];
    const server = http.createServer(async (req, res) => {
        requests.push(`${req.method} ${req.url}`);
        const parts = [];
        for await (const part of req) parts.push(part);
        const body = ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(parts);
        const answer = await handle(new Request('http://localhost' + req.url, { method: req.method, headers: req.headers, body }), env);
        res.writeHead(answer.status, Object.fromEntries(answer.headers));
        res.end(Buffer.from(await answer.arrayBuffer()));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    process.env.SAMEKO_THEME_SERVER = `http://127.0.0.1:${server.address().port}/api/themes`;
    return {
        env, requests,
        close: async () => {
            delete process.env.SAMEKO_THEME_SERVER;
            server.closeAllConnections();
            await new Promise(resolve => server.close(resolve));
            env.sqlite.close();
        },
    };
}

module.exports = { KEYS, makeEnv, startThemeServer };
