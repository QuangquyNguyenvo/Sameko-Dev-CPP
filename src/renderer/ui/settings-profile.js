/**
 * Settings › Export / Import: what a person set up, in one JSON file to carry to another computer.
 *
 * In the file: the settings (editor, compiler, run, appearance, language…), the keyboard profile
 * and its edits, the panel layout and saved layouts, snippets, templates, the custom themes and the
 * backgrounds given to the builtin ones. Pictures and videos of this computer are embedded as
 * data: URLs when the person agrees, else left out (a theme then has no background of its own).
 * Not in the file: what belongs to this computer (window position, the compiler paths of Other
 * Languages) or to this session (open files, tests, local history, the extension's pairing).
 *
 * Importing replaces the settings, adds the themes (a theme with the same id is replaced) and
 * applies everything at once, as Reset to Defaults does. A file is untrusted: every section of it
 * goes through settingsFromSaved() and ThemeManager.importTheme(), and its extra compiler flags,
 * which g++ runs with, are shown before anything changes.
 *
 * Loaded on first use from the Settings footer (settings.js).
 */
const SettingsProfile = (() => {
    const FORMAT = 'sameko-dev-cpp-settings';
    const VERSION = 1;

    const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
    const clone = v => JSON.parse(JSON.stringify(v));

    /** A picture or video stored on this computer, or one still inline as a data: URL. */
    const isMedia = v => typeof v === 'string' && (v.startsWith('data:') || ThemeManager._isLocalAsset(v));
    const hasMedia = colors => isObject(colors) && ThemeManager.ASSET_KEYS.some(key => isMedia(colors[key]));

    const customThemeIds = () => [...ThemeManager.themes.keys()].filter(id => !ThemeManager.builtinThemeIds.includes(id));

    /** Embeds (withMedia) or drops the pictures and videos of a theme's colors or a background. */
    async function carryMedia(colors, withMedia) {
        for (const key of ThemeManager.ASSET_KEYS) {
            if (!isMedia(colors[key])) continue;
            if (withMedia) colors[key] = await ThemeManager._assetToDataUrl(colors[key]);   // data: stays as it is
            else delete colors[key];
        }
        return colors;
    }

    /** App.settings without what belongs to this computer. */
    function portableSettings() {
        const settings = clone(App.settings);
        delete settings.windowBounds;
        delete settings.languages;
        // A shell path is a program on this machine: it neither travels nor comes in from a file.
        if (isObject(settings.terminal)) delete settings.terminal.shellPath;
        if (isObject(settings.oj)) delete settings.oj.verified;
        if (isObject(settings.appearance)) {
            // Where older versions kept a background; the themes' own backgrounds are exported below.
            settings.appearance.bgUrl = '';
            for (const entry of Object.values(settings.appearance.perTheme || {})) if (isObject(entry)) delete entry.bgUrl;
        }
        return settings;
    }

    /** Whether there are pictures or videos to ask about. */
    function mediaToCarry() {
        return customThemeIds().some(id => hasMedia(ThemeManager.getEffectiveTheme(id)?.colors))
            || Object.values(ThemeManager.backgroundOverrides || {}).some(hasMedia);
    }

    /** The file's content as an object. */
    async function collect({ withMedia = false } = {}) {
        const data = { format: FORMAT, version: VERSION, exported: new Date().toISOString(), settings: portableSettings(), themes: [], backgrounds: {} };
        for (const id of customThemeIds()) {
            const theme = ThemeManager.getEffectiveTheme(id);
            if (!theme) continue;
            const item = ThemeManager._exportData(theme);
            await carryMedia(item.colors, withMedia);
            data.themes.push(item);
        }
        for (const [id, background] of Object.entries(ThemeManager.backgroundOverrides || {})) {
            if (!ThemeManager.builtinThemeIds.includes(id) || !isObject(background)) continue;
            data.backgrounds[id] = await carryMedia(clone(background), withMedia);
        }
        return data;
    }

    /** Why the parsed file cannot be imported, or '' when it can. */
    function problemWith(data) {
        if (!isObject(data) || data.format !== FORMAT || !isObject(data.settings)) return 'This is not a Sameko settings file. Choose one made with Export Settings.';
        if (!(Number(data.version) >= 1 && Number(data.version) <= VERSION)) return 'This file comes from a newer Sameko Dev C++. Update the app, then import it again.';
        return '';
    }

    /**
     * Applies a parsed file. → { themesSkipped: [names] }. Throws when the settings could not be
     * saved; the settings in use then stay as they were.
     */
    async function apply(data) {
        const problem = problemWith(data);
        if (problem) throw new Error(problem);

        // Themes first: the settings may choose one of them.
        const themesSkipped = [];
        for (const theme of Array.isArray(data.themes) ? data.themes : []) {
            const result = ThemeManager.importTheme(JSON.stringify(theme));
            if (!result.success) { themesSkipped.push(String(theme?.meta?.name || theme?.name || '?')); continue; }
            try { await result.persistence; } catch (_) { themesSkipped.push(String(theme?.meta?.name || '?')); }
        }
        const backgrounds = isObject(data.backgrounds) ? data.backgrounds : {};
        for (const id of ThemeManager.builtinThemeIds) {
            if (isObject(backgrounds[id])) await ThemeManager.saveBackgroundOverrides(id, backgrounds[id]);
            else if (ThemeManager.getBackgroundOverrides(id)) await ThemeManager.clearBackgroundOverride(id);
        }

        const previous = App.settings;
        const next = settingsFromSaved(data.settings);
        next.languages = clone(previous.languages || {});
        next.terminal = { ...(next.terminal || {}), shellPath: previous.terminal?.shellPath || '' };
        next.oj.verified = !!previous.oj?.verified;
        if (!ThemeManager.themes.has(next.appearance.theme)) next.appearance.theme = DEFAULT_SETTINGS.appearance.theme;
        const scheme = next.editor.colorScheme;
        if (scheme && scheme !== 'auto' && !ThemeManager.themes.has(scheme)) next.editor.colorScheme = 'auto';
        App.settings = next;
        try {
            const saved = await saveSettings();
            if (saved?.success === false) throw new Error(saved.error || 'Could not save settings.');
        } catch (error) {
            App.settings = previous;
            throw error;
        }

        if (App.settings.panels.layout) Dock.apply(App.settings.panels.layout);
        else Dock.reset();
        if (typeof LocalHistory !== 'undefined' && LocalHistory.loadSettings) LocalHistory.loadSettings();
        applySettings();
        I18n.setLanguage(App.settings.appearance.language);
        updateShortcutMap();
        return { themesSkipped };
    }

    /** The result, beside the buttons (Settings covers the status bar) and in the log. */
    function say(text, kind = 'success') {
        if (typeof log === 'function') log(text, kind);
        const el = document.getElementById('settings-profile-msg');
        if (!el) return;
        el.textContent = text;
        el.title = text;
        el.dataset.kind = kind;
        el.hidden = false;
    }

    function today() {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    /** Settings › Export: asks about pictures and videos when there are some, then where to save. */
    async function exportToFile() {
        try {
            const withMedia = mediaToCarry() && await showConfirmDialog({
                title: 'Export Settings',
                message: 'Include your background pictures and videos? Videos can make the file large.',
                confirmText: 'Include',
                cancelText: 'Leave Out'
            });
            const content = JSON.stringify(await collect({ withMedia }), null, 2);
            const result = await window.electronAPI.saveFileDialog({ content, defaultPath: `sameko-settings-${today()}.json` });
            if (result?.success) say(`Settings exported to ${result.path}`);
            else if (!result?.canceled) throw new Error(result?.error || 'the file could not be written');
        } catch (error) {
            say('Could not export settings: ' + error.message, 'error');
        }
    }

    function pickFile() {
        return new Promise(resolve => {
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = '.json';
            input.addEventListener('change', () => resolve(input.files[0] || null), { once: true });
            input.addEventListener('cancel', () => resolve(null), { once: true });
            input.click();
        });
    }

    /** Settings › Import: a file, a question naming its compiler flags, then everything at once. */
    async function importFromFile() {
        const file = await pickFile();
        if (!file) return;
        let data = null;
        try { data = JSON.parse(await file.text()); } catch (_) { data = null; }
        const problem = problemWith(data);
        if (problem) { say(problem, 'error'); return; }

        const flags = String(data.settings.compiler?.extraFlags || '').trim();
        const confirmed = await showConfirmDialog({
            title: 'Import Settings',
            message: flags
                ? `Replace your settings, shortcuts, layouts, snippets and templates with the ones in this file? Its themes are added to yours. It also sets these extra compiler flags: ${flags}`
                : 'Replace your settings, shortcuts, layouts, snippets and templates with the ones in this file? Its themes are added to yours.',
            confirmText: 'Import'
        });
        if (!confirmed) return;

        try {
            const { themesSkipped } = await apply(data);
            // The form shows the imported values, so Save & Close keeps them.
            if (document.getElementById('settings-overlay')?.classList.contains('show')) openSettings();
            if (themesSkipped.length) say(`Settings imported. Themes that could not be added: ${themesSkipped.join(', ')}`, 'warning');
            else say('Settings imported.');
        } catch (error) {
            applySettings();
            say('Could not import settings: ' + error.message, 'error');
        }
    }

    return { FORMAT, VERSION, collect, apply, problemWith, exportToFile, importFromFile };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = SettingsProfile; else window.SettingsProfile = SettingsProfile;
