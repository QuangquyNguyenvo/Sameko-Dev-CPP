'use strict';

/**
 * Adds a theme to themes/.
 *
 *   node tools/add.js --approved <folder>    in the workflow: a theme the maintainer approved
 *   node tools/add.js <file.json>            by hand: a theme of our own, saved from the app
 *
 * An approved theme was written by a stranger and passed the check when it came in. Here it is only
 * data once more: all of it goes through the gate again, and its pictures must be the ones that were
 * looked at. The folder holds theme.json, what sameko.dev/api/themes/publish/<id> answered, and the
 * pictures as files named after their kind.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { packages, gate, readTheme, themeIds, writeTheme } = require('./lib');

const THEMES = path.join(__dirname, '..', 'themes');
const SHA256 = /^[0-9a-f]{64}$/;
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

/**
 * @param {string} folder
 * @returns {{id?: string, problems: string[]}}
 */
function addApproved(folder, { dir = THEMES, today = new Date().toISOString().slice(0, 10) } = {}) {
    const sent = JSON.parse(fs.readFileSync(path.join(folder, 'theme.json'), 'utf8'));
    const { theme, problems } = gate.checkTheme(sent.theme);
    if (problems.length) return { problems };
    const files = gate.readListed(theme, sent.files);
    if (!files) return { problems: ['the pictures do not fit the theme'] };
    const images = {};
    for (const [kind, expected] of Object.entries(files)) {
        const bytes = fs.readFileSync(path.join(folder, kind));
        if (bytes.length !== expected.bytes || sha256(bytes) !== expected.sha256) return { problems: [`the picture ${kind} was damaged on the way; send the theme again`] };
        try { gate.checkPicture(bytes, kind, theme); } catch (error) { return { problems: [`images.${kind}: ${error.message}`] }; }
        images[kind] = bytes;
    }

    const id = sent.themeId;
    // The server made the name from the theme's; one it could not have made is refused.
    if (!packages.isId(id) || (packages.slugOf(theme.name) || `theme-${sha256(theme.name).slice(0, 10)}`) !== id || !SHA256.test(sent.sender)) throw new Error('not an answer of the server');
    let added = today;
    if (themeIds(dir).includes(id)) {
        const { source } = readTheme(dir, id);
        if (source?.sender !== sent.sender) return { problems: ['there is already a theme with this name; give yours another one'] };
        added = source.added;
    }
    writeTheme(dir, id, { theme, images, source: { sender: sent.sender, added } });
    return { id, problems: [] };
}

function addOwn(file) {
    const { theme, images, problems } = gate.readPackage(fs.readFileSync(file));
    if (problems.length) throw new Error(problems.join('\n'));
    const id = packages.slugOf(theme.name);
    writeTheme(THEMES, id, { theme, images, source: { sender: null, added: new Date().toISOString().slice(0, 10) } });
    return id;
}

function main([first, second]) {
    if (first !== '--approved') {
        if (!first) throw new Error('Usage: node tools/add.js <file.json>');
        console.log(`themes/${addOwn(first)}`);
        return;
    }
    const { id, problems } = addApproved(second);
    console.log(id ? `themes/${id}` : problems.join('\n'));
    if (id) fs.appendFileSync(process.env.GITHUB_OUTPUT, `id=${id}\n`);
    else fs.writeFileSync(path.join(second, 'refused.json'), JSON.stringify({ refused: problems[0] }));
}

if (require.main === module) {
    try { main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { addApproved };
