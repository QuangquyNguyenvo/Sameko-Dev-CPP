// ============================================================================
// VS CODE SNIPPETS - read a VS Code snippets file (cpp.json, *.code-snippets) (#95)
// ============================================================================
// A VS Code snippets file is JSON with comments and trailing commas:
//   { "Name": { "prefix": "fori" | ["a", "b"], "body": "line" | ["line", ...],
//               "description": "...", "scope": "cpp,c" } }
// Each prefix becomes one Sameko snippet { trigger, name, content, lang }. The body syntax
// ($1, ${1:x}, $0, ${TM_FILENAME}) is the same snippet syntax Monaco inserts.

// VS Code language id -> Sameko snippet lang (see SNIPPET_LANGS in snippet-editor.js).
const VSCODE_SNIPPET_LANGS = {
    cpp: 'cpp', c: 'c', python: 'python', java: 'java', kotlin: 'kotlin', rust: 'rust',
    go: 'go', pascal: 'pascal', objectpascal: 'pascal', javascript: 'javascript'
};

/**
 * Removes // and /* *\/ comments and trailing commas outside strings, and escapes control
 * characters inside them, so JSON.parse reads what VS Code reads.
 */
function stripJsonComments(text) {
    let out = '';
    let i = 0;
    const n = text.length;
    while (i < n) {
        const ch = text[i];
        if (ch === '"') {
            let j = i + 1;
            while (j < n && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
            // VS Code reads a raw tab or line break in a string; JSON.parse does not.
            out += text.slice(i, j + 1).replace(/[\u0000-\u001f]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
            i = j + 1;
        } else if (ch === '/' && text[i + 1] === '/') {
            while (i < n && text[i] !== '\n') i++;
        } else if (ch === '/' && text[i + 1] === '*') {
            const end = text.indexOf('*/', i + 2);
            i = end < 0 ? n : end + 2;
        } else {
            out += ch;
            i++;
        }
    }
    // Trailing commas: a comma followed only by whitespace before } or ]. Strings are intact
    // here, so this regex could only misfire on a string that ends in ",  }" — not worth parsing.
    return out.replace(/,(\s*[}\]])/g, '$1');
}

/** The lang a snippet goes to: its own `scope`, else the file name (cpp.json), else C/C++. */
function vsCodeSnippetLang(scope, fileName) {
    const scopes = String(scope || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    if (scopes.length) {
        const langs = [...new Set(scopes.map(s => VSCODE_SNIPPET_LANGS[s]).filter(Boolean))];
        if (langs.length === 1) return langs[0];
        if (langs.length && langs.every(l => l === 'c' || l === 'cpp')) return 'c-cpp';
    }
    const base = String(fileName || '').replace(/^.*[\\/]/, '').replace(/\.(json|code-snippets)$/i, '').toLowerCase();
    return VSCODE_SNIPPET_LANGS[base] || 'c-cpp';
}

/**
 * Snippets in a VS Code snippets file. Throws when the text is not a snippets file.
 * Entries without a prefix or a body are skipped.
 */
function parseVsCodeSnippets(text, fileName) {
    const data = JSON.parse(stripJsonComments(String(text).replace(/^﻿/, '')));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Not a VS Code snippets file');
    const snippets = [];
    for (const [name, entry] of Object.entries(data)) {
        if (!entry || typeof entry !== 'object') continue;
        const prefixes = (Array.isArray(entry.prefix) ? entry.prefix : [entry.prefix])
            .filter(p => typeof p === 'string' && p.trim());
        const body = Array.isArray(entry.body) ? entry.body.join('\n') : entry.body;
        if (!prefixes.length || typeof body !== 'string' || !body.trim()) continue;
        const lang = vsCodeSnippetLang(entry.scope, fileName);
        for (const prefix of prefixes) {
            snippets.push({ trigger: prefix.trim().replace(/\s+/g, '_'), name: String(name), content: body, lang });
        }
    }
    return snippets;
}

const VsCodeSnippets = { parse: parseVsCodeSnippets, stripJsonComments, langOf: vsCodeSnippetLang };
if (typeof module !== 'undefined' && module.exports) module.exports = VsCodeSnippets; else window.VsCodeSnippets = VsCodeSnippets;
