#!/usr/bin/env node
'use strict';

/*
 * The keyboard profiles (src/renderer/keymaps.js): complete, without clashes, written the way the
 * key handler builds a combo.
 *   node test/unit/keymaps.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const K = require('../../src/renderer/keymaps.js');

const APP = path.join(__dirname, '..', '..', 'src', 'renderer', 'app');
let passed = 0;
let failed = 0;
function check(name, fn) {
    try { fn(); passed++; console.log('  PASS  ' + name); }
    catch (err) { failed++; console.log('  FAIL  ' + name + '\n        ' + String(err.message).replace(/\n/g, '\n        ')); }
}
const actions = Object.keys(K.DEFAULT);
const ids = [...Object.keys(K.PROFILES), 'vim'];

check('every action has a handler, a label and one group', () => {
    const handlers = fs.readFileSync(path.join(APP, 'shortcuts.js'), 'utf8');
    const labels = fs.readFileSync(path.join(APP, 'keybindings.js'), 'utf8');
    for (const action of actions) {
        assert.match(handlers, new RegExp(`'${action}': `), `handler of ${action}`);
        assert.match(labels, new RegExp(`^    ${action}: '`, 'm'), `label of ${action}`);
    }
    assert.deepEqual(Object.values(K.GROUPS).flat().sort(), [...actions].sort());
});

check('profiles only name known actions, and no two of them share a key', () => {
    for (const id of ids) {
        const own = id === 'vim' ? K.VIM : K.PROFILES[id].keys;
        assert.deepEqual(Object.keys(own).filter(action => !actions.includes(action)), [], id);
        assert.deepEqual(Object.entries(own).filter(([action, combo]) => K.DEFAULT[action] === combo), [], `${id} repeats a default`);
        assert.deepEqual(K.conflicts(K.keysOf(id)), [], id);
    }
});

check('keys are written as the key handler builds them', () => {
    const combo = /^(Ctrl\+)?(Shift\+)?(Alt\+)?([A-Z0-9]|F\d{1,2}|Up|Down|Left|Right|Tab|PageUp|PageDown|Enter|Insert|[,./\\`=>-])$/;
    for (const id of ids) {
        for (const [action, keys] of Object.entries(K.keysOf(id))) {
            if (!keys) continue;
            for (const part of keys.split(' ')) assert.match(part, combo, `${id}.${action}: ${keys}`);
            // A bare letter or digit would be typed, not caught. F keys need no modifier.
            assert.ok(/Ctrl|Alt|F\d/.test(keys), `${id}.${action}: ${keys}`);
            assert.ok(!keys.includes(' ') || keys.startsWith('Ctrl+K '), `${id}.${action}: only Ctrl+K starts a chord`);
        }
    }
});

check('running, stopping and stepping have a key in every profile', () => {
    for (const id of ids) {
        const keys = K.keysOf(id);
        for (const action of ['compile', 'buildRun', 'stop', 'debugStart', 'debugStepOver', 'debugStepInto', 'debugStepOut', 'save', 'closeTab']) {
            assert.ok(keys[action], `${id}.${action}`);
        }
    }
});

check('a debug key may also be an ordinary one, two ordinary ones may not', () => {
    assert.deepEqual(K.conflicts({ run: 'F10', debugStepOver: 'F10' }), []);
    assert.deepEqual(K.conflicts({ run: 'F10', compile: 'F10', save: '' , saveAs: '' }), [['F10', ['run', 'compile']]]);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
