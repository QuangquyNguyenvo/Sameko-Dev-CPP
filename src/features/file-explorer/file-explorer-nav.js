/**
 * File Explorer — using the tree: its event listeners, keyboard navigation, moving files by drag
 * and drop, and following changes on disk.
 * Part of the FileExplorer object; loaded after file-explorer.js (see index.html).
 */

Object.assign(FileExplorer, {
    /** One set of listeners on the tree for every row, also for rows drawn later. */
    bindTree() {
        const tree = this.elements.tree;
        const rowOf = e => e.target.closest?.('.explorer-item');
        tree.tabIndex = 0;
        tree.setAttribute('role', 'tree');

        tree.addEventListener('click', e => { const row = rowOf(e); if (row) this.onRowClick(row, e); });
        tree.addEventListener('dblclick', e => {
            const row = rowOf(e);
            if (row && !row.matches('.folder, .approach, .build-file')) this.openFile(row.dataset.path, true);
        });
        tree.addEventListener('contextmenu', e => {
            const row = rowOf(e);
            if (row) this.onRowMenu(row, e);
            else if (this.currentFolder && e.target.matches('.explorer-tree, .explorer-fill, .explorer-items, .explorer-files-section, .explorer-empty')) {
                e.preventDefault();
                this.showTreeMenu(e);
            }
        });
        // The empty part: nothing selected, so that new files go into the open folder.
        tree.addEventListener('click', e => { if (e.target.matches('.explorer-tree, .explorer-fill')) this.clearSelection(); });
        // A name cut short with "…" shows in full on hover; whole names keep the row's own tooltip.
        tree.addEventListener('mouseover', e => {
            const name = e.target.closest?.('.explorer-item-name');
            if (!name) return;
            // removeAttribute, not title = '': an empty title hides the row's note tooltip too.
            if (name.scrollWidth > name.clientWidth) name.title = name.textContent;
            else name.removeAttribute('title');
        });
        this.bindRowActions(tree);
        tree.addEventListener('keydown', e => this.onTreeKey(e));
        this.bindTreeDrag(tree);

        window.electronAPI?.onFoldersChanged?.(() => { if (this.isOpen) this.refreshTree(); });
    },

    onRowClick(row, e) {
        const path = row.dataset.path;
        const button = e.target.closest('[data-row-action]');
        if (button) {
            this.promptNew(button.dataset.rowAction, path);
            return;
        }
        if (e.target.closest('.explorer-file-arrow')) {
            this.toggleFileExpansion(path);
            return;
        }
        if (e.target.classList.contains('explorer-mark-btn')) {
            this.cycleStatus(path);
            return;
        }
        if (e.target.closest('[data-upsolve-remove]')) {
            this.removeUpsolve(path);
            this.saveState();
            this.renderTree();
            return;
        }
        this.selectRow(row);
        this.activateRow(row);
    },

    onRowMenu(row, e) {
        const path = row.dataset.path;
        const { problemId, approachId } = row.dataset;
        e.preventDefault();
        this.selectRow(row);
        if (row.classList.contains('folder')) this.showFolderRowMenu(e, path);
        else if (row.classList.contains('approach')) {
            if (row.classList.contains('cp-approach') && problemId) this.showContestApproachContextMenu(e, path, problemId, approachId);
            else this.showApproachContextMenu(e, path, approachId);
        } else if (this.displayMode === 'contest' && problemId) this.showContestFileContextMenu(e, path, problemId);
        else this.showFileMenu(e, path);
    },

    /** New File and New Folder on the folder under the pointer: one pair, moved from row to row. */
    bindRowActions(tree) {
        const actions = document.createElement('span');
        actions.className = 'explorer-row-actions';
        for (const [kind, icon, title] of [['file', 'file-plus', 'New File'], ['folder', 'folder-plus', 'New Folder']]) {
            const button = document.createElement('button');
            button.type = 'button';
            button.title = title;
            button.dataset.rowAction = kind;
            button.innerHTML = this.menuIcon(icon);
            actions.append(button);
        }
        tree.addEventListener('pointerover', e => {
            const row = e.target.closest?.('.explorer-files-section .explorer-item.folder');
            if (row && actions.parentElement !== row) row.append(actions);
        });
    },

    clearSelection() {
        for (const el of this.elements.tree.querySelectorAll('.explorer-item.selected')) el.classList.remove('selected');
        this.selectedFilePath = null;
        this.selectedApproach = null;
    },

    /** What a click or Enter on a row does. */
    activateRow(row) {
        const path = row.dataset.path;
        const { problemId, approachId } = row.dataset;
        if (row.classList.contains('approach')) {
            // Contest mode keeps approaches in .sameko.
            if (row.classList.contains('cp-approach') && problemId) this.loadApproachFromMeta(problemId, approachId, path);
            else this.switchToApproach(path, approachId);
        } else if (row.classList.contains('folder')) {
            this.toggleFolder(path);
        } else if (!row.classList.contains('companion') && !row.classList.contains('build-file')) {
            // Compiler output is binary, so it is never opened.
            this.openFile(path);
            if (this.displayMode === 'contest' && problemId) this.SessionTimer.onFileOpen(problemId);
        }
    },

    // -------------------------------------------------------------- selection
    selectRow(row, { reveal = false } = {}) {
        for (const el of this.elements.tree.querySelectorAll('.explorer-item.selected')) el.classList.remove('selected');
        row.classList.add('selected');
        this.selectedFilePath = row.dataset.path;
        this.selectedApproach = row.dataset.approachId || null;
        if (reveal) row.scrollIntoView({ block: 'nearest' });
    },

    rows() {
        return [...this.elements.tree.querySelectorAll('.explorer-item')];
    },

    selectedRow() {
        return this.rows().find(row => row.classList.contains('selected'));
    },

    /** After a redraw: the same row selected, the cut file still dimmed, unsaved files dotted. */
    restoreRowMarks() {
        this.markModified();
        if (!this.selectedFilePath) return;
        const all = this.rows();
        const rows = all.filter(row => row.dataset.path === this.selectedFilePath);
        // The row in the tree rather than the same file pinned or recent.
        (rows.find(row => (row.dataset.approachId || null) === this.selectedApproach && row.closest('.explorer-files-section')) || rows[0])?.classList.add('selected');
        const cut = this.clipboardFile?.mode === 'cut' ? this.clipboardFile.path : null;
        for (const row of all) if (cut || row.classList.contains('cut')) row.classList.toggle('cut', row.dataset.path === cut);
    },

    // --------------------------------------------------------------- keyboard
    onTreeKey(e) {
        if (e.ctrlKey || e.metaKey || e.altKey || e.target !== this.elements.tree) return;
        const rows = this.rows();
        if (!rows.length) return;
        const at = rows.findIndex(row => row.classList.contains('selected'));
        const row = rows[at];
        const go = index => this.selectRow(rows[Math.max(0, Math.min(rows.length - 1, index))], { reveal: true });
        const depth = el => parseFloat(el.style.paddingLeft) || 0;

        switch (e.key) {
            case 'ArrowDown': go(at + 1); break;
            case 'ArrowUp': go(at < 0 ? rows.length - 1 : at - 1); break;
            case 'Home': go(0); break;
            case 'End': go(rows.length - 1); break;
            case 'ArrowRight':
                if (!row) go(0);
                else if (row.matches('.folder:not(.expanded)')) this.toggleFolder(row.dataset.path);
                else if (row.matches('.has-children:not(.expanded)')) this.toggleFileExpansion(row.dataset.path);
                else if (row.classList.contains('expanded')) go(at + 1);
                break;
            case 'ArrowLeft':
                if (!row) break;
                if (row.matches('.folder.expanded')) this.toggleFolder(row.dataset.path);
                else if (row.matches('.has-children.expanded')) this.toggleFileExpansion(row.dataset.path);
                else {
                    for (let i = at - 1; i >= 0; i--) {
                        if (depth(rows[i]) < depth(row)) { go(i); break; }
                    }
                }
                break;
            case 'Enter': if (row) this.activateRow(row); break;
            // Opens the file and stays here, to look through several.
            case ' ': if (row) { this.activateRow(row); setTimeout(() => this.elements.tree.focus({ preventScroll: true }), 60); } break;
            case 'F2': if (row?.matches('.file:not(.build-file), .folder')) this.promptRename(row.dataset.path); break;
            case 'Escape':
                // Puts a cut file back.
                if (!this.clipboardFile) return;
                this.clipboardFile = null;
                this.restoreRowMarks();
                break;
            default:
                if (e.key.length !== 1 || !this.typeAhead(e.key, rows, at)) return;
        }
        e.preventDefault();
        e.stopPropagation();
    },

    /** Letters typed in a row jump to the next name that starts with them. */
    typeAhead(letter, rows, at) {
        const now = Date.now();
        this._typed = (now - (this._typedAt || 0) < 700 ? this._typed : '') + letter.toLowerCase();
        this._typedAt = now;
        const name = row => row.querySelector('.explorer-item-name')?.textContent.trim().toLowerCase() || '';
        const from = this._typed.length > 1 ? Math.max(0, at) : at + 1;
        for (let i = 0; i < rows.length; i++) {
            const row = rows[(from + i) % rows.length];
            if (!name(row).startsWith(this._typed)) continue;
            this.selectRow(row, { reveal: true });
            return true;
        }
        return false;
    },

    collapseAll() {
        this.expandedFolders.clear();
        this.expandedFiles.clear();
        this.saveState();
        this.refreshTree({ filesChanged: false });
    },

    // ---------------------------------------------------------- drag and drop
    bindTreeDrag(tree) {
        let dragged = null;   // { path, folder }
        let over = null;
        let opening = 0;
        const mark = target => {
            if (target?.el === over) return;
            clearTimeout(opening);
            over?.classList.remove('drop-into');
            over = target?.el || null;
            over?.classList.add('drop-into');
            // Resting on a closed folder opens it.
            if (over?.matches('.folder:not(.expanded)')) opening = setTimeout(() => this.toggleFolder(target.path), 700);
        };
        /** The folder a drop would go into: the one under the pointer, or the one that holds the file there. */
        const targetOf = e => {
            if (!dragged) return null;
            const files = e.target.closest?.('.explorer-files-section');
            if (!files && !e.target.matches?.('.explorer-tree, .explorer-fill')) return null;
            const root = this.norm(this.currentFolder);
            const row = files && e.target.closest('.explorer-item');
            const path = !row ? root : row.classList.contains('folder') ? row.dataset.path : this.dirOf(row.dataset.path);
            if (path === this.dirOf(dragged.path) || path === dragged.path || path.startsWith(dragged.path + '/')) return null;
            const el = path === root ? tree.querySelector('.explorer-items') : this.rows().find(other => other.matches('.folder') && other.dataset.path === path);
            return el ? { path, el } : null;
        };

        tree.addEventListener('mousedown', e => {
            const row = e.target.closest?.('.explorer-item.file, .explorer-files-section .explorer-item.folder');
            if (row) row.draggable = !e.target.closest('.explorer-name-box');
        });
        tree.addEventListener('dragstart', e => {
            const row = e.target.closest?.('.explorer-item.file, .explorer-files-section .explorer-item.folder');
            if (!row?.dataset.path) return;
            const folder = row.classList.contains('folder');
            dragged = { path: this.norm(row.dataset.path), folder };
            // Only a file can be dropped on the editor or a collection.
            e.dataTransfer.setData(folder ? 'text/explorer-folder' : 'text/explorer-path', row.dataset.path);
            e.dataTransfer.effectAllowed = folder ? 'move' : 'copyMove';
            row.classList.add('dragging');
            const ghost = this._createDragGhost(row);
            document.body.appendChild(ghost);
            e.dataTransfer.setDragImage(ghost, 12, 12);
            setTimeout(() => ghost.remove(), 0);
            if (!folder) for (const group of tree.querySelectorAll('.cat-group')) group.classList.add('drag-target-hint');
        });
        tree.addEventListener('dragend', () => {
            dragged = null;
            mark(null);
            for (const row of tree.querySelectorAll('.dragging')) row.classList.remove('dragging');
            for (const group of tree.querySelectorAll('.cat-group')) group.classList.remove('drag-target-hint');
            for (const zone of tree.querySelectorAll('.cat-drop-zone')) zone.classList.remove('visible');
        });
        tree.addEventListener('dragover', e => {
            const target = targetOf(e);
            mark(target);
            if (!target) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
        });
        tree.addEventListener('dragleave', e => { if (!tree.contains(e.relatedTarget)) mark(null); });
        tree.addEventListener('drop', async e => {
            const target = targetOf(e);
            const { path, folder } = dragged || {};
            mark(null);
            if (!target) return;
            e.preventDefault();
            e.stopPropagation();
            const ok = await showConfirmDialog({
                title: folder ? 'Move Folder' : 'Move File',
                message: I18n.t('Move {0} into {1}?', this.baseOf(path), this.baseOf(target.path)),
                confirmText: 'Move'
            });
            if (ok) await this.transferFile(path, target.path, 'cut');
        });
    },

    // ----------------------------------------------------------- disk changes
    /** Watches what the tree shows; nothing while it is hidden. */
    watchShownFolders() {
        const root = this.isOpen && this.currentFolder ? this.currentFolder : null;
        const prefix = (root || '').replace(/\\/g, '/') + '/';
        const open = root ? [root, ...[...this.expandedFolders].filter(p => p.replace(/\\/g, '/').startsWith(prefix))] : [];
        window.electronAPI?.watchFolders?.(root, open).catch(() => { });
    },
});
