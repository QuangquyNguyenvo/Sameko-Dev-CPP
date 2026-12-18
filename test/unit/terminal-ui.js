#!/usr/bin/env node
'use strict';

/*
 * The TERMINAL panel's page switching and its contents, tested in plain Node.
 *
 * src/features/terminal/shell-terminal.js only talks to the DOM, to
 * window.TerminalManager and to window.electronAPI, so this suite gives it a
 * small fake DOM and fakes for those two, then drives the real module through
 * vm (the same trick test/unit/editor-batch.js uses for main-process code).
 * No Electron and no display needed.
 *
 *   node test/unit/terminal-ui.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

let passed = 0;
let failed = 0;
function check(name, fn) {
    return Promise.resolve()
        .then(fn)
        .then(() => { passed++; console.log('  PASS  ' + name); })
        .catch(err => {
            failed++;
            console.log('  FAIL  ' + name + '\n        ' + String(err && err.message).replace(/\n/g, '\n        '));
        });
}

// ------------------------------------------------------------------ fake DOM

class ClassList {
    constructor() { this.set = new Set(); }
    add(...names) { for (const n of names) this.set.add(n); }
    remove(...names) { for (const n of names) this.set.delete(n); }
    contains(name) { return this.set.has(name); }
    toggle(name, force) {
        const on = force === undefined ? !this.set.has(name) : !!force;
        if (on) this.set.add(name); else this.set.delete(name);
        return on;
    }
    toString() { return [...this.set].join(' '); }
}

const matches = (el, selector) => {
    if (selector.startsWith('.')) return el.classList.contains(selector.slice(1));
    return el.tagName === selector.toUpperCase();
};

class Element {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.children = [];
        this.parentNode = null;
        this.classList = new ClassList();
        this.dataset = {};
        this.style = {};
        this._listeners = new Map();
        this._text = '';
        this.title = '';
        this.type = '';
        this.clientWidth = 800;
        this.clientHeight = 400;
    }
    // As in a page: setting it drops the children, reading it sums them.
    get textContent() {
        return this._text + this.children.map(child => child.textContent).join('');
    }
    set textContent(value) {
        this._text = String(value);
        for (const child of this.children) child.parentNode = null;
        this.children = [];
    }
    get className() { return this.classList.toString(); }
    set className(value) {
        this.classList.set = new Set(String(value).split(/\s+/).filter(Boolean));
    }
    get id() { return this._id || ''; }
    set id(value) { this._id = value; }
    appendChild(child) {
        child.parentNode = this;
        this.children.push(child);
        return child;
    }
    append(...children) { for (const c of children) this.appendChild(c); }
    insertBefore(child, before) {
        child.parentNode = this;
        const at = before ? this.children.indexOf(before) : -1;
        if (at < 0) this.children.push(child);
        else this.children.splice(at, 0, child);
        return child;
    }
    remove() {
        if (!this.parentNode) return;
        const at = this.parentNode.children.indexOf(this);
        if (at >= 0) this.parentNode.children.splice(at, 1);
        this.parentNode = null;
    }
    addEventListener(type, handler) {
        const list = this._listeners.get(type) || [];
        list.push(handler);
        this._listeners.set(type, list);
    }
    /** Fire a handler the way the browser would, with a minimal event object. */
    emit(type, target = this) {
        // A disabled control takes no clicks, as in a page.
        if (this.disabled) return { type, target, defaultPrevented: false, stopped: false };
        const event = {
            type, target,
            preventDefault() { event.defaultPrevented = true; },
            stopPropagation() { event.stopped = true; }
        };
        let node = target;
        while (node) {
            for (const handler of node._listeners.get(type) || []) handler(event);
            if (event.stopped) return event;
            node = node.parentNode;
        }
        return event;
    }
    closest(selector) {
        let node = this;
        while (node) {
            if (matches(node, selector)) return node;
            node = node.parentNode;
        }
        return null;
    }
    querySelectorAll(selector) {
        const found = [];
        const walk = node => {
            for (const child of node.children) {
                if (matches(child, selector)) found.push(child);
                walk(child);
            }
        };
        walk(this);
        return found;
    }
    contains(other) {
        let node = other;
        while (node) {
            if (node === this) return true;
            node = node.parentNode;
        }
        return false;
    }
}

/** The markup of src/index.html's TERMINAL panel, as the module finds it. */
function buildPanel() {
    const byId = new Map();
    const el = (tag, id, className) => {
        const node = new Element(tag);
        if (id) { node.id = id; byId.set(id, node); }
        if (className) node.className = className;
        return node;
    };
    const section = el('div', 'terminal-section', 'terminal-section');
    const head = el('div', null, 'panel-head');
    head.appendChild(el('button', 'clear-term', 'clear-btn'));
    section.appendChild(head);

    const tabs = el('div', 'terminal-tabs', 'terminal-tabs');
    const outputTab = el('button', null, 'terminal-tab active');
    outputTab.dataset.page = 'output';
    outputTab.appendChild(el('span', null, 'terminal-tab-label'));
    tabs.appendChild(outputTab);
    const add = el('button', 'btn-new-shell', 'terminal-tab-add');
    const clear = el('button', 'btn-terminal-clear', 'terminal-tab-clear');
    tabs.appendChild(add);
    tabs.appendChild(clear);
    section.appendChild(tabs);

    const pages = el('div', 'terminal-pages', 'terminal-pages');
    const outputPage = el('div', 'terminal-view', 'terminal-view terminal-page');
    outputPage.appendChild(el('div', 'terminal', 'terminal-body'));
    pages.appendChild(outputPage);
    section.appendChild(pages);

    return { byId, section, tabs, pages, outputPage, outputTab, add, clear };
}

// ------------------------------------------------------------- the test rig

function makeRig({ shellCreate } = {}) {
    const panel = buildPanel();
    const document = {
        readyState: 'complete',
        documentElement: new Element('html'),
        getElementById: id => panel.byId.get(id) || null,
        createElement: tag => {
            const node = new Element(tag);
            if (String(tag).toLowerCase() === 'canvas') {
                node.getContext = () => ({ fillStyle: '' });   // cssColorToRgba only reads it back
            }
            return node;
        },
        addEventListener: () => { }
    };

    const api = {
        created: [], writes: [], resizes: [], kills: [],
        dataHandler: null, exitHandler: null,
        shellCreate: shellCreate || (async request => {
            const id = 'shell-' + (api.created.length + 1);
            api.created.push({ id, request });
            return { ok: true, id, shell: '/bin/bash', cwd: '/tmp', cols: 80, rows: 24 };
        }),
        shellWrite: (id, data) => api.writes.push({ id, data }),
        shellResize: (id, cols, rows) => api.resizes.push({ id, cols, rows }),
        shellKill: id => { api.kills.push(id); return Promise.resolve({ ok: true }); },
        onShellData: cb => { api.dataHandler = cb; return () => { }; },
        onShellExit: cb => { api.exitHandler = cb; return () => { }; }
    };

    const terms = [];
    const TerminalManager = {
        outputClears: 0,
        messages: [],
        ensureXterm: () => Promise.resolve(),
        clear() { this.outputClears++; },
        fit() { },
        writeMessage: msg => TerminalManager.messages.push(msg),
        createInteractiveTerminal(container, opts) {
            const term = {
                container, options: Object.assign({ fontSize: 13 }, opts && opts.theme ? { theme: opts.theme } : {}),
                cols: 80, rows: 24, writes: [], clears: 0, focused: 0, disposed: false,
                _dataHandler: null, _screen: [],
                buffer: {
                    active: {
                        get length() { return term._screen.length; },
                        getLine: i => ({ translateToString: () => term._screen[i] ?? '' })
                    }
                },
                write(data) { this.writes.push(data); },
                writeln(line) { this.writes.push(line + '\r\n'); },
                clear() { this.clears++; },
                focus() { this.focused++; },
                getSelection: () => '',
                onData(handler) { this._dataHandler = handler; }
            };
            terms.push(term);
            return { term, fit: () => { }, dispose: () => { term.disposed = true; } };
        }
    };

    const dockCalls = [];
    const sandbox = {
        document,
        getComputedStyle: () => ({ getPropertyValue: () => '' }),
        requestAnimationFrame: fn => setTimeout(fn, 0),
        navigator: { clipboard: { readText: async () => '', writeText: async () => { } } },
        App: {
            ready: true,
            settings: { execution: { panelFontSize: 13 }, terminal: {} },
            tabs: [], activeTabId: null
        },
        console,
        setTimeout, clearTimeout, setInterval, clearInterval
    };
    // In a page `window` *is* the global object, and shell-terminal.js reaches
    // these both bare (`Dock.show(...)`) and through `window.`.
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    sandbox.TerminalManager = TerminalManager;
    sandbox.electronAPI = api;
    sandbox.Dock = { show: view => dockCalls.push(view) };
    sandbox.FileExplorer = { currentFolder: '/workspace' };
    sandbox.addEventListener = () => { };

    const source = fs.readFileSync(
        path.join(__dirname, '..', '..', 'src', 'features', 'terminal', 'shell-terminal.js'), 'utf8');
    vm.runInNewContext(source, sandbox, { filename: 'shell-terminal.js' });

    return {
        panel, api, terms, dockCalls, sandbox,
        TerminalManager,
        ShellTerminal: sandbox.window.ShellTerminal,
        App: sandbox.App,
        flush: () => new Promise(r => setTimeout(r, 5))
    };
}

// --------------------------------------------------------------------- tests

(async () => {

    await check('the OUTPUT page is the one shown at startup', async () => {
        const rig = makeRig();
        assert.ok(rig.ShellTerminal, 'window.ShellTerminal is exposed');
        assert.equal(rig.ShellTerminal.activeId, 'output');
        assert.equal(rig.ShellTerminal.sessionCount, 0);
        assert.ok(!rig.panel.outputPage.classList.contains('page-off'), 'OUTPUT is visible');
    });

    await check('New Terminal opens a shell page and brings it to the front', async () => {
        const rig = makeRig();
        await rig.ShellTerminal.newTerminal();
        await rig.flush();
        assert.equal(rig.ShellTerminal.sessionCount, 1, 'one session');
        assert.equal(rig.ShellTerminal.activeId, 'shell-1', 'the shell page is in front');
        assert.ok(rig.panel.outputPage.classList.contains('page-off'), 'OUTPUT is hidden');
        assert.equal(rig.panel.pages.children.length, 2, 'a shell page was added');
        const tab = rig.panel.tabs.querySelectorAll('.terminal-tab')[1];
        assert.ok(tab, 'a tab was added');
        assert.ok(tab.classList.contains('active'), 'its tab is active');
        assert.match(tab.textContent, /Shell/, 'the tab is labelled');
    });

    await check('keystrokes reach the right session and nobody else', async () => {
        const rig = makeRig();
        await rig.ShellTerminal.newTerminal();
        await rig.ShellTerminal.newTerminal();
        await rig.flush();
        const [first, second] = rig.terms;
        first._dataHandler('echo ONE\r');
        second._dataHandler('echo TWO\r');
        assert.deepEqual(rig.api.writes, [
            { id: 'shell-1', data: 'echo ONE\r' },
            { id: 'shell-2', data: 'echo TWO\r' }
        ]);
    });

    await check('pty output lands only in the tab it belongs to', async () => {
        const rig = makeRig();
        await rig.ShellTerminal.newTerminal();
        await rig.ShellTerminal.newTerminal();
        await rig.flush();
        rig.api.dataHandler({ id: 'shell-2', data: 'SECOND_ONLY' });
        assert.ok(rig.terms[1].writes.some(w => String(w).includes('SECOND_ONLY')), 'the owner received it');
        assert.ok(!rig.terms[0].writes.some(w => String(w).includes('SECOND_ONLY')), 'the other tab did not');
    });

    await check('showOutput() puts OUTPUT back without opening the panel', async () => {
        const rig = makeRig();
        await rig.ShellTerminal.newTerminal();
        await rig.flush();
        rig.dockCalls.length = 0;
        rig.ShellTerminal.showOutput();
        await rig.flush();
        assert.equal(rig.ShellTerminal.activeId, 'output');
        assert.ok(!rig.panel.outputPage.classList.contains('page-off'), 'OUTPUT is visible again');
        assert.deepEqual(rig.dockCalls, [], 'the panel was not forced open');
    });

    await check('Clear on the OUTPUT page clears the log and never touches a shell', async () => {
        const rig = makeRig();
        await rig.ShellTerminal.newTerminal();
        await rig.flush();
        rig.ShellTerminal.showOutput();
        await rig.flush();
        rig.ShellTerminal.clearActive();
        assert.equal(rig.TerminalManager.outputClears, 1, 'the OUTPUT log was cleared');
        assert.equal(rig.terms[0].clears, 0, 'the shell tab was left alone');
        assert.deepEqual(rig.api.writes, [], 'nothing was sent to the shell');
    });

    await check('a shell tab has no Clear: the buttons go dead and nothing is wiped', async () => {
        const rig = makeRig();
        await rig.ShellTerminal.newTerminal();
        await rig.flush();
        assert.equal(rig.panel.byId.get('clear-term').disabled, true, 'the panel Clear is disabled');
        assert.equal(rig.panel.byId.get('btn-terminal-clear').disabled, true, 'the tab strip Clear is disabled');
        rig.ShellTerminal.clearActive();
        assert.equal(rig.TerminalManager.outputClears, 0, 'the OUTPUT log was not cleared');
        assert.equal(rig.terms[0].clears, 0, 'the shell screen was left alone');
        assert.deepEqual(rig.api.writes, [], 'nothing was sent to the shell');
        rig.ShellTerminal.showOutput();
        await rig.flush();
        assert.equal(rig.panel.byId.get('clear-term').disabled, false, 'the panel Clear is back on OUTPUT');
        assert.equal(rig.panel.byId.get('btn-terminal-clear').disabled, false, 'so is the tab strip Clear');
    });

    await check('a run brings OUTPUT forward even while a shell tab is in front', async () => {
        const rig = makeRig();
        await rig.ShellTerminal.newTerminal();
        await rig.flush();
        assert.equal(rig.ShellTerminal.activeId, 'shell-1');
        // This is what build.js calls before a run.
        rig.ShellTerminal.showOutput();
        await rig.flush();
        assert.equal(rig.ShellTerminal.activeId, 'output');
    });

    await check('closing a shell tab kills its pty and lands on OUTPUT', async () => {
        const rig = makeRig();
        await rig.ShellTerminal.newTerminal();
        await rig.flush();
        rig.ShellTerminal.closeSession('shell-1');
        await rig.flush();
        assert.deepEqual(rig.api.kills, ['shell-1'], 'the pty was killed');
        assert.equal(rig.ShellTerminal.sessionCount, 0, 'the session is gone');
        assert.equal(rig.ShellTerminal.activeId, 'output', 'OUTPUT is in front');
        assert.ok(rig.terms[0].disposed, 'its terminal was disposed');
        assert.equal(rig.panel.pages.children.length, 1, 'its page was removed');
    });

    await check('a session that exits is marked as ended and says so', async () => {
        const rig = makeRig();
        await rig.ShellTerminal.newTerminal();
        await rig.flush();
        rig.api.exitHandler({ id: 'shell-1', exitCode: 3, signal: 0 });
        const tab = rig.panel.tabs.querySelectorAll('.terminal-tab')[1];
        assert.ok(tab.classList.contains('ended'), 'the tab shows it ended');
        assert.ok(rig.terms[0].writes.some(w => String(w).includes('exited with code 3')),
            'the terminal explains why');
    });

    await check('the tab strip switches pages and its x closes a shell', async () => {
        const rig = makeRig();
        await rig.ShellTerminal.newTerminal();
        await rig.flush();
        const shellTab = rig.panel.tabs.querySelectorAll('.terminal-tab')[1];
        rig.panel.outputTab.emit('click', rig.panel.outputTab);
        await rig.flush();
        assert.equal(rig.ShellTerminal.activeId, 'output', 'the OUTPUT tab switches back');
        shellTab.emit('click', shellTab);
        await rig.flush();
        assert.equal(rig.ShellTerminal.activeId, 'shell-1', 'the shell tab switches to it');

        const close = shellTab.children[1];
        assert.match(close.title, /Close/i, 'the close button says what it does');
        close.emit('click', close);
        await rig.flush();
        assert.equal(rig.ShellTerminal.sessionCount, 0, 'the x closed the shell');
        assert.equal(rig.ShellTerminal.activeId, 'output');
    });

    await check('the + button opens another terminal and Clear leaves it alone', async () => {
        const rig = makeRig();
        rig.panel.add.emit('click', rig.panel.add);
        await rig.flush();
        assert.equal(rig.ShellTerminal.sessionCount, 1);
        rig.ShellTerminal.showOutput();
        await rig.flush();
        rig.panel.clear.emit('click', rig.panel.clear);
        await rig.flush();
        assert.equal(rig.TerminalManager.outputClears, 1, 'Clear wiped the OUTPUT log');
        assert.equal(rig.ShellTerminal.sessionCount, 1, 'and did not close the terminal');
    });

    await check('a failed pty start reports it and adds no tab', async () => {
        const rig = makeRig({ shellCreate: async () => ({ ok: false, error: 'no shell here' }) });
        await rig.ShellTerminal.newTerminal();
        await rig.flush();
        assert.equal(rig.ShellTerminal.sessionCount, 0, 'no session');
        assert.equal(rig.panel.pages.children.length, 1, 'no page was added');
        assert.ok(rig.TerminalManager.messages.some(m => String(m).includes('no shell here')),
            'the reason is reported');
    });

    await check('a resize is sent to the pty with the terminal size', async () => {
        const rig = makeRig();
        await rig.ShellTerminal.newTerminal();
        await rig.flush();
        rig.terms[0].cols = 132;
        rig.terms[0].rows = 43;
        rig.ShellTerminal.fitActive();
        await rig.flush();
        // The tab also announces its size as soon as it is shown, so judge the last one.
        assert.deepEqual(rig.api.resizes[rig.api.resizes.length - 1], { id: 'shell-1', cols: 132, rows: 43 });
    });

    await check('the pty is told its size when a shell page is shown', async () => {
        const rig = makeRig();
        await rig.ShellTerminal.newTerminal();
        await rig.flush();
        rig.api.resizes.length = 0;
        rig.ShellTerminal.showOutput();
        await rig.flush();
        rig.ShellTerminal.activate('shell-1');
        await rig.flush();
        assert.equal(rig.api.resizes.length, 1, 'the shell was resized to what is on screen');
        assert.equal(rig.api.resizes[0].id, 'shell-1');
    });

    await check('font size and theme reach every live shell', async () => {
        const rig = makeRig();
        await rig.ShellTerminal.newTerminal();
        await rig.ShellTerminal.newTerminal();
        await rig.flush();
        rig.ShellTerminal.setFontSize(17);
        for (const term of rig.terms) assert.equal(term.options.fontSize, 17);
        rig.ShellTerminal.applyTheme();
        for (const term of rig.terms) assert.ok(term.options.theme, 'a theme was applied');
        assert.ok(rig.terms[0].options.theme.background, 'with a background colour');
    });

    await check('getLines() reads the screen of the tab asked for', async () => {
        const rig = makeRig();
        await rig.ShellTerminal.newTerminal();
        await rig.ShellTerminal.newTerminal();
        await rig.flush();
        rig.terms[0]._screen = ['$ echo one', 'one'];
        rig.terms[1]._screen = ['$ echo two', 'two'];
        // The module lives in its own vm realm, so spread the arrays back into
        // this one before comparing: deepStrictEqual rejects another realm's Array.
        const texts = id => [...rig.ShellTerminal.getLines(id)].map(l => l.text);
        assert.deepEqual(texts('shell-1'), ['$ echo one', 'one']);
        assert.deepEqual(texts('shell-2'), ['$ echo two', 'two']);
        assert.deepEqual(texts(), ['$ echo two', 'two'], 'no id means the tab in front');
        assert.deepEqual([...rig.ShellTerminal.getLines('shell-999')], [], 'an unknown tab reads empty');
    });

    await check('a stale working directory falls back to the open folder', async () => {
        const rig = makeRig();
        rig.App.tabs = [{ id: 't1', path: '/projects/contest/a.cpp' }];
        rig.App.activeTabId = 't1';
        await rig.ShellTerminal.newTerminal();
        await rig.flush();
        assert.equal(rig.api.created[0].request.cwd, '/projects/contest', "the file's folder");

        rig.App.tabs = [];
        rig.App.settings.terminal.cwdMode = 'home';
        await rig.ShellTerminal.newTerminal();
        await rig.flush();
        assert.equal(rig.api.created[1].request.cwd, '', 'home is left to the main process');
    });

    console.log(passed + ' passed, ' + failed + ' failed');
    process.exitCode = failed ? 1 : 0;
})();
