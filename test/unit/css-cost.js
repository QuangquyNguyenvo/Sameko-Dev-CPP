#!/usr/bin/env node
'use strict';

/*
 * `body:has(…)` makes the browser look at the whole page again after every change anywhere in it.
 * One such rule made a debugger step with a large array take 1.9 s instead of 0.4 s. Put a class on
 * the element from JS, or ask a small container (`.card:has(…)`).
 *
 *   node test/unit/css-cost.js
 */

const fs = require('fs');
const path = require('path');

const STYLES = path.join(__dirname, '..', '..', 'src', 'styles');

/** The parts of a selector between spaces, commas and combinators: "a:not(b c) > d" -> a:not(b c), d. */
function parts(selector) {
    const out = [''];
    let depth = 0;
    for (const c of selector) {
        if (c === '(' || c === '[') depth++;
        if (c === ')' || c === ']') depth--;
        if (!depth && /[\s,>+~]/.test(c)) out.push(''); else out[out.length - 1] += c;
    }
    return out;
}
const asksWholePage = selector => parts(selector).some(part => /^(?:body|html|:root|\*|:has\()/.test(part) && part.includes(':has('));

/** The selectors of a stylesheet that ask the whole page, as "line: selector". */
function wholePage(css) {
    const bare = css.replace(/\/\*[\s\S]*?\*\//g, c => c.replace(/[^\n]/g, ' '));
    const found = [];
    for (const m of bare.matchAll(/[^{};]+(?=\{)/g)) {
        const at = m.index + m[0].search(/\S/);
        if (asksWholePage(m[0])) found.push(`${bare.slice(0, at).split('\n').length}: ${m[0].trim()}`);
    }
    return found;
}

let failed = 0;
function check(name, problems) {
    if (problems.length) failed++;
    console.log(`  ${problems.length ? 'FAIL' : 'PASS'}  ${name}${problems.length ? ': ' + problems.join(' | ') : ''}`);
}

const cases = [
    ['body:has(.x) .y {}', 1], ['a, html[data-a="b"]:has(.x) {}', 1], [':root:not([data-a]):has(.x) {}', 1],
    ['*:has(.x) {}', 1], [':has(> .x) {}', 1], ['.a :has(.x) {}', 1], ['body:not(:has(.x)) {}', 1], ['@media print { body.dark:has(.x) {} }', 1],
    ['.card:has(.x) {}', 0], ['body .card:has(.x) {}', 0], [':root .card:has(.x) .y {}', 0], ['.card:not(:has(> .x)) {}', 0], ['html:not([a="b"]) #c:not(:has(.x)) .y {}', 0], ['/* body:has(.x) {} */ .a {}', 0],
];
check('the search finds the rules it should', cases.filter(([css, n]) => wholePage(css).length !== n).map(([css]) => css));

const files = fs.readdirSync(STYLES, { recursive: true }).map(String).filter(f => f.endsWith('.css'));
check('no rule asks the whole page', [
    ...(files.length ? [] : ['no stylesheets found']),
    ...files.flatMap(f => wholePage(fs.readFileSync(path.join(STYLES, f), 'utf8')).map(at => `${f.replace(/\\/g, '/')}:${at}`)),
]);
console.log(`${2 - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
