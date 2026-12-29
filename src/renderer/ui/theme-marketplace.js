/**
 * Theme Marketplace v3.0
 * Clean theme browser and carousel
 * 
 * @author Sameko Team
 */

const ThemeMarketplace = {
    _catalogEntries: [],
    _catalog: [],
    _catalogOverrides: undefined,
    _carouselCatalog: null,
    _marketplaceCatalog: null,
    _returnFocus: null,
    _selectionVersion: 0,
    _bound: false,
    /** 'community': the shared themes (theme-store.js, loaded on first use). 'mine': those on this computer. */
    _page: 'community',
    _scroll: { community: 0, mine: 0 },
    /** What both pages are narrowed to, besides the words in the search box. */
    _kind: '',   // 'dark', 'light' or ''
    _tag: '',    // one of ThemeTokens.tags or ''
    /** The theme put on from the marketplace, and the one to go back to: {themeId, before, visit, at}. */
    _worn: null,
    /** Themes that were only got to be tried, each with what takes it away again. */
    _tried: new Map(),
    _visit: 0,
    /** One that is still on when the marketplace is opened again after this long was not only tried. */
    SETTLED_MS: 5 * 60 * 1000,
    /** Ids of themes installed from the community. No theme made in the app gets two dashes in a row. */
    COMMUNITY_PREFIX: 'community--',

    /**
     * Initialize
     */
    async init() {
        if (this._bound) return;
        this._bound = true;
        this._setupButtons();
    },

    /**
     * Setup button handlers
     */
    _setupButtons() {
        document.getElementById('btn-open-marketplace')?.addEventListener('click', () => {
            this.openMarketplace();
        });

        // Settings owns the Customize button; binding it here as well opens two sessions.

        document.getElementById('btn-import-file')?.addEventListener('click', () => this._importFile());
        document.getElementById('btn-import-gist')?.addEventListener('click', () => this._importGist());
        document.getElementById('btn-create-theme')?.addEventListener('click', () => {
            this.closeMarketplace();
            ThemeCustomizer.open(null);
        });
        document.getElementById('marketplace-close')?.addEventListener('click', () => this.closeMarketplace());
        document.getElementById('btn-theme-back')?.addEventListener('click', () => {
            this.takeOff();
            document.getElementById('mp-search').focus({ preventScroll: true });
        });
        document.getElementById('btn-share-theme')?.addEventListener('click', () => this.shareTheme());
        const popup = document.getElementById('marketplace-popup');
        for (const button of popup?.querySelectorAll('[data-mp-page]') || []) {
            button.addEventListener('click', () => this.showPage(button.dataset.mpPage));
        }
        popup?.querySelector('.fullscreen-popup-overlay')?.addEventListener('click', () => {
            this.closeMarketplace();
        });
        // A tag is pressed in the bar over the cards, or on a card.
        popup?.addEventListener('click', event => {
            const { mpType, mpClear, tag } = event.target.closest('[data-mp-type], [data-mp-clear], [data-tag]')?.dataset || {};
            if (mpClear !== undefined) { this.showOnly(); document.getElementById('mp-search').focus(); }
            else if (mpType !== undefined) this.showOnly({ ...this._shown(), kind: mpType });
            else if (tag) this.showOnly({ ...this._shown(), tag: tag === this._tag ? '' : tag });
        });
        document.getElementById('mp-search')?.addEventListener('input', () => this.showOnly(this._shown()));
        popup?.addEventListener('keydown', event => this.keepTab(event, popup));

        document.getElementById('marketplace-themes-list')?.addEventListener('click', event => {
            const id = event.target.closest('.mp-card')?.dataset.themeId;
            switch (event.target.closest('[data-action]')?.dataset.action) {
                case 'use': this.wear(id); break;
                case 'undo': if (event.detail < 2) this.takeOff(); break;   // a double click on Use ends here
                case 'edit': this.edit(id); break;
                case 'export': this._exportTheme(id); break;
                case 'share': this.shareTheme(id); break;
                case 'tags': this._editTags(id); break;
                case 'delete': this._deleteTheme(id); break;
            }
        });

        const carousel = document.getElementById('theme-carousel');
        if (!carousel) return;
        carousel.addEventListener('click', event => {
            const card = event.target.closest('.theme-carousel-card');
            if (card) this._selectTheme(card.dataset.themeId);
        });
        carousel.addEventListener('wheel', event => {
            const before = carousel.scrollLeft;
            const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
            carousel.scrollLeft += delta;
            if (carousel.scrollLeft !== before) event.preventDefault();
        }, { passive: false });
        document.getElementById('theme-carousel-left')?.addEventListener('click',
            () => carousel.scrollBy({ left: -320, behavior: 'instant' }));
        document.getElementById('theme-carousel-right')?.addEventListener('click',
            () => carousel.scrollBy({ left: 320, behavior: 'instant' }));
    },

    _getCatalog() {
        // Registering a theme replaces its record. A builtin's saved background lives in
        // ThemeManager.backgroundOverrides, which every save replaces, and the previews show it.
        const entries = [...ThemeManager.themes];
        const overrides = ThemeManager.backgroundOverrides;
        if (overrides !== this._catalogOverrides || entries.length !== this._catalogEntries.length || entries.some(([id, theme], i) => {
            const previous = this._catalogEntries[i];
            return !previous || id !== previous[0] || theme !== previous[1];
        })) {
            this._catalogEntries = entries;
            this._catalogOverrides = overrides;
            this._catalog = ThemeManager.getThemeList();
        }
        return this._catalog;
    },

    refreshCatalog() {
        populateThemeDropdowns(this._getCatalog());
        this._syncSelection(App.settings.appearance.theme);
        if (document.querySelector('#settings-overlay.show #panel-appearance.active')) this.renderCarousel();
        if (this.isOpen() && this._page === 'mine') this._renderMarketplaceContent();
    },

    isCommunity(themeId) {
        return String(themeId).startsWith(this.COMMUNITY_PREFIX);
    },

    renderCarousel({ revealActive = false } = {}) {
        const carousel = document.getElementById('theme-carousel');
        if (!carousel) return;

        const themes = this._getCatalog();
        if (themes !== this._carouselCatalog) {
            carousel.innerHTML = themes.map(theme => this._carouselCard(theme)).join('');
            this._carouselCatalog = themes;
        }

        this._syncSelection(App.settings.appearance.theme);
        const active = revealActive && carousel.querySelector('.theme-carousel-card.active');
        if (active) {
            const card = active.getBoundingClientRect();
            const viewport = carousel.getBoundingClientRect();
            carousel.scrollLeft += card.left - viewport.left + (card.width - viewport.width) / 2;
        }
    },

    _carouselCard(theme) {
        const p = this._previewColors(theme.id);
        return `
            <button type="button" class="theme-carousel-card" aria-pressed="false" data-theme-id="${escHtml(theme.id)}" title="${escHtml(theme.name)}">
                ${this._renderPreview(p, 'theme-carousel-preview')}
                <span class="theme-carousel-info">
                    <span class="theme-carousel-text">
                        <span class="theme-carousel-title">
                            <span class="theme-carousel-name" translate="no">${escHtml(theme.name)}</span>
                            ${this._activeMark()}
                        </span>
                        <span class="theme-carousel-meta">
                            <span class="theme-carousel-type">${escHtml(theme.type)}</span>
                            ${theme.isBuiltin ? '' : `<span class="theme-carousel-badge">${this.isCommunity(theme.id) ? 'Community' : 'Custom'}</span>`}
                        </span>
                    </span>
                    ${this._renderSwatches(p)}
                </span>
            </button>`;
    },

    /**
     * The colours a theme card is drawn with. The values go into style="" attributes and
     * may come from an imported theme file, so anything that is not a plain CSS value is
     * replaced by a fallback. A builtin's saved background override is included (its
     * registry entry gets it only while the theme is applied).
     * @param {string} themeId
     */
    _previewColors(themeId) {
        return this.drawingOf(ThemeManager.getEffectiveTheme(themeId));
    },

    /** _previewColors() of a theme that need not be registered. */
    drawingOf(theme) {
        if (!theme) return null;
        const colors = { ...(theme.colors || {}) };
        if (typeof ThemeTokens !== 'undefined') ThemeTokens.fillDefaults(colors);
        const editor = theme.editor || {};
        const syntax = editor.syntax || {};
        const css = (value, fallback) => (/^[#\w(),.%\s-]{1,64}$/.test(String(value ?? '')) ? String(value) : fallback);
        // Code colours are stored without '#', but a theme's JSON may have one (ThemeTokens takes both).
        const hex = (value, fallback) => {
            const digits = /^#?([\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i.exec(String(value ?? ''));
            return digits ? '#' + digits[1] : fallback;
        };
        const pct = (value, fallback) => {
            const n = Number(value);
            return (Number.isFinite(n) ? Math.max(0, Math.min(200, n)) : fallback) / 100;
        };
        const accent = css(colors.accent, '#88c9ea');
        const muted = css(colors.textMuted, '#7a8a99');
        // The outermost brackets as the editor draws them, by its own rule.
        const bracket = ThemeManager.bracketColorsAsDrawn(theme)[0];
        const fontStyle = (entry) => (/\bitalic\b/.test(String(entry?.fontStyle || '')) ? '; font-style: italic' : '');
        return {
            theme,
            colors,
            accent,
            vars: {
                '--tp-base': css(colors.bgOceanLight, '#1a2530'),
                '--tp-base-2': css(colors.bgOceanMedium, '#101820'),
                '--tp-panel': css(colors.bgPanel, '#1a2530'),
                '--tp-border': css(colors.border, 'rgba(255, 255, 255, 0.12)'),
                '--tp-editor': css(colors.editorBg, css(editor.background, '#1a2530')),
                '--tp-code-bg': css(editor.background, css(colors.editorBg, '#1a2530')),
                '--tp-line': css(editor.lineHighlight, 'transparent'),
                '--tp-gutter': css(editor.lineNumber, muted),
                '--tp-gutter-active': css(editor.lineNumberActive, css(colors.textPrimary, '#e0f0ff')),
                '--tp-io-text': css(colors.terminalText, css(colors.textPrimary, '#e0f0ff')),
                '--tp-fg': css(editor.foreground, css(colors.textPrimary, '#e0f0ff')),
                '--tp-text-2': css(colors.textSecondary, muted),
                '--tp-accent': accent,
                '--tp-logo': css(colors.bgOceanDeep, accent),
                '--tp-btn': css(colors.btnPrimaryBg, accent),
                '--tp-btn-text': css(colors.btnPrimaryText, css(colors.buttonTextOnAccent, '#ffffff')),
                '--tp-ok': css(colors.success, '#4cc38a'),
                '--tp-warn': css(colors.warning, '#f5a23a'),
                '--tp-cursor': css(editor.cursor, accent),
                '--tp-wall-opacity': pct(colors.bgOpacity, 100),
                '--tp-wall-brightness': pct(colors.bgBrightness, 100),
                '--tp-wall-position': css(colors.bgPosition, 'center'),
            },
            syntax: {
                comment: hex(syntax.comment?.color, muted),
                keyword: hex(syntax.keyword?.color, '#88c9ea'),
                string: hex(syntax.string?.color, '#a3d9a5'),
                number: hex(syntax.number?.color, '#f0b27a'),
                type: hex(syntax.type?.color, '#e8a8b8'),
                function: hex(syntax.function?.color, '#7ec8e3'),
                variable: hex(syntax.variable?.color, 'inherit'),
                operator: hex(syntax.operator?.color, 'inherit'),
                bracket,
            },
            // Extra style per syntax key, as the editor draws it (types are italic in some themes).
            fontStyle: { type: fontStyle(syntax.type) },
        };
    },

    /**
     * The theme's wallpaper as an <img> or <video> for a card, or '' when it has none.
     * Bundled background videos have a still frame in assets/backgrounds/thumbs/
     * (scripts/make-theme-thumbs.js), so the cards never decode a video for them.
     */
    _renderWallpaper(colors) {
        let value = typeof colors.appBackground === 'string' ? colors.appBackground.trim() : '';
        const inner = /^url\(\s*(['"]?)(.*?)\1\s*\)$/i.exec(value);
        if (inner) value = inner[2];
        if (!value || value === 'none') return '';
        const bundled = /^assets\/backgrounds\/([\w-]+)\.(?:webm|mp4)$/i.exec(value);
        if (bundled) {
            return `<img class="tp-wall" src="assets/backgrounds/thumbs/${bundled[1]}.webp" alt="" decoding="async">`;
        }
        const src = typeof localUrl === 'function' ? localUrl(value) : value;
        if (typeof ThemeTokens !== 'undefined' && ThemeTokens.isVideoBackground(value)) {
            // Seeking a little way in avoids the black first frame many loops fade in from.
            const at = src.startsWith('data:') || src.includes('#') ? '' : '#t=1';
            return `<video class="tp-wall" src="${escHtml(src + at)}" muted preload="metadata" tabindex="-1"></video>`;
        }
        return `<img class="tp-wall" src="${escHtml(src)}" alt="" decoding="async">`;
    },

    /**
     * A theme card's picture: the theme's wallpaper with the main window drawn small on
     * it, laid out like the real one (header islands, editor with highlighted code, I/O
     * column, status bar), in the theme's own colours so two themes can be told apart at a
     * glance. Hovering the card dims the window so the wallpaper shows through.
     * @param {object|null} p the theme's _previewColors()
     * @param {string} className the card's own class for the picture
     */
    _renderPreview(p, className) {
        if (!p) return `<span class="${className} tp" aria-hidden="true"></span>`;
        const style = Object.entries(p.vars).map(([key, value]) => `${key}: ${value}`).join('; ');
        const s = p.syntax;
        const t = (key, text) => `<span style="color: ${s[key]}${p.fontStyle?.[key] || ''}">${text}</span>`;
        const ico = (id, cls) => `<svg class="tp-ico${cls ? ' ' + cls : ''}"><use href="#${id}"/></svg>`;
        // Coloured as the editor's C++ tokenizer (core.js) colours it: std and n are names, cin and
        // cout take the function colour, ; is plain text.
        const lines = [
            `${t('keyword', '#include &lt;')}${t('string', 'bits/stdc++.h')}${t('keyword', '&gt;')}`,
            `${t('keyword', 'using namespace')} ${t('variable', 'std')};`,
            `${t('type', 'int')} ${t('function', 'main')}${t('bracket', '()')} ${t('bracket', '{')}`,
            `    ${t('type', 'int')} ${t('variable', 'n')}; ${t('function', 'cin')} ${t('operator', '&gt;&gt;')} ${t('variable', 'n')};<span class="tp-caret"></span>`,
            `    ${t('function', 'cout')} ${t('operator', '&lt;&lt;')} ${t('string', '"Hi "')} ${t('operator', '&lt;&lt;')} ${t('variable', 'n')};`,
            t('bracket', '}'),
        ].map((line, i) => `<span class="tp-ln${i === 3 ? ' tp-ln-active' : ''}"><b>${i + 1}</b>${line}</span>`).join('');
        const io = (dot, title, text, verdict) => `<span class="tp-island tp-io" style="--tp-dot: var(${dot})">`
            + `<span class="tp-io-head"><b></b>${title}${verdict ? '<span class="tp-ac">AC</span>' : ''}</span>`
            + `<span class="tp-io-text">${text}</span></span>`;
        // A picture, not UI: it stays in English like a screenshot would.
        return `
            <span class="${className} tp" aria-hidden="true" translate="no" style="${style}">
                ${this._renderWallpaper(p.colors)}
                <span class="tp-ui">
                    <span class="tp-head">
                        <span class="tp-island tp-nav"><span class="tp-logo">C++</span><span class="tp-btn tp-on">${ico('i-folder-simple-fill')}</span><span class="tp-btn">${ico('i-list')}</span></span>
                        <span class="tp-island tp-tabs"><span class="tp-tab">main.cpp${ico('i-x', 'tp-x')}</span>${ico('i-plus', 'tp-plus')}</span>
                        <span class="tp-island tp-actions"><span class="tp-btn tp-on">${ico('i-terminal-window-fill')}</span><span class="tp-run">${ico('i-play-fill')}${ico('i-caret-down', 'tp-run-caret')}</span><span class="tp-btn">${ico('i-gear-six-duo')}</span></span>
                        <span class="tp-island tp-win">${ico('i-minus')}${ico('i-square')}${ico('i-x')}</span>
                    </span>
                    <span class="tp-main">
                        <span class="tp-island tp-editor"><span class="tp-code">${lines}</span></span>
                        <span class="tp-side">
                            ${io('--tp-accent', 'Input', '5')}
                            ${io('--tp-warn', 'Output', 'Hi 5', true)}
                            ${io('--tp-ok', 'Expected', 'Hi 5')}
                        </span>
                    </span>
                    <span class="tp-island tp-status"><b></b>Ready<span class="tp-status-right">Ln 4, Col 21<span class="tp-chip">C++20</span></span></span>
                </span>
            </span>`;
    },

    /** Settings › Backup: this computer with the theme in use; the other one turns from another theme into it. */
    renderBackupScreens() {
        const active = App.settings.appearance.theme;
        const draw = (id, className) => this._renderPreview(this._previewColors(id), className);
        const other = ThemeManager.getEffectiveTheme(active)?.type === 'light' ? 'kawaii-dark' : 'kawaii-light';
        const [from, to] = document.querySelectorAll('#panel-backup .bk-screen');
        from.innerHTML = draw(active, 'bk-mine');
        to.querySelectorAll('.tp').forEach(el => el.remove());
        to.insertAdjacentHTML('afterbegin', draw(other, 'bk-other') + draw(active, 'bk-mine'));
    },

    /** The check shown next to the active theme's name. */
    _activeMark() {
        return '<span class="theme-active-mark" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M3.5 8.5l3 3 6-7"/></svg></span>';
    },

    /** A row of the theme's main colours: accent, then four syntax colours. */
    _renderSwatches(p) {
        if (!p) return '';
        const colors = [p.accent, p.syntax.keyword, p.syntax.string, p.syntax.function, p.syntax.type];
        return `<span class="theme-swatches" aria-hidden="true">${colors.map(color =>
            `<i style="background: ${color}"></i>`).join('')}</span>`;
    },

    /**
     * Select and apply theme
     */
    async _selectTheme(themeId, worn) {
        const appearance = App.settings.appearance;
        const previous = appearance.theme;
        if (!ThemeManager.themes.has(themeId) || (previous === themeId && ThemeManager.activeThemeId === themeId)) return;
        const version = ++this._selectionVersion;
        const [lastWorn, lastTried] = [this._worn, [...this._tried]];
        if (worn !== undefined) this._worn = worn;   // wear() and takeOff() say it; from elsewhere it is worked out below
        appearance.theme = themeId;
        applyTheme(themeId);
        this._syncSelection(themeId);
        try {
            const result = await saveSettings();
            if (result?.success === false) throw new Error(result.error || 'Could not save active theme settings.');
        } catch (error) {
            if (version === this._selectionVersion && appearance.theme === themeId && ThemeManager.themes.has(previous)) {
                this._worn = lastWorn;
                for (const [id, undo] of lastTried) this._tried.set(id, undo);
                appearance.theme = previous;
                applyTheme(previous);
                this._syncSelection(previous);
            }
            this._notify(error.message, 'error');
        }
    },

    _syncSelection(themeId) {
        const select = document.getElementById('set-theme');
        if (select && select.value !== themeId) select.value = themeId;
        if (themeId !== this._worn?.themeId) {   // chosen elsewhere: that one and the one before it are the person's
            this._tried.delete(this._worn?.themeId);
            this._tried.delete(themeId);
            this._worn = null;
        }
        const before = ThemeManager.themes.get(this._worn?.before);
        const back = document.getElementById('btn-theme-back');
        back.hidden = !before;
        if (before) {
            back.querySelector('span').textContent = before.name;
            back.title = I18n.t('Back to {0}', before.name);
            back.setAttribute('aria-label', back.title);
        }
        for (const card of document.querySelectorAll('.theme-carousel-card, .mp-card[data-theme-id]')) {
            const active = card.dataset.themeId === themeId;
            card.classList.toggle('active', active);
            if (card.matches('.mp-card')) {
                this._showAction(card, active ? 'on' : 'use');
            } else if (card.getAttribute('aria-pressed') !== String(active)) card.setAttribute('aria-pressed', String(active));
        }
        if (typeof ThemeStore !== 'undefined') ThemeStore.mark();
    },

    /** What the button of a marketplace card does now, and its words. */
    _showAction(card, does) {
        const button = card.querySelector('[data-does]');
        if (button.dataset.does !== does) {
            button.dataset.does = does;
            button.lastElementChild.textContent = { use: 'Use', on: 'In use', wait: 'Getting…', update: 'Update' }[does];
            button.setAttribute('aria-disabled', String(does === 'on' || does === 'wait'));
        }
        // Undo stands in the place of the check: the border says which one is on.
        const undo = card.querySelector('[data-action="undo"]');
        const hadFocus = [undo, button].includes(document.activeElement);
        undo.hidden = does !== 'on' || !ThemeManager.themes.has(this._worn?.before);
        button.hidden = !undo.hidden;
        if (hadFocus) (undo.hidden ? button : undo).focus({ preventScroll: true });
    },

    /** A theme was got only to try it: `undo` takes it away again when the person does not stay with it. */
    tried(themeId, undo) {
        this._tried.set(themeId, undo);
    },

    /** Take away what was tried and is not on. */
    async _tidyTried() {
        const gone = [...this._tried].filter(([id]) => id !== App.settings.appearance.theme);
        for (const [id, undo] of gone) {
            this._tried.delete(id);
            await undo();
        }
        if (gone.length) this.refreshCatalog();
    },

    /**
     * Put a theme on from the marketplace. Undo then leads back to the one that was on before the
     * first try, however many were tried since, also after a look at the window (SETTLED_MS).
     */
    async wear(themeId) {
        const now = App.settings.appearance.theme;
        const last = this._worn;
        if (now === themeId) return;
        const isSettled = last && last.visit !== this._visit && Date.now() - last.at > this.SETTLED_MS;
        if (!isSettled && last?.before === themeId) { await this.takeOff(); return; }
        await this._selectTheme(themeId, { themeId, before: last && !isSettled ? last.before : now, visit: this._visit, at: Date.now() });
        // It stays, and is the one to go back to; not when the new one could not be saved.
        if (isSettled && App.settings.appearance.theme !== now) this._tried.delete(last.themeId);
    },

    /** Undo: back to the theme before the first one that was tried. */
    async takeOff() {
        const worn = this._worn;
        if (!worn) return;
        await this._selectTheme(worn.before, null);
        if (App.settings.appearance.theme === worn.before) await this._tidyTried();
    },

    /**
     * Open marketplace popup
     */
    openMarketplace() {
        const popup = document.getElementById('marketplace-popup');
        if (!popup || this.isOpen()) return;
        this._returnFocus = document.activeElement;
        this._visit++;
        popup.style.display = 'flex';
        document.getElementById('settings-overlay')?.classList.add('behind');
        this.showPage(this._page);
        popup.querySelector('#marketplace-close')?.focus({ preventScroll: true });
    },

    /** Switch between the community's themes and the person's. Only the first page goes online. */
    async showPage(page) {
        const popup = document.getElementById('marketplace-popup');
        const body = popup.querySelector('.fullscreen-popup-body');
        if (page !== this._page) this._scroll[this._page] = body.scrollTop;
        this._page = page;
        for (const button of popup.querySelectorAll('[data-mp-page]')) button.setAttribute('aria-pressed', String(button.dataset.mpPage === page));
        for (const part of popup.querySelectorAll('[data-mp-for]')) part.hidden = part.dataset.mpFor !== page;
        if (page === 'mine') {
            this._renderMarketplaceContent();
            body.scrollTop = this._scroll.mine;
            return;
        }
        try {
            await loadScript('renderer/ui/theme-store.js');
            if (this._page !== page) return;
            await ThemeStore.open();
            if (this._page === page) body.scrollTop = this._scroll.community;
            await ThemeStore.refresh();
        } catch (error) { this._notify(error.message, 'error'); }
    },

    /** Leave for the Customizer with one of the themes. */
    edit(themeId) {
        this._tried.delete(themeId);
        this.closeMarketplace();
        ThemeCustomizer.open(themeId);
    },

    /** The dialog that packs a theme to share: a theme by its id, one that is being edited, or a choice of the person's own. */
    async shareTheme(theme) {
        const own = ThemeManager.getThemeList().filter(({ id, isBuiltin }) => !isBuiltin && !this.isCommunity(id));
        if (!theme && !own.length) {
            if (await this._confirm('Only a theme of your own can be shared, and you have none yet. Make one now?', 'Share a theme', 'Create New')) {
                this.closeMarketplace();
                ThemeCustomizer.open(null);
            }
            return;
        }
        try {
            await loadScript('renderer/ui/theme-share.js');
            this._say('');
            const { id } = own.find(({ id }) => id === App.settings.appearance.theme) || own.at(-1) || {};
            await ThemeShare.open(theme || id, theme ? [] : own);
        } catch (error) { this._notify(error.message, 'error'); }
    },

    /** The community page at the card of a theme that was just shared. */
    async showShared(id) {
        this.openMarketplace();
        await this.showPage('community');
        this.showOnly();
        await ThemeStore.reveal(id);
    },

    /**
     * Close marketplace popup
     */
    closeMarketplace() {
        const popup = document.getElementById('marketplace-popup');
        if (!popup || !this.isOpen()) return;
        this._scroll[this._page] = popup.querySelector('.fullscreen-popup-body').scrollTop;
        this._say('');
        popup.style.display = 'none';
        document.getElementById('settings-overlay')?.classList.remove('behind');
        if (typeof ThemeStore !== 'undefined') ThemeStore.close();
        if (this._returnFocus?.isConnected) this._returnFocus.focus({ preventScroll: true });
        this._returnFocus = null;
        this._tidyTried().catch(error => console.warn('[ThemeMarketplace]', error.message));
    },

    isOpen() {
        return document.getElementById('marketplace-popup')?.style.display === 'flex';
    },

    /** Escape clears a search first, then closes. */
    handleEscape() {
        const search = document.getElementById('mp-search');
        if (search.value && search.getClientRects().length) this.showOnly({ ...this._shown(), words: '' });
        else this.closeMarketplace();
    },

    _shown() {
        return { words: document.getElementById('mp-search').value, kind: this._kind, tag: this._tag };
    },

    /** Narrow both pages; without arguments, show everything again. */
    showOnly({ words = '', kind = '', tag = '' } = {}) {
        const search = document.getElementById('mp-search');
        if (search.value !== words) search.value = words;
        this._kind = kind;
        this._tag = tag;
        this._filter();
        document.querySelector('#marketplace-popup .fullscreen-popup-body').scrollTop = 0;
    },

    /** Hide the cards of the open page that do not fit. The tags on offer are those its themes have. */
    _filter() {
        const popup = document.getElementById('marketplace-popup');
        const page = popup.querySelector(`.fullscreen-popup-body > [data-mp-for="${this._page}"]`);
        popup.querySelector('.mp-filter').hidden = !page.querySelector('.mp-card');   // nothing came
        const cards = [...page.querySelectorAll('.mp-card[data-theme-id]')];
        const tagsOf = card => card.dataset.tags.split('|');
        const here = new Set(cards.flatMap(tagsOf));
        if (cards.length && !here.has(this._tag)) this._tag = '';
        const plain = text => text.normalize('NFD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd').toLowerCase();
        const words = plain(document.getElementById('mp-search').value).split(/\s+/).filter(Boolean);
        const fits = card => {
            if ((this._kind && card.dataset.type !== this._kind) || (this._tag && !tagsOf(card).includes(this._tag))) return false;
            if (!words.length) return true;
            // A tag, dark and light are found by the English name and by the translated one.
            const text = plain([card.querySelector('.mp-card-words').textContent, card.querySelector('.mp-card-picture').title,
                ...[...tagsOf(card), card.dataset.type === 'light' ? 'Light' : 'Dark'].flatMap(word => [word, I18n.t(word)])].join(' '));
            return words.every(word => text.includes(word));
        };
        for (const card of cards) card.hidden = !fits(card);
        document.getElementById('mp-nothing').hidden = !cards.length || cards.some(card => !card.hidden);

        for (const button of popup.querySelectorAll('[data-mp-type]')) button.setAttribute('aria-pressed', String(button.dataset.mpType === this._kind));
        const list = document.getElementById('mp-tags');
        if (!list.children.length) {
            list.innerHTML = Object.keys(ThemeTokens.tags).map(tag =>
                `<button type="button" data-tag="${tag}"><span>${tag}</span></button>`).join('');
        }
        for (const button of list.children) {
            const { tag } = button.dataset;
            button.hidden = !here.has(tag);
            button.setAttribute('aria-pressed', String(tag === this._tag));
        }
    },

    /**
     * Render marketplace content
     */
    _renderMarketplaceContent() {
        const container = document.getElementById('marketplace-themes-list');
        if (!container) return;

        const themes = this._getCatalog();
        if (this._marketplaceCatalog !== themes) {
            // The person's own come first, the newest at the front.
            const all = [...themes.filter(theme => !theme.isBuiltin).reverse(), ...themes.filter(theme => theme.isBuiltin)];
            container.innerHTML = `<div class="mp-grid">${all.map(theme => this._renderThemeCard(theme)).join('')}</div>`;
            this._marketplaceCatalog = themes;
        }
        this._filter();
        this._syncSelection(App.settings.appearance.theme);
    },

    /** A theme on this computer as a card. */
    _renderThemeCard(theme) {
        const { description, tags } = ThemeManager.themes.get(theme.id);
        const isOwn = !theme.isBuiltin && !this.isCommunity(theme.id);
        return this._card({
            themeId: theme.id,
            name: theme.name,
            author: theme.isBuiltin || theme.author === 'Unknown' ? '' : theme.author,
            about: description,
            type: theme.type,
            tags,
            canTag: isOwn,
            drawing: this._previewColors(theme.id),
            tools: [
                ['edit', 'paint-brush', 'Edit theme'],
                ['export', 'download-simple', 'Export theme'],
                ...(isOwn ? [['share', 'share-network', 'Share with the community']] : []),
                ...(theme.isBuiltin ? [] : [['delete', 'trash', 'Delete theme']]),
            ],
        });
    },

    /** The tags of a theme that the marketplace knows: a file from elsewhere may have others. */
    tagsOf({ tags }) {
        return (tags || []).filter(tag => Object.hasOwn(ThemeTokens.tags, tag));
    },

    /** Tags as small pills. A press on one shows the themes that have it (the bar above the cards does too). */
    tagPills(tags) {
        return tags.map(tag => `<button type="button" class="mp-tag" data-tag="${tag}" tabindex="-1">${tag}</button>`).join('');
    },

    /**
     * Fill `host` with every tag to pick from. Up to three can be on, as the gate has it (app/shared/theme-package.js).
     * @param {string[]} picked
     * @param {(picked: string[]) => void} changed called after each press
     */
    pickTags(host, picked, changed) {
        const all = Object.entries(ThemeTokens.tags);
        host.innerHTML = all.map(([tag, id]) =>
            `<button type="button" data-pick="${tag}"><svg class="ico" aria-hidden="true"><use href="#i-${id}-duo"/></svg><span>${tag}</span></button>`).join('');
        const draw = () => {
            for (const button of host.children) {
                const on = picked.includes(button.dataset.pick);
                button.setAttribute('aria-pressed', String(on));
                button.disabled = !on && picked.length >= 3;
            }
        };
        host.onclick = event => {
            const pressed = event.target.closest('[data-pick]')?.dataset.pick;
            if (!pressed) return;
            picked = all.map(([tag]) => tag).filter(tag => picked.includes(tag) !== (tag === pressed));
            draw();
            changed(picked);
        };
        draw();
    },

    async _editTags(themeId) {
        let tags = this.tagsOf(ThemeManager.themes.get(themeId)).slice(0, 3);
        const answer = await this._ask('Tags (up to 3)', body => {
            body.classList.add('mp-picks');
            this.pickTags(body, tags, picked => { tags = picked; });
            return () => tags;
        });
        if (!answer) return;
        try { await ThemeManager.setTags(themeId, answer); }
        catch (error) { this._notify(error.message, 'error'); }
        this.refreshCatalog();
        this.focusOn(themeId, 'tags');
    },

    /** A changed theme's card is drawn anew: give the focus to the button that had it on the old one. */
    focusOn(themeId, action) {
        document.querySelector(`#marketplace-themes-list [data-theme-id="${CSS.escape(themeId)}"] [data-action="${action}"]`)?.focus({ preventScroll: true });
    },

    /**
     * A card of the marketplace: the picture, the name and who made it, its tags, and one button that
     * puts the theme on, which a press on the picture does too. What else can be done with the theme
     * lies over the picture while the mouse or the keyboard is there.
     * @param {{themeId: string, name: string, author?: string, about?: string, type: string, tags?: string[], canTag?: boolean,
     *   drawing: object|null, tools: [action: string, icon: string, label: string][], badge?: string, attributes?: string}} theme
     */
    _card({ themeId, name, author, about, type, tags, canTag, drawing, tools, badge, attributes = '' }) {
        const icon = id => `<svg class="ico" aria-hidden="true"><use href="#i-${id}"/></svg>`;
        const known = this.tagsOf({ tags });
        return `
            <article class="mp-card" data-theme-id="${escHtml(themeId)}" data-type="${escHtml(type)}" data-tags="${known.join('|')}" aria-label="${escHtml(name)}" ${attributes}>
                <div class="mp-card-picture" data-action="use" translate="no" title="${escHtml(about || '')}">${this._renderPreview(drawing, 'mp-card-preview')}</div>
                <div class="mp-card-foot">
                    <div class="mp-card-words" translate="no">
                        <span class="mp-card-name">${escHtml(name)}</span>
                        ${author ? `<span class="mp-card-author">${icon('user')}<span>${escHtml(author)}</span></span>` : ''}
                    </div>
                    <button type="button" class="mp-button" data-action="undo" hidden>Undo</button>
                    <button type="button" class="mp-button" data-action="use" data-does="">${this._activeMark()}<span></span></button>
                </div>
                <div class="mp-card-tags">${this.tagPills(known)}${canTag
        ? `<button type="button" class="mp-tag" data-action="tags" title="Edit tags" aria-label="Edit tags">${icon('plus')}${known.length ? '' : '<span>Add tags</span>'}</button>` : ''}</div>
                ${badge ? `<span class="mp-badge">${badge}</span>` : ''}
                <div class="mp-card-tools">
                    ${tools.map(([action, id, label]) =>
                        `<button type="button" class="mp-tool" data-action="${action}" title="${label}" aria-label="${label}">${icon(id)}</button>`).join('')}
                </div>
            </article>`;
    },

    /**
     * Export theme to file
     */
    async _exportTheme(themeId) {
        let json;
        try { json = await ThemeManager.exportThemePortable(themeId); }
        catch (error) { this._notify('Export failed: ' + error.message, 'error'); return; }
        if (!json) return;

        const theme = ThemeManager.themes.get(themeId);
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${theme?.id || themeId}.json`;
        a.click();
        URL.revokeObjectURL(url);
    },

    /**
     * Delete custom theme
     */
    _deleteTheme(themeId) {
        if (ThemeManager.builtinThemeIds.includes(themeId)) {
            this._notify('Cannot delete built-in theme', 'warning');
            return;
        }

        const theme = ThemeManager.themes.get(themeId);
        if (!theme) {
            this._notify('Theme not found', 'warning');
            return;
        }

        this._confirm(`Delete theme "${theme.name || themeId}"?`, 'Delete theme', 'Delete', true).then(async (confirmed) => {
            if (!confirmed) return;

            const isCurrentTheme = App?.settings?.appearance?.theme === themeId;
            const result = await ThemeManager.deleteTheme(themeId);
            if (result.success) {
                this._tried.delete(themeId);
                if (this._worn?.before === themeId) {   // there is nothing to go back to: the one that is on stays
                    this._tried.delete(this._worn.themeId);
                    this._worn = null;
                }
                if (isCurrentTheme) {
                    const themes = ThemeManager.getThemeList();
                    if (themes.length > 0) {
                        const firstTheme = themes[0].id;
                        await this._selectTheme(firstTheme);
                    }
                }
                this.refreshCatalog();
            } else {
                this._notify(result.message || 'Failed to delete theme', 'error');
            }
        }).catch(error => this._notify('Delete failed: ' + error.message, 'error'));
    },

    /**
     * Import from file
     */
    _importFile() {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.json';
        input.onchange = (e) => {
            const file = e.target.files[0];
            if (!file) return;

            const reader = new FileReader();
            reader.onload = async (event) => {
                try {
                    const text = event.target.result;
                    let shared;
                    try { shared = await ThemeManager.readSharedFile(text); }
                    catch (error) { this._notify(error.message, 'error'); return; }
                    if (shared) shared.meta.id = ThemeCustomizer._newId(shared.meta.name);
                    const result = ThemeManager.importTheme(shared ? JSON.stringify(shared) : text);
                    if (result.success) {
                        await result.persistence;
                        this.refreshCatalog();
                        this.showOnly();   // it comes first, and no filter hides it
                        this._notify(`Imported: ${result.message}`, 'success');
                    } else {
                        this._notify(`Import failed: ${result.message}`, 'error');
                    }
                } catch (err) {
                    this._notify(`Import error: ${err.message}`, 'error');
                }
            };
            reader.readAsText(file);
        };
        input.click();
    },

    /**
     * Import from GitHub Gist
     */
    async _importGist() {
        const url = await this._promptText('Import from GitHub Gist', 'Enter GitHub Gist URL or ID:');
        if (!url) return;

        const match = url.match(/gist\.github\.com\/[\w-]+\/([\w]+)/) || url.match(/^([\w]+)$/);
        if (!match) {
            this._notify('Invalid Gist URL or ID', 'warning');
            return;
        }

        try {
            const response = await fetch(`https://api.github.com/gists/${match[1]}`);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);

            const gist = await response.json();
            for (const [filename, file] of Object.entries(gist.files)) {
                if (!filename.endsWith('.json')) continue;
                let content = file.content;
                // GitHub cuts content over 1 MB (an embedded background) and gives
                // the whole file at raw_url instead.
                if (file.truncated && /^https:\/\/gist\.githubusercontent\.com\//.test(file.raw_url || '')) {
                    if (file.size > 64 * 1024 * 1024) continue;
                    const raw = await fetch(file.raw_url);
                    if (!raw.ok) throw new Error(`HTTP ${raw.status}`);
                    content = await raw.text();
                }
                if (content) {
                    // What Share > Save as a file makes; the others are a plain theme.
                    const shared = await ThemeManager.readSharedFile(content);
                    if (shared) shared.meta.id = ThemeCustomizer._newId(shared.meta.name);
                    const result = ThemeManager.importTheme(shared ? JSON.stringify(shared) : content);
                    if (result.success) {
                        await result.persistence;
                        this.refreshCatalog();
                        this.showOnly();   // it comes first, and no filter hides it
                        this._notify(`Imported: ${result.message}`, 'success');
                        return;
                    }
                }
            }
            this._notify('No valid theme found in Gist', 'warning');
        } catch (err) {
            this._notify(`Gist import failed: ${err.message}`, 'error');
        }
    },

    async _confirm(message, title = 'Confirm', confirmText = 'OK', danger = false) {
        if (typeof window.showConfirmDialog === 'function') {
            return !!(await window.showConfirmDialog({
                title,
                message,
                confirmText,
                cancelText: 'Cancel',
                danger
            }));
        }
        return window.confirm(message);
    },

    _notify(message, type = 'info') {
        this._say(message, type);
        if (typeof log === 'function') {
            log(message, type === 'error' ? 'error' : type === 'warning' ? 'warning' : 'success');
            return;
        }
        console[type === 'error' ? 'error' : 'log']('[ThemeMarketplace]', message);
    },

    /**
     * A message at the foot of the marketplace, which covers the terminal that log() writes to.
     * @param {string} message '' takes away the one that is there
     * @param {string} [type] 'error', 'warning', 'success' or 'info'
     */
    _say(message, type) {
        const body = document.querySelector('#marketplace-popup .fullscreen-popup-container');
        if (!body || !this.isOpen()) return;
        clearTimeout(this._sayTimer);
        body.querySelector('.mp-message')?.remove();
        if (!message) return;
        const pill = document.createElement('p');
        pill.className = 'mp-message';
        pill.dataset.type = type;
        pill.setAttribute('role', type === 'error' ? 'alert' : 'status');
        pill.textContent = message;
        body.append(pill);
        this._sayTimer = setTimeout(() => pill.remove(), ['error', 'warning'].includes(type) ? 9000 : 4000);
    },

    /** Tab goes round inside a dialog. */
    keepTab(event, dialog) {
        if (event.key !== 'Tab') return;
        const items = [...dialog.querySelectorAll('button, input, select')]
            .filter(el => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length);
        const edge = event.shiftKey ? items[0] : items.at(-1);
        if (event.target !== edge && dialog.contains(event.target)) return;
        event.preventDefault();
        (event.shiftKey ? items.at(-1) : items[0]).focus();
    },

    /** Ask for a line of text; null when there is none. */
    _promptText(title, placeholder = '') {
        return this._ask(title, body => {
            body.innerHTML = `<input type="text" class="input-dialog-field" placeholder="${escHtml(placeholder)}">`;
            return () => body.firstElementChild.value.trim() || null;
        });
    },

    /**
     * A small dialog with Cancel and OK.
     * @param {(body: HTMLElement) => (() => any)} fill draws what is asked, and returns what reads the answer
     * @returns {Promise<any>} the answer, or null when it was called off
     */
    _ask(title, fill) {
        return new Promise((resolve) => {
            const overlay = document.createElement('div');
            overlay.className = 'note-dialog-overlay';
            overlay.innerHTML = `
                <div class="note-dialog input-dialog">
                    <div class="note-dialog-header">
                        <h3>${escHtml(title)}</h3>
                        <button class="note-dialog-close" title="Close">×</button>
                    </div>
                    <div class="note-dialog-body"></div>
                    <div class="note-dialog-footer">
                        <button class="note-dialog-btn note-dialog-cancel">Cancel</button>
                        <button class="note-dialog-btn note-dialog-save">OK</button>
                    </div>
                </div>
            `;

            const previousFocus = document.activeElement;
            document.body.appendChild(overlay);
            const body = overlay.querySelector('.note-dialog-body');
            const answer = fill(body);
            const close = (value = null) => {
                overlay.remove();
                if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
                resolve(value);
            };

            overlay.querySelector('.note-dialog-close').onclick = () => close(null);
            overlay.querySelector('.note-dialog-cancel').onclick = () => close(null);
            overlay.querySelector('.note-dialog-save').onclick = () => close(answer());
            overlay.onkeydown = (e) => {
                if (e.key === 'Escape') close(null);
                else if (e.key === 'Enter' && e.target.matches('input')) close(answer());
                else this.keepTab(e, overlay);
            };

            window.focus();
            body.querySelector('input, button:not(:disabled)').focus();
        });
    }
};

window.ThemeMarketplace = ThemeMarketplace;
