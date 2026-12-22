/**
 * Sameko Dev C++ IDE - Values as trees
 *
 * Turns what gdb prints for a variable (with the libstdc++ pretty printers, `print pretty off` and
 * `print repeats unlimited`) into plain data for the debugger's pictures. A node is one of:
 *
 *   "42"                                         a single value, as text
 *   { k: 'str', v, more }                        a string
 *   { k: 'seq', t, items, n, more }              array, vector, set, queue, ... (t names it; n is its
 *                                                real length when gdb says it, null otherwise). A stack may
 *                                                have `skipped`, how many below are left out; a
 *                                                priority_queue `order`: 'less', 'greater' or null
 *   { k: 'map', t, entries: [[key, value]], n, more }
 *   { k: 'rec', fields: [[name, value]] }        struct, pair or tuple
 *   { k: 'link', t, root, forward, nodes, names, more }   what a pointer leads to: a linked list, a tree of
 *                                                nodes, a trie. nodes: [{ id, fields, links: [[field,
 *                                                label, id or null]], bad }], ids are addresses; forward
 *                                                are the fields that lead on (not prev or parent); names:
 *                                                [[name, id]] of the pointers in the struct that owns it
 *
 * `more` means the container holds more than what is listed.
 *
 * @module app/services/debugger/value-tree
 */

'use strict';

const MAPS = new Set(['map', 'multimap', 'unordered_map', 'unordered_multimap', 'bitset']);
const CONTAINER = /(?:empty )?std::(?:__debug::|__cxx11::)?([a-z_]+)(?:<[^={}"]*?>)?(?: wrapping: std::(?:__debug::|__cxx11::)?[a-z_]+(?:<[^={}"]*?>)?)?(?: of length (\d+), capacity \d+| with (\d+) elements?| containing)?/y;
const FIELD = /([A-Za-z_$][\w$]*) = /y;
const ESCAPES = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v', e: '\x1b' };

/** @param {string} text a value as gdb prints it */
function parseValue(text) {
    let p = 0;
    const at = (s) => text.startsWith(s, p);
    const skipSpace = () => { while (/\s/.test(text[p] || '')) p++; };
    const match = (re) => { re.lastIndex = p; return re.exec(text); };

    function string() {
        let v = '';
        p++;
        while (p < text.length && text[p] !== '"') {
            if (text[p] !== '\\') { v += text[p++]; continue; }
            const octal = /\\([0-7]{1,3})/y;
            const m = match(octal);
            if (m) { v += String.fromCharCode(parseInt(m[1], 8)); p += m[0].length; continue; }
            v += ESCAPES[text[p + 1]] || text[p + 1] || '';
            p += 2;
        }
        p++;
        const more = at('...');
        if (more) p += 3;
        // A char array prints the zeros after its text too.
        const end = v.indexOf('\0');
        return { k: 'str', v: end < 0 ? v : v.slice(0, end), more: more && end < 0 };
    }

    /** Anything without a structure of its own: up to the "," "}" or "]" that ends it. */
    function leaf() {
        const from = p;
        let depth = 0;
        while (p < text.length) {
            const c = text[p];
            if (c === '"' || c === "'") {
                p++;
                while (p < text.length && text[p] !== c) p += text[p] === '\\' ? 2 : 1;
            } else if ('<([{'.includes(c)) depth++;
            else if (depth && '>)]}'.includes(c)) depth--;
            else if (!depth && (',}]'.includes(c) || at('...'))) break;
            p++;
        }
        const value = text.slice(from, p).trim();
        const char = /^-?\d+ ('(?:.|\\.+)')$/s.exec(value);
        return char ? char[1] : value;
    }

    function braces() {
        const items = [];
        let more = false;
        p++;
        while (p < text.length) {
            skipSpace();
            if (text[p] === '}') { p++; break; }
            if (text[p] === ',') { p++; continue; }
            if (at('...')) { more = true; p += 3; continue; }
            const item = {};
            const start = p;
            const field = match(FIELD);
            if (text[p] === '[') {
                p++;
                item.key = value();
                if (at('] = ')) p += 4;
            } else if (field) {
                item.name = field[1];
                p += field[0].length;
            } else if (text[p] === '<') {
                // "<Base> = {...}" is a base class; "<No data fields>" and "<error: ...>" are values.
                let depth = 0;
                do { if (text[p] === '<') depth++; else if (text[p] === '>') depth--; p++; } while (depth && p < text.length);
                if (at(' = ')) { item.name = text.slice(start, p); p += 3; } else p = start;
            }
            item.value = value();
            items.push(item);
            if (p === start) p++;   // never stand still on text this does not know
        }
        return { items, more };
    }

    function value() {
        skipSpace();
        if (text[p] === '"') return string();
        if (text[p] === '{') return shape('array', null, braces());
        const m = match(CONTAINER);
        if (m && !m[1].endsWith('_ptr')) {
            const start = p;
            p += m[0].length;
            const n = m[2] ?? m[3] ?? (m[0].startsWith('empty ') ? 0 : null);
            if (at(' = {')) {
                p += 3;
                return shape(m[1], n === null ? null : Number(n), braces());
            }
            if (Number(n) === 0 && n !== null && /^(?:$|[,}\].])/.test(text.slice(p, p + 1))) return shape(m[1], 0, { items: [], more: false });
            p = start;
        }
        return leaf();
    }

    function shape(t, n, { items, more }) {
        const cut = more || (n !== null && n > items.length);
        if (MAPS.has(t)) return { k: 'map', t, entries: items.map(i => [i.key ?? '', i.value]), n, more: cut };
        if (t === 'tuple') return { k: 'rec', fields: items.map((i, index) => [String(index), i.value]) };
        if (items.length && items.every(i => i.name)) {
            if (items.length === 1 && items[0].name === '_M_elems') return items[0].value;   // std::array
            return { k: 'rec', fields: items.map(i => [i.name, i.value]) };
        }
        return { k: 'seq', t, items: items.map(i => i.value), n, more: cut };
    }

    return value();
}

/** The address a printed pointer or smart pointer holds: null for a null one, undefined for anything else. */
function addressIn(value) {
    const m = typeof value === 'string' && (/^(?:\([^()]*\) )?(0x[0-9a-f]+)/.exec(value) || /^std::\w+_ptr\b.*get\(\) = (0x[0-9a-f]+)/.exec(value));
    if (!m) return typeof value === 'string' && /^std::\w+_ptr\b.*\(empty\)/.test(value) ? null : undefined;
    return /^0x0+$/.test(m[1]) ? null : m[1];
}

/** The pointers in one field: [[label, address, suffix]]; suffix leads there in C++, null when only a cast can. */
function pointersIn(field, value) {
    const own = addressIn(value);
    if (own !== undefined) return [['', own, /^std::/.test(value) ? null : field]];
    const listed = value?.k === 'seq' ? value.items.map((v, i) => [String(i), v])
        : value?.k === 'map' ? value.entries.map(([key, v]) => [typeof key === 'string' ? key : key?.v ?? '?', v]) : [];
    return listed.map(([label, v]) => [label, addressIn(v), value.t === 'array' && !/^std::/.test(v) ? `${field}[${label}]` : null])
        .filter(([, address]) => address);
}

/** How to read one element of these types from memory; null for any other type. */
function memoryReader(type) {
    const name = String(type || '').replace(/\b(?:const|volatile)\b/g, '').replace(/\s+/g, ' ').trim();
    const long = process.platform === 'win32' ? 4 : 8;
    const int = (size, signed) => ({
        size,
        read: (b, o) => String(size === 8 ? (signed ? b.readBigInt64LE(o) : b.readBigUInt64LE(o))
            : signed ? b.readIntLE(o, size) : b.readUIntLE(o, size)),
    });
    const char = (b, o) => {
        const code = b.readUInt8(o);
        return code >= 32 && code < 127 ? `'${String.fromCharCode(code)}'` : `'\\${code.toString(8).padStart(3, '0')}'`;
    };
    switch (name) {
        case 'bool': return { size: 1, read: (b, o) => (b.readUInt8(o) ? 'true' : 'false') };
        case 'char': return { size: 1, read: char };
        case 'short': return int(2, true);
        case 'unsigned short': return int(2, false);
        case 'int': return int(4, true);
        case 'unsigned int': return int(4, false);
        case 'long': return int(long, true);
        case 'unsigned long': return int(long, false);
        case 'long long': return int(8, true);
        case 'unsigned long long': return int(8, false);
        case 'float': return { size: 4, read: (b, o) => String(Number(b.readFloatLE(o).toPrecision(7))) };
        case 'double': return { size: 8, read: (b, o) => String(b.readDoubleLE(o)) };
        default: return null;
    }
}

module.exports = { parseValue, memoryReader, addressIn, pointersIn };
