#!/usr/bin/env node
'use strict';

/*
 * The renderer's plain <script> files share one global scope, but only `var`, `function` and an
 * explicit `window.X = …` put a name on `window`. A top-level `const`/`let`/`class` (Dock, App's
 * helpers…) is global yet `window.X` is undefined, so `window.Dock?.show(...)` silently does
 * nothing. That hid "New Terminal does not show the terminal" until a run by hand found it.
 * This suite fails on any `window.X` whose X is such a name.
 *
 * It also checks that every startup script has `defer`: they run in the order of index.html, and one
 * without it would run before those above it.
 *
 *   node test/unit/renderer-globals.js
 */

const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', 'src');
const SKIP_DIRS = new Set(['vendor', 'assets', 'locales']);

function jsFiles(dir, out = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) jsFiles(full, out); }
        else if (entry.name.endsWith('.js')) out.push(full);
    }
    return out;
}

const lexical = new Map();   // name -> file where a top-level const/let/class declares it
const onWindow = new Set();  // names that do end up on window
const uses = [];             // { name, where }

for (const file of jsFiles(SRC)) {
    const rel = path.relative(path.join(SRC, '..'), file).replace(/\\/g, '/');
    fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, i) => {
        let m;
        if ((m = line.match(/^(?:const|let|class)\s+([A-Za-z_$][\w$]*)/))) lexical.set(m[1], rel);
        if ((m = line.match(/^(?:var|function|async function)\s+([\w$]+)/))) onWindow.add(m[1]);
        for (const a of line.matchAll(/window\.([A-Za-z_$][\w$]*)\s*=(?!=)/g)) onWindow.add(a[1]);
        for (const a of line.matchAll(/window\[['"]([\w$]+)['"]\]\s*=/g)) onWindow.add(a[1]);
        for (const u of line.matchAll(/window\.([A-Za-z_$][\w$]*)/g)) uses.push({ name: u[1], where: `${rel}:${i + 1}` });
    });
}

const bad = uses.filter(u => lexical.has(u.name) && !onWindow.has(u.name));
if (bad.length) {
    console.log('  FAIL  window.X only reaches names put on window');
    for (const u of bad) {
        console.log(`        window.${u.name} at ${u.where}: ${u.name} is a top-level const/let/class in ${lexical.get(u.name)}; use typeof ${u.name} !== 'undefined' and the bare name`);
    }
    console.log(`0 passed, 1 failed`);
    process.exit(1);
}
console.log('  PASS  window.X only reaches names put on window');

const tags = fs.readFileSync(path.join(SRC, 'index.html'), 'utf8').match(/<script\s[^>]*\bsrc=[^>]*>/g) || [];
const early = tags.filter(tag => !/\sdefer(?=[\s>])/.test(tag));
if (!tags.length || early.length) {
    console.log('  FAIL  every startup script has defer: ' + (early.join(' ') || 'no scripts found'));
    console.log('1 passed, 1 failed');
    process.exit(1);
}
console.log('  PASS  every startup script has defer');
console.log('2 passed, 0 failed');
