'use strict';

const assert = require('node:assert/strict');
const {
    evaluate, preset, normalize, selectPreset, importProfile, exportProfile, profileMaxBytes
} = require('../../src/features/code-check/check-rules');
const fn = (cc, length = 10, line = 1) => ({
    name: 'Solve' + line, line, col: 5, endLine: line, endCol: 10, cc, cca: 2, depth: 2, params: 1, length
});
const scan = (functions, config = preset(), calls = []) =>
    evaluate({ functions, calls, issues: [], incomplete: false }, config);

assert.deepEqual(preset(), preset('standard'));
for (const name of ['missing', 'constructor', '__proto__', null, 12]) {
    assert.deepEqual(normalize({ preset: name, callList: name }), preset());
}
const raw = {
    functions: [fn(11), fn(21, 101, 10)],
    calls: [['scanf', 2, 5], ['strcpy', 3, 5], ['memset', 4, 5], ['Test', 5, 5]],
    issues: [{ rule: 'trailing', line: 7, col: 8, endLine: 7, endCol: 9 }]
};
const plain = evaluate(raw, preset());
assert.equal(plain.scoring, false);
assert.equal(plain.unknown, false);
assert.deepEqual(plain.issues.map(i => [i.rule, i.line]), [['dangerous', 3], ['complexity', 10], ['length', 10]]);
assert.ok(plain.issues.every(i => !Object.hasOwn(i, 'points')));
assert.deepEqual(evaluate(raw, preset('competitive')).issues, []);
const changed = preset();
changed.extraCalls = ['scanf', 'memset', 'strcpy', 'Test'];
changed.rules.complexity.limit = 10;
const listed = evaluate(raw, changed);
assert.deepEqual(listed.issues.map(i => i.line), [1, 2, 3, 4, 5, 10, 10]);
changed.scoring = true;
changed.rules.dangerous.points = 2;
const scored = evaluate(raw, normalize(changed));
assert.equal(scored.deduction, 10);
assert.deepEqual(scored.issues.map(({ points, ...issue }) => issue), listed.issues);
assert.deepEqual(evaluate(raw, preset()), plain);
console.log('  PASS  same syntax facts support independent rule limits, risky call lists and optional scoring');

const team = {
    format: 'sameko-codecheck', version: 1, name: 'Team rules', scoring: true,
    callList: 'none', extraCalls: ['scanf'],
    rules: { complexity: { limit: 9 }, length: { limit: 90, points: 4 } },
    bands: [{ max: 9, points: 0 }, { max: 14, points: 2 }, { max: 18, points: 6 }, { max: null, points: null }]
};
const profile = () => importProfile(JSON.stringify(team));

for (const [cc, points] of [[1, 0], [9, 0], [10, 2], [14, 2], [15, 6], [18, 6], [19, null]]) {
    const result = scan([fn(cc, 90)], profile());
    assert.equal(result.max.cc, cc);
    assert.equal(result.deduction, points ?? 0);
    assert.equal(result.unknown, points === null);
    assert.equal(result.issues.length, cc > 9 ? 1 : 0);
}
assert.equal(scan([fn(9, 91)], profile()).deduction, 4);
assert.equal(scan([], profile()).deduction, 0);
console.log('  PASS  inclusive bands and strict line limits');

const items = [fn(12, 101), fn(17, 102, 11), fn(17, 102, 21)];
const hints = [3, 5].map(line => ['scanf', line, 1]);
const graded = scan(items, profile(), hints);
assert.equal(graded.deduction, 12);
assert.equal(graded.issues.length, 8);
assert.deepEqual(graded.issues.filter(i => i.points).map(i => i.line), [3, 5, 11, 11]);
assert.ok(graded.issues[1].message.includes('101'));
assert.equal(scan([fn(25, 101)], profile()).deduction, 4);
assert.equal(scan([fn(25, 101)], profile()).unknown, true);
const ungraded = scan([fn(25, 101)], { ...profile(), scoring: false });
assert.equal(ungraded.unknown, false);
assert.equal(ungraded.issues.length, 2);
assert.equal(ungraded.deduction, 0);
console.log('  PASS  each metric charged once at the maximum, each violation charged separately');

const custom = profile();
custom.bands[3].points = 8;
custom.rules.length.enabled = false;
custom.rules.dangerous.score = false;
custom.rules.dangerous.severity = 'error';
const over = scan([fn(30, 101)], normalize(custom), hints);
assert.equal(over.deduction, 8);
assert.equal(over.unknown, false);
assert.equal(over.issues[1].severity, 'error');
assert.equal(over.issues.length, 3);
custom.metric = 'cca';
assert.equal(scan(items, normalize(custom)).issues.length, 0);
for (const name of ['standard', 'competitive']) {
    const config = preset(name);
    if (!config.scoring) assert.equal(scan([fn(99, 350)], config, hints).deduction, 0);
    assert.deepEqual(normalize(config), config);
}
console.log('  PASS  per-rule scoring, CC/CCA selection, presets and severity');

const raised = preset();
raised.rules.complexity.limit = raised.bands[0].max = 9999;
raised.bands[1].points = 7;
raised.bands[3].points = null;
const restored = normalize(raised);
assert.deepEqual(restored.bands.map(b => b.max), [9999, 10004, 10009, null]);
assert.deepEqual(restored.bands.map(b => b.points), [0, 7, 1, null]);
assert.deepEqual(normalize(restored), restored);
assert.deepEqual(scan([fn(9999)], restored).issues, []);
assert.equal(scan([fn(10000)], { ...restored, scoring: true }).deduction, 7);
console.log('  PASS  editing a plain limit past hidden bands preserves customized deductions');

const local = { ...preset('competitive'), live: true, delay: 200, markers: false };
const imported = importProfile('\uFEFF' + JSON.stringify(team), local);
assert.equal(imported.preset, 'imported');
assert.equal(imported.imported.name, team.name);
assert.deepEqual([imported.live, imported.delay, imported.markers], [true, 200, false]);
assert.deepEqual(scan([], imported, [['strcpy', 1, 1]]).issues, []);
imported.rules.length.limit = 40;
imported.extraCalls.push('Custom');
const exported = JSON.parse(exportProfile(imported));
assert.equal(exported.rules.length.limit, 40);
assert.deepEqual(exported.extraCalls, ['scanf', 'Custom']);
for (const key of ['preset', 'live', 'delay', 'markers', 'imported']) assert.equal(Object.hasOwn(exported, key), false);
assert.deepEqual(importProfile(JSON.stringify(exported)).imported, exported);
assert.deepEqual(normalize(imported), imported);
const switched = normalize(selectPreset('standard', imported));
assert.equal(switched.scoring, false);
assert.deepEqual(switched.extraCalls, []);
assert.equal(exportProfile(switched), exportProfile(preset()));
const original = selectPreset('imported', switched);
assert.deepEqual(original, importProfile(JSON.stringify(team), local));
assert.deepEqual(normalize({ ...original, imported: { name: 'bad' } }).preset, 'standard');
console.log('  PASS  switching and exporting preserve local preferences and isolate the original imported rules');

const minimal = { format: team.format, version: 1, name: 'Short', rules: { complexity: { limit: 12 } } };
const partial = importProfile(JSON.stringify(minimal), imported);
assert.equal(partial.scoring, false);
assert.equal(partial.rules.complexity.limit, 12);
assert.equal(partial.rules.length.limit, preset().rules.length.limit);
assert.deepEqual(partial.extraCalls, []);
assert.equal(importProfile(JSON.stringify({ ...team, rules: {} })).rules.complexity.limit, team.bands[0].max);
assert.deepEqual(selectPreset('competitive', changed).extraCalls, changed.extraCalls);
for (const config of [preset(), preset('competitive'), restored, imported, partial]) {
    const text = exportProfile(config);
    assert.equal(exportProfile(importProfile(text)), text);
}
console.log('  PASS  partial profiles inherit Standard and complete profiles round trip');

const before = structuredClone(imported);
for (const invalid of [
    { format: 'other' }, { version: 2 }, { name: ' ' }, { name: 'x'.repeat(81) },
    { live: false }, { imported: team }, { scoring: 1 }, { callList: 'constructor' },
    { extraCalls: ['a()'] }, { extraCalls: [null] }, { metric: 'other' },
    { rules: { unknown: {} } }, { rules: { length: { points: 101 } } },
    { rules: { length: { severity: 'html' } } }, { rules: { length: { enabled: 'true' } } },
    { rules: { length: { limit: -1 } } }, { rules: { length: { other: 1 } } },
    { rules: { complexity: { limit: 11 } } }, { bands: [] },
    { bands: team.bands.with(1, { max: 9, points: 0 }) },
    { bands: team.bands.with(2, { max: 18, points: null }) },
    { bands: team.bands.with(3, { max: 25, points: 7 }) }
]) assert.throws(() => importProfile(JSON.stringify({ ...team, ...invalid }), imported));
for (const text of ['null', '[]', '{', '{}', '{"__proto__":{},' + JSON.stringify(team).slice(1),
    ' '.repeat(profileMaxBytes) + JSON.stringify(team)]) {
    assert.throws(() => importProfile(text, imported));
}
assert.deepEqual(imported, before);
console.log('  PASS  rejected files do not modify current settings');

const previous = profile();
delete previous.scoring;
delete previous.imported;
previous.preset = 'retired';
previous.callList = 'retired';
previous.rules.complexity.limit = 1;
previous.rules.assignment.severity = 'error';
const migrated = normalize(previous);
assert.equal(migrated.preset, 'standard');
assert.equal(migrated.callList, 'standard');
assert.equal(migrated.rules.complexity.limit, 9);
assert.equal(migrated.rules.assignment.severity, 'error');
assert.deepEqual(normalize(migrated), migrated);
console.log('  PASS  older IDE settings retain explicit rules and the first band limit');

const saved = preset();
saved.bands[0].max = 15;
saved.rules.complexity.enabled = 'false';
saved.rules.length.limit = -1;
saved.rules.trailing.severity = 'html';
saved.delay = 0;
saved.rules.unknown = { enabled: true };
assert.deepEqual(normalize(saved), preset());
assert.deepEqual(normalize({ bands: [null, {}, {}, {}] }), preset());
assert.deepEqual(normalize(), preset());
console.log('  PASS  importing malformed or older preferences is safe');
