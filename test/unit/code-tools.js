#!/usr/bin/env node
'use strict';

/*
 * Tools that rewrite the user's code must not change what it does. Random code and random header
 * libraries, with the real AStyle and g++ as the judges:
 *   Format Code        moves white space only, and nothing inside a raw string
 *   one-file source    preprocesses to the same program as the files it was made from
 *   Add Prototypes     the file still compiles, a second run adds nothing, CRLF makes no difference
 *   node test/unit/code-tools.js [seed]
 */

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { checker } = require('../helpers/app');

const load = Module._load;
Module._load = function (request, ...rest) {
    if (request === 'electron') return { app: { getPath: () => os.tmpdir(), isPackaged: false, on() { } } };
    return load.call(this, request, ...rest);
};
const { hiddenRanges, withRawStringsOf } = require('../../app/shared/cpp-text');
const { formatCode, checkAStyle } = require('../../app/services/formatter/astyle');
const { STYLE_ARGS } = require('../../app/services/formatter/styles');
const { bundleIncludes } = require('../../app/services/competitive/source-bundler');
const Prototypes = require('../../src/features/suggestions/function-prototypes');

let seed = Number(process.argv[2] || process.env.SEED) || 20261229;
console.log(`  (seed ${seed})`);
const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const pick = list => list[Math.floor(random() * list.length)];
const times = (n, make) => Array.from({ length: n }, (_, i) => make(i));

const GPP = [path.join(__dirname, '../../Sameko-GCC/bin/g++.exe'), 'g++'].find(file => spawnSync(file, ['--version']).status === 0);
const env = { ...process.env, PATH: path.dirname(GPP || '') + path.delimiter + process.env.PATH };
const gpp = (args, input) => spawnSync(GPP, args, { env, input, encoding: 'utf8' });

async function main() {
    const t = checker();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-code-'));

    await t.check('comments, strings, raw strings and numbers are told apart', async () => {
        // Pieces of known kind in random order: the hidden ranges are exactly the comments and raw strings.
        const pieces = [
            ['x', 0], ["1'000", 0], ["'\"'", 0], ["'\\''", 0], ['"// no"', 0], ['"/* \\" R\\"("', 0], ["0x1F'FF", 0], ["case'{'", 0], ["1'0", 0], ['R', 0], ['MYR"(x)"', 0],
            ['// it\'s "one"', 1, '\n'], ['// goes on \\\n#include "a"', 1, '\n'], ['/* a\n#if " */', 1], ['R"(\n// )"', 1], ['u8R"--(a)" )--"', 1], ['LR"(")"', 1],
        ];
        for (let i = 0; i < 4000; i++) {
            let text = '';
            const want = [];
            for (const [piece, hidden, end = pick([' ', '\n', ';', '\r\n'])] of times(6, () => pick(pieces))) {
                if (hidden) want.push([text.length, text.length + piece.length]);
                text += piece + end;
            }
            assert.deepEqual(hiddenRanges(text), want, JSON.stringify(text));
            // Whatever a formatter does to white space, the raw strings come back.
            const mangled = text.replace(/R"(-*)\(([^]*?)\)\1"/g, (all, mark, body) => (want.length ? `R"${mark}(${body.replace(/\n/g, '\n   $&')})${mark}"` : all));
            assert.equal(withRawStringsOf(text, mangled), text);
        }
        assert.equal(withRawStringsOf('R"(a)" R"(b)"', 'R"(a)"'), null);
        assert.equal(withRawStringsOf('x', 'x R"(b)"'), null);
    });

    if (checkAStyle().available) await t.check('Format Code moves white space only, in every style', async () => {
        const statement = depth => {
            const inner = () => (depth > 0 ? statement(depth - 1) : pick(['c++;', 'd++;', 'f(x);', '{ c++; d++; }', ';']));
            return pick([
                () => inner(), () => `if (p) ${inner()}`, () => `if (p) { ${inner()} } else ${inner()}`,
                () => `rep(i, 0, n) ${inner()}`, () => `for (int j = 0; j < i; j++) ${inner()}`, () => `while (q) { ${inner()} ${inner()} }`,
                () => 'if (p) rep(i, 0, n) if (i % 2) c++; else d++;', () => 'if (p) rep(i, 0, n) for (int j = 0; j < i; j++) c++;',
                () => `switch (x) { case 1: ${inner()} break; default: ${inner()} }`,
            ])();
        };
        const RAW = ['return R"(\n3 4\n  1 2  \n)";', 'auto s = u8R"x(\n\t{ if (\n)x";', 'puts(R"($& $1 \' " //)");'];
        const bare = text => text.replace(/\s+/g, '');
        const raws = text => text.match(/(?:u8)?R"(x?)\([^]*?\)\1"/g) || [];
        const jobs = Object.keys(STYLE_ARGS).flatMap(style => times(5, () => ({
            style, code: `#define rep(i, a, b) for (int i = a; i < b; i++)\n${times(3, i => `int f${i}() {\n${times(3, () => statement(2)).join('\n')}\n${random() < 0.5 ? pick(RAW) + '\n' : ''}}\n`).join('')}`,
        })));
        while (jobs.length) {
            await Promise.all(jobs.splice(0, 6).map(async ({ style, code }) => {
                const text = random() < 0.5 ? code : code.replace(/\n/g, '\r\n');
                const result = await formatCode(text, style);
                assert.equal(result.success, true, result.error);
                assert.equal(bare(result.code), bare(text), `${style}\n${text}\n->\n${result.code}`);
                assert.deepEqual(raws(result.code), raws(text), style);
            }));
        }
    });

    if (GPP) await t.check('the one-file source is the same program, whatever the judge defines', async () => {
        const preprocess = (file, defines) => {
            const r = gpp(['-E', '-P', ...defines.map(d => '-D' + d), file]);
            assert.equal(r.status, 0, r.stderr);
            return r.stdout.replace(/\s+/g, ' ').trim();
        };
        for (let round = 0; round < 25; round++) {
            const home = path.join(dir, 'lib' + round);
            fs.mkdirSync(home);
            const N = 4;
            const include = i => pick([`#include "h${i}.h"`, `  # include "h${i}.h" // needed`]);
            const block = later => {
                const line = () => (later.length ? include(pick(later)) : 'int none;');
                return pick([
                    () => line(), () => line(), () => `#ifdef LOCAL\n${line()}\n#endif`, () => `#ifdef LOCAL\n${line()}\n#else\n${line()}\n#endif`,
                    () => `#if defined(A) && !defined(LOCAL)\n${line()}\n#elif defined(A)\n${line()}\n#ifdef B\n${line()}\n#endif\n#endif`,
                    () => `/*\n${line()}\n*/`, () => `const char* t${Math.floor(random() * 1e6)} = R"(\n${line()}\n)";`, () => '#define A',
                ])();
            };
            for (let i = 0; i < N; i++) {
                const body = `${times(2, () => block(times(N, j => j).filter(j => j !== i))).join('\n')}\nstruct H${i} {};\n`;
                const once = pick([`#pragma once\n${body}`, `#ifndef H${i}_H\n#define H${i}_H\n${body}#endif\n`, `// a library\n#ifndef H${i}_H\n#define H${i}_H\n${body}#endif // H${i}_H\n`]);
                fs.writeFileSync(path.join(home, `h${i}.h`), (random() < 0.2 ? '\uFEFF' : '') + (random() < 0.3 ? once.replace(/\n/g, '\r\n') : once));
            }
            const source = `${times(4, () => block(times(N, j => j))).join('\n')}\nint main() {}\n`;
            const file = path.join(home, 'main.cpp');
            fs.writeFileSync(file, source);
            const bundled = path.join(dir, `one${round}.cpp`);
            fs.writeFileSync(bundled, bundleIncludes(source, file).source);
            for (const defines of [[], ['LOCAL'], ['A'], ['LOCAL', 'B', 'A']]) {
                assert.equal(preprocess(bundled, defines), preprocess(file, defines), `round ${round}, ${defines}\n${source}\n->\n${fs.readFileSync(bundled, 'utf8')}`);
            }
        }
    });

    await t.check('Add Prototypes: one function at a time', async () => {
        const cases = [
            ['int f(const string s) { return 0; }', 'int f(const string);'],
            ['int f(struct Up n) { return 0; }', 'int f(struct Up);'],
            ['int f(const Up) { return 0; }', 'int f(const Up);'],
            ["int f(int x) { switch (x) { case'{': return 1; } return u8'{' + U'}' + 1'000; }\nint g() { return 1; }", 'int f(int);', 'int g();'],
            ['int f() { return sizeof(LR"(}" {{{)"); }\nint g() { return 1; }', 'int f();', 'int g();'],
            ['struct In { ~In(); };\nIn::~In() {}', null],
            ['struct Low { int x; };\nint f(Low a) { return a.x; }', null, 'f'],
            ['int f(Up a) { return 0; }\nstruct Low {};', 'int f(Up);'],
            ['typedef vector<int> vi;\nint f(vi a) { return 0; }', null, 'f'],
            ['typedef struct { int x; } Pt;\nint f(Pt a) { return 0; }', null, 'f'],
            ['using ld = long double;\nld f() { return 0; }', null, 'f'],
            ['const int N = 5, M = 6;\nint f(int a[N][M]) { return 0; }', null, 'f'],
            ['#define SIZE 7\nint f(int a[][SIZE]) { return 0; }', null, 'f'],
            ['struct Seen { int x; };\nint f(Seen* a) { return 0; }', 'int f(Seen*);'],
            ['#ifdef LOCAL\nint f() { return 0; }\n#else\nint f() { return 1; }\n#endif\nint g() { return 0; }', 'int g();', 'f', 'f'],
            ['extern "C" int f(int x) { return x; }', null, 'f'],
            ['[[noreturn]] void f() { exit(0); }', null, 'f'],
            ['[[nodiscard]] int f() { return 0; }', 'int f();'],
            ['int f(decltype(0) x) { return x; }', null, 'f'],
            ['#define LOG(x) \\\n    if (x) { \\\n        cerr << x;\nint f() { return 0; }', 'int f();'],
        ];
        for (const [below, ...want] of cases) {
            const text = `#include <cstdlib>\n#include <iostream>\n#include <vector>\nusing namespace std;\nstruct Up {};\nstruct Seen;\nint main() { return 0; }\n${below}\n`;
            const got = Prototypes.analyze(text);
            const prototypes = want.filter(line => line?.endsWith(';'));
            assert.deepEqual([got.prototypes, got.skipped], [prototypes, want.filter(line => line && !line.endsWith(';'))], below);
            assert.deepEqual(Prototypes.analyze(text.replace(/\n/g, '\r\n')), got, 'with CRLF: ' + below);
            const done = text.replace('int main()', Prototypes.insertionText(got) + 'int main()');
            assert.deepEqual(Prototypes.analyze(done).prototypes, [], 'a second run: ' + below);
            if (GPP) {
                const r = gpp(['-std=c++20', '-fsyntax-only', '-x', 'c++', '-'], done);
                assert.equal(r.status, 0, `${done}\n${r.stderr.slice(0, 600)}`);
            }
        }
    });

    fs.rmSync(dir, { recursive: true, force: true });
    t.finish();
}

main().catch((err) => { console.error(err); process.exit(1); });
