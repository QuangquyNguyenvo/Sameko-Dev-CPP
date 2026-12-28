'use strict';

/**
 * Checks every theme folder. node tools/check.js [--write]
 *   --write  draws preview.svg again first (after colours were edited by hand)
 */

const fs = require('fs');
const path = require('path');
const { gate, themeIds, readTheme } = require('./lib');
const { drawPreview } = require('./preview');

function checkAll(dir, { write = false } = {}) {
    let bad = 0;
    for (const id of themeIds(dir)) {
        if (write) {
            const { theme, problems } = gate.checkTheme(JSON.parse(fs.readFileSync(path.join(dir, id, 'theme.json'), 'utf8')));
            if (!problems.length) fs.writeFileSync(path.join(dir, id, 'preview.svg'), drawPreview(theme));
        }
        const { problems } = readTheme(dir, id);
        if (problems.length) bad++;
        console.log(problems.length ? `not ok  ${id}\n${problems.map(p => '        ' + p).join('\n')}` : `ok      ${id}`);
    }
    return bad;
}

if (require.main === module) process.exitCode = checkAll(path.join(__dirname, '..', 'themes'), { write: process.argv.includes('--write') }) ? 1 : 0;

module.exports = { checkAll };
