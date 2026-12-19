'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const { searchInFiles } = require('../../app/services/file-search');
const { firstError, parseDiagnostic } = require('../../src/renderer/app/compile-hints');
const { punctuationEdits, toRange } = require('../../src/features/suggestions/cpp-language-tools');

async function checkClangdWarmups(root) {
    const file = path.join(__dirname, '../../app/services/syntax/clangd-service.js');
    const source = await fs.readFile(file, 'utf8');
    const requireService = Module.createRequire(file);
    const load = Module._load;
    Module._load = (request, ...rest) => request === 'electron' ? { app: { isPackaged: false, getPath: () => root, on() {} } } : load(request, ...rest);
    const context = vm.createContext({
        module: { exports: {} },
        require: requireService,
        process, console, setTimeout, clearTimeout, setImmediate,
    });
    let ready;
    context.ready = new Promise(resolve => { ready = resolve; });
    vm.runInContext(source + '\nensureReady = () => ready; sendNotification = () => {};', context);
    Module._load = load;
    const { warmup, closeDocument } = context.module.exports;
    const doc = path.join(root, 'file.cpp');
    const warm = content => warmup(doc, { filePath: doc, content });
    const closed = warm('closed source');
    closeDocument(doc);
    const old = warm('old source');
    const current = warm('current source');
    ready(true);
    assert.equal((await closed).revision, null);
    assert.equal((await old).revision, null);
    assert.ok(Number.isInteger((await current).revision));
    assert.equal(vm.runInContext('[...documentText.values()][0]', context), 'current source');
    assert.equal(vm.runInContext('latestWarmups.size', context), 0);

    // Only the latest documents stay open in clangd, and any with unsaved text.
    const files = [];
    for (let i = 0; i < 8; i++) {
        files.push(path.join(root, 'open' + i + '.cpp'));
        await fs.writeFile(files[i], '// ' + i + '\r\n');
    }
    const revisions = [];
    for (const [i, name] of files.entries()) {
        const content = i === 1 ? '// not saved yet' : '// ' + i + '\n';
        revisions.push((await warmup(name, { filePath: name, content })).revision);
    }
    await new Promise(resolve => setTimeout(resolve, 100));
    const open = [...vm.runInContext('[...openedDocuments]', context)].map(uri => path.basename(uri));
    assert.deepEqual(open, ['open1.cpp', 'open3.cpp', 'open4.cpp', 'open5.cpp', 'open6.cpp', 'open7.cpp']);
    const known = i => warmup(files[i], { filePath: files[i], knownRevision: revisions[i] });
    assert.deepEqual([{ ...await known(0) }, { ...await known(4) }], [{ miss: true }, { revision: revisions[4] }]);
    await warmup(files[0], { filePath: files[0], content: '// 0\n' });
    await new Promise(resolve => setTimeout(resolve, 100));
    const then = [...vm.runInContext('[...openedDocuments]', context)].map(uri => path.basename(uri));
    assert.deepEqual(then, ['open1.cpp', 'open5.cpp', 'open6.cpp', 'open7.cpp', 'open4.cpp', 'open0.cpp'], 'the one asked for was kept');
    console.log('  PASS  clangd keeps the latest documents open, and unsaved ones');

    let sent = 0;
    let reads = 0;
    let evicted = false;
    const model = { getVersionId: () => 1, getValue: () => { reads++; return 'current source'; } };
    const renderer = vm.createContext({
        App: { tabs: [{ model, path: doc }] },
        window: { electronAPI: { warmupClangd: async (_, { content, knownRevision }) => {
            if (content === undefined) return evicted ? { miss: true } : { revision: knownRevision };
            sent++;
            await context.ready;
            return { revision: 1 };
        } } },
    });
    const rendererSource = await fs.readFile(path.join(__dirname, '../../src/features/suggestions/cpp-suggestions.js'), 'utf8');
    vm.runInContext(rendererSource, renderer);
    renderer.window.registerCppIntellisense({
        languages: { registerCompletionItemProvider() {}, registerHoverProvider() {} },
        editor: { getEditors: () => [], onDidCreateEditor() {} },
    });
    context.ready = new Promise(resolve => { ready = resolve; });
    const a = renderer.window.warmClangdDocument(model, doc);
    const b = renderer.window.warmClangdDocument(model, doc);
    ready(true);
    await Promise.all([a, b]);
    await renderer.window.warmClangdDocument(model, doc);
    assert.equal(sent, 1);
    assert.equal(reads, 1);
    evicted = true;
    await renderer.window.warmClangdDocument(model, doc);
    assert.equal(sent, 2, 'sent again after clangd closed it');
    console.log('  PASS  clangd warm-ups keep the newest source and deduplicate pending model versions');
}

async function main() {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sameko-find-files-'));
    try {
        await checkClangdWarmups(root);
        for (const dir of ['src', 'node_modules', '.git', 'build', 'cmake-build-release']) {
            await fs.mkdir(path.join(root, dir));
            await fs.writeFile(path.join(root, dir, 'a.txt'), 'first\r\nα Widget.7\r\nwidgetx8\r\nwidget.9');
        }
        await fs.writeFile(path.join(root, 'binary'), Buffer.from('\0Widget.7'));
        await fs.writeFile(path.join(root, 'artifact.o'), 'Widget.7');
        await fs.writeFile(path.join(root, 'large.txt'), 'Widget.7' + ' '.repeat(2 * 1024 * 1024));
        const search = options => searchInFiles({ folder: root, ...options });

        const plain = await search({ query: 'Widget.' });
        assert.equal(plain.status, 'ok');
        assert.equal(plain.count, 2);
        assert.equal(plain.files[0].relativePath, path.join('src', 'a.txt'));
        assert.deepEqual(plain.files[0].matches.map(({ line, column }) => [line, column]), [[2, 3], [4, 1]]);
        assert.equal((await search({ query: 'Widget.', caseSensitive: true })).count, 1);
        assert.equal((await search({ query: 'widget.\\d$', regex: true })).count, 3);
        assert.equal((await search({ query: '[', regex: true })).status, 'invalid-regex');
        assert.equal((await search({ query: 'not here' })).count, 0);
        console.log('  PASS  file search modes, Unicode coordinates and exclusions');

        await fs.writeFile(path.join(root, 'many.txt'), 'match\n'.repeat(2001));
        const capped = await search({ query: '^match$', regex: true });
        assert.equal(capped.count, 2000);
        assert.equal(capped.capped, true);
        assert.equal(capped.files[0].matches.at(-1).line, 2000);
        console.log('  PASS  file search cap');
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }

    const line = 'print（“x”）； // ；';
    const edits = punctuationEdits(line, [{ offset: 0, type: 'identifier.cpp' }, { offset: 13, type: 'comment.cpp' }], 4);
    assert.deepEqual(edits.map(edit => [edit.range.startLineNumber, edit.range.startColumn, edit.text]),
        [[4, 6, '('], [4, 7, '"'], [4, 9, '"'], [4, 10, ')'], [4, 11, ';']]);
    assert.equal(punctuationEdits('";；"', [{ offset: 0, type: 'string.cpp' }], 1).length, 0);
    assert.deepEqual(toRange({ start: { line: 0, character: 3 }, end: { line: 1, character: 0 } }),
        { startLineNumber: 1, startColumn: 4, endLineNumber: 2, endColumn: 1 });
    assert.equal(toRange({ start: { line: 1, character: 0 }, end: { line: 0, character: 0 } }), null);
    console.log('  PASS  LSP ranges and punctuation edits');

    const examples = [
        ["expected ';' before '}' token", /^Add a semicolon/],
        ['‘foo’ was not declared in this scope', /^Check the spelling/],
        ['no matching function for call to ‘foo()’', /^Check the number/],
        ['expected ‘)’ before ‘x’', /^The compiler reached/],
        ['invalid conversion from ‘int’ to ‘int*’', /^This conversion/],
        ['redefinition of ‘int x’', /^This name/],
        ['cannot convert ‘int*’ to ‘int’', /^The value/],
        ['lvalue required as left operand of assignment', /^This operation/],
        ['‘cout’ was not declared in this scope', /<iostream>/],
        ['‘vector’ is not a member of ‘std’', /<vector>/],
        ["bits/stdc++.h: No such file or directory", /only in GCC/],
        ["'bits/stdc++.h' file not found", /only in GCC/],
        ['foo.h: No such file or directory', /header file cannot be found/],
        ["invalid types ‘int[int]’ for array subscript", /\[\] on something/],
        ["too many arguments to function ‘int f(int)’", /different number of arguments/],
        ["too few arguments to function ‘int f(int)’", /different number of arguments/],
        ['variable-sized object may not be initialized', /compile-time constant/],
        ["storage size of ‘a’ isn’t constant", /compile-time constant/],
        ['‘Foo’ does not name a type', /does not know this name as a type/],
        ["invalid operands of types ‘const char [3]’ and ‘int’ to binary ‘operator+’", /operator cannot be used/],
        ["no match for ‘operator<<’ (operand types are ‘std::ostream’ and ‘Foo’)", /operator cannot be used/],
        ["request for member ‘size’ in ‘x’, which is of non-class type ‘int’", /not a struct or class/],
        ["stray ‘\\200’ in program", /cannot read/]
    ];
    for (const [message, pattern] of examples) {
        const output = ['D:\\a.cpp:2:1: warning: unused', 'D:\\a.cpp:3:2: error: ' + message, 'D:\\a.cpp:3:2: error: more'].join('\r\n');
        assert.equal(firstError(output).index, 1);
        assert.match(firstError(output).hint, pattern, message);
    }
    assert.match(firstError("ld: code.o: undefined reference to \x60WinMain'\ncollect2: error: ld returned 1").hint, /int main\(\)/);
    assert.match(firstError('ld.lld: error: undefined symbol: main').hint, /int main\(\)/);
    assert.equal(firstError("a.cpp:3:5: fatal error: unrelated\nb.cpp:4:2: error: expected ';'").hint, '');
    assert.deepEqual(parseDiagnostic('D:\\a.cpp:12:34: error: problem'),
        { file: 'D:\\a.cpp', line: 12, col: 34, type: 'error', message: 'problem' });
    console.log('  PASS  explanations cover common diagnostics and use only the first error');
}

main().catch(error => {
    console.error('  FAIL ', error);
    process.exitCode = 1;
});
