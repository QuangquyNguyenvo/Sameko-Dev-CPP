/**
 * Community themes: the first page of the Theme Marketplace, loaded when that is opened.
 *
 * The main process reads the list and passes on only what the gate recognises
 * (app/services/theme-store.js). This page draws the themes with the marketplace's own cards. One that
 * is put on is installed first, as an ordinary custom theme named community--<id>. Names, authors and
 * descriptions are strangers' text: they go through escHtml().
 */
const ThemeStore = (() => {
    /** userData/state/theme-store.json: { installed: { <id>: { rev, theme } }, author,
     *  sent: { <id of the person's theme>: { id, themeId, from, name, description, source } },
     *  told: [<bad news the person has read, keyOf()>] } */
    const STATE = 'theme-store';
    /** The list is read again when the page is opened after this long. */
    const FRESH_MS = 10 * 60 * 1000;

    let entries = [];           // the published themes, newest first
    let status = 'loading';     // loading | ready | offline | unreachable | newer
    let readAt = 0;
    let saved = null;
    let bound = false;
    let watcher = null;
    let wanted = '';            // the theme pressed last
    let mine = new Set();       // ids of the themes shared from this computer
    let refused = [];           // those of them that were taken down or refused
    let down = [];              // every theme that was taken down: { id, at }
    const busy = new Set();
    const pictures = new Map();   // id -> data: URL of the small picture

    const root = () => document.getElementById('theme-store');
    const isShown = () => ThemeMarketplace.isOpen() && !root().hidden;
    const icon = name => `<svg class="ico" aria-hidden="true"><use href="#i-${name}"/></svg>`;
    const themeIdOf = id => ThemeMarketplace.COMMUNITY_PREFIX + id;
    const installed = id => ThemeManager.themes.get(themeIdOf(id));
    const entryOf = id => entries.find(entry => entry.id === id);
    const isOutdated = id => installed(id) && saved.installed[id]?.rev !== entryOf(id)?.rev;

    // ---------------------------------------------------------------- what is kept
    async function kept() {
        if (!saved) {
            const data = await window.electronAPI.stateRead(STATE);
            saved ||= { author: typeof data?.author === 'string' ? data.author : '', installed: { ...data?.installed }, sent: { ...data?.sent }, told: [...data?.told || []] };
        }
        return saved;
    }

    const keep = () => window.electronAPI.stateWrite(STATE, saved);

    /** The name the person last shared a theme under. */
    async function author() {
        return (await kept()).author;
    }

    async function keepAuthor(name) {
        (await kept()).author = name;
        await keep();
    }

    /** How one of the person's themes was last shared, if it was; after author(). `from`: the name it had here then. */
    const sentOf = ({ id }) => (Object.hasOwn(saved.sent, id) ? saved.sent[id] : null);

    async function keepSent({ id, name }, last) {
        (await kept()).sent = Object.fromEntries([...Object.entries(saved.sent).filter(([other]) => other !== id), [id, { ...last, from: name }]].slice(-50));
        await keep();
    }

    /** Whether a value of the theme is no longer what was installed. */
    function isEdited(id) {
        const before = saved.installed[id]?.theme;
        const now = installed(id);
        if (!before) return true;   // brought in from a file: nothing to compare it with
        const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
        return before.name !== now.name || before.type !== now.type || !same(before.editor, now.editor)
            || Object.keys(before.colors).some(key => !same(before.colors[key], now.colors[key]));
    }

    // ---------------------------------------------------------------- the list
    /** Draw the page with what is known already. */
    async function open() {
        bind();
        await kept();
        render();
    }

    /** Read the list again if it is old. */
    async function refresh() {
        if (status !== 'ready' || Date.now() - readAt > FRESH_MS) await read();
    }

    /** The cards go with the window: their pictures are not kept in memory while nobody looks. */
    function close() {
        watcher?.disconnect();
        pictures.clear();
        root().replaceChildren();
    }

    async function read() {
        if (!entries.length && status !== 'loading') { status = 'loading'; render(); }
        const result = await window.electronAPI.themeStoreList();
        const before = JSON.stringify([status, entries.map(entry => [entry.id, entry.rev])]);
        if (result.themes) {
            down = result.down;
            entries = result.themes.sort((a, b) => b.added.localeCompare(a.added) || a.theme.name.localeCompare(b.theme.name));
            status = !result.offline ? 'ready' : entries.length ? 'offline' : 'unreachable';
            if (!result.offline) readAt = Date.now();
        } else {
            status = result.error === 'newer' ? 'newer' : 'unreachable';
            entries = [];
        }
        if (isShown() && before !== JSON.stringify([status, entries.map(entry => [entry.id, entry.rev])])) render();
        if (status !== 'ready') return;
        await readMine();
        if (!isShown()) return;
        mark();
        showNews();
    }

    /** Which of them are the person's own, and what became of the others. The list does not wait for it. */
    async function readMine() {
        const result = await window.electronAPI.themeStoreMine();
        if (!result.success) return;
        mine = new Set(result.ids);
        refused = result.down;
    }

    // ---------------------------------------------------------------- a theme the person shared or has was taken down
    /** With the time: a theme that was put back can be taken down once more. */
    const keyOf = ({ id, at }) => `${id}-${at}`;

    /** What the person has not read yet. Nobody hears of a theme they neither shared nor have. */
    function news() {
        const have = down.filter(({ id, at }) => installed(id) && !refused.some(one => one.at === at))   // their own is told once, with the reason
            .map(({ id, at }) => ({ id, at, name: installed(id).name }));
        return [...refused, ...have].filter(one => !saved.told.includes(keyOf(one)));
    }

    /** It stays until the person says they have read it. Only its sender is told why (`note`). */
    function newsBox({ id, at, state, name, note }) {
        const title = state === 'refused' ? '"{0}" was not taken into Community' : '"{0}" was taken down from Community';
        const more = note === undefined ? '<p>You can keep using it.</p>'
            : `<p translate="no">${escHtml(I18n.t('Reason: {0}', note))}</p><p>Your next themes appear once someone has looked at them.</p>`;
        return `<div class="store-news" role="status" data-news="${escHtml(keyOf({ id, at }))}">${icon('warning-circle-fill')}<div><p translate="no">${escHtml(I18n.t(title, name))}</p>`
            + `${more}</div><button type="button" class="mp-button" data-action="got-it">Got it</button></div>`;
    }

    function showNews() {
        root().querySelector('.store-news-list').innerHTML = news().map(newsBox).join('');
    }

    async function gotIt(box) {
        const list = box.parentElement;
        saved.told = [...saved.told, box.dataset.news].slice(-100);
        box.remove();
        (list.querySelector('button') || document.getElementById('btn-share-theme')).focus({ preventScroll: true });
        await keep();
    }

    // ---------------------------------------------------------------- drawing
    /** A picture, a line and at most one button, for when there is no list to show. */
    function message(iconName, text, button = '') {
        return `<div class="store-empty">${icon(iconName)}<p>${text}</p>${button}</div>`;
    }

    const RETRY = '<button type="button" class="mp-button" data-action="retry">Try again</button>';

    function content() {
        if (status === 'loading') return `<div class="mp-grid" aria-busy="true">${'<div class="mp-card store-blank"></div>'.repeat(8)}</div>`;
        if (status === 'newer') return message('cloud-slash-duo', 'Update Sameko Dev C++ to see the community themes.');
        if (status === 'unreachable') return message('cloud-slash-duo', 'Could not reach the community themes.', RETRY);
        if (!entries.length) return message('storefront-duo', 'No theme here yet. Share the first one!');
        const old = status === 'offline'
            ? `<div class="store-offline">${icon('cloud-slash-duo')}<p>No connection. These are the themes from last time.</p>${RETRY}</div>` : '';
        return `${old}<div class="mp-grid">${entries.map(card).join('')}</div>`;
    }

    /** The cards are drawn anew; the keyboard stays where it was. */
    function render() {
        const at = root().contains(document.activeElement) && document.activeElement;
        const place = at && [at.closest('[data-store-id]')?.dataset.storeId, at.dataset.action];
        root().innerHTML = `<div class="store-news-list">${news().map(newsBox).join('')}</div>${content()}`;
        ThemeMarketplace._filter();
        watchPictures();
        ThemeMarketplace._syncSelection(App.settings.appearance.theme);
        if (!place) return;
        const [id, action] = place;
        const same = id && root().querySelector(`[data-store-id="${CSS.escape(id)}"] button[data-action="${action}"]`);
        (same || root().querySelector('[data-action="retry"], .mp-card:not([hidden]) button[data-does]'))?.focus({ preventScroll: true });
    }

    function card({ id, theme, thumb }) {
        // The picture is drawn when the card comes into view; its name in the theme is no address.
        const drawing = ThemeMarketplace.drawingOf(thumb ? { ...theme, colors: { ...theme.colors, appBackground: '' } } : theme);
        return ThemeMarketplace._card({
            themeId: themeIdOf(id), name: theme.name, author: theme.author, about: theme.description, type: theme.type, tags: theme.tags, drawing,
            tools: [['report', 'flag', 'Report this theme'], ['edit', 'paint-brush', 'Edit theme'], ['take-back', 'trash', 'Remove from Community']],
            badge: 'Yours',
            attributes: `data-store-id="${escHtml(id)}"`,
        });
    }

    /** Which cards are the person's own, and those that say something else than Use or In use (ThemeMarketplace._syncSelection() calls this last). */
    function mark() {
        for (const node of root().querySelectorAll('[data-store-id]')) {
            const id = node.dataset.storeId;
            node.toggleAttribute('data-own', mine.has(id));
            if (busy.has(id)) ThemeMarketplace._showAction(node, 'wait');
            else if (isOutdated(id)) ThemeMarketplace._showAction(node, 'update');
        }
    }

    function watchPictures() {
        watcher?.disconnect();
        watcher = new IntersectionObserver(seen => {
            for (const { isIntersecting, target } of seen) {
                if (!isIntersecting) continue;
                watcher.unobserve(target);
                showPicture(target);
            }
        }, { root: root().closest('.fullscreen-popup-body'), rootMargin: '300px' });
        for (const node of root().querySelectorAll('[data-store-id]')) if (entryOf(node.dataset.storeId).thumb) watcher.observe(node);
    }

    async function showPicture(node) {
        const id = node.dataset.storeId;
        if (!pictures.has(id)) {
            const result = await window.electronAPI.themeStoreThumb(id);
            if (!result.success) return;   // the card stays with the theme's own colours behind the window
            pictures.set(id, result.url);
        }
        if (!node.isConnected || node.querySelector('.tp-wall')) return;
        const picture = document.createElement('img');
        picture.className = 'tp-wall';
        picture.alt = '';
        picture.src = pictures.get(id);
        node.querySelector('.tp').prepend(picture);
    }

    // ---------------------------------------------------------------- actions
    function bind() {
        if (bound) return;
        bound = true;
        root().addEventListener('click', event => {
            const id = event.target.closest('[data-store-id]')?.dataset.storeId;
            switch (event.target.closest('[data-action]')?.dataset.action) {
                case 'use': (isOutdated(id) ? get : use)(id); break;
                case 'undo': if (event.detail < 2) ThemeMarketplace.takeOff(); break;   // a double click on Use ends here
                case 'report': window.electronAPI.themeStoreVisit('report', id); break;
                case 'edit': edit(id); break;
                case 'take-back': takeBack(id); break;
                case 'retry': retry(event.target.closest('button')); break;
                case 'got-it': gotIt(event.target.closest('.store-news')); break;
            }
        });
    }

    async function retry(button) {
        if (button.getAttribute('aria-disabled') === 'true') return;
        const words = button.textContent;
        ThemeMarketplace._say('');
        button.setAttribute('aria-disabled', 'true');
        button.textContent = 'Getting…';
        await read();
        if (!button.isConnected) return;
        button.removeAttribute('aria-disabled');
        button.textContent = words;
    }

    /** Put a theme on, getting it first if it is not here. One that was only tried goes away again, unless it was changed. */
    async function use(id) {
        wanted = id;
        const themeId = themeIdOf(id);
        const before = App.settings.appearance.theme;
        const isNew = !installed(id);
        if (isNew && !await get(id)) return;
        if (isNew) ThemeMarketplace.tried(themeId, async () => { if (!isEdited(id)) await ThemeManager.deleteTheme(themeId); });
        if (wanted !== id || App.settings.appearance.theme !== before) return;   // another one was chosen meanwhile
        await ThemeMarketplace.wear(themeId);
    }

    /** Bring the card of a theme that was just shared into view. */
    async function reveal(id) {
        if (!entryOf(id)) await read();
        const node = root().querySelector(`[data-store-id="${CSS.escape(id)}"]`);
        if (!node) return;
        node.scrollIntoView({ block: 'center' });
        node.classList.add('mp-found');
        node.addEventListener('animationend', event => { if (event.target === node) node.classList.remove('mp-found'); });
        node.querySelector('.mp-button:not([hidden])').focus({ preventScroll: true });
    }

    /**
     * Take one of the person's own themes out of the community, or back while it waits.
     * @returns {Promise<boolean>} whether it is gone
     */
    async function takeBack(id, name = entryOf(id).theme.name) {
        if (!await ThemeMarketplace._confirm(`Remove "${name}" from Community? People who already have it keep it.`, 'Remove from Community', 'Remove', true)) return false;
        const { success: isGone } = await window.electronAPI.themeStoreTakeBack(id);
        await read();
        ThemeMarketplace._notify(isGone ? 'Removed from Community.' : 'Could not remove it. Check the connection and try again.', isGone ? 'success' : 'error');
        if (isGone && !document.activeElement?.closest('.ts-overlay')) document.getElementById('btn-share-theme').focus({ preventScroll: true });
        return isGone;
    }

    /**
     * Open one of the person's own themes in the Customizer, from where it can be shared again: the one it was
     * shared from, or if that is gone, a copy of the shared one among My themes.
     */
    async function edit(id) {
        if (busy.has(id)) return;
        const from = Object.keys(saved.sent).findLast(one => saved.sent[one].themeId === id && ThemeManager.themes.has(one));
        if (from) { ThemeMarketplace.edit(from); return; }
        const { theme } = entryOf(id);
        const copy = ThemeCustomizer._newId(theme.name);
        const isDone = await fetching(id, async result => {
            await add(copy, result.theme);
            await keepSent({ id: copy, name: theme.name }, { id: '', themeId: id, name: theme.name, description: theme.description, source: '' });
            ThemeMarketplace.refreshCatalog();
        });
        if (isDone && isShown()) ThemeMarketplace.edit(copy);
    }

    /**
     * Install a theme, or replace the installed one with its new version.
     * @returns {Promise<boolean>} whether that was done
     */
    async function get(id) {
        if (busy.has(id)) return false;
        if (installed(id) && isEdited(id)
            && !await ThemeMarketplace._confirm('You changed this theme. Updating it replaces your changes.', 'Update theme', 'Update')) return false;
        return fetching(id, result => install(id, result));
    }

    /**
     * Download a theme while its card says so, and hand it on.
     * @returns {Promise<boolean>} whether that worked; if not, the person was told
     */
    async function fetching(id, take) {
        busy.add(id);
        mark();
        ThemeMarketplace._say('');
        try {
            let result = await window.electronAPI.themeStoreInstall(id);
            if (!result.success) {
                // The list may be older than the store: a replaced picture is gone from there.
                await read();
                if (!entryOf(id)) throw new Error('This theme is no longer in the community.');
                result = await window.electronAPI.themeStoreInstall(id);
            }
            if (!result.success) throw new Error('Could not get the theme. Check the connection and try again.');
            await take(result);
            return true;
        } catch (error) {
            ThemeMarketplace._notify(error.message, 'error');
            return false;
        } finally {
            busy.delete(id);
            ThemeMarketplace._syncSelection(App.settings.appearance.theme);
        }
    }

    /** Add a downloaded theme to those on this computer. */
    async function add(themeId, { colors, editor, ...words }) {
        const added = ThemeManager.importTheme(JSON.stringify({ meta: { ...words, id: themeId }, colors, editor }));
        if (!added.success) throw new Error(added.message);
        await added.persistence;
    }

    async function install(id, { rev, theme }) {
        await add(themeIdOf(id), theme);
        // The record holds the values as the app keeps them, so that a later comparison sees only the person's changes.
        const now = installed(id);
        saved.installed[id] = { rev, theme: { name: now.name, type: now.type, colors: now.colors, editor: now.editor } };
        for (const other of Object.keys(saved.installed)) if (!installed(other)) delete saved.installed[other];
        await keep();
        ThemeMarketplace.refreshCatalog();
    }

    return { open, refresh, read, reveal, close, mark, author, keepAuthor, sentOf, keepSent, isOwn: id => mine.has(id), takeBack };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = ThemeStore;
else window.ThemeStore = ThemeStore;
