// This module runs in its own worker. Only small, plain analysis results leave it.
import { Parser, Language } from '../../vendor/tree-sitter/web-tree-sitter.js';
import './analyzer.js';

// app:// and the packed application may serve wasm as application/octet-stream.
// Loading bytes also avoids a failed streaming compile and a second download.
async function bytes(name) {
    const response = await fetch(new URL('../../vendor/tree-sitter/' + name, import.meta.url));
    if (!response.ok) throw new Error('Could not load ' + name);
    return new Uint8Array(await response.arrayBuffer());
}

async function createParser() {
    const [wasmBinary, cpp] = await Promise.all([bytes('web-tree-sitter.wasm'), bytes('tree-sitter-cpp.wasm')]);
    await Parser.init({ wasmBinary });
    const parser = new Parser();
    parser.setLanguage(await Language.load(cpp));
    return parser;
}

let parserPromise;
self.onmessage = async ({ data: { id, source } }) => {
    let tree;
    try {
        const parser = await (parserPromise ??= createParser());
        tree = parser.parse(source);
        const raw = globalThis.CodeCheckAnalyzer.analyze(tree.rootNode, source);
        self.postMessage({ id, raw });
    } catch (error) {
        self.postMessage({ id, error: String(error) });
    } finally {
        tree?.delete();
    }
};
