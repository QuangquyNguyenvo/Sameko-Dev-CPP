'use strict';

// Read the same grammar the app ships, without an Electron process or compiler.
const assert = require('node:assert/strict');
const { Parser, Language } = require('web-tree-sitter');
const { analyze } = require('../../src/features/code-check/analyzer');

async function main() {
    await Parser.init();
    const parser = new Parser();
    parser.setLanguage(await Language.load(require.resolve('tree-sitter-cpp/tree-sitter-cpp.wasm')));

    function scan(source, incomplete = false) {
        const tree = parser.parse(source);
        try {
            const report = analyze(tree.rootNode, source);
            assert.equal(report.incomplete, incomplete, source);
            return report;
        } finally {
            tree.delete();
        }
    }

    try {
        assert.deepEqual(scan(''), { functions: [], issues: [], calls: [], incomplete: false, conditional: false });
        const calls = scan('int main(){ std::system("x"); obj.system(); scanf(); }').calls;
        assert.deepEqual(calls, [['system', 1, 18], ['scanf', 1, 45]]);
        const raw = scan('int main(){ auto x = R"(abc   \nxyz)"; }');
        assert.deepEqual(raw.issues, []);
        assert.equal(raw.functions[0].cc, 1);
        assert.equal(scan('#ifdef X\nvoid A() {}\n#endif\n').conditional, true);
        const { functions, issues } = scan(`
            #define WHEN(x) if ((x) && 1)
            int declared(int);
            int main() {
                const auto s = R"(if (a || b) scanf " // switch case )";
                // do while ; memset
                int&& data = 1;
                if (data && data || false) { return 1; }
                else if (data and data or false) { return 2; }
                else { return data ? data : 3; }
            }
        `.trimEnd());
        assert.equal(functions.length, 1);
        assert.equal(functions[0].cc, 8);
        assert.equal(functions[0].depth, 1);
        assert.deepEqual(issues, []);
        console.log('  PASS  ignores comments, strings, declarations, macros and reference types');

        const cases = Array.from({ length: 20 }, (_, i) => 'case ' + i + ': break;').join('\n');
        const choice = scan('void Choose(int x) { switch(x) {' + cases + ' default: return;} }').functions[0];
        assert.deepEqual([choice.cc, choice.cca, choice.depth], [21, 2, 1]);
        const flow = scan(`
            void Run() {
                for (;;) { for (auto x : xs) { do { while (x) { if (x) {} } } while(0); } }
                try { if (x) {} } catch (...) { if (x) {} }
            }
        `).functions[0];
        assert.deepEqual([flow.cc, flow.cca, flow.depth], [9, 9, 5]);
        assert.equal(scan('void Run(){for (;;) { if (a) {} else if (b) {} else if(c) {if(d){}} }}').functions[0].depth, 3);
        const directives = scan('void Run(){\n#if X && Y\nif (z) {}\n#else\nif (w) {}\n#endif\n}').functions[0];
        assert.equal(directives.cc, 3);
        console.log('  PASS  CC and CCA, nested loops, catch, else-if and source-level preprocessor branches');

        const nested = scan(`
            namespace N {
                template<class T> struct Item {
                    Item() {}
                    ~Item() {}
                    bool operator()(T x) const { return x > 3; }
                    T& Do(T& x, int (*cb)(int,int), T z = T{}) {
                        if (x) {
                            auto pred = [&](int n) { if (n && z) {return cb(n,z);} return 0; };
                        }
                        return x;
                    }
                };
            }
            void (*Callback(void))(int,int) { return nullptr; }
            template<class... Ts> void Print(int n, Ts... args) {}
        `.trimEnd());
        assert.deepEqual(nested.functions.map(f => [f.name.split('@')[0], f.params, f.cc, f.depth]), [
            ['Item', 0, 1, 0], ['~Item', 0, 1, 0], ['operator()', 1, 1, 0],
            ['Do', 3, 2, 1], ['λ', 1, 3, 1], ['Callback', 0, 1, 0], ['Print', 2, 1, 0]
        ]);
        assert.deepEqual(nested.issues, []);
        console.log('  PASS  class methods, templates, lambdas and function pointer declarators');

        const source = [
            '/* 🐟 示例 */ int compute(int a, int b) {',
            '    // not a statement', '', '    /* start', '       body', '       */ a++;',
            '    if (a = b);', '    if (0 < a < b) a++;', '    while (a > 0) { --a; }',
            '    obj.memset(); mine::memcpy();',
            '    ::std::memset(buf, 0, 4); ::strcpy(a, b); scanf("%d", &b);',
            '    return b; \t', '}'
        ];
        const checked = scan(source.join('\r\n'));
        assert.equal(checked.functions[0].length, 8);
        assert.equal(checked.functions[0].col, source[0].indexOf('compute') + 1);
        const fragments = checked.issues.map(i => {
            assert.equal(i.line, i.endLine);
            return [i.rule, source[i.line - 1].slice(i.col - 1, i.endCol - 1)];
        });
        assert.deepEqual(fragments, [
            ['trailing', ' \t'], ['naming', 'compute'], ['assignment', '='], ['emptyBody', ';'],
            ['braces', 'a++'], ['chained', '<']
        ]);
        assert.deepEqual(checked.calls.map(([name]) => name), ['memset', 'strcpy', 'scanf']);
        for (const [name, line, col] of checked.calls) {
            assert.equal(source[line - 1].slice(col - 1, col - 1 + name.length), name);
        }
        for (const n of [100, 101]) {
            const file = 'void Solve() {\n' + '    Work(); // text\n'.repeat(n - 1) + '}';
            assert.equal(scan(file).functions[0].length, n);
        }
        console.log('  PASS  UTF-16 Monaco locations, CRLF, length boundaries and rule ranges');

        const partial = scan('void A(){} void Bad(){if(1 && ) {scanf();}} void C(){}', true);
        assert.deepEqual(partial.functions.map(f => f.name), ['A', 'C']);
        assert.deepEqual(partial.issues, []);
        assert.deepEqual(partial.calls, []);
        console.log('  PASS  skips an incomplete function and keeps its valid neighbours');
    } finally {
        parser.delete();
    }
}

main().catch(err => { console.error(err); process.exitCode = 1; });
