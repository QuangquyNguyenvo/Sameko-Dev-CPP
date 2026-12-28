'use strict';

// Thousands of made-up cases, new ones on every run, for the two places where a mistake costs most:
// the judge (a wrong AC or WA) and the gate for strangers' themes. Each case is held against a rule
// that must always be true, or against an obvious slow version, the way a stress test does it.
//   SEED=<number> node test/unit/random-checks.js    repeats a run

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { compareOutputs, normalizeOutput } = require('../../app/shared/judge');
const packages = require('../../app/shared/theme-package');
const { definitions, tags } = require('../../src/renderer/ui/theme-tokens');

const SEED = Number(process.env.SEED) || Math.floor(Math.random() * 2 ** 31);
let state = SEED;
/** The next number of the run, 0 to 1 (mulberry32). */
function random() {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
}
const int = (n) => Math.floor(random() * n);
const pick = (list) => list[int(list.length)];

let passed = 0;
let failed = 0;
function check(name, times, fn) {
    let n = 0;
    try { for (; n < times; n++) fn(); passed++; console.log(`  PASS  ${name} (${times} cases)`); }
    catch (error) { failed++; console.log(`  FAIL  ${name}\n        SEED=${SEED}, case ${n + 1}: ${String(error.message).replace(/\n/g, '\n        ')}`); }
}

// ---------------------------------------------------------------- the judge
/** A decimal as a whole number of 10^-12, so that nothing here is rounded. */
function exact(word) {
    const [, sign, whole, part = '', power = '0'] = /^([+-]?)(\d*)\.?(\d*)(?:[eE]([+-]?\d+))?$/.exec(word);
    const digits = BigInt((whole + part) || '0') * 10n ** BigInt(12 - part.length + Number(power));
    return sign === '-' ? -digits : digits;
}
const isNumber = (word) => /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(word);
const size = (value) => (value < 0n ? -value : value);
/** The rule in words: the same text, or a real number off by a millionth, of itself or of 1. */
function sameWord(actual, expected) {
    if (actual === expected) return true;
    if (!isNumber(actual) || !isNumber(expected) || !/[.eE]/.test(expected) || /999/.test(actual + expected)) return false;
    const off = size(exact(actual) - exact(expected));
    return off * 1000000n <= 10n ** 12n || off * 1000000n <= size(exact(expected));
}
const sameWords = (actual, expected) => actual.length === expected.length && actual.every((word, i) => sameWord(word, expected[i]));

// No two are a millionth apart to the last digit: there the rounding of doubles may decide.
const WORDS = ['1', '01', '2', '-1', '0', '-0', '1.0', '1.0000001', '1.00001', '1.000002', '1e0', '.5', '0.5', '0.5000004', '1e-7', '1e6', '1000000.4', '1000003.5', '1000000.0',
    '1e999', '-1e999', 'inf', 'nan', '0x1', '1e', '.', 'YES', 'yes', 'No', 'NO', 'x', 'ư', 'Ư'];
const GAPS = [' ', '\n', '\r\n', '  ', '\t', ' \n\n', '\r'];
const spread = (words) => pick(['', ...GAPS]) + words.map((word, i) => (i ? pick(GAPS) : '') + word).join('') + pick(['', ...GAPS]);
const some = (max) => Array.from({ length: int(max) }, () => pick(WORDS));

check('the judge agrees with the rule written out slowly', 40000, () => {
    const expected = some(5);
    const actual = expected.map(word => (random() < 0.25 ? pick(WORDS) : word));
    if (random() < 0.1) actual.push(pick(WORDS));
    if (random() < 0.1) actual.pop();
    const [a, e] = [spread(actual), spread(expected)];
    assert.strictEqual(compareOutputs(a, e).matched, sameWords(actual, expected), JSON.stringify([a, e]));
    const low = (words) => words.map(word => word.toLowerCase());
    assert.strictEqual(compareOutputs(a, e, 'nocase').matched, sameWords(low(actual), low(expected)), 'nocase ' + JSON.stringify([a, e]));
});

check('a real number is right up to a millionth, and no further', 40000, () => {
    const scale = 10 ** int(7);
    const value = (random() * 2 - 1) * scale;
    const allowed = 1e-6 * Math.max(1, Math.abs(value));
    const expected = value.toFixed(9);
    const near = (value + pick([-1, 1]) * allowed * random() * 0.98).toFixed(9);
    const far = (value + pick([-1, 1]) * allowed * (1.02 + random() * 5)).toFixed(9);
    assert.ok(compareOutputs(near, expected).matched, `${near} for ${expected}`);
    assert.ok(!compareOutputs(far, expected).matched, `${far} for ${expected}`);
});

check('a number too large to hold matches only itself', 2000, () => {
    const huge = pick(['1e999', '-1e999', '2.5e400', '1' + '0'.repeat(400) + '.0']);
    const other = pick(['1', '0.0', '1e999', '-1e999', '1e308', '3e500', 'inf']);
    assert.strictEqual(compareOutputs(other, huge).matched, other === huge, `${other} for ${huge}`);
    assert.strictEqual(compareOutputs(huge, other).matched, other === huge, `${huge} for ${other}`);
});

check('"lines" forgives spaces at the end of a line and around it all, nothing else', 20000, () => {
    const lines = Array.from({ length: 1 + int(4) }, () => some(3).join(' '));
    const text = lines.join('\n');
    const loose = lines.map(line => line + ' '.repeat(int(3))).join(pick(['\n', '\r\n', '\r'])) + pick(['', '\n', '\n\n']);
    assert.ok(compareOutputs(loose, text, 'lines').matched, JSON.stringify([loose, text]));
    assert.strictEqual(normalizeOutput(normalizeOutput(loose)), normalizeOutput(loose));
    const at = int(lines.length);
    const changed = lines.with(at, 'q' + lines[at]).join('\n');
    assert.ok(!compareOutputs(changed, text, 'lines').matched, JSON.stringify([changed, text]));
    assert.ok(!compareOutputs('a\n\nb ' + text, 'a\nb ' + text, 'lines').matched, 'an empty line more');
});

// ---------------------------------------------------------------- the gate
const gate = packages.createThemePackage({ definitions, tags: Object.keys(tags), bundled: ['assets/backgrounds/a.webp'] });
const GOOD = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'theme-server', 'themes', 'tokyo-night', 'theme.json'), 'utf8'));
const NASTY = ['url(https://evil.test/x)', 'var(--x, url(https://evil.test))', '#fff;background:url(//evil.test)', '<img src=x onerror=alert(1)>', 'https://evil.test/a.png',
    ['#fff'], { toString: 1 }, null, 1e9, -1, NaN, true, 'rgba(0,0,0,.5) url(//evil.test)', '//evil.test', '#fff\n@import "//evil.test"', '#ffffff/**/', '#fffffff ', 'evil.test', 'evil\u202e', '../evil', 'app.webm\0'];
const KEYS = ['evil', 'css', 'constructor', 'toString', 'images', '--evil', 'evil;}'];
const pathsOf = (value, at = []) => (value && typeof value === 'object' ? Object.entries(value).flatMap(([key, inner]) => [[...at, key], ...pathsOf(inner, [...at, key])]) : []);
const PATHS = pathsOf(GOOD);

assert.deepStrictEqual(gate.checkTheme(GOOD), { theme: GOOD, problems: [] }, 'the theme they all start from is a good one');

check('a hostile value is named as a problem, and never comes out', 15000, () => {
    const theme = structuredClone(GOOD);
    const spot = pick(PATHS);
    const parent = spot.slice(0, -1).reduce((value, key) => value[key], theme);
    const isNew = random() < 0.2 && !Array.isArray(parent);
    const value = pick(NASTY);
    parent[isNew ? pick(KEYS) : spot.at(-1)] = value;
    const { theme: out, problems } = gate.checkTheme(theme);
    const what = `${spot.join('.')} = ${JSON.stringify(value)}`;
    // A number may stand where a number belongs, and nowhere else is any of these right.
    const kept = typeof value === 'number' && ['opacity', 'blur', 'brightness'].includes(definitions[spot.at(-1)]?.type) && value >= 0 && value <= 200;
    // Some of the texts are fine in a name or a description, and `inherit` may be true.
    const isWords = !isNew && spot.length === 1 && ['name', 'author', 'description'].includes(spot[0]);
    const isTrue = value === true && spot.at(-1) === 'inherit';
    const isList = Array.isArray(value) && spot.at(-1) === 'bracketPairs';
    if (!kept && !isWords && !isTrue && !isList) assert.ok(problems.length, what);
    assert.ok(!/evil|url\(|<|@import|\/\/|\u202e/i.test(JSON.stringify(out)), what);
    // What was let through is let through again, unchanged: the next check on its way finds nothing new.
    if (!problems.length) assert.deepStrictEqual(gate.checkTheme(out), { theme: out, problems: [] }, what);
    if (random() < 0.1) assert.ok(!/evil|url\(/.test(JSON.stringify(gate.checkTheme(theme, { allowUnknown: true }).theme)), what);
});

// ---------------------------------------------------------------- the video
const HEAD_BYTES = packages.writeVideo({ width: 16, height: 16, duration: 1, frames: [] }).length;
/** Frames as the encoder gives them, without a picture in them: the gate looks at their first bytes only. */
function someVideo() {
    const width = 16 + int(1900);
    const height = 16 + int(1900);
    let time = 0;
    const frames = Array.from({ length: 2 + int(6) }, (_, i) => {
        const isKey = i === 0 || random() < 0.2;
        const data = Uint8Array.from({ length: 12 + int(20) }, () => int(256));
        const [w, h] = [width - 1, height - 1];
        if (isKey) data.set([0x82, 0x49, 0x83, 0x42, w >> 12, (w >> 4) & 255, ((w & 15) << 4) | (h >> 12), (h >> 4) & 255, (h & 15) << 4]);
        else data[0] = 0x86;
        const frame = { time, data };
        time += 1 + int(100);
        return frame;
    });
    return { width, height, duration: time, frames };
}

check('a video the app made is taken, and says its size and length', 3000, () => {
    const video = someVideo();
    const { width, height, duration } = video;
    assert.deepStrictEqual(packages.checkVideo(packages.writeVideo(video)), { width, height, duration });
});

check('bytes put into a video, taken out of it or added behind it are found', 20000, () => {
    const bytes = Buffer.from(packages.writeVideo(someVideo()));
    const at = random() < 0.3 ? bytes.length : int(bytes.length + 1);
    const more = Buffer.from(Array.from({ length: 1 + int(12) }, () => int(256)));
    const cutTo = Math.min(bytes.length, at + 1 + int(12));
    const changed = random() < 0.5 || at === bytes.length ? Buffer.concat([bytes.subarray(0, at), more, bytes.subarray(at)]) : Buffer.concat([bytes.subarray(0, at), bytes.subarray(cutTo)]);
    assert.throws(() => packages.checkVideo(changed), Error, `at ${at} of ${bytes.length}`);
});

check('a changed head is found, but for its size and length, which stay within the limits', 20000, () => {
    const video = someVideo();
    const bytes = packages.writeVideo(video);
    const at = int(HEAD_BYTES);
    bytes[at] ^= 1 + int(255);
    let about;
    try { about = packages.checkVideo(bytes); } catch (_) { return; }
    assert.deepStrictEqual([about.width, about.height], [video.width, video.height], 'the frames have the size the head gives');
    assert.ok(about.duration !== video.duration && about.duration <= packages.VIDEO.maxMs, `byte ${at}`);
});

console.log(`\n${passed} passed, ${failed} failed (SEED=${SEED})`);
process.exitCode = failed ? 1 : 0;
