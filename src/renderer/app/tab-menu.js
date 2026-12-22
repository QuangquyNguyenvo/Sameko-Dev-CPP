/**
 * Sameko Dev C++ IDE - renderer: Tab context menu and the local-history settings fields.
 *
 * One of the files that used to be the single renderer/app.js. They are plain
 * <script> files sharing one global scope and are loaded by index.html in a
 * fixed order (see CODEBASE.md); nothing here may run at load time that needs
 * a function from a later file.
 */

// ============================================================================
// TAB CONTEXT MENU
// ============================================================================
let tabContextMenu = null;

const MENU_ICON = (paths) => `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
const NEW_FILE_ICON = MENU_ICON('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>');

function showTabContextMenu(e, tab) {
    openContextMenu(e, [
        {
            icon: MENU_ICON('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>'),
            label: 'Rename',
            action: () => startTabRename(tab.id)
        },
        {
            icon: MENU_ICON('<rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>'),
            label: 'Copy Path',
            action: () => {
                navigator.clipboard.writeText(tab.path);
                setStatus('Path copied to clipboard', 'success');
            },
            disabled: !tab.path
        },
        {
            icon: MENU_ICON('<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>'),
            label: 'Checkpoints',
            action: () => {
                if (typeof LocalHistory === 'undefined') return;
                setActive(tab.id);
                if (tab.path) LocalHistory.showHistoryModal(tab.path);
                else LocalHistory.showUntitledHistoryModal(tab);
            }
        },
        { divider: true },
        {
            icon: MENU_ICON('<rect x="3" y="4" width="18" height="16" rx="2"/><line x1="12" y1="4" x2="12" y2="20"/>'),
            label: 'Split Right',
            action: () => placeTab(tab.id, { side: 'right' })
        },
        {
            icon: MENU_ICON('<rect x="3" y="4" width="18" height="16" rx="2"/><line x1="3" y1="12" x2="21" y2="12"/>'),
            label: 'Split Down',
            action: () => placeTab(tab.id, { side: 'bottom' })
        },
        ...(App.isSplit ? [{
            icon: MENU_ICON('<rect x="3" y="4" width="18" height="16" rx="2"/>'),
            label: 'Close Split',
            action: () => closeSplit()
        }] : []),
        { divider: true },
        {
            icon: MENU_ICON('<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>'),
            label: 'Close',
            action: () => closeTab(tab.id)
        },
        {
            icon: MENU_ICON('<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="17" y1="11" x2="23" y2="11"/>'),
            label: 'Close Others',
            // One at a time: each may ask about unsaved changes, and the confirm
            // dialog shows one question at a time.
            action: async () => {
                for (const other of App.tabs.filter(t => t.id !== tab.id)) await closeTab(other.id);
            },
            disabled: App.tabs.length <= 1
        }
    ]);
}

// Right-click on the + button: the kind of file the new tab starts as. The languages other than
// C/C++ (built with the computer's own compiler, languages.js) sit in one submenu.
const NEW_FILE_OTHER_TYPES = [
    { ext: 'py', label: 'Python' },
    { ext: 'java', label: 'Java' },
    { ext: 'kt', label: 'Kotlin' },
    { ext: 'rs', label: 'Rust' },
    { ext: 'go', label: 'Go' },
    { ext: 'pas', label: 'Pascal' },
    { ext: 'js', label: 'JavaScript' }
];

const NEW_FILE_TYPES = [
    { ext: 'cpp', label: 'C++ file' },
    { ext: 'c', label: 'C file' },
    { label: 'Other Languages', children: NEW_FILE_OTHER_TYPES },
    { divider: true },
    { ext: 'inp', label: 'Input' },
    { ext: 'out', label: 'Output' },
    { ext: 'txt', label: 'Text' },
    { ext: 'md', label: 'Markdown' }
];

function showNewFileMenu(e) {
    const entry = t => t.divider ? t : t.children ? { icon: NEW_FILE_ICON, label: t.label, children: t.children.map(entry) } : {
        icon: NEW_FILE_ICON,
        label: t.label,
        hint: '.' + t.ext,
        action: () => newFile(t.ext)
    };
    openContextMenu(e, NEW_FILE_TYPES.map(entry));
}

/** One row of a context menu; a row with children opens them in a submenu on hover. */
function contextMenuRow(item) {
    if (item.divider) {
        const div = document.createElement('div');
        div.className = 'tab-context-sep';
        return div;
    }

    const menuItem = document.createElement('div');
    menuItem.className = 'tab-context-item' + (item.disabled ? ' disabled' : '') + (item.children ? ' has-sub' : '');
    const raw = item.raw ? ' translate="no"' : '';
    if (item.title) menuItem.title = item.title;
    menuItem.innerHTML = `<span class="tab-context-icon">${item.icon}</span><span class="tab-context-label"${raw}>${escHtml(item.label)}</span>`
        + (item.hint ? `<span class="tab-context-hint"${raw}>${escHtml(item.hint)}</span>` : '')
        + (item.children ? '<span class="tab-context-hint tab-context-arrow">›</span>' : '');

    if (item.children) {
        const sub = document.createElement('div');
        sub.className = 'tab-context-menu tab-context-sub';
        item.children.forEach(child => sub.appendChild(contextMenuRow(child)));
        menuItem.appendChild(sub);
        // Opens to the left when there is no room on the right, and stays inside the window.
        menuItem.addEventListener('mouseenter', () => {
            const row = menuItem.getBoundingClientRect();
            const width = sub.offsetWidth;
            menuItem.classList.toggle('flip', row.right + width + 8 > window.innerWidth);
            sub.style.top = `${Math.min(-6, window.innerHeight - 8 - row.top - sub.offsetHeight)}px`;
        });
        return menuItem;
    }

    if (!item.disabled) {
        menuItem.onclick = () => {
            if (tabContextMenu) tabContextMenu.remove();
            tabContextMenu = null;
            item.action();
        };
    }
    return menuItem;
}

/** A small menu at the mouse. items: {icon, label, hint?, title?, action, disabled?, raw?: a name of the user's}, {icon, label, children} or {divider: true}. */
function openContextMenu(e, items) {
    if (tabContextMenu) tabContextMenu.remove();

    // Styled by popups.css (.tab-context-menu), from the theme's tokens.
    tabContextMenu = document.createElement('div');
    tabContextMenu.className = 'tab-context-menu';

    items.forEach(item => tabContextMenu.appendChild(contextMenuRow(item)));

    // Kept inside the window when opened near its right or bottom edge.
    tabContextMenu.style.left = '0px';
    tabContextMenu.style.top = '0px';
    document.body.appendChild(tabContextMenu);
    // offsetWidth, not getBoundingClientRect: the opening motion scales the menu.
    const { offsetWidth: width, offsetHeight: height } = tabContextMenu;
    tabContextMenu.style.left = `${Math.max(4, Math.min(e.clientX, window.innerWidth - width - 8))}px`;
    tabContextMenu.style.top = `${Math.max(4, Math.min(e.clientY, window.innerHeight - height - 8))}px`;

    // Closes on a click outside or Escape. A menu that is gone (an item was chosen, another one
    // opened) only takes its listeners away: they must not close the next menu.
    // Listening starts at once, except for the click that opened it: with a timer in between, a quick
    // click elsewhere was missed on a busy computer and the menu stayed.
    const menu = tabContextMenu;
    const opener = window.event;
    const closeMenu = (e) => {
        if (e === opener) return;
        if (menu === tabContextMenu) {
            if (e.type === 'keydown' ? e.key !== 'Escape' : menu.contains(e.target)) return;
            if (e.type === 'keydown') e.stopPropagation();
            menu.remove();
            tabContextMenu = null;
        }
        document.removeEventListener('click', closeMenu);
        document.removeEventListener('keydown', closeMenu, true);
    };
    document.addEventListener('click', closeMenu);
    document.addEventListener('keydown', closeMenu, true);
    return menu;
}

// ============================================================================
// LOCAL HISTORY SETTINGS INTEGRATION
// ============================================================================
function initLocalHistorySettings() {
    // Sync settings from App.settings to LocalHistory module
    if (typeof LocalHistory !== 'undefined' && App.settings.localHistory) {
        LocalHistory.settings = { ...LocalHistory.settings, ...App.settings.localHistory };
    }

    // Settings UI elements
    const enabledToggle = document.getElementById('set-localHistoryEnabled');
    const maxVersionsInput = document.getElementById('set-localHistoryMaxVersions');
    const maxDaysInput = document.getElementById('set-localHistoryMaxDays');
    const maxSizeInput = document.getElementById('set-localHistoryMaxSize');

    if (enabledToggle) {
        enabledToggle.checked = App.settings.localHistory?.enabled ?? true;
        enabledToggle.onchange = () => {
            App.settings.localHistory.enabled = enabledToggle.checked;
            if (typeof LocalHistory !== 'undefined') {
                LocalHistory.settings.enabled = enabledToggle.checked;
            }
        };
    }

    if (maxVersionsInput) {
        maxVersionsInput.value = App.settings.localHistory?.maxVersions ?? 20;
        maxVersionsInput.onchange = () => {
            App.settings.localHistory.maxVersions = parseInt(maxVersionsInput.value) || 20;
            if (typeof LocalHistory !== 'undefined') {
                LocalHistory.settings.maxVersions = App.settings.localHistory.maxVersions;
            }
        };
    }

    if (maxDaysInput) {
        maxDaysInput.value = App.settings.localHistory?.maxAgeDays ?? 7;
        maxDaysInput.onchange = () => {
            App.settings.localHistory.maxAgeDays = parseInt(maxDaysInput.value) || 7;
            if (typeof LocalHistory !== 'undefined') {
                LocalHistory.settings.maxAgeDays = App.settings.localHistory.maxAgeDays;
            }
        };
    }

    if (maxSizeInput) {
        maxSizeInput.value = App.settings.localHistory?.maxFileSizeKB ?? 1024;
        maxSizeInput.onchange = () => {
            App.settings.localHistory.maxFileSizeKB = parseInt(maxSizeInput.value) || 1024;
            if (typeof LocalHistory !== 'undefined') {
                LocalHistory.settings.maxFileSizeKB = App.settings.localHistory.maxFileSizeKB;
            }
        };
    }
}

// Initialize Local History settings when DOM is ready
document.addEventListener('DOMContentLoaded', () => {
    // Wait a bit for other modules to load
    setTimeout(initLocalHistorySettings, 100);
});

// Listen for theme customizer save events
window.addEventListener('themeCustomizerSave', (e) => {
    // IDE integrations can listen to this event to apply theme changes
    // e.detail.theme contains the full theme data (meta, colors, editor, terminal)
    // e.detail.timestamp contains the save timestamp
});
