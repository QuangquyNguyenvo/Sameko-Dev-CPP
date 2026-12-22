#!/usr/bin/env node
'use strict';

/*
 * Linked lists, trees and tries joined by pointers, drawn in the debugger with the real gdb.
 *   SHOT_DIR=<dir> saves screenshots; SHOT_THEME picks the theme.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchApp, checker } = require('../helpers/app');

const SOURCE = `#include <memory>
#include <string>
using namespace std;
struct Node { int val; Node *next; };
struct Two { int key; Two *prev, *next; };
struct Tree { int val; Tree *left, *right; };
struct Trie { Trie *ch[26] = {}; bool end = false; };
struct Smart { int v; unique_ptr<Smart> next; };
struct List { Node *head; Node *tail; int size; };
Node *reversed(Node *head) {
    Node *prev = nullptr, *cur = head;
    while (cur) {
        Node *next = cur->next;
        cur->next = prev;
        prev = cur;
        cur = next;
    }
    return prev;
}
int main() {
    Node *head = new Node{1, new Node{2, new Node{3, nullptr}}};
    Two *two = new Two{1, nullptr, nullptr};
    two->next = new Two{2, two, nullptr};
    Tree *root = new Tree{8, new Tree{3, nullptr, new Tree{6, nullptr, nullptr}}, new Tree{10, nullptr, nullptr}};
    Trie *trie = new Trie;
    for (string w : {"ab", "ac", "b"}) {
        Trie *x = trie;
        for (char c : w) { if (!x->ch[c - 'a']) x->ch[c - 'a'] = new Trie; x = x->ch[c - 'a']; }
        x->end = true;
    }
    Smart smart{1, unique_ptr<Smart>(new Smart{2, nullptr})};
    List list{head, head->next->next, 3};
    Node *cyc = new Node{7, nullptr}, *none = nullptr;
    cyc->next = cyc;
    Node *chain = nullptr;
    for (int i = 90; i; i--) chain = new Node{i, chain};
    root->right->left = new Tree{9, nullptr, nullptr};
    root->val = 5;
    head = reversed(head);
    return 0;
}
`;

async function main() {
    const t = checker();
    // LLDB sessions do not follow pointers yet (CHANGELOG 1.6.2: Windows and Linux).
    if (process.platform === 'darwin') { console.log('  SKIP  linked structures need gdb'); t.finish(); return; }
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sameko-linked-')));
    const file = path.join(dir, 'link.cpp');
    fs.writeFileSync(file, SOURCE);
    const lineOf = (text) => SOURCE.split('\n').findIndex(l => l.includes(text)) + 1;
    const { page, pageErrors, close } = await launchApp({ settings: { appearance: { theme: process.env.SHOT_THEME || 'kawaii-dark', language: 'en' } } });
    page.setDefaultTimeout(10000);
    const shot = async name => { if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, name + '.png') }); };
    const card = (expr) => page.locator('.dbg-pic').filter({ has: page.locator('.dbg-pic-name', { hasText: new RegExp(`^${expr}$`) }) });
    const button = (expr) => page.locator(`#sdbg-locals .sdbg-picture[data-expr="${expr}"]`);
    const stoppedAt = (line) => page.waitForFunction(l => window.stops.at(-1) === l, line, { timeout: 60000 });
    const breakAt = (line) => page.evaluate(l => { getActiveEditor().setPosition({ lineNumber: l, column: 1 }); Debugger.toggleBreakpointAtCursor(); }, line);
    const step = async (line) => { await page.evaluate(() => Debugger.stepOver()); await stoppedAt(line); };
    /** "1 → 2 → 3 → null": the list as drawn. */
    const listText = (expr) => card(expr).locator('.dbg-pic-list').evaluate(el => [...el.children].map(c => (c.querySelector('.dbg-pic-box') || c).textContent).join(' '));
    const waitList = (expr, text) => page.waitForFunction(([e, want]) => [...document.querySelectorAll('.dbg-pic')].some(c => c.querySelector('.dbg-pic-name').textContent === e
        && [...c.querySelectorAll('.dbg-pic-list > *')].map(x => (x.querySelector('.dbg-pic-box') || x).textContent).join(' ') === want), [expr, text]);
    try {
        await page.evaluate(async (f) => {
            localStorage.setItem('sameko-debug-guide-seen', '1');
            window.stops = [];
            window.electronAPI.onDebugStopped(d => window.stops.push(d.frame?.line));
            await openFileFromPath(f);
        }, file);
        await breakAt(lineOf('root->right->left'));
        await page.evaluate(() => { Debugger.start(); });
        await stoppedAt(lineOf('root->right->left'));

        await t.check('a linked list, a doubly linked one, one that goes round, and a null pointer', async () => {
            for (const [expr, want] of [['head', '1 → 2 → 3 → null'], ['two', '1 ⇄ 2 → null'], ['cyc', '7 → ↺ 7'], ['smart', '1 → 2 → null']]) {
                await button(expr).click();
                await card(expr).locator('.dbg-pic-list').waitFor();
                assert.equal(await listText(expr), want);
            }
            await shot('list');
            await button('none').click();
            await card('none').getByText('nullptr').waitFor();
            for (const expr of ['two', 'cyc', 'none', 'smart']) await button(expr).click();
        });
        await t.check('a list of 90 nodes is read whole, with other pictures open', async () => {
            for (const expr of ['root', 'trie', 'chain']) await button(expr).click();
            await card('chain').locator('.dbg-pic-box').first().waitFor();
            assert.equal(await card('chain').locator('.dbg-pic-box').count(), 90);
            // Enlarged over the window, and back with Escape while the program stays paused.
            const width = () => card('chain').evaluate(el => el.getBoundingClientRect().width);
            const before = await width();
            await card('chain').getByRole('button', { name: 'Enlarge picture' }).click();
            assert.ok(await width() > before * 1.5, 'enlarged');
            assert.equal(await card('chain').locator('.dbg-pic-box').count(), 90);
            assert.ok(await card('chain').evaluate(el => {
                const r = el.getBoundingClientRect();
                return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + 20));
            }), 'nothing covers it');
            await page.keyboard.press('Escape');
            assert.equal(await width(), before);
            for (const expr of ['root', 'trie', 'chain']) await button(expr).click();
        });
        await t.check('a struct that owns a list shows it, with head and tail', async () => {
            await button('list').click();
            await card('list').locator('.dbg-pic-list').waitFor();
            assert.equal(await listText('list'), '1 → 2 → 3 → null');
            assert.match(await card('list').locator('.dbg-pic-names').last().textContent(), /tail/);
            await button('list').click();
        });
        await t.check('a trie by letters, ends of words marked', async () => {
            await button('trie').click();
            await card('trie').locator('.test-graph').waitFor();
            assert.deepEqual((await card('trie').locator('.test-graph-layer .test-graph-weight').allTextContents()).sort(), ['a', 'b', 'b', 'c']);
            assert.equal(await card('trie').locator('.test-graph-layer .test-graph-node.on').count(), 3);
            await shot('trie');
            await button('trie').click();
        });
        await t.check('a binary tree: a lone child leans to its side; the new node and the new value are marked', async () => {
            await button('root').click();
            await card('root').locator('.test-graph').waitFor();
            const at = (label) => card('root').locator('.test-graph-layer .test-graph-node', { has: page.locator(`text:text-is("${label}")`) }).evaluate(el => Number(/translate\(([-\d.]+)/.exec(el.getAttribute('transform'))[1]));
            assert.ok(await at(3) < await at(8) && await at(8) < await at(10), 'left, root, right');
            assert.ok(await at(6) > await at(3), '6 is a right child');
            assert.equal(await card('root').locator('.test-graph-node.ghost').count(), 1);
            await step(lineOf('root->val = 5'));
            await card('root').locator('.test-graph-layer .test-graph-node.changed').waitFor();
            assert.equal(await card('root').locator('.test-graph-layer .test-graph-node.changed text').first().textContent(), '9');
            await shot('binary-tree');
            await step(lineOf('head = reversed'));
            await page.waitForFunction(() => document.querySelector('.test-graph-layer .test-graph-node.changed text')?.textContent === '5');
            await button('root').click();
        });
        await t.check('reversing a list, step by step: the pointers move, the turned arrow is marked, Back replays it', async () => {
            await button('head').click();
            await breakAt(lineOf('cur = next;'));
            await page.evaluate(() => Debugger.continue());
            await stoppedAt(lineOf('cur = next;'));
            await button('prev').click();
            await button('cur').click();
            await waitList('prev', '1 → null');
            await page.evaluate(() => Debugger.continue());
            await waitList('prev', '2 → 1 → null');
            assert.match(await card('prev').locator('.dbg-pic-names').first().textContent(), /prev/);
            await card('prev').locator('.dbg-pic-arrow.changed, .dbg-pic-box.changed').first().waitFor();
            await page.waitForTimeout(500);   // recorded once every card is read
            await shot('reverse');
            await page.locator('[data-act="back"]').click();
            await waitList('prev', '1 → null');
        });
        await page.evaluate(() => Debugger.stop());
        await t.check('no page errors', async () => assert.deepEqual(pageErrors, []));
    } finally {
        await close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
    t.finish();
}

main().catch(err => { console.error(err); process.exit(1); });
