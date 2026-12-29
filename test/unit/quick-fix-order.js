'use strict';

// Quick Fix (Ctrl+.) in Monaco's own code with the patches of scripts/build-monaco.js: every order of up
// to six things that can happen around it is played through. Whatever comes in between, the last press
// gets its answer, and the light bulb ends where the last request for it says.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { patched } = require('../../scripts/build-monaco');

const LONGEST = 6;
const DIR = path.join(__dirname, '..', '..', 'node_modules', 'monaco-editor', 'esm', 'vs', 'editor', 'contrib', 'codeAction', 'browser');

/** Monaco's model; only the question to the language server and the clock are the test's. */
async function load(getCodeActions, setTimeout) {
    const { outputFiles } = await require('esbuild').build({
        entryPoints: [path.join(DIR, 'codeActionModel.js')],
        bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'error',
        plugins: [{
            name: 'test',
            setup(build) {
                build.onResolve({ filter: /\/codeAction\.js$/ }, () => ({ path: 'ask', namespace: 'test' }));
                build.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: 'export const getCodeActions = (...args) => ask(...args);' }));
                build.onLoad({ filter: /[\\/]codeActionModel\.js$/ }, args => ({ contents: patched('codeActionModel', fs.readFileSync(args.path, 'utf8')) }));
                build.onLoad({ filter: /\.css$/ }, () => ({ contents: '' }));
            },
        }],
    });
    const module = { exports: {} };
    new Function('module', 'exports', 'require', 'ask', 'setTimeout', outputFiles[0].text)(module, module.exports, require, getCodeActions, setTimeout);
    return module.exports.CodeActionModel;
}

// A request that failed for the light bulb is nobody's to catch here.
const FAILURE = 'the server fell over';
process.on('unhandledRejection', error => { if (error?.message !== FAILURE) throw error; });

const settle = () => new Promise(resolve => setImmediate(resolve));
const nothing = () => ({ dispose() { } });

(async () => {
    let asked = [];
    let timers = [];
    const ask = (registry, model, selection, trigger) => new Promise((resolve, reject) => asked.push({ trigger, resolve, reject }));
    const CodeActionModel = await load(ask, fn => { timers.push(fn); return timers.length; });

    /** Play one order; the words say what went wrong, or nothing. */
    async function play(order) {
        [asked, timers] = [[], []];
        let isBlank = false;
        const start = { lineNumber: 1, column: 1 };
        const selection = { isEmpty: () => true, getPosition: () => start, getStartPosition: () => ({ ...start }) };
        const text = { uri: 'a.cpp', getLineContent: () => (isBlank ? '' : 'x'), getLineMaxColumn: () => 2 };
        const editor = {
            hasModel: () => true, getModel: () => text, getSelection: () => selection,
            getOption: id => (id === 73 ? { enabled: 'onCode' } : false),
            onDidChangeModel: nothing, onDidChangeModelLanguage: nothing, onDidChangeConfiguration: nothing, onDidChangeCursorPosition: nothing,
        };
        const registry = { has: () => true, all: () => [], onDidChange: nothing };
        const model = new CodeActionModel(editor, registry, { onMarkerChanged: nothing, read: () => [] }, { createKey: () => ({ set() { }, reset() { } }) }, undefined, undefined);
        let press = null;      // the last one: { state, answer }
        let bulb = 'as it was';   // what the last request for the light bulb wants, when it came after the press
        const answer = async (isGood) => {
            const request = asked.shift();
            if (!request) return;
            if (isGood) request.resolve({ validActions: [request.trigger], allActions: [request.trigger], documentation: [], dispose() { } });
            else request.reject(new Error(FAILURE));
            if (press?.trigger === request.trigger) press.isGood = isGood;
            await settle();
        };
        const wait = async () => { for (const fn of timers.splice(0)) fn(); await settle(); };
        const DO = {
            press() {
                const trigger = { type: 1, triggerAction: 'quick fix', filter: {} };
                model.trigger(trigger);
                const { _state: state } = model;
                press = { trigger, state, got: state.actions.then(set => set.validActions.includes(trigger), () => 'failed') };
                bulb = trigger;
            },
            bulb() { isBlank = false; bulb = { type: 2, triggerAction: 'default' }; model.trigger(bulb); },
            blank() { isBlank = true; bulb = null; model.trigger({ type: 2, triggerAction: 'default' }); },
            answer: () => answer(true),
            failure: () => answer(false),
            wait,
        };
        for (const what of order) { await DO[what](); await settle(); }
        while (asked.length) await answer(true);
        await wait();
        const got = press && await press.got;
        if (press && got !== (press.isGood || 'failed')) return 'the last press got no answer';
        if (bulb !== 'as it was' && (model._state.trigger ?? null) !== bulb) return 'the light bulb is not where it was last asked to be';
        model.dispose();
        return '';
    }

    const EVENTS = ['press', 'bulb', 'blank', 'answer', 'failure', 'wait'];
    const broken = new Map();
    let orders = 0;
    for (let length = 1; length <= LONGEST; length++) {
        for (let n = 0; n < EVENTS.length ** length; n++) {
            const order = Array.from({ length }, (_, i) => EVENTS[Math.floor(n / EVENTS.length ** i) % EVENTS.length]);
            if (!order.includes('press')) continue;
            const wrong = await play(order);
            orders++;
            if (wrong && !broken.has(wrong)) broken.set(wrong, order);
        }
        if (broken.size) break;   // the shortest ones say most
    }
    const name = `the last Quick Fix gets its answer in every order (${orders} orders)`;
    console.log(broken.size ? `  FAIL  ${name}` : `  PASS  ${name}`);
    for (const [wrong, order] of broken) console.log(`        ${wrong}: ${order.join(' > ')}`);
    console.log(`\n${broken.size ? 0 : 1} passed, ${broken.size ? 1 : 0} failed`);
    process.exitCode = broken.size ? 1 : 0;
})().catch(error => { console.error(error); process.exitCode = 1; });
