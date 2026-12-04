/**
 * Layouts popover: presets that look like other IDEs, layouts the user saved, and where each panel
 * sits. Loaded on first use (showLayoutPicker in panel-layout.js) with its stylesheet; every
 * control calls Dock, so the window behind it changes at once.
 */
const LayoutPicker = (() => {
    const ZONES = [['left', 'Left'], ['bottom', 'Bottom'], ['right', 'Right']];
    const OPTIONS = [
        ['align', 'Bottom panel', [['center', 'Under the editor'], ['left', 'Editor and left'], ['right', 'Editor and right'], ['full', 'Full width']]],
        ['tabs', 'File tabs', [['header', 'In the title bar'], ['editor', 'On the editor']]],
        ['rail', 'Icon bar', [['off', 'Off'], ['left', 'Left'], ['right', 'Right'], ['both', 'Both sides']]],
        ['toolbar', 'Toolbar', [['off', 'Off'], ['codeblocks', 'Code::Blocks'], ['devcpp', 'Dev-C++']]],
        ['project', 'Folder name in the title bar', [['off', 'Off'], ['on', 'On']]],
        ['header', 'Title bar', [['normal', 'Normal'], ['compact', 'Compact']]]
    ];
    const PAGES = [['layouts', 'Layouts'], ['customize', 'Customize']];
    // The miniature stands for a window about 1400 px wide; icons: how many a block has room for.
    const MINI = { scale: 7.6, minLane: 24, maxLane: 46, icons: 4 };

    let root = null;
    let anchor = null;
    let page = PAGES[0][0];

    const icon = name => `<svg class="ico" aria-hidden="true"><use href="#i-${name}"/></svg>`;

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function button(className, title, onClick) {
        const node = el('button', className);
        node.type = 'button';
        if (title) node.title = title;
        node.addEventListener('click', onClick);
        return node;
    }

    /** The shortcuts that go with a preset: those of the same IDE, else the app's own. */
    const keymapOf = preset => preset && (Keymaps.PROFILES[preset] ? preset : 'default');

    // -------------------------------------------------------------- miniature
    /** A drawing of a layout. Panels that start hidden are faint; those opened on demand are left out. */
    function miniature(layout) {
        const map = el('span', 'lp-map');
        map.dataset.align = layout.align;
        map.setAttribute('aria-hidden', 'true');
        if (layout.toolbar !== 'off') {
            const bar = el('i', 'lp-toolbar');
            for (let i = 0; i < 3; i++) bar.append(el('b'));
            map.append(bar);
        }
        // As in the window: a rail is one card with an open column beside it.
        const beside = new Set();
        for (const side of layout.rail === 'both' ? ['left', 'right'] : layout.rail === 'off' ? [] : [layout.rail]) {
            const lane = DockModel.railLane(layout, side, group => group.open);
            const rail = el('i', `lp-rail lp-rail-${side}` + (lane ? ' lp-joined' : ''));
            rail.append(...Array.from({ length: side === 'right' && layout.rail === 'both' ? 1 : 3 }, () => el('b')));
            map.append(rail);
            if (lane) beside.add(lane);
        }
        const shown = group => group.tabs.filter(view => (!DOCK_VIEWS[view].onDemand || layout.pinned.includes(view)) && !layout.off.includes(view));
        for (const zone of DockModel.ZONES) {
            const box = el('span', `lp-zone lp-${zone}`);
            for (const lane of layout[zone]) {
                const groups = lane.groups.filter(group => shown(group).length);
                if (!groups.length) continue;
                const laneBox = el('span', 'lp-lane' + (beside.has(lane) ? ' lp-beside' : ''));
                if (zone !== 'bottom') {
                    const px = lane.size || Math.max(...groups.flatMap(shown).map(view => layout.defaults.widths[view] || DOCK_VIEWS[view].width));
                    laneBox.style.width = Math.max(MINI.minLane, Math.min(MINI.maxLane, px / MINI.scale)) + 'px';
                }
                for (const group of groups) {
                    const block = el('span', 'lp-block' + (group.open ? '' : ' lp-closed'));
                    block.innerHTML = shown(group).slice(0, zone === 'bottom' ? MINI.icons : 2).map(view => icon(DOCK_VIEWS[view].icon)).join('');
                    laneBox.append(block);
                }
                box.append(laneBox);
            }
            if (box.childElementCount) map.append(box);
        }
        const editor = el('span', 'lp-editor');
        if (layout.tabs === 'editor') editor.append(el('i', 'lp-tabs'));
        for (const width of [58, 82, 40, 66]) editor.append(Object.assign(el('i', 'lp-code'), { style: `width:${width}%` }));
        map.append(editor);
        return map;
    }

    function card(layout, name, { translate, onPick }) {
        const node = button('lp-card', '', onPick);
        const label = el('span', 'lp-name');
        const text = el('span', '', name);
        if (!translate) text.setAttribute('translate', 'no');
        label.innerHTML = icon('check');
        label.append(text);
        node.append(miniature(layout), label);
        return node;
    }

    // ------------------------------------------------------------------ saved
    const saved = () => Array.isArray(App.settings.panels.saved) ? App.settings.panels.saved : (App.settings.panels.saved = []);

    function saveCurrent(name) {
        name = name.trim().slice(0, 40);
        if (!name) return;
        const entry = { name, layout: DockModel.clone(Dock.layout) };
        const list = saved();
        const same = list.findIndex(item => item.name === name);
        if (same >= 0) list[same] = entry;
        else list.push(entry);
        saveSettings();
        renderSaved();
        update();
    }

    function renderSaved() {
        const box = root.querySelector('.lp-saved');
        box.replaceChildren(...saved().map((entry, index) => {
            const wrap = el('div', 'lp-saved-item');
            const pick = card(DockModel.normalize(entry.layout), String(entry.name), { onPick: () => Dock.apply(entry.layout) });
            pick.dataset.saved = index;
            const remove = button('lp-remove', 'Delete this layout', () => {
                saved().splice(index, 1);
                saveSettings();
                renderSaved();
                update();
                box.querySelector('button')?.focus();
            });
            remove.innerHTML = icon('x');
            wrap.append(pick, remove);
            return wrap;
        }));
        box.hidden = !saved().length;
        root.querySelector('.lp-save').replaceWith(saveForm());
    }

    /** In the title row of My layouts: a button that turns into the field for the name. */
    function saveForm() {
        const form = el('form', 'lp-save');
        form.hidden = saved().length >= DockModel.MAX_SAVED;
        form.innerHTML = `<button type="button" class="lp-link lp-add">${icon('plus')}<span>Save current layout</span></button>
            <input type="text" maxlength="40" placeholder="Layout name" aria-label="Layout name" spellcheck="false" autocomplete="off" hidden>`;
        const [add, input] = form.children;
        const editing = on => { add.hidden = on; input.hidden = !on; };
        add.addEventListener('click', () => { editing(true); input.focus(); });
        input.addEventListener('keydown', event => {
            if (event.key !== 'Escape') return;
            event.stopPropagation();
            editing(false);
            add.focus();
        });
        input.addEventListener('blur', () => { if (!input.value.trim()) editing(false); });
        form.addEventListener('submit', event => { event.preventDefault(); saveCurrent(input.value); });
        return form;
    }

    // --------------------------------------------------------------- building
    function segmented(label, choices, onPick, draw) {
        const group = el('div', 'lp-seg');
        group.setAttribute('role', 'group');
        group.setAttribute('aria-label', label);
        for (const [value, name] of choices) {
            const node = button('', name, () => onPick(value));
            node.dataset.value = value;
            node.setAttribute('aria-label', name);
            draw(node, value, name);
            group.append(node);
        }
        return group;
    }

    /** A 22 x 16 outline of the window with the part meant filled. */
    function glyph(node, kind, value) {
        const shape = el('span', 'lp-glyph');
        shape.dataset[kind] = value;
        node.append(shape);
    }

    function build() {
        root = el('div', 'layout-picker');
        root.id = 'layout-picker';
        root.hidden = true;
        root.setAttribute('role', 'dialog');
        root.setAttribute('aria-label', 'Layouts');

        const head = el('div', 'lp-head');
        const tabs = el('div', 'lp-pages');
        tabs.setAttribute('role', 'tablist');
        for (const [id, name] of PAGES) {
            const tab = button('lp-page-tab', '', () => showPage(id));
            tab.id = 'lp-tab-' + id;
            tab.setAttribute('role', 'tab');
            tab.setAttribute('aria-controls', 'lp-page-' + id);
            tab.append(el('span', '', name));
            tabs.append(tab);
        }
        tabs.addEventListener('keydown', event => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            showPage(page === PAGES[0][0] ? PAGES[1][0] : PAGES[0][0]);
            document.getElementById('lp-tab-' + page).focus();
        });
        head.append(tabs, el('p', '', 'Start from the IDE you know, then drag any panel by its title.'));
        const presets = el('div', 'lp-grid lp-presets');
        for (const [id, preset] of Object.entries(DockModel.PRESETS)) {
            const node = card(DockModel.parse(id), preset.name, { translate: id === 'contest', onPick: () => Dock.apply(id) });
            node.dataset.preset = id;
            presets.append(node);
        }

        const options = el('div', 'lp-options');
        for (const [name, label, choices] of OPTIONS) {
            const row = el('div', 'lp-row');
            const seg = segmented(label, choices, value => Dock.setOption(name, value), (node, value) => glyph(node, name, value));
            seg.dataset.option = name;
            row.append(el('span', 'lp-label', label), seg);
            options.append(row);
        }

        const panels = el('div', 'lp-panels');
        for (const view of DockModel.VIEWS) {
            const row = el('div', 'lp-row');
            row.dataset.view = view;
            const label = el('span', 'lp-label');
            label.innerHTML = icon(DOCK_VIEWS[view].icon);
            label.append(el('span', '', DOCK_VIEWS[view].name));
            const seg = segmented(DOCK_VIEWS[view].name, ZONES, zone => Dock.moveToZone(view, zone), (node, value) => glyph(node, 'zone', value));
            const eye = button('lp-eye', 'Show or hide', () => (isOn(view) ? Dock.close(view) : Dock.toggle(view)));
            row.append(label, seg, eye);
            panels.append(row);
        }

        const foot = el('div', 'lp-foot');
        const hideAll = button('lp-link', 'Ctrl+Shift+F12', () => Dock.toggleAll());
        hideAll.innerHTML = icon('arrows-out-simple');
        hideAll.append(el('span', '', 'Hide All Panels'));
        const reset = button('lp-link', '', () => resetLayout());
        reset.append(el('span', '', 'Reset Layout'));
        const keys = button('lp-link lp-keys', '', () => { setKeymap(keymapOf(DockModel.presetOf(Dock.layout))); update(); });
        keys.hidden = true;
        keys.append(el('span'));
        foot.append(hideAll, keys, reset);

        const section = (title, body, ...extra) => {
            const box = el('section', 'lp-section');
            const row = el('div', 'lp-title');
            row.append(el('h3', '', title), ...extra);
            box.append(row, body);
            return box;
        };
        const content = el('div', 'lp-content');
        const pages = { layouts: [presets, section('My layouts', el('div', 'lp-grid lp-saved'), el('form', 'lp-save'))], customize: [section('Window', options), section('Panels', panels)] };
        for (const [id] of PAGES) {
            const box = el('div', 'lp-page');
            box.id = 'lp-page-' + id;
            box.setAttribute('role', 'tabpanel');
            box.setAttribute('aria-labelledby', 'lp-tab-' + id);
            box.append(...pages[id]);
            content.append(box);
        }
        root.append(head, content, foot);
        document.body.append(root);
        renderSaved();
    }

    /** Both pages lie in one place, as tall as the taller one: changing between them moves nothing. */
    function showPage(id) {
        page = id;
        for (const [other] of PAGES) {
            document.getElementById('lp-page-' + other).classList.toggle('off', other !== id);
            const tab = document.getElementById('lp-tab-' + other);
            tab.setAttribute('aria-selected', String(other === id));
            tab.tabIndex = other === id ? 0 : -1;
        }
        root.scrollTop = 0;
    }

    const isOn = view => Dock.isAvailable(view) ? Dock.isOpen(view) : false;

    function press(node, on) {
        node.setAttribute('aria-pressed', String(on));
    }

    /** Marks what the window looks like now. */
    function update() {
        const layout = Dock.layout;
        const own = DockModel.signature(layout);
        const preset = DockModel.presetOf(layout);
        const keys = root.querySelector('.lp-keys');
        const profile = keymapOf(preset) !== activeKeymap() && Keymaps.PROFILES[keymapOf(preset)];
        keys.hidden = !profile;
        if (profile) keys.firstChild.textContent = I18n.t('Use {0} shortcuts too', profile.name);
        for (const node of root.querySelectorAll('[data-preset]')) press(node, node.dataset.preset === preset);
        for (const node of root.querySelectorAll('[data-saved]')) {
            press(node, DockModel.signature(DockModel.normalize(saved()[node.dataset.saved]?.layout)) === own);
        }
        for (const seg of root.querySelectorAll('[data-option]')) {
            for (const node of seg.children) press(node, layout[seg.dataset.option] === node.dataset.value);
        }
        for (const row of root.querySelectorAll('.lp-row[data-view]')) {
            const { view } = row.dataset;
            const { zone } = DockModel.find(layout, view);
            for (const node of row.querySelector('.lp-seg').children) press(node, node.dataset.value === zone);
            const on = isOn(view);
            const eye = row.querySelector('.lp-eye');
            press(eye, on);
            eye.innerHTML = icon(on ? 'eye' : 'eye-slash');
            row.classList.toggle('off', !on);
        }
    }

    // ---------------------------------------------------------------- opening
    /** Above or below the button, whichever side of the window it is on. */
    function place() {
        const box = anchor.getBoundingClientRect();
        const up = box.top > innerHeight / 2;
        const gap = 10;
        root.style.top = up ? '' : box.bottom + gap + 'px';
        root.style.bottom = up ? innerHeight - box.top + gap + 'px' : '';
        root.style.maxHeight = (up ? box.top : innerHeight - box.bottom) - gap - 12 + 'px';
        root.style.right = Math.min(Math.max(8, innerWidth - box.right - 4), Math.max(8, innerWidth - root.offsetWidth - 8)) + 'px';
    }

    function onOutside(event) {
        if (root.contains(event.target) || anchor.contains(event.target)) return;
        close();
    }

    function onKey(event) {
        if (event.key !== 'Escape' || PanelDrag.active) return;
        event.stopPropagation();
        close({ focus: true });
    }

    async function open() {
        anchor = document.getElementById('btn-layout');
        if (!root) {
            await loadStyle();
            build();
        }
        root.hidden = false;
        showPage(PAGES[0][0]);
        update();
        place();
        anchor.setAttribute('aria-expanded', 'true');
        anchor.classList.add('active');
        (root.querySelector('[data-preset][aria-pressed="true"]') || root.querySelector('[data-preset]')).focus({ preventScroll: true });
        document.addEventListener('pointerdown', onOutside, true);
        document.addEventListener('keydown', onKey, true);
        window.addEventListener('resize', place);
    }

    function close({ focus = false } = {}) {
        if (!root || root.hidden) return;
        root.hidden = true;
        anchor.setAttribute('aria-expanded', 'false');
        anchor.classList.remove('active');
        document.removeEventListener('pointerdown', onOutside, true);
        document.removeEventListener('keydown', onKey, true);
        window.removeEventListener('resize', place);
        if (focus) anchor.focus();
    }

    function loadStyle() {
        return new Promise(resolve => {
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = 'styles/components/layout-picker.css';
            link.onload = link.onerror = resolve;
            document.head.append(link);
        });
    }

    return {
        open, close,
        toggle: () => (root && !root.hidden ? close() : open()),
        /** Called after every change of the dock. */
        sync() { if (root && !root.hidden) update(); }
    };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = LayoutPicker; else window.LayoutPicker = LayoutPicker;
