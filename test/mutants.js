'use strict';

/*
 * Would the tests notice a mistake? Makes one at a time in the code a wrong verdict or a hostile theme
 * would get through, and runs the suites that should fail then. The files on the disk stay as they are:
 * the mistake is put in while the suite loads them.
 *   npm run test:mutants [-- <words in a mutant's file or name>]
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');

const ROOT = path.join(__dirname, '..');

/** file: [suites, [what is broken, the code, what stands there instead]] */
const MUTANTS = {
    'app/shared/judge.js': [['judge', 'random-checks'], [
        ['ten times the tolerance', 'const EPS = 1e-6', 'const EPS = 1e-5'],
        ['a tenth of the tolerance', 'const EPS = 1e-6', 'const EPS = 1e-7'],
        ['no relative error', ' || diff <= EPS * Math.abs(e)', ''],
        ['no absolute error', 'diff <= EPS || ', ''],
        ['integers are compared loosely', '!/[.eE]/.test(expected) || ', ''],
        ['any number is right for a huge one', 'if (!Number.isFinite(a) || !Number.isFinite(e)) return false;', ''],
        ['more output than expected is right', 'matched = !ma && !me; break;', 'matched = !me; break;'],
        ['less output than expected is right', 'matched = !ma && !me; break;', 'matched = !ma; break;'],
        ['nocase minds the case', "mode === 'nocase'", 'false'],
        ['lines is tokens', "if (mode === 'lines')", 'if (false)'],
        ['spaces at the end of a line count', 'line.trimEnd()', 'line'],
        ['a lone CR is no line end', ".replace(/\\r/g, '\\n')", ''],
    ]],
    'app/shared/theme-package.js': [['theme-package', 'random-checks', 'theme-store', 'theme-server'], [
        ['any text is a colour', "matches(HEX_COLOR, value) ||", "typeof value === 'string' ||"],
        ['a colour may be in a list', "typeof value === 'string' && pattern.test(value)", 'pattern.test(value)'],
        ['a colour may have more behind it', '[0-9a-f]{8})$/i;\nconst SYNTAX_COLOR', '[0-9a-f]{8})/i;\nconst SYNTAX_COLOR'],
        ['any shadow', "if (value === 'none') return true;", 'return true;'],
        ['any background', 'bundledFiles.has(value))', 'true)'],
        ['unknown values are not named', "if (!allowUnknown) bad(where, 'is not allowed');", ''],
        ['links in a name', 'else if (LINK.test(value))', 'else if (false)'],
        ['invisible letters in a name', ' || INVISIBLE.test(value)', ''],
        ['any sign in a name', '|| !PLAIN_TEXT.test(value) ', ''],
        ['unreadable text', 'const MIN_CONTRAST = 2.5', 'const MIN_CONTRAST = 0'],
        ['Windows device names as folders', ' && !RESERVED_ID.test(id)', ''],
        ['data behind a picture', '|| 20 + chunk + (chunk & 1) !== bytes.length', ''],
        ['a picture of any size', '|| Math.max(width, height) > limit.maxSide', ''],
        ['any head on a video', 'if (videoHead(about, bytes.length - HEAD.bytes).some((byte, i) => byte !== bytes[i]))', 'if (false)'],
        ['any flags on a frame', 'bytes[at + 8] !== (key ? 0x80 : 0) || ', ''],
        ['a frame longer than the file', ' || end > bytes.length', ''],
        ['a video of any length', ' || duration > VIDEO.maxMs', ''],
        ['a video of any size', 'if (Math.min(width, height) < 16 || Math.max(width, height) > VIDEO.maxSide)', 'if (false)'],
        ['frames of another size than the head says', 'if (key && (key.width !== width || key.height !== height))', 'if (false)'],
        ['frames that go back in time', 'time <= last || ', ''],
        ['a listed picture of any size', ' || bytes > limitOf(theme, kind).maxBytes) return null', ') return null'],
        ['a hash that is a path', '!matches(SHA256, sha256) || ', ''],
    ]],
    'app/services/theme-store.js': [['theme-store'], [
        ['another picture than the approved one', ' || sha256(bytes) !== expected.sha256', ''],
        ['an approved picture is not looked at', 'packages.checkPicture(bytes, kind, entry.theme);', ''],
        ['an endless download', 'if (size > maxBytes) throw', 'if (false) throw'],
        ['a new key for every theme', 'if (/^[0-9a-f]{64}$/.test(key)) return key;', ''],
    ]],
    'theme-server/api.mjs': [['theme-server'], [
        ['any key opens the review', '|| await sha256(given) !== await sha256(secret)', ''],
        ['a key that was never set', 'if (!secret || secret.length < 32 || !given || ', 'if ('],
        ['no key for the review', 'await requireKey(request, env.REVIEW_KEY);', ''],
        ['the theme is not checked', "if (problems.length) throw new Refusal(422, 'problems', { problems: problems.slice(0, 20) });", ''],
        ['the pictures are not checked', 'gate.checkPicture(bytes, kind, sent.theme);', ''],
        ['anybody may add pictures', "if (sent.sender !== sender) throw new Refusal(404, 'not-found');", ''],
        ['anybody may ask about a theme', "if (owner !== sender) throw new Refusal(404, 'not-found');", ''],
        ['somebody else\'s theme can be replaced', 'if (owner && owner.sender !== sender)', 'if (false)'],
        ['no limit for one network', 'if (await count(env, day, who) > LIMITS.perPerson)', 'if (false)'],
        ['no limit for a day', "if (await count(env, day, 'all') > LIMITS.perDay)", 'if (false)'],
        ['no limit for what is stored', 'if (held + bytes > LIMITS.storedBytes)', 'if (false)'],
        ['a body of any length', "if (size > max) { await reader.cancel(); throw new Refusal(413, 'too-large'); }", ''],
        ['a page elsewhere can send', "throw new Refusal(415, 'not-json')", 'void 0'],
        ['another picture than announced', ' || await sha256(bytes) !== sent.files[kind].sha256', ''],
        ['a refused theme can be approved', "    if (state !== 'waiting') throw new Refusal(409, 'closed');", ''],
        ['a decided theme can be refused', "note = ? WHERE id = ? AND state = 'waiting' RETURNING id", 'note = ? WHERE id = ? RETURNING id'],
        ['published although another tab refused it', "bytes, source FROM sent WHERE id = ? AND state = 'waiting'", "bytes, source FROM sent WHERE id = ? AND state <> 'x'"],
        ['approving takes somebody else\'s name', "if (before && before.sender !== sender) throw new Refusal(409, 'taken');", ''],
        ['listed without its pictures', "if (!bytes) throw new Refusal(410, 'gone');\n        await env.FILES.put", 'if (bytes) await env.FILES.put'],
        ['a picture another theme shows is deleted', 'if (!used) await', 'await'],
        ['old pictures stay public', 'if (before) await dropPublic(', 'if (false) await dropPublic('],
        ['pictures of what was taken down stay public', 'await dropPublic(env, publicNames(JSON.parse(gone.theme), JSON.parse(gone.images)));', ''],
        ['any name is looked up as a public picture', "ext && await env.FILES.get(`files/${name}`", "await env.FILES.get(`files/${name}`"],
        ['nobody is watched after a theme was taken down', 'if (gone.sender) await watch(env, gone.sender);', ''],
        ['nobody is watched after a refusal', 'await watch(env, sent.sender);', ''],
        ['a watched sender publishes at once', ".bind(sender).first()) return 'waiting';", '.bind(sender).first()) void 0;'],
        ['the same tag for every list', 'results.map(({ id, rev }) => id + rev).join()', "''"],
        ['another person\'s waiting theme is replaced', "WHERE theme_id = ? AND sender = ? AND id <> ?", 'WHERE theme_id = ? AND ? IS NOT NULL AND id <> ?'],
        ['pictures stay after a refusal', "await dropFiles(env, id, sent.files);\n    return json({ state: 'refused' });", "return json({ state: 'refused' });"],
        ['half a theme is shown to the reviewer', '.every(file => file.here)', '.some(file => file.here)'],
    ]],
};

const { MUTANT } = process.env;
if (require.main !== module && MUTANT) {
    // Loaded with -r in front of a suite: put the mistake into the file as it is read.
    const { file, from, to } = JSON.parse(MUTANT);
    require('node:module').registerHooks({
        load(url, context, next) {
            const loaded = next(url, context);
            if (!url.startsWith('file:') || path.resolve(fileURLToPath(url)) !== path.join(ROOT, file)) return loaded;
            const source = String(loaded.source ?? fs.readFileSync(fileURLToPath(url), 'utf8')).replace(/\r\n/g, '\n');
            return { ...loaded, source: source.replace(from, () => to), shortCircuit: true };
        },
    });
} else if (require.main === module) main();

/** Whether the suite passes, with the mistake or without one. */
function passes(suite, mutant) {
    return new Promise(resolve => {
        const env = { ...process.env, SEED: '1', ...(mutant ? { MUTANT: JSON.stringify(mutant) } : {}) };
        const child = spawn(process.execPath, ['-r', __filename, path.join(__dirname, 'unit', suite + '.js')], { cwd: ROOT, env, stdio: 'ignore' });
        const timer = setTimeout(() => child.kill(), 30000);   // a mistake may also make it run for ever
        child.on('exit', code => { clearTimeout(timer); resolve(code === 0); });
    });
}

async function main() {
    const words = process.argv.slice(2);
    const jobs = Object.entries(MUTANTS).flatMap(([file, [suites, list]]) => list.map(([name, from, to]) => ({ file, suites, name, from, to })))
        .filter(({ file, name }) => !words.length || words.some(word => `${file} ${name}`.includes(word)));
    let bad = 0;
    for (const { file, name, from } of jobs) {
        const found = fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n').split(from).length - 1;
        if (found !== 1) { bad++; console.log(`  FAIL  ${file}: the code of "${name}" is there ${found} times; bring mutants.js up to date`); }
    }
    for (const suite of new Set(jobs.flatMap(({ suites }) => suites))) {
        if (!await passes(suite)) { bad++; console.log(`  FAIL  ${suite} fails without any mistake`); }
    }
    if (bad) { process.exitCode = 1; return; }

    let missed = 0;
    const waiting = [...jobs];
    const work = async () => {
        for (let job = waiting.shift(); job; job = waiting.shift()) {
            const { file, suites, name, from, to } = job;
            let noticed = '';
            for (const suite of suites) if (!noticed && !await passes(suite, { file, from, to })) noticed = suite;
            if (!noticed) missed++;
            console.log(noticed ? `  PASS  ${file}: ${name} (${noticed})` : `  MISSED  ${file}: ${name}`);
        }
    };
    await Promise.all(Array.from({ length: 4 }, work));
    console.log(`\n${jobs.length - missed} of ${jobs.length} mistakes noticed`);
    process.exitCode = missed ? 1 : 0;
}
