'use strict';

/**
 * Makes the site the app reads. node tools/build.js <folder>
 *
 *   index.json            every approved theme with its colours, and the hash and size of its pictures
 *   files/<sha256>.webp   the pictures, named by their content (.webm for a video)
 *
 * Anything wrong with any theme stops it, and the site keeps what it had.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { packages, gate, themeIds, readTheme } = require('./lib');

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

function build(dir, out) {
    const themes = [];
    const files = new Map();
    for (const id of themeIds(dir)) {
        const { theme, images, source, problems } = readTheme(dir, id);
        if (problems.length) throw new Error(`${id}: ${problems.join('; ')}`);
        const listed = {};
        for (const [kind, bytes] of Object.entries(images)) {
            const hash = sha256(bytes);
            files.set(hash + path.extname(packages.fileOf(theme, kind)), bytes);
            listed[kind] = { sha256: hash, bytes: bytes.length };
        }
        // rev changes when anything a person would see changes: the app then offers an update.
        themes.push({ id, rev: sha256(JSON.stringify([theme, listed])), added: source.added, theme, images: listed });
    }
    themes.sort((a, b) => b.added.localeCompare(a.added) || a.id.localeCompare(b.id));

    const index = JSON.stringify({ format: packages.INDEX_FORMAT, formatVersion: packages.FORMAT_VERSION, themes });
    // The list is read back the way the app does it: nobody gets one the app would refuse.
    if (gate.readIndex(index).themes.length !== themes.length) throw new Error('the app would not show every theme');

    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(path.join(out, 'files'), { recursive: true });
    fs.writeFileSync(path.join(out, 'index.json'), index);
    for (const [name, bytes] of files) fs.writeFileSync(path.join(out, 'files', name), bytes);
    return themes.length;
}

if (require.main === module) {
    const out = process.argv[2];
    if (!out) throw new Error('Usage: node tools/build.js <folder>');
    console.log(`${build(path.join(__dirname, '..', 'themes'), path.resolve(out))} themes in ${out}`);
}

module.exports = { build };
