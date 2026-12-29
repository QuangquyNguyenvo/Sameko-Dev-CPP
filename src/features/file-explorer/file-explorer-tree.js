/**
 * File Explorer — file collection, filtering and rendering of the tree; tree event listeners.
 * Part of the FileExplorer object; loaded after file-explorer.js (see index.html).
 */

Object.assign(FileExplorer, {
    /** Compiler output: executables, objects, debug-symbol files and macOS .dSYM bundles. */
    isBuildOutput(name, isDirectory) {
        if (isDirectory) return /\.dSYM$/i.test(name);
        return /\.(exe|o|obj|ilk|pdb|gch)$/i.test(name);
    },

    /**
     * Every source-like file under the open folder, for the filter box. Walked once per
     * refresh by the main process (collapsed folders are not loaded into this.tree) and capped
     * (app/services/file-search.js).
     */
    async collectAllFiles() {
        const root = this.currentFolder;
        if (!root) return [];
        // One walk per refresh, shared by the filter keystrokes that arrive while it runs.
        const gen = this._allFilesGen;
        const current = walk => walk && walk.gen === gen && walk.root === root;
        if (current(this._allFilesAt)) return this._allFiles;
        if (current(this._allFilesScan)) return this._allFilesScan.promise;
        const promise = window.electronAPI.listFilterFiles(root).catch(() => []).then((out) => {
            if (gen === this._allFilesGen && root === this.currentFolder) {
                this._allFiles = out;
                this._allFilesAt = { gen, root };
            }
            return out;
        });
        this._allFilesScan = { gen, root, promise };
        try {
            return await promise;
        } finally {
            if (this._allFilesScan && this._allFilesScan.promise === promise) this._allFilesScan = null;
        }
    },

    async setFilter(text) {
        const value = String(text || '').trim();
        this.filterText = value;
        document.getElementById('explorer-filter-clear')?.classList.toggle('hidden', !value);
        if (value) await this.collectAllFiles();
        if (this.filterText !== value) return; // a newer keystroke renders
        this.renderTree();
    },

    /**
     * Header shows the open folder's name, or "Explorer" where the contest row right below already
     * does (the path is its tooltip); the filter and folder buttons only make sense with a folder.
     */
    updateHeader() {
        const title = document.getElementById('explorer-title');
        const label = document.getElementById('explorer-title-name');
        const sidebar = this.elements.sidebar;
        if (title) {
            const name = this.currentFolder ? this.currentFolder.split(/[/\\]/).filter(Boolean).pop() : '';
            const rowShowsIt = this.displayMode === 'contest' && !!this.tree?.length && this.contestMeta?.name === name;
            const generic = !name || rowShowsIt;
            label.setAttribute('translate', generic ? 'yes' : 'no');
            title.classList.toggle('generic', generic);
            label.textContent = generic ? 'Explorer' : name;
            title.title = this.currentFolder || '';
        }
        this.updateProjectName();
        sidebar?.classList.toggle('has-folder', !!this.currentFolder);
    },

    /** The open folder in the header, with the letters on its badge ("my-project" is MP). */
    updateProjectName() {
        const button = document.getElementById('btn-header-project');
        const label = document.getElementById('header-project-name');
        if (!button || !label) return;
        const name = this.currentFolder ? this.baseOf(this.currentFolder) || this.currentFolder : '';
        const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
        label.setAttribute('translate', name ? 'no' : 'yes');
        label.textContent = name || 'Open Folder';
        button.title = this.currentFolder || '';
        button.classList.toggle('empty', !name);
        document.getElementById('header-project-badge').textContent = words.slice(0, 2).map(word => word[0]).join('').toUpperCase();
    },

    /**
     * Group companion files (.inp, .out, .txt) with their parent .cpp files
     */
    groupCompanionFiles(items) {
        const cppFiles = new Map(); // baseName -> cpp item
        const companionExts = ['.inp', '.out', '.txt', '.in', '.ans'];

        // First pass: find all .cpp files
        for (const item of items) {
            if (!item.isDirectory && /\.(cpp|c|cc|cxx)$/i.test(item.name)) {
                const baseName = item.name.replace(/\.[^.]+$/, '').toLowerCase();
                cppFiles.set(baseName, item);
                item.companions = [];
            }
        }

        // Second pass: attach companions to their parent
        const result = [];
        const attached = new Set();

        for (const item of items) {
            if (item.isDirectory) {
                result.push(item);
                continue;
            }

            const ext = item.name.substring(item.name.lastIndexOf('.')).toLowerCase();
            const baseName = item.name.replace(/\.[^.]+$/, '').toLowerCase();

            // Check if this is a companion file
            if (companionExts.includes(ext) && cppFiles.has(baseName)) {
                const parent = cppFiles.get(baseName);
                parent.companions.push(item);
                attached.add(item.path);
            }
        }

        // Third pass: build final list
        for (const item of items) {
            if (item.isDirectory) continue;
            if (attached.has(item.path)) continue;
            result.push(item);
        }

        return result;
    },

    /**
     * Render the file tree. With ifChanged (a refresh) the tree on screen stays when the new one is
     * the same, so it keeps its scrolling and the row under the pointer.
     */
    renderTree({ ifChanged = false } = {}) {
        // A name being typed in the tree is not swept away; the tree is drawn when it is done.
        if (!this.elements.tree || this._editing) return;
        this.updateHeader();

        if ((!this.tree || this.tree.length === 0) && !this.currentFolder) {
            this.renderEmptyState();
            return;
        }

        const before = this._treeHtml;
        this._treeHtml = null;

        // If folder is open but tree is empty, show contest section + categories + new file option
        if ((!this.tree || this.tree.length === 0) && this.currentFolder) {
            const contestSectionHtml = this.renderContestSection();
            const categoriesHtml = this.renderCategories();
            this.elements.tree.innerHTML = `
                <div class="explorer-files-section"><div class="explorer-items"></div></div>
                <div class="explorer-empty">
                    <p class="explorer-empty-title">Empty folder</p>
                    <button class="explorer-open-btn" data-action="new-file-here">New File</button>
                </div>
                <div class="explorer-fill"></div>
                ${this.renderUpsolveSection()}
                ${contestSectionHtml}
                ${categoriesHtml}
            `;
            // Attach new file action
            this.elements.tree.querySelectorAll('[data-action="new-file-here"]').forEach(btn => {
                btn.addEventListener('click', (e) => { e.stopPropagation(); this.promptNewFile(); });
            });
            this.attachContestEventListeners();
            this.attachCategoryEventListeners();
            return;
        }

        // Build contest sub-categories section
        const contestSectionHtml = this.renderContestSection();

        // Build categories section (collections only)
        const categoriesHtml = this.renderCategories();

        const recentHtml = this.renderRecentSection();

        // A filter replaces the whole view with a flat list of matches.
        if (this.filterText) {
            this._treeHtml = this.renderFilterResults();
        } else if (this.displayMode === 'contest' && this.contestMeta) {
            const contestHeader = this.renderContestHeader();
            const progressBar = this.contestCollapsed || this.isClockOf(this.contestFolder) ? '' : this.renderProgressBar();
            const problemList = this.renderContestProblemList();

            this._treeHtml = `
                ${contestHeader}
                ${this.renderClock()}
                ${progressBar}
                ${problemList}
                ${this.renderSectionHeader('files', 'FILES', this.filesFolded())}
                ${this.filesFolded() ? '' : this.renderFilesSection()}
                <div class="explorer-fill"></div>
                ${this.renderUpsolveSection()}
                ${recentHtml}
                ${contestSectionHtml}
                ${categoriesHtml}
            `;
        } else {
            this.filesSectionCollapsed = false;   // only beside a contest's problems
            this._treeHtml = `
                ${this.renderFilesSection()}
                <div class="explorer-fill"></div>
                ${this.renderUpsolveSection()}
                ${recentHtml}
                ${contestSectionHtml}
                ${categoriesHtml}
            `;
        }
        if (ifChanged && this._treeHtml === before) return;
        this.elements.tree.innerHTML = this._treeHtml;

        // Attach event listeners
        this.attachTreeEventListeners();
        this.attachContestEventListeners();
        this.attachCategoryEventListeners();
        this.restoreRowMarks();
    },

    /**
     * A collapsible section header. With `pin` (its place from the bottom, 0 the last) it stays in
     * sight at the bottom edge while its section is further down.
     */
    renderSectionHeader(section, title, collapsed, { count = -1, pin = -1, extra = '' } = {}) {
        return `<div class="cat-section-header ex-section-header ${pin >= 0 ? 'pinned' : ''} ${count === 0 ? 'empty' : ''}" ${pin >= 0 ? `style="--pin: ${pin}"` : ''} data-action="toggle-section" data-section="${section}">
            <span class="cat-section-toggle ${collapsed ? 'collapsed' : ''}">
                <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="9 18 15 12 9 6"/></svg>
            </span>
            <span class="cat-section-title">${title}</span>
            ${count > 0 ? `<span class="ex-section-count">${count}</span>` : ''}
            ${extra}
        </div>`;
    },

    renderAddButton(action, title) {
        return `<button class="cat-add-btn" data-action="${action}" title="${title}"><svg class="ico" aria-hidden="true"><use href="#i-plus"/></svg></button>`;
    },

    /** Whether what a pinned header stands for is below what the tree shows. */
    sectionBelowFold(header) {
        const first = header.nextElementSibling;
        if (!header.classList.contains('pinned') || !first) return false;
        return first.getBoundingClientRect().top >= header.getBoundingClientRect().bottom + 2;
    },

    showSection(header) {
        const first = header?.nextElementSibling;
        if (!first) return;
        header.parentElement.lastElementChild.scrollIntoView({ block: 'nearest' });
        first.scrollIntoView({ block: 'nearest' });
    },

    /** Where the text of a row starts, by how deep it is. */
    indent(depth) { return depth * 14 + 6; },

    /**
     * Status pill at the right end of a source-file row. Empty until the file is marked; the
     * empty pill appears on hover. Clicking it cycles the status (attachTreeEventListeners).
     */
    renderStatusBadge(filePath) {
        const status = this.fileStatuses[filePath];
        const info = status ? this.STATUS_TYPES[status] : null;
        return `<span class="explorer-mark-btn ${info ? 'set status-' + status : ''}" title="${info ? escHtml(I18n.t('{0} (click to change)', I18n.t(info.label))) : 'Mark status'}">${info ? escHtml(info.label) : ''}</span>`;
    },

    /** The three most recent files in this folder. */
    renderRecentSection() {
        const root = (this.currentFolder || '').replace(/\\/g, '/');
        const recent = this.recentFiles
            .filter(p => root && p.replace(/\\/g, '/').startsWith(root + '/'))
            .slice(0, 3);
        if (recent.length === 0) return '';

        let html = '<div class="explorer-recent-section">';
        html += this.renderSectionHeader('recent', 'RECENT', this.recentSectionCollapsed, { pin: 2 });
        if (!this.recentSectionCollapsed) html += recent.map(path => this.renderLooseFile(path, 'recent-item')).join('');
        return html + '</div>';
    },

    /** A file outside the tree's order: recent or pinned. */
    renderLooseFile(path, kind) {
        const name = this.baseOf(path);
        return `
            <div class="explorer-item file ${kind} ${this.isActiveFile(path) ? 'active' : ''}" data-path="${escHtml(path)}" style="padding-left: ${this.indent(0)}px" title="${escHtml(path)}">
                <span class="explorer-file-spacer">${kind === 'pinned-item' ? this.menuIcon('push-pin') : ''}</span>
                ${this.getFileIcon(name)}
                <span class="explorer-item-name">${escHtml(name)}</span>
                ${/\.(cpp|c|cc|cxx)$/i.test(name) ? this.renderStatusBadge(path) : ''}
            </div>`;
    },

    /** The folder tree: pinned files first. Compiler output is hidden (Show Build Files in the folder's menu). */
    renderFilesSection() {
        const root = this.norm(this.currentFolder) + '/';
        const pinned = this.pinnedItems.filter(path => this.norm(path).startsWith(root));
        this._doneByFolder = null;
        let html = pinned.length ? `<div class="explorer-pins">${pinned.map(path => this.renderLooseFile(path, 'pinned-item')).join('')}</div>` : '';
        html += `<div class="explorer-files-section"><div class="explorer-items">${this.renderItems(this.tree, 0)}</div>`;
        return html + '</div>';
    },

    /** Files whose name contains the filter text, best matches first. */
    renderFilterResults() {
        const q = this.filterText.toLowerCase();
        const root = (this.currentFolder || '').replace(/\\/g, '/');
        const hits = (this._allFilesAt?.root === this.currentFolder ? this._allFiles : [])
            .filter(f => f.name.toLowerCase().includes(q))
            .sort((a, b) => {
                const pa = a.name.toLowerCase().startsWith(q) ? 0 : 1;
                const pb = b.name.toLowerCase().startsWith(q) ? 0 : 1;
                return pa - pb || a.name.length - b.name.length || a.name.localeCompare(b.name);
            })
            .slice(0, 200);
        if (hits.length === 0) {
            return `<div class="explorer-filter-empty">No files match “${escHtml(this.filterText)}”</div>`;
        }
        return hits.map(f => {
            const at = f.name.toLowerCase().indexOf(q);
            const name = escHtml(f.name.slice(0, at)) + '<mark>' + escHtml(f.name.slice(at, at + q.length)) + '</mark>' + escHtml(f.name.slice(at + q.length));
            const rel = f.path.startsWith(root + '/') ? f.path.slice(root.length + 1) : f.path;
            const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
            const isSource = /\.(cpp|c|cc|cxx)$/i.test(f.name);
            return `
                <div class="explorer-item file filter-hit ${this.isActiveFile(f.path) ? 'active' : ''}" data-path="${escHtml(f.path)}" style="padding-left: 10px" title="${escHtml(rel)}">
                    ${this.getFileIcon(f.name)}
                    <span class="explorer-item-name">${name}</span>
                    ${dir ? `<span class="explorer-item-dir">${escHtml(dir)}</span>` : ''}
                    ${isSource ? this.renderStatusBadge(f.path) : ''}
                </div>`;
        }).join('');
    },

    /** Files marked Done anywhere under a folder. Counted once per draw, for every folder. */
    countDoneUnder(folderPath) {
        if (!this._doneByFolder) {
            this._doneByFolder = new Map();
            for (const [p, status] of Object.entries(this.fileStatuses)) {
                if (status !== 'done') continue;
                const parts = p.replace(/\\/g, '/').split('/');
                for (let i = parts.length - 1; i > 0; i--) {
                    const folder = parts.slice(0, i).join('/');
                    this._doneByFolder.set(folder, (this._doneByFolder.get(folder) || 0) + 1);
                }
            }
        }
        return this._doneByFolder.get(folderPath.replace(/\\/g, '/')) || 0;
    },

    /**
     * Render contest header with name (its platform in the tooltip) and actions
     */
    renderContestHeader() {
        const meta = this.contestMeta;
        const platform = meta.platform && meta.platform !== 'Other' ? `${meta.platform}\n` : '';
        const collapseIcon = this.contestCollapsed
            ? '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="9 18 15 12 9 6"/></svg>'
            : '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="6 9 12 15 18 9"/></svg>';

        return `
            <div class="cp-contest-header">
                <div class="cp-contest-info">
                    <span class="cp-contest-collapse" data-action="toggle-contest-collapse" title="${this.contestCollapsed ? 'Expand' : 'Collapse'}">${collapseIcon}</span>
                    <svg class="icon-contest" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="#ffa726" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
                    <span class="cp-contest-name" title="${escHtml(platform + I18n.t('Double-click to rename'))}">${escHtml(meta.name || 'Contest')}</span>
                </div>
                <div class="cp-contest-actions">
                    <button class="cp-action-btn" data-action="add-problem" title="Add Problem">
                        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                    </button>
                    <button class="cp-action-btn" data-action="contest-menu" title="Contest Settings">
                        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>
                    </button>
                </div>
            </div>
        `;
    },

    /**
     * Render progress bar showing solved / total
     */
    renderProgressBar() {
        if (!this.contestMeta || !this.contestMeta.problems) return '';

        const total = this.contestMeta.problems.length;
        const solved = this.contestMeta.problems.filter(p => p.status === 'ac').length;
        const pct = total > 0 ? Math.round((solved / total) * 100) : 0;

        return `
            <div class="cp-progress-section">
                <div class="cp-progress-bar">
                    <div class="cp-progress-fill" style="width: ${pct}%"></div>
                </div>
                <span class="cp-progress-text" title="${escHtml(I18n.t('Solved'))}" translate="no">${solved} / ${total}</span>
            </div>
        `;
    },

    /** The code of a failed verdict (WA, TLE, RE). Every other status is told by its icon alone. */
    renderVerdict(status, className) {
        const info = this.CP_STATUSES[status];
        return info?.badge ? `<span class="${className} cp-badge-${status}" title="${escHtml(I18n.t(info.label))}" translate="no">${info.badge}</span>` : '';
    },

    /**
     * Whether FILES beside a contest's problems is folded: as the user left it, else folded while
     * it would only repeat the problems above it.
     */
    filesFolded() {
        if (this.filesSectionCollapsed || this.filesSectionOpened) return this.filesSectionCollapsed;
        if (this.displayMode !== 'contest' || !this.contestMeta?.problems?.length || !this.tree) return false;
        const own = new Set(this.contestMeta.problems.map(prob => pathKey(this.problemFilePath(prob.id))));
        return this.tree.every(item => !item.isDirectory && !item.companions?.length && own.has(pathKey(item.path)));
    },

    /**
     * Render contest problem list — inline chip blocks for each problem
     */
    renderContestProblemList() {
        if (!this.contestMeta || !this.contestMeta.problems) return '';
        if (this.contestMeta.problems.length === 0) return '';

        // If contest is collapsed, don't render problem list
        if (this.contestCollapsed) return '';

        let html = '<div class="cp-problem-list">';
        html += '<div class="cp-problem-rows">';

        this.contestMeta.problems.forEach((prob, idx) => {
            const statusInfo = this.CP_STATUSES[prob.status] || this.CP_STATUSES.todo;
            const icon = this.STATUS_ICONS[prob.status] || this.STATUS_ICONS.todo;
            const isActive = this.isActiveProblem(prob.id);
            const isSelected = this.selectedChips.has(prob.id);
            const filePath = this.problemFilePath(prob.id);
            const timeStr = this.SessionTimer.getDisplay(prob.id);
            const tooltip = `Click to open · Right-click for options\nCtrl+click to select · Shift+click for range`;

            html += `
                <div class="cp-problem-row-item ${isActive ? 'active' : ''} ${isSelected ? 'cp-chip-selected' : ''} cp-status-${escHtml(prob.status || 'todo')}"
                     data-problem="${escHtml(prob.id)}" data-chip-idx="${idx}" data-path="${escHtml(filePath)}" title="${escHtml(tooltip)}">
                    <span class="cp-row-status" title="${escHtml(statusInfo.label)}">${icon}</span>
                    <span class="cp-row-id">${escHtml(prob.id)}</span>
                    <span class="cp-row-label" translate="no">${escHtml(prob.label || '')}</span>
                    ${this.renderVerdict(prob.status, 'cp-row-badge')}
                    ${Number.isFinite(prob.solvedAtMs) ? `<span class="cp-row-solved" translate="no" title="${escHtml(I18n.t('Solved {0} into the contest', this.solveText(prob.solvedAtMs)))}">+${this.solveText(prob.solvedAtMs)}</span>` : ''}
                    ${timeStr ? `<span class="cp-row-time">${escHtml(timeStr)}</span>` : ''}
                </div>
            `;
        });

        html += '</div>';

        // Selection action bar
        const selCount = this.selectedChips.size;
        if (selCount > 0) {
            html += `
                <div class="cp-chip-selbar">
                    <span class="cp-chip-selcount">${selCount} selected</span>
                    <button class="cp-chip-del-btn" data-action="delete-selected-problems" title="Delete selected problems">
                        <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4h6v2"/></svg>
                        Delete ${selCount}
                    </button>
                    <button class="cp-chip-clear-btn" data-action="clear-chip-selection" title="Clear selection">
                        <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                    </button>
                </div>`;
        }

        html += '</div>';
        return html;
    },

    /**
     * Check if a problem ID corresponds to the currently open file
     */
    isActiveProblem(problemId) {
        const currentPath = window.App?.currentFilePath || window.currentFilePath;
        if (!currentPath) return false;
        return this.problemOfFile(currentPath)?.id === problemId;
    },

    /**
     * Render items recursively
     */
    renderItems(items, depth) {
        return items.map(item => {
            const indent = this.indent(depth);
            const isExpanded = this.expandedFolders.has(item.path);

            if (item.isDirectory) {
                const done = this.countDoneUnder(item.path);
                return `
                    <div class="explorer-item folder ${isExpanded ? 'expanded' : ''} ${item.isBuild ? 'build-file' : ''}"
                         data-path="${escHtml(item.path)}"
                         style="padding-left: ${indent}px">
                        <span class="explorer-item-arrow">
                            <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2">
                                <polyline points="9 18 15 12 9 6"/>
                            </svg>
                        </span>
                        ${this.getFolderIcon(isExpanded)}
                        <span class="explorer-item-name">${escHtml(item.name)}</span>
                        ${done ? `<span class="explorer-folder-done" title="${done} marked Done">${this.ICONS.check}${done}</span>` : ''}
                    </div>
                    ${isExpanded && item.children ?
                        `<div class="explorer-children" style="--guide: ${indent + 7}px">${this.renderItems(item.children, depth + 1)}</div>`
                        : ''}
                `;
            } else {
                const isCpp = /\.(cpp|c|cc|cxx|h|hpp)$/i.test(item.name);
                const hasCompanions = item.companions && item.companions.length > 0;
                const isFileExpanded = this.expandedFiles.has(item.path);
                const note = this.fileNotes[item.path];
                const hasNote = !!note;

                // ==================== CONTEST MODE FILE RENDERING ====================
                if (this.displayMode === 'contest' && this.contestMeta && isCpp) {
                    const prob = this.problemOfFile(item.path);
                    const baseName = prob ? prob.id : item.name.replace(/\.[^.]+$/, '').toUpperCase();
                    const cpStatus = prob ? prob.status : 'todo';
                    const cpStatusInfo = this.CP_STATUSES[cpStatus] || this.CP_STATUSES.todo;
                    const cpIcon = this.STATUS_ICONS[cpStatus] || this.STATUS_ICONS.todo;
                    const timeStr = prob ? this.SessionTimer.getDisplay(prob.id) : '';
                    const metaApproaches = prob ? prob.approaches : [];
                    const hasMetaApproaches = metaApproaches.length > 0;
                    const hasChildren = hasCompanions || hasMetaApproaches;

                    let childCount = 0;
                    if (hasCompanions) childCount += item.companions.length;
                    if (hasMetaApproaches) childCount += metaApproaches.length;

                    let html = `
                        <div class="explorer-item file cp-file has-status cp-status-${escHtml(cpStatus)} ${hasChildren ? 'has-children' : ''} ${isFileExpanded ? 'expanded' : ''} ${this.isActiveFile(item.path) ? 'active' : ''}" 
                             data-path="${escHtml(item.path)}" data-problem-id="${escHtml(baseName)}"
                             ${hasNote ? `title="${escHtml(note)}"` : ''}
                             style="padding-left: ${indent}px">
                            ${hasChildren ? `
                                <span class="explorer-file-arrow" data-action="toggle-file">
                                    <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2">
                                        <polyline points="9 18 15 12 9 6"/>
                                    </svg>
                                </span>
                            ` : '<span class="explorer-file-spacer"></span>'}
                            ${this.getFileIcon(item.name)}
                            <span class="explorer-item-name">${escHtml(item.name)}</span>
                            ${cpStatus === 'todo' ? '' : `<span class="cp-status-icon" title="${escHtml(cpStatusInfo.label)}">${cpIcon}</span>`}
                            ${hasNote ? '<span class="explorer-note-icon" title="Click to edit">' + this.ICONS.note + '</span>' : ''}
                            ${timeStr ? `<span class="cp-time-display">${escHtml(timeStr)}</span>` : ''}
                            ${hasChildren ? `<span class="child-count" title="${childCount} child item(s)">${childCount}</span>` : ''}
                        </div>
                    `;

                    // Render children when expanded
                    if (hasChildren && isFileExpanded) {
                        html += '<div class="explorer-file-children">';

                        // Render approaches from .sameko
                        if (hasMetaApproaches) {
                            html += `<div class="cp-approach-group"><div class="cp-group-label">Approaches</div>`;
                            for (const appr of metaApproaches) {
                                const isActive = prob.activeApproach === appr.id;
                                const apprIcon = this.STATUS_ICONS[appr.status] || this.STATUS_ICONS.todo;
                                html += `
                                    <div class="explorer-item approach cp-approach ${isActive ? 'current' : ''}" 
                                         data-path="${escHtml(item.path)}" data-problem-id="${escHtml(baseName)}"
                                         data-approach-id="${escHtml(appr.id)}"
                                         style="padding-left: ${indent + 28}px">
                                        <span class="cp-approach-icon">${apprIcon}</span>
                                        <span class="explorer-item-name">${escHtml(appr.name)}</span>
                                        ${isActive ? '<span class="current-marker" title="Active">' + this.ICONS.check + '</span>' : ''}
                                    </div>
                                `;
                            }
                            html += '</div>';
                        }

                        // Render companion files
                        if (hasCompanions) {
                            html += `<div class="cp-companion-group"><div class="cp-group-label">Test Files</div>`;
                            for (const comp of item.companions) {
                                html += `
                                    <div class="explorer-item file companion" 
                                         data-path="${escHtml(comp.path)}" 
                                         style="padding-left: ${indent + 28}px">
                                        ${this.getFileIcon(comp.name)}
                                        <span class="explorer-item-name">${escHtml(comp.name)}</span>
                                    </div>
                                `;
                            }
                            html += '</div>';
                        }

                        html += '</div>';
                    }

                    return html;
                }

                // ==================== NORMAL MODE FILE RENDERING ====================
                const status = this.fileStatuses[item.path];
                const approaches = this.fileApproaches[item.path];
                const hasApproaches = approaches && approaches.versions && approaches.versions.length > 0;
                const hasChildren = hasCompanions || hasApproaches;

                let childCount = 0;
                if (hasCompanions) childCount += item.companions.length;
                if (hasApproaches) childCount += approaches.versions.length;

                let html = `
                    <div class="explorer-item file ${status ? 'has-status status-' + status : ''} ${hasChildren ? 'has-children' : ''} ${isFileExpanded ? 'expanded' : ''} ${item.isBuild ? 'build-file' : ''} ${this.isActiveFile(item.path) ? 'active' : ''}"
                         data-path="${escHtml(item.path)}"
                         ${hasNote ? `title="${escHtml(note)}"` : ''}
                         style="padding-left: ${indent}px">
                        ${hasChildren ? `
                            <span class="explorer-file-arrow" data-action="toggle-file">
                                <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2">
                                    <polyline points="9 18 15 12 9 6"/>
                                </svg>
                            </span>
                        ` : '<span class="explorer-file-spacer"></span>'}
                        ${this.getFileIcon(item.name)}
                        <span class="explorer-item-name">${escHtml(item.name)}</span>
                        ${hasNote ? '<span class="explorer-note-icon" title="Click to edit" data-note="' + escHtml(note.replace(/\n/g, ' ')) + '">' + this.ICONS.note + '</span>' : ''}
                        ${hasChildren ? `<span class="child-count" title="${childCount} child item(s)">${childCount}</span>` : ''}
                        ${isCpp ? this.renderStatusBadge(item.path) : ''}
                    </div>
                `;

                // Render children (companions + approaches) when expanded
                if (hasChildren && isFileExpanded) {
                    html += '<div class="explorer-file-children">';

                    // Render approach versions first
                    if (hasApproaches) {
                        for (const approach of approaches.versions) {
                            const isCurrent = approaches.current === approach.id;
                            const approachStatus = approach.status ? this.APPROACH_STATUS_TYPES[approach.status] : null;
                            html += `
                                <div class="explorer-item approach ${isCurrent ? 'current' : ''}" 
                                     data-path="${escHtml(item.path)}"
                                     data-approach-id="${escHtml(approach.id)}"
                                     style="padding-left: ${indent + 28}px">
                                    <svg class="explorer-icon approach-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="#9c27b0" stroke-width="2">
                                        <path d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/>
                                    </svg>
                                    <span class="explorer-item-name">${escHtml(approach.name)}</span>
                                    ${approachStatus ? `<span class="approach-status" style="color: ${approachStatus.color}" title="${escHtml(approachStatus.label)}">${this.ICONS[approachStatus.iconKey]}</span>` : ''}
                                    ${isCurrent ? '<span class="current-marker" title="Current approach">' + this.ICONS.check + '</span>' : ''}
                                </div>
                            `;
                        }
                    }

                    // Render companion files
                    if (hasCompanions) {
                        for (const comp of item.companions) {
                            html += `
                                <div class="explorer-item file companion" 
                                     data-path="${escHtml(comp.path)}" 
                                     style="padding-left: ${indent + 28}px">
                                    ${this.getFileIcon(comp.name)}
                                    <span class="explorer-item-name">${escHtml(comp.name)}</span>
                                </div>
                            `;
                        }
                    }

                    html += '</div>';
                }

                return html;
            }
        }).join('');
    },

    /**
     * Render empty state: the collections section once there is one, then a single
     * welcome block (Open Folder first, New Collection as the secondary link).
     */
    renderEmptyState() {
        if (!this.elements.tree) return;
        this.updateHeader();

        const hasCollections = this.categories.some(c => c.type !== 'contest');
        const categoriesHtml = hasCollections ? this.renderCategories() : '';
        const recent = this.otherFolders().slice(0, 5).map(path => `
            <button type="button" class="explorer-recent-folder" data-folder="${escHtml(path)}" title="${escHtml(path)}" translate="no">
                ${this.menuIcon('folder-simple-duo')}<span>${escHtml(this.baseOf(path) || path)}</span><small>${escHtml(this.baseOf(this.dirOf(path)))}</small>
            </button>`).join('');

        this._treeHtml = null;
        this.elements.tree.innerHTML = `
            <div class="explorer-empty">
                <svg class="ico explorer-empty-icon" width="44" height="44"><use href="#i-folder-open-duo"/></svg>
                <p class="explorer-empty-title">No folder opened</p>
                <div class="explorer-empty-actions">
                    <button class="explorer-open-btn" id="btn-explorer-open-empty">Open Folder</button>
                    <button class="cat-new-btn-empty" id="btn-new-category-empty">
                        <svg class="ico" width="13" height="13"><use href="#i-plus"/></svg>
                        New Collection
                    </button>
                </div>
            </div>
            ${recent ? `<div class="explorer-recent-folders"><div class="explorer-recent-label">Recent folders</div>${recent}</div>` : ''}
            <div class="explorer-fill"></div>
            ${categoriesHtml}
        `;
        for (const button of this.elements.tree.querySelectorAll('.explorer-recent-folder')) {
            button.addEventListener('click', () => this.openFolder(button.dataset.folder));
        }

        // Attach open folder event
        const openBtn = document.getElementById('btn-explorer-open-empty');
        if (openBtn) {
            openBtn.addEventListener('click', () => this.openFolderDialog());
        }
        // Attach new category event
        const newCatBtn = document.getElementById('btn-new-category-empty');
        if (newCatBtn) {
            newCatBtn.addEventListener('click', () => this.promptCreateCategory());
        }
        // Attach category event listeners
        this.attachCategoryEventListeners();
    },

    /**
     * Attach event listeners to tree items
     */
    attachTreeEventListeners() {
        // Rows are handled by the tree itself (bindTree in file-explorer-nav.js).
    },

});
