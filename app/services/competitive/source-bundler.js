/**
 * Sameko Dev C++ IDE - one-file source for online judges
 *
 * A judge takes one file, so a solution that keeps its library next to it
 * (`#include "lib/dsu.hpp"`) fails to compile there. Before a C/C++ submit, every
 * `#include "…"` that names a file found relative to the including file is replaced by that
 * file's text, recursively, each file once. A file first included inside an #if, which the judge may
 * skip, is pasted again where it is needed outside of it. Nothing else changes: `#include <…>`, and a quoted
 * include that names no file there (testlib.h, a header the judge has), stay as written, so a
 * solution without local headers is submitted byte for byte as it is in the editor.
 * @module app/services/competitive/source-bundler
 */

'use strict';

const fs = require('fs');
const path = require('path');

const { hiddenRanges } = require('../../shared/cpp-text');

const DIRECTIVE = /^[ \t]*#[ \t]*(?:(if|ifdef|ifndef|elif|elifdef|elifndef|else|endif)\b|include[ \t]*"([^"\r\n]+)")[^\r\n]*$/gm;
/** A header that starts with its own include guard: that #ifndef is no condition. */
const OWN_GUARD = /^(?:\s|\/\/[^\n]*|\/\*[^]*?\*\/)*#[ \t]*ifndef[ \t]+(\w+)\s+#[ \t]*define[ \t]+\1\b/;
const PRAGMA_ONCE = /^[ \t]*#[ \t]*pragma[ \t]+once[ \t]*(\/\/[^\r\n]*)?\r?\n?/gm;
const MAX_HEADER_BYTES = 512 * 1024;   // larger is not a personal library (a copied bits/stdc++.h, a PCH)

function sameFile(a, b) {
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * @param {string} source   the main file's text, as in the editor (may be unsaved)
 * @param {string} filePath the main file on disk; its folder is where relative includes start
 * @param {{ openFiles?: Object<string,string> }} [options] unsaved text of open files, by path
 * @returns {{ source: string, merged: string[] }} merged: the included files, relative to the main file's folder
 */
function bundleIncludes(source, filePath, options = {}) {
    const text = String(source ?? '');
    if (!filePath || !path.isAbsolute(filePath) || !text.includes('#')) return { source: text, merged: [] };
    const baseDir = path.dirname(filePath);
    const open = new Map();
    for (const [p, t] of Object.entries(options.openFiles || {})) {
        if (typeof t === 'string' && path.isAbsolute(p)) open.set(path.resolve(p).toLowerCase(), t);
    }
    // Where each file was pasted: the #if branches around it, outermost first ([] is always compiled).
    const pasted = [{ file: path.resolve(filePath), branch: [] }];
    const merged = [];
    let branches = 0;

    const readHeader = (full) => {
        const unsaved = open.get(full.toLowerCase());
        if (unsaved !== undefined) return unsaved.replace(/^\uFEFF/, '');
        try {
            const st = fs.statSync(full);
            if (!st.isFile() || st.size > MAX_HEADER_BYTES) return null;
            return fs.readFileSync(full, 'utf8').replace(/^\uFEFF/, '');
        } catch (_) {
            return null;
        }
    };

    /** @param {string[]} including the files being pasted; @param {number[]} outer the #if branches around */
    const expand = (code, dir, including, outer) => {
        const hidden = hiddenRanges(code);
        const isHidden = (at) => hidden.some(([from, to]) => at >= from && at < to);
        const inner = [];   // this file's own open #if branches; null for its include guard
        let guard = including.length && OWN_GUARD.test(code);
        return code.replace(DIRECTIVE, (line, condition, name, offset) => {
            if (isHidden(offset + line.indexOf('#'))) return line;
            if (condition) {
                if (condition === 'endif') inner.pop();
                else if (condition.startsWith('if')) inner.push(guard ? null : ++branches);
                else if (inner.length) inner[inner.length - 1] = ++branches;
                guard = false;
                return line;
            }
            // bits/… is a copy of the compiler's own headers, never a library to paste in.
            if (including.length > 32 || /(^|[\\/])bits[\\/]/.test(name)) return line;
            const full = path.resolve(dir, name);
            const branch = [...outer, ...inner.filter(Boolean)];
            const before = pasted.filter(({ file }) => sameFile(file, full));
            if (including.some(file => sameFile(file, full)) || before.some(p => p.branch.every((id, i) => branch[i] === id))) {
                return `// ${line.trim()} (merged above)`;
            }
            const body = readHeader(full);
            if (body === null) return line;
            pasted.push({ file: full, branch });
            const label = path.relative(baseDir, full).replace(/\\/g, '/');
            if (!merged.includes(label)) merged.push(label);
            const once = body.replace(new RegExp(PRAGMA_ONCE.source, 'gm'), '');
            const content = expand(once, path.dirname(full), [...including, full], branch).replace(/\s+$/, '');
            // Pasted more than once, perhaps: only the first that is compiled counts.
            const id = `SAMEKO_INC_${merged.indexOf(label) + 1}`;
            const guarded = branch.length || before.length ? `#ifndef ${id}\n#define ${id}\n${content}\n#endif` : content;
            return `// ---- begin ${label} ----\n${guarded}\n// ---- end ${label} ----`;
        });
    };

    const out = expand(text, baseDir, [], []);
    return merged.length ? { source: out, merged } : { source: text, merged: [] };
}

module.exports = { bundleIncludes };
