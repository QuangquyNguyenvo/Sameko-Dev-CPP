#!/usr/bin/env node
'use strict';

/*
 * Pictures of variables: gdb's text to data (value-tree.js), and data to graphs, trees and tables
 * (debug-pictures.js). No gdb needed.
 */

const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const { parseValue, memoryReader, addressIn, pointersIn } = require(path.join(ROOT, 'app/services/debugger/value-tree'));
const P = require(path.join(ROOT, 'src/features/debugger/debug-pictures'));

let failed = 0;
function check(name, fn) {
    try { fn(); console.log('  PASS  ' + name); } catch (err) {
        failed++;
        console.log('  FAIL  ' + name + '\n        ' + String(err.message).replace(/\n/g, '\n        '));
    }
}
const vec = (rows) => ({ k: 'seq', t: 'vector', n: rows.length, more: false, items: rows.map(r => (Array.isArray(r) ? vec(r) : r)) });
const pair = (a, b) => ({ k: 'rec', fields: [['first', String(a)], ['second', String(b)]] });
const links = (g) => g.edges.map(e => `${e.from + g.base}-${e.to + g.base}${e.weight === undefined ? '' : ':' + e.weight}`);

check('nested vectors, empty ones included', () => {
    const t = parseValue('std::vector of length 3, capacity 4 = {std::vector of length 0, capacity 0, std::vector of length 2, capacity 2 = {1, -2}, std::vector of length 0, capacity 0}');
    assert.deepEqual(t.items.map(r => r.items), [[], ['1', '-2'], []]);
    assert.equal(t.more, false);
});
check('a list cut short says so, also after an empty vector', () => {
    const t = parseValue('{std::vector of length 0, capacity 0, std::vector of length 0, capacity 0...}');
    assert.equal(t.items.length, 2);
    assert.equal(t.more, true);
    assert.equal(parseValue('std::vector of length 9, capacity 9 = {1, 2...}').more, true);
});
check('strings, characters and separators inside them', () => {
    const t = parseValue('std::vector of length 2, capacity 2 = {"a,#}", "..\\"x"}');
    assert.deepEqual(t.items.map(i => i.v), ['a,#}', '.."x']);
    assert.deepEqual(parseValue('{97 \'a\', 44 \',\', 125 \'}\'}').items, ["'a'", "','", "'}'"]);
    assert.equal(parseValue('"ab\\000\\000"').v, 'ab');
});
check('maps, sets, adapters, pairs, tuples, structs, std::array', () => {
    const m = parseValue('std::map with 1 element = {[{first = 1, second = 2}] = std::vector of length 1, capacity 1 = {3}}');
    assert.equal(P.cellText(m.entries[0][0]), '(1, 2)');
    assert.deepEqual(m.entries[0][1].items, ['3']);
    assert.deepEqual(parseValue('std::set with 2 elements = {[0] = 1, [1] = 3}').items, ['1', '3']);
    assert.deepEqual(parseValue('std::queue wrapping: std::deque with 1 element = {4}').items, ['4']);
    assert.equal(parseValue('std::map with 0 elements').entries.length, 0);
    assert.equal(P.cellText(parseValue('std::tuple containing = {[0] = 1, [1] = 2, [2] = 3}')), '(1, 2, 3)');
    assert.deepEqual(parseValue('{{_M_elems = {1, 2}}}').items[0].items, ['1', '2']);
    assert.deepEqual(parseValue('{to = 1, w = 9}').fields, [['to', '1'], ['w', '9']]);
});
check('broken text ends instead of hanging', () => {
    for (const text of ['{', '{1, ', '"abc', '{[1', '<error: Cannot access memory at address 0x10>', '{a = }', '}', '']) parseValue(text);
});
check('numbers read from memory', () => {
    const b = Buffer.alloc(8);
    b.writeBigInt64LE(-5n);
    assert.equal(memoryReader('long long').read(b, 0), '-5');
    assert.equal(memoryReader('const int').size, 4);
    assert.equal(memoryReader('std::pair<int, int>'), null);
});

check('an adjacency list filled both ways is undirected and counts from 1', () => {
    const g = P.toGraph(vec([[], ['2', '3'], ['1'], ['1']]));
    assert.equal(g.directed, false);
    assert.equal(g.base, 1);
    assert.equal(g.count, 3);
    assert.deepEqual(links(g), ['1-2', '1-3']);
});
check('one way is directed; node 0 stays when it is used; isolated last nodes stay', () => {
    const g = P.toGraph(vec([['1'], [], [], []]));
    assert.deepEqual([g.directed, g.base, g.count, links(g).join()], [true, 0, 4, '0-1']);
});
check('weights from {to, weight} and {weight, to}', () => {
    assert.deepEqual(links(P.toGraph(vec([[], [pair(2, 70)], [pair(1, 70)]]))), ['1-2:70']);
    assert.deepEqual(links(P.toGraph(vec([[], [pair(70, 2)], [pair(70, 1)]]))), ['1-2:70']);
});
check('vector<int> g[100005] shows the nodes in use', () => {
    const rows = Array.from({ length: 100 }, () => []);
    rows[1] = ['2']; rows[2] = ['1'];
    const g = P.toGraph({ ...vec(rows), t: 'array', n: null, more: true });
    assert.deepEqual([g.base, g.count], [1, 2]);
});
check('half an undirected edge, between two push_backs, keeps the graph undirected', () => {
    const half = vec([[], ['2', '3'], ['1', '4'], ['1'], []]);
    assert.equal(P.toGraph(half, true).directed, false);
    assert.ok(links(P.toGraph(half, true)).includes('2-4'));
    assert.equal(P.toGraph(half).directed, true);
    assert.equal(P.toGraph(vec([[], ['2', '3'], ['4'], ['4'], []]), true).directed, true);
});
check('the field that names the node: by name, or by pairing the edges', () => {
    const edge = (w, to) => ({ k: 'rec', fields: [['w', String(w)], ['to', String(to)]] });
    assert.deepEqual(links(P.toGraph(vec([[], [edge(1, 2)], [], []]))), ['1-2:1']);
    assert.deepEqual(links(P.toGraph(vec([[], [pair(3, 2)], [pair(3, 1)], []]))), ['1-2:3']);
});
check('a dense graph starts as a table; a graph that ends before the cut is whole', () => {
    const n = 40;
    const all = vec(Array.from({ length: n }, (_, i) => Array.from({ length: n }, (__, j) => String(j)).filter((__, j) => j !== i)));
    assert.equal(P.viewsOf(all, 'adj').best, 'table');
    const rows = Array.from({ length: 100 }, (_, i) => (i === 1 ? ['2'] : []));
    assert.equal(P.toGraph({ ...vec(rows), t: 'array', more: true }).more, false);
});
check('a square matrix of 0 and 1 is a graph, other numbers are weights', () => {
    assert.deepEqual(links(P.toGraph(vec([['0', '1'], ['1', '0']]))), ['0-1']);
    assert.deepEqual(links(P.toGraph(vec([['0', '7'], ['1000000000', '0']]))), ['0-1:7']);
});
check('numbers that name no node are not a graph', () => {
    assert.equal(P.toGraph(vec([['500', '600'], ['700']])), null);
    assert.equal(P.toGraph(vec(['1', '2'])), null);
});
check('parents: roots point at themselves, at 0 or below 0', () => {
    const dsu = P.toParents(vec(['0', '1', '1', '2']));
    assert.deepEqual([dsu.base, dsu.count, links(dsu).join(), dsu.roots.join()], [1, 3, '2-1,3-2', '0']);
    assert.deepEqual(P.toParents(vec(['-2', '0', '-1'])).roots, [0, 2]);
});

check('the first picture follows the name and the shape', () => {
    const best = (tree, expr) => P.viewsOf(tree, expr).best;
    assert.equal(best(vec([['1'], ['0', '2'], ['1']]), 'x'), 'graph');
    assert.equal(best(vec([['1', '2'], ['0', '2'], ['0', '1']]), 'dp'), 'table');
    assert.equal(best(vec([['1', '2'], ['0', '2'], ['0', '1']]), 'this->adj'), 'graph');
    assert.equal(best(vec(['0', '1', '1']), 'parent'), 'tree');
    assert.equal(best(vec(['0', '1', '1']), 'dist'), 'boxes');
    assert.deepEqual(P.viewsOf({ ...vec(['1', '1']), t: 'queue' }, 'p').views, ['boxes']);
    const words = (...list) => ({ ...vec([]), items: list.map(v => ({ k: 'str', v })) });
    assert.equal(best(words('.#', '#.'), 's'), 'table');
    assert.equal(best(words('an', 'binh'), 's'), 'boxes');
    assert.deepEqual(P.viewsOf('5', 'n').views, []);
});
check('boxes: a stack and a priority_queue from the top, a queue from the front', () => {
    const boxes = (t, items, more = false, rest = {}) => P.toBoxes({ ...vec(items), t, more, ...rest });
    const [less, greater] = [{ order: 'less' }, { order: 'greater' }];
    const texts = (data) => data.boxes.map(({ node, at }) => P.cellText(node) + (at && `:${at}`)).join(' ');
    assert.equal(texts(boxes('vector', ['4', '9'])), '4:0 9:1');
    assert.equal(texts(boxes('stack', ['1', '2', '3'])), '3:top 2 1');
    assert.equal(texts(boxes('stack', ['1', '2'], true)), '2 1', 'the top was not read');
    assert.equal(texts(boxes('queue', ['1', '2', '3'])), '1:front 2 3:back');
    assert.equal(texts(boxes('priority_queue', ['20', '9', '4', '3', '7'], false, less)), '20:top 9 7 4 3');
    assert.equal(texts(boxes('priority_queue', [pair(3, 1), pair(7, 2), pair(3, 4)], false, greater)), '(3, 1):top (3, 4) (7, 2)');
    assert.equal(texts(boxes('priority_queue', ['5', '9', '1'])), '5:top 9 1', 'an order of its own stays');
    assert.equal(texts(boxes('priority_queue', ['1000000000000000001', '1000000000000000003', '1000000000000000002'], false, less)), '1000000000000000003:top 1000000000000000002 1000000000000000001');
    assert.equal(texts(boxes('stack', ['8', '9'], true, { skipped: 50 })), '9:top 8');
    assert.equal(texts(boxes('bitset', ['0', '0', '1'])), '1:2 0:1 0:0');
    assert.equal(P.toBoxes(vec([['1'], ['2']])), null);
    assert.deepEqual(P.toBoxes({ k: 'map', entries: [['"an"', '5']], more: false }).boxes.map(b => b.key), ['"an"']);
});
check('boxes: only what a step changed is marked', () => {
    const boxes = (t, items) => P.toBoxes({ ...vec(items), t, more: false });
    const changes = (t, old, now) => P.boxChanges(boxes(t, now), boxes(t, old));
    const same = undefined;
    assert.deepEqual(changes('vector', ['1', '2'], ['1', '5', '6']), [same, '2', null]);
    assert.deepEqual(changes('stack', ['1', '2'], ['1', '2', '3']), [null, same, same]);
    assert.deepEqual(changes('queue', ['4', '9', '2'], ['9', '2', '6']), [same, same, null]);
    assert.deepEqual(changes('set', ['1', '5'], ['1', '3', '5']), [same, null, same]);
    assert.deepEqual(changes('deque', ['1', '2', '3'], ['0', '1', '2', '3']), [null, same, same, same]);
    assert.deepEqual(changes('deque', ['1', '2', '2'], ['2', '2', '2']), ['1', same, same]);
    assert.deepEqual(changes('list', ['1', '2', '3'], ['1', '9', '2', '3']), [same, null, same, same]);
    const cut = (items, rest) => P.toBoxes({ ...vec(items), more: true, ...rest });
    assert.deepEqual(P.boxChanges(cut(['1', '2', '3']), cut(['1', '2'])), [same, same, same], 'read now, not new');
    assert.deepEqual(P.boxChanges(cut(['4', '5', '6'], { t: 'stack', skipped: 4 }), cut(['5', '6', '7'], { t: 'stack', skipped: 5 })), [same, same, same]);
    assert.deepEqual(P.boxChanges(cut(['1', '2', '3'], { t: 'set' }), cut(['1', '3', '4'], { t: 'set' })), [same, null, same], 'between two known ones: new');
    const map = (...entries) => P.toBoxes({ k: 'map', entries, more: false });
    assert.deepEqual(P.boxChanges(map(['a', '1'], ['b', '2'], ['c', '1']), map(['a', '1'], ['c', '3'])), [same, null, '3']);
});
check('tables: grids of characters, structs, maps, cut lists', () => {
    const grid = P.toTable({ ...vec([]), items: [{ k: 'str', v: '.#' }, { k: 'str', v: '#.' }] });
    assert.deepEqual(grid.rows.map(r => r.cells.join('')), ['.#', '#.']);
    assert.deepEqual(P.toTable(vec([pair(1, 2)])).columns, ['first', 'second']);
    const map = P.toTable({ k: 'map', entries: [['4', '5']], more: true });
    assert.deepEqual([map.rows[0].head, map.moreRows], ['4', true]);
});
check('long container names are shortened, the program\'s own text is not', () => {
    const cases = {
        'std::vector of length 6, capacity 8': 'vector (6)',
        'std::map with 1 element': 'map (1)',
        'std::vector<bool> of length 3, capacity 32': 'vector (3)',
        'std::queue wrapping: std::deque with 2 elements': 'queue (2)',
        'std::__debug::vector of length 0, capacity 0': 'vector (0)',
        '{first = 1, second = std::vector of length 2, capacity 2 = {1, 2}}': '{first = 1, second = vector (2) = {1, 2}}',
        '"std::vector of length 6, capacity 6"': '"std::vector of length 6, capacity 6"',
        'std::__cxx11::list': 'list',
        '-5': '-5',
    };
    for (const [long, short] of Object.entries(cases)) assert.equal(P.shortValue(long), short);
    assert.deepEqual(['vector (6)', '[4]', '0x10559af0', '42', '"a (1)"', '0x5'].map(P.isSummary), [true, true, true, false, false, false]);
});
check('addresses of plain, null, typed and smart pointers', () => {
    assert.deepEqual(['0x1f', '0x0', '(Node *) 0x2a', 'std::unique_ptr<U> = {get() = 0x3b}', 'std::shared_ptr<S> (empty) = {get() = 0x0}', '42', '0x7ff <pool>'].map(addressIn),
        ['0x1f', null, '0x2a', '0x3b', null, undefined, '0x7ff']);
    assert.equal(addressIn(parseValue('{v = 1, next = std::unique_ptr<U> = {get() = 0x3b}}').fields[1][1]), '0x3b');
    assert.deepEqual(pointersIn('ch', parseValue('{0x0, 0x10, 0x0}')), [['1', '0x10', 'ch[1]']]);
    assert.deepEqual(pointersIn('to', parseValue("std::map with 1 element = {[120 'x'] = 0x20}")), [["'x'", '0x20', null]]);
});
const link = (single, forward, nodes) => ({ k: 'link', t: 'T', root: nodes[0]?.[0] ?? null, forward, single, names: [], more: false,
    nodes: nodes.map(([id, val, ...links]) => ({ id, fields: [['val', String(val)]], links })) });
check('lists end, go round or were cut; two ways to one node make a graph', () => {
    const list = (last) => P.toLinked(link(true, ['next'], [['0x1', 5, ['next', '', '0x2']], ['0x2', 6, ['next', '', last]]]));
    assert.deepEqual([list(null).end, list('0x1').end, list('0x9').end, list('0x1').loop], ['null', 'loop', 'more', 0]);
    assert.equal(P.viewsOf(link(true, ['next'], [['0x1', 5, ['next', '', null]]]), 'head').best, 'list');
    const tree = (right) => P.toLinked(link(false, ['l', 'r'], [['0x1', 1, ['l', '', '0x2'], ['r', '', right]], ['0x2', 2, ['l', '', null], ['r', '', null]]])).kind;
    assert.deepEqual([tree(null), tree('0x2'), tree('0x1')], ['tree', 'graph', 'graph']);
});
check('pointers to structs, structs and smart pointers have the button; numbers and strings do not', () => {
    const can = (type, numchild = '2') => P.canShow({ type, numchild });
    assert.deepEqual(['Node *', 'const Node *', 'G<int> *', 'struct node *', 'List', 'std::unique_ptr<U, std::default_delete<U> >', 'List * const'].map(t => can(t)), Array(7).fill(true));
    assert.deepEqual(['int *', 'char *', 'long long *', 'void *', 'FILE *', 'Node **', 'int'].map(t => can(t)), Array(7).fill(false));
    assert.equal(can('Color', '0'), false);
});
check('the button is offered for containers only', () => {
    const can = (type, extra) => P.canShow({ type, ...extra });
    assert.deepEqual([can('int [5]'), can('std::vector<int, std::allocator<int> >'), can('int'), can('std::string', { dynamic: '1', displayhint: 'string' }), can('int *'), can('const std::vector<int, std::allocator<int> > &')],
        [true, true, false, false, false, true]);
    assert.equal(P.cellText('0.10000000000000001'), '0.1');
});

process.exitCode = failed ? 1 : 0;
