/**
 * What the debugger writes at the end of a line of code: the values the line is about to use, and
 * what the line that just ran changed ("sum: 3 → 7"). Also which variables exist yet: gdb lists
 * every variable of a block from its start, with whatever is in memory before its line has run.
 * Text in, text out; the panel (debugger-ui.js) does the drawing.
 */
const DebugInline = (() => {
    const MOST = 4;                     // values written on one line
    const LONGEST = 24;                 // characters of one value

    const NOT_VALUES = new Set(('if else for while do switch case default break continue return goto new delete this true false nullptr NULL '
        + 'sizeof const static auto int long short char bool float double void unsigned signed struct class using namespace typedef '
        + 'template typename enum union operator throw try catch public private protected std cin cout cerr clog endl '
        + 'vector string map set pair queue stack deque').split(' '));
    // Words that begin a statement, never a declaration ("return x;", "delete p;").
    const STATEMENT = /^(?:return|else|delete|new|throw|case|goto|using|typedef|namespace|break|continue|do|public|private|protected|default|template|operator)\b/;

    /** The source with comments, strings and characters blanked; lines and columns stay. */
    function blank(source) {
        return source.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)+'/g, (part, at) =>
            // 1'000'000 is one number.
            (part[0] === "'" && /\d/.test(source[at - 1] || '') && /^'\d/.test(part) ? part : part.replace(/[^\n]/g, ' ')));
    }

    /** The expressions of a (blanked) line that can be read without running any of the program. */
    function valuesIn(line) {
        const found = [];
        const add = (expr) => { if (!found.includes(expr)) found.push(expr); };
        const token = /(->|\.|::)?\s*\b([A-Za-z_]\w*)((?:\s*\[[^[\]]*\])*)(\s*(?:\(|::|\.|->|\[))?/g;
        for (let m; (m = token.exec(line));) {
            const [, member, name, subscripts, after] = m;
            // The indexes may hold names of their own: read them next.
            if (subscripts) token.lastIndex = m.index + m[0].indexOf(name) + name.length;
            else if (after) token.lastIndex = m.index + m[0].length - after.length + (after.trim() === '[' || after.trim() === '(' ? after.length : 0);
            if (member || NOT_VALUES.has(name) || after) continue;
            const indexes = [...subscripts.matchAll(/\[([^[\]]*)\]/g)].map(([, text]) => text.trim());
            if (!indexes.length) add(name);
            else if (indexes.every(text => /^[\w\s+\-*%]+$/.test(text) && !/\+\+|--/.test(text))) add(name + indexes.map(text => `[${text}]`).join(''));
        }
        return found;
    }

    /** The names a (blanked) line declares: "for (int i = 0, j = n;" gives i and j. */
    function declaredIn(line) {
        const names = [];
        // An initialiser in braces is part of its declaration; other braces end one.
        let flat = line;
        for (let before = null; before !== flat;) { before = flat; flat = flat.replace(/\{[^{};]*\}/g, ' '); }
        for (const statement of flat.split(/[;{}]/)) {
            const text = statement.replace(/^\s*(?:(?:for|if|while|switch)\s*\()?\s*/, '');
            if (STATEMENT.test(text)) continue;
            const bound = /^(?:const\s+)?auto\s*&{0,2}\s*\[([^\]]*)\]/.exec(text);
            if (bound) { names.push(...bound[1].split(',').map(name => name.trim())); continue; }
            // The parts between commas that are in no bracket; template arguments go first.
            let bare = text;
            for (let before = null; before !== bare;) { before = bare; bare = bare.replace(/<[^<>;=]*>/g, ' '); }
            let depth = 0;
            const parts = [''];
            for (const c of bare) {
                if ('([{'.includes(c)) depth++;
                else if (')]}'.includes(c)) depth--;
                if (c === ',' && depth === 0) parts.push('');
                else parts[parts.length - 1] += c;
            }
            const first = /^((?:[A-Za-z_][\w:]*[\s*&]+)+)([A-Za-z_]\w*)\s*(?:$|[=([:)])/.exec(parts[0]);
            if (!first || !/\w/.test(first[1])) continue;
            names.push(first[2]);
            for (const part of parts.slice(1)) {
                const name = /^[\s*&]*([A-Za-z_]\w*)\s*(?:$|[=([)])/.exec(part);
                if (name) names.push(name[1]);
            }
        }
        return names;
    }

    /** First and last line (1-based) of the function around a line of blanked source; null outside one. */
    function functionAround(source, line) {
        const open = [];
        let at = 1, header = '', headerLine = 1, best = null;
        for (const c of source) {
            if (c === '\n') { at++; header += ' '; continue; }
            if (c === '{') {
                const inside = open.some(block => block.code);
                open.push({ from: headerLine, code: inside || !/^\s*(?:template\s*<[^{]*>\s*)?(?:class|struct|union|enum|namespace|extern)\b/.test(header) });
            } else if (c === '}') {
                const block = open.pop();
                if (block?.code && !open.some(b => b.code) && block.from <= line && line <= at) best = { from: block.from, to: at };
                if (at > line && best) return best;
            } else if (c !== ';') {
                if (!header.trim()) headerLine = at;
                header += c;
                continue;
            }
            header = '';
        }
        return best;
    }

    /**
     * Which of these variables have not been created when the program stops before `line`: declared
     * there or below, and not mentioned above it in the function. In doubt a variable exists.
     */
    function notCreated(source, line, names) {
        const range = functionAround(source, line);
        if (!range) return [];
        const lines = source.split('\n');
        const above = new Set(lines.slice(range.from - 1, line - 1).join('\n').match(/[A-Za-z_]\w*/g));
        const later = new Set(lines.slice(line - 1, range.to).flatMap(declaredIn));
        return names.filter(name => later.has(name) && !above.has(name));
    }

    /**
     * Which of these numbers were declared without a value ("int n;") and not mentioned since, on the
     * way to `line`. Not after a loop has begun: its later rounds may have set them.
     */
    function notSet(source, line, names) {
        const range = functionAround(source, line);
        if (!range) return [];
        const above = source.split('\n').slice(range.from - 1, line - 1);
        return names.filter(name => {
            const word = new RegExp(`\\b${name}\\b`, 'g');
            const at = above.findIndex(text => word.test(text));
            if (at < 0 || !declaredIn(above[at]).includes(name) || /\bstatic\b/.test(above[at])) return false;
            const rest = above.slice(at).join('\n');
            return rest.match(word).length === 1 && new RegExp(`\\b${name}\\s*[,;]`).test(above[at]) && !/\b(?:for|while|do|goto)\b/.test(rest);
        });
    }

    // ---- values ---------------------------------------------------------------

    /** A value short enough for the line, or null: containers and addresses say nothing there. */
    function short(value) {
        const text = String(value ?? '').replace(/^@0x[0-9a-f]+: /, '').trim();
        if (!text || /^[{<]|^std::|^@|^\(/.test(text)) return null;
        if (/^0x0+$/.test(text)) return 'nullptr';
        if (/^0x[0-9a-f]+/.test(text)) return null;
        const char = /^-?\d+ ('(?:[^'\\]|\\.)+')$/.exec(text);
        const shown = char ? char[1] : text;
        return shown.length > LONGEST ? shown.slice(0, LONGEST - 1) + '…' : shown;
    }

    /** The elements of "{1, 2, 3}" as gdb prints them; null when it is not a plain list. */
    function elements(value) {
        const text = String(value ?? '').replace(/^@0x[0-9a-f]+: /, '');
        if (/^\{_M_elems = \{[^{}]*\}\}$/.test(text)) return elements(text.slice('{_M_elems = '.length, -1));
        const body = /^(?:std::vector of length \d+, capacity \d+ = )?\{([\s\S]*)\}$/.exec(text);
        if (/^std::vector of length 0,/.test(text)) return [];
        if (!body || /[={]|<repeats/.test(body[1])) return null;
        const items = body[1].split(/,\s*/);
        return items.some(item => /\.\.\.$/.test(item)) ? null : items;
    }

    /** What happened to one variable, as [label, before, after] ("before" is null for a new value). */
    function changeOf(name, before, after) {
        if (before === after) return [];
        if (before === undefined) return short(after) === null ? [] : [[name, null, short(after)]];
        if (short(before) !== null && short(after) !== null) return [[name, short(before), short(after)]];
        const [was, now] = [elements(before), elements(after)];
        if (!was || !now) return [];
        const changed = [];
        now.forEach((item, i) => { if (was[i] !== item) changed.push([`${name}[${i}]`, i < was.length ? was[i] : null, item]); });
        return changed.length > MOST ? [] : changed;
    }

    /**
     * What changed between two stops in one call.
     * @param {Object<string,string>} before,after values by variable
     * @param {Object<string,string|null>} readBefore,readAfter values of the expressions of the line that ran
     * @returns {Array<[string, string|null, string]>}
     */
    function changes(before, after, readBefore = {}, readAfter = {}) {
        const locals = Object.keys(after).flatMap(name => changeOf(name, before[name], after[name]));
        const moved = new Set(Object.keys(after).filter(name => before[name] !== after[name]));
        const read = [];
        for (const [expr, was] of Object.entries(readBefore)) {
            // a[i] is another element once i has moved.
            const [root, ...rest] = expr.match(/[A-Za-z_]\w*/g);
            if (rest.some(name => moved.has(name)) || short(was) === null || short(readAfter[expr]) === null) continue;
            if (was !== readAfter[expr]) read.push([expr, short(was), short(readAfter[expr]), root]);
        }
        const covered = new Set(read.map(([, , , root]) => root));
        return [...locals.filter(([label]) => !covered.has(label.split('[')[0])), ...read.map(item => item.slice(0, 3))].slice(0, MOST);
    }

    const changeText = (list) => list.map(([label, was, now]) => (was === null ? `${label} = ${now}` : `${label}: ${was} → ${now}`)).join('   ');

    /** "i = 2   sum = 7" for the expressions that have a short value. */
    function valueText(values) {
        return Object.entries(values).map(([name, value]) => [name, short(value)]).filter(([, text]) => text !== null)
            .slice(0, MOST).map(([name, text]) => `${name} = ${text}`).join('   ');
    }

    /** Whether the program waits for input it is not given. */
    function readsInput(source) {
        return /\b(?:cin|scanf|getline|getchar|gets|fgets|fread)\b/.test(source) && !/\b(?:freopen|ifstream)\b/.test(source);
    }

    return { blank, valuesIn, declaredIn, functionAround, notCreated, notSet, short, changes, changeText, valueText, readsInput };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = DebugInline;
else window.DebugInline = DebugInline;
