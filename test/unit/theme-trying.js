'use strict';

// Trying themes on, Undo, and tidying up afterwards (theme-marketplace.js), in every state they can get
// into: from the start, each thing a person can do is done in each state, until nothing new turns up.
// So the rules below hold for any order of presses, however long, with these five themes and one thing
// done at a time. The rules are written down here once more, in the simplest way, as a second opinion.

const assert = require('assert');

const START = Date.now();
let now = START;
Date.now = () => now;

// ---------------------------------------------------------------- just enough of the app
const BUILTIN = ['dark', 'light'];
const COMMUNITY = ['community--a', 'community--b'];
const ALL = [...BUILTIN, 'mine', ...COMMUNITY];
const world = { edited: new Set(), cannotSave: false };
const element = () => ({ style: {}, classList: { add() { }, remove() { } }, hidden: false, scrollTop: 0, focus() { }, setAttribute() { }, querySelector: element });
const elements = {};
Object.assign(globalThis, {
    window: globalThis,
    document: { getElementById: id => (elements[id] ||= element()), querySelector: () => null, querySelectorAll: () => [], activeElement: null },
    I18n: { t: text => text },
    App: { settings: { appearance: { theme: 'dark' } } },
    applyTheme: id => { ThemeManager.activeThemeId = id; },
    populateThemeDropdowns() { },
    saveSettings: async () => ({ success: !world.cannotSave }),
    ThemeManager: {
        themes: new Map(), builtinThemeIds: BUILTIN, activeThemeId: 'dark', backgroundOverrides: {},
        getThemeList: () => [...ThemeManager.themes.keys()].map(id => ({ id })),
        async deleteTheme(id) { return { success: ThemeManager.themes.delete(id) }; },
    },
});
require('../../src/renderer/ui/theme-marketplace.js');
Object.assign(ThemeMarketplace, { showPage: async () => { }, _notify() { }, _say() { }, _confirm: async () => true });

const settle = () => new Promise(resolve => setImmediate(resolve));

/** Everything that decides what happens next, in the app and in the rules. */
function read(rules) {
    const worn = ThemeMarketplace._worn;
    return {
        on: App.settings.appearance.theme, installed: [...ThemeManager.themes.keys()].sort(), edited: [...world.edited].sort(),
        tried: [...ThemeMarketplace._tried.keys()].sort(), isOpen: ThemeMarketplace.isOpen(),
        worn: worn && { themeId: worn.themeId, before: worn.before, isThisVisit: worn.visit === ThemeMarketplace._visit, isOld: now - worn.at > ThemeMarketplace.SETTLED_MS },
        rules: { ...rules, kept: [...rules.kept].sort() },
    };
}

function write(state) {
    now = START;
    world.cannotSave = false;
    world.edited = new Set(state.edited);
    ThemeManager.themes = new Map(ALL.filter(id => state.installed.includes(id)).map(id => [id, { id, name: id }]));
    App.settings.appearance.theme = ThemeManager.activeThemeId = state.on;
    ThemeMarketplace._visit = 1;
    ThemeMarketplace._tried = new Map(state.tried.map(id => [id, takesAway(id)]));
    const { worn } = state;
    ThemeMarketplace._worn = worn && { themeId: worn.themeId, before: worn.before, visit: worn.isThisVisit ? 1 : 0, at: worn.isOld ? now - 2 * ThemeMarketplace.SETTLED_MS : now };
    document.getElementById('marketplace-popup').style.display = state.isOpen ? 'flex' : 'none';
    return { ...state.rules, kept: new Set(state.rules.kept) };
}

/** As theme-store.js does it: a theme that was changed stays. */
const takesAway = id => async () => { if (!world.edited.has(id)) await ThemeManager.deleteTheme(id); };

/** Use on a card; one that is not here is got first (use() in theme-store.js). */
async function use(id) {
    if (!ThemeManager.themes.has(id)) {
        ThemeManager.themes.set(id, { id, name: id });
        ThemeMarketplace.tried(id, takesAway(id));
    }
    await ThemeMarketplace.wear(id);
}

// ---------------------------------------------------------------- what a person can do, and the rules
// on: the theme on. base: where Undo leads, or null. kept: the themes that must never go by themselves.
const RULES = {
    use(rules, id, failed) {
        if (rules.on === id) return;
        const isSettled = rules.base && rules.isReopened && rules.isOld;
        if (rules.base === id && !isSettled) { RULES.undo(rules, null, failed); return; }
        if (failed) return;
        if (isSettled) rules.kept.add(rules.on);
        Object.assign(rules, { base: isSettled ? rules.on : rules.base || rules.on, on: id, isReopened: false, isOld: false });
    },
    undo(rules, _, failed) {
        if (!rules.base || failed) return;
        Object.assign(rules, { on: rules.base, base: null, isReopened: false, isOld: false });
    },
    /** Chosen in Settings: then both that one and the one that was on are the person's. */
    elsewhere(rules, id, failed) {
        if (rules.on === id || failed) return;
        rules.kept.add(rules.on).add(id);
        Object.assign(rules, { on: id, base: null, isReopened: false, isOld: false });
    },
    edit() { },
    remove(rules, id) {
        rules.kept.delete(id);
        if (rules.on === id) Object.assign(rules, { on: 'dark', base: null, isReopened: false, isOld: false });
        else if (rules.base === id) {
            rules.kept.add(rules.on);
            Object.assign(rules, { base: null, isReopened: false, isOld: false });
        }
    },
    open(rules) { if (rules.base) rules.isReopened = true; },
    close() { },
    wait(rules) { if (rules.base) rules.isOld = true; },
};
const DO = {
    use,
    undo: () => ThemeMarketplace.takeOff(),
    elsewhere: id => ThemeMarketplace._selectTheme(id),
    edit: id => { world.edited.add(id); },
    async remove(id) { ThemeMarketplace._deleteTheme(id); world.edited.delete(id); },
    open: () => ThemeMarketplace.openMarketplace(),
    close: () => ThemeMarketplace.closeMarketplace(),
    wait: () => { now += 2 * ThemeMarketplace.SETTLED_MS; },
};

function choices({ installed, on, isOpen, worn }) {
    const list = [];
    const add = (what, id, canFail) => { list.push([what, id, false]); if (canFail) list.push([what, id, true]); };
    for (const id of ALL) {
        const isHere = installed.includes(id);
        if (isOpen && (isHere || COMMUNITY.includes(id))) add('use', id, true);
        if (isHere) add('elsewhere', id, true);
        if (isOpen && isHere && !BUILTIN.includes(id)) add('remove', id);
    }
    if (isOpen && worn) add('undo', null, true);   // the button is hidden otherwise
    add(isOpen ? 'close' : 'open');
    if (COMMUNITY.includes(on)) add('edit', on);
    add('wait');
    return list;
}

function hold(what, failed) {
    return (rules) => {
        const { on, installed, edited } = read(rules);
        assert.strictEqual(on, rules.on, 'the theme that is on');
        assert.strictEqual(ThemeManager.activeThemeId, on, 'the window shows the theme that is chosen');
        assert.ok(installed.includes(on), 'the theme that is on is here');
        assert.strictEqual(ThemeMarketplace._worn?.before ?? null, rules.base, 'where Undo leads');
        if (rules.base) assert.ok(installed.includes(rules.base), 'the theme Undo leads to is here');
        const mustStay = [...rules.kept, ...edited];
        assert.deepStrictEqual(mustStay.filter(id => !installed.includes(id)), [], 'gone although the person kept or changed it');
        if (what === 'close' || (what === 'undo' && !failed)) {
            assert.deepStrictEqual(installed.filter(id => id !== on && !mustStay.includes(id)), [], 'left over although it was only tried');
        }
    };
}

(async () => {
    write({ on: 'dark', installed: [...BUILTIN, 'mine'], edited: [], tried: [], worn: null, isOpen: false, rules: { kept: [] } });
    const first = read({ on: 'dark', base: null, kept: new Set([...BUILTIN, 'mine']), isReopened: false, isOld: false });
    const seen = new Map([[JSON.stringify(first), null]]);
    const waiting = [first];
    const broken = new Map();   // rule -> the shortest way to break it
    let steps = 0;
    for (let at = 0; at < waiting.length; at++) {
        const from = waiting[at];
        for (const [what, id, failed] of choices(from)) {
            const rules = write(from);
            world.cannotSave = failed;
            await DO[what](id);
            await settle();
            RULES[what](rules, id, failed);
            steps++;
            const way = { from: JSON.stringify(from), step: [what, id, failed && 'cannot be saved'].filter(Boolean).join(' ') };
            try { hold(what, failed)(rules); } catch (error) {
                const rule = error.message.split('\n')[0];
                if (!broken.has(rule)) broken.set(rule, way);
                continue;   // what follows from a mistake says nothing
            }
            const next = read(rules);
            const key = JSON.stringify(next);
            if (!seen.has(key)) { seen.set(key, way); waiting.push(next); }
        }
    }
    const name = `trying themes keeps every rule in every state (${seen.size} states, ${steps} steps)`;
    if (!broken.size) console.log(`  PASS  ${name}`);
    else {
        console.log(`  FAIL  ${name}`);
        for (const [rule, last] of broken) {
            const way = [];
            for (let step = last; step; step = seen.get(step.from)) way.unshift(step.step);
            console.log(`        ${rule}: ${way.join(' > ')}`);
        }
    }
    // A checker that reaches nothing would pass as well.
    const isWide = seen.size > 500;
    console.log(isWide ? '  PASS  it gets to many states' : `  FAIL  it gets to ${seen.size} states only`);
    const failures = (broken.size ? 1 : 0) + (isWide ? 0 : 1);
    console.log(`\n${2 - failures} passed, ${failures} failed`);
    process.exitCode = failures ? 1 : 0;
})().catch(error => { console.error(error); process.exitCode = 1; });
