'use strict';

// Apply the selected rules to cached syntax facts. Settings, including scoring,
// can change without reading the editor or parsing the same document again.
const CodeCheckRules = (() => {
    const profiles = typeof CodeCheckPresets !== 'undefined' ? CodeCheckPresets : require('./check-presets');
    const i18n = typeof I18n !== 'undefined' ? I18n : require('../../renderer/i18n');
    const labels = {
        complexity: 'Cyclomatic complexity',
        length: 'Function length',
        depth: 'Nesting depth',
        params: 'Parameter count',
        dangerous: 'Risky library calls',
        assignment: 'Assignment in if condition',
        emptyBody: 'Suspicious empty statement',
        chained: 'Chained comparison',
        braces: 'Missing braces',
        naming: 'PascalCase function names',
        trailing: 'Trailing whitespace'
    };
    const label = id => i18n.t(labels[id]);
    const hints = {
        dangerous: 'Review the use of {0}(). Check buffer sizes and input bounds.',
        assignment: 'Assignment in an if condition. Did you mean ==?',
        emptyBody: 'This semicolon leaves the control statement empty.',
        chained: 'Split this comparison into two comparisons joined by &&.',
        braces: 'Use braces around this statement.',
        naming: 'Use PascalCase for the function name {0}.',
        trailing: 'Remove whitespace at the end of the line.'
    };

    function evaluate(raw, config) {
        const { rules, metric } = config;
        const max = { cc: 0, cca: 0, length: 0, depth: 0, params: 0 };
        const keys = Object.keys(max);
        const issues = [];
        function add(rule, location, message, value) {
            const { line, col, endLine, endCol } = location;
            issues.push({ rule, line, col, endLine, endCol, message, severity: rules[rule].severity, value });
        }
        for (const fn of raw.functions) {
            for (const key of keys) max[key] = Math.max(max[key], fn[key]);
        }
        for (const key of [metric, 'length', 'depth', 'params']) {
            const id = key === metric ? 'complexity' : key;
            const { enabled, limit } = rules[id];
            if (!enabled || max[key] <= limit) continue;
            const title = id === 'complexity' ? metric.toUpperCase() : label(id);
            for (const fn of raw.functions) {
                if (fn[key] <= limit) continue;
                add(id, fn, i18n.t('{0} · {1} is {2} (limit {3})', fn.name, title, fn[key], limit), fn[key]);
            }
        }
        for (const item of raw.issues) {
            if (rules[item.rule]?.enabled) add(item.rule, item, i18n.t(hints[item.rule], item.detail));
        }
        if (rules.dangerous.enabled) {
            const builtin = profiles.riskyCalls(config.callList);
            const extra = new Set(config.extraCalls);
            for (const [name, line, col] of raw.calls || []) {
                const listed = builtin.has(name);
                if (!listed && !extra.has(name)) continue;
                const hint = listed ? hints.dangerous : '{0}() is on your custom list of risky functions.';
                add('dangerous', { line, col, endLine: line, endCol: col + name.length }, i18n.t(hint, name));
            }
        }
        issues.sort((a, b) => a.line - b.line || a.col - b.col);
        const report = {
            functions: raw.functions, issues, max, incomplete: raw.incomplete, conditional: raw.conditional,
            scoring: config.scoring, deduction: 0, unknown: false
        };
        if (config.scoring) applyScoring(report, config);
        return report;
    }

    // Optional post-processing. All diagnostics, severities, positions and
    // maxima are already final, whether or not any points are assigned.
    function applyScoring(report, config) {
        const charged = new Set();
        for (const issue of report.issues) {
            const { rule, value } = issue;
            const settings = config.rules[rule];
            if (!settings.score) continue;
            let points = settings.points;
            if (value !== undefined) {
                const key = rule === 'complexity' ? config.metric : rule;
                if (value !== report.max[key] || charged.has(key)) continue;
                charged.add(key);
                if (rule === 'complexity') {
                    points = config.bands.find(b => b.max === null || value <= b.max).points;
                }
            }
            issue.points = points;
            if (points === null) report.unknown = true;
            else report.deduction += points;
        }
    }

    return { ...profiles, label, evaluate };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = CodeCheckRules;
