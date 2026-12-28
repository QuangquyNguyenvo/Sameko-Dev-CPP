'use strict';

/**
 * A theme's colours drawn as a small window, so that the person who approves a theme sees it
 * without installing it. Only for themes that passed the gate: every value put in the picture is a
 * colour of a known shape, a number, or text that is escaped here.
 */

const CODE = [
    [['keyword', '#include '], ['string', '<bits/stdc++.h>']],
    [['keyword', 'using namespace '], ['variable', 'std'], ['foreground', ';']],
    [],
    [['comment', '// the longest run of equal numbers']],
    [['type', 'int '], ['function', 'longest'], ['bracket', '('], ['type', 'vector'], ['operator', '<'], ['type', 'int'], ['operator', '>& '], ['variable', 'a'], ['bracket', ') {']],
    [['type', '    int '], ['variable', 'best '], ['operator', '= '], ['number', '0'], ['foreground', ', '], ['variable', 'run '], ['operator', '= '], ['number', '0'], ['foreground', ';']],
    [['keyword', '    for '], ['bracket', '('], ['type', 'int '], ['variable', 'i '], ['operator', '= '], ['number', '1'], ['foreground', '; '], ['variable', 'i '], ['operator', '< '], ['variable', 'n'], ['foreground', '; '], ['variable', 'i'], ['operator', '++'], ['bracket', ')']],
    [['variable', '        best '], ['operator', '= '], ['function', 'max'], ['bracket', '('], ['variable', 'best'], ['foreground', ', '], ['operator', '++'], ['variable', 'run'], ['bracket', ')'], ['foreground', ';']],
    [['keyword', '    return '], ['variable', 'best'], ['foreground', ';']],
    [['bracket', '}']],
];

const escape = (text) => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

function drawPreview({ name, author, type, colors, editor }) {
    const pick = (...keys) => keys.map(key => colors[key]).find(Boolean) || '#808080';
    const page = type === 'light' ? '#ffffff' : '#000000';
    const base = pick('bgOceanDark', 'bgBase', 'editorBg');
    const box = (x, y, w, h, fill, r = 14) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}"/>`;
    const text = (x, y, fill, words, size = 13, more = '') => `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}"${more}>${escape(words)}</text>`;
    const codeColor = (kind) => {
        const own = editor.syntax[kind]?.color;
        return own ? (own.startsWith('#') ? own : '#' + own) : editor.foreground;
    };
    const lines = CODE.map((parts, i) => `<text x="216" y="${100 + i * 21}" font-size="13" xml:space="preserve">${
        parts.map(([kind, words]) => `<tspan fill="${codeColor(kind)}"${editor.syntax[kind]?.fontStyle?.includes('italic') ? ' font-style="italic"' : ''}>${escape(words)}</tspan>`).join('')}</text>`);
    const panel = pick('bgPanel', 'editorBg');
    const terminal = [['terminalText', '$ g++ main.cpp -o main'], ['termLineSuccess', 'Compiled in 0.8 s'], ['termLineWarning', "warning: unused variable 'x'"], ['termLineError', 'error: expected a semicolon']];
    const swatches = ['accent', 'accentHover', 'success', 'warning', 'error', 'border', 'textPrimary', 'textSecondary', 'textMuted'];

    return [
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 760 470" font-family="ui-monospace, Consolas, monospace">',
        box(0, 0, 760, 470, page, 22), box(0, 0, 760, 470, base, 22),
        box(12, 12, 736, 40, pick('bgHeader-main', 'bgHeader', 'bgPanel')),
        text(30, 37, pick('textPrimary'), name, 15, ' font-weight="700"'),
        text(624, 37, pick('textSecondary'), author, 13, ' text-anchor="end"'),
        box(640, 19, 96, 26, pick('btnPrimaryBg', 'accent'), 13),
        text(688, 37, pick('btnPrimaryText', 'buttonTextOnAccent'), 'Run', 13, ' text-anchor="middle" font-weight="700"'),
        box(12, 62, 172, 396, base), box(12, 62, 172, 396, panel),
        box(22, 96, 152, 26, pick('accent'), 10), text(34, 114, pick('buttonTextOnAccent', 'btnPrimaryText'), 'main.cpp'),
        text(28, 84, pick('textPrimary'), 'Files', 13, ' font-weight="700"'),
        text(34, 144, pick('textSecondary'), 'brute.cpp'), text(34, 170, pick('textSecondary'), 'input.txt'), text(34, 196, pick('textMuted', 'textSecondary'), 'notes.md'),
        ...swatches.map((key, i) => `<circle cx="${38 + (i % 5) * 29}" cy="${400 + Math.floor(i / 5) * 29}" r="11" fill="${pick(key)}" stroke="${pick('borderStrong', 'border')}"/>`),
        box(194, 62, 554, 256, base), box(194, 62, 554, 256, pick('editorBg')), box(194, 62, 554, 256, editor.background),
        ...lines,
        box(194, 328, 554, 130, base), box(194, 328, 554, 130, pick('terminalBg', 'bgPanel')),
        ...terminal.map(([key, words], i) => text(216, 358 + i * 24, pick(key, 'textPrimary'), words)),
        '</svg>',
    ].join('\n') + '\n';
}

module.exports = { drawPreview };
