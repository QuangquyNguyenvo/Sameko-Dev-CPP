/**
 * Sameko Dev C++ IDE - renderer: dragging panels around the dock, and a panel's right-click menu.
 *
 * One of the files that used to be the single renderer/app.js. They are plain
 * <script> files sharing one global scope and are loaded by index.html in a
 * fixed order (see CODEBASE.md); nothing here may run at load time that needs
 * a function from a later file.
 *
 * Pointer events, not HTML drag and drop: Monaco and the text boxes take HTML drops themselves.
 * Every rectangle is measured once when the drag starts, so moving the pointer reads no layout,
 * and the preview shows exactly the place the panel will take.
 */
const PanelDrag = (() => {
    const THRESHOLD = 6;
    const EDGE = 26;                 // px along the window's edge: a new outermost column
    // Where in a card (or in the editor) a drop means what, as fractions from its edges.
    const CARD = { beside: 0.2, stack: 0.28 };
    const EDITOR = { side: 0.25, bottom: 0.3 };
    const ZONE_NAMES = { left: 'Left', right: 'Right', bottom: 'Bottom' };
    const NOT_A_HANDLE = 'button, input, select, textarea, a, .test-nav';

    let drag = null;

    /** Makes an element a handle of a view: drag it to move the panel, right-click for its menu. */
    function bind(handle, view, { when = () => true } = {}) {
        handle.classList.add('dock-handle');
        // A handle may itself be a button (the panel icons); controls inside one are not handles.
        const onControl = target => { const control = target.closest(NOT_A_HANDLE); return control && control !== handle; };
        handle.addEventListener('pointerdown', event => {
            if (event.button !== 0 || !when() || onControl(event.target)) return;
            start(event, view, handle);
        });
        handle.addEventListener('contextmenu', event => {
            if (!when() || onControl(event.target)) return;
            event.preventDefault();
            event.stopPropagation();
            openContextMenu(event, menuFor(view));
        });
    }

    function start(event, view, handle) {
        const origin = { x: event.clientX, y: event.clientY };
        const move = ev => {
            // Let go outside the window: no pointerup came, and the pointer is back with no button
            // held. The drag ends there, moving nothing, instead of sticking to the pointer.
            if ((ev.buttons & 1) === 0) { stop(false); return; }
            if (!drag) {
                if (Math.hypot(ev.clientX - origin.x, ev.clientY - origin.y) < THRESHOLD) return;
                begin(view, handle);
            }
            drag.x = ev.clientX;
            drag.y = ev.clientY;
            if (!drag.frame) drag.frame = requestAnimationFrame(paint);
        };
        const stop = commit => {
            document.removeEventListener('pointermove', move);
            document.removeEventListener('pointerup', up);
            document.removeEventListener('pointercancel', cancel);
            document.removeEventListener('keydown', key, true);
            window.removeEventListener('blur', cancel);
            if (drag) end(commit);
        };
        const up = ev => {
            // Where it was let go, not where the last move event (they are merged) was seen.
            if (drag) { drag.x = ev.clientX; drag.y = ev.clientY; }
            stop(true);
        };
        const cancel = () => stop(false);
        const key = ev => {
            if (ev.key !== 'Escape' || !drag) return;
            ev.preventDefault();
            ev.stopPropagation();
            stop(false);
        };
        document.addEventListener('pointermove', move);
        document.addEventListener('pointerup', up);
        document.addEventListener('pointercancel', cancel);
        document.addEventListener('keydown', key, true);
        window.addEventListener('blur', cancel);
    }

    function begin(view, handle) {
        const rect = el => el.getBoundingClientRect();
        const workspace = document.querySelector('.content-wrapper');
        drag = {
            view, frame: 0, target: null, handle,
            workspace: rect(workspace),
            editor: rect(document.querySelector('.content-wrapper > .main')),
            cards: Dock.cards.map(card => ({
                ...card,
                box: rect(card.card),
                laneBox: rect(card.laneEl),
                headBox: card.head.hidden ? null : rect(card.head),
                tabBoxes: card.head.hidden ? [] : card.tabs.filter(tab => card.head.contains(DOCK_VIEWS[tab].tab)).map(tab => ({ view: tab, box: rect(DOCK_VIEWS[tab].tab) }))
            })),
            ghost: Object.assign(document.createElement('div'), { className: 'dock-ghost' }),
            preview: Object.assign(document.createElement('div'), { className: 'dock-preview' })
        };
        const icon = `<svg class="ico" aria-hidden="true"><use href="#i-${DOCK_VIEWS[view].icon}"/></svg>`;
        drag.ghost.innerHTML = icon;
        drag.ghost.append(Object.assign(document.createElement('span'), { textContent: DOCK_VIEWS[view].title }));
        drag.label = document.createElement('span');
        drag.preview.append(drag.label);
        document.body.append(drag.preview, drag.ghost);
        document.body.classList.add('dock-dragging');
        handle?.classList.add('dock-drag-source');   // the panel being moved, dimmed in place
        getSelection()?.removeAllRanges();
    }

    function paint() {
        if (!drag) return;
        drag.frame = 0;
        drag.ghost.style.transform = `translate(${drag.x + 12}px, ${drag.y + 12}px)`;
        const found = targetAt(drag.x, drag.y);
        // Asking the model is the only real work; skip it while the pointer stays in one place.
        if (found?.key === drag.target?.key) return;
        drag.target = found && DockModel.canMove(Dock.layout, drag.view, found.to) ? found : found && { ...found, refused: true };
        const usable = drag.target && !drag.target.refused;
        drag.preview.classList.toggle('on', !!usable);
        drag.ghost.classList.toggle('refused', !usable);
        if (!usable) return;
        const { x, y, width, height } = found.box;
        Object.assign(drag.preview.style, { left: x + 'px', top: y + 'px', width: width + 'px', height: height + 'px' });
        drag.label.textContent = found.label;
    }

    function end(commit) {
        const { view, target, preview, ghost, frame, handle } = drag;
        if (frame) { cancelAnimationFrame(frame); }
        // The last pointer position may not have been painted yet.
        const found = commit && targetAt(drag.x, drag.y);
        const moved = found && found.key === target?.key ? target : found;
        drag = null;
        preview.remove();
        ghost.remove();
        document.body.classList.remove('dock-dragging');
        handle?.classList.remove('dock-drag-source');
        // The press that started the drag must not also click the handle.
        const swallow = ev => { ev.preventDefault(); ev.stopPropagation(); };
        window.addEventListener('click', swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener('click', swallow, true), 0);
        if (moved && !moved.refused) Dock.move(view, moved.to);
    }

    const inside = (box, x, y) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    const part = (box, left, top, width, height) => ({
        x: box.left + box.width * left, y: box.top + box.height * top, width: box.width * width, height: box.height * height
    });

    /** The drop at a point: { key, box (the preview), label, to (a DockModel.move target) }, or null. */
    function targetAt(x, y) {
        const { workspace, editor, cards } = drag;
        if (!inside(workspace, x, y)) return null;
        const layout = Dock.layout;

        for (const [index, card] of cards.entries()) {
            if (!inside(card.box, x, y)) continue;
            const tabAt = position => ({
                key: `tab:${index}:${position ?? ''}`, label: 'Add as a tab', box: part(card.box, 0, 0, 1, 1),
                to: { group: card.group, index: position }
            });
            if (card.headBox && inside(card.headBox, x, y)) {
                const before = card.tabBoxes.find(tab => x < tab.box.left + tab.box.width / 2);
                return tabAt(before ? card.group.tabs.indexOf(before.view) : card.group.tabs.length);
            }
            const rx = (x - card.box.left) / card.box.width;
            const ry = (y - card.box.top) / card.box.height;
            if (card.zone === 'bottom') {
                if (rx > CARD.beside && rx < 1 - CARD.beside) return tabAt();
                const after = rx > 0.5;
                return { key: `beside:${index}:${after}`, label: 'Side by side', box: part(card.box, after ? 0.5 : 0, 0, 0.5, 1), to: { stack: card.group, after } };
            }
            if (ry < CARD.stack || ry > 1 - CARD.stack) {
                const after = ry > 0.5;
                return { key: `stack:${index}:${after}`, label: after ? 'Below' : 'Above', box: part(card.box, 0, after ? 0.5 : 0, 1, 0.5), to: { stack: card.group, after } };
            }
            if (rx < CARD.beside || rx > 1 - CARD.beside) {
                const after = rx > 0.5;
                return {
                    key: `lane:${index}:${after}`, label: 'New column', box: part(card.laneBox, after ? 0.5 : 0, 0, 0.5, 1),
                    to: { zone: card.zone, index: card.laneIndex + (after ? 1 : 0) }
                };
            }
            return tabAt();
        }

        if (x < workspace.left + EDGE) return edge('left', 0);
        if (x > workspace.right - EDGE) return edge('right', layout.right.length);
        if (y > workspace.bottom - EDGE) return below();
        if (!inside(editor, x, y)) return null;
        const rx = (x - editor.left) / editor.width;
        const ry = (y - editor.top) / editor.height;
        // The bottom corners belong to whichever edge is nearer.
        const side = Math.min(rx, 1 - rx) / EDITOR.side;
        const floor = (1 - ry) / EDITOR.bottom;
        if (Math.min(side, floor) >= 1) return null;
        if (floor < side) return below();
        return rx < 0.5 ? edge('left', layout.left.length) : edge('right', 0);
    }

    function edge(zone, index) {
        const { editor, workspace } = drag;
        const width = Math.min(Dock.layout.widths[drag.view] || DOCK_VIEWS[drag.view].width, editor.width / 2);
        const outer = (zone === 'left') === (index === 0);
        const box = outer && Dock.layout[zone].length ? workspace : editor;
        return {
            key: `edge:${zone}:${index}`, label: ZONE_NAMES[zone], to: { zone, index },
            box: { x: zone === 'left' ? box.left : box.right - width, y: editor.top, width, height: editor.height }
        };
    }

    /** Under the editor: a tab of the bottom panel, or a new bottom panel when there is none. */
    function below() {
        const { editor, cards } = drag;
        const card = cards.find(item => item.zone === 'bottom');
        const group = Dock.layout.bottom[0]?.groups[0];
        return {
            key: 'below', label: ZONE_NAMES.bottom,
            to: group ? { group } : { zone: 'bottom' },
            box: card ? part(card.box, 0, 0, 1, 1) : part(editor, 0, 1 - EDITOR.bottom, 1, EDITOR.bottom)
        };
    }

    // ------------------------------------------------------------------- menu
    function menuFor(view) {
        const zone = DockModel.find(Dock.layout, view).zone;
        const icon = name => `<svg class="ico" width="14" height="14" aria-hidden="true"><use href="#i-${name}"/></svg>`;
        return [
            ...DockModel.ZONES.map(other => ({
                icon: other === zone ? icon('check') : '', label: `Move to the ${other === 'bottom' ? 'bottom' : other + ' side'}`,
                disabled: other === zone, action: () => Dock.moveToZone(view, other)
            })),
            { divider: true },
            { icon: icon('x'), label: 'Hide this panel', action: () => Dock.close(view) },
            { icon: icon('layout-duo'), label: 'Layouts…', action: () => showLayoutPicker() }
        ];
    }

    return { bind, get active() { return !!drag; } };
})();
