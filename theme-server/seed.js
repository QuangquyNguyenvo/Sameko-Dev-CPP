'use strict';

/**
 * The themes the community starts with, themes/<id>/: theme.json and its pictures. They are ours, so
 * nobody else can send a new version of one.
 *
 *   node theme-server/seed.js <folder>    writes themes.sql and pictures.json for wrangler (README.md)
 *
 * Running it again after a change brings them up to date.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const packages = require('../app/shared/theme-package');
const { definitions, tags } = require('../src/renderer/ui/theme-tokens');

const ROOT = path.join(__dirname, '..');
const THEMES = path.join(__dirname, 'themes');
const ADDED = '2026-12-24';
const bundled = fs.readdirSync(path.join(ROOT, 'src/assets/backgrounds')).filter(name => path.extname(name)).map(name => 'assets/backgrounds/' + name);
const gate = packages.createThemePackage({ definitions, tags: Object.keys(tags), bundled });
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

/**
 * The themes as rows of the table `themes`, and their pictures by the name they have in KV.
 * @returns {{rows: object[], files: Map<string, Buffer>}}
 */
function readSeed() {
    const files = new Map();
    const rows = fs.readdirSync(THEMES).map(id => {
        const { theme, problems } = gate.checkTheme(JSON.parse(fs.readFileSync(path.join(THEMES, id, 'theme.json'), 'utf8')));
        if (problems.length || packages.slugOf(theme.name) !== id) throw new Error(`${id}: ${problems.join('; ') || 'the folder is not named after the theme'}`);
        const images = {};
        for (const kind of Object.keys(packages.IMAGES)) {
            const file = path.join(THEMES, id, packages.fileOf(theme, kind));
            if (!fs.existsSync(file)) continue;
            const bytes = fs.readFileSync(file);
            gate.checkPicture(bytes, kind, theme);
            images[kind] = { sha256: sha256(bytes), bytes: bytes.length };
            files.set(`files/${images[kind].sha256}${path.extname(file)}`, bytes);
        }
        if (!gate.readListed(theme, images)) throw new Error(`${id}: the pictures do not fit the theme`);
        return {
            id, sender: null, rev: sha256(JSON.stringify([theme, images])), added: ADDED, changed: Date.parse(ADDED),
            theme: JSON.stringify(theme), images: JSON.stringify(images), bytes: Object.values(images).reduce((sum, { bytes }) => sum + bytes, 0),
        };
    });
    return { rows, files };
}

if (require.main === module) {
    const out = process.argv[2];
    if (!out) throw new Error('Usage: node theme-server/seed.js <folder>');
    const { rows, files } = readSeed();
    const quote = (value) => (value === null ? 'NULL' : typeof value === 'number' ? String(value) : `'${value.replace(/'/g, "''")}'`);
    const sql = rows.map(row => `INSERT INTO themes (${Object.keys(row).join(', ')}) VALUES (${Object.values(row).map(quote).join(', ')})
ON CONFLICT (id) DO UPDATE SET rev = excluded.rev, changed = excluded.changed, theme = excluded.theme, images = excluded.images, bytes = excluded.bytes WHERE themes.sender IS NULL;\n`);
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'themes.sql'), sql.join(''));
    fs.writeFileSync(path.join(out, 'pictures.json'), JSON.stringify([...files].map(([key, bytes]) => ({ key, value: bytes.toString('base64'), base64: true }))));
    console.log(`${rows.length} themes and ${files.size} pictures in ${path.resolve(out)}`);
}

module.exports = { gate, packages, bundled, readSeed };
