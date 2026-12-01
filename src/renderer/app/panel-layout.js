/**
 * Sameko Dev C++ IDE - renderer: the dock. Draws the panel layout (dock-model.js) around the editor
 * and is the one way to show, hide or move a panel.
 *
 * One of the files that used to be the single renderer/app.js. They are plain
 * <script> files sharing one global scope and are loaded by index.html in a
 * fixed order (see CODEBASE.md); nothing here may run at load time that needs
 * a function from a later file.
 *
 * Every panel is one live element that is moved, never copied or rebuilt. Showing and hiding only
 * flips classes, and drawing only writes to the DOM, so it costs no forced layout.
 */
const DOCK_VIEWS = DockModel.PANELS;

const Dock = (() => {
    const [MIN_LANE] = DockModel.LIMITS.width;
    const [MIN_HEIGHT] = DockModel.LIMITS.height;
    const byId = id => document.getElementById(id);
    const make = (tag, className) => Object.assign(document.createElement(tag), { className });

    let layout = null;
    let hadTabs = false;
    let shown = new Set();
    let workspace = null;
    const zones = {};                 // zone -> { el, lanes } (lanes: the element that holds them)
    const ui = new WeakMap();         // lane or group object -> its elements
    const railButtons = {};
    const places = new Map();         // element moved out of its place -> the comment that keeps it

    // ------------------------------------------------------------------ state
    const at = view => DockModel.find(layout, view);

    /** Whether the view has a tab now: it exists, is not turned off, and there is a file it works on. */
    function isAvailable(view) {
        const info = DOCK_VIEWS[view];
        return !!info.el && (!info.onDemand || info.wanted === true) && !layout.off.includes(view)
            && (info.withoutFile || App.tabs.length > 0);
    }

    const tabsOf = group => group.tabs.filter(isAvailable);
    const activeOf = group => isAvailable(group.active) ? group.active : tabsOf(group)[0];
    const isGroupVisible = group => group.open && tabsOf(group).length > 0;

    /** The view is on screen: its group is open, it is the tab shown, and the bottom is not folded. */
    function isShown(view) {
        const { zone, group } = at(view);
        return isGroupVisible(group) && activeOf(group) === view && !(zone === 'bottom' && layout.collapsed);
    }

    /** The view has tab neighbours, so showing it covers another panel. */
    const isShared = view => tabsOf(at(view).group).some(other => other !== view);

    function persist(soon = false) {
        App.settings.panels.layout = layout;
        if (soon) saveSettingsSoon();
        else saveSettings();
    }

    // --------------------------------------------------------------- commands
    /** Shows a view: opens its group, selects its tab and unfolds the bottom. */
    function show(view, { save = true } = {}) {
        const info = DOCK_VIEWS[view];
        if (!info?.el || isShown(view)) return;
        info.wanted = true;
        const { zone, group } = at(view);
        layout.off = layout.off.filter(other => other !== view);
        group.active = view;
        group.open = true;
        if (zone === 'bottom') layout.collapsed = false;
        render();
        if (save) persist(true);
    }

    /** Opens a view's group without changing which tab shows or unfolding the bottom. */
    function open(view) {
        const { group } = at(view);
        if (group.open) return;
        group.open = true;
        render();
        persist(true);
    }

    /** Hides the group a view is shown in. */
    function hide(view) {
        if (!isShown(view)) return;
        at(view).group.open = false;
        render();
        persist(true);
    }

    function toggle(view) {
        const info = DOCK_VIEWS[view];
        if (isShown(view)) hide(view);
        else if (info.launch && !isAvailable(view)) info.launch();
        else show(view);
    }

    /** Ctrl+J: the whole card a view is in, whichever of its tabs shows. */
    function toggleGroup(view) {
        const { zone, group } = at(view);
        const folded = zone === 'bottom' && layout.collapsed;
        if (isGroupVisible(group) && !folded) {
            group.open = false;
        } else {
            group.open = true;
            if (folded) layout.collapsed = false;
        }
        render();
        persist(true);
    }

    /** Takes the view's tab away; it keeps its place and show() brings it back. */
    function close(view) {
        const { group } = at(view);
        if (DOCK_VIEWS[view].onDemand) DOCK_VIEWS[view].wanted = false;
        else if (tabsOf(group).length > 1) layout.off.push(view);
        else group.open = false;
        render();
        persist(true);
    }

    function setCollapsed(collapsed) {
        if (layout.collapsed === collapsed) return;
        layout.collapsed = collapsed;
        render();
        persist(true);
    }

    /** Hides every panel for a clear editor; the second call brings the same ones back. */
    function toggleAll() {
        const visible = DockModel.groups(layout).map(entry => entry.group).filter(isGroupVisible);
        if (visible.length) {
            // With what is still waiting: a run may have opened the terminal in the meantime.
            layout.restore = [...new Set([...layout.restore, ...visible.map(activeOf)])];
            for (const group of visible) group.open = false;
        } else {
            for (const view of layout.restore.length ? layout.restore : DockModel.VIEWS) at(view).group.open = true;
            layout.restore = [];
        }
        render();
        persist(true);
    }

    function move(view, target) {
        if (!DockModel.move(layout, view, target)) return false;
        afterMove(view);
        return true;
    }

    function moveToZone(view, zone) {
        if (!DockModel.moveToZone(layout, view, zone)) return false;
        afterMove(view);
        return true;
    }

    function afterMove(view) {
        const { zone, group } = at(view);
        group.open = true;
        group.active = view;
        if (zone === 'bottom') layout.collapsed = false;
        render();
        persist();
    }

    function setOption(name, value) {
        if (!DockModel.OPTIONS[name]?.includes(value) || layout[name] === value) return;
        layout[name] = value;
        render();
        persist();
    }

    /**
     * Switches to a preset (by id) or a saved layout. Panels on screen stay on screen with a preset,
     * which also keeps the sizes the user chose; a saved layout comes back exactly as it was saved.
     */
    function apply(source, { keep = typeof source === 'string' } = {}) {
        const next = typeof source === 'string' ? DockModel.parse(source) : DockModel.normalize(DockModel.clone(source));
        const taken = new Set();
        for (const entry of DockModel.groups(next)) {
            const old = at(entry.group.tabs[0]);
            const onScreen = keep ? entry.group.tabs.filter(view => shown.has(view)) : [];
            if (onScreen.length) {
                entry.group.open = true;
                // What was opened on demand (a running debug session) is never covered by the change.
                const demanded = onScreen.find(view => DOCK_VIEWS[view].onDemand);
                if (demanded) entry.group.active = demanded;
                else if (!onScreen.includes(entry.group.active)) entry.group.active = onScreen[0];
                if (entry.zone === 'bottom') next.collapsed = false;
            }
            // The panel stays in the elements it is in now where it can: fewer nodes move.
            for (const [to, from] of [[entry.group, old.group], [entry.lane, old.lane]]) {
                if (ui.has(to) || !ui.has(from) || taken.has(from)) continue;
                if (to === entry.lane && (entry.zone === 'bottom') !== (old.zone === 'bottom')) continue;
                taken.add(from);
                ui.set(to, ui.get(from));
            }
        }
        if (keep) Object.assign(next, { height: layout.height, widths: layout.widths });
        layout = next;
        render();
        persist();
        // A short fade of the panels, so the eye sees that they moved. Opacity only.
        if (!document.body.classList.contains('performance-mode') && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
            for (const { el } of Object.values(zones)) el.animate([{ opacity: 0.2 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' });
        }
    }

    function reset() {
        apply(DockModel.parse('sameko'));
    }

    // --------------------------------------------------------------- elements
    // Where the lists in the panels were scrolled to before this draw moved anything, or null.
    let scrolled = null;

    /**
     * Moves a node. Not moveBefore(), which would keep focus and scrolling by itself: it crashes the
     * renderer (Chromium 150, reliably, when panels move again after one that held focus did).
     */
    function put(parent, node, before) {
        if (!scrolled) {
            scrolled = [];
            for (const { el } of Object.values(DOCK_VIEWS)) {
                if (!el?.isConnected || !el.getClientRects().length) continue;
                for (const part of [el, ...el.querySelectorAll('*')]) {
                    if (part.scrollTop || part.scrollLeft) scrolled.push([part, part.scrollTop, part.scrollLeft]);
                }
            }
        }
        parent.insertBefore(node, before);
    }

    function restoreScroll() {
        for (const [part, top, left] of scrolled || []) part.scrollTo({ top, left, behavior: 'instant' });
        scrolled = null;
    }

    /** Puts nodes in this order at the end of parent, touching only those out of place. */
    function arrange(parent, nodes) {
        let before = null;
        for (let i = nodes.length - 1; i >= 0; i--) {
            if (nodes[i].parentNode !== parent || nodes[i].nextSibling !== before) put(parent, nodes[i], before);
            before = nodes[i];
        }
    }

    function dropOthers(parent, nodes) {
        for (const child of [...parent.children]) if (!nodes.includes(child)) child.remove();
    }

    function laneUi(lane, zone) {
        let parts = ui.get(lane);
        if (!parts) {
            parts = { el: make('div', 'dock-lane'), gutter: make('div', 'dock-gutter'), stack: make('div', 'dock-stack') };
            parts.el.append(parts.stack);
            bindGutter(parts.gutter, 'col-resize', () => resizeLane(parts), () => {
                parts.lane.size = null;
                parts.lane.grow = 1;
                for (const view of laneTabs(parts.lane)) delete layout.widths[view];
            });
            ui.set(lane, parts);
        }
        parts.lane = lane;
        parts.zone = zone;
        arrange(parts.el, zone === 'left' ? [parts.stack, parts.gutter] : [parts.gutter, parts.stack]);
        return parts;
    }

    function groupUi(group, zone, lane) {
        let parts = ui.get(group);
        if (!parts) {
            parts = {
                cell: make('div', 'dock-cell'), splitter: make('div', 'dock-splitter'), card: make('div', 'dock-group'),
                head: make('div', 'panel-head'), spacer: make('span', 'panel-actions-spacer'),
                fold: make('button', 'panel-collapse'), close: make('button', 'panel-close')
            };
            parts.fold.type = parts.close.type = 'button';
            parts.fold.title = 'Collapse or expand the panel';
            parts.fold.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-caret-down"/></svg>';
            parts.close.title = 'Hide';
            parts.close.textContent = '×';
            parts.fold.addEventListener('click', () => setCollapsed(!layout.collapsed));
            parts.close.addEventListener('click', () => { parts.group.open = false; render(); persist(true); });
            bindGutter(parts.splitter, 'row-resize', () => resizeCell(parts), () => { parts.group.grow = 1; });
            parts.head.append(parts.spacer);
            parts.card.append(parts.head);
            parts.cell.append(parts.splitter, parts.card);
            ui.set(group, parts);
        }
        Object.assign(parts, { group, zone, lane });
        return parts;
    }

    /** The tab of a view (and its counter), made once and moved between cards with it. */
    function tabNodes(view) {
        const info = DOCK_VIEWS[view];
        if (!info.tab) {
            info.tab = make('span', `panel-title ${view}`);
            info.tab.dataset.panel = view;
            info.tab.textContent = info.title;
            if (info.hint) info.tab.title = info.hint;
            info.tab.addEventListener('click', () => {
                const { zone, group } = at(view);
                // The tab already shown folds the bottom, as its caret does.
                if (zone === 'bottom' && activeOf(group) === view) return setCollapsed(!layout.collapsed);
                show(view);
            });
            PanelDrag.bind(info.tab, view);
        }
        return info.badge ? [info.tab, byId(info.badge)] : [info.tab];
    }

    // -------------------------------------------------------------- rendering
    function drawGroup(parts) {
        const { group, zone, card, head } = parts;
        const tabs = tabsOf(group);
        const active = activeOf(group);
        const visible = isGroupVisible(group);
        parts.cell.classList.toggle('off', !visible);
        // A panel alone in a side column with a header of its own is its own card, without a tab strip.
        const bare = zone !== 'bottom' && tabs.length === 1 && !!DOCK_VIEWS[tabs[0]].head;
        card.className = bare ? 'dock-group bare' : 'dock-group problems-panel';
        card.classList.toggle('collapsed', zone === 'bottom' && layout.collapsed);
        card.dataset.zone = zone;
        card.dataset.view = active || '';
        head.hidden = bare;

        const actions = [];
        for (const view of group.tabs) {
            const info = DOCK_VIEWS[view];
            if (!info.el) continue;
            if (info.el.parentNode !== card) put(card, info.el, null);
            info.el.classList.toggle('dock-view-off', view !== active || !tabs.includes(view));
            for (const id of info.actions || []) {
                const action = byId(id);
                if (bare) {
                    putBack(action);
                } else if (tabs.includes(view)) {
                    if (info.head) keepPlace(action);
                    actions.push(action);
                }
                // Buttons of a panel with a head of its own are there only while it shows.
                if (info.head) action.classList.toggle('dock-view-off', view !== active);
            }
        }
        if (bare) return;
        const nodes = [...tabs.flatMap(tabNodes), parts.spacer, ...actions, ...(zone === 'bottom' ? [parts.fold] : []), parts.close];
        for (const view of tabs) DOCK_VIEWS[view].tab.classList.toggle('active', view === active);
        arrange(head, nodes);
        // Tabs that are hidden now wait in the parking place with their counters.
        for (const child of [...head.children]) if (!nodes.includes(child)) put(byId('dock-parking'), child, null);
    }

    function render() {
        const focused = document.activeElement;
        hadTabs = App.tabs.length > 0;
        const drawn = [];
        for (const zone of DockModel.ZONES) {
            const lanes = layout[zone].map(lane => laneUi(lane, zone));
            arrange(zones[zone].lanes, lanes.map(parts => parts.el));
            drawn.push({ parent: zones[zone].lanes, keep: lanes.map(parts => parts.el) });
            for (const parts of lanes) {
                parts.cells = parts.lane.groups.map(group => groupUi(group, zone, parts));
                arrange(parts.stack, parts.cells.map(cell => cell.cell));
                drawn.push({ parent: parts.stack, keep: parts.cells.map(cell => cell.cell) });
            }
        }
        for (const entry of DockModel.groups(layout)) drawGroup(ui.get(entry.group));
        // Every panel sits in its new card by now, so what is left over is empty.
        for (const { parent, keep } of drawn) dropOthers(parent, keep);

        for (const zone of DockModel.ZONES) {
            let any = false;
            for (const lane of layout[zone]) {
                const visible = lane.groups.some(isGroupVisible);
                ui.get(lane).el.classList.toggle('off', !visible);
                any ||= visible;
            }
            zones[zone].el.classList.toggle('off', !any);
        }
        zones.bottom.el.classList.toggle('collapsed', layout.collapsed);
        for (const name of Object.keys(DockModel.OPTIONS)) document.body.setAttribute('data-dock-' + name, layout[name]);
        applySizes();
        placeFileTabs();
        drawRail();
        updateShown();
        restoreScroll();
        refreshEditorLayout();
        fitTerminal();
        if (focused instanceof HTMLElement && focused !== document.body && focused !== document.activeElement
            && focused.isConnected && focused.getClientRects().length) {
            focused.focus({ preventScroll: true });
        }
        window.LayoutPicker?.sync();
    }

    /** Runs the show / hide hooks of views that just came on or off screen, and the header buttons. */
    function updateShown() {
        const now = new Set(DockModel.VIEWS.filter(isShown));
        const before = shown;
        shown = now;
        for (const view of DockModel.VIEWS) {
            const info = DOCK_VIEWS[view];
            const on = now.has(view);
            for (const button of [info.toggle && byId(info.toggle), railButtons[view]]) {
                if (!button) continue;
                button.classList.toggle('active', on);
                button.setAttribute('aria-pressed', String(on));
            }
            if (on && !before.has(view)) info.onShow?.();
            else if (!on && before.has(view)) info.onHide?.();
        }
    }

    const laneTabs = lane => lane.groups.filter(isGroupVisible).flatMap(tabsOf);
    const laneWidth = lane => lane.size
        || Math.max(...laneTabs(lane).map(view => layout.widths[view] || DOCK_VIEWS[view].width), MIN_LANE);

    const GAP = 'var(--island-gap)';

    /** Widths and heights as CSS values; the grid (panel-layout.css) shrinks them in a small window. */
    function applySizes() {
        for (const zone of ['left', 'right']) {
            let total = 0;
            let gutters = 0;
            for (const lane of layout[zone]) {
                const parts = ui.get(lane);
                for (const cell of parts.cells) cell.cell.style.flex = `${cell.group.grow} 1 0px`;
                if (!lane.groups.some(isGroupVisible)) continue;
                const width = laneWidth(lane);
                parts.el.style.flex = `1 1 calc(${width}px + ${GAP})`;
                total += width;
                gutters++;
            }
            workspace.style.setProperty('--dock-' + zone, `calc(${total}px + ${gutters} * ${GAP})`);
        }
        for (const lane of layout.bottom) {
            const parts = ui.get(lane);
            parts.el.style.flex = `${lane.grow} 1 0px`;
            for (const cell of parts.cells) cell.cell.style.flex = '1 1 0px';
        }
        if (layout.height) workspace.style.setProperty('--dock-height', layout.height + 'px');
        else workspace.style.removeProperty('--dock-height');
    }

    /** Leaves a comment where an element is, for putBack(). */
    function keepPlace(element) {
        if (places.has(element)) return;
        const place = document.createComment(element.id);
        element.before(place);
        places.set(element, place);
    }

    function putBack(element) {
        const place = places.get(element);
        if (place && element.parentNode !== place.parentNode) put(place.parentNode, element, place.nextSibling);
    }

    /** The file tabs are one element: in the header, or on top of the editor as in most IDEs. */
    function placeFileTabs() {
        const tabs = byId('file-tabs');
        const editor = byId('editor-section');
        if (layout.tabs !== 'editor') return putBack(tabs);
        keepPlace(tabs);
        if (tabs.parentNode !== editor) put(editor, tabs, editor.firstChild);
    }

    /** The strip of panel icons takes the header's toggle buttons, so their badges move along. */
    function drawRail() {
        const rail = byId('dock-rail');
        rail.hidden = layout.rail === 'off';
        if (rail.hidden) {
            for (const view of DockModel.VIEWS) if (DOCK_VIEWS[view].toggle) putBack(byId(DOCK_VIEWS[view].toggle));
            return;
        }
        const buttons = { side: [], bottom: [] };
        for (const view of DockModel.VIEWS) {
            buttons[at(view).zone === 'bottom' ? 'bottom' : 'side'].push(railButton(view));
        }
        const gap = rail.querySelector('.dock-rail-gap') || make('span', 'dock-rail-gap');
        arrange(rail, [...buttons.side, gap, ...buttons.bottom]);
    }

    function railButton(view) {
        const info = DOCK_VIEWS[view];
        if (info.toggle) {
            const button = byId(info.toggle);
            keepPlace(button);
            if (!info.railBound) PanelDrag.bind(button, view, { when: () => layout.rail !== 'off' });
            info.railBound = true;
            return button;
        }
        if (!railButtons[view]) {
            const button = make('button', 'toggle-btn');
            button.type = 'button';
            button.title = info.name;
            // The second use is what an active toggle button shows.
            button.innerHTML = `<svg class="ico" aria-hidden="true"><use href="#i-${info.icon}"/><use class="ico-alt" href="#i-${info.icon}"/></svg>`;
            button.addEventListener('click', () => toggle(view));
            PanelDrag.bind(button, view);
            railButtons[view] = button;
        }
        return railButtons[view];
    }

    // --------------------------------------------------------------- resizing
    function bindGutter(gutter, cursor, start, resetSize) {
        gutter.addEventListener('mousedown', event => {
            if (event.button !== 0) return;
            event.preventDefault();
            const apply = start();
            if (apply) trackPanelDrag(gutter, cursor, ev => apply(ev.clientX - event.clientX, ev.clientY - event.clientY), () => { persist(); refreshEditorLayout(); });
        });
        // Double-click: back to the size the panel starts with.
        gutter.addEventListener('dblclick', () => { resetSize(); applySizes(); persist(); refreshEditorLayout(); fitTerminal(); });
    }

    /** How much the editor can still give away (--dock-editor-width / -height in panel-layout.css). */
    function spare(dimension) {
        const editor = workspace.querySelector(':scope > .main').getBoundingClientRect();
        const least = parseFloat(getComputedStyle(workspace).getPropertyValue('--dock-editor-' + dimension)) || 0;
        return Math.max(0, editor[dimension] - least);
    }

    function resizeLane(parts) {
        const start = parts.stack.offsetWidth;
        if (parts.zone === 'bottom') {
            const visible = layout.bottom.filter(lane => lane.groups.some(isGroupVisible));
            const previous = visible[visible.indexOf(parts.lane) - 1];
            return previous && shareSpace(ui.get(previous).stack.offsetWidth, start, previous, parts.lane, MIN_LANE, dx => dx);
        }
        const max = Math.max(MIN_LANE, start + spare('width'));
        const direction = parts.zone === 'left' ? 1 : -1;
        return dx => {
            parts.lane.size = Math.round(Math.min(max, Math.max(MIN_LANE, start + direction * dx)));
            for (const view of laneTabs(parts.lane)) layout.widths[view] = parts.lane.size;
            applySizes();
        };
    }

    function resizeCell(parts) {
        const visible = parts.lane.cells.filter(cell => isGroupVisible(cell.group));
        const previous = visible[visible.indexOf(parts) - 1];
        return previous && shareSpace(previous.card.offsetHeight, parts.card.offsetHeight, previous.group, parts.group, MIN_HEIGHT, (dx, dy) => dy);
    }

    /** Two neighbours share their space: the first grows by what the second loses. */
    function shareSpace(firstSize, secondSize, first, second, min, pick) {
        const total = firstSize + secondSize;
        const weights = first.grow + second.grow;
        if (total < min * 2) return null;
        return (dx, dy) => {
            const size = Math.min(total - min, Math.max(min, firstSize + pick(dx, dy)));
            first.grow = weights * size / total;
            second.grow = weights - first.grow;
            applySizes();
        };
    }

    function resizeBottom() {
        const start = zones.bottom.lanes.offsetHeight;
        const max = Math.max(MIN_HEIGHT, start + spare('height'));
        return (dx, dy) => {
            layout.height = Math.round(Math.min(max, Math.max(MIN_HEIGHT, start - dy)));
            applySizes();
        };
    }

    // ------------------------------------------------------------------ setup
    function attach(view, el, hooks = {}) {
        const info = DOCK_VIEWS[view];
        Object.assign(info, hooks, { el });
        el.classList.add('dock-panel');
        if (info.head) for (const handle of el.querySelectorAll(info.head)) PanelDrag.bind(handle, view);
    }

    /** A panel built later than startup (the debugger). Its tab appears when it is first shown. */
    function register(view, el, hooks) {
        attach(view, el, hooks);
        render();
    }

    function init() {
        workspace = document.querySelector('.content-wrapper');
        for (const zone of DockModel.ZONES) {
            const el = byId('dock-' + zone);
            zones[zone] = { el, lanes: el.querySelector('.dock-lanes') };
        }
        bindGutter(byId('dock-bottom-gutter'), 'row-resize', resizeBottom, () => { layout.height = null; });

        const saved = App.settings.panels;
        layout = saved.layout ? DockModel.normalize(saved.layout) : DockModel.fromLegacy(saved);
        // The explorer opens by itself with the first file if it was open before (file-explorer-menus.js).
        for (const { group } of DockModel.groups(layout)) {
            const tabs = group.tabs.filter(view => !DOCK_VIEWS[view].onDemand);
            if (tabs.length && tabs.every(view => DOCK_VIEWS[view].selfOpening)) group.open = false;
        }

        const hooks = {
            explorer: { onShow: () => FileExplorer.onDockShow(), onHide: () => FileExplorer.onDockHide() },
            stress: { onShow: () => onStressViewShown() },
            tests: { onShow: () => renderTestResults() }
        };
        for (const [view, info] of Object.entries(DOCK_VIEWS)) if (info.element) attach(view, byId(info.element), hooks[view]);
        render();
    }

    /** Called by updateUI: the panels follow whether a file is open. */
    function sync() {
        if (layout && hadTabs !== App.tabs.length > 0) render();
    }

    /** The width the explorer had in versions that kept it in its own state. */
    function adoptWidth(view, width) {
        if (App.settings.panels.layout || layout.widths[view] || !(width > 0)) return;
        layout.widths[view] = DockModel.number(width, DockModel.LIMITS.width);
        applySizes();
    }

    return {
        init, sync, register, show, open, hide, toggle, toggleGroup, toggleAll, close, setCollapsed, setOption,
        move, moveToZone, apply, reset, isShown, isShared, isAvailable, adoptWidth,
        isOpen: view => isGroupVisible(at(view).group),
        get layout() { return layout; },
        /** For the drop preview: the cards on screen and the layout objects behind them. */
        get cards() {
            return DockModel.groups(layout).filter(entry => isGroupVisible(entry.group)).map(entry => ({ ...entry, ...ui.get(entry.group), laneEl: ui.get(entry.lane).el, tabs: tabsOf(entry.group) }));
        }
    };
})();

function showLayoutPicker() {
    return loadScript('renderer/ui/layout-picker.js').then(() => LayoutPicker.toggle());
}

function resetLayout() {
    Dock.reset();
    log('Layout reset', 'info');
}
