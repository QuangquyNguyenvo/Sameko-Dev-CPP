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
/** Everything in one row of tabs below, I/O and the debugger in closed columns. */
const below = () => D.parse({ left: '!explorer', right: '!io|!debug', bottom: 'problems,terminal*,tests,stress,hours' });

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

check('CodeCheck has a regular bottom tab in every preset and respects a saved move or hide', () => {
    assert.equal(D.PANELS.codeCheck.home, 'bottom');
    assert.ok(!D.PANELS.codeCheck.onDemand);
    for (const id of Object.keys(D.PRESETS)) {
        const layout = D.parse(id);
        assert.equal(D.find(layout, 'codeCheck').group, D.find(layout, 'problems').group, id);
        assert.ok(!layout.off.includes('codeCheck'), id);
    }
    const layout = D.parse('sameko');
    D.moveToZone(layout, 'codeCheck', 'right');
    layout.off.push('codeCheck');
    const restored = D.normalize(D.clone(layout));
    assert.equal(D.find(restored, 'codeCheck').zone, 'right');
    assert.ok(restored.off.includes('codeCheck'));
    assert.deepEqual(all(restored), VIEWS);
});

check('every panel is described, and one a saved layout does not know gets its home', () => {
    for (const [id, panel] of Object.entries(D.PANELS)) {
        for (const key of ['name', 'title', 'icon', 'home', 'width']) assert.ok(panel[key], `${id}.${key}`);
        assert.ok(D.ZONES.includes(panel.home), id);
        assert.ok(panel.element || panel.onDemand, `${id} has an element or is built later`);
    }
    const old = below();
    old.bottom[0].groups[0].tabs = old.bottom[0].groups[0].tabs.filter(view => !['hours', 'codeCheck'].includes(view));
    old.left = [];
    const layout = D.normalize(old);
    assert.equal(zone(layout, 'left'), 'explorer');
    assert.equal(zone(layout, 'bottom'), 'problems,terminal,tests,stress,hours,codeCheck');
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

check('a preset has sizes of its own, apart from those the user drags', () => {
    const layout = D.parse('vscode');
    assert.deepEqual(layout.defaults, { height: 240, widths: { explorer: 300, debug: 300 } });
    assert.equal(layout.height, null);
    assert.deepEqual(layout.widths, {});
    assert.deepEqual(D.normalize(D.clone(layout)), layout);
    assert.deepEqual(D.parse('sameko').defaults, { height: null, widths: {} });
    assert.deepEqual(D.normalize({ defaults: { height: 'x', widths: { explorer: -1, nope: 300, io: 9999 } } }).defaults,
        { height: null, widths: { io: 1200 } });
});

check('what the icon bar lists is part of the layout; older saved ones list everything', () => {
    assert.equal(D.parse('vscode').railItems, 'side');
    assert.equal(D.parse('clion').railItems, 'all');
    const old = D.clone(D.parse('vscode'));
    delete old.railItems;
    delete old.defaults;
    const layout = D.normalize(old);
    assert.equal(layout.railItems, 'all');
    assert.deepEqual(layout.defaults, { height: null, widths: {} });
    assert.equal(D.normalize({ ...old, railItems: 'nope' }).railItems, 'all');
    assert.notEqual(D.signature(layout), D.signature(D.parse('vscode')));
    assert.equal(D.normalize(D.clone(D.parse('vscode'))).railItems, 'side', 'kept when saved');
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
    assert.equal(zone(layout, 'bottom'), 'problems,tests,stress,hours,codeCheck|terminal');
    assert.deepEqual(all(layout), VIEWS);
    assert.deepEqual(D.normalize(D.clone(layout)), layout, 'normalizing twice changes nothing');
});

check('settings of older versions keep their arrangement', () => {
    const plain = D.fromLegacy({ showIO: false, showTerm: true, showProblems: false, terminalDocked: true });
    assert.equal(D.signature(plain), D.signature(below()));
    assert.equal(D.find(plain, 'io').group.open, false);
    assert.equal(D.find(plain, 'problems').group.open, true);
    assert.equal(plain.collapsed, true);

    const apart = D.fromLegacy({ showIO: true, showTerm: true, terminalDocked: false, ioWidth: 300, termWidth: 410, problemsHeight: 222 });
    assert.equal(D.presetOf(apart), 'sameko');
    assert.equal(D.find(apart, 'io').lane.size, 300);
    assert.equal(D.find(apart, 'terminal').lane.size, 410);
    assert.equal(D.find(apart, 'problems').group.open, false);
    assert.equal(apart.height, 222);

    const docked = D.fromLegacy({ ioDocked: true, terminalDocked: false, showTerm: false });
    assert.equal(zone(docked, 'bottom'), 'problems,io,tests,stress,hours,codeCheck');
    assert.equal(D.find(docked, 'terminal').group.open, false);
    assert.equal(D.presetOf(D.fromLegacy({ saved: [] })), D.DEFAULT, 'a new install');
    assert.deepEqual(all(D.fromLegacy(undefined)), VIEWS);
});

check('a panel joins tabs, reorders them, stacks, and gets a lane of its own', () => {
    const layout = below();
    const bottom = () => layout.bottom[0].groups[0];
    assert.equal(D.move(layout, 'io', { group: bottom(), index: 1 }), true);
    assert.equal(zone(layout, 'bottom'), 'problems,io,terminal,tests,stress,hours,codeCheck');
    assert.equal(zone(layout, 'right'), 'debug');
    assert.equal(bottom().active, 'io');

    assert.equal(D.move(layout, 'problems', { group: bottom(), index: 3 }), true);
    assert.equal(zone(layout, 'bottom'), 'io,terminal,problems,tests,stress,hours,codeCheck');

    assert.equal(D.move(layout, 'tests', { stack: D.find(layout, 'explorer').group, after: true }), true);
    assert.equal(zone(layout, 'left'), 'explorer/tests');
    assert.equal(D.move(layout, 'stress', { zone: 'right', index: 0 }), true);
    assert.equal(zone(layout, 'right'), 'stress|debug');
    assert.equal(D.move(layout, 'terminal', { stack: bottom(), after: false }), true);
    assert.equal(zone(layout, 'bottom'), 'terminal|io,problems,hours,codeCheck');
    assert.deepEqual(all(layout), VIEWS);
});

check('a move that changes nothing is refused and leaves the layout alone', () => {
    const layout = D.parse('sameko');
    const before = JSON.stringify(layout);
    const io = D.find(layout, 'io').group;
    assert.equal(D.move(layout, 'problems', { group: D.find(layout, 'problems').group }), false);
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
    const layout = D.parse('sameko');
    D.find(layout, 'terminal').lane.size = 432;
    D.move(layout, 'terminal', { zone: 'left', index: 0 });
    assert.equal(zone(layout, 'left'), 'terminal|explorer');
    assert.equal(layout.left[0].size, 432);
});

check('moving to a zone by menu joins the bottom tabs or stacks in a side column', () => {
    const layout = below();
    assert.equal(D.moveToZone(layout, 'io', 'bottom'), true);
    assert.equal(zone(layout, 'bottom'), 'problems,terminal,tests,stress,hours,codeCheck,io');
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

check('the icon bar is one card only with a single card as tall as it', () => {
    const open = group => group.open;
    const of = (spec, side = 'left') => D.railLane(D.parse({ rail: 'left', ...spec }), side, open);
    assert.ok(of({ left: 'explorer,debug' }));
    assert.ok(of({ left: 'explorer', align: 'right' }), 'the bottom panel is on the other side');
    for (const align of ['left', 'full']) assert.equal(of({ left: 'explorer', align }), null, align);
    assert.equal(of({ left: '!explorer' }), null, 'closed');
    assert.equal(of({ left: 'explorer/tests' }), null, 'two cards');
    assert.ok(of({ left: 'explorer/!tests' }));
    assert.equal(of({ left: 'io' }), null, 'three cards');
    assert.equal(of({ right: 'tests|explorer' }, 'right').groups[0].active, 'explorer', 'the column next to the bar');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
