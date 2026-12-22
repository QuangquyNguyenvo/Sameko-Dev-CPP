/**
 * Sameko Dev C++ IDE - Pictures of variables (renderer)
 *
 * Draws a variable of the paused program as a graph, a table or a tree and redraws it at every
 * stop, so a vector<vector<int>> can be watched as the graph it stands for. The values come as
 * plain data from app/services/debugger/value-tree.js (its header describes the nodes); the graph
 * itself is drawn by TestRowTools.drawGraph, as in Graph Preview.
 *
 * The kind of picture is a guess from the shape of the data and the variable's name, and the user
 * can switch it. The functions above `create` are pure (test/unit/debug-pictures.js).
 *
 * @module src/features/debugger/debug-pictures
 */

const DebugPictures = (() => {
    'use strict';

    const MAX_NODES = 200;
    const GRAPH_NAME = /^(?:adj\w*|g|gr|graph\w*|e|ed|edges?|ke|nxt|child(?:ren)?|tree|t|rg|radj)$/i;
    const PARENT_NAME = /^(?:p|pa|par|parents?|fa|father|f|dsu|uf|root|lab|link|prev|pre|trace|trc)$/i;
    // What people write for "infinity". Left out of the colours, or every other cell looks the same.
    const INFINITE = new Set(['1000000000', '1061109567', '2000000000', '2139062143', '2147483647', '1000000000000000',
        '100000000000000000', '1000000000000000000', '2000000000000000000', '4000000000000000000', '4557430888798830399',
        '9000000000000000000', '9223372036854775807', '4294967295', '18446744073709551615', 'inf']);

    const isInt = (node) => typeof node === 'string' && /^-?\d+$/.test(node);
    const isRow = (node) => node?.k === 'seq' || node?.k === 'str';
    const infinite = (text) => INFINITE.has(String(text).replace(/^-/, ''));

    /** A value in one cell. */
    function cellText(node, depth = 0) {
        if (node === null || node === undefined) return '';
        if (typeof node === 'string') {
            if (/^'.'$/.test(node)) return node[1];
            // gdb prints 0.1 as 0.10000000000000001
            return /^-?\d+\.\d{12,}(?:e[-+]\d+)?$/.test(node) ? String(Number(Number(node).toPrecision(12))) : node;
        }
        if (node.k === 'str') return node.v + (node.more ? '…' : '');
        if (depth > 2) return '…';
        const list = node.k === 'map' ? node.entries.map(([key, value]) => `${cellText(key, depth + 1)}: ${cellText(value, depth + 1)}`)
            : node.k === 'rec' ? node.fields.map(([, value]) => cellText(value, depth + 1))
                : node.items.map(item => cellText(item, depth + 1));
        const text = list.slice(0, 12).join(', ') + (list.length > 12 || node.more ? ', …' : '');
        return node.k === 'rec' ? `(${text})` : `{${text}}`;
    }

    const LONG_NAME = /(?:empty )?std::(?:__\w+::)*(\w+)(?:<[^={}"]*>)?(?: wrapping: std::(?:__\w+::)*\w+(?:<[^={}"]*>)?)?(?: of length (-?\d+)(?:, capacity -?\d+)?| with (-?\d+) elements?)/g;

    /** gdb's "std::vector of length 6, capacity 6" as "vector (6)"; text inside quotes is the program's. */
    function shortValue(value) {
        return String(value).split(/("(?:[^"\\]|\\.)*")/)
            .map((part, i) => (i % 2 ? part : part.replace(LONG_NAME, (_, name, length, elements) => `${name} (${length ?? elements})`)))
            .join('');
    }

    /** Whether a row's text only says how large the value is: "vector (6)", "[4]". */
    const isSummary = (text) => /^(?:\w+ \(-?\d+\)|\[\d+\]|\{\.\.\.\})$/.test(text);

    /** The last name in an expression: "this->adj" and "s.adj" are called adj. */
    const nameOf = (expr) => (/([A-Za-z_]\w*)\s*$/.exec(expr) || ['', ''])[1];

    // ---- graph -------------------------------------------------------------

    /** The rows of an adjacency list as [node, neighbours], or null. */
    function adjacencyRows(tree) {
        if (tree?.k === 'seq' && tree.items.length && tree.items.every(row => row?.k === 'seq')) return tree.items.map((row, i) => [i, row.items]);
        if (tree?.k === 'map' && tree.entries.length && tree.entries.every(([key, row]) => isInt(key) && Number(key) >= 0 && Number(key) < MAX_NODES && row?.k === 'seq')) {
            return tree.entries.map(([key, row]) => [Number(key), row.items]);
        }
        return null;
    }

    /** Rows as long as the table is high, holding single whole numbers. */
    function isMatrix(rows) {
        return rows.length > 1 && rows.every(([, items], i) => rows[i][0] === i && items.length === rows.length && items.every(isInt));
    }

    const partsOf = (item) => (isInt(item) ? [item]
        : item?.k === 'rec' ? item.fields.map(([, value]) => value)
            : item?.k === 'seq' ? item.items : null);

    /**
     * An adjacency list or matrix as edges. `wasUndirected`: the graph was, a step ago; it stays so
     * between `adj[a].push_back(b)` and `adj[b].push_back(a)`.
     * `raw` has every edge as the program stores it, both ways, to compare two steps.
     * @returns {{count: number, base: number, directed: boolean, edges: Array, roots: number[], dropped: number}|null}
     */
    function toGraph(tree, wasUndirected = false) {
        const rows = adjacencyRows(tree);
        if (!rows) return null;
        const open = tree.more || tree.t === 'array' || tree.k === 'map';   // the number of nodes is not known
        let edges = [];
        let dropped = 0;
        if (tree.k === 'seq' && isMatrix(rows)) {
            const plain = rows.every(([, items]) => items.every(v => v === '0' || v === '1'));
            for (const [from, items] of rows) {
                items.forEach((v, to) => {
                    if (v === '0' || v === '-1' || infinite(v)) return;
                    edges.push(plain ? { from, to } : { from, to, weight: v });
                });
            }
        } else {
            const all = rows.flatMap(([from, items]) => items.map(item => ({ from, parts: partsOf(item), names: item?.k === 'rec' ? item.fields.map(([name]) => name) : null })));
            if (all.some(({ parts }) => !parts || !parts.some(isInt))) return null;
            const limit = open ? MAX_NODES : rows.length;
            const inside = (v) => isInt(v) && Number(v) >= 0 && Number(v) < limit;
            // {to, weight} or {weight, to}: the first field that names a node on every edge.
            const width = all.length ? Math.min(...all.map(({ parts }) => parts.length)) : 0;
            const target = targetField(all, width, inside);
            for (const { from, parts } of all) {
                if (!inside(parts[target])) { dropped++; continue; }
                const weight = parts.find((v, i) => i !== target && typeof v === 'string' && /^-?[\d.]/.test(v));
                edges.push(weight === undefined ? { from, to: Number(parts[target]) } : { from, to: Number(parts[target]), weight });
            }
            if (all.length && dropped > all.length / 2) return null;   // those are not node numbers
        }

        const used = edges.flatMap(({ from, to }) => [from, to]);
        const count = Math.min(MAX_NODES, open ? Math.max(0, ...used) + 1 : rows.length);
        edges = edges.filter(({ from, to }) => from < count && to < count);

        // Every edge there and back: an undirected graph, drawn with one line for the two.
        const keys = new Map();
        const key = (from, to, weight) => `${from}>${to}|${weight ?? ''}`;
        for (const { from, to, weight } of edges) keys.set(key(from, to, weight), (keys.get(key(from, to, weight)) || 0) + 1);
        const alone = [...keys].reduce((sum, [k, n]) => {
            const [, from, to, weight] = /^(\d+)>(\d+)\|(.*)$/.exec(k);
            return sum + Math.max(0, n - (keys.get(`${to}>${from}|${weight}`) || 0));
        }, 0);
        const directed = alone > (wasUndirected && edges.length > 2 ? 1 : 0);
        if (!directed) edges = edges.filter(({ from, to, weight }) => from <= to || !keys.has(key(to, from, weight)));
        const last = used.length ? Math.max(...used) : 0;
        // `vector<int> g[100005]` with nothing past its last node: what is drawn is the graph.
        const whole = tree.t === 'array' && last < tree.items.length - 1;
        return { ...withoutZero({ count, directed, edges, roots: [], dropped }), raw: new Set(keys.keys()), more: tree.more && !whole };
    }

    /**
     * Which field of {to, weight} or {weight, to} is the node: by its name, else one that names a
     * node on every edge; of several, the one that pairs every edge with its reverse, else the first.
     */
    function targetField(all, width, inside) {
        const names = all[0]?.names;
        const named = names ? names.findIndex((name, i) => i < width && /^(?:to|v|dest|dst|node|target|nxt)$/i.test(name)) : -1;
        if (named >= 0) return named;
        const fits = Array.from({ length: width }, (_, i) => i).filter(i => all.every(({ parts }) => inside(parts[i])));
        if (fits.length < 2) return fits[0] ?? 0;
        const paired = (i) => {
            const seen = new Set(all.map(({ from, parts }) => `${from}>${parts[i]}`));
            return all.every(({ from, parts }) => seen.has(`${Number(parts[i])}>${from}`));
        };
        return fits.find(paired) ?? fits[0];
    }

    /** Leaves out node 0 when nothing touches it: the program counts from 1. */
    function withoutZero(graph) {
        const skip = graph.count > 1 && !graph.edges.some(({ from, to }) => from === 0 || to === 0);
        if (!skip) return { ...graph, base: 0 };
        return {
            ...graph, base: 1, count: graph.count - 1,
            edges: graph.edges.map(e => ({ ...e, from: e.from - 1, to: e.to - 1 })),
            roots: graph.roots.filter(r => r > 0).map(r => r - 1),
        };
    }

    /**
     * par[v] = the node above v. A root points at itself, at -1 or at a negative size. par[1] = 0 is
     * drawn as an edge to node 0: the same numbers mean that in a tree counted from 0.
     */
    function toParents(tree) {
        if (tree?.k !== 'seq' || !tree.items.length || !tree.items.every(isInt)) return null;
        let values = tree.items.map(Number);
        if (tree.t === 'array') {   // int par[100005]: what follows the last value in use is noise
            let last = values.length - 1;
            while (last > 0 && values[last] === 0) last--;
            values = values.slice(0, Math.max(last, ...values.filter(v => v < values.length)) + 1);
        }
        const edges = [];
        const roots = [];
        values.forEach((parent, node) => {
            if (parent === node || parent < 0 || parent >= values.length) roots.push(node);
            else edges.push({ from: node, to: parent });
        });
        const raw = new Set(edges.map(({ from, to }) => `${from}>${to}|`));
        const more = tree.more && !(tree.t === 'array' && values.length < tree.items.length);
        return { ...withoutZero({ count: values.length, directed: true, edges, roots, dropped: 0 }), raw, more };
    }

    // ---- table -------------------------------------------------------------

    /** Any container as cells: { rows: [{ head, cells }], columns, moreRows, moreColumns }. */
    function toTable(tree) {
        const wide = (row) => (row.k === 'str' ? [...row.v].map(c => (c === ' ' ? '␠' : c)) : row.items);
        const columnsOf = (rows) => Array.from({ length: Math.max(0, ...rows.map(row => row.cells.length)) }, (_, i) => String(i));
        if (tree?.k === 'str') {
            const rows = [{ head: '', cells: wide(tree) }];
            return { rows, columns: columnsOf(rows), moreRows: false, moreColumns: tree.more };
        }
        if (tree?.k === 'map') {
            const rowed = tree.entries.length > 0 && tree.entries.every(([, value]) => isRow(value));
            const rows = tree.entries.map(([key, value]) => ({ head: cellText(key), cells: rowed ? wide(value) : [value] }));
            return { rows, columns: rowed ? columnsOf(rows) : [''], moreRows: tree.more, moreColumns: rowed && tree.entries.some(([, v]) => v.more) };
        }
        if (tree?.k === 'rec') {
            return { rows: tree.fields.map(([name, value]) => ({ head: name, cells: [value] })), columns: [''], moreRows: false, moreColumns: false };
        }
        if (tree?.k !== 'seq') return null;
        const { items } = tree;
        if (items.length && items.every(isRow)) {
            const rows = items.map((row, i) => ({ head: String(i), cells: wide(row) }));
            return { rows, columns: columnsOf(rows), moreRows: tree.more, moreColumns: items.some(row => row.more) };
        }
        if (items.length && items.every(item => item?.k === 'rec')) {
            const rows = items.map((item, i) => ({ head: String(i), cells: item.fields.map(([, value]) => value) }));
            return { rows, columns: items[0].fields.map(([name]) => name), moreRows: tree.more, moreColumns: false };
        }
        const rows = [{ head: '', cells: items }];
        return { rows, columns: columnsOf(rows), moreRows: false, moreColumns: tree.more };
    }

    // ---- nodes joined by pointers -------------------------------------------

    const cut = (text, most) => (text.length > most ? text.slice(0, most - 1) + '…' : text);

    /**
     * What a pointer leads to, ready to draw. nodes: [{ id, text, on, title, back, bad }], nearest first.
     * @returns {{kind: 'list'|'tree'|'graph', nodes: Array, edges: Array, end: 'null'|'loop'|'more', loop: number}|null}
     */
    function toLinked(tree) {
        if (tree?.k !== 'link') return null;
        const index = new Map(tree.nodes.map((node, i) => [node.id, i]));
        const nodes = tree.nodes.map(({ id, fields, links, bad }) => {
            // true/false (a trie's `end`) colours the node; the first other value is written in it.
            const flags = fields.filter(([, v]) => v === 'true' || v === 'false');
            const values = fields.filter(([, v]) => v !== 'true' && v !== 'false').map(([name, v]) => [name, cellText(v)]);
            return {
                id, bad: !!bad,
                text: values[0]?.[1] ?? '',
                rest: values.slice(1).map(([, text]) => text).join(', '),
                on: flags.some(([, v]) => v === 'true'),
                title: [...fields.map(([name, v]) => `${name} = ${cellText(v)}`), id].join('\n'),
                back: links.filter(([field]) => !tree.forward.includes(field)).map(([, , to]) => to),
                links: links.filter(([field]) => tree.forward.includes(field)),
            };
        });
        const edges = nodes.flatMap((node, from) => node.links.filter(([, , to]) => index.has(to)).map(([, label, to]) => ({ from, to: index.get(to), label })));
        if (tree.single) {
            const last = nodes[nodes.length - 1]?.links[0]?.[2];
            return { kind: 'list', nodes, edges, end: !last ? 'null' : index.has(last) ? 'loop' : 'more', loop: index.get(last) ?? -1 };
        }
        const reached = new Set();
        const shared = edges.some(({ to }) => to === 0 || reached.has(to) || !reached.add(to));
        return { kind: shared ? 'graph' : 'tree', nodes, edges, end: 'null', loop: -1 };
    }

    /** ch[26] says 0 for 'a'. */
    const linkLabel = (label) => (/^'.'$/.test(label) ? label[1] : label);
    const alphabet = (tree) => tree.nodes.some(({ links }) => links.length) && tree.nodes.every(({ links }) => links.every(([, label]) => /^\d+$/.test(label) && Number(label) < 26))
        && /trie|ch(?:ild|ildren)?$|next|nxt|to/i.test(tree.t + ' ' + tree.forward[0]);

    // ---- which picture -----------------------------------------------------

    /** The pictures a value can be drawn as, and the one to start with. */
    function viewsOf(tree, expr) {
        const name = nameOf(expr);
        const linked = toLinked(tree);
        if (linked) return { views: [linked.kind], best: linked.kind };
        const views = [];
        const rows = adjacencyRows(tree);
        const graph = rows && toGraph(tree);
        if (graph) views.push('graph');
        if (toParents(tree)) views.push('tree');
        if (toTable(tree)) views.push('table');
        let best = 'table';
        if (views.includes('tree') && PARENT_NAME.test(name)) best = 'tree';
        if (views.includes('graph')) {
            const lengths = new Set(rows.map(([, items]) => items.length));
            const rectangular = lengths.size === 1 && !lengths.has(0);
            // Rows of one length look like a table, rows of many like neighbours.
            // With an edge between nearly every two nodes there is nothing to see in a graph.
            const dense = graph.edges.length > 300 && graph.edges.length > graph.count * 6;
            if (!dense && (GRAPH_NAME.test(name) || !rectangular)) best = 'graph';
        }
        return { views, best: views.includes(best) ? best : views[0] || null };
    }

    /** Whether a variable (as gdb describes it) is worth a picture button. */
    function canShow(variable) {
        const type = String(variable?.type || '').replace(/\s*&+$/, '');   // a reference shows what it refers to
        if (!type || variable.displayhint === 'string') return false;
        const plain = type.replace(/\b(?:const|volatile|struct|class)\b/g, '').replace(/\s+/g, ' ').trim();
        // A pointer to a struct (a linked list, a tree), and a struct that may own one (`list.head`).
        const own = /^(?!std::|__)[A-Za-z_][\w:]*(?:<.*>)?( \*)?$/.exec(plain);
        if (own && !/^(?:void|bool|char|short|int|long|float|double|unsigned|signed|FILE|_iobuf|\w+_t)\b/.test(plain)) return !!own[1] || (Number(variable.numchild) > 0 && variable.dynamic !== '1');
        if (/^std::(?:unique|shared)_ptr</.test(plain)) return true;
        if (/[*&]$/.test(type)) return false;
        return /\[\d*\]$/.test(type) || /^(?:const )?std::(?:__\w+::)?(?:vector|array|deque|list|map|multimap|set|multiset|unordered_\w+|queue|stack|priority_queue|bitset)\b/.test(type)
            || (variable.dynamic === '1' && variable.displayhint !== 'string');
    }

    // ---- drawing -----------------------------------------------------------

    const VIEW_LABELS = { list: 'List', graph: 'Graph', tree: 'Tree', table: 'Table' };
    const el = (tag, className, text) => {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    };

    function drawTable(table, before) {
        const wrap = el('div', 'dbg-pic-scroll');
        wrap.tabIndex = 0;
        const grid = el('table', 'dbg-pic-table');
        grid.setAttribute('translate', 'no');
        const numbers = table.rows.flatMap(row => row.cells.map(cell => cellText(cell)).filter(text => /^-?\d/.test(text) && !infinite(text)).map(Number))
            .filter(Number.isFinite);
        const low = numbers.reduce((a, b) => Math.min(a, b), Infinity);
        const high = numbers.reduce((a, b) => Math.max(a, b), -Infinity);
        if (table.columns.some(Boolean)) {
            const head = grid.createTHead().insertRow();
            head.append(el('th'));
            for (const column of table.columns) head.append(el('th', '', column));
        }
        const body = grid.createTBody();
        for (const [r, row] of table.rows.entries()) {
            const line = body.insertRow();
            line.append(el('th', '', row.head));
            for (let c = 0; c < table.columns.length; c++) {
                const cell = line.insertCell();
                if (c >= row.cells.length) { cell.className = 'none'; continue; }
                const text = cellText(row.cells[c]);
                const endless = infinite(text);
                cell.textContent = endless ? (text.startsWith('-') ? '-∞' : '∞') : text.length > 24 ? text.slice(0, 23) + '…' : text;
                if (endless || text.length > 24) cell.title = text;
                if (endless || text === '0' || text === '.' || text === 'false') cell.className = 'faint';
                else if (text === '#' || text === 'true') cell.className = 'solid';
                else if (high > low && /^-?\d/.test(text)) cell.style.setProperty('--heat', `${Math.round((Number(text) - low) / (high - low) * 42)}%`);
                if (before) {
                    const old = before.rows[r]?.cells[c];
                    if (old === undefined || cellText(old) !== text) {
                        cell.classList.add('changed');
                        if (old !== undefined) cell.title = I18n.t('Previous value: {0}', cellText(old));
                    }
                }
            }
        }
        wrap.append(grid);
        return wrap;
    }

    /** A linked list as boxes in reading order: values, arrows, the pointers that stand on each node. */
    function drawList(linked, marks, before) {
        const wrap = el('div', 'dbg-pic-list');
        wrap.setAttribute('translate', 'no');
        const old = before && new Map(before.nodes.map(node => [node.id, node]));
        linked.nodes.forEach((node, i) => {
            const was = old?.get(node.id);
            const names = marks.get(node.id) || [];
            const item = el('span', 'dbg-pic-item');
            const box = el('span', 'dbg-pic-box' + (node.bad ? ' bad' : '') + (node.on ? ' on' : ''), node.bad ? '?' : cut(node.text, 18) || '·');
            box.title = node.title;
            if (node.rest) box.append(el('small', '', cut(node.rest, 18)));
            if (old && (!was || was.text !== node.text || was.rest !== node.rest || was.on !== node.on)) box.classList.add('changed');
            item.append(box, el('span', 'dbg-pic-names', names.join(' ')));
            const next = node.links[0]?.[2] ?? null;
            const both = next && linked.nodes[i + 1]?.back.includes(node.id);
            const arrow = el('span', 'dbg-pic-arrow' + (was && (was.links[0]?.[2] ?? null) !== next ? ' changed' : ''), node.bad ? '' : both ? '⇄' : '→');
            wrap.append(item, arrow);
        });
        const last = linked.nodes[linked.nodes.length - 1];
        if (!last.bad) {
            const end = linked.end === 'loop' ? `↺ ${cut(linked.nodes[linked.loop].text, 10)}` : linked.end === 'more' ? '…' : '∅';
            const box = el('span', 'dbg-pic-end', end);
            box.title = linked.end === 'loop' ? I18n.t('Back to an earlier node') : linked.end === 'null' ? 'nullptr' : '';
            wrap.append(box);
        }
        return wrap;
    }

    const edgeId = ({ from, to, weight }, base) => `${from + base}>${to + base}|${weight ?? ''}`;

    /**
     * The pictures shown in one place.
     * @param {{host: HTMLElement, read: (expr: string) => Promise<{ok: boolean, tree?: object, error?: string}>,
     *   onChange: () => void, pointers?: () => Array<[string, string]>}} options onChange: a picture was added,
     *   removed or needs other values; pointers: the pointer variables in sight, as [name, address]
     */
    function create({ host, read, onChange, pointers = () => [] }) {
        const cards = [];

        function addCard(expr) {
            const card = { expr, view: null, values: '', now: null, before: null, graph: null, seenIn: new Map() };
            const root = el('div', 'dbg-pic');
            const head = el('div', 'dbg-pic-head');
            const name = el('span', 'dbg-pic-name', expr);
            name.setAttribute('translate', 'no');
            const views = el('div', 'dbg-pic-views');
            views.setAttribute('role', 'group');
            views.setAttribute('aria-label', 'Show as');
            const values = el('input', 'dbg-pic-values');
            values.placeholder = '+ values';
            values.title = 'An array to write next to the nodes, e.g. dist';
            values.spellcheck = false;
            const close = el('button', 'dbg-pic-close', '×');
            close.type = 'button';
            close.title = 'Close picture';
            close.setAttribute('aria-label', 'Close picture');
            const body = el('div', 'dbg-pic-body');
            head.append(name, views, values, close);
            root.append(head, body);
            host.append(root);
            Object.assign(card, { root, viewsEl: views, valuesEl: values, body });
            close.addEventListener('click', () => remove(card));
            const setValues = () => {
                const text = values.value.trim();
                if (text === card.values) return;
                card.values = text;
                onChange();
            };
            values.addEventListener('change', setValues);
            values.addEventListener('keydown', (e) => { if (e.key === 'Enter') setValues(); });
            cards.push(card);
            return card;
        }

        function remove(card) {
            cards.splice(cards.indexOf(card), 1);
            card.root.remove();
            onChange();
        }

        function note(card, text) {
            card.body.append(el('p', 'dbg-pic-note', text));
        }

        /** Nodes joined by pointers, as a tree or, when two lead to the same one, as a graph. */
        function drawNodes(card, linked, marks) {
            const { tree } = card.now;
            const before = toLinked(card.before?.tree);
            const old = before && new Map(before.nodes.map(node => [node.id, node]));
            const letters = alphabet(tree);
            const nodes = [];
            const edges = [];
            const place = new Map([[0, 0]]);
            const from = (i) => {
                const node = linked.nodes[i];
                const was = old?.get(node.id);
                return {
                    id: node.id, label: node.bad ? '?' : cut(node.text, 5), on: node.on, title: node.title,
                    text: (marks.get(node.id) || []).join(' '),
                    changed: !!old && (!was || was.text !== node.text || was.rest !== node.rest || was.on !== node.on),
                };
            };
            if (linked.nodes.length) nodes.push(from(0));
            // Numbered in the order they are met, left before right: the layout keeps that order.
            const index = new Map(linked.nodes.map((node, i) => [node.id, i]));
            for (let k = 0, queue = [0]; k < queue.length; k++) {
                const { links } = linked.nodes[queue[k]];
                // A lone child of a node with two places leans to its side: a dot takes the empty one.
                const pair = linked.kind === 'tree' && tree.forward.length === 2 && links.length === 2 && links.some(([, , to]) => to);
                for (const [, label, to] of links) {
                    const i = index.get(to);
                    if (i === undefined) {
                        if (pair && !to) { edges.push({ from: place.get(queue[k]), to: nodes.length }); nodes.push({ id: `${linked.nodes[queue[k]].id}-`, ghost: true, label: '', title: 'nullptr' }); }
                        continue;
                    }
                    if (!place.has(i)) { place.set(i, nodes.length); nodes.push(from(i)); queue.push(i); }
                    edges.push({
                        from: place.get(queue[k]), to: place.get(i), ...(label === '' ? {} : { weight: letters ? String.fromCharCode(97 + Number(label)) : linkLabel(label) }),
                        isNew: !!old?.has(linked.nodes[queue[k]].id) && !old.get(linked.nodes[queue[k]].id).links.some(([, , id]) => id === to),
                    });
                }
            }
            const key = `linked|${nodes.map(n => n.id).join(' ')}|${edges.map(e => `${e.from}>${e.to}`).join(' ')}`;
            const wrap = TestRowTools.drawGraph({ count: nodes.length, edges, roots: [0] }, {
                base: 0, directed: linked.kind === 'graph', readOnly: true, nodes, edgeChanged: old ? (e) => e.isNew : null,
            }, I18n.t('{0} nodes · {1} edges', linked.nodes.length, linked.edges.length), [], null, card.graph?.key === key ? card.graph.state : undefined);
            wrap.dataset.key = key;
            return wrap;
        }

        function draw(card) {
            const { now, before } = card;
            const scroll = card.body.querySelector('.dbg-pic-scroll');
            const at = scroll ? [scroll.scrollLeft, scroll.scrollTop] : null;
            const drawn = card.body.querySelector('.test-graph-wrap');
            if (drawn) card.graph = { key: drawn.dataset.key, state: drawn.graphState() };
            card.body.replaceChildren();
            const { views, best } = now?.tree ? viewsOf(now.tree, card.expr) : { views: [], best: null };
            // The first guess stays while it can: rows of a graph being read change shape at every line.
            const empty = (now?.tree?.k === 'seq' && !now.tree.items.length) || (now?.tree?.k === 'link' && !now.tree.nodes.length);
            if (!card.view && best && !empty) card.view = best;
            const view = views.includes(card.view) ? card.view : best;

            card.viewsEl.replaceChildren(...(views.length > 1 ? views : []).map(id => {
                const button = el('button', '', VIEW_LABELS[id]);
                button.type = 'button';
                button.setAttribute('aria-pressed', String(id === view));
                button.addEventListener('click', () => { card.view = id; draw(card); });
                return button;
            }));
            const linked = toLinked(now?.tree);
            card.valuesEl.hidden = !!linked || (view !== 'graph' && view !== 'tree');

            if (!now?.tree) { note(card, /Cannot access memory/.test(now?.error) ? I18n.t('Not readable yet: it may not be initialized.') : now?.error || I18n.t('Not available here')); return; }
            if (empty) { note(card, now.tree.k === 'link' ? 'nullptr' : I18n.t('No elements')); return; }
            if (!view) { note(card, cellText(now.tree)); return; }

            if (linked) {
                const marks = new Map();
                for (const [name, id] of [...now.tree.names, ...(now.pointers || [])]) marks.set(id, [...new Set([...(marks.get(id) || []), name])]);
                card.body.append(linked.kind === 'list' ? drawList(linked, marks, toLinked(before?.tree)) : drawNodes(card, linked, marks));
                if (now.tree.more) note(card, I18n.t('Showing the first {0} nodes', now.tree.nodes.length));
                return;
            }

            if (view === 'table') {
                const table = toTable(now.tree);
                card.body.append(drawTable(table, before?.tree ? toTable(before.tree) : null));
                if (at) card.body.firstElementChild.scrollTo(...at);
                if (table.moreRows || table.moreColumns) {
                    note(card, I18n.t('Showing the first {0} × {1} cells', table.rows.length, table.columns.length));
                }
                return;
            }

            const make = view === 'graph' ? toGraph : toParents;
            const old = before?.tree ? make(before.tree) : null;
            const graph = make(now.tree, !!old && old.directed === false);
            const { base, count, edges, roots, directed } = graph;
            if (!count) { note(card, I18n.t('No elements')); return; }
            const isNew = ({ from, to, weight }) => {
                const [a, b] = [from + base, to + base];
                const fresh = (x, y) => graph.raw.has(`${x}>${y}|${weight ?? ''}`) && !old.raw.has(`${x}>${y}|${weight ?? ''}`);
                return fresh(a, b) || (!directed && fresh(b, a));
            };
            const labels = (tree) => (tree?.k === 'seq' ? tree.items.map(item => cellText(item))
                : tree?.k === 'map' ? tree.entries.reduce((list, [key, value]) => { if (isInt(key)) list[Number(key)] = cellText(value); return list; }, []) : []);
            const texts = card.values ? labels(now.values) : [];
            const oldTexts = card.values && before?.values ? labels(before.values) : null;
            const nodes = Array.from({ length: count }, (_, i) => {
                const text = texts[i + base];
                return {
                    text: text === undefined ? '' : infinite(text) ? (text.startsWith('-') ? '-∞' : '∞') : text.length > 14 ? text.slice(0, 13) + '…' : text,
                    on: text === 'true',
                    changed: !!oldTexts && text !== undefined && oldTexts[i + base] !== text,
                };
            });
            // Nodes stay where they are (also where the user put them) until an edge comes or goes.
            const key = `${view}|${base}|${count}|${edges.map(e => edgeId(e, base)).join(' ')}`;
            const keep = card.graph?.key === key ? card.graph.state : undefined;
            const summary = I18n.t('{0} nodes · {1} edges', count, edges.length);
            const wrap = TestRowTools.drawGraph({ count, edges, roots }, {
                base, directed: directed && view !== 'tree', readOnly: true, nodes,   // the root on top says which way a tree goes
                edgeChanged: old ? isNew : null,
            }, summary, [], null, keep);
            wrap.dataset.key = key;
            card.body.append(wrap);
            if (card.values && now.valuesError) note(card, now.valuesError);
            if (graph.more || graph.dropped) note(card, I18n.t('Only part of this variable is drawn.'));
        }

        /** Put new values on a card; the ones it showed become "before". */
        function show(card, now, before) {
            card.before = before;
            card.now = now;
            card.root.classList.toggle('stale', !now?.tree);
            draw(card);
            if (!card.seen) { card.seen = true; card.root.scrollIntoView({ block: 'nearest' }); }
        }

        return {
            get size() { return cards.length; },
            has: (expr) => cards.some(card => card.expr === expr),
            toggle(expr) {
                const card = cards.find(c => c.expr === expr);
                if (card) { remove(card); return; }
                addCard(expr);
                onChange();
            },
            /**
             * Read every picture again. `moved`: the program ran since, so differences are marked,
             * against what the same call (`frame`: { depth, func }) last showed.
             * @returns {Promise<object|null>} what was read, for showRecorded; null when `stale` said to stop
             */
            async refresh(stale, moved, frame = { depth: 0, func: '' }) {
                const recorded = {};
                const key = `${frame.depth}:${frame.func}`;
                const inSight = pointers();
                await Promise.all(cards.slice().map(async (card) => {
                    const values = card.values;
                    const [main, side] = await Promise.all([read(card.expr), values ? read(values) : null]);
                    if (stale() || !cards.includes(card)) return;
                    const now = {
                        tree: main?.ok ? main.tree : null,
                        error: main?.ok ? '' : main?.error || '',
                        values: side?.ok ? side.tree : null,
                        valuesError: values && !side?.ok ? side?.error || '' : '',
                    };
                    if (now.tree?.k === 'link') now.pointers = inSight;
                    recorded[card.expr] = now;
                    // Calls deeper than this one have returned; their locals are gone.
                    if (moved) for (const [k, seen] of card.seenIn) if (seen.depth > frame.depth) card.seenIn.delete(k);
                    const seen = card.seenIn.get(key);
                    const before = moved ? seen?.now || null : seen?.before || null;
                    show(card, now, before);
                    card.seenIn.set(key, { depth: frame.depth, now, before });
                    now.frame = key;
                }));
                return stale() ? null : recorded;
            },
            /** Show an earlier step from what refresh() returned then, against the step before it. */
            showRecorded(step, previous) {
                for (const card of cards) {
                    const now = step?.[card.expr];
                    const old = previous?.[card.expr];
                    show(card, now || { error: I18n.t('Not recorded at this step') }, now && old?.frame === now.frame ? old : null);
                }
            },
            /** Forget the values: another run starts with nothing marked as changed. */
            reset() {
                for (const card of cards) { card.before = null; card.seenIn.clear(); }
            },
        };
    }

    return { create, canShow, viewsOf, toGraph, toParents, toTable, toLinked, cellText, nameOf, shortValue, isSummary };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = DebugPictures;
else window.DebugPictures = DebugPictures;
