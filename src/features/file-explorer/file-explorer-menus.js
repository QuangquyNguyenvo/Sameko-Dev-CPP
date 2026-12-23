/**
 * File Explorer — status and notes, context menus, input dialogs, rename/delete/open, file icons.
 * Part of the FileExplorer object; loaded after file-explorer.js (see index.html).
 */

Object.assign(FileExplorer, {
    /**
     * Set status on a file
     */
    setStatus(filePath, status) {
        if (status) {
            this.fileStatuses[filePath] = status;
        } else {
            delete this.fileStatuses[filePath];
        }
        this.saveState();
        this.renderTree();
    },

    /**
     * Cycle through statuses when clicking mark button
     */
    cycleStatus(filePath) {
        const statuses = ['working', 'done', 'stuck', 'review', null];
        const current = this.fileStatuses[filePath];
        const currentIdx = current ? statuses.indexOf(current) : -1;
        const nextIdx = (currentIdx + 1) % statuses.length;
        this.setStatus(filePath, statuses[nextIdx]);
    },

    /**
     * Set note for a file
     */
    setNote(filePath, noteText) {
        if (noteText && noteText.trim()) {
            this.fileNotes[filePath] = noteText.trim();
        } else {
            delete this.fileNotes[filePath];
        }
        this.saveState();
        this.renderTree();
    },

    /**
     * Get note for a file
     */
    getNote(filePath) {
        return this.fileNotes[filePath] || '';
    },

    /**
     * Position a context menu so it stays within the viewport.
     * Must be called AFTER appending menu to body.
     */
    positionMenu(menu, clientX, clientY) {
        menu.style.left = clientX + 'px';
        menu.style.top = clientY + 'px';
        document.body.appendChild(menu);
        // Placed before the first frame; offsetWidth because the opening motion scales the menu.
        const { offsetWidth: width, offsetHeight: height } = menu;
        const pad = 8;
        if (clientX + width > window.innerWidth - pad) menu.style.left = Math.max(pad, clientX - width) + 'px';
        if (clientY + height > window.innerHeight - pad) menu.style.top = Math.max(pad, clientY - height) + 'px';
        // A submenu opens to the left near the window's right edge and stays above its bottom edge.
        menu.querySelectorAll('.context-item.has-submenu').forEach(row => {
            const sub = row.querySelector(':scope > .context-submenu');
            if (!sub) return;
            row.addEventListener('mouseenter', () => {
                const box = row.getBoundingClientRect();
                row.classList.toggle('flip', box.right + sub.offsetWidth + 8 > window.innerWidth);
                sub.style.top = `${Math.min(0, window.innerHeight - 8 - box.top - sub.offsetHeight)}px`;
            });
        });
        // Clicking a row that has a submenu opens the submenu instead of closing the whole menu.
        menu.addEventListener('click', (event) => {
            const row = event.target.closest('.context-item.has-submenu');
            if (!row || event.target.closest('.context-submenu')) return;
            event.stopPropagation();
            row.querySelector(':scope > .context-submenu')?.classList.add('visible');
        });
        const onKey = (event) => {
            if (!menu.isConnected) return document.removeEventListener('keydown', onKey, true);
            if (event.key !== 'Escape') return;
            event.stopPropagation();
            menu.remove();
            document.removeEventListener('keydown', onKey, true);
        };
        document.addEventListener('keydown', onKey, true);
    },

    /** Escape closes a dialog overlay wherever the focus is, not only from its own input. */
    dismissOnEscape(overlay) {
        const onKey = (event) => {
            if (!overlay.isConnected) return document.removeEventListener('keydown', onKey, true);
            if (event.key !== 'Escape' || overlay !== [...document.querySelectorAll('.note-dialog-overlay')].pop()) return;
            event.preventDefault();
            event.stopPropagation();
            overlay.remove();
            document.removeEventListener('keydown', onKey, true);
        };
        document.addEventListener('keydown', onKey, true);
    },

    /**
     * Safe clipboard helper with fallback
     */
    async copyText(text) {
        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(text);
                return true;
            }
        } catch (_) { }

        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.left = '-9999px';
            document.body.appendChild(ta);
            ta.focus();
            ta.select();
            const ok = document.execCommand('copy');
            ta.remove();
            return !!ok;
        } catch (_) {
            return false;
        }
    },

    /**
     * Prompt for adding/editing note
     */
    promptNote(filePath) {
        const fileName = filePath.split(/[/\\]/).pop();
        const currentNote = this.getNote(filePath);

        // Create modal overlay
        const overlay = document.createElement('div');
        overlay.className = 'note-dialog-overlay';

        overlay.innerHTML = `
            <div class="note-dialog">
                <div class="note-dialog-header">
                    <h3>Note for ${escHtml(fileName)}</h3>
                    <button class="note-dialog-close" title="Close">${this.ICONS.close}</button>
                </div>
                <div class="note-dialog-body">
                    <textarea 
                        class="note-dialog-input" 
                        placeholder="Enter your note here..."
                        rows="6"
                    >${escHtml(currentNote)}</textarea>
                </div>
                <div class="note-dialog-footer">
                    <button class="note-dialog-btn note-dialog-cancel">Cancel</button>
                    <button class="note-dialog-btn note-dialog-save">Save</button>
                </div>
            </div>
        `;

        document.body.appendChild(overlay);

        const textarea = overlay.querySelector('.note-dialog-input');
        const saveBtn = overlay.querySelector('.note-dialog-save');
        const cancelBtn = overlay.querySelector('.note-dialog-cancel');
        const closeBtn = overlay.querySelector('.note-dialog-close');

        // Focus textarea
        setTimeout(() => {
            textarea.focus();
            textarea.setSelectionRange(textarea.value.length, textarea.value.length);
        }, 50);

        this.dismissOnEscape(overlay);
        const closeDialog = () => {
            overlay.remove();
        };

        const saveNote = () => {
            const noteText = textarea.value.trim();
            this.setNote(filePath, noteText);
            closeDialog();
        };

        saveBtn.onclick = saveNote;
        cancelBtn.onclick = closeDialog;
        closeBtn.onclick = closeDialog;

        // Keyboard shortcuts
        textarea.onkeydown = (e) => {
            if (e.key === 'Escape') {
                closeDialog();
            } else if (e.key === 'Enter' && primaryModifier(e)) {
                saveNote();
            }
        };
    },

    /**
     * Show custom input dialog (replacement for native prompt)
     */
    /**
     * Content for a new C/C++ file: the template from Settings > Template (the same one
     * Ctrl+N uses; the C template for a .c file), or a starter solution when none is set.
     */
    newFileTemplate(baseName, fileName = '') {
        const isC = /\.c$/i.test(fileName);
        const tpl = (typeof App !== 'undefined') ? App.settings?.template : null;
        const custom = isC ? (tpl?.cCode ?? DEFAULT_SETTINGS.template.cCode) : tpl?.code;
        if (custom && custom.trim()) return custom.endsWith('\n') ? custom : custom + '\n';
        if (isC) return '';
        return `#include <bits/stdc++.h>\nusing namespace std;\n\nint main() {\n    ios_base::sync_with_stdio(false);\n    cin.tie(NULL);\n\n    // TODO: solve ${baseName}\n\n    return 0;\n}\n`;
    },

    showInputDialog(title, defaultValue, callback) {
        const overlay = document.createElement('div');
        overlay.className = 'note-dialog-overlay';

        overlay.innerHTML = `
            <div class="note-dialog input-dialog">
                <div class="note-dialog-header">
                    <h3>${escHtml(title)}</h3>
                    <button class="note-dialog-close" title="Close">${this.ICONS.close}</button>
                </div>
                <div class="note-dialog-body">
                    <input 
                        type="text" 
                        class="input-dialog-field" 
                        value="${escHtml(defaultValue || '')}"
                        placeholder="Enter value..."
                    />
                </div>
                <div class="note-dialog-footer">
                    <button class="note-dialog-btn note-dialog-cancel">Cancel</button>
                    <button class="note-dialog-btn note-dialog-save">OK</button>
                </div>
            </div>
        `;

        document.body.appendChild(overlay);

        const input = overlay.querySelector('.input-dialog-field');
        const saveBtn = overlay.querySelector('.note-dialog-save');
        const cancelBtn = overlay.querySelector('.note-dialog-cancel');
        const closeBtn = overlay.querySelector('.note-dialog-close');

        // Blur Monaco editor to prevent it from stealing focus
        if (window.App && window.App.editor) {
            try { document.activeElement?.blur(); } catch (_) { }
        }

        setTimeout(() => {
            window.focus();
            input.focus();
            input.select();
        }, 80);

        this.dismissOnEscape(overlay);
        const closeDialog = () => {
            overlay.remove();
        };

        const submit = () => {
            const value = input.value.trim();
            if (value) {
                callback(value);
            }
            closeDialog();
        };

        saveBtn.onclick = submit;
        cancelBtn.onclick = closeDialog;
        closeBtn.onclick = closeDialog;

        input.onkeydown = (e) => {
            if (e.key === 'Escape') {
                closeDialog();
            } else if (e.key === 'Enter') {
                submit();
            }
        };
    },

    /**
     * A file was renamed on disk: its status, note, approaches, pin, recent entry and category
     * item move to the new path, so nothing is lost (called from onFileRenamed in tabs.js).
     */
    movePathState(oldPath, newPath) {
        const norm = (p) => String(p).replace(/\\/g, '/');
        const same = (p) => pathKey(p) === pathKey(oldPath);  // pathKey: core.js
        const to = norm(newPath);
        for (const map of [this.fileStatuses, this.fileNotes, this.fileApproaches]) {
            for (const k of Object.keys(map || {})) {
                if (same(k) && k !== to) { map[to] = map[k]; delete map[k]; }
            }
        }
        this.pinnedItems = this.pinnedItems.map(p => same(p) ? to : p);
        this.recentFiles = this.recentFiles.map(p => same(p) ? to : p);
        for (const item of this.upsolve) if (same(item.path)) item.path = to;
        this.expandedFiles = new Set([...this.expandedFiles].map(p => same(p) ? to : p));
        const oldBase = norm(oldPath).split('/').pop();
        const newBase = to.split('/').pop();
        for (const cat of this.categories || []) {
            for (const item of cat.items || []) {
                if (!same(item.filePath)) continue;
                // A display name taken from the file name follows it; a custom one is kept.
                if (item.name === oldBase.replace(/\.[^.]+$/, '')) item.name = newBase.replace(/\.[^.]+$/, '');
                item.filePath = to;
                item.fileName = newBase;
            }
        }
        // A contest problem's recorded source name follows a rename inside the contest folder.
        if (this.contestMeta && this.contestFolder && Array.isArray(this.contestMeta.problems)) {
            const folderKey = pathKey(this.contestFolder).replace(/\/+$/, '');
            const parentKey = (p) => pathKey(p).replace(/\/[^/]*$/, '');
            let metaChanged = false;
            for (const prob of this.contestMeta.problems) {
                if (!same(this.problemFilePath(prob.id))) continue;
                if (parentKey(to) !== folderKey || prob.fileName === newBase) continue;
                prob.fileName = newBase;
                metaChanged = true;
            }
            if (metaChanged) {
                Promise.resolve(this.saveContestMeta(this.contestFolder, this.contestMeta)).catch(() => {});
                this.renderTree();
            }
        }
        this.saveState();
    },

    /**
     * A folder was renamed or moved on disk: the state of every file inside it
     * moves too, including files with no open tab (their approaches and pins
     * were left under the old path).
     */
    moveFolderState(oldDir, newDir) {
        const prefix = pathKey(oldDir).replace(/\/+$/, '') + '/';
        const target = String(newDir).replace(/\\/g, '/').replace(/\/+$/, '') + '/';
        if (this.runningClock && (pathKey(this.runningClock.folder) + '/').startsWith(prefix)) {
            this.runningClock.folder = (target + this.runningClock.folder.replace(/\\/g, '/').slice(prefix.length)).replace(/\/+$/, '');
        }
        const paths = new Set([
            ...Object.keys(this.fileStatuses || {}), ...Object.keys(this.fileNotes || {}),
            ...Object.keys(this.fileApproaches || {}), ...(this.pinnedItems || []),
            ...(this.recentFiles || []), ...this.expandedFiles, ...this.upsolve.map(item => item.path),
            ...(this.categories || []).flatMap(c => (c.items || []).map(i => i.filePath)),
        ]);
        for (const p of paths) {
            if (typeof p !== 'string' || !pathKey(p).startsWith(prefix)) continue;
            this.movePathState(p, target + p.replace(/\\/g, '/').slice(prefix.length));
        }
        for (const cat of this.categories || []) {
            if (Array.isArray(cat.excluded)) {
                cat.excluded = cat.excluded.map(p => pathKey(p).startsWith(prefix)
                    ? target + p.replace(/\\/g, '/').slice(prefix.length) : p);
            }
        }
        this.saveState();
    },

    async confirmDelete(filePath) {
        if (await this.confirmRemoval('Delete File', I18n.t('Delete {0}? It goes to the {1}.', this.baseOf(filePath), this.trashName()))) await this.deleteFile(filePath);
    },

    /** What the system calls the bin deleted items go to. */
    trashName() {
        return I18n.t(/win/i.test(navigator.platform || '') ? 'Recycle Bin' : 'Trash');
    },

    /**
     * Delete a file or folder into the Recycle Bin. When the bin refuses it (a network
     * drive, a Linux desktop without a trash), asks whether to delete it for good.
     * False when the user said no; any other failure throws.
     */
    async removeFromDisk(target, folder = false) {
        const remove = folder ? window.electronAPI.deleteFolder : window.electronAPI.deleteFile;
        try {
            await remove(target);
            return true;
        } catch (err) {
            if (!/TRASH_FAILED/.test(String(err && err.message || err))) throw err;
        }
        const question = I18n.t('{0} cannot be moved to the {1}. Delete it permanently? This cannot be undone.', this.baseOf(target), this.trashName());
        if (!await this.ask(question, 'Delete', true)) return false;
        await remove(target, { permanent: true });
        return true;
    },

    confirmRemoval(title, message) {
        return showConfirmDialog({ title, message, confirmText: 'Delete', danger: true });
    },

    /** The app's own yes/no dialog. Native confirm() is unthemed and, on Windows, can leave the page's inputs unfocusable after it closes. */
    ask(message, confirmText = 'Confirm', danger = false) {
        return showConfirmDialog({ title: 'Confirm Action', message, confirmText, danger });
    },

    /**
     * Delete an ordinary folder and everything in it (Delete key on a folder).
     * The opened root and the contest folder have their own commands.
     */
    async confirmDeleteFolder(folderPath) {
        const key = pathKey(folderPath).replace(/\/+$/, '');
        const protectedRoots = [this.currentFolder, this.contestFolder].filter(Boolean)
            .map(p => pathKey(p).replace(/\/+$/, ''));
        if (protectedRoots.includes(key)) return;
        if (!await this.confirmRemoval('Delete Folder', I18n.t('Delete {0} and everything in it? It goes to the {1}.', this.baseOf(folderPath), this.trashName()))) return;
        if (!window.electronAPI || !window.electronAPI.deleteFolder) return;
        try {
            if (!await this.removeFromDisk(folderPath, true)) return;
        } catch (err) {
            showToast('Failed to delete folder: ' + String(err && err.message || err).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''), 'error');
            return;
        }
        this.forgetContestFolder(folderPath);
        this.saveState();
        this.expandedFolders.delete(folderPath);
        if (this.selectedFilePath === folderPath) this.selectedFilePath = null;
        this.refreshTree();
    },

    /**
     * Delete file
     */
    async deleteFile(filePath) {
        try {
            if (window.electronAPI && window.electronAPI.deleteFile) {
                if (!await this.removeFromDisk(filePath)) return;
                if (this.removeUpsolve(filePath)) this.saveState();
                this.refreshTree();
            } else {
                console.error('[FileExplorer] Delete API not available');
            }
        } catch (err) {
            console.error('[FileExplorer] Delete failed:', err);
            showToast('Failed to delete file: ' + err.message, 'error');
        }
    },

    /**
     * Open containing folder in system explorer
     */
    async openContainingFolder(filePath) {
        try {
            if (window.electronAPI && window.electronAPI.showItemInFolder) {
                await window.electronAPI.showItemInFolder(filePath);
            } else {
                console.error('[FileExplorer] showItemInFolder API not available');
            }
        } catch (err) {
            console.error('[FileExplorer] Failed to open folder:', err);
        }
    },

    /**
     * Create companion file (.inp or .out)
     */
    async createCompanionFile(sourcePath, extension) {
        const baseName = sourcePath.replace(/\.[^.]+$/, '');
        const newPath = baseName + extension;

        try {
            // Check if electronAPI has writeFile
            if (window.electronAPI && window.electronAPI.saveFile) {
                // Never clear an existing test file without asking.
                const slash = Math.max(newPath.lastIndexOf('/'), newPath.lastIndexOf('\\'));
                const dir = slash >= 0 ? newPath.slice(0, slash) : '';
                const fileName = newPath.slice(slash + 1);
                if (dir && window.electronAPI.readDirectory) {
                    const entries = await window.electronAPI.readDirectory(dir);
                    const exists = Array.isArray(entries) && entries.some(entry =>
                        entry && !entry.isDirectory && String(entry.name).toLowerCase() === fileName.toLowerCase());
                    if (exists && !await this.ask(`"${fileName}" already exists. Replace it with an empty file?`, 'Replace', true)) {
                        return;
                    }
                }

                await window.electronAPI.saveFile({ path: newPath, content: '' });
                this.refreshTree();
            } else {
                console.error('[FileExplorer] Cannot create file - API not available');
            }
        } catch (err) {
            console.error('[FileExplorer] Failed to create file:', err);
        }
    },

    /**
     * Toggle folder expand/collapse
     */
    async toggleFolder(path) {
        if (this.expandedFolders.has(path)) {
            this.expandedFolders.delete(path);
        } else {
            this.expandedFolders.add(path);
        }

        // Reload tree to get children
        this.tree = await this.loadDirectory(this.currentFolder);
        this.renderTree();
        this.saveState();
        this.watchShownFolders();
    },

    /**
     * Open explorer lazily after first file open when user left it open in previous session.
     */
    handleFileOpened(filePath) {
        if (!this.startupAutoRevealHandled) {
            this.startupAutoRevealHandled = true;
            if (this.wasOpenBeforeStartup && !this.isOpen) {
                this.open();
            }
        }

        // Every tab switch, not just the first: the tree follows the file being edited.
        if (filePath) {
            this.highlightFile(filePath);
            this.revealFile(filePath);
        }
    },

    /**
     * Open a file in the editor
     */
    openFile(filePath, permanent = true) {

        this.handleFileOpened(filePath);

        // Add to recent files
        this.addToRecent(filePath);

        // Check if file belongs to any contest category and auto-activate it
        if (this.categories && this.categories.length > 0) {
            const normalizedPath = filePath.replace(/\\/g, '/');
            const matchingCat = this.categories.find(c => 
                c.type === 'contest' && 
                c.folderPath && 
                normalizedPath.startsWith(c.folderPath.replace(/\\/g, '/') + '/')
            );
            if (matchingCat) {
                if (this.activeContestId !== matchingCat.id) {
                    this.activateContestCategory(matchingCat.id);
                }
            }
        }

        // Track timer in contest mode
        if (this.displayMode === 'contest') {
            const fileName = filePath.split(/[/\\]/).pop();
            const problemId = fileName.replace(/\.[^.]+$/, '').toUpperCase();
            if (/^[A-Z]$/.test(problemId)) {
                this.SessionTimer.onFileOpen(problemId);
                // Auto-set status to 'coding' if it's still 'todo'
                const prob = this.getProblemMeta(problemId);
                if (prob && prob.status === 'todo') {
                    prob.status = 'coding';
                    this.saveContestMeta(this.contestFolder, this.contestMeta);
                }
            }
        }

        // Highlight current file
        const items = this.elements.tree.querySelectorAll('.explorer-item.file');
        items.forEach(item => item.classList.remove('active'));
        const currentItem = this.elements.tree.querySelector(`[data-path="${filePath}"]`);
        if (currentItem) {
            currentItem.classList.add('active');
        }

        // Open file via app's existing function (resolves once its tab exists)
        return window.openFromPath?.(filePath);
    },

    /**
     * Get folder icon SVG
     */
    getFolderIcon(isOpen) {
        if (isOpen) {
            return `<svg class="explorer-icon folder-open" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/>
                <path d="M2 10h20"/>
            </svg>`;
        }
        return `<svg class="explorer-icon folder-closed" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/>
        </svg>`;
    },

    /** The icon of a file: its language's letters in its colour, or a sheet for anything else. */
    getFileIcon(filename) {
        const tag = this.FILE_TAGS[filename.split('.').pop().toLowerCase()];
        if (tag) return `<span class="explorer-icon file-tag" style="--tag: ${tag[1]}" translate="no" aria-hidden="true">${tag[0]}</span>`;
        return '<svg class="ico explorer-icon file-sheet" aria-hidden="true"><use href="#i-file-text-duo"/></svg>';
    },

    /** Extension: [letters, colour]. */
    FILE_TAGS: {
        ...Object.fromEntries(['cpp', 'cc', 'cxx'].map(ext => [ext, ['C++', '#4f9fe0']])),
        c: ['C', '#4f9fe0'],
        ...Object.fromEntries(['h', 'hpp', 'hxx', 'hh'].map(ext => [ext, ['H', '#a986dd']])),
        py: ['PY', '#d7a62f'],
        rs: ['RS', '#dd7a4e'],
        java: ['JV', '#c98a3a'],
        kt: ['KT', '#a97bff'],
        go: ['GO', '#2fb1cf'],
        cs: ['C#', '#5fb05a'],
        pas: ['PAS', '#c9a23a'],
        js: ['JS', '#cfae2c'],
        ts: ['TS', '#4a8fd6'],
        json: ['{ }', '#cfae2c'],
        html: ['<>', '#e2674a'],
        css: ['#', '#8a73d6'],
        md: ['MD', '#5b9bd5'],
        markdown: ['MD', '#5b9bd5'],
        ...Object.fromEntries(['in', 'inp'].map(ext => [ext, ['IN', '#3fae86']])),
        ...Object.fromEntries(['out', 'ans'].map(ext => [ext, ['OUT', '#d98a45']]))
    },

    /**
     * Highlight the currently open file in the tree
     */
    highlightFile(filePath) {
        if (!this.elements.tree) return;

        const target = String(filePath).replace(/\\/g, '/');
        const items = this.elements.tree.querySelectorAll('.explorer-item.file');
        items.forEach(item => {
            item.classList.toggle('active', (item.dataset.path || '').replace(/\\/g, '/') === target);
        });
    },

});
