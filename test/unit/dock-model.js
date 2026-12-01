#!/usr/bin/env node
'use strict';

/*
 * The dock layout model: presets, repairing saved layouts, and moving panels.
 *   node test/unit/dock-model.js
 */

const assert = require('node:assert/strict');
const D = require('../../src/renderer/ui/dock-model.js');

let passed = 0;
let failed = 0;
function check(name, fn) {
    try { fn(); passed++; console.log('  PASS  ' + name); }
    catch (err) { failed++; console.log('  FAIL  ' + name + '\n        ' + String(err.message).replace(/\n/g, '\n        ')); }
}
/** 'a,b/c|d' for a zone, the form the presets use. */
const zone = (layout, name) => layout[name].map(lane => lane.groups.map(g => g.tabs.join(',')).join('/')).join('|');
const all = layout => D.groups(layout).flatMap(entry => entry.group.tabs).sort();
const VIEWS = [...D.VIEWS].sort();

check('every preset places every panel once and matches itself', () => {
    const seen = new Set();
    for (const id of Object.keys(D.PRESETS)) {
        const layout = D.parse(id);
        assert.deepEqual(all(layout), VIEWS, id);
        assert.equal(D.presetOf(layout), id);
        seen.add(D.signature(layout));
    }
    assert.equal(seen.size, Object.keys(D.PRESETS).length, 'two presets are the same arrangement');
});

check('every panel is described, and one a saved layout does not know gets its home', () => {
    for (const [id, panel] of Object.entries(D.PANELS)) {
        for (const key of ['name', 'title', 'icon', 'home', 'width']) assert.ok(panel[key], `${id}.${key}`);
        assert.ok(D.ZONES.includes(panel.home), id);
        assert.ok(panel.element || panel.onDemand, `${id} has an element or is built later`);
    }
    const old = D.parse('sameko');
    old.bottom[0].groups[0].tabs = old.bottom[0].groups[0].tabs.filter(view => view !== 'stress');
    old.left = [];
    const layout = D.normalize(old);
    assert.equal(zone(layout, 'left'), 'explorer');
    assert.equal(zone(layout, 'bottom'), 'problems,terminal,tests,stress');
});

check('the short form reads tabs, stacks, lanes, widths, closed groups and the shown tab', () => {
    const layout = D.parse({ left: '!explorer', right: 'tests,stress/io@360|!debug', bottom: 'problems,terminal*' });
    assert.equal(zone(layout, 'right'), 'tests,stress/io|debug');
    assert.equal(layout.right[0].size, 360);
    assert.equal(layout.left[0].groups[0].open, false);
    assert.equal(layout.bottom[0].groups[0].active, 'terminal');
    assert.equal(layout.align, 'center');
    assert.equal(layout.collapsed, true);
});

check('a broken saved layout is repaired', () => {
    for (const bad of [null, undefined, 7, 'x', [], {}, { left: 'explorer' }, { left: [null, { groups: null }, { groups: [{ tabs: ['nope'] }] }] }]) {
        assert.deepEqual(all(D.normalize(bad)), VIEWS);
    }
    const layout = D.normalize({
        align: 'diagonal', height: -5, off: ['stress', 'nope'],
        left: [{ size: 1e9, groups: [{ tabs: ['explorer', 'explorer'], active: 'io', grow: NaN }] }],
        right: [{ groups: [{ tabs: ['explorer', 'io'] }] }],
        bottom: [{ groups: [{ tabs: ['problems'] }, { tabs: ['terminal'] }] }]
    });
    assert.equal(layout.align, 'center');
    assert.equal(layout.height, null);
    assert.deepEqual(layout.off, ['stress']);
    assert.equal(zone(layout, 'left'), 'explorer');
    assert.equal(layout.left[0].size, 1200);
    assert.equal(layout.left[0].groups[0].active, 'explorer');
    assert.equal(layout.left[0].groups[0].grow, 1);
    assert.equal(zone(layout, 'bottom'), 'problems,tests,stress|terminal');
    assert.deepEqual(all(layout), VIEWS);
    assert.deepEqual(D.normalize(D.clone(layout)), layout, 'normalizing twice changes nothing');
});

check('settings of older versions keep their arrangement', () => {
    const plain = D.fromLegacy({ showIO: false, showTerm: true, showProblems: false, terminalDocked: true });
    assert.equal(D.presetOf(plain), 'sameko');
    assert.equal(D.find(plain, 'io').group.open, false);
    assert.equal(D.find(plain, 'problems').group.open, true);
    assert.equal(plain.collapsed, true);

    const apart = D.fromLegacy({ showIO: true, showTerm: true, terminalDocked: false, ioWidth: 300, termWidth: 410, problemsHeight: 222 });
    assert.equal(D.presetOf(apart), 'classic');
    assert.equal(D.find(apart, 'io').lane.size, 300);
    assert.equal(D.find(apart, 'terminal').lane.size, 410);
    assert.equal(D.find(apart, 'problems').group.open, false);
    assert.equal(apart.height, 222);

    const docked = D.fromLegacy({ ioDocked: true, terminalDocked: false, showTerm: false });
    assert.equal(zone(docked, 'bottom'), 'problems,io,tests,stress');
    assert.equal(D.find(docked, 'terminal').group.open, false);
    assert.deepEqual(all(D.fromLegacy(undefined)), VIEWS);
});

check('a panel joins tabs, reorders them, stacks, and gets a lane of its own', () => {
    const layout = D.parse('sameko');
    const bottom = () => layout.bottom[0].groups[0];
    assert.equal(D.move(layout, 'io', { group: bottom(), index: 1 }), true);
    assert.equal(zone(layout, 'bottom'), 'problems,io,terminal,tests,stress');
    assert.equal(zone(layout, 'right'), 'debug');
    assert.equal(bottom().active, 'io');

    assert.equal(D.move(layout, 'problems', { group: bottom(), index: 3 }), true);
    assert.equal(zone(layout, 'bottom'), 'io,terminal,problems,tests,stress');

    assert.equal(D.move(layout, 'tests', { stack: D.find(layout, 'explorer').group, after: true }), true);
    assert.equal(zone(layout, 'left'), 'explorer/tests');
    assert.equal(D.move(layout, 'stress', { zone: 'right', index: 0 }), true);
    assert.equal(zone(layout, 'right'), 'stress|debug');
    assert.equal(D.move(layout, 'terminal', { stack: bottom(), after: false }), true);
    assert.equal(zone(layout, 'bottom'), 'terminal|io,problems');
    assert.deepEqual(all(layout), VIEWS);
});

check('a move that changes nothing is refused and leaves the layout alone', () => {
    const layout = D.parse('classic');
    const before = JSON.stringify(layout);
    const io = D.find(layout, 'io').group;
    assert.equal(D.move(layout, 'io', { group: io, index: 0 }), false);
    assert.equal(JSON.stringify(layout), before);
    assert.equal(D.move(layout, 'io', { zone: 'right', index: 0 }), false);
    assert.equal(D.move(layout, 'io', { stack: D.find(layout, 'io').group, after: true }), false);
    assert.equal(D.move(layout, 'io', { zone: 'top' }), false);
    assert.equal(D.move(layout, 'io', { group: {} }), false);
    assert.equal(D.move(layout, 'nope', { zone: 'left' }), false);
    assert.equal(JSON.stringify(layout), before);
});

check('the shown tab passes to a neighbour when it leaves', () => {
    const layout = D.parse('vscode');
    const group = D.find(layout, 'terminal').group;
    assert.equal(group.active, 'terminal');
    D.move(layout, 'terminal', { zone: 'right' });
    assert.equal(group.active, 'tests');
});

check('a panel with its own column keeps that width when the column moves', () => {
    const layout = D.parse('classic');
    D.find(layout, 'terminal').lane.size = 432;
    D.move(layout, 'terminal', { zone: 'left', index: 0 });
    assert.equal(zone(layout, 'left'), 'terminal|explorer');
    assert.equal(layout.left[0].size, 432);
});

check('moving to a zone by menu joins the bottom tabs or stacks in a side column', () => {
    const layout = D.parse('sameko');
    assert.equal(D.moveToZone(layout, 'io', 'bottom'), true);
    assert.equal(zone(layout, 'bottom'), 'problems,terminal,tests,stress,io');
    assert.equal(D.moveToZone(layout, 'terminal', 'left'), true);
    assert.equal(zone(layout, 'left'), 'explorer/terminal');
    assert.equal(D.moveToZone(layout, 'terminal', 'left'), false);
    for (const view of D.VIEWS) D.moveToZone(layout, view, 'right');
    assert.equal(layout.bottom.length + layout.left.length, 0);
    assert.equal(D.moveToZone(layout, 'problems', 'bottom'), true);
    assert.equal(zone(layout, 'bottom'), 'problems');
    assert.deepEqual(all(D.normalize(D.clone(layout))), VIEWS);
});

check('random moves never lose or duplicate a panel', () => {
    let seed = 12345;
    const rnd = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
    const layout = D.parse('clion');
    for (let i = 0; i < 3000; i++) {
        const view = D.VIEWS[rnd(D.VIEWS.length)];
        const list = D.groups(layout);
        const group = list[rnd(list.length)].group;
        const target = [{ group, index: rnd(group.tabs.length + 1) }, { stack: group, after: !!rnd(2) },
            { zone: D.ZONES[rnd(3)], index: rnd(2) }][rnd(3)];
        D.move(layout, view, target);
        assert.deepEqual(all(layout), VIEWS);
        assert.ok(layout.bottom.every(lane => lane.groups.length === 1), 'a bottom lane holds one group');
        assert.ok(D.groups(layout).every(entry => entry.group.tabs.includes(entry.group.active)));
    }
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
