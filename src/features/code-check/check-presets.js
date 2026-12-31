'use strict';

// Profiles contain portable analysis rules only. Editor preferences stay local.
const CodeCheckPresets = (() => {
    const presets = { standard: 'Standard', competitive: 'Competitive' };
    const callLists = { standard: 'Standard', none: 'Custom only' };
    const lists = {
        standard: new Set(['gets', 'strcpy', 'strcat', 'sprintf', 'vsprintf', 'wcscpy', 'wcscat']),
        none: new Set()
    };
    const defaults = {
        complexity: 20, length: 100, depth: 4, params: 7,
        dangerous: true, assignment: true, emptyBody: true, chained: true,
        braces: false, naming: false, trailing: false
    };
    const competitive = { complexity: 25, length: 150, depth: 5, params: 8, dangerous: false };
    const ids = Object.keys(defaults);
    const profileMaxBytes = 64 * 1024;

    function preset(name = 'standard') {
        if (typeof name !== 'string' || !Object.hasOwn(presets, name)) name = 'standard';
        const values = name === 'competitive' ? { ...defaults, ...competitive } : defaults;
        const rules = {};
        for (const id of ids) {
            rules[id] = {
                enabled: values[id] !== false,
                severity: ['naming', 'braces', 'trailing'].includes(id) ? 'info' : 'warning',
                limit: typeof values[id] === 'number' ? values[id] : 1,
                score: true, points: 1
            };
        }
        const first = rules.complexity.limit;
        return {
            live: false, delay: 500, markers: true, extraCalls: [],
            preset: name, metric: 'cc', rules, callList: 'standard', scoring: false,
            bands: [
                { max: first, points: 0 }, { max: first + 5, points: 1 },
                { max: first + 10, points: 1 }, { max: null, points: 1 }
            ]
        };
    }

    const number = (value, fallback, min, max) =>
        Number.isInteger(value) && value >= min && value <= max ? value : fallback;
    const flag = (value, fallback) => typeof value === 'boolean' ? value : fallback;
    const validCall = name => typeof name === 'string' && /^[a-zA-Z_]\w*$/.test(name);

    function preferences(input) {
        return {
            live: flag(input?.live, false), markers: flag(input?.markers, true),
            delay: number(input?.delay, 500, 100, 5000)
        };
    }

    // Saved IDE settings may be partial or from an older release.
    function readRules(input) {
        const config = preset(input?.preset);
        if (!input) return config;
        if (Array.isArray(input.extraCalls)) config.extraCalls = [...new Set(input.extraCalls.filter(validCall))];
        if (input.metric === 'cca') config.metric = 'cca';
        if (typeof input.callList === 'string' && Object.hasOwn(lists, input.callList)) config.callList = input.callList;
        config.scoring = flag(input.scoring, config.scoring);
        for (const id of ids) {
            const rule = config.rules[id], saved = input.rules?.[id];
            if (!saved) continue;
            rule.enabled = flag(saved.enabled, rule.enabled);
            rule.score = flag(saved.score, rule.score);
            rule.limit = number(saved.limit, rule.limit, 1, 9999);
            rule.points = number(saved.points, rule.points, 0, 100);
            if (['info', 'warning', 'error'].includes(saved.severity)) rule.severity = saved.severity;
        }
        const bands = input.bands;
        const hasBands = Array.isArray(bands) && bands.length === 4;
        // Older settings and partial profiles can supply the limit in the first band.
        const complexity = config.rules.complexity;
        if (hasBands && (input.scoring === undefined || input.rules?.complexity?.limit === undefined)) {
            complexity.limit = number(bands[0]?.max, complexity.limit, 1, 9999);
        }
        config.bands[0].max = complexity.limit;
        for (let i = 1; i < 4; i++) {
            const band = config.bands[i];
            if (!hasBands && i < 3) band.max = complexity.limit + i * 5;
            if (hasBands) {
                if (i < 3) band.max = number(bands[i]?.max, band.max, 1, 9999 + i * 5);
                band.points = i === 3 && bands[i]?.points === null
                    ? null : number(bands[i]?.points, band.points, 0, 100);
            }
            // Raising the limit with scoring off must never be constrained by a hidden range.
            if (i < 3 && band.max <= config.bands[i - 1].max) band.max = config.bands[i - 1].max + 5;
        }
        return config;
    }

    function snapshot(name, { metric, callList, extraCalls, scoring, rules, bands }) {
        return { format: 'sameko-codecheck', version: 1, name, metric, callList, extraCalls, scoring, rules, bands };
    }

    const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
    const matches = (value, expected) => record(value) && Object.keys(value).every(key =>
        Object.hasOwn(expected, key) && value[key] === expected[key]);

    // A file may override just a few Standard rules. Reject any field that
    // would be silently discarded or corrected by the settings normalizer.
    function validateProfile(file) {
        if (!record(file)) return null;
        const { format, version, name, rules = {}, bands, extraCalls = [], ...options } = file;
        if (format !== 'sameko-codecheck' || version !== 1 || typeof name !== 'string' ||
            !name.trim() || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name)) return null;
        const config = readRules({ ...options, preset: 'standard', rules, bands, extraCalls });
        const { metric, callList, scoring } = config;
        if (!matches(options, { metric, callList, scoring }) ||
            !Array.isArray(extraCalls) || !extraCalls.every(validCall) || !record(rules)) return null;
        for (const [id, rule] of Object.entries(rules)) {
            if (!Object.hasOwn(config.rules, id) || !matches(rule, config.rules[id])) return null;
        }
        if (bands !== undefined && (!Array.isArray(bands) || bands.length !== 4 ||
            !bands.every((band, i) => matches(band, config.bands[i]) && Object.keys(band).length === 2))) return null;
        return snapshot(name.trim(), config);
    }

    function normalize(input) {
        const config = Object.assign(readRules(input), preferences(input));
        const imported = validateProfile(input?.imported);
        if (imported) {
            config.imported = imported;
            if (input.preset === 'imported') config.preset = 'imported';
        }
        return config;
    }

    function selectPreset(name, current) {
        const imported = current?.imported;
        const next = name === 'imported' && imported
            ? { ...readRules(imported), preset: 'imported' } : preset(name);
        if (current?.preset !== 'imported' && next.preset !== 'imported' && Array.isArray(current?.extraCalls)) {
            next.extraCalls = [...current.extraCalls];
        }
        if (imported) next.imported = imported;
        return Object.assign(next, preferences(current));
    }

    function importProfile(text, current) {
        if (typeof text !== 'string' || new TextEncoder().encode(text).length > profileMaxBytes) {
            throw new Error('Invalid CodeCheck profile size');
        }
        const imported = validateProfile(JSON.parse(text.replace(/^\uFEFF/, '')));
        if (!imported) throw new Error('Invalid CodeCheck profile');
        return selectPreset('imported', { ...current, imported });
    }

    function exportProfile(input) {
        const config = normalize(input);
        const name = config.preset === 'imported' ? config.imported.name : presets[config.preset];
        const text = JSON.stringify(snapshot(name, config), null, 2) + '\n';
        if (new TextEncoder().encode(text).length > profileMaxBytes) throw new Error('CodeCheck profile too large');
        return text;
    }

    return {
        ids, presets, callLists, preset, normalize, selectPreset, importProfile, exportProfile, profileMaxBytes,
        riskyCalls: id => lists[id]
    };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = CodeCheckPresets;
