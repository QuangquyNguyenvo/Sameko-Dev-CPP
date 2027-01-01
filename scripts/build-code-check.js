'use strict';

// Only the Web bindings and the C++ grammar are shipped. No native Node bindings.
const fs = require('node:fs');
const path = require('node:path');

function buildCodeCheck() {
    const out = path.resolve(__dirname, '../src/vendor/tree-sitter');
    fs.mkdirSync(out, { recursive: true });
    for (const [pkg, assets] of Object.entries({
        'web-tree-sitter': ['web-tree-sitter.js', 'web-tree-sitter.wasm'],
        'tree-sitter-cpp': ['tree-sitter-cpp.wasm']
    })) {
        const dir = path.dirname(require.resolve(pkg + '/' + assets.at(-1)));
        for (const asset of [...assets, 'LICENSE']) {
            const from = path.join(dir, asset);
            const to = path.join(out, asset === 'LICENSE' ? pkg + '.LICENSE' : asset);
            const previous = fs.statSync(to, { throwIfNoEntry: false });
            const current = fs.statSync(from);
            if (!previous || previous.size !== current.size || previous.mtimeMs < current.mtimeMs) {
                fs.copyFileSync(from, to);
            }
        }
    }
}

if (require.main === module) buildCodeCheck();
module.exports = buildCodeCheck;
