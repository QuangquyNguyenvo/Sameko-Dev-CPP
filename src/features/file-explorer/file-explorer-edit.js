/**
 * File Explorer — working in the tree: naming files in place (new, rename), opening folders and the
 * folder menu, following the file in the editor, and the right-click menus of files and folders.
 * Part of the FileExplorer object; loaded after file-explorer-menus.js (see index.html).
 */

Object.assign(FileExplorer, {
    norm(path) { return String(path || '').replace(/\\/g, '/').replace(/\/+$/, ''); },
    dirOf(path) { return this.norm(path).replace(/\/[^/]*$/, ''); },
    baseOf(path) { return this.norm(path).split('/').pop(); },

    /** Where something new goes: the selected folder, the folder of the selected file, else the open folder. */
    targetFolder() {
        const row = this.selectedRow();
        if (!row?.closest('.explorer-files-section')) return this.norm(this.currentFolder);
        return row.classList.contains('folder') ? row.dataset.path : this.dirOf(row.dataset.path);
    },

    /** What the tree has read of a folder, with the files grouped under another one. */
    entriesOf(dir) {
        const root = this.norm(this.currentFolder);
        let list = this.tree;
        if (dir !== root) {
            for (const part of dir.slice(root.length + 1).split('/')) list = list?.find(entry => entry.isDirectory && entry.name === part)?.children;
        }
        return (list || []).flatMap(entry => [entry, ...(entry.companions || [])]);
    },

    /** Opens the folders down to `dir`, so that what is in it has rows. */
    async expandTo(dir) {
        const root = this.norm(this.currentFolder);
        let changed = this.filesFolded();
        this.filesSectionCollapsed = false;
        if (changed) this.filesSectionOpened = true;
        for (let at = dir; at.startsWith(root + '/'); at = this.dirOf(at)) {
            if (this.expandedFolders.has(at)) continue;
            this.expandedFolders.add(at);
            changed = true;
        }
        if (!changed) return;
        this.tree = await this.loadDirectory(this.currentFolder);
        this.renderTree();
        this.saveState();
        this.watchShownFolders();
    },

    /** The element that holds the rows of a folder. */
    folderRows(dir) {
        const files = this.elements.tree.querySelector('.explorer-files-section');
        if (dir === this.norm(this.currentFolder)) return files?.querySelector('.explorer-items');
        const row = [...files.querySelectorAll('.explorer-item.folder')].find(el => el.dataset.path === dir);
        return row?.nextElementSibling?.matches('.explorer-children') ? row.nextElementSibling : null;
    },

    // ---------------------------------------------------------------- names
    /** Why a name cannot be used in a folder, or ''. `own` is the name it has now. */
    nameProblem(name, dir, own = '') {
        if (/[<>:"|?*\\\u0000-\u001f]/.test(name) || /(^|\/)\.{0,2}(\/|$)/.test(name) || /[. ]$/.test(name)) return I18n.t('This name cannot be used.');
        const taken = this.entriesOf(dir).find(entry => entry.name.toLowerCase() === name.toLowerCase() && entry.name !== own);
        return taken ? I18n.t('{0} already exists here.', taken.name) : '';
    },

    /**
     * Puts a text box in place of `slot`. Enter or clicking away takes the name when check(name)
     * finds nothing wrong, Esc or an empty box gives up; the tree is drawn anew either way.
     */
    nameBox(slot, { value = '', selectTo = value.length, label, check, commit }) {
        const box = document.createElement('span');
        box.className = 'explorer-name-box';
        const input = document.createElement('input');
        input.value = value;
        input.spellcheck = false;
        input.setAttribute('aria-label', label);
        const note = document.createElement('span');
        note.className = 'explorer-name-note';
        note.setAttribute('translate', 'no');
        note.hidden = true;
        box.append(input, note);
        slot.replaceWith(box);

        const problem = () => (input.value.trim() ? check(input.value.trim()) : '');
        const show = () => {
            note.textContent = problem();
            note.hidden = !note.textContent;
            input.classList.toggle('bad', !note.hidden);
        };
        const finish = async (keep, { focusTree = false } = {}) => {
            if (this._editing !== edit) return;
            const name = input.value.trim();
            const ok = keep && name && name !== value && !problem();
            this._editing = null;
            if (ok) {
                try { await commit(name); } catch (err) {
                    showToast(String(err?.message || err).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''), 'error');
                }
            }
            this.renderTree();
            if (focusTree && (document.activeElement === document.body || !document.activeElement)) this.elements.tree.focus({ preventScroll: true });
        };
        const edit = this._editing = { finish };
        input.addEventListener('input', show);
        input.addEventListener('keydown', event => {
            event.stopPropagation();
            if (event.key === 'Enter') {
                event.preventDefault();
                if (problem()) show();
                else finish(true, { focusTree: true });
            } else if (event.key === 'Escape') {
                event.preventDefault();
                finish(false, { focusTree: true });
            }
        });
        // Not when the whole window loses the focus.
        input.addEventListener('blur', () => { if (document.hasFocus()) finish(true); });
        for (const type of ['click', 'dblclick', 'mousedown']) box.addEventListener(type, event => event.stopPropagation());
        input.focus();
        input.setSelectionRange(0, selectTo);
    },

    promptNewFile(dir) { return this.promptNew('file', dir); },
    promptNewFolder(dir) { return this.promptNew('folder', dir); },

    async promptNew(kind, dir = this.targetFolder()) {
        if (!this.currentFolder) return;
        await this._editing?.finish(true);
        this.clearFilter();
        await this.expandTo(dir);
        const rows = this.folderRows(dir);
        if (!rows) return;
        const root = this.norm(this.currentFolder);
        const row = document.createElement('div');
        row.className = 'explorer-edit-row';
        row.style.paddingLeft = this.indent(dir === root ? 0 : dir.slice(root.length + 1).split('/').length) + 'px';
        row.innerHTML = `<span class="explorer-file-spacer"></span>${kind === 'folder' ? this.getFolderIcon(false) : this.getFileIcon('x.cpp')}<span></span>`;
        rows.prepend(row);
        // A name without an extension is a C++ file.
        const full = name => (kind === 'folder' || /\.[^./]+$/.test(name) || /(^|\/)(makefile|dockerfile|license|readme)$/i.test(name) ? name : name + '.cpp');
        this.nameBox(row.lastElementChild, {
            label: kind === 'folder' ? 'New Folder' : 'New File',
            check: name => this.nameProblem(full(name), dir),
            commit: name => this.create(kind, `${dir}/${full(name)}`)
        });
        row.scrollIntoView({ block: 'nearest' });
    },

    async create(kind, path) {
        if (kind === 'folder') {
            await window.electronAPI.createDirectory(path);
            this.expandedFolders.add(path);
            // Selected, so that the next new file goes into it.
            this.selectedFilePath = path;
            this.selectedApproach = null;
            await this.refreshTree();
            return;
        }
        const name = this.baseOf(path);
        // 'graphs/bfs' also makes the folder.
        await window.electronAPI.createDirectory(this.dirOf(path));
        await this.createFileFromTemplate(path, /\.(cpp|c|cc|cxx)$/i.test(name) ? this.newFileTemplate(name.replace(/\.[^.]+$/, ''), name) : '');
    },

    /** Renames a file or folder where it stands in the tree, or in a dialog when it has no row there. */
    promptRename(path) {
        const name = this.baseOf(path);
        const row = this.rows().find(el => el.dataset.path === path && !el.dataset.approachId && el.closest('.explorer-files-section'));
        if (!row) {
            this.showInputDialog('Rename File', name, newName => { if (newName !== name) this.renameFile(path, newName); });
            return;
        }
        row.draggable = false;
        const dot = row.classList.contains('folder') ? -1 : name.lastIndexOf('.');
        this.nameBox(row.querySelector('.explorer-item-name'), {
            value: name,
            selectTo: dot > 0 ? dot : name.length,
            label: 'Rename',
            check: newName => (newName.includes('/') ? I18n.t('This name cannot be used.') : this.nameProblem(newName, this.dirOf(path), name)),
            commit: newName => this.renameFile(path, newName)
        });
    },

    /** Renames on disk, never over another file. Tabs, statuses, collections and open folders follow. */
    async renameFile(oldPath, newName) {
        const name = String(newName || '').trim().replace(/[<>:"/\\|?*]/g, '_');
        if (!name) return;
        const from = this.norm(oldPath);
        const to = `${this.dirOf(from)}/${name}`;
        const moved = path => {
            const at = this.norm(path);
            return at === from ? to : at.startsWith(from + '/') ? to + at.slice(from.length) : path;
        };
        try {
            await window.electronAPI.renameFile(oldPath, to);
        } catch (err) {
            showToast(String(err?.message || err).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''), 'error');
            return;
        }
        this.expandedFolders = new Set([...this.expandedFolders].map(moved));
        for (const category of this.categories) if (category.folderPath) category.folderPath = moved(category.folderPath);
        this.selectedFilePath = to;
        onFileRenamed(oldPath, to);
        onFolderRenamed(oldPath, to);
        await this.refreshTree();
    },

    // -------------------------------------------------------------- folders
    async openFolderDialog() {
        try {
            const result = await window.electronAPI.showOpenDialog({ properties: ['openDirectory'] });
            if (!result.canceled && result.filePaths.length) await this.openFolder(result.filePaths[0]);
        } catch (err) {
            console.error('Failed to open folder dialog:', err);
        }
    },

    async openFolder(path) {
        // Collections made before any folder was open move into the first one.
        const orphans = this.categories.filter(category => !category.folderPath);
        this._editing = null;
        this.currentFolder = path;
        this.noteRecentFolder(path);
        FindInFiles.folderChanged();
        this.clearFilter();
        this.selectedFilePath = null;
        this.expandedFolders.clear();
        this.expandedFolders.add(path);
        this.loadCategoriesForFolder(path);
        if (orphans.length && !this.categories.length) {
            for (const category of orphans) {
                category.folderPath = `${path}/${category.name.replace(/[<>:"/\\|?*]/g, '_')}`.replace(/\\/g, '/');
                this.categories.push(category);
            }
            this.saveCategoriesForFolder(path);
            if (this._stateDoc) delete this._stateDoc.categories.__global__;
        }
        this.elements.tree.scrollTop = 0;
        await this.refreshTree();
        this.saveState();
    },

    closeFolder() {
        this._editing = null;
        this.clearFilter();
        FindInFiles.folderChanged();
        if (this.contestFolder) this.leaveContest();
        this.displayMode = 'normal';
        this.currentFolder = null;
        this.tree = [];
        this.selectedFilePath = null;
        this.expandedFolders.clear();
        this.loadCategoriesForFolder(null);
        this.renderEmptyState();
        this.watchShownFolders();
        this.saveState();
    },

    noteRecentFolder(path) {
        const key = pathKey(path);
        this.recentFolders = [path, ...this.recentFolders.filter(other => pathKey(other) !== key)].slice(0, 8);
    },

    /** Recent folders besides the open one. */
    otherFolders() {
        const key = this.currentFolder ? pathKey(this.currentFolder) : '';
        return this.recentFolders.filter(path => pathKey(path) !== key);
    },

    /** Under the folder's name in the header. */
    showFolderMenu(anchor) {
        // A second click closes it (the first click outside its listener would see is this one).
        if (this._folderMenu?.isConnected) {
            this._folderMenu.remove();
            return;
        }
        const rect = anchor.getBoundingClientRect();
        const items = this.otherFolders().slice(0, 6).map(path => ({
            icon: this.menuIcon('folder-simple-duo'), label: this.baseOf(path) || path, hint: this.baseOf(this.dirOf(path)), raw: true, title: path,
            action: () => this.openFolder(path)
        }));
        if (items.length) items.push({ divider: true });
        items.push({ icon: this.menuIcon('folder-open'), label: 'Open Folder…', action: () => this.openFolderDialog() });
        if (this.currentFolder) {
            const parent = this.dirOf(this.currentFolder);
            if (parent && parent !== this.norm(this.currentFolder)) {
                items.push({ icon: this.menuIcon('arrow-up'), label: 'Open Parent Folder', action: () => this.openFolder(parent.includes('/') ? parent : parent + '/') });
            }
            items.push(
                { divider: true },
                { icon: this.menuIcon('arrows-in-line-vertical'), label: 'Collapse All Folders', action: () => this.collapseAll() },
                { icon: this.menuIcon('arrows-clockwise'), label: 'Refresh', action: () => this.refreshTree() },
                {
                    icon: this.menuIcon(this.showBuildFiles ? 'eye-slash' : 'eye'), label: this.showBuildFiles ? 'Hide Build Files' : 'Show Build Files',
                    action: () => { this.showBuildFiles = !this.showBuildFiles; this.saveState(); this.refreshTree({ filesChanged: false }); }
                },
                { divider: true },
                ...this.placeItems(this.currentFolder),
                { divider: true },
                { icon: this.menuIcon('x'), label: 'Close Folder', action: () => this.closeFolder() }
            );
        }
        this._folderMenu = openContextMenu({ clientX: rect.left, clientY: rect.bottom + 4 }, items);
    },

    clearFilter() {
        const input = document.getElementById('explorer-filter');
        if (input) input.value = '';
        if (this.filterText) this.setFilter('');
    },

    /** The tree shows the file in the editor: its folders open, and its row is in sight. */
    async revealFile(path) {
        const file = this.norm(path);
        if (!this.isOpen || !this.currentFolder || this.filterText || this._editing || !file.startsWith(this.norm(this.currentFolder) + '/')) return;
        if (this.filesFolded()) return;
        await this.expandTo(this.dirOf(file));
        if (this._editing) return;
        const row = this.rows().find(el => el.dataset.path === file && el.closest('.explorer-files-section'));
        if (row?.getClientRects().length) row.scrollIntoView({ block: 'nearest' });
    },

    /** A dot on files with unsaved changes, and no file marked once the last tab is closed (called by renderTabs). */
    markModified() {
        if (!this.elements.tree || !this.isOpen) return;
        if (!App.currentFilePath) for (const row of this.elements.tree.querySelectorAll('.explorer-item.active')) row.classList.remove('active');
        const changed = new Set(App.tabs.filter(tab => tab.modified && tab.path).map(tab => this.norm(tab.path)));
        for (const row of this.elements.tree.querySelectorAll(changed.size ? '.explorer-item.file' : '.explorer-item.modified')) {
            row.classList.toggle('modified', changed.has(this.norm(row.dataset.path)));
        }
    },

    // ---------------------------------------------------------------- menus
    menuIcon(name) { return `<svg class="ico" aria-hidden="true"><use href="#i-${name}"/></svg>`; },

    /** 'Ctrl+X' as this system writes it. */
    keyHint(letter) { return IS_MAC_UI ? '⌘' + letter : 'Ctrl+' + letter; },

    placeItems(path) {
        return [
            { icon: this.menuIcon('copy'), label: 'Copy Path', action: () => this.copyText(path) },
            { icon: this.menuIcon('arrow-square-out'), label: 'Show in Explorer', action: () => this.openContainingFolder(path) }
        ];
    },

    clipboardItems(path, folder) {
        const take = mode => { this.clipboardFile = { path, mode }; this.selectedFilePath = path; this.restoreRowMarks(); };
        return [
            { icon: this.menuIcon('scissors'), label: 'Cut', hint: this.keyHint('X'), action: () => take('cut') },
            ...(folder ? [] : [{ icon: this.menuIcon('copy'), label: 'Copy', hint: this.keyHint('C'), action: () => take('copy') }]),
            { icon: this.menuIcon('clipboard-text'), label: 'Paste', hint: this.keyHint('V'), disabled: !this.clipboardFile, action: () => this.pasteFile() }
        ];
    },

    changeItems(path, folder) {
        return [
            { icon: this.menuIcon('pencil-simple'), label: 'Rename', hint: 'F2', action: () => this.promptRename(path) },
            { icon: this.menuIcon('trash'), label: 'Delete', hint: IS_MAC_UI ? '⌘⌫' : 'Del', action: () => (folder ? this.confirmDeleteFolder(path) : this.confirmDelete(path)) }
        ];
    },

    showFileMenu(e, path) {
        const source = /\.(cpp|c|cc|cxx|h|hpp)$/i.test(path);
        const build = this.isBuildOutput(this.baseOf(path), false);
        const items = build ? [] : [
            { icon: this.menuIcon('columns'), label: 'Open to the Side', action: () => openToTheSide(path) },
            { divider: true }
        ];
        if (source) {
            const status = this.fileStatuses[path];
            const dot = color => `<span class="status-dot-mini" style="background:${color}"></span>`;
            items.push({
                icon: this.menuIcon('check-circle'), label: 'Set Status',
                children: [
                    ...Object.entries(this.STATUS_TYPES).map(([key, info]) => ({
                        icon: dot(info.color), label: info.label, hint: status === key ? '✓' : '', action: () => this.setStatus(path, status === key ? null : key)
                    })),
                    ...(status ? [{ divider: true }, { icon: this.menuIcon('x'), label: 'Clear Status', action: () => this.setStatus(path, null) }] : [])
                ]
            });
        }
        items.push({ icon: this.menuIcon('note-pencil'), label: this.fileNotes[path] ? 'Edit Note' : 'Add Note', action: () => this.promptNote(path) });
        if (source) {
            const pinned = this.pinnedItems.includes(path);
            items.push(
                { icon: this.menuIcon('git-branch'), label: 'Save as New Approach', action: () => this.saveAsApproach(path) },
                {
                    icon: this.menuIcon('file-plus'), label: 'Add Test File',
                    children: ['.inp', '.out'].map(ext => ({ icon: this.menuIcon('file-plus'), label: `Create ${ext}`, action: () => this.createCompanionFile(path, ext) }))
                }
            );
            if (this.categories.length) {
                items.push({
                    icon: this.menuIcon('stack'), label: 'Add to Collection',
                    children: this.categories.map(category => ({
                        icon: dotOf(category.color), label: category.name, raw: true,
                        action: () => {
                            this.addFileToCategory(category.id, this.norm(path), this.baseOf(path).replace(/\.[^.]+$/, ''));
                            this.renderTree();
                        }
                    }))
                });
            }
            items.push({
                icon: this.menuIcon(pinned ? 'push-pin-slash' : 'push-pin'), label: pinned ? 'Unpin from Top' : 'Pin to Top',
                action: () => (pinned ? this.unpinItem(path) : this.pinItem(path))
            });
        }
        items.push({ divider: true }, ...this.clipboardItems(path, false), { divider: true }, ...this.changeItems(path, false), { divider: true }, ...this.placeItems(path));
        openContextMenu(e, items);

        function dotOf(color) { return `<span class="status-dot-mini" style="background:${escHtml(color || '#64b5f6')}"></span>`; }
    },

    showFolderRowMenu(e, path) {
        openContextMenu(e, [
            { icon: this.menuIcon('file-plus'), label: 'New File', action: () => this.promptNewFile(path) },
            { icon: this.menuIcon('folder-plus'), label: 'New Folder', action: () => this.promptNewFolder(path) },
            { divider: true },
            ...this.clipboardItems(path, true),
            { divider: true },
            ...this.changeItems(path, true),
            { divider: true },
            { icon: this.menuIcon('folder-open'), label: 'Open as Root Folder', action: () => this.openFolder(path) },
            ...this.placeItems(path)
        ]);
    },

    /** The empty part of the tree: what can be done in the open folder. */
    showTreeMenu(e) {
        const root = this.norm(this.currentFolder);
        openContextMenu(e, [
            { icon: this.menuIcon('file-plus'), label: 'New File', action: () => this.promptNewFile(root) },
            { icon: this.menuIcon('folder-plus'), label: 'New Folder', action: () => this.promptNewFolder(root) },
            { divider: true },
            { icon: this.menuIcon('clipboard-text'), label: 'Paste', hint: this.keyHint('V'), disabled: !this.clipboardFile, action: () => this.pasteFile(root) },
            { divider: true },
            { icon: this.menuIcon('arrows-clockwise'), label: 'Refresh', action: () => this.refreshTree() },
            ...this.placeItems(this.currentFolder)
        ]);
    },
});
