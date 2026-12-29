'use strict';

// Reading a VS Code snippets file into Sameko snippets (#95).

const VsCodeSnippets = require('../../src/features/snippets/vscode-snippets.js');

let failed = 0;
function check(name, ok) {
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`);
    if (!ok) failed++;
}

const TAB = '\t';
const file = '\uFEFF{\n'
    + '    // Place your snippets for cpp here.\n'
    + '    "For loop": {\n'
    + '        "prefix": ["fori", "for i"],\n'
    + '        "body": [\n'
    + '            "for (int ${1:i} = 0; $1 < ${2:n}; ++$1) {",\n'
    + '            "\\t$0",\n'                    // an escaped tab, as VS Code writes it
    + '            "' + TAB + 'end",\n'          // a raw tab, which VS Code also reads
    + '            "}"\n'
    + '        ],\n'
    + '        "description": "Loop // not a comment"\n'
    + '    },\n'
    + '    /* block comment */\n'
    + '    "Fast IO": { "prefix": "fastio", "body": "ios::sync_with_stdio(false);", },\n'
    + '    "No prefix": { "body": "x" },\n'
    + '    "Python main": { "prefix": "pymain", "body": "if __name__ == \'__main__\':", "scope": "python" },\n'
    + '    "C family": { "prefix": "cf", "body": "y", "scope": "c, cpp" },\n'
    + '}';

const snippets = VsCodeSnippets.parse(file, 'C:\\Users\\me\\snippets\\cpp.json');
const by = t => snippets.find(s => s.trigger === t);
check('comments, BOM and trailing commas are accepted', snippets.length === 5);
check('each prefix is a snippet; spaces become _', !!by('fori') && !!by('for_i'));
check('body lines join with newlines', by('fori').content === 'for (int ${1:i} = 0; $1 < ${2:n}; ++$1) {\n\t$0\n\tend\n}');
check('the entry name is kept', by('fastio').name === 'Fast IO');
check('the file name gives the language', by('fastio').lang === 'cpp');
check('scope overrides the file name', by('pymain').lang === 'python');
check('c + cpp scope is C/C++', by('cf').lang === 'c-cpp');
check('a .code-snippets file without scope is C/C++',
    VsCodeSnippets.parse('{"a":{"prefix":"a","body":"b"}}', 'mine.code-snippets')[0].lang === 'c-cpp');
check('"//" inside a string survives', VsCodeSnippets.stripJsonComments('{"a":"http://x"}') === '{"a":"http://x"}');
check('commas inside the text stay, trailing ones go', JSON.stringify(JSON.parse(VsCodeSnippets.stripJsonComments(
    '{"a": ["foo(${1:a}, ${2:, })", "int a[] = {1, 2, };", /* c */ ] , }'))) === JSON.stringify({ a: ['foo(${1:a}, ${2:, })', 'int a[] = {1, 2, };'] }));
let threw = false;
try { VsCodeSnippets.parse('[1, 2]', 'x.json'); } catch (_) { threw = true; }
check('a JSON array is not a snippets file', threw);

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
