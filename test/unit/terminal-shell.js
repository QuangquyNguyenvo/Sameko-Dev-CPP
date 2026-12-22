#!/usr/bin/env node
'use strict';

/*
 * The interactive terminal: shell selection, working directory fallback,
 * environment sanitising, and one real PTY round trip through pty-service.
 *   node test/unit/terminal-shell.js
 */

const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const config = require('../../app/services/terminal/shell-config.js');

let passed = 0;
let failed = 0;
function check(name, fn) {
    try { fn(); passed++; console.log('  PASS  ' + name); }
    catch (err) { failed++; console.log('  FAIL  ' + name + '\n        ' + String(err.message).replace(/\n/g, '\n        ')); }
}
function checkAsync(name, fn) {
    return Promise.resolve()
        .then(fn)
        .then(() => { passed++; console.log('  PASS  ' + name); })
        .catch(err => { failed++; console.log('  FAIL  ' + name + '\n        ' + String(err.message).replace(/\n/g, '\n        ')); });
}

// ---------------------------------------------------------------- clampSize

check('clampSize keeps sane sizes and defaults the rest', () => {
    assert.deepEqual(config.clampSize(100, 30), { cols: 100, rows: 30 });
    assert.deepEqual(config.clampSize(5, 999), { cols: 20, rows: 200 });
    assert.deepEqual(config.clampSize(undefined, null), { cols: 80, rows: 24 });
    assert.deepEqual(config.clampSize('nope', 'nope'), { cols: 80, rows: 24 });
    assert.deepEqual(config.clampSize(123.4, 30.2), { cols: 123, rows: 30 });
});

// -------------------------------------------------------------- resolveShell

const never = () => null;
const fakeWhich = map => name => map[name] || null;

check('resolveShell honours a configured shell that resolves', () => {
    const which = fakeWhich({ 'fish': '/usr/bin/fish' });
    assert.equal(config.resolveShell({ configured: 'fish', which, exists: never }), '/usr/bin/fish');
});

check('resolveShell accepts an absolute configured shell that exists', () => {
    assert.equal(config.resolveShell({
        configured: '/opt/custom/sh',
        which: never,
        exists: p => p === '/opt/custom/sh'
    }), '/opt/custom/sh');
});

check('resolveShell ignores an unknown configured shell instead of failing', () => {
    const which = fakeWhich({ 'bash': '/bin/bash' });
    assert.equal(config.resolveShell({ platform: 'linux', env: {}, configured: 'no-such-shell', which, exists: never }), '/bin/bash');
});

check('resolveShell looks shells up without .exe, as platform.which() adds it', () => {
    const which = fakeWhich({ 'pwsh': 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' });
    assert.equal(config.resolveShell({ platform: 'win32', configured: 'pwsh.exe', which, exists: never, env: {} }),
        'C:\\Program Files\\PowerShell\\7\\pwsh.exe');
});

check('resolveShell on Windows prefers pwsh, then powershell, then cmd, then ComSpec', () => {
    const pwsh = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
    const legacy = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
    assert.equal(config.resolveShell({
        platform: 'win32', which: fakeWhich({ pwsh, powershell: legacy }), exists: never, env: {}
    }), pwsh);
    assert.equal(config.resolveShell({
        platform: 'win32', which: fakeWhich({ powershell: legacy }), exists: never, env: {}
    }), legacy);
    assert.equal(config.resolveShell({ platform: 'win32', which: never, exists: never, env: { ComSpec: 'D:\\cmd.exe' } }),
        'D:\\cmd.exe');
});

check('resolveShell on Unix prefers $SHELL, then the usual absolute shells', () => {
    assert.equal(config.resolveShell({
        platform: 'linux', which: never, env: { SHELL: '/bin/zsh' }, exists: p => p === '/bin/zsh'
    }), '/bin/zsh');
    assert.equal(config.resolveShell({
        platform: 'linux', which: never, env: {}, exists: p => p === '/bin/bash'
    }), '/bin/bash');
    assert.equal(config.resolveShell({
        platform: 'linux', which: fakeWhich({ sh: '/usr/local/bin/sh' }), env: {}, exists: never
    }), '/usr/local/bin/sh');
    assert.equal(config.resolveShell({ platform: 'linux', which: never, env: {}, exists: never }), '/bin/sh');
});

// --------------------------------------------------------------- shellArgs

check('shellArgs keeps PowerShell quiet and leaves the others alone', () => {
    assert.deepEqual(config.shellArgs('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', 'win32'), ['-NoLogo']);
    assert.deepEqual(config.shellArgs('C:\\Windows\\System32\\cmd.exe', 'win32'), []);
    assert.deepEqual(config.shellArgs('/bin/bash', 'linux'), []);
    assert.deepEqual(config.shellArgs('/bin/zsh', 'darwin'), ['-l'], 'a login shell, as Terminal.app opens');
});

// --------------------------------------------------------------- resolveCwd

check('resolveCwd uses the requested directory when it is one', () => {
    const stat = p => ({ isDirectory: () => p === path.resolve('/work/project') });
    assert.equal(config.resolveCwd({ cwd: '/work/project', fallback: '/home/me', stat }), path.resolve('/work/project'));
});

check('resolveCwd falls back to home for a stale tab path', () => {
    const stat = p => ({ isDirectory: () => p === '/home/me' });
    assert.equal(config.resolveCwd({ cwd: '/gone/away', fallback: '/home/me', stat }), path.resolve('/home/me'));
});

check('resolveCwd never throws on a path that does not exist', () => {
    const stat = () => { throw new Error('ENOENT'); };
    assert.equal(typeof config.resolveCwd({ cwd: '/nope', fallback: '/also-nope', stat }), 'string');
});

check('resolveCwd works on a real directory', () => {
    assert.equal(config.resolveCwd({ cwd: os.tmpdir() }), path.resolve(os.tmpdir()));
});

// ----------------------------------------------------------------- buildEnv

check('buildEnv gives a Mac app opened from Finder a UTF-8 locale', () => {
    assert.equal(config.buildEnv({ baseEnv: {}, platform: 'darwin' }).LANG, 'en_US.UTF-8');
    assert.equal(config.buildEnv({ baseEnv: { LANG: 'vi_VN.UTF-8' }, platform: 'darwin' }).LANG, 'vi_VN.UTF-8');
    assert.equal(config.buildEnv({ baseEnv: {}, platform: 'linux' }).LANG, undefined);
});

check('buildEnv keeps the host env and drops credential-looking names', () => {
    const env = config.buildEnv({
        baseEnv: {
            PATH: '/usr/bin',
            HOME: '/home/me',
            GITHUB_TOKEN: 'dummy-token-a',
            MY_API_KEY: 'dummy-key-b',
            DB_PASSWORD: 'dummy-pass-c',
            NPM_TOKEN: 'dummy-token-d',
            LEGIT_NAME: 'ok'
        }
    });
    assert.equal(env.HOME, '/home/me');
    assert.equal(env.LEGIT_NAME, 'ok');
    assert.equal(env.GITHUB_TOKEN, undefined);
    assert.equal(env.MY_API_KEY, undefined);
    assert.equal(env.DB_PASSWORD, undefined);
    assert.equal(env.NPM_TOKEN, undefined);
    assert.equal(env.TERM, 'xterm-256color');
    assert.equal(env.COLORTERM, 'truecolor');
});

check('buildEnv keeps exactly one PATH and prepends extra dirs once', () => {
    const env = config.buildEnv({
        baseEnv: { Path: '/usr/lib', PATH: '/usr/lib' },
        extraPath: ['/opt/tools', '/usr/local/bin']
    });
    const keys = Object.keys(env).filter(k => k.toUpperCase() === 'PATH');
    assert.equal(keys.length, 1, 'one PATH key');
    const parts = String(env[keys[0]]).split(path.delimiter);
    assert.equal(parts[0], '/opt/tools');
    assert.equal(parts[1], '/usr/local/bin');
    assert.equal(parts.filter(p => p === '/opt/tools').length, 1, 'no duplicates');
    assert.equal(parts[parts.length - 1], '/usr/lib');
    // Whatever the host, entries are joined with its own delimiter.
    assert.equal(env[keys[0]], ['/opt/tools', '/usr/local/bin', '/usr/lib'].join(path.delimiter));
});

check('buildEnv lets explicit extras win over the defaults', () => {
    const env = config.buildEnv({ baseEnv: { PATH: '/usr/bin' }, extra: { TERM: 'xterm' } });
    assert.equal(env.TERM, 'xterm');
});

// ------------------------------------------------------- wiring (source level)

const ROOT = path.join(__dirname, '..', '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

check('a run brings the OUTPUT page forward instead of leaving it behind a shell tab', () => {
    const build = read('src/renderer/app/build.js');
    assert.ok(build.includes('showOutputPage();'), 'showOutputPage() is called');
    // "Clear Terminal on Run" must clear the OUTPUT log, never the shell tab the
    // user happens to be looking at.
    assert.ok(build.includes('if (clearTerminal) clearOutputLog();'), 'run clears the output log');
    assert.ok(build.includes('if (App.settings.execution.clearTerminal) clearOutputLog();'),
        'build clears the output log');
    assert.match(build, /function clearTerm\(\)[\s\S]{0,400}ShellTerminal\?\.clearActive/,
        'the Clear button still clears whatever page is on screen');
    assert.match(read('src/renderer/app/batch-tests.js'), /showOutputPage\(\)/,
        'Run All Tests also shows the OUTPUT page');
});

check('clearing the OUTPUT log erases the display instead of trusting xterm clear()', () => {
    // xterm's clear() keeps the cursor line and no-ops when the cursor is on the
    // first line, so a one-line log looked untouched after Clear.
    const manager = read('src/features/terminal/terminal-manager.js');
    const clear = manager.match(/function clear\(\) \{[\s\S]*?\n\}/)[0];
    assert.ok(clear.includes('terminal.clear()'), 'drops the scrollback');
    assert.ok(clear.includes('x1b[2J'), 'erases the display');

    const shell = read('src/features/terminal/shell-terminal.js');
    // Shell tabs have no Clear at all: their screen is the shell's own, and
    // wiping xterm under it (or sending Ctrl+L) is not the app's business.
    assert.ok(!/x0c/.test(shell), 'a shell tab is never sent Ctrl+L');
    assert.match(shell, /showOutput[\s\S]{0,200}activate\(OUTPUT_ID\)/, 'showOutput() activates OUTPUT');
    assert.match(shell, /showOutput,\s*\n\s*closeSession/, 'showOutput() is exported');
});

// ------------------------------------------------------------- pty roundtrip

async function ptyRoundTrip() {
    let service;
    try {
        service = require('../../app/services/terminal/pty-service.js');
    } catch (err) {
        console.log('  SKIP  pty-service (not loadable: ' + err.message + ')');
        return;
    }

    await checkAsync('pty-service spawns a shell and round-trips a command', () => new Promise((resolve, reject) => {
        const created = service.create({ cols: 100, rows: 30, cwd: os.tmpdir() });
        assert.ok(created && created.ok, 'create: ' + (created && created.error));
        assert.ok(created.id, 'session id');
        assert.equal(created.cwd, path.resolve(os.tmpdir()), 'cwd');

        let out = '';
        const timer = setTimeout(() => {
            service.kill(created.id);
            reject(new Error('no echo within 8s; got ' + JSON.stringify(out.slice(0, 200))));
        }, 8000);

        service.setSendToRendererCallback((channel, payload) => {
            if (channel === 'pty:data') out += payload.data;
        });
        service.write(created.id, 'echo SAMEKO_PTY_UNIT_OK\r');
        const watch = setInterval(() => {
            if (!/SAMEKO_PTY_UNIT_OK/.test(out)) return;
            clearInterval(watch);
            clearTimeout(timer);
            try {
                assert.equal(service.resize(created.id, 120, 40), true);
                const listed = service.list();
                assert.equal(listed.length, 1);
                assert.equal(listed[0].cols, 120);
                assert.equal(service.kill(created.id), true);
                assert.equal(service.kill(created.id), false, 'already gone');
                resolve();
            } catch (err) {
                service.kill(created.id);
                reject(err);
            }
        }, 60);
    }));

    await checkAsync('a command that floods its output waits until it is drawn', async () => {
        let got = 0;
        service.setSendToRendererCallback((channel, payload) => { if (channel === 'pty:data') got += payload.data.length; });
        const win = process.platform === 'win32';
        const { id } = service.create({ cols: 200, rows: 30, cwd: os.tmpdir(), shellPath: win ? 'cmd' : '/bin/sh' });
        service.write(id, `node -e "const s=('x'.repeat(150)+'\\n').repeat(400);for(let i=0;i<100;i++)process.stdout.write(s)"\r`);
        const settle = async () => {   // no more output for a while
            for (let last = -1, calm = 0; calm < 6;) { await new Promise(r => setTimeout(r, 100)); calm = got === last && got > 100000 ? calm + 1 : 0; last = got; }
        };
        try {
            await settle();
            const held = got;
            assert.ok(held > 1024 * 1024 && held < 3 * 1024 * 1024, `${held} characters sent before anything was drawn`);
            service.ack(id, held);
            await settle();
            assert.ok(got > held, 'goes on once drawn');
        } finally { service.kill(id); }
    });

    await checkAsync('pty-service refuses a write for an unknown session', () => {
        assert.equal(service.write('shell-9999', 'x'), false);
        assert.equal(service.resize('shell-9999', 80, 24), false);
        assert.equal(service.kill('shell-9999'), false);
    });

    // node-pty's own write() blocks the thread there until the pty takes it all.
    if (process.platform !== 'win32') await checkAsync('a large paste arrives whole and never holds the app', async () => {
        let out = '';
        service.setSendToRendererCallback((channel, payload) => { if (channel === 'pty:data') out += payload.data; });
        const { id } = service.create({ cols: 200, rows: 24, cwd: os.tmpdir(), shellPath: '/bin/sh' });
        let longest = 0, last = Date.now();
        const beat = setInterval(() => { longest = Math.max(longest, Date.now() - last); last = Date.now(); }, 10);
        const until = async (re) => {
            for (let i = 0; i < 150 && !re.test(out); i++) await new Promise(r => setTimeout(r, 100));
            assert.match(out, re);
        };
        try {
            service.write(id, 'stty -icanon -echo; echo rea""dy; sleep 1; head -c 300000 | tr -d "\\n" | wc -c\r');
            await until(/ready/);
            service.write(id, ('x'.repeat(99) + '\n').repeat(3000));   // nobody reads it for a second
            await until(/297000/);
            assert.ok(longest < 500, `the app stood still for ${longest} ms`);
        } finally { clearInterval(beat); service.kill(id); }
    });

    await checkAsync('pty-service takes a paste larger than 64 KB in pieces', async () => {
        const created = service.create({ cols: 80, rows: 24, cwd: os.tmpdir() });
        assert.ok(created && created.ok, 'create: ' + (created && created.error));
        // Killing the shell while its input pipe still drains fails that write with EOF. The app's
        // main process logs such errors; this bare test process would die of it instead.
        const ignoreEof = (err) => { if (err?.code !== 'EOF') throw err; };
        process.on('uncaughtException', ignoreEof);
        try {
            // Not followed by Enter: the shell only holds it on its input line.
            assert.equal(service.write(created.id, 'x'.repeat(100 * 1024)), true);
            assert.equal(service.write(created.id, '😀'.repeat(20000)), true, 'an emoji on a chunk edge');
            await new Promise(r => setTimeout(r, 1500));
        } finally {
            service.kill(created.id);
            setTimeout(() => process.off('uncaughtException', ignoreEof), 2000);
        }
    });
}

(async () => {
    await ptyRoundTrip();
    console.log(passed + ' passed, ' + failed + ' failed');
    process.exitCode = failed ? 1 : 0;
})();
