#!/usr/bin/env node
'use strict';

/* The values written at the end of a line while debugging, and which variables exist yet (debug-inline.js). */

const assert = require('node:assert/strict');
const path = require('node:path');
const D = require(path.join(__dirname, '..', '..', 'src/features/debugger/debug-inline'));

let failed = 0;
function check(name, fn) {
    try { fn(); console.log('  PASS  ' + name); } catch (err) {
        failed++;
        console.log('  FAIL  ' + name + '\n        ' + String(err.message).replace(/\n/g, '\n        '));
    }
}
const values = (line) => D.valuesIn(D.blank(line));
const declared = (line) => D.declaredIn(D.blank(line));

check('the values a line uses; nothing that would run the program', () => {
    assert.deepEqual(values('sum += a[i] * k; // total'), ['sum', 'a[i]', 'i', 'k']);
    assert.deepEqual(values('dp[i][j] = max(dp[i - 1][j], x);'), ['dp[i][j]', 'i', 'j', 'dp[i - 1][j]', 'x']);
    assert.deepEqual(values('a[i++] = f(n); cout << "sum" << v.size() << endl;'), ['i', 'n']);
    assert.deepEqual(values('p->next = q; std::cin >> n; node.val = 3;'), ['q', 'n']);
    assert.deepEqual(values('cnt[a[i]]++;'), ['a[i]', 'i']);
});
check('declarations', () => {
    assert.deepEqual(declared('int a, *b = f(x, y), c[5];'), ['a', 'b', 'c']);
    assert.deepEqual(declared('for (int i = 0, j = n; i < j; i++) {'), ['i', 'j']);
    assert.deepEqual(declared('vector<pair<int, int>> g(n, {0, 0}), h;'), ['g', 'h']);
    assert.deepEqual(declared('for (auto &[u, w] : g[v]) {'), ['u', 'w']);
    assert.deepEqual(declared('for (const auto& x : a)'), ['x']);
    assert.deepEqual(declared('unsigned long long best = 0; std::string s;'), ['best', 's']);
    for (const line of ['return x;', 'x = y;', 'cin >> n >> m;', 'sum += a;', 'f(x);', 'delete p;', 'else x = 1;', 'a[i] = b;', 'i++;']) assert.deepEqual(declared(line), [], line);
});
const SOURCE = `struct S { int f(int n) {
    int t = n;
    return t; } };
int solve(int n) {
    int total = 0;
    for (int i = 0; i < n; i++) {
        int sq = i * i;
        total += sq;
    }
    string s = "int n = {";
    return total;
}
int main() {
    int n;
    cin >> n;
    int total = solve(n);
}
`;
check('a variable exists once its line has run', () => {
    const src = D.blank(SOURCE);
    const at = (line, ...names) => D.notCreated(src, line, names);
    assert.deepEqual(at(5, 'n', 'total', 's'), ['total', 's']);
    assert.deepEqual(at(6, 'n', 'total', 'i', 's'), ['i', 's']);
    assert.deepEqual(at(7, 'i', 'sq'), ['sq']);
    assert.deepEqual(at(8, 'i', 'sq', 's'), ['s']);
    assert.deepEqual(at(15, 'n', 'total'), ['total']);
    assert.deepEqual(at(2, 'n', 't'), ['t']);
    assert.deepEqual(D.functionAround(src, 7), { from: 4, to: 12 });
    assert.equal(D.functionAround('int x;\nint y;', 1), null);
});
check('a number declared without a value is not shown until something is done to it', () => {
    const src = D.blank('int main() {\n int n, m = 2;\n int best;\n cin >> n;\n while (n--) {\n  f();\n  best = n;\n }\n}\n');
    assert.deepEqual(D.notSet(src, 4, ['n', 'm', 'best']), ['n', 'best']);
    assert.deepEqual(D.notSet(src, 5, ['n', 'best']), ['best']);
    assert.deepEqual(D.notSet(src, 6, ['n', 'best']), []);
});
check('what changed: numbers, a new variable, elements, a pushed value', () => {
    const vec = (...items) => `std::vector of length ${items.length}, capacity 8 = {${items.join(', ')}}`;
    const text = (...args) => D.changeText(D.changes(...args));
    assert.equal(text({ sum: '3', i: '1' }, { sum: '7', i: '1' }), 'sum: 3 → 7');
    assert.equal(text({}, { x: '5', v: vec(1) }), 'x = 5');
    assert.equal(text({ a: vec(1, 0, 3) }, { a: vec(1, 5, 3) }), 'a[1]: 0 → 5');
    assert.equal(text({ a: vec(1) }, { a: vec(1, 9) }), 'a[1] = 9');
    assert.equal(text({ a: 'std::vector of length 0, capacity 0' }, { a: vec(4) }), 'a[0] = 4');
    assert.equal(text({ c: "97 'a'" }, { c: "98 'b'" }), "c: 'a' → 'b'");
    // The element as the line names it, once; another element when the index moved.
    assert.equal(text({ a: vec(1, 0), i: '1' }, { a: vec(1, 5), i: '1' }, { 'a[i]': '0' }, { 'a[i]': '5' }), 'a[i]: 0 → 5');
    assert.equal(text({ i: '1' }, { i: '2' }, { 'g[i]': '0' }, { 'g[i]': '5' }), 'i: 1 → 2');
});
check('short values only: no address, no container', () => {
    assert.deepEqual(['5', "97 'a'", '0x0', '0x7ff61', '{1, 2}', 'std::map with 1 element = {}', '"abc"', 'true', '@0x1f: 6'].map(D.short),
        ['5', "'a'", 'nullptr', null, null, null, '"abc"', 'true', '6']);
    assert.equal(D.valueText({ i: '2', a: '{1}', s: '"' + 'x'.repeat(40) + '"' }), 'i = 2   s = "' + 'x'.repeat(22) + '…');
});
check('a program that reads input', () => {
    assert.deepEqual(['cin >> n;', '// cin', 'freopen("a.txt", "r", stdin); cin >> n;', 'cout << 1;'].map(s => D.readsInput(D.blank(s))), [true, false, false, false]);
});

console.log(`\n${failed ? failed + ' failed' : 'all passed'}`);
process.exit(failed ? 1 : 0);
