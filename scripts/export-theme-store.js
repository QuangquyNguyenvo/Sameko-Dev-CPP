'use strict';

/**
 * Writes the community themes repository (THEME_STORE.REPO) into a folder: theme-store/, with the
 * app's own check beside its tools, so that it needs nothing from here.
 *
 *   node scripts/export-theme-store.js <folder>
 *
 * Run it into a checkout of that repository after a change to theme-store/, theme-package.js,
 * theme-tokens.js or the bundled backgrounds. The themes that are there stay as they are.
 */

const fs = require('fs');
const path = require('path');
const { bundledBackgrounds } = require('../theme-store/tools/lib');

const ROOT = path.join(__dirname, '..');
const STORE = path.join(ROOT, 'theme-store');

function exportStore(folder) {
    const seed = !fs.existsSync(path.join(folder, 'themes'));
    fs.cpSync(STORE, folder, { recursive: true, filter: (from) => seed || from !== path.join(STORE, 'themes') });
    const gate = path.join(folder, 'tools', 'gate');
    fs.mkdirSync(gate, { recursive: true });
    for (const file of ['app/shared/theme-package.js', 'src/renderer/ui/theme-tokens.js']) {
        fs.copyFileSync(path.join(ROOT, file), path.join(gate, path.basename(file)));
    }
    fs.writeFileSync(path.join(gate, 'bundled.json'), JSON.stringify(bundledBackgrounds(), null, 2) + '\n');
}

if (require.main === module) {
    const folder = process.argv[2];
    if (!folder) throw new Error('Usage: node scripts/export-theme-store.js <folder>');
    exportStore(path.resolve(folder));
    console.log(`Written to ${path.resolve(folder)}`);
}

module.exports = { exportStore };
