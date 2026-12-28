'use strict';

// theme-store/: what the themes repository does with the themes strangers send in. An approved theme
// goes from the server's answer to a folder, to the published list and back through the app's gate;
// everything else that could be in that answer or in a theme folder has to stop on the way, and must
// not turn up in a branch name or a command.

const assert = require('assert');
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const yaml = require('js-yaml');

const ROOT = path.join(__dirname, '..', '..');
const STORE = path.join(ROOT, 'theme-store');
const tool = (name) => require(path.join(STORE, 'tools', name));
const { packages, gate, readTheme, writeTheme, themeIds } = tool('lib.js');
const { addApproved } = tool('add.js');
const { build } = tool('build.js');
const { exportStore } = require('../../scripts/export-theme-store');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-store-repo-'));
let folders = 0;
const newFolder = () => { const dir = path.join(temp, String(++folders)); fs.mkdirSync(dir); return dir; };

let passed = 0;
let failed = 0;
async function check(name, fn) {
    try { await fn(); passed++; console.log('  PASS  ' + name); }
    catch (error) { failed++; console.log('  FAIL  ' + name + '\n        ' + String(error && error.message || error).replace(/\n/g, '\n        ')); }
}

const WEBP = Buffer.from('UklGRjAAAABXRUJQVlA4ICQAAABwAQCdASoQABAABUB8JaACdAFAAAD+4cNztWx+Fbqqnr5TAAA=', 'base64');
const theme = (over = {}) => ({
    name: 'Trời Đêm', author: 'Bống', description: 'Xanh đậm, ít chói', type: 'dark', tags: ['Anime', 'Galaxy'],
    colors: { accent: '#ffaacc', textPrimary: '#ffffff', textSecondary: '#dddddd', bgPanel: '#101020', editorBg: '#101020', ...over.colors },
    editor: { base: 'vs-dark', background: '#101020', foreground: '#ffffff', syntax: { keyword: { color: 'ffaacc' } } },
    ...Object.fromEntries(Object.entries(over).filter(([key]) => key !== 'colors')),
});
const sent = (over) => gate.writePackage(theme(over), {});

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const [ALICE, BOB] = ['alice', 'bob'].map(sha256);
const KEY_FRAME = Uint8Array.from([0x82, 0x49, 0x83, 0x42, 0x00, 0x13, 0xf0, 0x0b, 0x30, 0, 0, 1]);   // 320 x 180
const VIDEO = Buffer.from(packages.writeVideo({ width: 320, height: 180, duration: 70, frames: [{ time: 0, data: KEY_FRAME }, { time: 33, data: Uint8Array.from([0x86, 1, 2]) }] }));

/** Takes in an approved theme the way the workflow does; `change` spoils what the server answered. */
function approve(over = {}, { pictures = {}, sender = ALICE, dir = newFolder(), today = '2026-12-24', change = () => { } } = {}) {
    const folder = newFolder();
    const made = theme(over);
    const answer = {
        id: 'f'.repeat(32), themeId: packages.slugOf(made.name) || `theme-${sha256(made.name).slice(0, 10)}`, theme: made, sender,
        files: Object.fromEntries(Object.entries(pictures).map(([kind, bytes]) => [kind, { sha256: sha256(bytes), bytes: bytes.length }])),
    };
    for (const [kind, bytes] of Object.entries(pictures)) fs.writeFileSync(path.join(folder, kind), bytes);
    change(answer, folder);
    fs.writeFileSync(path.join(folder, 'theme.json'), JSON.stringify(answer));
    return { ...addApproved(folder, { dir, today }), dir };
}
const PICTURED = { name: 'Pictured', colors: { appBackground: 'app.webp' } };
const PICTURES = { pictures: { appBackground: WEBP, thumb: WEBP } };

const github = path.join(STORE, '.github');
const workflows = fs.readdirSync(path.join(github, 'workflows')).map(name => {
    const text = fs.readFileSync(path.join(github, 'workflows', name), 'utf8');
    return { name, text, file: yaml.load(text) };
});

(async () => {
    await check('an approved theme becomes a folder that passes the check', () => {
        const { id, problems, dir } = approve();
        assert.deepStrictEqual(problems, []);
        assert.strictEqual(id, 'troi-dem');
        assert.deepStrictEqual(fs.readdirSync(path.join(dir, id)).sort(), ['preview.svg', 'source.json', 'theme.json']);
        const back = readTheme(dir, id);
        assert.deepStrictEqual(back.problems, []);
        assert.deepStrictEqual(back.source, { sender: ALICE, added: '2026-12-24' });
    });

    await check('a theme with pictures keeps them, and the list the app reads names them by content', async () => {
        const { id, dir } = approve(PICTURED, PICTURES);
        assert.deepStrictEqual(fs.readdirSync(path.join(dir, id)).sort(), ['app.webp', 'preview.svg', 'source.json', 'theme.json', 'thumb.webp']);
        const out = path.join(newFolder(), 'site');
        assert.strictEqual(build(dir, out), 1);
        const { themes, dropped } = gate.readIndex(fs.readFileSync(path.join(out, 'index.json')));
        assert.strictEqual(dropped, 0);
        const { sha256 } = themes[0].images.appBackground;
        assert.ok(fs.readFileSync(path.join(out, 'files', sha256 + '.webp')).equals(WEBP));
        assert.strictEqual(fs.readdirSync(path.join(out, 'files')).length, 1);
    });

    await check('a video is published under its own ending', () => {
        const { id, dir, problems } = approve({ colors: { appBackground: 'app.webm' } }, { pictures: { appBackground: VIDEO, thumb: WEBP } });
        assert.deepStrictEqual(problems, []);
        assert.ok(fs.readFileSync(path.join(dir, id, 'app.webm')).equals(VIDEO));
        const out = path.join(newFolder(), 'site');
        build(dir, out);
        assert.deepStrictEqual(fs.readdirSync(path.join(out, 'files')).sort(), [`${sha256(VIDEO)}.webm`, `${sha256(WEBP)}.webp`].sort());
        assert.strictEqual(gate.readIndex(fs.readFileSync(path.join(out, 'index.json'))).themes.length, 1);
    });

    await check('an answer that is not what was approved adds nothing', () => {
        const evil = '`x` $(id) ${{ secrets.X }}';
        const other = Buffer.from(WEBP); other[40] ^= 1;
        const changes = {
            'a script in a colour': answer => { answer.theme.colors.accent = 'url(https://evil.example)'; },
            'a value nobody knows': answer => { answer.theme[evil] = evil; },
            'another picture': (_, folder) => fs.writeFileSync(path.join(folder, 'thumb'), other),
            'half a picture': (_, folder) => fs.writeFileSync(path.join(folder, 'thumb'), WEBP.subarray(0, 40)),
            'a page as picture': (answer, folder) => { const page = Buffer.from('<html>'.repeat(9)); fs.writeFileSync(path.join(folder, 'thumb'), page); answer.files.thumb = { sha256: sha256(page), bytes: page.length }; },
            'a picture too few': answer => { delete answer.files.thumb; },
        };
        for (const [what, change] of Object.entries(changes)) {
            const { id, problems, dir } = approve(PICTURED, { ...PICTURES, change });
            assert.ok(!id && problems.length, what);
            assert.deepStrictEqual(themeIds(dir), [], what);
        }
        const dir = newFolder();
        for (const change of [answer => { answer.themeId = '../../.github'; }, answer => { answer.themeId = evil; }, answer => { answer.themeId = 'everforest'; }, answer => { answer.sender = null; }, answer => { answer.sender = evil; }]) {
            assert.throws(() => approve({}, { dir, change }), /not an answer of the server/);
        }
        assert.deepStrictEqual(themeIds(dir), []);
    });

    await check('nobody replaces somebody else\'s theme; its maker can', () => {
        const { dir } = approve();
        assert.match(approve({ description: 'Mine now' }, { dir, sender: BOB }).problems[0], /already a theme with this name/);
        assert.match(approve({ name: 'troi dem' }, { dir, sender: BOB }).problems[0], /already a theme with this name/, 'the same name without its accents');
        assert.strictEqual(readTheme(dir, 'troi-dem').theme.description, 'Xanh đậm, ít chói');
        assert.strictEqual(approve({ description: 'Mới hơn' }, { dir, today: '2027-01-05' }).id, 'troi-dem');
        const { theme: now, source } = readTheme(dir, 'troi-dem');
        assert.strictEqual(now.description, 'Mới hơn');
        assert.strictEqual(source.added, '2026-12-24', 'an update does not jump to the front');
    });

    await check('a theme of our own cannot be replaced from outside', () => {
        const dir = newFolder();
        writeTheme(dir, 'troi-dem', { ...gate.readPackage(sent()), source: { sender: null, added: '2026-12-01' } });
        assert.match(approve({}, { dir }).problems[0], /already a theme/);
    });

    await check('a name without Latin letters gets a folder of its own, the same for an update', () => {
        const { id, dir } = approve({ name: '桜の夜' });
        assert.match(id, /^theme-[0-9a-f]{10}$/);
        assert.deepStrictEqual(readTheme(dir, id).problems, []);
        assert.strictEqual(approve({ name: '桜の夜', description: 'x' }, { dir }).id, id);
        assert.match(approve({ name: 'CON' }).id, /^theme-/, 'a name Windows cannot create');
    });

    await check('a theme folder changed by hand is caught', () => {
        const spoil = {
            'a script beside it': (dir) => fs.writeFileSync(path.join(dir, 'run.js'), 'alert(1)'),
            'a folder in it': (dir) => fs.mkdirSync(path.join(dir, 'more')),
            'a colour that loads a page': (dir) => rewrite(dir, 'theme.json', t => { t.colors.accent = 'url(https://example.com)'; }),
            'colours the preview does not show': (dir) => rewrite(dir, 'theme.json', t => { t.colors.accent = '#00ff00'; }),
            'another drawing as preview': (dir) => fs.writeFileSync(path.join(dir, 'preview.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>'),
            'a picture the theme does not name': (dir) => fs.writeFileSync(path.join(dir, 'app.webp'), WEBP),
            'a video the theme does not name': (dir) => fs.writeFileSync(path.join(dir, 'app.webm'), VIDEO),
            'a picture that is none': (dir) => fs.writeFileSync(path.join(dir, 'app.webp'), '<html>'),
            'no word on who sent it': (dir) => fs.rmSync(path.join(dir, 'source.json')),
            'no colours': (dir) => fs.rmSync(path.join(dir, 'theme.json')),
        };
        for (const [what, change] of Object.entries(spoil)) {
            const { dir, id } = approve();
            change(path.join(dir, id));
            assert.ok(readTheme(dir, id).problems.length, what);
            assert.throws(() => build(dir, path.join(temp, 'never')), undefined, what);
        }
        assert.ok(!fs.existsSync(path.join(temp, 'never')));
    });

    await check('a folder with a name of its own, or a file among the themes, is caught', async () => {
        for (const name of ['Troi-Dem', 'troi--dem', '-x', 'a'.repeat(41)]) {
            const { dir, id } = approve();
            fs.renameSync(path.join(dir, id), path.join(dir, name));
            assert.ok(readTheme(dir, name).problems.length, name);
        }
        const { dir } = approve();
        fs.writeFileSync(path.join(dir, 'readme'), 'hi');
        assert.throws(() => build(dir, path.join(temp, 'never')));
    });

    await check('line ends changed by Git on Windows do not matter', async () => {
        const { dir, id } = approve();
        for (const name of ['theme.json', 'source.json', 'preview.svg']) {
            const file = path.join(dir, id, name);
            fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/\n/g, '\r\n'));
        }
        assert.deepStrictEqual(readTheme(dir, id).problems, []);
    });

    await check('one bad theme stops the site from being made, and the old one stays', async () => {
        const { dir, id } = approve();
        const out = path.join(newFolder(), 'site');
        build(dir, out);
        const before = fs.readFileSync(path.join(out, 'index.json'), 'utf8');
        rewrite(path.join(dir, id), 'theme.json', t => { t.colors.accent = 'red; } body {'; });
        assert.throws(() => build(dir, out), /troi-dem/);
        assert.strictEqual(fs.readFileSync(path.join(out, 'index.json'), 'utf8'), before);
    });

    await check('the same themes give the same list, and a change gives a new rev', async () => {
        const { dir, id } = approve();
        const site = (name) => { const out = path.join(newFolder(), name); build(dir, out); return fs.readFileSync(path.join(out, 'index.json'), 'utf8'); };
        const first = site('a');
        assert.strictEqual(site('b'), first);
        approve({ colors: { accent: '#ffaacd' } }, { dir, today: '2027-02-02' });
        const [before, after] = [first, site('c')].map(text => JSON.parse(text).themes[0]);
        assert.strictEqual(after.id, id);
        assert.notStrictEqual(after.rev, before.rev);
    });

    await check('the themes that come with the repository pass', () => {
        const dir = path.join(STORE, 'themes');
        const ids = themeIds(dir);
        assert.ok(ids.length > 0);
        for (const id of ids) assert.deepStrictEqual(readTheme(dir, id).problems, [], id);
    });

    await check('the exported repository works on its own, and a second export leaves its themes alone', () => {
        const dir = newFolder();
        exportStore(dir);
        const run = (...args) => execFileSync(process.execPath, args, { cwd: dir, encoding: 'utf8' });
        const ids = themeIds(path.join(STORE, 'themes'));
        assert.strictEqual(run('tools/check.js').match(/^ok /gm).length, ids.length);
        run('tools/build.js', path.join(dir, 'site'));
        const built = path.join(newFolder(), 'site');
        build(path.join(STORE, 'themes'), built);
        const list = (out) => fs.readFileSync(path.join(out, 'index.json'), 'utf8');
        assert.strictEqual(list(path.join(dir, 'site')), list(built), 'the same site as from here');
        for (const file of fs.readdirSync(path.join(dir, 'tools'), { recursive: true })) {
            if (file.endsWith('.js')) assert.ok(!/require\('electron'\)/.test(fs.readFileSync(path.join(dir, 'tools', file), 'utf8')), file);
        }

        fs.writeFileSync(path.join(dir, 'sent.json'), sent({ name: 'Sent In' }));
        run('tools/add.js', 'sent.json');
        fs.rmSync(path.join(dir, 'themes', ids[0]), { recursive: true });
        fs.writeFileSync(path.join(dir, 'tools', 'gate', 'bundled.json'), '[]');
        exportStore(dir);
        assert.deepStrictEqual(themeIds(path.join(dir, 'themes')), [...ids.slice(1), 'sent-in'].sort());
        assert.ok(JSON.parse(fs.readFileSync(path.join(dir, 'tools', 'gate', 'bundled.json'), 'utf8')).length > 1);
    });

    await check('everything its pages show or link to is there, the drawings of the app\'s README too', () => {
        const dir = newFolder();
        exportStore(dir);
        const raw = 'https://raw.githubusercontent.com/QuangquyNguyenvo/';
        for (const page of ['README.md', 'MAINTAINING.md']) {
            const text = fs.readFileSync(path.join(dir, page), 'utf8');
            const names = [...text.matchAll(/(?:src|srcset|href)="([^"# ]+)|\]\(([^)#]+)\)/g)].map(found => found[1] || found[2]);
            for (const name of new Set(names)) {
                const form = /\/sameko-themes\/issues\/new\?template=(.+)$/.exec(name)?.[1];
                const file = form ? path.join(dir, '.github/ISSUE_TEMPLATE', form)
                    : name.startsWith(raw) ? name.slice(raw.length).replace(/^Sameko-Dev-CPP\/main/, ROOT).replace(/^sameko-themes\/main/, dir)
                        : /^https:/.test(name) ? null : path.join(dir, name);
                assert.ok(!file || fs.existsSync(file), `${page}: ${name}`);
            }
        }
    });

    // The workflows cannot run here. What a mistake in them would cost is checked instead.
    const form = (name) => yaml.load(fs.readFileSync(path.join(github, 'ISSUE_TEMPLATE', name + '.yml'), 'utf8'));

    await check('workflows: pinned actions, no more rights than needed, no text of strangers in a command', () => {
        for (const { name, text, file } of workflows) {
            assert.ok(file.permissions, `${name}: rights are not limited`);
            assert.ok(Object.values(file.permissions).every(right => right === 'read'), `${name}: rights for every job`);
            assert.ok(!/pull_request_target|workflow_run/.test(text), `${name}: runs strangers' code with rights`);
            assert.ok(!('pull_request' in file.on), `${name}: the maintainer would have to start it on every approved theme`);
            for (const job of Object.values(file.jobs)) {
                assert.ok(job['timeout-minutes'], name);
                for (const step of job.steps) {
                    if (step.uses) assert.match(step.uses, /^actions\/[\w-]+@[0-9a-f]{40}$/, name);
                    if (step.uses?.startsWith('actions/checkout')) assert.strictEqual(step.with['persist-credentials'], false, name);
                    assert.ok(!step.run?.includes('${{'), `${name}: ${step.run}`);
                    // The step that reads the file has no token to lose.
                    if (step.run?.includes('tools/')) assert.ok(!/token|secrets/.test(JSON.stringify([step.env, job.env, file.env])), name);
                }
            }
        }
        assert.strictEqual(workflows.length, 3);
    });

    await check('the workflow, the server and the app agree on names', () => {
        const { file } = workflows.find(({ name }) => name === 'approved.yml');
        const server = fs.readFileSync(path.join(ROOT, 'theme-server', 'api.mjs'), 'utf8');
        const { THEME_STORE } = require('../../app/shared/constants');
        assert.ok(server.includes('/actions/workflows/approved.yml/dispatches'));
        assert.ok(server.includes(`inputs: { ${Object.keys(file.on.workflow_dispatch.inputs)}: id }`));
        assert.strictEqual(file.jobs.add.env.SERVER, THEME_STORE.SERVER + '/publish');
        const fetched = /\['(.+?)'\]\.filter/.exec(file.jobs.add.steps.find(({ name }) => name === 'Fetch the theme').run)[1];
        assert.deepStrictEqual(fetched.split("', '"), Object.keys(packages.IMAGES));
        assert.ok(form('report-theme').body.some(part => part.id === 'theme'), 'the app fills in this field');
        const service = fs.readFileSync(path.join(ROOT, 'app', 'services', 'theme-store.js'), 'utf8');
        assert.ok(service.includes('template=report-theme.yml&theme='));
    });

    fs.rmSync(temp, { recursive: true, force: true });
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exitCode = failed ? 1 : 0;
})();

function rewrite(dir, name, change) {
    const file = path.join(dir, name);
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    change(value);
    fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}
