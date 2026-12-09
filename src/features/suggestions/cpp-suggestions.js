// ========================================================================
// 1. DATA: SNIPPETS & TEMPLATES
// ========================================================================
// Built-in snippets. Top level so Settings > Snippets (snippet-editor.js) can list them;
// users hide them through App.settings.hiddenSnippets or replace one with a user snippet
// of the same trigger.
window.BUILTIN_SNIPPETS = {
    cpp: [
        {
            label: 'cp', doc: 'CP Template',
            text: '#include <bits/stdc++.h>\nusing namespace std;\n\nusing ll = long long;\n\nvoid solve(){\n    ${0}\n}\n\nint main(){\n    ios_base::sync_with_stdio(false); cin.tie(NULL);\n    int t=1; cin >> t;\n    while(t--) solve();\n    return 0;\n}'
        },
        { label: 'cout', doc: 'Output', text: 'cout << ${1} << "\\n";' },
        { label: 'cin', doc: 'Input', text: 'cin >> ${1};' },
        // expr: an expression, offered anywhere in code (not only where a statement starts).
        { label: 'all', doc: 'Range', text: '${1:v}.begin(), ${1:v}.end()', expr: true },
        { label: 'rall', doc: 'Reverse Range', text: '${1:v}.rbegin(), ${1:v}.rend()', expr: true },
        { label: 'sz', doc: 'Size', text: '${1:v}.size()', expr: true },

        { label: 'vec', doc: 'Vector', text: 'vector<${1:int}> ${2:v};' },
        { label: 'vecn', doc: 'Vector size n', text: 'vector<${1:int}> ${2:v}(${3:n});' },
        { label: 'vecval', doc: 'Vector size n, val', text: 'vector<${1:int}> ${2:v}(${3:n}, ${4:0});' },
        { label: 'vv', doc: 'Vector 2D', text: 'vector<vector<${1:int}>> ${2:v};' },

        { label: 'ios', doc: 'Fast I/O', text: 'ios_base::sync_with_stdio(false); cin.tie(NULL);' },
        { label: 'setp', doc: 'Set precision', text: 'cout << fixed << setprecision(${1:number});' },
        { label: 'fre', doc: 'File I/O', text: 'if (fopen("${1:test}.inp", "r")) {\n    freopen("${1:test}.inp", "r", stdin);\n    freopen("${1:test}.out", "w", stdout);\n}' }
    ],
    c: [
        { label: 'main', doc: 'Main C', text: 'int main(){\n    ${0}\n    return 0;\n}' },
        { label: 'printf', doc: 'Print', text: 'printf("${1:%d}\\n", ${2});' },
        { label: 'scanf', doc: 'Scan', text: 'scanf("${1:%d}", &${2});' }
    ],
    common: [
        // Forward loop (0 -> n-1)
        { label: 'for', doc: 'Loop 0 -> n-1', text: 'for(int ${1:i}=0; ${1:i}<${2:n}; ${1:i}++){\n    ${0}\n}' },
        // Forward loop (1 -> n)
        { label: 'for1', doc: 'Loop 1 -> n', text: 'for(int ${1:i}=1; ${1:i}<=${2:n}; ${1:i}++){\n    ${0}\n}' },
        // Reverse loop (n-1 -> 0)
        { label: 'ford', doc: 'Loop n-1 -> 0', text: 'for(int ${1:i}=${2:n}-1; ${1:i}>=0; ${1:i}--){\n    ${0}\n}' },

        { label: 'while', doc: 'While', text: 'while(${1:cond}){\n    ${0}\n}' },
        { label: 'if', doc: 'If', text: 'if(${1:cond}){\n    ${0}\n}' },
        { label: 'ifelse', doc: 'If-Else', text: 'if(${1:cond}){\n    ${2}\n}else{\n    ${0}\n}' }
    ]
};

window.registerCppIntellisense = function (monaco) {

    // Resolve the tab that owns the given Monaco model. The app tracks tabs on
    // the global `App` object (App.tabs / App.activeTabId), NOT window.TabManager
    // (that module is never loaded in index.html). Handles the split editor by
    // matching the model against App.editor2 when present.
    const getActiveTabForModel = (model) => {
        if (typeof App === 'undefined' || !Array.isArray(App.tabs)) return null;
        // Each tab owns its model, so the model identifies the tab directly.
        const owner = App.tabs.find(t => t.model && t.model === model);
        if (owner) return owner;
        let tabId = App.activeTabId;
        try {
            if (App.editor2 && model && App.editor2.getModel && model === App.editor2.getModel()) {
                tabId = App.splitTabId;
            }
        } catch (e) { /* editor2 may not exist */ }
        return App.tabs.find(t => t.id === tabId) || null;
    };

    // Always returns a non-empty, stable identifier for the document clangd
    // should analyze. Prefers the real saved path (so clangd resolves #includes
    // relative to it), then the tab id, and finally the Monaco model URI as a
    // last-resort fallback. This must NEVER return null/undefined — clangd is
    // called unconditionally, so a missing tab must not break completions.
    const clangdFileId = (model) => {
        const tab = getActiveTabForModel(model);
        if (tab && tab.path) return tab.path;
        if (tab && tab.id) return tab.id;
        try {
            if (model && model.uri && model.uri.toString) return model.uri.toString();
        } catch (e) { /* ignore */ }
        return 'untitled';
    };

    // Only the main-process acknowledgement token is retained. The model is
    // the WeakMap key, so closing a tab releases this state without retaining
    // its source text in the renderer or preload.
    const clangdDocumentStates = new WeakMap();
    const pendingWarmups = new WeakMap();
    const clangdModelVersion = (model) => {
        if (!model || (typeof model !== 'object' && typeof model !== 'function')) return null;
        return typeof model.getVersionId === 'function'
            ? model.getVersionId()
            : typeof model.getAlternativeVersionId === 'function'
                ? model.getAlternativeVersionId() : null;
    };
    const isCurrentClangdModel = (model, modelVersion, filePath, cancellationToken) => {
        if (cancellationToken && cancellationToken.isCancellationRequested) return false;
        if (typeof model.isDisposed === 'function' && model.isDisposed()) return false;
        return clangdModelVersion(model) === modelVersion && clangdFileId(model) === filePath;
    };

    /**
     * Have clangd open a shown document, so its preamble is ready for the first completion.
     * The text is not sent when clangd already has this version of it.
     */
    window.warmClangdDocument = async (model, filePath) => {
        const modelVersion = clangdModelVersion(model);
        if (modelVersion === null || !isCurrentClangdModel(model, modelVersion, filePath)) return;
        const cached = clangdDocumentStates.get(model);
        const previous = pendingWarmups.get(model);
        if (previous?.modelVersion === modelVersion && previous.filePath === filePath) return;
        const pending = { modelVersion, filePath };
        pendingWarmups.set(model, pending);
        try {
            // It may have closed a document that was not used for a while.
            if (cached && cached.modelVersion === modelVersion && cached.filePath === filePath && Number.isInteger(cached.mainRevision)) {
                const known = await window.electronAPI.warmupClangd(filePath, { filePath, knownRevision: cached.mainRevision });
                if (!known?.miss || !isCurrentClangdModel(model, modelVersion, filePath)) return;
            }
            const res = await window.electronAPI.warmupClangd(filePath, { filePath, content: model.getValue() });
            if (!Number.isInteger(res?.revision) || !isCurrentClangdModel(model, modelVersion, filePath)) return;
            clangdDocumentStates.set(model, { modelVersion, filePath, mainRevision: res.revision });
        } finally {
            if (pendingWarmups.get(model) === pending) pendingWarmups.delete(model);
        }
    };

    // The Settings switches have to be honoured HERE, not only through Monaco's
    // `suggest.showX` flags. Those filter by item kind, and clangd returns kinds
    // the editor options never listed, so with "Intellisense (Code Suggestions)"
    // off the popup kept coming back full of clangd results — and clangd was
    // still queried on every keystroke to build a list nobody wanted.
    // Read the settings live: the user can flip either switch mid-session and
    // Monaco keeps the same provider registered.
    const editorSetting = (key) => {
        if (typeof App === 'undefined' || !App.settings || !App.settings.editor) return undefined;
        return App.settings.editor[key];
    };
    const intellisenseEnabled = () => editorSetting('intellisense') !== false;
    const snippetsEnabled = () => editorSetting('snippets') !== false;

    // 1. DATA: built-in snippets live in window.BUILTIN_SNIPPETS (top of this file,
    // shared with Settings > Snippets); headers and std names below.

    // Headers
    const HEADERS = {
        c: ['stdio.h', 'stdlib.h', 'string.h', 'math.h', 'windows.h', 'conio.h'],
        cpp: ['bits/stdc++.h', 'iostream', 'vector', 'algorithm', 'map', 'set', 'string', 'queue', 'stack', 'iomanip']
    };

    // Standard library names offered while clangd is not answering (its first seconds, or no
    // clangd at all), so `setpre` still finds setprecision (#52). clangd replaces this list once
    // it has the file.
    const STD_NAMES = {
        Function: [
            'setprecision', 'setw', 'setfill', 'getline', 'swap', 'min', 'max', 'minmax', 'abs',
            'sort', 'stable_sort', 'reverse', 'unique', 'lower_bound', 'upper_bound', 'binary_search',
            'equal_range', 'next_permutation', 'prev_permutation', 'accumulate', 'partial_sum',
            'iota', 'fill', 'count', 'count_if', 'find', 'find_if', 'min_element', 'max_element',
            'nth_element', 'rotate', 'shuffle', 'all_of', 'any_of', 'none_of', 'transform', 'copy',
            'memset', 'memcpy', 'strlen', 'strcmp', 'to_string', 'stoi', 'stoll', 'stod',
            'gcd', 'lcm', '__gcd', '__builtin_popcount', '__builtin_popcountll', '__builtin_clz',
            '__builtin_ctz', 'sqrt', 'pow', 'ceil', 'floor', 'round', 'log', 'log2', 'exp',
            'make_pair', 'make_tuple', 'tie', 'move', 'freopen', 'printf', 'scanf', 'puts'
        ],
        Class: [
            'vector', 'string', 'pair', 'tuple', 'map', 'multimap', 'unordered_map', 'set',
            'multiset', 'unordered_set', 'queue', 'priority_queue', 'deque', 'stack', 'list',
            'array', 'bitset', 'greater', 'less', 'mt19937', 'chrono'
        ],
        Value: [
            'fixed', 'endl', 'cout', 'cin', 'cerr', 'INT_MAX', 'INT_MIN', 'LLONG_MAX', 'LLONG_MIN',
            'nullptr', 'true', 'false'
        ]
    };

    // ========================================================================
    // 2. LOGIC PROVIDER (fallback when clangd is unavailable, e.g. unsaved files)
    // ========================================================================
    // statementOK: the cursor is where a statement may start (see statementStart below).
    const createProposals = (range, languageId, textUntilPosition, statementOK) => {
        const suggestions = [];
        const insideInclude = /#include\s*[<"]\s*$/.test(textUntilPosition);
        const atPreprocessor = /#\s*$/.test(textUntilPosition);
        const afterDot = /\.\s*$/.test(textUntilPosition);

        if (insideInclude) {
            let hList = [...HEADERS.c];
            if (languageId === 'cpp') hList = [...hList, ...HEADERS.cpp];
            hList.forEach(h => suggestions.push({
                label: h, kind: monaco.languages.CompletionItemKind.File, insertText: h, range: range
            }));
            return { suggestions };
        }

        // User snippets of the file's language only (snippet-editor.js snippetAppliesTo).
        const settings = (typeof App !== 'undefined' && App.settings) || {};
        const applies = (s) => typeof snippetAppliesTo !== 'function' || snippetAppliesTo(s, languageId);
        const userSnippets = Array.isArray(settings.snippets)
            ? settings.snippets.filter(s => s && typeof s.trigger === 'string' && applies(s)) : [];
        // A trigger may hold characters Monaco's word stops at (`fast-io`, `#fio`): its range
        // starts where the typed trigger does (snippetTriggerRange, snippet-editor.js).
        const userSnippetItem = (s) => ({
            label: s.trigger, filterText: s.trigger, kind: monaco.languages.CompletionItemKind.Snippet,
            insertText: s.content, insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            documentation: s.name || 'Custom Snippet',
            range: typeof snippetTriggerRange === 'function' ? snippetTriggerRange(s.trigger, textUntilPosition, range) : range
        });

        if (atPreprocessor) {
            ['include', 'define', 'ifdef', 'ifndef', 'endif', 'pragma'].forEach(d => {
                suggestions.push({
                    label: d, kind: monaco.languages.CompletionItemKind.Keyword, insertText: d, range: range
                });
            });
            // Typing on after `#` filters this list rather than asking again, so user snippets
            // whose trigger starts with # have to be in it.
            userSnippets.filter(s => s.trigger.startsWith('#')).forEach(s => suggestions.push(userSnippetItem(s)));
            return { suggestions };
        }

        // Member access is handled exclusively by clangd. Without it we offer
        // nothing here to avoid polluting the list with keywords/snippets.
        if (afterDot) {
            return { suggestions };
        }

        // Expression snippets (`all`, `sz`) fit anywhere in code, `sort(all|)` included;
        // statement snippets only where a statement may start.
        // A built-in is skipped when the user hid it, or when a user snippet has the
        // same trigger (the user's copy replaces it; deleting the copy brings it back).
        const SNIPPETS = window.BUILTIN_SNIPPETS;
        const hidden = new Set(Array.isArray(settings.hiddenSnippets) ? settings.hiddenSnippets : []);
        userSnippets.forEach(s => hidden.add(s.trigger));
        const langSnippets = (languageId === 'cpp') ? SNIPPETS.cpp : SNIPPETS.c;
        [...SNIPPETS.common, ...langSnippets].forEach(s => {
            if (!s.expr && !statementOK) return;
            if (hidden.has(s.label)) return;
            suggestions.push({
                label: s.label, kind: monaco.languages.CompletionItemKind.Snippet,
                insertText: s.text, insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
                documentation: s.doc, range: range
            });
        });

        // User snippets keep the 1.3 rule (anywhere outside parentheses): users write
        // mid-line ones too (`vector<ll`). A copy of an expression built-in (`all`) goes
        // everywhere the built-in went, `sort(all|)` included.
        const exprTriggers = new Set([...SNIPPETS.common, ...langSnippets].filter(s => s.expr).map(s => s.label));
        const insideParentheses = /\([^)]*$/.test(textUntilPosition);
        userSnippets.forEach(s => {
            if (!statementOK && insideParentheses && !exprTriggers.has(s.trigger)) return;
            suggestions.push(userSnippetItem(s));
        });

        const cppKeywords = [
            'int', 'long', 'void', 'char', 'bool', 'return', 'break', 'continue', 'struct', 'const',
            'auto', 'double', 'float', 'unsigned', 'class', 'namespace', 'using', 'template',
            'typename', 'constexpr', 'inline', 'static', 'virtual', 'override', 'final',
            'public', 'private', 'protected', 'switch', 'case', 'default', 'try', 'catch',
            'throw', 'new', 'delete', 'sizeof', 'typedef', 'enum', 'union', 'extern'
        ];

        cppKeywords.forEach(k => {
            suggestions.push({ label: k, kind: monaco.languages.CompletionItemKind.Keyword, insertText: k, range: range });
        });

        if (languageId === 'cpp') {
            for (const kind of Object.keys(STD_NAMES)) {
                STD_NAMES[kind].forEach(k => suggestions.push({
                    label: k, kind: monaco.languages.CompletionItemKind[kind], insertText: k, range: range
                }));
            }
            ['ll', 'pb', 'mp', 'fi', 'se', 'vi', 'pii'].forEach(k => {
                suggestions.push({ label: k, kind: monaco.languages.CompletionItemKind.Constant, insertText: k, range: range });
            });
        }

        return { suggestions };
    };

    // LSP numbers its CompletionItemKinds from 1 in another order than Monaco
    // (LSP 6 Variable is Monaco 6 Struct), so clangd kinds are mapped by name.
    const LSP_KIND_NAMES = [null, 'Text', 'Method', 'Function', 'Constructor', 'Field', 'Variable', 'Class',
        'Interface', 'Module', 'Property', 'Unit', 'Value', 'Enum', 'Keyword', 'Snippet', 'Color', 'File',
        'Reference', 'Folder', 'EnumMember', 'Constant', 'Struct', 'Event', 'Operator', 'TypeParameter'];
    const lspKindToMonaco = (kind) => {
        const value = monaco.languages.CompletionItemKind[LSP_KIND_NAMES[kind]];
        return value === undefined ? monaco.languages.CompletionItemKind.Text : value;
    };

    /** True when the cursor (end of `text`, one line) sits in a string, a char literal or a // comment. */
    const insideLiteralOrComment = (text) => {
        let quote = null;
        for (let i = 0; i < text.length; i++) {
            const c = text[i];
            if (quote) {
                if (c === '\\') i++;
                else if (c === quote) quote = null;
            } else if (c === '"' || c === '\'') {
                quote = c;
            } else if (c === '/' && text[i + 1] === '/') {
                return true;
            }
        }
        return quote !== null;
    };

    // ========================================================================
    // 3. REGISTRATION (COMPLETION & HOVER)
    // ========================================================================
    const registerFeatures = (lang) => {
        monaco.languages.registerCompletionItemProvider(lang, {
            triggerCharacters: ['<', '/', '"', '#', '.'],
            provideCompletionItems: async (model, position, context, cancellationToken) => {
                if (!model || (typeof model.isDisposed === 'function' && model.isDisposed()) ||
                    (cancellationToken && cancellationToken.isCancellationRequested)) {
                    return { suggestions: [] };
                }
                const word = model.getWordUntilPosition(position);
                const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: word.startColumn, endColumn: word.endColumn };
                const textUntilPosition = model.getValueInRange({ startLineNumber: position.lineNumber, startColumn: 1, endLineNumber: position.lineNumber, endColumn: position.column });
                const afterDot = /\.\s*$/.test(textUntilPosition);

                // Typing inside "text", 'c' or a // comment is not code: suggesting
                // there only turns words into snippets (e.g. "hello" -> a whole
                // Hello World program). #include "..." paths still get headers.
                if (!/^\s*#\s*include\b/.test(textUntilPosition) && insideLiteralOrComment(textUntilPosition)) {
                    return { suggestions: [] };
                }
                // Statement snippets (`cout << … << "\n";`, `for`, `cp`) only where a statement
                // may start: nothing but whitespace or ; { } before the word, outside
                // parentheses, and no code after the cursor (closing brackets and ; are fine).
                const textAfter = model.getLineContent(position.lineNumber).slice(position.column - 1);
                const lead = textUntilPosition.slice(0, word.startColumn - 1);
                const statementOK = !/[^\s)\]};]/.test(textAfter)
                    && /(^|[;{}])\s*$/.test(lead) && !/\([^)]*$/.test(lead);
                const isSnippet = s => s.kind === monaco.languages.CompletionItemKind.Snippet;

                if (!intellisenseEnabled()) {
                    // Snippets are a separate switch, so they survive on their own.
                    // Everything else here — clangd, keywords, headers — is what
                    // "Intellisense" means.
                    if (!snippetsEnabled()) return { suggestions: [] };
                    const snippetsOnly = createProposals(range, lang, textUntilPosition, statementOK)
                        .suggestions.filter(isSnippet);
                    return { suggestions: snippetsOnly };
                }

                if (/[<>]{2}\s*$/.test(textUntilPosition)) {
                    return { suggestions: [] };
                }

                if (/<\s*$/.test(textUntilPosition) && !/#include\s*<\s*$/.test(textUntilPosition)) {
                    return { suggestions: [] };
                }

                let baseProposals = createProposals(range, lang, textUntilPosition, statementOK);
                const filePath = clangdFileId(model);
                const modelVersion = clangdModelVersion(model);
                if (!isCurrentClangdModel(model, modelVersion, filePath, cancellationToken)) {
                    return { suggestions: [] };
                }

                // For member-access (e.g. `v.|`), prefer clangd's
                // textEdit.range which is already correct. When the
                // user has typed a partial word after the dot (e.g.
                // `v.b|`), fall back to the current word range so the
                // partial prefix is replaced.

                // Call clangd if available. We ALWAYS have a stable file
                // identifier (see clangdFileId) so clangd is never skipped just
                // because the tab lookup missed — that fragility is what used to
                // silently drop us to the dumb fallback.
                if (window.electronAPI && window.electronAPI.getClangdCompletions) {
                    {
                        const cached = clangdDocumentStates.get(model);
                        const knownRevision = cached && cached.modelVersion === modelVersion &&
                            cached.filePath === filePath && Number.isInteger(cached.mainRevision) && modelVersion != null
                            ? cached.mainRevision : null;
                        let content;
                        if (knownRevision === null) content = model.getValue();
                        const line = position.lineNumber - 1;
                        const character = position.column - 1;
                        try {
                            let res = await window.electronAPI.getClangdCompletions(filePath, content, line, character, knownRevision);
                            if (!isCurrentClangdModel(model, modelVersion, filePath, cancellationToken)) {
                                return { suggestions: [] };
                            }
                            if (res?.cancelled) {
                                return { suggestions: [] };
                            }
                            if (knownRevision !== null && res?.miss) {
                                // The main-process token was invalidated by an edit,
                                // reload, or clangd restart. Refresh the source once.
                                content = model.getValue();
                                res = await window.electronAPI.getClangdCompletions(filePath, content, line, character, null);
                                if (!isCurrentClangdModel(model, modelVersion, filePath, cancellationToken)) {
                                    return { suggestions: [] };
                                }
                                if (res?.cancelled || res?.miss) {
                                    return { suggestions: [] };
                                }
                            }
                            if (modelVersion != null && Number.isInteger(res?.revision)) {
                                clangdDocumentStates.set(model, { modelVersion, filePath, mainRevision: res.revision });
                            } else if (knownRevision !== null) {
                                // A legacy raw response cannot acknowledge the token;
                                // force a full-source request next time.
                                clangdDocumentStates.delete(model);
                            }
                            const clangdItems = Array.isArray(res) ? res : (res && res.items) || [];
                            const clangdIncomplete = !Array.isArray(res) && !!(res && res.isIncomplete);
                            if (clangdItems && clangdItems.length > 0) {
                                // LSP CompletionItemKind: Method=2, Function=3, Field=5,
                                // Variable=6, Property=10, Value=11, Keyword=14, etc.
                                // For member-access (after a `.`) clangd sometimes leaks
                                // file-scope items (`main`, globals) when the receiver's
                                // type is unresolved. Keep only the kind that legitimately
                                // belong on an object: Method, Field, Property, Value.
                                // Outside member-access, keep Function/Variable so users
                                // can still complete identifiers (cout, local vars).
                                const memberKinds = afterDot
                                    ? new Set([2 /*Method*/, 5 /*Field*/, 10 /*Property*/, 11 /*Value*/])
                                    : null;
                                const filtered = memberKinds
                                    ? clangdItems.filter((it) => memberKinds.has(it.kind))
                                    : clangdItems;
                                // If filtering wiped everything, fall back to the raw list
                                // so the user still sees something rather than an empty
                                // popup — clangd's type-resolution problems will be more
                                // visible this way.
                                const itemsForMapping = filtered.length > 0 ? filtered : clangdItems;
                                const mappedClangdItems = itemsForMapping.map(item => {
                                    let doc = undefined;
                                    if (item.documentation) {
                                        if (typeof item.documentation === 'string') {
                                            doc = item.documentation;
                                        } else if (typeof item.documentation === 'object' && item.documentation.value) {
                                            doc = item.documentation.value;
                                        }
                                    }

                                    // Prefer the LSP textEdit.range that clangd
                                    // computed. Fall back to the current word
                                    // range (which handles both plain words and
                                    // partial words after a `.` like `v.b|`).
                                    let itemRange = range;
                                    let insertText = item.label;
                                    if (item.textEdit && item.textEdit.newText) {
                                        insertText = item.textEdit.newText;
                                        if (item.textEdit.range) {
                                            itemRange = {
                                                startLineNumber: item.textEdit.range.start.line + 1,
                                                endLineNumber: item.textEdit.range.end.line + 1,
                                                startColumn: item.textEdit.range.start.character + 1,
                                                endColumn: item.textEdit.range.end.character + 1
                                            };
                                        }
                                    } else if (item.insertText) {
                                        insertText = item.insertText;
                                    }

                                    return {
                                        label: item.label,
                                        // clangd filters on the typed word ("else"), not the label
                                        // (" else {statements}"). Filtering on the label kept the list
                                        // open after `else {`, so Enter inserted the snippet.
                                        filterText: item.filterText || undefined,
                                        kind: lspKindToMonaco(item.kind),
                                        detail: item.detail,
                                        documentation: doc,
                                        insertText: insertText,
                                        insertTextRules: item.insertTextFormat === 2 ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
                                        range: itemRange,
                                        sortText: item.sortText || (item.label || '').trim() || item.label,
                                        additionalTextEdits: item.additionalTextEdits ? item.additionalTextEdits.map(edit => ({
                                            range: new monaco.Range(
                                                edit.range.start.line + 1,
                                                edit.range.start.character + 1,
                                                edit.range.end.line + 1,
                                                edit.range.end.character + 1
                                            ),
                                            text: edit.newText
                                        })) : undefined
                                    };
                                });

                                // Merge Clangd suggestions at front with custom snippets from base proposals (sorted at the bottom)
                                const customSnippets = baseProposals.suggestions
                                    .filter(s => s.kind === monaco.languages.CompletionItemKind.Snippet)
                                    .map(s => ({
                                        ...s,
                                        sortText: 'zzz_' + (s.label.label || s.label)
                                    }));
                                return {
                                    // clangd's snippets are statement patterns (`for (…) {…}`).
                                    suggestions: [...(statementOK ? mappedClangdItems : mappedClangdItems.filter(s => !isSnippet(s))), ...customSnippets],
                                    // Ask clangd again as the word grows: its list is capped.
                                    incomplete: clangdIncomplete
                                };
                            }
                        } catch (err) {
                            console.error('[Clangd] completions error:', err);
                            if (!isCurrentClangdModel(model, modelVersion, filePath, cancellationToken)) {
                                return { suggestions: [] };
                            }
                        }
                        }
                    }

                // clangd unavailable or silent: built-in snippets, keywords and headers.
                return baseProposals;
            }
        });

        // Hover (clangd only)
        monaco.languages.registerHoverProvider(lang, {
            provideHover: async (model, position, cancellationToken) => {
                // Quick-info tooltips are clangd's other half; a user who turned
                // Intellisense off does not expect them either. The debugger
                // registers its own hover provider for evaluating variables while
                // stopped, and that one is unaffected.
                if (!intellisenseEnabled()) return null;
                if (!model || (typeof model.isDisposed === 'function' && model.isDisposed())) return null;

                const filePath = clangdFileId(model);
                const modelVersion = clangdModelVersion(model);
                if (!isCurrentClangdModel(model, modelVersion, filePath, cancellationToken)) return null;
                const word = model.getWordAtPosition(position);

                if (window.electronAPI && window.electronAPI.getClangdHover) {
                    const line = position.lineNumber - 1;
                    const character = position.column - 1;
                    const cached = clangdDocumentStates.get(model);
                    const revision = cached && cached.modelVersion === modelVersion && cached.filePath === filePath
                        ? cached.mainRevision : null;
                    const requestHover = (knownRevision) => window.electronAPI.getClangdHover(
                        filePath, knownRevision === null ? model.getValue() : undefined, line, character, knownRevision
                    );

                    try {
                        let response = await requestHover(revision);
                        if (!isCurrentClangdModel(model, modelVersion, filePath, cancellationToken)) return null;

                        if (revision !== null && response?.miss) {
                            // clangd no longer has the acknowledged document. Resend it once.
                            response = await requestHover(null);
                            if (!isCurrentClangdModel(model, modelVersion, filePath, cancellationToken)) return null;
                        }

                        if (modelVersion !== null && Number.isInteger(response?.revision)) {
                            clangdDocumentStates.set(model, { modelVersion, filePath, mainRevision: response.revision });
                        } else {
                            clangdDocumentStates.delete(model);
                        }
                        const clangdHover = response?.hover ?? response;
                        if (clangdHover && clangdHover.contents) {
                            let formattedContents = [];
                            const mapLspContentToMonaco = (c) => {
                                if (!c) return null;
                                if (typeof c === 'string') {
                                    return { value: c };
                                }
                                if (typeof c === 'object' && typeof c.value === 'string') {
                                    if (c.kind === 'markdown' || !c.language) {
                                        return { value: c.value };
                                    } else {
                                        return { value: `\`\`\`${c.language}\n${c.value}\n\`\`\`` };
                                    }
                                }
                                return null;
                            };

                            if (Array.isArray(clangdHover.contents)) {
                                clangdHover.contents.forEach(c => {
                                    const mapped = mapLspContentToMonaco(c);
                                    if (mapped) formattedContents.push(mapped);
                                });
                            } else {
                                const mapped = mapLspContentToMonaco(clangdHover.contents);
                                if (mapped) formattedContents.push(mapped);
                            }

                            if (formattedContents.length > 0) {
                                let range = undefined;
                                if (clangdHover.range) {
                                    const startLine = clangdHover.range.start.line + 1;
                                    const startCol = clangdHover.range.start.character + 1;
                                    const endLine = clangdHover.range.end.line + 1;
                                    const endCol = clangdHover.range.end.character + 1;
                                    range = new monaco.Range(startLine, startCol, endLine, endCol);
                                } else if (word) {
                                    range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
                                }

                                return {
                                    range: range,
                                    contents: formattedContents
                                };
                            }
                        }
                    } catch (err) {
                        console.error('[Clangd] hover error:', err);
                    }
                }

                return null;
            }
        });
    }

    registerFeatures('cpp');
    registerFeatures('c');

    // ========================================================================
    // 4. STRUCT SEMICOLON (#52): typing `{` after `struct Name` (also class, union, enum)
    // auto-closes it as `{};`, like Code::Blocks, so Enter gives the body with `};` below.
    // ========================================================================
    const TYPE_HEAD = /^\s*(?:template\s*<.*>\s*)?(?:typedef\s+)?(?:struct|class|union|enum(?:\s+(?:class|struct))?)\b[^;(){}=]*\{$/;
    const addStructSemicolon = (editor) => {
        editor.onDidChangeModelContent((e) => {
            if (e.isUndoing || e.isRedoing || e.changes.length !== 1) return;
            const change = e.changes[0];
            // Monaco's auto-close inserts the pair as one change.
            if (change.text !== '{}' || change.rangeLength !== 0) return;
            const model = editor.getModel();
            if (!model || !['cpp', 'c'].includes(model.getLanguageId())) return;
            const line = change.range.startLineNumber;
            const col = change.range.startColumn;
            const lineText = model.getLineContent(line);
            if (!TYPE_HEAD.test(lineText.slice(0, col))) return;
            if (lineText[col + 1] === ';') return;
            // After the content change has been applied, as its own undo step.
            queueMicrotask(() => {
                if (editor.getModel() !== model || model.getLineContent(line).slice(col - 1, col + 1) !== '{}') return;
                const at = new monaco.Range(line, col + 2, line, col + 2);
                // Its own undo step: Ctrl+Z takes back the `;` and leaves the braces.
                editor.pushUndoStop();
                editor.executeEdits('struct-semicolon', [{ range: at, text: ';' }]);
                editor.pushUndoStop();
                editor.setPosition({ lineNumber: line, column: col + 1 });
            });
        });
    };
    monaco.editor.getEditors().forEach(addStructSemicolon);
    monaco.editor.onDidCreateEditor(addStructSemicolon);
};
