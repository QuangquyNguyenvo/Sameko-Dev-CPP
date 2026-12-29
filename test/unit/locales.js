#!/usr/bin/env node
'use strict';

/*
 * The translations (src/renderer/locales/*.js): every entry can be reached, says as much as the
 * English one, and leaves text alone that is not the app's (compiler messages, names).
 *   node test/unit/locales.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const I18n = require('../../src/renderer/i18n');
const { checker } = require('../helpers/app');

const LANGS = ['vi', 'zh-CN'];
const file = lang => path.join(__dirname, `../../src/renderer/locales/${lang}.js`);
LANGS.forEach(lang => require(file(lang)));
const strings = Object.fromEntries(LANGS.map(lang => [lang, Object.assign({}, ...I18n._strings[lang])]));

/** Kept in English in Vietnamese: dev words, names, and what a program log prints. */
const ENGLISH_IN_VIETNAMESE = [
    'Actual', 'Expected', 'Expected...', 'Expected output...', 'INPUT', 'Stderr', 'seed', 'Variables', 'Fast I/O', 'File I/O', 'Vector 2D',
    'Fetched Problems', 'Logo', 'Menu', 'Anime', 'Pastel', 'Game', 'Neon', 'Test {0}: {1}', 'Build: {0}ms', 'Compile: {0}ms', '{#0} test | {1} | {2}',
];
/** As the page shows an entry copied from HTML. */
const plain = text => text.replace(/&#10;/g, '\n').replace(/&copy;/g, '©').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const places = text => [...new Set((text.match(/\{#?\d+\}/g) || []).map(place => place.replace('#', '')))].sort();

(async () => {
    const t = checker();
    for (const lang of LANGS) {
        await t.check(`${lang}: no key twice`, () => {
            const seen = new Map();
            fs.readFileSync(file(lang), 'utf8').split(/\r?\n/).forEach((line, i) => {
                const key = /^\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')\s*:/.exec(line)?.[1];
                if (!key) return;
                const text = new Function(`return ${key}`)();
                assert.ok(!seen.has(text), `${text}: lines ${seen.get(text)} and ${i + 1}`);
                seen.set(text, i + 1);
            });
            assert.ok(seen.size > 1500, 'the entries were found');
        });
        await t.check(`${lang}: the same values in the text and its translation`, () => {
            for (const [key, value] of Object.entries(strings[lang])) {
                const lost = places(key).filter(place => !places(value).includes(place));
                // The plural s of English is no value of the sentence.
                const plural = lost.filter(place => key.includes(`line${place}`));
                assert.deepEqual(lost, plural, key);
                assert.deepEqual(places(value).filter(place => !places(key).includes(place)), [], key);
            }
        });
        await t.check(`${lang}: each text finds its own translation`, () => {
            I18n.lang = lang;
            const wrong = [];
            for (const [key, value] of Object.entries(strings[lang])) {
                for (const sample of [n => 7 + Number(n), n => `x${n}.cpp`]) {
                    const fill = text => text.replace(/\{(#?)(\d+)\}/g, (all, number, n) => (number ? 7 + Number(n) : sample(n)));
                    const number = Object.fromEntries([...key.matchAll(/\{(#?)(\d+)\}/g)].map(([, mark, n]) => [n, mark]));
                    const want = value.replace(/\{(\d+)\}/g, (all, n) => (number[n] ? 7 + Number(n) : sample(n)));
                    const got = I18n.t(plain(fill(key)));
                    if (I18n._norm(got) !== I18n._norm(plain(want))) wrong.push([fill(key), got]);
                }
            }
            assert.deepEqual(wrong, []);
        });
        await t.check(`${lang}: text that is not the app's stays as it is`, () => {
            I18n.lang = lang;
            for (const text of [
                "main.cpp: In function 'int main()':\nmain.cpp:4:5: error: 'x' was not declared in this scope\n    4 |     x = 1 and 2;\n      |     ^",
                "a.cpp:2:1: error: expected ';' before '}' token and more",
                'undefined reference to `solve(int, int)\'\ncollect2.exe: error: ld returned 1 exit status',
                'Romeo and Juliet', 'A and B', 'Two Sum and Three Sum', 'solution_final (2).cpp', '1 2 3\n4 5 6', 'fatal: strange error', 'My selected',
            ]) assert.equal(I18n.t(text), text);
        });
    }
    await t.check('both languages have the same texts', () => {
        const missing = (from, to) => Object.keys(strings[from]).filter(key => !Object.hasOwn(strings[to], key));
        assert.deepEqual(missing('vi', 'zh-CN'), []);
        assert.deepEqual(missing('zh-CN', 'vi').sort(), [...ENGLISH_IN_VIETNAMESE].sort());
    });
    t.finish();
})();
