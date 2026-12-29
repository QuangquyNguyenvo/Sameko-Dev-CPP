/**
 * C++ IDE - Theme Manager (v2.0)
 * 
 * JSON-based theme system with Import/Export support.
 * Handles theme registration, application, and CSS/Monaco synchronization.
 * 
 * @author Sameko Team
 */

const ThemeManager = {
    // Registry of all loaded themes
    themes: new Map(),

    // Persistent theme documents live under userData/state.  The localStorage
    // keys below remain as a one-way migration/fallback for profiles created
    // before the state store existed.
    THEME_STATE_NAME: 'themes',
    LEGACY_THEME_STORAGE_KEY: 'sameko-user-themes',

    // Saves are deliberately serialized.  Asset externalization is async, so
    // a plain Promise.all over the current registry can otherwise let an older
    // save complete after a newer delete/edit and resurrect stale data.
    _themeSaveQueue: Promise.resolve(),
    _themeSaveRevision: 0,
    _backgroundSaveRevision: 0,
    backgroundOverrides: Object.create(null),
    backgroundOverridesLoaded: false,
    _themeStateLoaded: false,
    _themeStateReadFailed: false,
    _themeStateAvailable: false,
    _themeStateDocument: null,
    _legacyThemesFound: false,
    _editorBackgroundObserver: null,
    _backgroundTheme: null,
    _backgroundAnimated: null,
    POSTERS_STATE_NAME: 'video-posters',
    _posters: {},                // the user's own video -> its first frame as a picture

    // Current active theme ID
    activeThemeId: null,

    builtinThemeIds: [
        'kawaii-dark',
        'kawaii-light',
        'sakura',
        'dracula',
        'monokai',
        'nord',
        'catppuccin-mocha',
        'gruvbox-dark',
        'crimson',
        'event-horizon',
        'pixel-night',
        'plain-dark'
    ],

    /**
     * Load user themes and background overrides.  Runs once: started when the page loads,
     * awaited again once Monaco is up.  Until it finishes no background is shown, because
     * the user's own background for a theme is not known yet; showing the theme's default
     * first made it flash at startup.
     */
    init() {
        if (!this._initPromise) {
            this._initPromise = (async () => {
                this._loadAllHardcodedThemes();
                await this.loadUserThemes();
                await this.loadBackgroundOverrides();
                await this._migrateLegacyState();
                await this._loadPosters();
            })().finally(() => { this.initialized = true; });
        }
        return this._initPromise;
    },

    /** True between the start and the end of init(). */
    isLoading() {
        return !!this._initPromise && !this.initialized;
    },

    /** Define every loaded theme in Monaco (themes registered before Monaco loaded were skipped). */
    defineMonacoThemes() {
        if (typeof monaco === 'undefined') return;
        for (const theme of this.themes.values()) this._defineMonacoTheme(theme);
    },

    /**
     * Load all hardcoded themes immediately
     */
    _loadAllHardcodedThemes() {
        const hardcoded = this._getHardcodedThemes();
        for (const themeId of this.builtinThemeIds) {
            if (hardcoded[themeId]) {
                this.registerTheme(hardcoded[themeId]);
            }
        }
    },

    /**
     * Restore a built-in theme to its hardcoded definition
     */
    _restoreBuiltinTheme(themeId) {
        const hardcoded = this._getHardcodedThemes();
        if (hardcoded[themeId]) {
            this.registerTheme(hardcoded[themeId], true);
        }
    },

    /**
     * Restore all built-in themes to hardcoded defaults
     */
    restoreAllBuiltinThemes() {
        this.builtinThemeIds.forEach(id => this._restoreBuiltinTheme(id));
    },

    // _getHardcodedThemes() — the builtin theme data — is in theme-manager-builtins.js.

    /**
     * Return a JSON-safe copy without sharing registry objects with an async
     * persistence operation. Themes are plain data, so JSON cloning is a
     * useful fallback for older Chromium builds that lack structuredClone.
     */
    _clone(value) {
        if (value === undefined || value === null) return value;
        if (typeof structuredClone === 'function') {
            try { return structuredClone(value); } catch (_) { }
        }
        return JSON.parse(JSON.stringify(value));
    },

    _electronAPI() {
        return typeof window !== 'undefined' ? window.electronAPI : null;
    },

    async _readState(name) {
        const api = this._electronAPI();
        if (!api || typeof api.stateRead !== 'function') return { available: false, found: false, data: null };
        const data = await api.stateRead(name);
        return { available: true, found: data !== null && data !== undefined, data };
    },

    async _writeState(name, data) {
        const api = this._electronAPI();
        if (!api || typeof api.stateWrite !== 'function') return false;
        const result = await api.stateWrite(name, data);
        if (result && result.success === false) {
            throw new Error(result.error || `Failed to write state document ${name}`);
        }
        return true;
    },

    _readLegacyThemes() {
        try {
            const stored = localStorage.getItem(this.LEGACY_THEME_STORAGE_KEY);
            if (!stored) return { found: false, themes: [] };
            const parsed = JSON.parse(stored);
            return { found: true, themes: Array.isArray(parsed) ? parsed : [] };
        } catch (e) {
            console.warn('[ThemeManager] Failed to parse legacy user themes:', e);
            return { found: false, themes: [] };
        }
    },

    /**
     * Load user-created themes from the state store.  A legacy localStorage
     * document is accepted only when the state document is absent, then is
     * migrated after the new write succeeds so a failed migration cannot lose
     * the old profile.
     */
    async loadUserThemes() {
        let source = null;
        let fromLegacy = false;
        let stateAvailable = false;
        let stateReadFailed = false;
        let stateDocument = null;

        try {
            const state = await this._readState(this.THEME_STATE_NAME);
            stateAvailable = state.available;
            if (state.found) {
                const data = state.data;
                const storedThemes = Array.isArray(data) ? data : data?.themes;
                if (Array.isArray(storedThemes)) {
                    stateDocument = data;
                    source = storedThemes;
                } else {
                    console.warn('[ThemeManager] Ignoring malformed theme state document');
                }
            }
        } catch (e) {
            stateReadFailed = true;
            console.warn('[ThemeManager] Failed to read theme state:', e);
        }

        this._themeStateLoaded = stateDocument !== null;
        this._themeStateReadFailed = stateReadFailed;
        this._themeStateAvailable = stateAvailable;
        this._themeStateDocument = stateDocument;
        if (this._themeStateLoaded && stateDocument && typeof stateDocument === 'object'
            && stateDocument.backgrounds && typeof stateDocument.backgrounds === 'object') {
            const loaded = Object.create(null);
            for (const id of this.builtinThemeIds) {
                if (Object.prototype.hasOwnProperty.call(stateDocument.backgrounds, id)) {
                    const value = stateDocument.backgrounds[id];
                    if (value && typeof value === 'object') loaded[id] = this._normalizeBackgroundSettings(value);
                }
            }
            this.backgroundOverrides = loaded;
            this.backgroundOverridesLoaded = true;
        }

        if (source === null) {
            const legacy = this._readLegacyThemes();
            source = legacy.themes;
            fromLegacy = legacy.found;
        }
        this._legacyThemesFound = fromLegacy;

        source.filter(theme => {
            const id = theme?.meta?.id || theme?.id;
            return typeof id === 'string' && id.trim() && !this.builtinThemeIds.includes(id);
        }).forEach(theme => this.registerTheme(theme));

        return source.length;
    },

    _snapshotUserThemes() {
        const userThemes = [];
        this.themes.forEach((theme, id) => {
            if (!this.builtinThemeIds.includes(id)) userThemes.push(this._clone(theme));
        });
        return userThemes;
    },

    async _saveUserThemesNow(userThemes, backgrounds = this._backgroundSnapshot()) {
        // Externalize only the immutable snapshot.  The live registry must
        // remain data-URL based until the persistence transaction succeeds.
        await Promise.all(userThemes.map(theme => this.externalizeAssets(theme.colors)));
        await Promise.all(Object.values(backgrounds || {}).map(settings => this.externalizeAssets(settings)));
        const document = { version: 1, themes: userThemes, backgrounds: backgrounds || {} };
        if (await this._writeState(this.THEME_STATE_NAME, document)) return document;
        throw new Error('Theme state storage is unavailable');
    },

    /**
     * Save user themes to storage.  Calls are serialized and each call owns a
     * deep snapshot, so the returned Promise represents that exact save.  A
     * rejection is intentionally propagated to callers that need to report a
     * failed Save action.
     */
    _saveUserThemes() {
        const snapshot = this._snapshotUserThemes();
        const revision = ++this._themeSaveRevision;
        const previous = this._themeSaveQueue;
        const next = previous.catch(() => { }).then(async () => {
            // Read backgrounds after earlier queued background operations have
            // committed, so independent theme/background edits are merged in
            // queue order instead of restoring an older background snapshot.
            await this._saveUserThemesNow(snapshot, this._backgroundSnapshot());
            return { success: true, revision, count: snapshot.length };
        });
        this._themeSaveQueue = next.catch(() => { });
        return next;
    },

    /** Keys of `theme.colors` that may hold an image or video. */
    ASSET_KEYS: ['appBackground', 'editorBackground'],

    /**
     * Prefix of a file in userData/theme-assets (app/core/app-protocol.js). Versions up to 1.5.2
     * stored absolute file:// URLs of it; those stay as they are and are found by their name.
     */
    ASSET_URL: 'app://app/@asset/',

    /** A file on this machine, which a portable export embeds. */
    _isLocalAsset(value) {
        return typeof value === 'string' && (value.startsWith('file:') || value.startsWith(this.ASSET_URL));
    },

    /**
     * Fields owned by the separate builtin-background override document.  A
     * missing field restores the hardcoded baseline; an empty image URL is an
     * explicit disable sentinel.
     */
    BACKGROUND_OVERRIDE_KEYS: [
        'appBackground', 'bgOpacity', 'bgBrightness', 'bgBlur', 'bgPosition',
        'editorBackground', 'editorBgOpacity', 'editorBgBrightness',
        'editorBgBlur', 'editorBgPosition', 'editorSurfaceOpacity',
        'terminalOpacity', 'panelOpacity', 'terminalBgBlur', 'welcomeBoxOpacity'
    ],

    /**
     * Replace inline `data:` assets in a colors object with asset URLs
     * (userData/theme-assets). Mutates and returns `colors`; values that are
     * not data URLs, and any that fail to save, are left untouched.
     * @param {Object} colors
     * @returns {Promise<Object>}
     */
    async externalizeAssets(colors) {
        const api = this._electronAPI();
        if (!colors) return colors;
        for (const key of this.ASSET_KEYS) {
            const value = colors[key];
            if (typeof value !== 'string' || !value.startsWith('data:')) continue;
            if (!api?.saveThemeAsset) throw new Error('Theme asset storage is unavailable');
            const result = await api.saveThemeAsset(value);
            if (!result || result.success !== true || !result.url) {
                throw new Error(result?.error || `Could not store ${key} as a file`);
            }
            colors[key] = result.url;
        }
        return colors;
    },

    /**
     * Load background overrides from userData/state.  Legacy per-theme keys
     * are still read when no state override exists and are migrated after a
     * successful state write.
     */
    async loadBackgroundOverrides() {
        let state = null;
        let stateAvailable = this._themeStateLoaded && !this._themeStateReadFailed;
        let stateReadFailed = this._themeStateReadFailed;
        if (this._themeStateLoaded) {
            state = this._themeStateDocument;
        } else {
            try {
                const result = await this._readState(this.THEME_STATE_NAME);
                stateAvailable = result.available;
                if (result.found) {
                    state = result.data;
                    this._themeStateLoaded = true;
                    this._themeStateDocument = state;
                }
            } catch (e) {
                stateReadFailed = true;
                this._themeStateReadFailed = true;
                console.warn('[ThemeManager] Failed to read background state:', e);
            }
        }

        this._themeStateAvailable = stateAvailable;
        this._themeStateReadFailed = stateReadFailed;

        const loaded = Object.create(null);
        const stateBackgrounds = state && typeof state === 'object' ? state.backgrounds : null;
        if (stateBackgrounds && typeof stateBackgrounds === 'object') {
            for (const id of this.builtinThemeIds) {
                if (Object.prototype.hasOwnProperty.call(stateBackgrounds, id)) {
                    const value = stateBackgrounds[id];
                    if (value && typeof value === 'object') loaded[id] = this._normalizeBackgroundSettings(value);
                }
            }
        }

        const legacyIds = this.builtinThemeIds.filter(id => !Object.prototype.hasOwnProperty.call(loaded, id));
        for (const id of legacyIds) {
            const legacy = this._readLegacyBackgroundOverride(id);
            if (legacy.found) loaded[id] = legacy.settings;
        }

        this.backgroundOverrides = loaded;
        this.backgroundOverridesLoaded = true;

        return this.backgroundOverrides;
    },

    async _migrateLegacyState() {
        const legacyBackgroundIds = this.builtinThemeIds.filter(id => this._legacyBackgroundExists(id));
        if (this._themeStateReadFailed || !this._themeStateAvailable) return;
        const existingBackgrounds = this._themeStateDocument && typeof this._themeStateDocument === 'object'
            ? (this._themeStateDocument.backgrounds || {}) : {};
        const canonicalState = !!this._themeStateDocument
            && !Array.isArray(this._themeStateDocument)
            && this._themeStateDocument.version === 1
            && Array.isArray(this._themeStateDocument.themes)
            && this._themeStateDocument.backgrounds
            && typeof this._themeStateDocument.backgrounds === 'object';
        const needsBackgroundMigration = legacyBackgroundIds.some(id =>
            !Object.prototype.hasOwnProperty.call(existingBackgrounds, id));
        const needsThemeMigration = !this._themeStateLoaded && this._legacyThemesFound;
        const needsCanonicalMigration = this._themeStateLoaded && !canonicalState;
        if (!needsThemeMigration && !needsBackgroundMigration && !needsCanonicalMigration) return;
        try {
            const document = await this._saveUserThemesNow(this._snapshotUserThemes(), this._backgroundSnapshot());
            this._themeStateLoaded = true;
            this._themeStateDocument = document;
            if (this._legacyThemesFound) localStorage.removeItem(this.LEGACY_THEME_STORAGE_KEY);
            legacyBackgroundIds.forEach(id => this._removeLegacyBackgroundOverride(id));
        } catch (e) {
            console.warn('[ThemeManager] Legacy theme state migration deferred:', e);
        }
    },

    _readLegacyBackgroundOverride(themeId) {
        try {
            const raw = localStorage.getItem(`theme-bg-${themeId}`);
            if (!raw) return { found: false, settings: null };
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { found: false, settings: null };
            return { found: true, settings: this._normalizeBackgroundSettings(parsed) };
        } catch (e) {
            console.warn(`[ThemeManager] Failed to parse background override for ${themeId}:`, e);
            return { found: false, settings: null };
        }
    },

    _legacyBackgroundExists(themeId) {
        try { return !!localStorage.getItem(`theme-bg-${themeId}`); } catch (_) { return false; }
    },

    _removeLegacyBackgroundOverride(themeId) {
        try { localStorage.removeItem(`theme-bg-${themeId}`); } catch (_) { }
    },

    _normalizeBackgroundSettings(settings) {
        const result = {};
        if (!settings || typeof settings !== 'object') return result;
        const keys = this.BACKGROUND_OVERRIDE_KEYS || [];
        for (const key of keys) {
            if (!Object.prototype.hasOwnProperty.call(settings, key)) continue;
            const value = settings[key];
            if (key === 'appBackground' || key === 'editorBackground') {
                // Empty string and the old "none" sentinel both mean an
                // explicit disabled background.  Missing means restore the
                // builtin baseline and is intentionally kept distinct.
                if (value === null || value === undefined || value === 'none') result[key] = '';
                else if (typeof value === 'string') result[key] = value;
                continue;
            }
            if (typeof value === 'number' && Number.isFinite(value)) result[key] = value;
            else if (typeof value === 'string') result[key] = value;
        }
        return result;
    },

    _backgroundSnapshot() {
        return this._clone(this.backgroundOverrides || Object.create(null));
    },

    /**
     * Persist a background migration through the same queue as all other theme
     * writes.  `overrides` is a patch of entries discovered by the migration,
     * rather than a complete snapshot: the snapshot must be taken after any
     * writes that were already queued have committed.
     */
    _persistBackgroundOverridesNow(overrides, expected = null) {
        const patch = this._clone(overrides || {});
        const expectedSnapshot = this._clone(expected || {});
        const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object || {}, key);
        const sameValue = (left, right) => JSON.stringify(left) === JSON.stringify(right);
        const previous = this._themeSaveQueue;
        const next = previous.catch(() => { }).then(async () => {
            const backgrounds = this._backgroundSnapshot();
            Object.keys(patch).forEach((id) => {
                // A user save may have completed while the migration was
                // converting its data URL.  Keep that newer value instead of
                // replaying the stale legacy entry over it.
                const expectedHasValue = hasOwn(expectedSnapshot, id);
                const currentHasValue = hasOwn(backgrounds, id);
                const unchanged = expectedHasValue === currentHasValue
                    && (!expectedHasValue || sameValue(backgrounds[id], expectedSnapshot[id]));
                if (unchanged) backgrounds[id] = patch[id];
            });
            const document = await this._saveUserThemesNow(this._snapshotUserThemes(), backgrounds);
            this.backgroundOverrides = backgrounds;
            this.backgroundOverridesLoaded = true;
            return document;
        });
        this._themeSaveQueue = next.catch(() => { });
        return next;
    },

    /**
     * Persist a built-in background override.  This is the async API for the
     * customizer; old localStorage writers remain readable during migration.
     */
    saveBackgroundOverrides(themeId, settings) {
        if (!this.builtinThemeIds.includes(themeId)) {
            return Promise.reject(new Error('Background overrides are only supported for builtin themes'));
        }
        const candidate = this._normalizeBackgroundSettings(settings);
        const revision = ++this._backgroundSaveRevision;
        const previous = this._themeSaveQueue;
        const next = previous.catch(() => { }).then(async () => {
            const overrides = this._backgroundSnapshot();
            overrides[themeId] = this._clone(candidate);
            await this._saveUserThemesNow(this._snapshotUserThemes(), overrides);
            this.backgroundOverrides = overrides;
            this.backgroundOverridesLoaded = true;
            this._removeLegacyBackgroundOverride(themeId);
            return { success: true, revision };
        });
        this._themeSaveQueue = next.catch(() => { });
        return next;
    },

    /**
     * Remove a built-in background override and restore the hardcoded value on
     * the next theme application.  The absent key is meaningful: it differs
     * from an explicit empty `appBackground` override.
     */
    clearBackgroundOverride(themeId) {
        if (!this.builtinThemeIds.includes(themeId)) {
            return Promise.reject(new Error('Background overrides are only supported for builtin themes'));
        }
        const revision = ++this._backgroundSaveRevision;
        const previous = this._themeSaveQueue;
        const next = previous.catch(() => { }).then(async () => {
            const overrides = this._backgroundSnapshot();
            delete overrides[themeId];
            await this._saveUserThemesNow(this._snapshotUserThemes(), overrides);
            this.backgroundOverrides = overrides;
            this.backgroundOverridesLoaded = true;
            this._removeLegacyBackgroundOverride(themeId);
            return { success: true, revision };
        });
        this._themeSaveQueue = next.catch(() => { });
        return next;
    },

    // Singular aliases keep older experimental customizer builds working while
    // the public contract uses the plural names above.
    resetBackgroundOverrides(themeId) {
        return this.clearBackgroundOverride(themeId);
    },

    getBackgroundOverrides(themeId) {
        const settings = this.backgroundOverrides?.[themeId];
        return settings ? this._clone(settings) : null;
    },

    /**
     * One-time clean-up of data already stored by older versions.  The normal
     * init path already migrates the registry and background state; this
     * method remains for callers from older startup code.
     */
    async migrateStoredAssets() {
        const hasInline = (colors) => !!colors && this.ASSET_KEYS.some(k => typeof colors[k] === 'string' && colors[k].startsWith('data:'));
        if ([...this.themes].some(([id, theme]) => !this.builtinThemeIds.includes(id) && hasInline(theme.colors))) {
            await this._saveUserThemes();
        }

        // Keep only the legacy entries found by this migration.  The state
        // snapshot is taken by _persistBackgroundOverridesNow after earlier
        // queued operations complete, so a delayed asset conversion cannot
        // overwrite a newer background/theme save.
        const migrated = Object.create(null);
        const expected = Object.create(null);
        let changed = false;
        for (const id of this.builtinThemeIds) {
            const legacy = this._readLegacyBackgroundOverride(id);
            if (!legacy.found || !hasInline(legacy.settings)) continue;
            if (Object.prototype.hasOwnProperty.call(this.backgroundOverrides || {}, id)) {
                expected[id] = this._clone(this.backgroundOverrides[id]);
            }
            await this.externalizeAssets(legacy.settings);
            migrated[id] = legacy.settings;
            changed = true;
        }
        if (changed) {
            await this._persistBackgroundOverridesNow(migrated, expected);
            this.builtinThemeIds.forEach(id => this._removeLegacyBackgroundOverride(id));
        }
    },

    /**
     * Register a theme from JSON object
     * @param {Object} themeData - Theme JSON object
     * @param {boolean} skipReapply - Skip auto re-apply if this is the active theme
     */
    registerTheme(themeData, skipReapply = false) {
        if (skipReapply && typeof skipReapply === 'object') {
            skipReapply = skipReapply.skipReapply === true;
        }
        const id = themeData?.meta?.id || themeData?.id;
        if (!id) {
            console.error('[ThemeManager] Theme must have an id');
            return false;
        }

        const normalizedTheme = this._normalizeTheme(themeData);

        this.themes.set(id, normalizedTheme);

        if (typeof monaco !== 'undefined') {
            this._defineMonacoTheme(normalizedTheme);
        }

        if (!skipReapply && id === this.activeThemeId) {
            this.setTheme(id);
        }

        return true;
    },

    /**
     * Normalize theme structure for consistent access
     */
    _normalizeTheme(themeData) {
        const meta = themeData?.meta && typeof themeData.meta === 'object' ? themeData.meta : {};
        const type = meta.type || themeData?.type;
        const tags = meta.tags || themeData?.tags;
        return {
            id: meta.id || themeData?.id,
            name: meta.name || themeData?.name || 'Unnamed Theme',
            type: String(type).trim().toLowerCase() === 'light' ? 'light' : 'dark',
            author: meta.author || themeData?.author || 'Unknown',
            version: meta.version || themeData?.version || '1.0.0',
            description: meta.description || themeData?.description || '',
            tags: Array.isArray(tags) ? tags.filter(tag => typeof tag === 'string') : [],
            colors: this._clone(themeData?.colors || {}),
            editor: this._clone(themeData?.editor || {}),
            terminal: this._clone(themeData?.terminal || {})
        };
    },

    /**
     * A CSS colour as Monaco wants it (#rrggbb or #rrggbbaa), or '' if it cannot be read.
     * Takes hex with or without '#' (themes store code colours without it, #98), rgb()/rgba()
     * and, in the browser, any other CSS colour (names, hsl()).
     */
    _monacoColor(value) {
        if (typeof value !== 'string' || !value.trim()) return '';
        let color = value.trim();
        const hex = color.match(/^#?([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i);
        if (hex) {
            const digits = hex[1].length <= 4 ? hex[1].replace(/./g, c => c + c) : hex[1];
            return '#' + digits.toLowerCase();
        }
        if (!/^rgba?\(/i.test(color) && typeof document?.createElement === 'function') {
            // The canvas normalises any colour it accepts to #rrggbb or rgba(r, g, b, a).
            const ctx = (this._colorCanvas ||= document.createElement('canvas')).getContext?.('2d', { willReadFrequently: true });
            if (!ctx) return '';
            ctx.fillStyle = '#010203';
            ctx.fillStyle = color;
            if (ctx.fillStyle === '#010203' && !/^#010203$/i.test(color)) return '';
            color = ctx.fillStyle;
            if (color.startsWith('#')) return this._monacoColor(color);
            if (!/^rgba?\(/i.test(color)) {
                // oklch(), color-mix(), lab()… stay as they are written: paint one point and look at it.
                ctx.clearRect(0, 0, 1, 1);
                ctx.fillRect(0, 0, 1, 1);
                const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
                color = `rgba(${r}, ${g}, ${b}, ${a / 255})`;
            }
        }
        const rgb = color.match(/^rgba?\(\s*([\d.]+%?)[\s,]+([\d.]+%?)[\s,]+([\d.]+%?)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i);
        if (!rgb) return '';
        const channel = (v, max) => {
            const n = v.endsWith('%') ? parseFloat(v) / 100 * max : parseFloat(v);
            return Math.round(Math.min(max, Math.max(0, n)) * (max === 1 ? 255 : 1)).toString(16).padStart(2, '0');
        };
        const alpha = rgb[4] === undefined ? '' : channel(rgb[4], 1);
        return '#' + channel(rgb[1], 255) + channel(rgb[2], 255) + channel(rgb[3], 255) + (alpha === 'ff' ? '' : alpha);
    },

    /** `share` of colour b laid into a, both #rrggbb. */
    _mix(a, b, share) {
        const at = (hex, i) => parseInt(hex.slice(i, i + 2), 16);
        return '#' + [1, 3, 5].map(i => Math.round(at(a, i) + (at(b, i) - at(a, i)) * share).toString(16).padStart(2, '0')).join('');
    },

    /**
     * What opens over the code (right-click menu, find box, hover box) in the theme's editor colours;
     * Monaco's own are the greys of VS Code. They are solid: code runs under them.
     */
    _editorPopupColors(theme) {
        const solid = value => this._monacoColor(value).slice(0, 7);
        const { background, foreground } = theme.editor || {};
        const back = solid(background) || '#1a2530', text = solid(foreground) || '#e0f0ff';
        const accent = solid(theme.colors?.accent) || text;
        const line = this._mix(back, text, 0.25), field = this._mix(back, text, 0.08);
        return {
            'editorWidget.background': back, 'editorWidget.foreground': text, 'editorWidget.border': line,
            'editorHoverWidget.background': back, 'editorHoverWidget.foreground': text, 'editorHoverWidget.border': line,
            'editorHoverWidget.statusBarBackground': field,
            'menu.background': back, 'menu.foreground': text, 'menu.separatorBackground': line,
            'menu.selectionBackground': this._mix(back, accent, 0.3), 'menu.selectionForeground': text,
            'input.background': field, 'input.foreground': text, 'input.placeholderForeground': this._mix(back, text, 0.6),
            'focusBorder': accent, 'textLink.foreground': accent, 'textLink.activeForeground': accent
        };
    },

    /** Monaco's own bracket colours by nesting level, for a dark and a light (vs, hc-light) editor base. */
    MONACO_BRACKET_COLORS: { dark: ['#ffd700', '#da70d6', '#179fff'], light: ['#0431fa', '#319331', '#7b3814'] },

    /**
     * The colours a theme gives brackets by nesting level, outermost first ('' where it leaves
     * Monaco's own): its bracket pair colours, else its Bracket colour for the outermost level.
     */
    bracketLevelColors(theme) {
        const editor = theme?.editor || {};
        const pairs = Array.isArray(editor.bracketPairs) ? editor.bracketPairs.slice(0, 6) : [];
        if (!pairs.length && editor.syntax?.bracket) pairs[0] = editor.syntax.bracket.color;
        return pairs.map(color => this._monacoColor(color));
    },

    /**
     * The first three bracket levels as the editor draws them with bracket pair colours on, for
     * the previews (Customizer, theme cards). Monaco picks its own by the editor's base, not by
     * the theme's type: Sakura is a light theme on a dark base.
     */
    bracketColorsAsDrawn(theme) {
        const own = this.bracketLevelColors(theme);
        const fallback = this.MONACO_BRACKET_COLORS[/^(?:vs|hc-light)$/.test(theme?.editor?.base || '') ? 'light' : 'dark'];
        return fallback.map((color, i) => own[i] || color);
    },

    /**
     * Define Monaco Editor theme from normalized theme data
     */
    _defineMonacoTheme(theme) {
        const editorConfig = theme.editor;
        const syntax = editorConfig.syntax || {};

        const rules = [];
        if (syntax.comment) rules.push({ token: 'comment', foreground: syntax.comment.color, fontStyle: syntax.comment.fontStyle });
        if (syntax.keyword) rules.push({ token: 'keyword', foreground: syntax.keyword.color });
        if (syntax.string) rules.push({ token: 'string', foreground: syntax.string.color });
        // Escape sequences (\n, \t, \0, etc.) - use dedicated color or derive from string
        if (syntax.escape) {
            rules.push({ token: 'string.escape', foreground: syntax.escape.color, fontStyle: syntax.escape.fontStyle || 'bold' });
        } else if (syntax.keyword && syntax.string) {
            // Auto-derive: use keyword color with bold to make escapes stand out from strings
            rules.push({ token: 'string.escape', foreground: syntax.keyword.color, fontStyle: 'bold' });
        }
        if (syntax.number) {
            rules.push({ token: 'number', foreground: syntax.number.color });
            // The base theme gives hex numbers (0x3f3f3f3f) a colour of its own, which beat the theme's.
            rules.push({ token: 'number.hex', foreground: syntax.number.color });
        }
        if (syntax.type) rules.push({ token: 'type', foreground: syntax.type.color, fontStyle: syntax.type.fontStyle });
        if (syntax.function) rules.push({ token: 'function', foreground: syntax.function.color });
        if (syntax.variable) {
            rules.push({ token: 'variable', foreground: syntax.variable.color });
            // The C++ tokenizer (core.js) marks plain names as `identifier`.
            rules.push({ token: 'identifier', foreground: syntax.variable.color });
        }
        // ; , . and < > (vector<int>, a < b): the base theme's grey or black, not the theme's text.
        if (editorConfig.foreground) {
            rules.push({ token: 'delimiter', foreground: editorConfig.foreground });
            rules.push({ token: 'delimiter.angle', foreground: editorConfig.foreground });
        }
        // Built-in identifiers (cout, sort, etc.) — use function color to distinguish from plain variables
        if (syntax.function) rules.push({ token: 'variable.predefined', foreground: syntax.function.color });
        if (syntax.operator) rules.push({ token: 'operator', foreground: syntax.operator.color });
        // Include paths: #include <header> — use string color
        if (syntax.string) rules.push({ token: 'string.include', foreground: syntax.string.color });
        if (syntax.bracket) {
            rules.push({ token: 'delimiter.bracket', foreground: syntax.bracket.color });
            rules.push({ token: 'delimiter.parenthesis', foreground: syntax.bracket.color });
            rules.push({ token: 'delimiter.curly', foreground: syntax.bracket.color });
            rules.push({ token: 'delimiter.square', foreground: syntax.bracket.color });
        }

        // Monaco takes only hex colours: an rgba()/rgb()/#rgb value (a see-through editor in the
        // customizer, #85) makes it throw while building token colours, and all code turns one colour.
        for (const rule of rules) {
            const hex = this._monacoColor(rule.foreground);
            if (hex) rule.foreground = hex; else delete rule.foreground;
        }
        const monacoTheme = {
            base: /^(?:vs|hc-black|hc-light)$/.test(editorConfig.base) ? editorConfig.base : 'vs-dark',
            inherit: editorConfig.inherit !== false,
            rules: rules,
            colors: {
                'editor.background': editorConfig.background || '#1a2530',
                'editor.foreground': editorConfig.foreground || '#e0f0ff',
                'editor.lineHighlightBackground': editorConfig.lineHighlight || '#243040',
                'editor.selectionBackground': editorConfig.selection || '#88c9ea40',
                'editorCursor.foreground': editorConfig.cursor || '#88c9ea',
                'editorLineNumber.foreground': editorConfig.lineNumber || '#4a6a7a',
                'editorLineNumber.activeForeground': editorConfig.lineNumberActive || '#88c9ea',
                'scrollbarSlider.background': editorConfig.scrollbar || '#79797966',
                'scrollbarSlider.hoverBackground': editorConfig.scrollbarHover || '#646464b3',
                'scrollbarSlider.activeBackground': editorConfig.scrollbarActive || '#5a5a5acc',
                ...this._editorPopupColors(theme)
            }
        };
        for (const [key, value] of Object.entries(monacoTheme.colors)) {
            const hex = this._monacoColor(value);
            if (hex) monacoTheme.colors[key] = hex; else delete monacoTheme.colors[key];
        }
        // The minimap paints its own background: solid, it is a patch on a see-through editor or
        // over an editor picture. Clear, it shows the editor card behind it; the colour itself is
        // still what Monaco blends the small letters with.
        monacoTheme.colors['minimap.background'] = (monacoTheme.colors['editor.background'] || '#1a2530').slice(0, 7) + '00';
        // Bracket pair colours (Monaco's defaults are gold, orchid and blue), used when performance
        // mode is off. A theme without its own takes the Bracket colour for the outermost level;
        // the Customizer's Bracket row also writes bracketPairs[0] when the theme has them. The
        // previews draw them from the same bracketLevelColors().
        this.bracketLevelColors(theme).forEach((hex, i) => {
            if (hex) monacoTheme.colors[`editorBracketHighlight.foreground${i + 1}`] = hex;
        });

        try {
            monaco.editor.defineTheme(theme.id, monacoTheme);
        } catch (e) {
            console.error(`[ThemeManager] Failed to define Monaco theme ${theme.id}:`, e);
        }
    },

    /**
     * Fold the old Settings `perTheme[id].bgUrl` value into the canonical state
     * document.  This method remains synchronous for the existing startup call;
     * the queued Promise is intentionally returned for tests/new callers.
     */
    _migratePerThemeBackgrounds() {
        const pending = [];
        try {
            const perTheme = (typeof App !== 'undefined' && App.settings
                && App.settings.appearance && App.settings.appearance.perTheme) || {};
            for (const [id, cfg] of Object.entries(perTheme)) {
                const url = cfg && cfg.bgUrl;
                if (!url) continue;
                if (!this.builtinThemeIds.includes(id)) continue;
                if (Object.prototype.hasOwnProperty.call(this.backgroundOverrides || {}, id)) continue;
                if (this._legacyBackgroundExists(id)) continue;
                pending.push(this.saveBackgroundOverrides(id, { appBackground: url }));
            }
        } catch (e) {
            console.warn('[ThemeManager] perTheme bg migration skipped:', e);
        }
        return Promise.all(pending).catch((e) => {
            console.warn('[ThemeManager] perTheme bg migration deferred:', e);
            return [];
        });
    },

    /**
     * Apply a theme by ID
     * @param {string} themeId
     */
    setTheme(themeId, { editorScheme = null } = {}) {
        // Auto-initialize if themes not loaded yet (called before init())
        if (this.themes.size === 0) {
            this._loadAllHardcodedThemes();
        }

        let theme = this.themes.get(themeId);

        if (!theme) {
            // Silent fallback - don't warn if theme just hasn't loaded yet
            themeId = 'kawaii-dark';
            theme = this.themes.get(themeId);
        }

        if (!theme) {
            // This should never happen now, but keep as safety net
            console.warn('[ThemeManager] Themes not initialized, deferring...');
            return;
        }

        this.activeThemeId = themeId;

        if (this.builtinThemeIds.includes(themeId)) {
            this._loadSavedBackground(themeId, theme);
        }

        document.documentElement.setAttribute('data-theme', themeId);
        // Expose the light/dark variant so component CSS can target a theme *type*
        // (e.g. [data-theme-variant="dark"] .menu-btn) instead of hardcoding each
        // builtin id. This is what lets CUSTOM themes inherit the correct styling
        // (they set their own tokens; the variant rules use var(--token)).
        document.documentElement.setAttribute('data-theme-variant', theme.type || 'dark');
        this._applyCSSVariables(theme);
        this._updateBackground(theme);
        // Monaco: an explicit editor color scheme overrides the UI theme; otherwise
        // the editor follows the UI theme. This is the single place that decides the
        // editor theme, so switching themes no longer double-sets Monaco.
        const monacoThemeId = (editorScheme && editorScheme !== 'auto' && this.themes.has(editorScheme))
            ? editorScheme
            : themeId;
        this._applyMonacoTheme(monacoThemeId);
        // The Sameko browser extension's popup follows the theme (deferred; oj-submit.js).
        if (typeof scheduleOjThemeSnapshot === 'function') scheduleOjThemeSnapshot();
    },

    /**
     * Apply a Monaco editor theme. The ONLY place that calls monaco.editor.setTheme.
     * monaco.editor.setTheme is global (themes every editor at once); the per-editor
     * updateOptions keep any editor tracking a `theme` option (splits, template) in sync.
     * @param {string} monacoThemeId
     */
    _applyMonacoTheme(monacoThemeId) {
        if (typeof monaco === 'undefined') return;
        try {
            monaco.editor.setTheme(monacoThemeId);

            if (typeof App !== 'undefined' && App.editors) {
                Object.values(App.editors).forEach(editor => {
                    if (editor && editor.updateOptions) {
                        editor.updateOptions({ theme: monacoThemeId });
                    }
                });
            }

            // Update template editor if exists
            if (typeof templateEditor !== 'undefined' && templateEditor) {
                templateEditor.updateOptions({ theme: monacoThemeId });
            }
        } catch (e) {
            console.warn('[ThemeManager] Monaco theme not ready:', e);
        }
    },

    /**
     * A theme as it looks when applied. A builtin theme's registry entry gets its
     * saved background only when setTheme() applies it, so editing or exporting
     * an inactive one saw (and saved back) the built-in background instead.
     */
    getEffectiveTheme(themeId) {
        const theme = this.themes.get(themeId);
        if (!theme || !this.builtinThemeIds.includes(themeId)) return theme || null;
        const copy = this._clone(theme);
        this._loadSavedBackground(themeId, copy);
        return copy;
    },

    /** A builtin theme's saved background settings onto `theme`. */
    _loadSavedBackground(themeId, theme) {
        try {
            if (!theme.colors) theme.colors = {};

            // Start from the hardcoded builtin values on every apply.  Without
            // this reset, deleting one field from an override leaves the old
            // value stuck in the live registry forever.
            const hardcoded = this._getHardcodedThemes()[themeId];
            const baseline = hardcoded?.colors || {};
            for (const key of this.BACKGROUND_OVERRIDE_KEYS) {
                if (Object.prototype.hasOwnProperty.call(baseline, key)) {
                    theme.colors[key] = this._clone(baseline[key]);
                } else {
                    delete theme.colors[key];
                }
            }

            let bgSettings = null;
            if (Object.prototype.hasOwnProperty.call(this.backgroundOverrides || {}, themeId)) {
                bgSettings = this.backgroundOverrides[themeId];
            } else {
                // Compatibility for an old customizer writing a legacy key
                // after startup. New state data wins when both are present.
                const legacy = this._readLegacyBackgroundOverride(themeId);
                if (legacy.found) bgSettings = legacy.settings;
            }
            if (bgSettings) Object.assign(theme.colors, this._clone(bgSettings));
        } catch (e) {
            console.warn(`[ThemeManager] Failed to load saved background for ${themeId}:`, e);
        }
    },

    /**
     * Apply CSS variables from theme colors
     * Uses ThemeTokens as Single Source of Truth
     */
    _applyCSSVariables(theme) {
        const root = document.documentElement;
        let colors = theme.colors || {};
        // Images wait for init(), like the video in _updateBackground().
        if (this.isLoading() && (colors.appBackground || colors.editorBackground)) {
            colors = { ...colors };
            delete colors.appBackground;
            delete colors.editorBackground;
        }

        // Use unified ThemeTokens module for applying colors
        // clearFirst: true removes old values before applying new ones
        if (typeof ThemeTokens !== 'undefined') {
            ThemeTokens.applyToElement(root, colors, { clearFirst: true });
            // The code colours, for what draws in them outside the editor (the debugger's pictures).
            ThemeTokens.applySyntax(root, theme.editor?.syntax);
            // Text on the editor colour outside the editor (Markdown preview, fields of a dialog): a light
            // theme can have a dark editor, where the text of the app is dark on dark.
            const text = this._textOnEditor(theme);
            if (text) root.style.setProperty('--editor-fg', text); else root.style.removeProperty('--editor-fg');
        } else {
            console.warn('[ThemeManager] ThemeTokens not loaded, colors may not apply correctly');
        }
    },

    /** The editor's text colour where the app's text cannot be read on the editor colour, else ''. */
    _textOnEditor(theme) {
        const light = (color) => {
            const hex = this._monacoColor(color);
            if (!hex) return null;
            const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
                .map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const back = light(theme.colors?.editorBg), text = light(theme.colors?.textPrimary);
        if (back === null || text === null) return '';
        const contrast = (Math.max(back, text) + 0.05) / (Math.min(back, text) + 0.05);
        return contrast < 3 ? this._monacoColor(theme.editor?.foreground).slice(0, 7) : '';
    },

    /**
     * Get list of all available themes
     */
    getThemeList() {
        const list = [];
        this.themes.forEach((theme, id) => {
            list.push({
                id: id,
                name: theme.name,
                type: theme.type,
                author: theme.author,
                isBuiltin: this.builtinThemeIds.includes(id)
            });
        });
        return list;
    },

    /**
     * Export theme to JSON string
     */
    exportTheme(themeId) {
        const theme = this.getEffectiveTheme(themeId);
        if (!theme) return null;
        return JSON.stringify(this._exportData(theme), null, 2);
    },

    _exportData(theme) {
        return {
            meta: {
                id: theme.id,
                name: theme.name,
                author: theme.author,
                version: theme.version,
                description: theme.description,
                type: theme.type,
                tags: this._clone(theme.tags || [])
            },
            colors: this._clone(theme.colors || {}),
            editor: this._clone(theme.editor || {}),
            terminal: this._clone(theme.terminal || {})
        };
    },

    _assetMimeType(assetUrl) {
        const match = /\.([a-z0-9]+)(?:[?#].*)?$/i.exec(String(assetUrl || ''));
        const types = {
            png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
            webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif', bmp: 'image/bmp',
            webm: 'video/webm', mp4: 'video/mp4'
        };
        return types[match?.[1]?.toLowerCase()] || 'application/octet-stream';
    },

    _arrayBufferToBase64(buffer) {
        const bytes = new Uint8Array(buffer);
        let binary = '';
        const chunkSize = 0x8000;
        for (let i = 0; i < bytes.length; i += chunkSize) {
            binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
        }
        if (typeof btoa === 'function') return btoa(binary);
        if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
        throw new Error('No base64 encoder is available');
    },

    async _assetToDataUrl(assetUrl) {
        if (!this._isLocalAsset(assetUrl)) return assetUrl;

        if (typeof fetch !== 'function') {
            throw new Error('Theme asset export requires fetch');
        }
        const response = await fetch(typeof localUrl === 'function' ? localUrl(assetUrl) : assetUrl);
        if (!response || response.ok === false) {
            throw new Error(`Could not read theme asset (${response?.status || 'unknown status'})`);
        }
        const buffer = await response.arrayBuffer();
        const mime = response.headers?.get?.('content-type')?.split(';')[0]
            || this._assetMimeType(assetUrl);
        return `data:${mime};base64,${this._arrayBufferToBase64(buffer)}`;
    },

    /**
     * Export a copy that works on another computer: its local pictures are in it.
     * exportTheme() leaves their addresses as they are (the GUI tests use it).
     */
    async exportThemePortable(themeId) {
        const theme = this.getEffectiveTheme(themeId);
        if (!theme) return null;
        return this.serializeThemePortable(theme);
    },

    async serializeThemePortable(theme) {
        if (!theme || typeof theme !== 'object') return null;
        const normalized = theme.id && theme.colors ? theme : this._normalizeTheme(theme);
        const data = this._exportData(normalized);
        for (const key of this.ASSET_KEYS) {
            if (this._isLocalAsset(data.colors[key])) {
                data.colors[key] = await this._assetToDataUrl(data.colors[key]);
            }
        }
        return JSON.stringify(data, null, 2);
    },

    /**
     * The theme in the text of a file made with "Share a theme", or null for any other file. The main
     * process checks it (app/shared/theme-package.js) and stores its pictures.
     * @param {string} text
     * @returns {Promise<{meta: object, colors: object, editor: object}|null>} without an id
     */
    async readSharedFile(text) {
        let file;
        try { file = JSON.parse(text); } catch (_) { return null; }
        if (file?.format !== 'sameko-theme') return null;
        const result = await this._electronAPI().themePackageOpen(text);
        if (!result.success) throw new Error('Theme asset storage is unavailable');
        if (result.problems.length) {
            throw new Error(I18n.t('This theme file did not pass the safety check: {0}', I18n.t(result.problems[0])));
        }
        const { name, author, description, type, tags, colors, editor } = result.theme;
        return { meta: { name, author, description, type, tags }, colors, editor };
    },

    /**
     * Import theme from JSON string
     * @param {string} jsonString 
     * @returns {Object} Result with success and message
     */
    importTheme(jsonString) {
        try {
            const parsed = JSON.parse(jsonString);
            const validation = this._validateThemeDetails(parsed);
            if (!validation.valid) {
                return { success: false, message: validation.message || 'Invalid theme structure', errors: validation.errors || [] };
            }

            // Check the same resolved ID regardless of whether the file uses
            // the current meta shape or the older top-level shape.
            const id = validation.id;
            if (this.builtinThemeIds.includes(id)) {
                return { success: false, message: 'Cannot override builtin theme' };
            }

            const previousTheme = this.themes.get(id);
            const hadPreviousTheme = this.themes.has(id);
            // What the file leaves out would come from the light :root colours, whatever the theme.
            if (typeof ThemeTokens !== 'undefined') ThemeTokens.fillDefaults(validation.data.colors);
            this.registerTheme(validation.data);
            const persistence = this._saveUserThemes().catch((error) => {
                if (hadPreviousTheme) {
                    this.themes.set(id, previousTheme);
                    if (typeof monaco !== 'undefined') this._defineMonacoTheme(previousTheme);
                } else {
                    this.themes.delete(id);
                }
                throw error;
            });

            return {
                success: true,
                message: `Theme "${validation.data.meta.name}" imported successfully`,
                themeId: id,
                persistence
            };
        } catch (e) {
            return { success: false, message: `Parse error: ${e.message}` };
        }
    },

    /** Keep what one of the person's themes is found by in the marketplace (ThemeTokens.tags). */
    async setTags(id, tags) {
        const before = this.themes.get(id);
        this.themes.set(id, { ...before, tags: [...tags] });
        try { await this._saveUserThemes(); }
        catch (error) { this.themes.set(id, before); throw error; }
    },

    _isEditorAreaVisible(area) {
        if (!area || area.hidden) return false;
        const style = typeof getComputedStyle === 'function' ? getComputedStyle(area) : null;
        if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
        return typeof area.getClientRects !== 'function' || area.getClientRects().length > 0;
    },

    _removeEditorBackgroundVideo(area) {
        const video = area?.querySelector?.('.editor-bg-video');
        if (video) {
            video.pause();
            video.removeAttribute('src');
            video.load();
            video.remove();
        }
        area?.classList?.remove('editor-bg-video-active');
    },

    _isBackgroundAnimated() {
        return (typeof App === 'undefined' || App.settings?.appearance?.animatedBackground !== false)
            && !(typeof prefersReducedMotion === 'function' && prefersReducedMotion());
    },

    /**
     * Whether Chromium draws the page without the GPU (blocklisted or old driver, a VM, Remote
     * Desktop). There a playing video costs as much as the rest of the page: scrolling the editor
     * dropped from ~200 to ~66 frames a second in a measurement (#87), so the user is offered a
     * still picture (offerStillBackground, settings.js). Any GPU, integrated ones too, is not this.
     * Asked once: WebGL refuses a context with failIfMajorPerformanceCaveat when it would be
     * software (SwiftShader).
     */
    _isSoftwareRendering() {
        if (this._softwareRendering === undefined) {
            this._softwareRendering = false;
            try {
                const canvas = typeof document?.createElement === 'function' ? document.createElement('canvas') : null;
                if (typeof canvas?.getContext === 'function') {
                    const gl = canvas.getContext('webgl', { failIfMajorPerformanceCaveat: true });
                    this._softwareRendering = gl === null;
                    gl?.getExtension('WEBGL_lose_context')?.loseContext();
                    if (this._softwareRendering) console.info('[ThemeManager] No GPU drawing: a background video slows the page.');
                }
            } catch (_) { /* treated as GPU drawing */ }
        }
        return this._softwareRendering;
    },

    /**
     * The first frame of a video as a picture, or '': of a bundled one from
     * scripts/make-theme-thumbs.js, of the user's own from _keepPoster().
     */
    _posterOf(bgPath) {
        const bundled = /^assets\/backgrounds\/([\w-]+)\.(?:webm|mp4)$/i.exec(bgPath || '');
        return bundled ? `assets/backgrounds/posters/${bundled[1]}.webp` : this._posters[bgPath] || '';
    },

    async _loadPosters() {
        try {
            const { data } = await this._readState(this.POSTERS_STATE_NAME);
            if (data && typeof data === 'object') this._posters = data;
        } catch (_) { /* taken again */ }
    },

    /**
     * The user's own video, shown paused: keep its first frame, so that the next start needs no
     * video. Only of files in theme-assets, whose name says what is in them.
     */
    _keepPoster(video, bgPath) {
        if (!/\/(?:theme-assets|@asset)\/[0-9a-f]{40}\.\w+$/.test(bgPath)) return;
        const src = video.getAttribute('src');
        video.addEventListener('loadeddata', async () => {
            if (video.getAttribute('src') !== src || this._isBackgroundAnimated()) return;
            try {
                const canvas = document.createElement('canvas');
                canvas.width = video.videoWidth;
                canvas.height = video.videoHeight;
                canvas.getContext('2d').drawImage(video, 0, 0);
                const saved = await this._electronAPI().saveThemeAsset(canvas.toDataURL('image/webp', 0.9));
                if (!saved?.success) return;
                const kept = Object.entries({ ...this._posters, [bgPath]: saved.url }).slice(-20);
                this._posters = Object.fromEntries(kept);
                await this._writeState(this.POSTERS_STATE_NAME, this._posters);
            } catch (err) {
                console.warn('[ThemeManager] Could not keep the first frame of a video:', err && err.message);
            }
        }, { once: true });
    },

    /**
     * What a background video element shows: the video, or with the animation off its poster. A
     * loaded video, even a paused one, keeps ~100 MB of frames and decoder in the GPU process, so
     * none is loaded then.
     */
    _setBackgroundSource(video, bgPath) {
        const animated = this._isBackgroundAnimated();
        const poster = animated ? '' : this._posterOf(bgPath);
        if (poster) {
            if (video.getAttribute('poster') !== poster) video.setAttribute('poster', poster);
            if (!video.hasAttribute('src')) return;
            video.pause();
            video.removeAttribute('src');
            video.load();
            return;
        }
        // Re-assigning the same src restarts the video and shows a blank frame; the theme
        // is applied twice at startup (settings, then once Monaco has loaded).
        const src = typeof localUrl === 'function' ? localUrl(bgPath) : bgPath;
        if (video.getAttribute('src') === src) return;
        video.pause();
        video.src = src;
        if (!animated) this._keepPoster(video, bgPath);
        video.load();
        // Without it the next video would start on this one's picture.
        video.removeAttribute('poster');
    },

    _ensureEditorBackgroundVideo(area, bgPath) {
        let video = area.querySelector('.editor-bg-video');
        if (!video) {
            video = document.createElement('video');
            video.className = 'editor-bg-video';
            video.muted = true;
            video.loop = true;
            video.playsInline = true;
            video.preload = 'none';
            video.setAttribute('muted', '');
            video.setAttribute('playsinline', '');
            video.setAttribute('aria-hidden', 'true');
            area.insertBefore(video, area.firstChild);
        }
        this._setBackgroundSource(video, bgPath);
        area.classList.add('editor-bg-video-active');
        return video;
    },

    _syncEditorBackgroundObserver(areas) {
        if (typeof IntersectionObserver === 'undefined') return;
        if (!areas.length) {
            this._editorBackgroundObserver?.disconnect();
            this._editorBackgroundObserver = null;
            return;
        }
        if (!this._editorBackgroundObserver) {
            this._editorBackgroundObserver = new IntersectionObserver(() => this.syncBackgroundVideo());
        }
        this._editorBackgroundObserver.disconnect();
        areas.forEach(area => this._editorBackgroundObserver.observe(area));
    },

    _updateEditorBackground(theme) {
        if (typeof document.querySelectorAll !== 'function') {
            this._syncEditorBackgroundObserver([]);
            return;
        }
        const areas = Array.from(document.querySelectorAll('.editor-area'));
        const bgPath = this.isLoading() ? '' : theme.colors?.editorBackground;
        if (typeof ThemeTokens === 'undefined' || !ThemeTokens.isVideoBackground(bgPath)) {
            areas.forEach(area => this._removeEditorBackgroundVideo(area));
            this._syncEditorBackgroundObserver([]);
            return;
        }

        areas.forEach(area => this._ensureEditorBackgroundVideo(area, bgPath));
        this._syncEditorBackgroundObserver(areas);
    },

    /**
     * Update the app and editor background videos if their theme has a video background.
     * @param {Object} theme
     */
    _updateBackground(theme) {
        this._backgroundTheme = theme;
        this._backgroundAnimated = this._isBackgroundAnimated();
        const bgVideo = document.getElementById('app-bg-video');

        // Before init() the user's background is unknown: show none rather than the default.
        const bgPath = this.isLoading() ? '' : theme.colors?.appBackground;

        if (bgVideo && typeof ThemeTokens !== 'undefined' && ThemeTokens.isVideoBackground(bgPath)) {
            this._setBackgroundSource(bgVideo, bgPath);
            bgVideo.style.display = 'block';
            document.documentElement.style.setProperty('--app-bg-image', 'none');
        } else if (bgVideo) {
            bgVideo.style.display = 'none';
            bgVideo.removeAttribute('src');
            bgVideo.removeAttribute('poster');
            bgVideo.load();
        }

        this._updateEditorBackground(theme);
        this.syncBackgroundVideo();
    },

    /**
     * Play background videos only while they can be seen and the window has focus.
     * Each video frame repaints the whole window (~6% GPU), and a window behind other
     * apps is not `document.hidden`, so an IDE in the background kept a screen share or
     * recording busy. Paused videos keep showing their current frame. Off with Settings
     * > Animated Background or the system's reduced-motion setting; Performance Mode does
     * not pause them.
     */
    syncBackgroundVideo() {
        // The animation was turned on or off: from the still picture to the video or back.
        if (this._backgroundTheme && this._isBackgroundAnimated() !== this._backgroundAnimated) {
            this._updateBackground(this._backgroundTheme);
            return;
        }
        const bgVideo = document.getElementById('app-bg-video');
        const editorVideos = typeof document.querySelectorAll === 'function'
            ? Array.from(document.querySelectorAll('.editor-bg-video')) : [];
        const hasAppVideo = !!bgVideo?.getAttribute('src');
        if (!hasAppVideo && !editorVideos.length) return;

        const windowVisible = this._isBackgroundAnimated() && !document.hidden && document.hasFocus();

        if (hasAppVideo) {
            const play = windowVisible && bgVideo.style.display !== 'none';
            bgVideo.autoplay = play;
            if (play) bgVideo.play().catch(() => { });
            else bgVideo.pause();
        }

        editorVideos.forEach(video => {
            const area = video.closest('.editor-area');
            const play = windowVisible && this._isEditorAreaVisible(area);
            video.autoplay = play;
            if (play) video.play().catch(() => { });
            else video.pause();
        });

        // A video plays on a computer that draws without the GPU: ask once about a still picture.
        if (this._isBackgroundAnimated() && this._isSoftwareRendering() && typeof offerStillBackground === 'function') {
            offerStillBackground();
        }
    },

    /**
     * Validate theme structure
     * @param {Object} theme 
     */
    _canonicalizeThemeData(theme) {
        if (!theme || typeof theme !== 'object' || Array.isArray(theme)) {
            return { valid: false, message: 'Theme must be an object' };
        }
        const meta = theme.meta && typeof theme.meta === 'object' && !Array.isArray(theme.meta)
            ? theme.meta : {};
        const topId = theme.id;
        const metaId = meta.id;
        if (topId !== undefined && typeof topId !== 'string') return { valid: false, message: 'Theme id must be a string' };
        if (metaId !== undefined && typeof metaId !== 'string') return { valid: false, message: 'Theme meta.id must be a string' };
        if (topId && metaId && topId !== metaId) return { valid: false, message: 'Theme id values disagree' };
        const id = metaId || topId;
        const topName = theme.name;
        const metaName = meta.name;
        if (topName !== undefined && typeof topName !== 'string') return { valid: false, message: 'Theme name must be a string' };
        if (metaName !== undefined && typeof metaName !== 'string') return { valid: false, message: 'Theme meta.name must be a string' };
        if (topName && metaName && topName !== metaName) return { valid: false, message: 'Theme name values disagree' };
        const name = metaName || topName;
        if (!id || !id.trim()) return { valid: false, message: 'Theme must have an id' };
        if (!name || !name.trim()) return { valid: false, message: 'Theme must have a name' };

        const canonical = this._clone(theme);
        canonical.meta = {
            ...meta,
            id: id.trim(),
            name: name.trim(),
            ...(meta.type || theme.type ? { type: meta.type || theme.type } : {}),
            ...(meta.author || theme.author ? { author: meta.author || theme.author } : {}),
            ...(meta.version || theme.version ? { version: meta.version || theme.version } : {}),
            ...(meta.description || theme.description ? { description: meta.description || theme.description } : {}),
            ...(meta.tags || theme.tags ? { tags: meta.tags || theme.tags } : {})
        };
        return { valid: true, id: id.trim(), data: canonical };
    },

    _validateThemeDetails(theme) {
        const canonical = this._canonicalizeThemeData(theme);
        if (!canonical.valid) return canonical;
        if (typeof ThemeTokens !== 'undefined' && typeof ThemeTokens.validateTheme === 'function') {
            // Validate the canonical source shape so optional metadata omitted
            // by an older file stays omitted; _normalizeTheme() supplies UI
            // defaults such as an empty description for runtime use.
            const result = ThemeTokens.validateTheme(canonical.data);
            if (result && result.valid === false) {
                return { valid: false, id: canonical.id, message: 'Invalid theme values', errors: result.errors || [] };
            }
        } else {
            const normalized = this._normalizeTheme(canonical.data);
            if (!normalized.colors || typeof normalized.colors !== 'object' || Array.isArray(normalized.colors)) {
                return { valid: false, id: canonical.id, message: 'Theme colors must be an object' };
            }
        }
        return { valid: true, id: canonical.id, data: canonical.data };
    },

    /**
     * Delete a user-created theme
     * @param {string} themeId 
     */
    async deleteTheme(themeId) {
        if (this.builtinThemeIds.includes(themeId)) {
            return { success: false, message: 'Cannot delete builtin theme' };
        }

        if (!this.themes.has(themeId)) {
            return { success: false, message: 'Theme not found' };
        }

        const deletedTheme = this.themes.get(themeId);
        this.themes.delete(themeId);
        try {
            await this._saveUserThemes();
        } catch (error) {
            this.themes.set(themeId, deletedTheme);
            if (typeof monaco !== 'undefined') this._defineMonacoTheme(deletedTheme);
            throw error;
        }

        // Switch to default only after the deletion is durable.  If the write
        // fails, the old persisted theme remains available after restart.
        if (this.activeThemeId === themeId) {
            this.setTheme('kawaii-dark');
        }

        return { success: true, message: 'Theme deleted' };
    },
};

// Make globally available
window.ThemeManager = ThemeManager;
