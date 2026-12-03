#!/usr/bin/env node
'use strict';

/*
 * Competitive Companion server port-conflict reporting (EADDRINUSE) and recovery on retry.
 * No Electron binary required.
 */

const assert = require('node:assert/strict');
const http = require('node:http');
const Module = require('node:module');

const origLoad = Module._load;
Module._load = function (request, ...rest) {
    if (request === 'electron') return { shell: { openExternal() {} } };
    return origLoad.call(this, request, ...rest);
};

const companionServer = require('../../app/services/competitive/companion-server');

let passed = 0;
let failed = 0;
async function check(name, fn) {
    try {
        await fn();
        passed++;
        console.log(`  PASS  ${name}`);
    } catch (err) {
        failed++;
        console.log(`  FAIL  ${name}\n        ${String(err.message).split('\n').join('\n        ')}`);
    }
}

(async () => {
    await check('reports EADDRINUSE with port and error details when port is busy', async () => {
        const blocker = http.createServer((req, res) => res.end('busy'));
        await new Promise((r) => blocker.listen(0, '127.0.0.1', r));
        const busyPort = blocker.address().port;

        try {
            const res = await companionServer.startServer({ port: busyPort });
            assert.equal(res.success, false);
            assert.equal(res.code, 'EADDRINUSE');
            assert.equal(res.port, busyPort);
            assert.match(res.error, /EADDRINUSE/i);

            const status = companionServer.getStatus();
            assert.equal(status.status, 'error');
            assert.equal(status.running, false);
            assert.equal(status.error.code, 'EADDRINUSE');
            assert.equal(status.error.port, busyPort);
        } finally {
            await new Promise((r) => blocker.close(r));
        }
    });

    await check('clears error state and binds cleanly on retry after port is freed', async () => {
        const res = await companionServer.startServer({ port: 0 });
        assert.equal(res.success, true);
        assert.ok(Number.isInteger(res.port) && res.port > 0);

        const status = companionServer.getStatus();
        assert.equal(status.running, true);
        assert.equal(status.status, 'running');
        assert.equal(status.error, null);

        companionServer.stopServer();
        assert.equal(companionServer.getStatus().running, false);
        assert.equal(companionServer.getStatus().error, null);
    });

    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
})();
