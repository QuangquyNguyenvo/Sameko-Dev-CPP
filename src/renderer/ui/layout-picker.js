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
        ['rail', 'Icon bar', [['off', 'Off'], ['left', 'Left'], ['right', 'Right']]]
    ];
    // The miniature stands for a window about 1400 px wide.
    const MINI = { scale: 9.5, maxLane: 40 };

    let root = null;
    let anchor = null;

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

    // -------------------------------------------------------------- miniature
    /** A drawing of a layout. Panels that start hidden are faint; those opened on demand are left out. */
    function miniature(layout) {
        const map = el('span', 'lp-map');
        map.dataset.align = layout.align;
        map.dataset.rail = layout.rail;
        map.setAttribute('aria-hidden', 'true');
        if (layout.rail !== 'off') map.append(el('i', 'lp-rail'));
        const shown = group => group.tabs.filter(view => !DOCK_VIEWS[view].onDemand && !layout.off.includes(view));
        for (const zone of DockModel.ZONES) {
            const box = el('span', `lp-zone lp-${zone}`);
            for (const lane of layout[zone]) {
                const groups = lane.groups.filter(group => shown(group).length);
                if (!groups.length) continue;
                const laneBox = el('span', 'lp-lane');
                if (zone !== 'bottom') laneBox.style.width = Math.min(MINI.maxLane, (lane.size || Math.max(...groups.flatMap(shown).map(view => DOCK_VIEWS[view].width))) / MINI.scale) + 'px';
                for (const group of groups) {
                    const block = el('span', 'lp-block' + (group.open ? '' : ' lp-closed'));
                    block.innerHTML = shown(group).slice(0, zone === 'bottom' ? 5 : 2).map(view => icon(DOCK_VIEWS[view].icon)).join('');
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
        }), ...(saved().length < DockModel.MAX_SAVED ? [saveCard()] : []));
    }

    function saveCard() {
        const form = el('form', 'lp-save');
        form.innerHTML = `<button type="button" class="lp-card lp-add">${icon('plus')}<span>Save current layout</span></button>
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
        head.append(el('h2', '', 'Layouts'), el('p', '', 'Start from the IDE you know, then drag any panel by its title.'));
        const presets = el('div', 'lp-grid lp-presets');
        for (const [id, preset] of Object.entries(DockModel.PRESETS)) {
            const node = card(DockModel.parse(id), preset.name, { translate: id === 'contest' || id === 'classic', onPick: () => Dock.apply(id) });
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
        foot.append(hideAll, reset);

        const section = (title, body) => {
            const box = el('section', 'lp-section');
            box.append(el('h3', '', title), body);
            return box;
        };
        root.append(head, presets, section('My layouts', el('div', 'lp-grid lp-saved')), section('Window', options), section('Panels', panels), foot);
        document.body.append(root);
        renderSaved();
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
