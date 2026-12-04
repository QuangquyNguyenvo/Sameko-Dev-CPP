/**
 * Sameko Dev C++ IDE - renderer: dragging files over the editor (open, split, swap panes) and the
 * tab strip (reorder, open).
 *
 * One of the plain <script> files sharing one global scope, loaded by index.html in a fixed order
 * (see CODEBASE.md); nothing here may run at load time that needs a function from a later file.
 *
 * HTML drag and drop: tabs and explorer rows can also be dropped on collections and folders, and
 * the system's files only come that way. While a drag we know is under way an invisible catcher
 * covers the editor, so Monaco never sees it; nothing exists in between. Rectangles are measured
 * once per drag, so dragover reads no layout.
 */
const EditorDrop = (() => {
    const TAB = 'application/x-sameko-tab';
    const ROW = 'text/explorer-path';        // a file row of the explorer
    const ITEM = 'text/cat-item';            // a file of a collection: {catId, filePath}
    const EDGE = 0.27;                       // of the editor: its edge zones when not split
    const CROSS = 0.24;                      // the same for turning a split the other way
    const LABELS = { left: 'Split Left', right: 'Split Right', top: 'Split Up', bottom: 'Split Down' };

    let source = null;    // the drag that started in the app: { tabId } or { path }
    let drag = null;

    /** 'app' (a tab or a file of the explorer), 'files' (from the system) or null. */
    function kindOf(data) {
        const types = data?.types || [];
        if ([TAB, ROW, ITEM].some(type => types.includes(type))) return 'app';
        return types.includes('Files') ? 'files' : null;
    }

    /** What an app drag carries; only readable in dragstart and drop. */
    function readSource(data) {
        const tabId = data.getData(TAB);
        if (tabId) return { tabId };
        let path = data.getData(ROW);
        if (!path) { try { path = JSON.parse(data.getData(ITEM)).filePath; } catch (_) { } }
        return path ? { path } : null;
    }

    const sourceTabId = from => from && (from.tabId || App.tabs.find(t => t.path && from.path && pathKey(t.path) === pathKey(from.path))?.id);

    // ------------------------------------------------------------- one drag
    function begin(kind) {
        drag = {
            kind, frame: 0, x: 0, y: 0, target: null,
            catcher: Object.assign(document.createElement('div'), { className: 'editor-drop' }),
            preview: Object.assign(document.createElement('div'), { className: 'dock-preview' }),
            label: document.createElement('span')
        };
        drag.preview.append(drag.label);
        measure();
        drag.catcher.addEventListener('dragover', over);
        drag.catcher.addEventListener('dragleave', () => paint(null));
        drag.catcher.addEventListener('drop', drop);
        document.body.append(drag.catcher, drag.preview);
        for (const [target, type, listener] of WHILE_DRAGGING) target.addEventListener(type, listener, true);
    }

    function measure() {
        if (!drag) return;
        const editors = document.getElementById('editors-container').getBoundingClientRect();
        const open = editors.width > 0;
        drag.box = open ? editors : document.querySelector('.content-wrapper > .main').getBoundingClientRect();
        drag.panes = open && App.isSplit
            ? [1, 2].map(n => document.getElementById('editor-pane-' + n).getBoundingClientRect()) : null;
        drag.canSplit = open && App.tabs.length > 0;
        const { left, top, width, height } = drag.box;
        Object.assign(drag.catcher.style, { left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px' });
    }

    function end() {
        if (!drag) return;
        if (drag.frame) cancelAnimationFrame(drag.frame);
        drag.catcher.remove();
        drag.preview.remove();
        drag = null;
        for (const [target, type, listener] of WHILE_DRAGGING) target.removeEventListener(type, listener, true);
        TabStripDrop.clear();
    }

    // Every way a drag can end. Mouse moves are not sent during one, so seeing one means it is over
    // (dragend is lost when the dragged row or tab was redrawn meanwhile).
    const WHILE_DRAGGING = [
        [window, 'dragend', () => end()],
        [window, 'drop', event => { if (event.target !== drag?.catcher) end(); }],
        [window, 'dragleave', event => { if (!event.relatedTarget) end(); }],
        [window, 'mousemove', event => { if (!event.buttons) end(); }],
        [window, 'blur', event => { if (event.target === window) end(); }],
        [window, 'resize', () => measure()],
        [window, 'keydown', event => { if (event.key === 'Escape') end(); }]
    ];

    /** The drop at a point: { key, box (the preview), label, and side, pane or whole for placeTab }. */
    function targetAt(x, y) {
        const { box, panes } = drag;
        const part = (key, left, top, width, height, more) => ({
            key, ...more, box: { x: box.left + box.width * left, y: box.top + box.height * top, width: box.width * width, height: box.height * height }
        });
        const half = side => part(side, side === 'right' ? 0.5 : 0, side === 'bottom' ? 0.5 : 0,
            side === 'left' || side === 'right' ? 0.5 : 1, side === 'top' || side === 'bottom' ? 0.5 : 1, { side, label: LABELS[side] });

        const fx = (x - box.left) / box.width;
        const fy = (y - box.top) / box.height;
        const sides = { left: fx, right: 1 - fx, top: fy, bottom: 1 - fy };
        const nearest = (names, limit) => names.filter(name => sides[name] < limit).sort((a, b) => sides[a] - sides[b])[0];

        if (!drag.canSplit) return part('open', 0, 0, 1, 1, { label: 'Open here' });
        if (!panes) {
            const side = nearest(['left', 'right', 'top', 'bottom'], EDGE);
            return side ? half(side) : part('open', 0, 0, 1, 1, { label: 'Open here' });
        }
        const stacked = App.splitDirection === 'column';
        const side = nearest(stacked ? ['left', 'right'] : ['top', 'bottom'], CROSS);
        if (side) return half(side);
        const pane = (stacked ? y < panes[1].top : x < panes[1].left) ? 1 : 2;
        const { left, top, width, height } = panes[pane - 1];
        const id = drag.kind === 'app' && sourceTabId(source);
        const [here, there] = pane === 1 ? [App.activeTabId, App.splitTabId] : [App.splitTabId, App.activeTabId];
        // A tab on screen: the middle gives it the whole editor again, the outer thirds are the panes.
        if (source?.tabId && (id === here || id === there)) {
            const depth = stacked ? (y - top) / height : (x - left) / width;
            if ((pane === 1 ? depth : 1 - depth) > 1 / 3) return part('whole', 0, 0, 1, 1, { whole: true, label: 'Close Split' });
        }
        const swaps = id && id === there && id !== here;
        return { key: 'pane' + pane, pane, label: swaps ? 'Swap Editors' : 'Open in this pane', box: { x: left, y: top, width, height } };
    }

    function over(event) {
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = drag.kind === 'files' ? 'copy' : 'move';
        drag.x = event.clientX;
        drag.y = event.clientY;
        if (!drag.frame) drag.frame = requestAnimationFrame(() => { drag.frame = 0; paint(targetAt(drag.x, drag.y)); });
    }

    function paint(target) {
        if (!drag) return;
        if (!target && drag.frame) { cancelAnimationFrame(drag.frame); drag.frame = 0; }
        if (target?.key === drag.target?.key) return;
        const { preview, label } = drag;
        // It appears in place and then glides from one place to the next.
        preview.style.transition = drag.target ? '' : 'opacity 0.1s';
        drag.target = target;
        preview.classList.toggle('on', !!target);
        if (!target) return;
        const { x, y, width, height } = target.box;
        Object.assign(preview.style, { left: x + 'px', top: y + 'px', width: width + 'px', height: height + 'px' });
        label.textContent = target.label;
    }

    function drop(event) {
        event.preventDefault();
        event.stopPropagation();
        const target = targetAt(event.clientX, event.clientY);
        const from = drag.kind === 'app' ? readSource(event.dataTransfer) : null;
        const paths = drag.kind === 'files' ? droppedPaths(event.dataTransfer) : from?.path ? [from.path] : [];
        end();
        if (from?.tabId) place(from.tabId, target, panesNow());
        else openAt(paths, target);
    }

    async function place(tabId, target, was) {
        try { await ensureMonaco(); } catch (_) { }   // logged there; the file still opens
        placeTab(tabId, target, was);
    }

    /** Opens the files in order; the first one that opens goes to the target. */
    async function openAt(paths, target) {
        if (!target.side && !target.pane) {
            for (const path of paths) await openFileFromPath(path);
            return;
        }
        const was = panesNow();
        for (const path of paths) await openFileFromPath(path);
        const first = paths.map(path => App.tabs.find(t => t.path && pathKey(t.path) === pathKey(path))).find(Boolean);
        if (first) await place(first.id, target, was);
    }

    /** The system files of a drop; must be read before anything asynchronous. */
    function droppedPaths(data) {
        return [...new Set(Array.from(data.files, file => window.electronAPI?.getPathForFile?.(file) || '').filter(Boolean))];
    }

    document.addEventListener('dragstart', event => {
        source = kindOf(event.dataTransfer) === 'app' ? readSource(event.dataTransfer) : null;
        // Build output is binary, so it is never opened.
        if (source && event.target.closest?.('.build-file')) source.binary = true;
    });
    document.addEventListener('dragenter', event => {
        const kind = !drag && kindOf(event.dataTransfer);
        if (!kind || (kind === 'app' && source?.binary)) return;
        begin(kind);
    }, true);

    return {
        kindOf, readSource, droppedPaths,
        /** The catcher handles this event itself. */
        owns: event => !!drag && event.target === drag.catcher
    };
})();

// ============================================================================
// TAB STRIP
// ============================================================================
/** Dragging tabs along the strip, and files of the explorer onto it. */
const TabStripDrop = (() => {
    let container;
    let dragged = null;      // id of the dragged tab
    let boxes = null;        // the tabs' places, measured once per drag
    let frame = 0;
    let marked = null;

    function mark(el, cls) {
        if (marked?.el === el && marked?.cls === cls) return;
        marked?.el.classList.remove(marked.cls);
        marked = el ? { el, cls } : null;
        el?.classList.add(cls);
    }

    function clear() {
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        mark(null);
        dragged = null;
        boxes = null;
        container?.querySelector('.tab.dragging')?.classList.remove('dragging');
    }

    /** The tab a drop at x goes before; undefined: after the last. */
    function tabAfter(x) {
        // The strip is redrawn when a tab changes, also during a drag.
        if (!boxes || boxes.some(box => !box.el.isConnected)) {
            boxes = [...container.querySelectorAll('.tab')].map(el => {
                const { left, width } = el.getBoundingClientRect();
                return { el, middle: left + width / 2 };
            });
        }
        return boxes.find(box => box.el.dataset.id !== dragged && x < box.middle)?.el;
    }

    const accepts = event => !!dragged || EditorDrop.kindOf(event.dataTransfer) === 'app';

    function over(event) {
        if (!accepts(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        const x = event.clientX;
        if (frame) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            const after = tabAfter(x);
            const last = container.lastElementChild;
            if (after) mark(after, 'drag-over-left');
            else if (last && last.dataset.id !== dragged) mark(last, 'drag-over-right');
            else mark(null);
        });
    }

    function move(id, beforeId) {
        const from = App.tabs.findIndex(t => t.id === id);
        if (from === -1 || id === beforeId) return;
        const [tab] = App.tabs.splice(from, 1);
        const to = App.tabs.findIndex(t => t.id === beforeId);
        App.tabs.splice(to === -1 ? App.tabs.length : to, 0, tab);
        renderTabs();
        scheduleSessionSave();
    }

    async function drop(event) {
        if (!accepts(event)) return;
        event.preventDefault();
        const from = EditorDrop.readSource(event.dataTransfer);
        const beforeId = tabAfter(event.clientX)?.dataset.id;
        clear();
        if (from?.tabId) move(from.tabId, beforeId);
        if (!from?.path || (window.FileExplorer?.isBuildOutput?.(from.path.split(/[/\\]/).pop(), false))) return;
        const known = new Set(App.tabs);
        await openFileFromPath(from.path);
        const tab = App.tabs.find(t => !known.has(t));
        if (tab) move(tab.id, beforeId);
    }

    function init() {
        container = document.getElementById('tabs-container');
        const strip = container.closest('.tabs-wrap');
        container.addEventListener('dragstart', event => {
            const tab = event.target.closest?.('.tab');
            if (!tab) return;
            dragged = tab.dataset.id;
            boxes = null;
            event.dataTransfer.effectAllowed = 'move';
            // A type of our own, so nothing takes the drop as text.
            event.dataTransfer.setData('application/x-sameko-tab', dragged);
            event.dataTransfer.setDragImage(tab, tab.offsetWidth / 2, tab.offsetHeight / 2);
            tab.classList.add('dragging');
            // The strip may be redrawn during the drag; the event still reaches the old element.
            tab.addEventListener('dragend', clear, { once: true });
        });
        container.addEventListener('scroll', () => { boxes = null; }, { passive: true });
        strip.addEventListener('dragover', over);
        strip.addEventListener('dragleave', event => {
            if (strip.contains(event.relatedTarget)) return;
            if (frame) cancelAnimationFrame(frame);
            frame = 0;
            mark(null);
        });
        strip.addEventListener('drop', drop);
    }

    return { init, clear };
})();

function initTabDrag() {
    TabStripDrop.init();
}
