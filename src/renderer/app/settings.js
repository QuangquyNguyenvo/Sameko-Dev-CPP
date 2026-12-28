/**
 * Sameko Dev C++ IDE - renderer: Settings load/save, the Settings dialog, keybinding editor, auto-save.
 *
 * One of the files that used to be the single renderer/app.js. They are plain
 * <script> files sharing one global scope and are loaded by index.html in a
 * fixed order (see CODEBASE.md); nothing here may run at load time that needs
 * a function from a later file.
 */

// ============================================================================
// SETTINGS
// ============================================================================
/** Versions before profiles stored every shortcut; what equals the profile's own key is no change. */
function changedKeys(saved, profile) {
    const own = Keymaps.keysOf(profile);
    return Object.fromEntries(Object.entries(saved || {}).filter(([action, combo]) => action in own && own[action] !== combo));
}

/** A section of saved settings, or nothing when the file holds something else there. */
const savedSection = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

/**
 * Saved settings over the defaults: settings.json at startup, or a file from Settings › Import
 * (settings-profile.js), which is why every section is checked to be an object.
 */
function settingsFromSaved(saved) {
    const section = name => ({ ...DEFAULT_SETTINGS[name], ...savedSection(saved[name]) });
    const appearance = savedSection(saved.appearance);
    return {
        editor: section('editor'),
        compiler: section('compiler'),
        execution: section('execution'),
        appearance: sanitizeAppearanceSettings({
            ...DEFAULT_SETTINGS.appearance,
            ...appearance,
            perTheme: savedSection(appearance.perTheme)
        }),
        startup: section('startup'),
        terminal: section('terminal'),
        panels: section('panels'),
        oj: section('oj'),
        template: section('template'),
        keymap: Object.hasOwn(Keymaps.PROFILES, saved.keymap) ? saved.keymap : 'default',
        keymaps: { ...savedSection(saved.keymaps) },
        keybindings: changedKeys(savedSection(saved.keybindings), 'default'),
        keybindingsVim: changedKeys(savedSection(saved.keybindingsVim), 'vim'),
        // Settings › Compiler › Other Languages. Left out here, the first save after a restart
        // dropped them from settings.json.
        languages: { ...savedSection(saved.languages) },
        snippets: Array.isArray(saved.snippets) ? saved.snippets : DEFAULT_SETTINGS.snippets,
        hiddenSnippets: Array.isArray(saved.hiddenSnippets) ? saved.hiddenSnippets : [],
        localHistory: section('localHistory'),
        discord: section('discord'),
        updates: section('updates')
    };
}

function loadSettings() {
    try {
        let saved = null;
        if (window.electronAPI?.loadSettings) {
            saved = window.electronAPI.loadSettings();
        } else {
            const storedStr = localStorage.getItem('ide-settings');
            if (storedStr) saved = JSON.parse(storedStr);
        }

        if (saved) App.settings = settingsFromSaved(saved);
    } catch (e) {
        console.log('Using default settings', e);
    }
}

async function clearThemeBackgroundOverrides() {
    try {
        if (typeof ThemeManager !== 'undefined' && ThemeManager.builtinThemeIds) {
            await Promise.all(ThemeManager.builtinThemeIds.map(id => ThemeManager.resetBackgroundOverrides(id)));
        }
    } catch (e) {
        console.warn('Failed to clear saved theme backgrounds', e);
    }
}

function sanitizeAppearanceSettings(appearance) {
    if (!appearance) return DEFAULT_SETTINGS.appearance;

    const normalizeBgUrl = (url) => {
        if (!url) return '';
        const cleaned = String(url).trim();
        if (!cleaned) return '';

        // Guard against bogus values like '\\' or root-only paths that break background loading
        const invalidSingletons = ['\\', '/', '.', './', '..'];
        if (invalidSingletons.includes(cleaned)) return '';

        // If url starts with just 'file://' with nothing else, treat as invalid
        if (cleaned.toLowerCase() === 'file://' || cleaned.toLowerCase() === 'file:') return '';

        return cleaned;
    };

    const cleanedAppearance = { ...appearance };
    cleanedAppearance.bgUrl = normalizeBgUrl(appearance.bgUrl);

    if (!cleanedAppearance.perTheme) cleanedAppearance.perTheme = {};
    for (const themeId of Object.keys(cleanedAppearance.perTheme)) {
        const bgUrl = cleanedAppearance.perTheme[themeId]?.bgUrl;
        const normalized = normalizeBgUrl(bgUrl);
        if (normalized) {
            cleanedAppearance.perTheme[themeId] = {
                ...cleanedAppearance.perTheme[themeId],
                bgUrl: normalized
            };
        } else {
            delete cleanedAppearance.perTheme[themeId].bgUrl;
        }
    }

    return cleanedAppearance;
}

// Coalesce bursts (every Ctrl+wheel tick used to rewrite settings.json).
let saveSettingsTimer = null;
function saveSettingsSoon(delay = 400) {
    if (saveSettingsTimer) clearTimeout(saveSettingsTimer);
    saveSettingsTimer = setTimeout(() => { saveSettingsTimer = null; saveSettings(); }, delay);
}

function saveSettings() {
    try {
        if (window.electronAPI?.saveSettings) {
            return window.electronAPI.saveSettings(App.settings);
        } else {
            localStorage.setItem('ide-settings', JSON.stringify(App.settings));
            return Promise.resolve({ success: true });
        }
    } catch (e) {
        console.error('Failed to save settings', e);
        return Promise.reject(e);
    }
}

let languageListSeq = 0;

/**
 * Settings › Compiler › Other Languages: per language, what was found on this computer and a
 * path to use instead. The paths are saved as settings.languages.<id>.path, which the main
 * process reads at each build (app/services/compiler/toolchain/languages.js).
 * @param {Object<string,string>} [typed] - the paths in the boxes now, to check before saving
 */
async function renderLanguageSettings(typed) {
    const list = document.getElementById('languages-list');
    if (!list || !window.electronAPI?.listLanguages) return;
    const seq = ++languageListSeq;
    const saved = App.settings.languages || {};
    const values = typed || Object.fromEntries(Object.entries(saved).map(([id, v]) => [id, (v && v.path) || '']));
    if (!list.children.length) list.innerHTML = '<p class="setting-desc">Looking for compilers...</p>';
    let languages = [];
    try {
        languages = await window.electronAPI.listLanguages(typed || null);
    } catch (err) {
        list.innerHTML = `<p class="setting-desc">${escHtml(String(err && err.message || err))}</p>`;
        return;
    }
    if (seq !== languageListSeq) return;   // a newer request is on its way
    list.innerHTML = languages.map((l) => {
        const hint = l.found ? l.path : l.error;
        const status = l.found
            ? `<span class="language-status found" translate="no" title="${escHtml(hint)}">${escHtml(l.version || '')}</span>`
            : `<span class="language-status" title="${escHtml(hint)}">Not found</span>`;
        return `<div class="language-row${l.found ? ' found' : ''}">
            <span class="language-dot"></span>
            <span class="language-name"><span translate="no">${escHtml(l.name)}</span>${status}</span>
            <input type="text" class="language-path" data-lang="${escHtml(l.id)}" spellcheck="false"
                placeholder="${escHtml(l.found ? l.path : 'Path to the compiler or interpreter')}" value="${escHtml(values[l.id] || '')}">
        </div>`;
    }).join('');
    // The list arrives late: a search typed meanwhile must look through it too.
    const search = document.getElementById('settings-search')?.value;
    if (search) applySettingsSearch(search);
}

/** The Other Languages boxes as { id: path } (asSettings: { id: { path } }, empty ones left out). */
function readLanguageInputs(asSettings = false) {
    const out = {};
    document.querySelectorAll('#languages-list .language-path').forEach((input) => {
        const value = input.value.trim().replace(/^"(.*)"$/, '$1');
        if (asSettings) { if (value) out[input.dataset.lang] = { path: value }; }
        else out[input.dataset.lang] = value;
    });
    // The list may not be rendered yet (Settings closed before it arrived): keep what was saved.
    if (asSettings && !document.querySelector('#languages-list .language-path')) return App.settings.languages || {};
    return out;
}

/** Performance Mode turns the minimap off: its switch is greyed out then, not left looking on. */
function syncMinimapSwitch() {
    const perf = !!document.getElementById('set-performanceMode')?.checked;
    const box = document.getElementById('set-minimap');
    const row = box?.closest('.setting-row');
    if (!box || !row) return;
    box.disabled = perf;
    row.style.opacity = perf ? '0.55' : '';
    row.title = perf ? 'Performance Mode turns the minimap off' : '';
}

// ----------------------------------------------------------------------------
// The Settings form, one table per page. Every control that maps onto one settings value is a
// row: openSettings() fills the form from App.settings (loadFormFields) and Save reads it back
// (readFormFields), in the order of the rows. A new plain setting is one row here, plus its
// control in index.html, its default in DEFAULT_SETTINGS and its translations.
//   id        the control's element id; none for a value no single control holds
//   path      where it lives in App.settings ('editor.fontSize'); Save creates a missing section
//   kind      'check' for a checkbox; the default is a text box or select (.value)
//   optional  the page may lack this control (older markup): skip the row
//   load      settings value -> what the control shows; omitted: shown as it is
//             (a checkbox takes any value as true/false); null: openSettings fills it by hand
//   save      the control (null without id) -> settings value; omitted: .checked or .value
// ----------------------------------------------------------------------------
const settingsAt = (path) => path.split('.').reduce((o, k) => o?.[k], App.settings);

function setSettingsAt(path, value) {
    const keys = path.split('.');
    const last = keys.pop();
    keys.reduce((o, k) => (o[k] ??= {}), App.settings)[last] = value;
}

function loadFormFields(fields) {
    for (const f of fields) {
        if (f.load === null) continue;
        const el = document.getElementById(f.id);
        if (!el && f.optional) continue;
        const value = f.load ? f.load(settingsAt(f.path)) : settingsAt(f.path);
        if (f.kind === 'check') el.checked = value;
        else el.value = value;
    }
}

function readFormFields(fields) {
    for (const f of fields) {
        const el = f.id ? document.getElementById(f.id) : null;
        if (f.id && !el && f.optional) continue;
        setSettingsAt(f.path, f.save ? f.save(el) : f.kind === 'check' ? el.checked : el.value);
    }
}

const NOT_FALSE = (v) => v !== false;   // on unless saved as off
const IS_TRUE = (v) => v === true;      // off unless saved as on
const asInt = (el) => parseInt(el.value);
const compareModeOf = (v) => ['lines', 'nocase'].includes(v) ? v : 'tokens';
const terminalCwdModeOf = (v) => ['file', 'workspace', 'home'].includes(v) ? v : 'file';

/** Validate and clamp autoSaveDelay. */
function clampAutoSaveDelay(el) {
    let delay = parseInt(el.value);
    if (isNaN(delay) || delay < 1) delay = 3;
    if (delay > 300) delay = 300;
    return delay;
}

function memoryLimitOf(el) {
    const memoryLimitMB = parseInt(el.value, 10);
    return Number.isFinite(memoryLimitMB) && memoryLimitMB >= 0 ? memoryLimitMB : 256;
}

// Monaco's spacing when none is set. The slider stands on it, and saving it there keeps 0.
const DEFAULT_LINE_HEIGHT = navigator.platform?.toLowerCase().includes('mac') ? 1.5 : 1.35;
function lineHeightOf(el) {
    const value = parseFloat(el.value);
    return value === DEFAULT_LINE_HEIGHT || !(value >= 1 && value <= 2.5) ? 0 : value;
}

const EDITOR_FORM_FIELDS = [
    { id: 'set-fontSize', path: 'editor.fontSize', load: null, save: asInt },   // with its "px" label
    { id: 'set-lineHeight', path: 'editor.lineHeight', load: null, save: lineHeightOf },   // with its "×" label
    { path: 'editor.fontFamily', load: null, save: () => normalizeFontFamilyInput(getSelectedFontFamily()) },   // select + custom box
    { id: 'set-tabSize', path: 'editor.tabSize', save: asInt },
    { id: 'set-indentWithTabs', path: 'editor.indentWithTabs', kind: 'check' },
    { id: 'set-scrollBeyondLastLine', path: 'editor.scrollBeyondLastLine', kind: 'check' },
    { id: 'set-vimMode', path: 'editor.vimMode', kind: 'check' },
    { id: 'set-minimap', path: 'editor.minimap', kind: 'check' },
    { id: 'set-wordWrap', path: 'editor.wordWrap', kind: 'check' },
    { id: 'set-cursorStyle', path: 'editor.cursorStyle', load: (v) => CURSOR_STYLES.includes(v) ? v : 'line' },
    { id: 'set-cursorBlinking', path: 'editor.cursorBlinking', load: (v) => CURSOR_BLINKING.includes(v) ? v : 'smooth' },
    { id: 'set-cursorSmoothCaret', path: 'editor.cursorSmoothCaret', kind: 'check' },
    { id: 'set-startupBehavior', path: 'startup.behavior', load: (v) => v || DEFAULT_SETTINGS.startup.behavior },
    { id: 'set-editorColorScheme', path: 'editor.colorScheme', load: (v) => v || 'auto' },
    { id: 'set-autoSave', path: 'editor.autoSave', kind: 'check' },
    { id: 'set-autoSaveDelay', path: 'editor.autoSaveDelay', load: null, save: clampAutoSaveDelay },   // loadEditorPage greys it out with the switch
    { id: 'set-formatStyle', path: 'editor.formatStyle', load: (v) => FORMAT_STYLE_NAMES[v] ? v : 'google' },
    { id: 'set-formatOnSave', path: 'editor.formatOnSave', kind: 'check' },
    { id: 'set-liveCheck', path: 'editor.liveCheck', kind: 'check' },
    { id: 'set-liveCheckDelay', path: 'editor.liveCheckDelay', load: (v) => v || 1000, save: (el) => parseInt(el.value) || 1000 },
    { id: 'set-intellisense', path: 'editor.intellisense', kind: 'check', load: NOT_FALSE },
    { id: 'set-argumentPlaceholders', path: 'editor.argumentPlaceholders', kind: 'check', load: IS_TRUE },
    { id: 'set-keywords', path: 'editor.keywords', kind: 'check', load: NOT_FALSE },
    { id: 'set-snippets-enabled', path: 'editor.snippets', kind: 'check', load: NOT_FALSE }
];

const COMPILER_FORM_FIELDS = [
    { id: 'set-cppStandard', path: 'compiler.cppStandard' },
    { id: 'set-optimization', path: 'compiler.optimization' },
    { id: 'set-warnings', path: 'compiler.warnings', kind: 'check' },
    { id: 'set-useLLD', path: 'compiler.useLLD', kind: 'check', optional: true, load: NOT_FALSE },
    { id: 'set-singleFileMode', path: 'compiler.singleFileMode', kind: 'check', optional: true, load: NOT_FALSE },
    { id: 'set-largeStack', path: 'compiler.largeStack', kind: 'check', optional: true, load: NOT_FALSE },
    { id: 'set-extraFlags', path: 'compiler.extraFlags', optional: true, load: (v) => v || '', save: (el) => el.value.trim() },
    { path: 'languages', load: null, save: () => readLanguageInputs(true) }   // Other Languages: loadCompilerPage renders the list
];

const EXECUTION_FORM_FIELDS = [
    { id: 'set-timeLimitEnabled', path: 'execution.timeLimitEnabled', kind: 'check' },
    { id: 'set-timeLimitSeconds', path: 'execution.timeLimitSeconds', save: asInt },
    { id: 'set-memoryLimitMB', path: 'execution.memoryLimitMB', load: (v) => v ?? 256, save: memoryLimitOf },
    { id: 'set-compareMode', path: 'execution.compareMode', load: compareModeOf, save: (el) => compareModeOf(el.value) },
    { id: 'set-clearTerminal', path: 'execution.clearTerminal', kind: 'check' },
    { id: 'set-showTerminalOnRun', path: 'execution.showTerminalOnRun', kind: 'check', load: NOT_FALSE },
    { id: 'set-autoSendInput', path: 'execution.autoSendInput', kind: 'check' },
    { id: 'set-useExternalTerminal', path: 'execution.useExternalTerminal', kind: 'check' },
    { id: 'set-realtimeOutput', path: 'execution.realtimeOutput', kind: 'check', optional: true, load: NOT_FALSE }
];

const TERMINAL_FORM_FIELDS = [
    { id: 'set-terminalColorScheme', path: 'terminal.colorScheme', load: (v) => v || 'ansi-16' },
    // Interactive terminal (shell tabs)
    { id: 'set-terminalShellPath', path: 'terminal.shellPath', optional: true, load: (v) => v || '', save: (el) => el.value.trim() },
    { id: 'set-terminalCwdMode', path: 'terminal.cwdMode', optional: true, load: terminalCwdModeOf, save: (el) => terminalCwdModeOf(el.value) },
    { id: 'set-terminalFontSize', path: 'terminal.fontSize', optional: true, load: null, save: (el) => parseInt(el.value) || 13 }   // with its "px" label
];

// Panel font size. Saved after ShellTerminal.applySettings(), which falls back to it.
const PANEL_FONT_FORM_FIELD = { id: 'set-panelFontSize', path: 'execution.panelFontSize', optional: true, load: null, save: (el) => parseInt(el.value) || 13 };

const APPEARANCE_FORM_FIELDS = [
    { id: 'set-theme', path: 'appearance.theme' },   // its options come from populateThemeDropdowns()
    { id: 'set-performanceMode', path: 'appearance.performanceMode', kind: 'check' },
    { id: 'set-cursorTrail', path: 'appearance.cursorTrail', kind: 'check', load: NOT_FALSE },
    { id: 'set-reduceMotion', path: 'appearance.reduceMotion', kind: 'check' },
    { id: 'set-animatedBackground', path: 'appearance.animatedBackground', kind: 'check', load: NOT_FALSE },
    { id: 'set-uiScale', path: 'appearance.uiScale', load: (v) => String(v ?? 'auto'), save: (el) => el.value === 'auto' ? 'auto' : Number(el.value) },
    { id: 'set-language', path: 'appearance.language', load: null },   // options and value: loadAppearancePage
    // Background settings (optional - may not exist if Background section removed)
    { id: 'set-bgOpacity', path: 'appearance.bgOpacity', optional: true, load: null, save: (el) => parseInt(el.value) }
];

const TEMPLATE_FORM_FIELDS = [
    { id: 'set-template', path: 'template.code', load: null },     // the C++ and C texts: setTemplateText in loadTemplatePage
    { id: 'set-template-c', path: 'template.cCode', load: null },
    { id: 'set-head-comment', path: 'template.headComment', load: (v) => v || '' },
    { path: 'template.others', load: null, save: () => changedOtherTemplates() }
];

const UPDATES_FORM_FIELDS = [
    { id: 'set-updatesPrerelease', path: 'updates.prerelease', kind: 'check', optional: true, load: IS_TRUE }
];

/** The "12px" text beside a slider. */
function showRangeValue(labelId, value, unit) {
    const label = document.getElementById(labelId);
    if (label) label.textContent = value + unit;
}

/** Keeps the text beside a slider current while it is dragged. */
function bindRangeLabel(slider, labelId, unit) {
    slider.oninput = () => showRangeValue(labelId, slider.value, unit);
}

/** The auto-save delay box follows the Auto Save switch. */
function applyAutoSaveState(delayInput, enabled) {
    delayInput.disabled = !enabled;
    delayInput.style.opacity = enabled ? '1' : '0.5';
}

/** Sets a button's click handler; optional: the page may lack the button. */
function bindClick(id, handler, optional = false) {
    const el = document.getElementById(id);
    if (!el && optional) return;
    el.onclick = handler;
}

function initSettings() {
    wireSettingsDialog();
    wireHeaderUpdateButton();
    initSettingsSearch();
    bindClick('btn-detect-languages', () => renderLanguageSettings(readLanguageInputs()), true);
    wireSettingsTabs();
    wireEditorControls();
    wireAppearanceControls();
    wireSettingsFooter();
    wireClearPchButton();
    wireTemplateControls();

    // Keybindings reset button
    bindClick('btn-keybindings-reset', resetKeybindings, true);

    // Initialize About & Updates
    initAbout();
}

function wireSettingsDialog() {
    bindClick('btn-settings', openSettings);
    document.getElementById('set-performanceMode')?.addEventListener('change', syncMinimapSwitch);
    bindClick('settings-close', closeSettings);
    document.getElementById('settings-overlay').onclick = e => {
        if (e.target.id === 'settings-overlay') closeSettings();
    };
}

/** Header restart/update button */
function wireHeaderUpdateButton() {
    bindClick('btn-restart-update', () => {
        if (isPortableVersion) {
            if (pendingUpdateVersion) openPortableUpdate(pendingUpdateVersion);
        } else if (updateDownloaded && window.electronAPI?.quitAndInstall) {
            // Installer: Restart to install
            window.electronAPI.quitAndInstall();
        }
    }, true);
}

function wireSettingsTabs() {
    document.querySelectorAll('.settings-tab').forEach(tab => {
        tab.onclick = () => {
            clearSettingsSearch();
            // Remove active from all tabs
            document.querySelectorAll('.settings-tab').forEach(t => t.classList.remove('active'));
            document.querySelectorAll('.settings-panel').forEach(p => p.classList.remove('active'));

            // Add active to clicked tab
            tab.classList.add('active');
            const panelId = 'panel-' + tab.dataset.tab;
            document.getElementById(panelId)?.classList.add('active');
            document.querySelector('#settings-popup .settings-content').scrollTop = 0;
            if (tab.dataset.tab === 'template') showTemplateEditor();
            if (tab.dataset.tab === 'backup' && typeof ThemeMarketplace !== 'undefined') ThemeMarketplace.renderBackupScreens();

            // Re-apply theme colors to fix inline styles
            updateThemePreview();

            // Refresh snippets list if switching to snippets tab
            if (tab.dataset.tab === 'snippets' && typeof renderSnippetsList === 'function') {
                renderSnippetsList();
            }

            // Initialize marketplace carousel when opening appearance tab
            if (tab.dataset.tab === 'appearance' && typeof ThemeMarketplace !== 'undefined') {
                ThemeMarketplace.renderCarousel({ revealActive: true });
            }
        };
    });
}

function wireEditorControls() {
    bindRangeLabel(document.getElementById('set-fontSize'), 'val-fontSize', 'px');
    bindRangeLabel(document.getElementById('set-lineHeight'), 'val-lineHeight', '×');

    const fontFamilySelect = document.getElementById('set-fontFamily');
    const fontFamilyCustom = document.getElementById('set-fontFamilyCustom');
    if (fontFamilySelect && fontFamilyCustom) {
        fontFamilySelect.onchange = () => {
            const isCustom = fontFamilySelect.value === 'custom';
            fontFamilyCustom.style.display = isCustom ? 'block' : 'none';
            if (isCustom) {
                if (!fontFamilyCustom.value.trim()) {
                    fontFamilyCustom.value = App.settings.editor.fontFamily || DEFAULT_SETTINGS.editor.fontFamily;
                }
                fontFamilyCustom.focus();
                fontFamilyCustom.select();
            }
        };
    }

    // AutoSave Checkbox Toggle
    const autoSaveSwitch = document.getElementById('set-autoSave');
    const autoSaveInput = document.getElementById('set-autoSaveDelay');
    if (autoSaveSwitch && autoSaveInput) {
        autoSaveSwitch.onchange = () => applyAutoSaveState(autoSaveInput, autoSaveSwitch.checked);
    }
}

function wireAppearanceControls() {
    // Appearance: open customizer for current theme
    bindClick('btn-open-customizer', () => {
        const currentThemeId = document.getElementById('set-theme')?.value || App.settings?.appearance?.theme;
        if (typeof ThemeCustomizer !== 'undefined') {
            ThemeCustomizer.open(currentThemeId || null);
        }
    }, true);

    // Live Background Opacity (optional - may not exist if Background section removed)
    const bgOpacitySlider = document.getElementById('set-bgOpacity');
    if (bgOpacitySlider) bindRangeLabel(bgOpacitySlider, 'val-bgOpacity', '%');

    // Live Theme Update
    document.getElementById('set-theme').onchange = () => {
        const newTheme = document.getElementById('set-theme').value;
        // Apply to whole app immediately
        if (typeof ThemeManager !== 'undefined') {
            ThemeManager.setTheme(newTheme);
            // Update background input for this theme (if exists)
            const perTheme = App.settings.appearance.perTheme || {};
            const themeSettings = perTheme[newTheme] || {};
            const canonicalBg = ThemeManager.getBackgroundOverrides(newTheme);
            const themeBgUrl = canonicalBg?.appBackground ?? themeSettings.bgUrl ?? ThemeManager.themes.get(newTheme)?.colors?.appBackground ?? '';
            const bgUrlInput = document.getElementById('set-bgUrl');
            if (bgUrlInput) bgUrlInput.value = themeBgUrl;

            const oldTheme = App.settings.appearance.theme;
            App.settings.appearance.theme = newTheme;
            applyBackgroundSettings();
            App.settings.appearance.theme = oldTheme;

            updateThemePreview();
        }
    };

    const bgFileInput = document.getElementById('set-bgFile');
    if (bgFileInput) {
        bgFileInput.onchange = e => {
            const file = e.target.files[0];
            if (file) {
                const filePath = window.electronAPI?.getPathForFile?.(file) || '';
                if (filePath) {
                    const cleanPath = filePath.replace(/\\/g, '/');
                    const bgUrlInput = document.getElementById('set-bgUrl');
                    if (bgUrlInput) bgUrlInput.value = cleanPath;
                } else {
                    const reader = new FileReader();
                    reader.onload = ev => {
                        const bgUrlInput = document.getElementById('set-bgUrl');
                        if (bgUrlInput) bgUrlInput.value = ev.target.result;
                    };
                    reader.readAsDataURL(file);
                }
            }
        };
    }

    // Reset background button (optional - may not exist if Background section removed)
    bindClick('btn-reset-bg', () => {
        const bgUrlInput = document.getElementById('set-bgUrl');
        if (bgUrlInput) bgUrlInput.value = '';
    }, true);
}

function wireSettingsFooter() {
    bindClick('btn-save-settings', saveSettingsAndClose);
    bindClick('btn-reset-settings', resetSettings);
    // Export / Import the whole setup to a file (ui/settings-profile.js, loaded on first use).
    const profile = () => loadScript('renderer/ui/settings-profile.js').then(() => SettingsProfile);
    bindClick('btn-export-settings', () => profile().then(p => p.exportToFile()));
    bindClick('btn-import-settings', () => profile().then(p => p.importFromFile()));
}

/** Clear PCH Cache button */
function wireClearPchButton() {
    const clearPchBtn = document.getElementById('btn-clear-pch');
    if (clearPchBtn) {
        clearPchBtn.onclick = async () => {
            clearPchBtn.textContent = 'Clearing...';
            clearPchBtn.disabled = true;

            const flags = buildCompileFlags();
            const result = await window.electronAPI.cleanPCHCache({ flags });

            if (result && result.success) {
                clearPchBtn.textContent = 'Rebuilding PCH...';
                setTimeout(() => {
                    clearPchBtn.textContent = 'Done!';
                    setTimeout(() => {
                        clearPchBtn.textContent = 'Clear PCH Cache'; // English source; i18n translates it
                        clearPchBtn.disabled = false;
                    }, 1500);
                }, 800);
            } else {
                clearPchBtn.textContent = 'Failed!';
                clearPchBtn.style.backgroundColor = 'var(--red-primary)';
                setTimeout(() => {
                    clearPchBtn.textContent = 'Clear PCH Cache'; // English source; i18n translates it
                    clearPchBtn.disabled = false;
                    clearPchBtn.style.backgroundColor = '';
                }, 2000);
            }
        };
    }
}

function wireTemplateControls() {
    // Template reset button
    bindClick('btn-template-reset', resetTemplate, true);

    // Template add from file button
    bindClick('btn-import-template-from-file', importTemplateFromFile, true);
    document.querySelectorAll('#panel-template .template-lang[data-lang]').forEach((b) => {
        b.onclick = () => switchTemplateLang(b.dataset.lang);
    });
    const otherTemplate = document.getElementById('template-other-lang');
    if (otherTemplate) otherTemplate.onchange = () => { if (otherTemplate.value) switchTemplateLang(otherTemplate.value); };

    // Template Monaco editor will be initialized when settings panel opens
}

// ============================================================================
// SETTINGS SEARCH
// ============================================================================
// Typing in the header search shows every panel at once, keeping only the rows that match
// (label, tooltip, select options, keybinding name or key). A panel whose own name matches
// is shown whole. Clicking a tab or clearing the box returns to the normal one-panel view.
const SETTINGS_SEARCH_ITEMS = '.setting-row, .template-new-file, .keybinding-item, .languages-card, .backup-actions';

function initSettingsSearch() {
    const input = document.getElementById('settings-search');
    if (!input) return;
    input.addEventListener('input', () => applySettingsSearch(input.value));
}

function settingsSearchText(el) {
    const parts = [el.textContent];
    el.querySelectorAll('[title]').forEach(t => parts.push(t.title));
    parts.push(I18n.sourceText(el));   // English words match in every language
    return parts.join(' ').toLowerCase().replace(/\s+/g, ' ');
}

function applySettingsSearch(raw) {
    const content = document.querySelector('#settings-popup .settings-content');
    if (!content) return;
    const words = raw.toLowerCase().trim().split(/\s+/).filter(Boolean);
    content.querySelectorAll('.search-hidden').forEach(el => el.classList.remove('search-hidden'));
    content.querySelector('.settings-search-empty')?.remove();
    document.querySelectorAll('#settings-popup .settings-tab.search-empty').forEach(t => t.classList.remove('search-empty'));
    content.classList.toggle('searching', words.length > 0);
    if (!words.length) return;
    clearKeybindingFilter();

    const matches = (text) => words.every(w => text.includes(w));
    // Hides what has no match inside; returns whether `el` holds a match.
    const filter = (el) => {
        if (el.matches(SETTINGS_SEARCH_ITEMS)) {
            const hit = matches(settingsSearchText(el));
            el.classList.toggle('search-hidden', !hit);
            return hit;
        }
        let hit = false;
        for (const child of el.children) if (filter(child)) hit = true;
        el.classList.toggle('search-hidden', !hit);
        return hit;
    };

    let any = false;
    content.querySelectorAll(':scope > .settings-panel').forEach(panel => {
        const tab = document.querySelector(`#settings-popup .settings-tab[data-tab="${panel.id.replace(/^panel-/, '')}"]`);
        const title = panel.querySelector('h3');
        const whole = matches([tab?.textContent, title?.textContent, I18n.sourceText(tab), I18n.sourceText(title)].join(' ').toLowerCase());
        let hit = whole;
        if (!whole) {
            hit = false;
            for (const child of panel.children) if (filter(child)) hit = true;
            // keep the panel's title as the group heading
            if (hit && title) {
                for (let el = title; el && el !== panel; el = el.parentElement) el.classList.remove('search-hidden');
            }
        }
        panel.classList.toggle('search-hidden', !hit);
        tab?.classList.toggle('search-empty', !hit);
        if (hit) any = true;
        if (hit && panel.id === 'panel-template') showTemplateEditor();
        if (hit && panel.id === 'panel-appearance' && typeof ThemeMarketplace !== 'undefined') ThemeMarketplace.renderCarousel();
        if (hit && panel.id === 'panel-backup' && typeof ThemeMarketplace !== 'undefined') ThemeMarketplace.renderBackupScreens();
    });

    if (!any) {
        const empty = document.createElement('p');
        empty.className = 'settings-search-empty';
        empty.textContent = `No settings match "${raw.trim()}".`;
        content.prepend(empty);
    }
    content.scrollTop = 0;
}

/** Empties the search box. Returns true when there was a search to clear. */
function clearSettingsSearch() {
    const input = document.getElementById('settings-search');
    if (!input || !input.value) return false;
    input.value = '';
    applySettingsSearch('');
    return true;
}

// Template editor (Monaco mini editor for settings). One model per language, so switching
// between templates keeps each one's undo history. C++ and C have their own tabs; the other
// languages share the "Other" menu and are saved in settings.template.others only when changed.
let templateEditor = null;
let templateLang = 'cpp';
const templateModels = {};
const TEMPLATE_FIELDS = { cpp: 'set-template', c: 'set-template-c' };
const TEMPLATE_DEFAULTS = { cpp: () => DEFAULT_SETTINGS.template.code, c: () => DEFAULT_SETTINGS.template.cCode };
// ext -> [Monaco language, name, tab badge]; the starters are NEW_FILE_STARTERS (tabs.js).
const OTHER_TEMPLATE_LANGS = {
    py: ['python', 'Python', 'Py'], java: ['java', 'Java', 'Java'], kt: ['kotlin', 'Kotlin', 'Kt'], rs: ['rust', 'Rust', 'Rs'],
    go: ['go', 'Go', 'Go'], pas: ['pascal', 'Pascal', 'Pas'], js: ['javascript', 'JavaScript', 'JS']
};
const otherTemplateTexts = {};

function templateDefault(lang) {
    return TEMPLATE_DEFAULTS[lang] ? TEMPLATE_DEFAULTS[lang]() : (NEW_FILE_STARTERS[lang] || '');
}

function templateText(lang) {
    return TEMPLATE_FIELDS[lang] ? document.getElementById(TEMPLATE_FIELDS[lang]).value : (otherTemplateTexts[lang] ?? '');
}

function setTemplateText(lang, code) {
    if (TEMPLATE_FIELDS[lang]) document.getElementById(TEMPLATE_FIELDS[lang]).value = code;
    else otherTemplateTexts[lang] = code;
    if (templateModels[lang]) templateModels[lang].setValue(code);
}

/** settings.template.others: the other languages' templates that differ from their starter. */
function changedOtherTemplates() {
    const out = {};
    for (const lang of Object.keys(OTHER_TEMPLATE_LANGS)) {
        if (lang in otherTemplateTexts && otherTemplateTexts[lang] !== templateDefault(lang)) out[lang] = otherTemplateTexts[lang];
    }
    return out;
}

function switchTemplateLang(lang) {
    templateLang = lang;
    document.querySelectorAll('#panel-template .template-lang[data-lang]').forEach((b) => {
        b.classList.toggle('active', b.dataset.lang === lang);
        b.setAttribute('aria-selected', b.dataset.lang === lang);
    });
    // The Other tab reads like the C++ and C ones once a language is picked: badge, untitled.<ext>.
    const other = document.getElementById('template-other-lang');
    const picked = OTHER_TEMPLATE_LANGS[lang];
    if (other) {
        other.value = picked ? lang : '';
        other.closest('.template-other')?.classList.toggle('active', !!picked);
        document.getElementById('template-other-badge').textContent = picked ? picked[2] : '+';
        document.getElementById('template-other-name').textContent = picked ? `untitled.${lang}` : 'Other';
    }
    if (templateEditor) {
        templateEditor.setModel(templateModels[lang]);
        updateTemplateLineCount();
        fitTemplateEditor();
    }
}

function initTemplateEditor() {
    const container = document.getElementById('template-editor-container');
    if (!container || templateEditor) return;

    for (const lang of [...Object.keys(TEMPLATE_FIELDS), ...Object.keys(OTHER_TEMPLATE_LANGS)]) {
        templateModels[lang] = monaco.editor.createModel(templateText(lang), OTHER_TEMPLATE_LANGS[lang]?.[0] || 'cpp');
        templateModels[lang].onDidChangeContent(() => {
            const code = templateModels[lang].getValue();
            if (TEMPLATE_FIELDS[lang]) document.getElementById(TEMPLATE_FIELDS[lang]).value = code;
            else otherTemplateTexts[lang] = code;
            if (lang === templateLang) updateTemplateLineCount();
        });
    }

    templateEditor = monaco.editor.create(container, {
        model: templateModels[templateLang],
        theme: App.settings.appearance.theme || 'kawaii-dark',
        fontSize: 13,
        fontFamily: "'JetBrains Mono', 'Consolas', monospace",
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        automaticLayout: true,
        // No tabSize/insertSpaces here: in standalone Monaco they are global model settings, and
        // this editor would reset the indentation of every open file.
        lineNumbers: 'on',
        folding: false,
        renderWhitespace: 'none',
        emptySelectionClipboard: false,
        overviewRulerBorder: false,
        overviewRulerLanes: 0,
        hideCursorInOverviewRuler: true,
        ...suggestionOptions(),
        padding: { top: 12, bottom: 12 },
        scrollbar: {
            vertical: 'auto',
            horizontal: 'auto',
            verticalScrollbarSize: 10,
            horizontalScrollbarSize: 10
        }
    });

    // The editor fills the rest of the panel; in search results it grows with the code instead.
    templateEditor.onDidContentSizeChange(fitTemplateEditor);
    new ResizeObserver(fitTemplateEditor).observe(document.querySelector('#settings-popup .settings-content'));
    fitTemplateEditor();
    updateTemplateLineCount();
}

function fitTemplateEditor() {
    if (!templateEditor) return;
    const container = document.getElementById('template-editor-container');
    const content = container.closest('.settings-content');
    if (!container.offsetParent) return;
    const lineHeight = templateEditor.getOption(monaco.editor.EditorOption.lineHeight);
    const pad = 24;  // padding top + bottom
    const min = 8 * lineHeight + pad;
    let height;
    if (content.classList.contains('searching')) {
        height = Math.max(min, Math.min(22 * lineHeight + pad, templateEditor.getContentHeight()));
    } else {
        const card = container.closest('.template-editor');
        const below = parseFloat(getComputedStyle(content).paddingBottom) + parseFloat(getComputedStyle(card).borderBottomWidth);
        height = Math.max(min, Math.floor(content.getBoundingClientRect().bottom - parseFloat(getComputedStyle(content).borderBottomWidth)
            - below - container.getBoundingClientRect().top));
    }
    if (container.style.height !== height + 'px') {
        container.style.height = height + 'px';
        templateEditor.layout();
    }
}

function updateTemplateLineCount() {
    const el = document.getElementById('template-line-count');
    if (!el || !templateEditor) return;
    const n = templateEditor.getModel().getLineCount();
    el.textContent = `· ${n} line${n === 1 ? '' : 's'}`;
}

function showTemplateEditor() {
    ensureMonaco().then(() => {
        const panel = document.getElementById('panel-template');
        const shown = panel.classList.contains('active')
            || (panel.parentElement.classList.contains('searching') && !panel.classList.contains('search-hidden'));
        if (!document.getElementById('settings-overlay').classList.contains('show') || !shown) return;
        initTemplateEditor();
        if (templateEditor) templateEditor.layout();
        fitTemplateEditor();
    }).catch(() => { });
}

// Theme color palettes for preview and settings
/**
 * Populate theme dropdown from ThemeManager
 */
function populateThemeDropdowns(themeList) {
    if (typeof ThemeManager === 'undefined') return;

    themeList ||= ThemeManager.getThemeList();
    const themeSelect = document.getElementById('set-theme');
    const editorColorSelect = document.getElementById('set-editorColorScheme');

    if (themeSelect) {
        // Keep current value
        const currentValue = themeSelect.value;

        // Clear existing options except first (for editor color which has 'auto')
        themeSelect.innerHTML = '';

        // Add themes from ThemeManager
        themeList.forEach(theme => {
            const option = document.createElement('option');
            option.value = theme.id;
            option.textContent = theme.name;
            themeSelect.appendChild(option);
        });

        // Restore value if still exists
        if ([...themeSelect.options].some(o => o.value === currentValue)) {
            themeSelect.value = currentValue;
        }
    }

    if (editorColorSelect) {
        const currentValue = editorColorSelect.value;

        // Keep 'auto' option
        editorColorSelect.innerHTML = '<option value="auto">Auto (Match Theme)</option>';

        // Add themes
        themeList.forEach(theme => {
            const option = document.createElement('option');
            option.value = theme.id;
            option.textContent = theme.name;
            editorColorSelect.appendChild(option);
        });

        if ([...editorColorSelect.options].some(o => o.value === currentValue)) {
            editorColorSelect.value = currentValue;
        }
    }
}

function updateThemePreview() {
    const theme = document.getElementById('set-theme').value;
    const preview = document.getElementById('theme-preview');
    if (!preview) return;

    // Prefer ThemeManager data (supports custom themes). ThemeManager is the sole
    // source of truth for theme colors; fall back to kawaii-dark if the id is
    // somehow unregistered so the preview always has real data.
    const tmTheme = (typeof ThemeManager !== 'undefined')
        ? (ThemeManager.themes.get(theme) || ThemeManager.themes.get('kawaii-dark'))
        : null;
    if (tmTheme) {
        const ui = tmTheme.colors || {};
        const ed = tmTheme.editor || {};
        const syntax = ed.syntax || {};

        const headerBg = ui.bgHeader || ui.bgOceanDark || 'rgba(0,0,0,0.2)';
        const panelBg = ui.bgPanel || ui.bgGlass || 'rgba(0,0,0,0.2)';
        const editorBg = ed.background || ui.editorBg || '#1a2530';
        const text = ui.textPrimary || ed.foreground || '#e0f0ff';
        const muted = ui.textMuted || ui.textSecondary || '#7990a0';
        const accent = ui.accent || '#88c9ea';

        preview.style.background = editorBg;
        preview.style.borderColor = headerBg;

        const header = preview.querySelector('.preview-header');
        if (header) header.style.background = headerBg;

        const tab = preview.querySelector('.preview-tab');
        if (tab) {
            tab.style.background = panelBg;
            tab.style.color = text;
        }

        const body = preview.querySelector('.preview-body');
        if (body) body.style.background = panelBg;

        const editor = preview.querySelector('.preview-editor');
        if (editor) {
            editor.style.background = editorBg;
            editor.style.color = text;
            editor.style.borderColor = ui.border || 'rgba(255,255,255,0.12)';
        }

        preview.querySelectorAll('.preview-io-panel').forEach(panel => {
            panel.style.background = panelBg;
            panel.style.borderColor = ui.border || 'rgba(255,255,255,0.12)';
        });
        preview.querySelectorAll('.preview-io-header').forEach(h => {
            h.style.color = accent;
            h.style.background = ui.bgButtonHover || 'rgba(0,0,0,0.12)';
        });
        preview.querySelectorAll('.preview-io-body').forEach(b => {
            b.style.color = muted;
        });

        const term = preview.querySelector('.preview-terminal');
        if (term) {
            term.style.background = ui.terminalBg || ui.bgPanel || 'rgba(0,0,0,0.2)';
            term.style.borderColor = ui.border || 'rgba(255,255,255,0.12)';
        }
        const termHeader = preview.querySelector('.preview-term-header');
        if (termHeader) {
            termHeader.style.color = accent;
            termHeader.style.background = ui.bgButtonHover || 'rgba(0,0,0,0.12)';
        }

        const status = preview.querySelector('.preview-statusbar');
        if (status) {
            status.style.background = headerBg;
            status.style.color = text;
        }

        // Syntax colors
        const setSyntax = (sel, key, fallback) => {
            const el = preview.querySelector(sel);
            if (!el) return;
            const raw = syntax?.[key]?.color;
            el.style.color = raw ? (raw.startsWith('#') ? raw : `#${raw}`) : fallback;
        };
        setSyntax('.kw', 'keyword', accent);
        setSyntax('.str', 'string', '#a3d9a5');
        setSyntax('.type', 'type', '#e8a8b8');
        setSyntax('.fn', 'function', '#7ec8e3');

        // Line numbers
        preview.querySelectorAll('.ln').forEach(ln => (ln.style.color = muted));

        return;
    }

}

function normalizeFontFamilyInput(value) {
    const raw = String(value || '').trim();
    if (!raw) return DEFAULT_SETTINGS.editor.fontFamily;
    return raw;
}

function setFontFamilyInputs(fontFamily) {
    const selectEl = document.getElementById('set-fontFamily');
    const customEl = document.getElementById('set-fontFamilyCustom');
    if (!selectEl || !customEl) return;

    const normalized = normalizeFontFamilyInput(fontFamily);
    const isBuiltIn = BUILTIN_FONT_FAMILIES.has(normalized);

    if (isBuiltIn) {
        selectEl.value = normalized;
        customEl.value = '';
        customEl.style.display = 'none';
    } else {
        selectEl.value = 'custom';
        customEl.value = normalized;
        customEl.style.display = 'block';
    }
}

function getSelectedFontFamily() {
    const selectEl = document.getElementById('set-fontFamily');
    const customEl = document.getElementById('set-fontFamilyCustom');
    if (!selectEl) return DEFAULT_SETTINGS.editor.fontFamily;

    if (selectEl.value === 'custom') {
        return normalizeFontFamilyInput(customEl?.value || '');
    }

    return normalizeFontFamilyInput(selectEl.value);
}


// Flag buttons for Settings › Appearance › Language. The hidden #set-language select stays
// the value that is saved; Windows has no flag emoji, so the flags are inline SVG.
const LANGUAGE_FLAGS = {
    en: '<svg viewBox="0 0 60 40" aria-hidden="true"><rect width="60" height="40" fill="#012169"/>'
        + '<path d="M0 0L60 40M60 0L0 40" stroke="#fff" stroke-width="8"/>'
        + '<path d="M0 0L60 40M60 0L0 40" stroke="#C8102E" stroke-width="3"/>'
        + '<path d="M30 0V40M0 20H60" stroke="#fff" stroke-width="12"/>'
        + '<path d="M30 0V40M0 20H60" stroke="#C8102E" stroke-width="7"/></svg>',
    vi: '<svg viewBox="0 0 60 40" aria-hidden="true"><rect width="60" height="40" fill="#DA251D"/>'
        + '<path fill="#FF0" d="M30 8l3.53 10.86h11.41l-9.23 6.71 3.53 10.86L30 29.72l-9.24 6.71 3.53-10.86-9.23-6.71h11.41z"/></svg>',
    'zh-CN': '<svg viewBox="0 0 60 40" aria-hidden="true"><rect width="60" height="40" fill="#EE1C25"/>'
        + '<g fill="#FF0"><path d="M12 5l2.35 7.24h7.61l-6.16 4.47 2.35 7.24L12 19.48l-6.15 4.47 2.35-7.24-6.16-4.47h7.61z"/>'
        + '<circle cx="24" cy="5" r="1.6"/><circle cx="28" cy="9" r="1.6"/><circle cx="28" cy="15" r="1.6"/><circle cx="24" cy="19" r="1.6"/></g></svg>',
};

function renderLanguagePicker() {
    const picker = document.getElementById('lang-picker');
    const select = document.getElementById('set-language');
    if (!picker || !select) return;
    picker.replaceChildren(...I18n.LANGUAGES.map(({ code, name }) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'lang-option';
        btn.dataset.lang = code;
        btn.setAttribute('role', 'radio');
        btn.innerHTML = '<span class="lang-flag">' + LANGUAGE_FLAGS[code] + '</span>';
        const label = document.createElement('span');
        label.textContent = name;             // a language's own name is never translated
        label.translate = false;
        btn.appendChild(label);
        btn.addEventListener('click', () => {
            select.value = code;
            select.dispatchEvent(new Event('change', { bubbles: true }));
            syncLanguagePicker();
        });
        return btn;
    }));
    syncLanguagePicker();
}

function syncLanguagePicker() {
    const value = document.getElementById('set-language')?.value;
    document.querySelectorAll('#lang-picker .lang-option').forEach(btn => {
        const on = btn.dataset.lang === value;
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-checked', String(on));
    });
}

function loadEditorPage() {
    document.getElementById('set-fontSize').value = App.settings.editor.fontSize;
    showRangeValue('val-fontSize', App.settings.editor.fontSize, 'px');
    const lineHeight = document.getElementById('set-lineHeight');
    lineHeight.value = App.settings.editor.lineHeight || DEFAULT_LINE_HEIGHT;
    showRangeValue('val-lineHeight', lineHeight.value, '×');
    setFontFamilyInputs(App.settings.editor.fontFamily);
    loadFormFields(EDITOR_FORM_FIELDS);
    const vimSwitch = document.getElementById('set-vimMode');
    vimSwitch.onchange = () => setKeymap(vimSwitch.checked ? 'vim' : App.settings.keymap);   // the same choice as Keybindings › Vim
    const autoSaveDelayInput = document.getElementById('set-autoSaveDelay');
    autoSaveDelayInput.value = App.settings.editor.autoSaveDelay || 3;
    applyAutoSaveState(autoSaveDelayInput, App.settings.editor.autoSave || false);
}

function loadCompilerPage() {
    loadFormFields(COMPILER_FORM_FIELDS);
    const lldToggle = document.getElementById('set-useLLD');
    if (lldToggle && IS_MAC_UI) lldToggle.closest('.setting-row').style.display = 'none';
    renderLanguageSettings();
}

function loadExecutionPage() {
    loadFormFields(EXECUTION_FORM_FIELDS);

    // Panel font size
    const panelFontSize = App.settings.execution.panelFontSize || 13;
    const panelFSSlider = document.getElementById('set-panelFontSize');
    if (panelFSSlider) {
        panelFSSlider.value = panelFontSize;
        showRangeValue('val-panelFontSize', panelFontSize, 'px');
        bindRangeLabel(panelFSSlider, 'val-panelFontSize', 'px');
    }
}

function loadTerminalPage() {
    loadFormFields(TERMINAL_FORM_FIELDS);
    const terminalFSSlider = document.getElementById('set-terminalFontSize');
    if (terminalFSSlider) {
        terminalFSSlider.value = App.settings.terminal?.fontSize || App.settings.execution.panelFontSize || 13;
        showRangeValue('val-terminalFontSize', terminalFSSlider.value, 'px');
        bindRangeLabel(terminalFSSlider, 'val-terminalFontSize', 'px');
    }
}

function loadAppearancePage() {
    // Set theme values after dropdown is populated
    loadFormFields(APPEARANCE_FORM_FIELDS);
    syncMinimapSwitch();
    const langSelect = document.getElementById('set-language');
    langSelect.replaceChildren(...I18n.LANGUAGES.map(({ code, name }) => new Option(name, code)));
    langSelect.value = I18n.resolve(App.settings.appearance.language);
    renderLanguagePicker();

    // Background settings (optional - may not exist if Background section removed)
    const bgOpacitySlider = document.getElementById('set-bgOpacity');
    if (bgOpacitySlider) bgOpacitySlider.value = App.settings.appearance.bgOpacity || 50;
    showRangeValue('val-bgOpacity', App.settings.appearance.bgOpacity || 50, '%');

    // Load per-theme setting
    const currentTheme = App.settings.appearance.theme;
    const perThemeStore = App.settings.appearance.perTheme || {};
    const themeSpecific = perThemeStore[currentTheme] || {};
    const bgUrlInput = document.getElementById('set-bgUrl');
    if (bgUrlInput) bgUrlInput.value = ThemeManager.getBackgroundOverrides(currentTheme)?.appBackground
        ?? themeSpecific.bgUrl ?? ThemeManager.themes.get(currentTheme)?.colors?.appBackground ?? '';
}

function loadTemplatePage() {
    // Template - sync to hidden textarea and update Monaco editor
    // The mini editor is created only when its tab is visible.
    setTemplateText('cpp', App.settings.template?.code ?? DEFAULT_SETTINGS.template.code);
    setTemplateText('c', App.settings.template?.cCode ?? DEFAULT_SETTINGS.template.cCode);
    loadFormFields(TEMPLATE_FORM_FIELDS);
    for (const lang of Object.keys(OTHER_TEMPLATE_LANGS)) {
        setTemplateText(lang, App.settings.template?.others?.[lang] ?? templateDefault(lang));
    }
    const newFileType = document.getElementById('set-new-file-type');
    if (newFileType) newFileType.value = App.settings.template?.newFileType || 'cpp';
}

function loadUpdatesAndDiscordPage() {
    loadFormFields(UPDATES_FORM_FIELDS);

    // Discord settings
    const discordEnabledEl = document.getElementById('set-discordEnabled');
    if (discordEnabledEl) {
        discordEnabledEl.checked = App.settings.discord?.enabled !== false;
        discordEnabledEl.onchange = updateDiscordPreview;
        updateDiscordPreview();
    }
}

function openSettings() {
    // Populate theme dropdowns dynamically from ThemeManager first
    populateThemeDropdowns();

    clearSettingsSearch();
    loadEditorPage();
    loadCompilerPage();
    loadExecutionPage();
    loadTerminalPage();
    loadAppearancePage();
    loadTemplatePage();

    clearKeybindingFilter();
    renderKeybindings();

    loadUpdatesAndDiscordPage();

    // Update theme preview to match current theme
    updateThemePreview();


    if (typeof renderSnippetsList === 'function') {
        renderSnippetsList();
    }

    const overlay = document.getElementById('settings-overlay');
    overlay.classList.add('show');
    if (document.getElementById('panel-appearance').classList.contains('active') && typeof ThemeMarketplace !== 'undefined') {
        ThemeMarketplace.renderCarousel({ revealActive: true });
    }
    if (document.getElementById('panel-template').classList.contains('active')) showTemplateEditor();
    if (document.getElementById('panel-backup').classList.contains('active') && typeof ThemeMarketplace !== 'undefined') ThemeMarketplace.renderBackupScreens();
}

function closeSettings() {
    document.getElementById('settings-overlay').classList.remove('show');
    const profileMsg = document.getElementById('settings-profile-msg');
    if (profileMsg) profileMsg.hidden = true;
}

/**
 * Escape while Settings is open, from the capture-phase key handler. What sits on top of
 * Settings takes the key first: a find, suggest or parameter-hint widget in the template or
 * snippet editor (Monaco closes it on this same key), the snippet editor dialog, a confirm
 * dialog (it handles Escape itself). Then a search in Settings or in Keybindings is cleared; the
 * next Escape closes Settings. Before, the first Escape in such an editor closed all of Settings and left
 * the find widget or the snippet dialog behind.
 * @param {KeyboardEvent} e
 */
function handleSettingsEscape(e) {
    if (typeof ThemeMarketplace !== 'undefined' && ThemeMarketplace.isOpen()) {
        // Wherever the focus is: a press on a picture leaves it on the page itself. A dialog over the
        // marketplace takes the key.
        if (confirmDialog.isOpen || document.querySelector('.note-dialog-overlay')) return;
        e.preventDefault();
        ThemeMarketplace.handleEscape();
        return;
    }
    const overlay = document.getElementById('settings-overlay');
    if (!overlay || !overlay.classList.contains('show')) return;
    const editor = e.target instanceof Element ? e.target.closest('.monaco-editor') : null;
    if (editor && editor.querySelector('.find-widget.visible, .suggest-widget.visible, .parameter-hints-widget.visible')) return;
    if (typeof confirmDialog !== 'undefined' && confirmDialog.isOpen) return;
    const snippetDialog = document.getElementById('snippet-editor-modal');
    if (snippetDialog && snippetDialog.classList.contains('active')) {
        e.preventDefault();
        closeSnippetEditor();
        return;
    }
    if (clearSettingsSearch()) return;
    if (document.getElementById('panel-keybindings').classList.contains('active') && clearKeybindingFilter()) return;
    closeSettings();
}

/** Discord RPC toggle: saved, and the presence started or stopped when it changed. */
function readDiscordSetting() {
    const discordEnabledEl = document.getElementById('set-discordEnabled');
    if (discordEnabledEl) {
        const newEnabled = discordEnabledEl.checked;
        const wasEnabled = App.settings.discord?.enabled !== false;
        if (!App.settings.discord) App.settings.discord = {};
        App.settings.discord.enabled = newEnabled;
        if (newEnabled !== wasEnabled) {
            _discordAppliedEnabled = newEnabled; // keep guard in sync
            if (newEnabled) {
                window.electronAPI?.discordEnable?.();
            } else {
                window.electronAPI?.discordDisable?.();
            }
        }
    }
}

/** The Settings form into App.settings, page by page (the rows are in the tables above). */
function readSettingsForm() {
    readFormFields(EDITOR_FORM_FIELDS);
    readFormFields(COMPILER_FORM_FIELDS);
    readFormFields(EXECUTION_FORM_FIELDS);
    if (typeof fillCheckerSelects === 'function') fillCheckerSelects();   // "Default: …" follows it
    readFormFields(TERMINAL_FORM_FIELDS);
    if (window.ShellTerminal?.applySettings) ShellTerminal.applySettings();
    readFormFields([PANEL_FONT_FORM_FIELD]);
    readFormFields(APPEARANCE_FORM_FIELDS);
    readFormFields(TEMPLATE_FORM_FIELDS);
    App.settings.template.newFileType = document.getElementById('set-new-file-type')?.value || 'cpp';
    readFormFields(UPDATES_FORM_FIELDS);
    readDiscordSetting();
}

async function saveSettingsAndClose() {
    const previousSettings = JSON.parse(JSON.stringify(App.settings));
    try {
        readSettingsForm();

        const saved = await saveSettings();
        if (saved?.success === false) throw new Error(saved.error || 'Could not save settings.');
        applySettings();
        I18n.setLanguage(App.settings.appearance.language);
        updateShortcutMap(); // Apply new shortcuts immediately
        closeSettings();
        log('Settings saved', 'success');
    } catch (error) {
        App.settings = previousSettings;
        applySettings();
        if (typeof showToast === 'function') showToast('Could not save settings: ' + error.message, 'error');
    }
}

async function resetSettings() {
    const confirmed = await showConfirmDialog({
        title: 'Reset Settings',
        message: 'Reset all settings to defaults? This action cannot be undone.',
        confirmText: 'Reset',
        danger: true
    });
    if (confirmed) {
        App.settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
        Dock.reset();
        // Clear any saved per-theme background overrides (Customizer)
        await clearThemeBackgroundOverrides();
        App.settings.appearance.perTheme = {};
        App.settings.appearance.bgUrl = '';

        // Force clear all background CSS variables and inline styles
        const root = document.documentElement;
        root.style.removeProperty('--app-bg-image');
        root.style.removeProperty('--app-bg-opacity');
        root.style.removeProperty('--app-bg-position');
        root.style.removeProperty('--app-bg-blur');
        root.style.removeProperty('--editor-bg-image');
        root.style.removeProperty('--editor-bg-opacity');
        document.body.style.background = '';
        document.body.style.backgroundImage = '';

        // Restore hardcoded built-in themes in memory (drop previous overrides)
        if (typeof ThemeManager !== 'undefined' && ThemeManager.restoreAllBuiltinThemes) {
            ThemeManager.restoreAllBuiltinThemes();
            // Re-apply theme to load hardcoded backgrounds
            ThemeManager.setTheme(DEFAULT_SETTINGS.appearance.theme);
        }
        // Local History keeps its own copy (read once at startup and by its own
        // controls): without this a reset left it as it was until a restart.
        if (typeof LocalHistory !== 'undefined' && LocalHistory.loadSettings) LocalHistory.loadSettings();
        applySettings();
        // As Save does: else the interface kept its language until a restart while Settings showed the default.
        I18n.setLanguage(App.settings.appearance.language);
        updateShortcutMap();   // the shortcuts shown are the defaults; dispatch must match
        saveSettings();
        openSettings();
        log('Settings reset to defaults', 'info');
    }
}

async function resetTemplate() {
    const lang = templateLang;
    const confirmed = await showConfirmDialog({
        title: 'Reset Template',
        message: `Reset the ${lang === 'c' ? 'C' : OTHER_TEMPLATE_LANGS[lang]?.[1] || 'C++'} template to default?`,
        confirmText: 'Reset'
    });
    if (confirmed) setTemplateText(lang, templateDefault(lang));
}

async function importTemplateFromFile() {
    const input = document.createElement('input');
    input.type = 'file';
    
    // Restrict to C++ or text file formats
    input.accept = '.cpp,.cc,.cxx,.c,.h,.hpp,.hxx,.txt,' + Object.keys(OTHER_TEMPLATE_LANGS).map(e => '.' + e).join(',');

    input.onchange = (e) => {
        const file = e.target.files[0];
        if (!file) return;
        // The extension picks the template (.c -> C, .cpp/.cc/.cxx/.hpp/.hxx -> C++);
        // .h and .txt go to the template on screen.
        const ext = (file.name.match(/\.([^.]+)$/) || [])[1]?.toLowerCase();
        const lang = ext === 'c' ? 'c' : /^(cpp|cc|cxx|hpp|hxx)$/.test(ext) ? 'cpp' : OTHER_TEMPLATE_LANGS[ext] ? ext : templateLang;

        const reader = new FileReader();
        reader.onload = (event) => {
            setTemplateText(lang, event.target.result);
            if (lang !== templateLang) switchTemplateLang(lang);
        };
        reader.onerror = (err) => {
            console.error('Error reading template file:', err);
        };
        reader.readAsText(file);
    };

    input.click();
}

// ============================================================================
// AUTO-SAVE
// ============================================================================
let autoSaveTimer = null;
// Tabs edited since the last auto-save. The timer saves each of them, not just
// the tab that happens to be focused when it fires.
const autoSavePendingTabs = new Set();

/** @param {object} [tab] the tab that was edited (defaults to the focused one) */
function scheduleAutoSave(tab) {
    if (!App.settings.editor.autoSave) return;

    const tabId = tab?.id || getPreferredTabId();
    if (tabId) autoSavePendingTabs.add(tabId);

    if (autoSaveTimer) {
        clearTimeout(autoSaveTimer);
    }

    const delay = (App.settings.editor.autoSaveDelay || 3) * 1000;
    autoSaveTimer = setTimeout(() => {
        autoSaveTimer = null;
        autoSavePendingFiles();
    }, delay);
}

async function autoSavePendingFiles() {
    const ids = [...autoSavePendingTabs];
    autoSavePendingTabs.clear();
    // Auto-save turned off after this save was scheduled.
    if (!App.settings.editor.autoSave) return;
    for (const id of ids) {
        if (!App.settings.editor.autoSave) return;   // turned off during the saves
        await autoSaveTab(App.tabs.find(t => t.id === id));
    }
}

async function autoSaveTab(tab) {
    if (!tab || !tab.path || !tab.modified) return;
    // The file changed on disk and Reload/Ignore is still on screen: saving now would overwrite it.
    if (typeof externalChangeBlocksBuild === 'function' && externalChangeBlocksBuild(tab.path)) return;

    // The tab's own model, whichever pane (if any) shows it.
    const readText = () => (tab.model && !tab.model.isDisposed() ? tab.model.getValue() : (tab.content || ''));
    const content = readText();

    try {
        const result = await window.electronAPI.saveFile({ path: tab.path, content });
        if (result && result.success) {
            tab.original = content;
            // Typing during the save keeps the tab modified (and the next edit
            // schedules another save).
            tab.modified = readText() !== content;
            autoSaveFailedTabs.delete(tab.id);
            renderTabs();
            // Silent save - no log message
        } else {
            autoSaveFailed(tab, result && result.error);
        }
    } catch (e) {
        autoSaveFailed(tab, e && e.message);
    }
}

// Tabs whose last auto-save failed (told once, retried every 30 s). A failed
// save used to be dropped silently: the file stayed unsaved until the next edit.
const autoSaveFailedTabs = new Set();
const AUTO_SAVE_RETRY_MS = 30000;

function autoSaveFailed(tab, reason) {
    setStatus(`Auto-save failed: ${tab.name}`, 'error');
    if (!autoSaveFailedTabs.has(tab.id)) {
        autoSaveFailedTabs.add(tab.id);
        log(`Auto-save could not write ${tab.name}: ${reason || 'unknown error'}. It retries every 30 s; Ctrl+S saves now.`, 'warning');
    }
    autoSavePendingTabs.add(tab.id);
    if (!autoSaveTimer) {
        autoSaveTimer = setTimeout(() => {
            autoSaveTimer = null;
            if (App.settings.editor.autoSave) autoSavePendingFiles();
        }, AUTO_SAVE_RETRY_MS);
    }
}


// ============================================================================
// STILL BACKGROUND OFFER (#87)
// ============================================================================
const STILL_BACKGROUND_ASKED = 'still-background-asked';
let stillBackgroundOffer = null;

/**
 * Drawn without the GPU, a playing background video slows the whole window (scrolling the editor
 * most). Once per profile, a notice in the corner offers to show the video's still picture
 * instead; the answer is Settings › Appearance › Animated Background.
 */
function offerStillBackground() {
    stillBackgroundOffer ??= (async () => {
        try {
            if (await window.electronAPI?.stateRead?.(STILL_BACKGROUND_ASKED)) return;
        } catch (_) { /* asked again next time */ }
        const remember = () => window.electronAPI?.stateWrite?.(STILL_BACKGROUND_ASKED, true)?.catch(() => { });
        const notice = document.createElement('div');
        notice.id = 'still-background-notice';
        notice.className = 'portable-update-notice session-restore-notification show';
        notice.innerHTML = `
            <div class="session-restore-content">
                <div class="session-restore-icon" aria-hidden="true">
                    <svg class="ico" width="20" height="20"><use href="#i-lightning-duo"/></svg>
                </div>
                <div class="portable-update-title" role="status">
                    <strong>Background video slows scrolling</strong>
                    <div class="session-restore-desc">This computer draws without the GPU, so the video makes the editor scroll slower. Show a still picture instead?</div>
                </div>
                <div class="session-restore-actions">
                    <button type="button" class="session-restore-btn secondary" data-action="keep">Keep Video</button>
                    <button type="button" class="session-restore-btn primary" data-action="still">Use Still Picture</button>
                </div>
            </div>`;
        notice.querySelector('[data-action="keep"]').addEventListener('click', () => { remember(); notice.remove(); });
        notice.querySelector('[data-action="still"]').addEventListener('click', () => {
            remember();
            notice.remove();
            App.settings.appearance.animatedBackground = false;
            const box = document.getElementById('set-animatedBackground');
            if (box) box.checked = false;
            saveSettings();
            ThemeManager.syncBackgroundVideo();
        });
        document.body.appendChild(notice);
    })();
}
