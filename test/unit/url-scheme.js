'use strict';

// Which copy takes samekodev:// links on Windows. Electron is stubbed: no registry access.

const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

let failed = 0;
function check(name, ok) {
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
    if (!ok) failed++;
}

let electron;
const load = Module._load;
Module._load = function (request, ...rest) {
    return request === 'electron' ? electron : load.call(this, request, ...rest);
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-url-scheme-'));
const EXE = 'Sameko Dev C++.exe';
const realExe = process.execPath;
const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
const realPortableDir = process.env.PORTABLE_EXECUTABLE_DIR;

function copy(name, installed) {
    const folder = path.join(dir, name);
    fs.mkdirSync(folder, { recursive: true });
    const exe = path.join(folder, EXE);
    fs.writeFileSync(exe, '');
    if (installed) fs.writeFileSync(path.join(folder, `Uninstall ${EXE}`), '');
    return exe;
}

/** Runs register() as `exe`; `handler` is the current handler's path, an Error, or null for none. */
async function run(exe, handler, { packaged = true, isDefault = false } = {}) {
    const writes = [];
    let lookups = 0;
    electron = {
        app: {
            isPackaged: packaged,
            isDefaultProtocolClient: () => isDefault,
            setAsDefaultProtocolClient: (...args) => { writes.push(args); return true; },
            async getApplicationInfoForProtocol() {
                lookups++;
                if (handler instanceof Error) throw handler;
                if (handler === null) throw new Error('Unable to retrieve installation path to app');
                return { path: handler, name: 'x' };
            },
        },
    };
    process.execPath = exe;
    for (const name of ['url-scheme', 'portable']) delete require.cache[require.resolve(`../../app/core/${name}`)];
    const result = await require('../../app/core/url-scheme').register();
    return { result, writes, lookups };
}

(async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    delete process.env.PORTABLE_EXECUTABLE_DIR;
    const portable = copy('portable', false);
    const other = copy('other portable', false);
    const installed = copy('installed', true);
    const accented = copy('Nguyễn Văn Đức 中文', true);
    const exeParent = copy('Release.exe Builds', true);
    const missing = path.join(dir, 'gone', EXE);

    let r = await run(portable, installed);
    check('a portable copy leaves the links to an installed one', r.writes.length === 0 && r.result === false);
    r = await run(portable, `"${installed}" -- "%1"`);
    check('also when the system gives a command line', r.writes.length === 0);
    r = await run(portable, `${installed} -- %1`);
    check('also when it gives an unquoted command line', r.writes.length === 0);
    r = await run(portable, accented);
    check('also under a non-ASCII path', r.writes.length === 0);
    r = await run(portable, `${exeParent} -- %1`);
    check('unquoted paths may contain .exe in a parent folder', r.writes.length === 0);

    r = await run(portable, missing);
    check('a handler whose exe is gone is replaced', r.writes.length === 1);
    check('by this exe, with -- before the link', r.writes[0][1] === portable && r.writes[0][2].join() === '--');
    fs.mkdirSync(path.dirname(missing));
    fs.writeFileSync(path.join(path.dirname(missing), `Uninstall ${EXE}`), '');
    r = await run(portable, missing);
    check('even when the uninstaller is left behind', r.writes.length === 1);
    r = await run(portable, other);
    check('another portable copy is replaced', r.writes.length === 1);
    r = await run(portable, null);
    check('no handler: registered', r.writes.length === 1);
    r = await run(portable, new Error('Failed to get file icon.'));
    check('an installed handler with an icon lookup failure is kept', r.writes.length === 0 && r.result === false);
    r = await run(portable, '');
    check('an empty path: registered', r.writes.length === 1);
    r = await run(portable, '\\\\server\\share\\' + EXE);
    check('a network path: registered, without probing it', r.writes.length === 1);

    r = await run(portable, portable, { isDefault: true });
    check('own registration: nothing written or looked up', r.writes.length === 0 && r.lookups === 0 && r.result === true);
    r = await run(portable, portable.toUpperCase());
    check('own exe with an old command line: rewritten', r.writes.length === 1);

    r = await run(installed, portable);
    check('an installed copy replaces a portable one', r.writes.length === 1 && r.lookups === 0);

    process.env.PORTABLE_EXECUTABLE_DIR = path.dirname(portable);
    r = await run(copy('unpacked', true), installed);
    check('the single-exe build counts as portable', r.writes.length === 0);
    delete process.env.PORTABLE_EXECUTABLE_DIR;

    r = await run(portable, null, { packaged: false });
    check('a dev run registers nothing', r.writes.length === 0 && r.lookups === 0);
})().catch((error) => {
    console.error(error);
    failed++;
}).finally(() => {
    process.execPath = realExe;
    Object.defineProperty(process, 'platform', realPlatform);
    if (realPortableDir !== undefined) process.env.PORTABLE_EXECUTABLE_DIR = realPortableDir;
    fs.rmSync(dir, { recursive: true, force: true });
    process.exit(failed ? 1 : 0);
});
