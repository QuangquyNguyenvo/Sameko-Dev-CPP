/**
 * Sameko Dev C++ IDE - where C++ text is not code: comments, strings and raw strings.
 * @module app/shared/cpp-text
 */

'use strict';

// A number comes first: the ' in 1'000 opens no character.
const TOKEN = /(?<!\w)\d[\w'.]*|\/\/(?:\\\r?\n|[^\n])*|\/\*[^]*?(?:\*\/|$)|(?<!\w)(?:u8|[uUL])?R"([^()\\\s"]{0,16})\([^]*?\)\1"|"(?:\\[^]|[^"\\\n])*"|'(?:\\[^]|[^'\\\n])*'/g;
const isRaw = token => /^(?:u8|[uUL])?R"/.test(token);

/** Where a line that starts with # is no directive: in a comment or a raw string. @returns {[number, number][]} */
function hiddenRanges(text) {
    const ranges = [];
    for (const { 0: token, index } of text.matchAll(TOKEN)) {
        if (token.startsWith('//') || token.startsWith('/*') || isRaw(token)) ranges.push([index, index + token.length]);
    }
    return ranges;
}

/**
 * `text` with the raw strings of `original`, whose contents a formatter must not touch.
 * @returns {string|null} null when they are not the same ones
 */
function withRawStringsOf(original, text) {
    const raws = [...original.matchAll(TOKEN)].map(([token]) => token).filter(isRaw);
    let at = 0;
    const out = text.replace(TOKEN, token => (isRaw(token) ? raws[at++] ?? '' : token));
    return at === raws.length ? out : null;
}

module.exports = { hiddenRanges, withRawStringsOf };
