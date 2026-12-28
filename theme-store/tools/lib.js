'use strict';

/**
 * What the tools share: the gate every theme passes, and theme folders.
 *
 *   themes/<id>/theme.json    name, author, tags, colours
 *   themes/<id>/app.webp      its pictures, when it has any (also editor.webp, thumb.webp), or
 *   themes/<id>/app.webm      a short video as background
 *   themes/<id>/preview.svg   its colours drawn, for the person who approves it (preview.js)
 *   themes/<id>/source.json   who sent it and when
 *
 * The gate is the app's own file. scripts/export-theme-store.js in the app's repository copies it
 * to tools/gate/; do not edit it there.
 */

const fs = require('fs');
const path = require('path');
const { drawPreview } = require('./preview');

const COPIED = path.join(__dirname, 'gate');
const APP = path.join(__dirname, '..', '..');
const copied = fs.existsSync(COPIED);
const packages = require(copied ? path.join(COPIED, 'theme-package.js') : path.join(APP, 'app/shared/theme-package.js'));
const { definitions, tags } = require(copied ? path.join(COPIED, 'theme-tokens.js') : path.join(APP, 'src/renderer/ui/theme-tokens.js'));
const bundled = copied ? require(path.join(COPIED, 'bundled.json')) : bundledBackgrounds();
const gate = packages.createThemePackage({ definitions, tags: Object.keys(tags), bundled });

/** The pictures and videos that come with the app, by the name a theme gives them. */
function bundledBackgrounds() {
    return fs.readdirSync(path.join(APP, 'src/assets/backgrounds'))
        .filter(name => path.extname(name)).map(name => 'assets/backgrounds/' + name);
}

const json = (value) => JSON.stringify(value, null, 2) + '\n';
const imageFiles = [...Object.entries(packages.IMAGES).map(([kind, { file }]) => [kind, file]), [packages.VIDEO.kind, packages.VIDEO.file]];
const KNOWN_FILES = ['theme.json', 'source.json', 'preview.svg', ...imageFiles.map(([, file]) => file)];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Theme folders under `dir`, by name. */
function themeIds(dir) {
    return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
}

/**
 * Read a theme folder and check all of it again.
 * @returns {{id: string, theme: object, images: Object<string, Buffer>, source: object, problems: string[]}}
 */
function readTheme(dir, id) {
    const folder = path.join(dir, id);
    const found = { id, theme: null, images: {}, source: null, problems: [] };
    const { problems } = found;
    if (!packages.isId(id)) problems.push('the folder name must be small letters, digits and dashes');
    const entries = fs.lstatSync(folder).isDirectory() ? fs.readdirSync(folder, { withFileTypes: true }) : [];
    for (const entry of entries) {
        if (!entry.isFile() || !KNOWN_FILES.includes(entry.name)) problems.push(`${JSON.stringify(entry.name)} does not belong here`);
    }
    const has = (name) => entries.some(entry => entry.name === name && entry.isFile());
    // Git on Windows may have changed the line ends.
    const read = (name) => fs.readFileSync(path.join(folder, name), 'utf8').replace(/\r\n/g, '\n');
    const parse = (name) => {
        try { return JSON.parse(read(name)); }
        catch (_) { problems.push(`${name} is missing or not JSON`); return null; }
    };

    const checked = gate.checkTheme(parse('theme.json'));
    found.theme = checked.theme;
    problems.push(...checked.problems);
    for (const [kind, file] of imageFiles) {
        if (!has(file) || !found.theme) continue;
        if (packages.fileOf(found.theme, kind) !== file) { problems.push(`${file} is not used`); continue; }
        const bytes = fs.readFileSync(path.join(folder, file));
        try { gate.checkPicture(bytes, kind, found.theme); found.images[kind] = bytes; } catch (error) { problems.push(`${file}: ${error.message}`); }
    }
    found.source = parse('source.json');
    if (found.source && !DATE.test(String(found.source.added))) problems.push('source.json has no date');
    if (!problems.length) {
        problems.push(...gate.checkPictures(found.theme, kind => kind in found.images));
        if (!has('preview.svg') || read('preview.svg') !== drawPreview(found.theme)) {
            problems.push('preview.svg does not show these colours; run node tools/check.js --write');
        }
    }
    return found;
}

/** Write a theme folder from what the gate let through. */
function writeTheme(dir, id, { theme, images, source }) {
    if (!packages.isId(id)) throw new Error('not a folder name');
    const folder = path.join(dir, id);
    fs.rmSync(folder, { recursive: true, force: true });
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'theme.json'), json(theme));
    fs.writeFileSync(path.join(folder, 'source.json'), json(source));
    fs.writeFileSync(path.join(folder, 'preview.svg'), drawPreview(theme));
    for (const [kind, bytes] of Object.entries(images)) fs.writeFileSync(path.join(folder, packages.fileOf(theme, kind)), bytes);
}

module.exports = { packages, gate, bundledBackgrounds, themeIds, readTheme, writeTheme };
