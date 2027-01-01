'use strict';

// Tree-sitter C++ syntax -> source metrics. No parser, DOM, settings or scoring
// state is retained here. The worker owns the tree and may free it immediately.
const CodeCheckAnalyzer = (() => {
    const loops = new Set(['for_statement', 'for_range_loop', 'while_statement', 'do_statement']);
    const logical = new Set(['&&', '||', 'and', 'or']);
    const comparison = new Set(['<', '<=', '>', '>=', '==', '!=']);
    const types = [
        'function_definition', 'lambda_expression', 'if_statement', ...loops,
        'switch_statement', 'case_statement', 'try_statement', 'catch_clause',
        'binary_expression', 'conditional_expression', 'call_expression',
        'preproc_if', 'preproc_ifdef', 'preproc_elif', 'comment', 'raw_string_literal'
    ];

    // Web Tree-sitter and Monaco both use UTF-16 indices. Keep the original text
    // (including CRLF) so a range still points at the same token after an emoji.
    function location(node) {
        const start = node.startPosition, end = node.endPosition;
        return { line: start.row + 1, col: start.column + 1, endLine: end.row + 1, endCol: end.column + 1 };
    }

    function issue(rule, node, detail) {
        return { rule, ...location(node), detail };
    }

    // Remove only actual comments. Strings, raw literals containing //, and
    // code before or after a block comment must still count as code.
    function lineCounts(nodes, source, issues) {
        let start = 0, text = '';
        const literalLines = new Set();
        for (const node of nodes) {
            if (node.type === 'raw_string_literal') {
                // Whitespace before a newline is part of a raw string's value.
                const end = node.endPosition.row;
                for (let line = node.startPosition.row; line < end; line++) literalLines.add(line);
            }
            if (node.type !== 'comment') continue;
            text += source.slice(start, node.startIndex) + '\n'.repeat(node.endPosition.row - node.startPosition.row);
            start = node.endIndex;
        }
        const lines = (text + source.slice(start)).split('\n');
        const count = new Uint32Array(lines.length + 1);
        for (let i = 0; i < lines.length; ++i) count[i + 1] = count[i] + (lines[i].trim() ? 1 : 0);

        const originals = source.split('\n');
        for (let i = 0; i < originals.length; ++i) {
            if (literalLines.has(i)) continue;
            const line = originals[i];
            const end = line.endsWith('\r') ? line.length - 1 : line.length;
            let col = end;
            while (col && (line[col - 1] === ' ' || line[col - 1] === '\t')) --col;
            if (col < end) issues.push({ rule: 'trailing', line: i + 1, col: col + 1, endLine: i + 1, endCol: end + 1 });
        }
        return count;
    }

    function arity(list) {
        if (!list) return 0;
        const params = list.children.filter(n => n.type.endsWith('parameter_declaration') || n.type === '...');
        if (params.length === 1 && params[0].childForFieldName('type')?.text === 'void'
            && !params[0].childForFieldName('declarator')) return 0;
        return params.length;
    }

    function signature(node, issues) {
        let decl = node.childForFieldName('declarator');
        if (node.type === 'lambda_expression') {
            const at = location(node.childForFieldName('captures'));
            return { name: 'λ@' + at.line + ':' + at.col, ...at, params: arity(decl?.childForFieldName('parameters')) };
        }

        // Walk only the declarator chain, not a parameter's nested function
        // type. The innermost function declarator binds the actual name.
        let params = 0;
        while (decl && decl.type.endsWith('_declarator')) {
            if (decl.type === 'function_declarator') params = arity(decl.childForFieldName('parameters'));
            decl = decl.childForFieldName('declarator') || decl.lastNamedChild;
        }
        if (!decl) return null;
        const name = decl.text;
        while (decl.type === 'qualified_identifier' || decl.type === 'template_function') {
            decl = decl.childForFieldName('name');
            if (!decl) return null;
        }
        if (node.childForFieldName('type') && ['identifier', 'field_identifier'].includes(decl.type)
            && decl.text !== 'main' && !/^[A-Z][A-Za-z0-9]*$/.test(decl.text)) {
            issues.push(issue('naming', decl, decl.text));
        }
        return { name, ...location(decl), params };
    }

    function collectCall(node, calls) {
        let callee = node.childForFieldName('function');
        while (callee?.type === 'qualified_identifier') {
            const scope = callee.childForFieldName('scope');
            if (scope && scope.text !== 'std') return;
            callee = callee.childForFieldName('name');
        }
        if (callee?.type !== 'identifier') return;
        // Which calls to flag depends on the selected rules, not the grammar.
        const { row, column } = callee.startPosition;
        calls.push([callee.text, row + 1, column + 1]);
    }

    function checkBody(body, issues) {
        while (body?.type === 'attributed_statement') body = body.lastNamedChild;
        if (!body || body.type === 'compound_statement') return;
        if (body.type === 'expression_statement' && body.text === ';') {
            issues.push(issue('emptyBody', body));
        } else {
            issues.push(issue('braces', body.firstChild || body));
        }
    }

    function checkIf(node, issues) {
        let value = node.childForFieldName('condition')?.childForFieldName('value');
        while (value?.type === 'parenthesized_expression') value = value.firstNamedChild;
        if (value?.type === 'assignment_expression') {
            const op = value.childForFieldName('operator');
            if (op?.type === '=') issues.push(issue('assignment', op));
        }
        checkBody(node.childForFieldName('consequence'), issues);
        const alternative = node.childForFieldName('alternative')?.lastNamedChild;
        if (alternative?.type === 'if_statement') return alternative.startIndex;
        checkBody(alternative, issues);
        return -1;
    }

    function analyze(root, source) {
        const functions = [], issues = [], calls = [];
        // A single pre-order walk in WASM passes only relevant nodes to JS.
        // Function and control scopes expire at their exclusive end offsets.
        const nodes = root.descendantsOfType(types);
        const lines = lineCounts(nodes, source, issues);
        const scopes = [];
        let skipUntil = -1, conditional = false;
        for (const node of nodes) {
            const type = node.type;
            if (node.startIndex < skipUntil || type === 'comment' || type === 'raw_string_literal') continue;
            if (type === 'preproc_if' || type === 'preproc_ifdef' || type === 'preproc_elif') {
                // Ignore operators in the directive, but inspect code in all
                // branches. This is a source-level check without preprocessing.
                conditional = true;
                skipUntil = node.childForFieldName('condition')?.endIndex ?? node.startIndex;
                continue;
            }
            while (scopes.length && scopes.at(-1).end <= node.startIndex) scopes.pop();
            if (type === 'function_definition' || type === 'lambda_expression') {
                // Skip incomplete functions while their bodies are being typed.
                const body = node.childForFieldName('body');
                if (!body || node.hasError) {
                    skipUntil = node.endIndex;
                    continue;
                }
                const sig = signature(node, issues);
                if (!sig) continue;
                const first = Math.max(body.startPosition.row, node.startPosition.row + 1);
                const length = lines[body.endPosition.row + 1] - lines[first];
                const fn = { ...sig, cc: 1, cca: 1, length, depth: 0 };
                functions.push(fn);
                scopes.push({ fn, start: body.startIndex, end: body.endIndex, controls: [] });
                continue;
            }
            if (type === 'call_expression') {
                if (!node.hasError) collectCall(node, calls);
                continue;
            }
            const scope = scopes.at(-1);
            if (!scope || node.startIndex < scope.start) continue;
            const { fn, controls } = scope;
            if (type === 'binary_expression') {
                const op = node.childForFieldName('operator');
                if (!logical.has(op?.type)) {
                    if (comparison.has(op?.type)) {
                        const left = node.childForFieldName('left');
                        if (left?.type === 'binary_expression' && comparison.has(left.childForFieldName('operator')?.type)) {
                            issues.push(issue('chained', op));
                        }
                    }
                    continue;
                }
            }

            // CC counts case labels. CCA counts the entire switch once.
            // Locally defined decisions include catch, ?: and short-circuit
            // operators. A lambda has its own base and decision count.
            if (type === 'switch_statement') ++fn.cca;
            else if (type === 'case_statement') {
                if (node.childForFieldName('value')) ++fn.cc;
            } else if (type !== 'try_statement') {
                ++fn.cc;
                ++fn.cca;
            }
            if (type === 'if_statement' || loops.has(type) || type === 'switch_statement' || type === 'try_statement') {
                // An else-if continues the same level. try and its catch clauses
                // share one level. Bare compound statements add no control depth.
                while (controls.length && (controls.at(-1).end <= node.startIndex
                    || controls.at(-1).elseIf === node.startIndex)) controls.pop();
                if (loops.has(type)) checkBody(node.childForFieldName('body'), issues);
                const elseIf = type === 'if_statement' ? checkIf(node, issues) : -1;
                controls.push({ end: node.endIndex, elseIf });
                fn.depth = Math.max(fn.depth, controls.length);
            }
        }
        return { functions, issues, calls, incomplete: root.hasError, conditional };
    }

    return { analyze };
})();

globalThis.CodeCheckAnalyzer = CodeCheckAnalyzer;
if (typeof module !== 'undefined') module.exports = CodeCheckAnalyzer;
