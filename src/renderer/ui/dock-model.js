/**
 * Dock layout model: where every panel sits. Plain data and pure functions, no DOM, so it runs in
 * Node for tests. panel-layout.js draws it, panel-drag.js and layout-picker.js change it.
 *
 * A layout has three zones (left, right, bottom). A zone is a list of lanes (columns), a lane a
 * stack of groups, a group a set of tabs of which one shows:
 *   { ...OPTIONS, collapsed, height, widths, defaults, off: [view], pinned: [view], left: [lane], right: [lane], bottom: [lane] }
 *   lane  = { size: px | null, grow, groups: [group] }      a bottom lane holds one group
 *   group = { tabs: [view], active: view, open, grow }
 * `off` lists views whose tab is hidden; they keep their place. `pinned` ones have a tab even where they are
 * otherwise opened on demand. `height` and `widths` are what the
 * user dragged; `defaults` holds the sizes the layout starts with until then.
 *
 * Presets are written in a short form, one string per zone:
 *   'a,b' tabs   'a/b' stacked   'a|b' side by side   '!a' starts closed   'b*' shown tab   '@360' lane width
 * `height` and `widths` of a preset are its `defaults`.
 */
const DockModel = (() => {
    /**
     * Every panel, in the order menus list them: the one place to add one (and its element in
     * #dock-parking of index.html, unless it is built later and given to Dock.register).
     *   name, icon    in menus; title: on its tab; hint: the tab's tooltip
     *   home          the zone it gets in a layout saved before it existed; width: of a side column
     *   element       id; head: its own title bar (then it can be a card of its own); toggle: header button
     *   badge, actions   ids of the counter beside its tab and of its buttons in the card's head
     *                 (with a `head`, they live there and move to the card's head while it has tabs)
     *   withoutFile   also there with no file open
     *   selfOpening   its own code decides whether it shows at startup
     *   onDemand      its tab exists only while something opened it
     */
    const PANELS = {
        explorer: { name: 'Explorer', title: 'Explorer', icon: 'folder-simple-duo', home: 'left', width: 240, element: 'explorer-sidebar', head: '.explorer-header', toggle: 'btn-toggle-explorer', withoutFile: true, selfOpening: true },
        io: { name: 'Input/Output', title: 'I/O', icon: 'notepad-duo', home: 'right', width: 260, element: 'io-section', head: '.io-panel > .panel-head', toggle: 'btn-toggle-io' },
        terminal: { name: 'Terminal', title: 'TERMINAL', icon: 'terminal-window-duo', home: 'bottom', width: 340, element: 'terminal-section', head: '.panel-head', toggle: 'btn-toggle-term', actions: ['clear-term'] },
        problems: { name: 'Problems', title: 'PROBLEMS', icon: 'warning-circle-duo', home: 'bottom', width: 320, element: 'problems-list', toggle: 'btn-toggle-problems', badge: 'problem-count' },
        tests: { name: 'Tests', title: 'TESTS', icon: 'list-checks-duo', home: 'bottom', width: 360, element: 'tests-results-list', badge: 'test-results-count', actions: ['btn-test-graph', 'checker-pick', 'btn-run-all-tests', 'oj-submit-group'] },
        stress: { name: 'Stress', title: 'STRESS', icon: 'lightning-duo', home: 'bottom', width: 360, element: 'stress-body', actions: ['btn-stress-run'], hint: 'Stress test: compare your solution with a brute force on random tests' },
        hours: { name: 'Time in IDE', title: 'HOURS', icon: 'timer-duo', home: 'bottom', width: 320, element: 'ide-hours-body', hint: 'Total time spent in the IDE' },
        debug: { name: 'Debugger', title: 'DEBUG', icon: 'bug-beetle-duo', home: 'right', width: 344, head: '.sdbg-head-bar', actions: ['sdbg-status', 'sdbg-help'], onDemand: true },
        codeCheck: { name: 'CodeCheck', title: 'CODECHECK', icon: 'check-circle', home: 'bottom', width: 390, element: 'code-check-panel', badge: 'code-check-count', actions: ['code-check-run', 'code-check-config'] }
    };
    const VIEWS = Object.keys(PANELS);
    const ZONES = ['left', 'right', 'bottom'];
    const OPTIONS = {
        align: ['center', 'left', 'right', 'full'],   // how wide the bottom zone is
        tabs: ['header', 'editor'],                   // where the file tabs are
        rail: ['off', 'left', 'right', 'both'],       // the strip of panel icons; 'both': the right panels have their own
        railItems: ['all', 'side'],                   // what it lists; 'side': the panels of its side, Find in Files and Settings
        toolbar: ['off', 'codeblocks', 'devcpp'],     // the icon buttons in the header, or under it (icon-toolbar.js)
        project: ['off', 'on'],                       // the open folder's name in the header
        menu: ['bar', 'button'],                      // the menus: in the header, or behind a button
        search: ['bar', 'icon', 'off'],               // Go to File in the header, while the file tabs are on the editor
        run: ['header', 'editor', 'toolbar'],         // where Run is; 'editor': at the end of the file tabs
        header: ['normal', 'compact']                 // the title bar's height; 'compact': shorter, code starts higher (#89)
    };
    // Options that size the window rather than arrange it: not part of signature(), and a preset
    // keeps the user's choice (Dock.apply).
    const LOOK_OPTIONS = ['header'];
    // Smallest and largest size a layout may store, in px; the window limits what is drawn.
    const LIMITS = { width: [150, 1200], height: [80, 2000] };
    const MAX_SAVED = 12;
    const DEFAULT = 'sameko';   // a new install, and Reset Layout
    const LEGACY_KEYS = ['showIO', 'showTerm', 'showProblems', 'ioDocked', 'terminalDocked'];

    const PRESETS = {
        sameko: { name: 'Sameko', left: '!explorer', right: 'io|terminal|!debug', bottom: 'problems,tests,stress,hours' },
        contest: { name: 'Contest', left: '!explorer', right: 'tests,stress,debug/io@360', bottom: 'problems,terminal*,hours' },
        vscode: { name: 'VS Code', left: 'explorer,debug', right: '!io', bottom: 'problems,terminal*,tests,stress,hours', tabs: 'editor', rail: 'left', railItems: 'side', run: 'editor', collapsed: false, height: 240, widths: { explorer: 300, debug: 300 } },
        clion: { name: 'CLion', left: 'explorer', right: '!io', bottom: 'terminal,problems,tests,stress,debug,hours', align: 'full', tabs: 'editor', rail: 'both', project: 'on', menu: 'button', search: 'icon', collapsed: false },
        codeblocks: { name: 'Code::Blocks', left: 'explorer', right: '!io|debug', bottom: 'terminal,problems,tests,stress,hours', align: 'right', tabs: 'editor', toolbar: 'codeblocks', search: 'off', run: 'toolbar', collapsed: false },
        devcpp: { name: 'Dev-C++', left: 'explorer,debug', right: '!io', bottom: 'problems,terminal*,tests,stress,hours', align: 'full', tabs: 'editor', toolbar: 'devcpp', search: 'off', run: 'toolbar', pinned: ['debug'], widths: { explorer: 290, debug: 290 } }
    };

    const clone = value => JSON.parse(JSON.stringify(value));
    const number = (value, [min, max]) => Number.isFinite(value) && value > 0 ? Math.min(max, Math.max(min, Math.round(value))) : null;
    const weight = value => Number.isFinite(value) && value > 0 ? Math.min(20, Math.max(0.05, value)) : 1;

    /** The widths of known views, in px. */
    const validWidths = widths => Object.fromEntries(VIEWS.map(view => [view, number(widths?.[view], LIMITS.width)]).filter(entry => entry[1]));

    function newGroup(tabs, extra = {}) {
        return { tabs, active: tabs[0], open: true, grow: 1, ...extra };
    }

    function newLane(groups, extra = {}) {
        return { size: null, grow: 1, groups, ...extra };
    }

    function parseZone(text) {
        if (!text) return [];
        return text.split('|').map(laneText => {
            const [body, size] = laneText.split('@');
            return newLane(body.split('/').map(groupText => {
                const open = !groupText.startsWith('!');
                const names = groupText.replace('!', '').split(',');
                const tabs = names.map(name => name.replace('*', ''));
                return newGroup(tabs, { open, active: tabs[Math.max(0, names.findIndex(name => name.endsWith('*')))] });
            }), { size: number(Number(size), LIMITS.width) });
        });
    }

    /** A preset (by id) or a spec in the short form, as a full layout. */
    function parse(spec) {
        const source = typeof spec === 'string' ? PRESETS[spec] : spec;
        const layout = { ...source, height: null, widths: {}, defaults: { height: source.height, widths: source.widths } };
        for (const zone of ZONES) layout[zone] = parseZone(source[zone]);
        return normalize(layout);
    }

    /** A valid layout from anything (a settings file may be edited by hand or come from another version). */
    function normalize(input) {
        const source = input && typeof input === 'object' ? input : {};
        const layout = {
            height: number(source.height, LIMITS.height),
            collapsed: source.collapsed !== false,
            // The column width the user dragged a panel to; it goes with the panel to any layout.
            widths: validWidths(source.widths),
            defaults: { height: number(source.defaults?.height, LIMITS.height), widths: validWidths(source.defaults?.widths) },
            off: VIEWS.filter(view => Array.isArray(source.off) && source.off.includes(view)),
            pinned: VIEWS.filter(view => Array.isArray(source.pinned) && source.pinned.includes(view)),
            restore: VIEWS.filter(view => Array.isArray(source.restore) && source.restore.includes(view))
        };
        for (const [key, values] of Object.entries(OPTIONS)) layout[key] = values.includes(source[key]) ? source[key] : values[0];

        const seen = new Set();
        for (const zone of ZONES) {
            layout[zone] = [];
            for (const lane of Array.isArray(source[zone]) ? source[zone] : []) {
                const groups = [];
                for (const group of Array.isArray(lane?.groups) ? lane.groups : []) {
                    const tabs = (Array.isArray(group?.tabs) ? group.tabs : [])
                        .filter(view => VIEWS.includes(view) && !seen.has(view) && seen.add(view));
                    if (!tabs.length) continue;
                    groups.push(newGroup(tabs, {
                        active: tabs.includes(group.active) ? group.active : tabs[0],
                        open: group.open !== false,
                        grow: weight(group.grow)
                    }));
                }
                if (!groups.length) continue;
                const extra = { size: number(lane.size, LIMITS.width), grow: weight(lane.grow) };
                // The bottom is one row: a stack there becomes lanes side by side.
                if (zone === 'bottom') groups.forEach(group => layout[zone].push(newLane([group], extra)));
                else layout[zone].push(newLane(groups, extra));
            }
        }
        for (const view of VIEWS) {
            if (seen.has(view)) continue;
            const { home } = PANELS[view];
            if (home === 'bottom' && layout.bottom.length) layout.bottom[0].groups[0].tabs.push(view);
            else layout[home].push(newLane([newGroup([view], { open: home === 'bottom' })]));
        }
        return layout;
    }

    /** Settings of versions before layouts: where Terminal and I/O were docked, and what was shown. */
    function fromLegacy(panels = {}) {
        if (!LEGACY_KEYS.some(key => key in panels)) return parse(DEFAULT);
        const ioBelow = !!panels.ioDocked;
        const termBelow = panels.terminalDocked !== false;
        const below = ['problems', ...(termBelow ? ['terminal*'] : []), ...(ioBelow ? ['io'] : []), 'tests', 'stress', 'hours'];
        const aside = [...(ioBelow ? [] : [`${panels.showIO ? '' : '!'}io`]),
            ...(termBelow ? [] : [`${panels.showTerm === false ? '!' : ''}terminal`]), '!debug'];
        const open = termBelow || ioBelow || panels.showProblems;
        const layout = parse({ left: '!explorer', right: aside.join('|'), bottom: (open ? '' : '!') + below.join(',') });
        const width = (view, value) => { const at = find(layout, view); if (at.zone !== 'bottom') at.lane.size = number(value, LIMITS.width); };
        width('io', panels.ioWidth);
        width('terminal', panels.termWidth);
        layout.height = number(panels.problemsHeight, LIMITS.height);
        return layout;
    }

    /** Where a view is: { zone, lane, group, laneIndex, groupIndex, tabIndex }. */
    function find(layout, view) {
        for (const zone of ZONES) {
            for (const [laneIndex, lane] of layout[zone].entries()) {
                for (const [groupIndex, group] of lane.groups.entries()) {
                    const tabIndex = group.tabs.indexOf(view);
                    if (tabIndex >= 0) return { zone, lane, group, laneIndex, groupIndex, tabIndex };
                }
            }
        }
        return null;
    }

    function groups(layout) {
        return ZONES.flatMap(zone => layout[zone].flatMap((lane, laneIndex) =>
            lane.groups.map((group, groupIndex) => ({ zone, lane, group, laneIndex, groupIndex }))));
    }

    function prune(layout) {
        for (const zone of ZONES) {
            for (const lane of layout[zone]) lane.groups = lane.groups.filter(group => group.tabs.length);
            layout[zone] = layout[zone].filter(lane => lane.groups.length);
        }
    }

    function applyMove(layout, view, target) {
        const from = find(layout, view);
        const home = target.stack || target.group;
        const to = home && groups(layout).find(entry => entry.group === home);
        if (!from || (home ? !to : !ZONES.includes(target.zone))) return false;
        // Dropping onto the body of one's own card has no insertion point.
        // Hidden on-demand tabs still occupy slots after the visible tabs.
        if (target.group === from.group && !Number.isInteger(target.index)) return false;

        from.group.tabs.splice(from.tabIndex, 1);
        if (from.group.active === view) {
            from.group.active = from.group.tabs[Math.min(from.tabIndex, from.group.tabs.length - 1)];
        }
        // A panel that had a column to itself keeps that column's width.
        const laneAlone = !from.group.tabs.length && from.lane.groups.length === 1 && from.zone !== 'bottom';

        if (target.group) {
            let index = Number.isInteger(target.index) ? target.index : home.tabs.length;
            if (home === from.group && from.tabIndex < index) index--;
            home.tabs.splice(index, 0, view);
            home.active = view;
            home.open = true;
        } else if (target.stack) {
            const after = target.after ? 1 : 0;
            if (to.zone === 'bottom') layout.bottom.splice(to.laneIndex + after, 0, newLane([newGroup([view])]));
            else to.lane.groups.splice(to.groupIndex + after, 0, newGroup([view]));
        } else {
            const lanes = layout[target.zone];
            const index = Number.isInteger(target.index) ? target.index : lanes.length;
            lanes.splice(index, 0, newLane([newGroup([view])], laneAlone && target.zone !== 'bottom' ? { size: from.lane.size } : {}));
        }
        prune(layout);
        layout.off = layout.off.filter(other => other !== view);
        return true;
    }

    /** Whether move() would change the arrangement; the drop preview asks before the drop. */
    function canMove(layout, view, target) {
        const copy = clone(layout);
        const inCopy = group => groups(copy)[groups(layout).findIndex(entry => entry.group === group)]?.group || {};
        const mapped = { ...target };
        if (target.group) mapped.group = inCopy(target.group);
        if (target.stack) mapped.stack = inCopy(target.stack);
        return applyMove(copy, view, mapped) && signature(copy) !== signature(layout);
    }

    /**
     * Moves a view. target is one of
     *   { group, index? }                     a tab of that group
     *   { stack: group, after: boolean }      a new group above or below it in its lane
     *   { zone, index? }                      a new lane of the zone (index of the lane it goes before)
     * Returns false, changing nothing, when the view would stay where it is.
     */
    function move(layout, view, target) {
        return canMove(layout, view, target) && applyMove(layout, view, target);
    }

    /** Moves a view to a zone the simple way (menus, keyboard): join the bottom tabs, or stack in a side column. */
    function moveToZone(layout, view, zone) {
        const from = find(layout, view);
        if (!from || from.zone === zone) return false;
        const lane = layout[zone][0];
        if (!lane) return move(layout, view, { zone });
        if (zone === 'bottom') return move(layout, view, { group: lane.groups[0] });
        return move(layout, view, { stack: lane.groups[lane.groups.length - 1], after: true });
    }

    /** The arrangement without sizes or what is open: equal for a preset and a layout made from it. */
    function signature(layout) {
        return JSON.stringify([...Object.keys(OPTIONS).filter(name => !LOOK_OPTIONS.includes(name)).map(name => layout[name]), ZONES.map(zone =>
            layout[zone].map(lane => lane.groups.map(group => group.tabs.join(',')).join('/')).join('|'))]);
    }

    /** The preset this layout is an arrangement of, or null once something was moved. */
    function presetOf(layout) {
        const own = signature(layout);
        return Object.keys(PRESETS).find(id => signature(parse(id)) === own) || null;
    }

    /**
     * The column that is one card with the icon bar of its side, or null: the one next to it, where it is as
     * tall as the bar and shows a single card (Input/Output without tabs is three).
     */
    function railLane(layout, side, isVisible, activeOf = group => group.active) {
        if (layout.align === side || layout.align === 'full') return null;
        const lane = layout[side].filter(other => other.groups.some(isVisible)).at(side === 'left' ? 0 : -1);
        const cards = lane ? lane.groups.filter(isVisible) : [];
        return cards.length === 1 && activeOf(cards[0]) !== 'io' ? lane : null;
    }

    return { PANELS, LIMITS, VIEWS, ZONES, OPTIONS, LOOK_OPTIONS, PRESETS, DEFAULT, MAX_SAVED, parse, normalize, fromLegacy, find, groups, canMove, move, moveToZone, signature, presetOf, railLane, clone, number };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = DockModel; else window.DockModel = DockModel;
