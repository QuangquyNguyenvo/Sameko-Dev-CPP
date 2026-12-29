// sameko.dev/theme-review: the maintainer looks through the published themes, those that came or changed
// last first, and takes down what does not belong there; what was taken down can be restored for 30 days. Themes of people who had one taken down wait here.
// Everything shown was written by strangers: texts go in with textContent, pictures as blobs.
// The key stays in this browser and is sent only to /api/themes (theme-server/api.mjs).
(() => {
    const KEY = 'sameko-review-key';
    const CAPTIONS = { preview: 'Its colors', appBackground: 'The background', editorBackground: 'Behind the code', thumb: 'On its card: has to show the same picture' };
    const REASONS = { 'no-key': 'This key is not the right one.', closed: 'This theme was decided already.', changed: 'A newer version came in meanwhile. Load the page again to see it.', taken: 'Somebody else\u2019s theme has this name. Refuse it and ask for another name.', 'name-used': 'Another theme has this name now. Take that one down first.', 'not-found': 'It is not there any more.', gone: 'Its pictures are gone.', 'not-set-up': 'The server is not set up yet.' };
    const NOT_SAID = 'Not said';
    const $ = id => document.getElementById(id);
    let hiding = 0;
    let loads = 0;    // the list that was asked for last
    let shown = [];   // addresses of the pictures on the page
    let page = 'published';
    let takenCount = 0;

    function make(tag, more = {}, ...children) {
        const node = Object.assign(document.createElement(tag), more);
        node.append(...children);
        return node;
    }

    function say(text, type = '') {
        $('say').textContent = text;
        $('say').dataset.type = type;
        clearTimeout(hiding);
        if (type !== 'error') hiding = setTimeout(() => say(''), 8000);
    }

    async function ask(path = '', body) {
        const response = await fetch('/api/themes/review' + path, {
            method: body ? 'POST' : 'GET',
            headers: { authorization: 'Bearer ' + localStorage.getItem(KEY), ...(body ? { 'content-type': 'application/json' } : {}) },
            body: body && JSON.stringify(body),
        });
        if (response.ok) return response;
        const { reason, status } = await response.json().catch(() => ({}));
        throw Object.assign(new Error((REASONS[reason] || 'Something went wrong.') + (status ? ` (${status})` : '')), { reason });
    }

    /** Resolves once the picture can be seen; a broken one rejects. */
    async function visible(picture, blob) {
        // decode() is content with half a picture; this is not. It does not read the SVG, which is our own.
        if (blob.type !== 'image/svg+xml' && picture.decode) (await createImageBitmap(blob)).close();
        if (picture.decode) return picture.decode();
        return new Promise((resolve, reject) => {
            picture.addEventListener('loadeddata', resolve, { once: true });
            picture.addEventListener('error', reject, { once: true });
        });
    }

    async function figure(kind, blob, video) {
        const src = URL.createObjectURL(blob);
        shown.push(src);
        const picture = video ? make('video', { src, muted: true, loop: true, autoplay: true, controls: true }) : make('img', { src, alt: '' });
        await visible(picture, blob).catch(() => { throw new Error(`“${CAPTIONS[kind]}” cannot be shown, so this theme cannot be approved.`); });
        return make('figure', {}, picture, make('figcaption', { textContent: CAPTIONS[kind] }));
    }

    function card(theme) {
        const facts = [['About', theme.description], ['Picture from', theme.source || (theme.files.length ? NOT_SAID : '')], ['Tags', theme.tags.join(', ')], ['Id', theme.themeId]];
        const preview = make('div');
        const side = make('div', { className: 'side' });
        const about = make('dl', {}, ...facts.filter(([, text]) => text).flatMap(([name, text]) => [make('dt', { textContent: name }), make('dd', { textContent: text, className: text === NOT_SAID ? 'missing' : '' })]));
        const main = make('div', {}, preview, about);
        const looks = make('div', { className: 'looks' }, main, side);
        const approve = make('button', { type: 'submit', className: 'main', textContent: 'Approve and publish', disabled: true });
        const refuse = make('button', { type: 'button', textContent: 'Refuse…' });
        const yes = make('form', { className: 'bar decide' }, approve, refuse);
        const why = make('input', { maxLength: 300, required: true, placeholder: 'Why not? The sender reads this' });
        why.setAttribute('aria-label', 'Reason for refusing');
        const sure = make('button', { type: 'submit', className: 'no', textContent: 'Refuse' });
        const back = make('button', { type: 'button', textContent: 'Back' });
        const no = make('form', { className: 'bar decide', hidden: true }, why, sure, back);
        const by = make('p', { className: 'by' }, 'by ', make('b', { textContent: theme.author }), ` · ${theme.type} · sent ${new Date(theme.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`);
        const node = make('section', { className: 'card' }, make('h2', { textContent: theme.name }), by, looks, yes, no);
        if (theme.isUpdate) node.prepend(make('p', { className: 'note', textContent: 'New version of a published theme' }));

        let isSeen = false;
        const lock = sending => {
            approve.disabled = sending || !isSeen;
            refuse.disabled = sure.disabled = back.disabled = sending;
        };
        const decide = async (body, done) => {
            lock(true);
            try {
                await ask('/' + theme.id, body);
                node.remove();
                count();
                say(done);
            } catch (error) {
                say(error.message, 'error');
                lock(false);
            }
        };
        const turn = refusing => {
            yes.hidden = refusing;
            no.hidden = !refusing;
            (refusing ? why : refuse).focus();
        };
        yes.addEventListener('submit', event => {
            event.preventDefault();
            decide({ approve: true }, `“${theme.name}” is published. The app shows it from now on.`);
        });
        no.addEventListener('submit', event => {
            event.preventDefault();
            why.value = why.value.trim();
            if (why.reportValidity()) decide({ refuse: why.value }, `“${theme.name}” was refused.`);
        });
        refuse.addEventListener('click', () => turn(true));
        back.addEventListener('click', () => turn(false));

        // Nothing is approved that was not on the screen: the button waits for every picture.
        Promise.all([
            figure('preview', new Blob([theme.preview], { type: 'image/svg+xml' })),
            ...theme.files.map(async ({ kind, video }) => [kind, await figure(kind, await (await ask(`/${theme.id}/${kind}`)).blob(), video)]),
        ]).then(([colors, ...figures]) => {
            preview.append(colors);
            for (const [kind, picture] of figures) {
                if (kind !== 'appBackground') { side.append(picture); continue; }
                main.prepend(picture);
                side.prepend(preview);
            }
            if (!side.childElementCount) { side.append(about); looks.classList.add('plain'); }
            isSeen = true;
            if (!refuse.disabled) approve.disabled = false;   // not while a refusal is on its way
        }, error => looks.after(make('p', { textContent: error.message })));
        return node;
    }

    /**
     * A theme that is published, or was and can come back: how it looks in the app, its pictures, and the way
     * to take it down or to restore it. After either the card stays, with the other button: a slip is undone there.
     */
    function publishedCard({ id, rev, changed, source, theme, images, taken = null }) {
        const drawing = drawThemeWindow(theme);
        const pictures = make('div', { className: 'pictures' });
        const isVideo = kind => !!theme.colors[kind]?.endsWith('.webm');
        const place = (kind, src) => {
            const still = more => make('img', { src, loading: 'lazy', ...more });
            // A little way into a video: many begin with a black frame.
            if (kind === 'appBackground') drawing.prepend(isVideo(kind) ? make('video', { className: 'tp-wall', src: src + '#t=1', muted: true, preload: 'metadata', tabIndex: -1 }) : still({ className: 'tp-wall', alt: '' }));
            pictures.append(isVideo(kind)
                ? make('video', { className: 'cover', src, title: CAPTIONS[kind], controls: true, muted: true, loop: true, preload: 'metadata' })
                : make('a', { href: src, target: '_blank', rel: 'noopener', title: CAPTIONS[kind] }, still({ className: 'cover', alt: CAPTIONS[kind] })));
        };
        // All of its pictures: the small one may show something else than the one behind the window.
        const kinds = ['appBackground', 'editorBackground', 'thumb'].filter(kind => images[kind]);
        if (taken) privatePictures(taken.id, kinds, place);
        else for (const kind of kinds) place(kind, `/api/themes/files/${images[kind].sha256}.${isVideo(kind) ? 'webm' : 'webp'}`);
        const bundled = /^assets\/backgrounds\/([\w-]+)\.\w+$/.exec(theme.colors.appBackground ?? '')?.[1];

        const start = make('button', { type: 'button', textContent: 'Take down…' });
        const why = make('input', { maxLength: 300, required: true, placeholder: 'Reason, for the sender' });
        why.setAttribute('aria-label', 'Reason for taking it down');
        const sure = make('button', { type: 'submit', className: 'no', textContent: 'Take down' });
        const back = make('button', { type: 'button', textContent: 'Back' });
        const no = make('form', { className: 'bar decide', hidden: true }, why, sure, back);
        const offer = make('div', { className: 'bar decide' }, start);
        const told = make('p', { className: 'more' });
        const restore = make('button', { type: 'button', className: 'main', textContent: 'Restore' });
        const undo = make('div', {}, told, make('div', { className: 'bar decide' }, restore));
        const more = [theme.description, source && `Picture from: ${source}`, bundled && `Background of the app: ${bundled}`].filter(Boolean).map(textContent => make('p', { className: 'more', textContent }));
        const node = make('section', { className: 'card' }, drawing, ...kinds.length ? [pictures] : [], make('h2', { textContent: theme.name }),
            make('p', { className: 'by' }, 'by ', make('b', { textContent: theme.author }), ` · ${new Date(changed).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`), ...more, offer, no, undo);

        const turn = asking => { offer.hidden = asking; no.hidden = !asking; (asking ? why : start).focus(); };
        /** @param {object|null} now what the server kept of it: {id, note, until}, without an id if it cannot come back; null when published */
        const show = now => {
            taken = now;
            node.classList.toggle('gone', !!now);
            no.hidden = true;
            offer.hidden = !!now;
            undo.hidden = !now;
            restore.hidden = !now?.id;
            if (now) told.textContent = `Taken down: ${now.note}. ` + (now.id ? `You can restore it until ${new Date(now.until).toLocaleDateString([], { dateStyle: 'medium' })}.` : 'It cannot be restored, its pictures are gone.');
        };
        const send = async (buttons, work, next, done) => {
            for (const button of buttons) button.disabled = true;
            try {
                show(next(await (await work()).json()));
                (taken ? restore : start).focus();
                takenCount += !taken ? -1 : taken.id ? 1 : 0;
                count();
                say(done);
            } catch (error) { say(error.message, 'error'); }
            for (const button of buttons) button.disabled = false;
        };
        start.addEventListener('click', () => turn(true));
        back.addEventListener('click', () => turn(false));
        no.addEventListener('submit', event => {
            event.preventDefault();
            why.value = why.value.trim();
            if (!why.reportValidity()) return;
            send([sure, back], () => ask('/published/' + id, { refuse: why.value, rev }), answer => ({ id: answer.taken, note: why.value, until: answer.until }), `“${theme.name}” was taken down.`);
        });
        restore.addEventListener('click', () => send([restore], () => ask('/taken/' + taken.id, {}), () => null, `“${theme.name}” is published again.`));
        show(taken);
        return node;
    }

    /** The pictures of a theme that was taken down: only this page gets them, one after another. */
    async function privatePictures(id, kinds, place) {
        const load = loads;
        for (const kind of kinds) {
            const blob = await ask(`/${id}/${kind}`).then(answer => answer.blob()).catch(() => null);
            if (load !== loads) return;
            if (!blob) continue;
            const src = URL.createObjectURL(blob);
            shown.push(src);
            place(kind, src);
        }
    }

    /** What every app reads, with what only the reviewer is told; the last change first. */
    async function readPublished(told) {
        const response = await fetch('/api/themes/index.json');
        if (!response.ok) throw new Error('Something went wrong.');
        const known = new Map(told.map(one => [one.id, one]));
        return (await response.json()).themes.map(theme => ({ changed: Date.parse(theme.added), ...theme, ...known.get(theme.id) })).sort((a, b) => b.changed - a.changed);
    }

    const PAGES = {
        published: { cards: '.card:not(.gone)', words: 'published', none: 'Nothing is published yet.' },
        waiting: { cards: '.card', words: 'waiting', none: 'Nothing is waiting.' },
        taken: { cards: '.card.gone', words: 'taken down', none: 'Nothing was taken down in the last 30 days.' },
    };

    /** How many are left, in the title; and that there are none. */
    function count() {
        const { cards, words, none } = PAGES[page];
        const left = $('list').querySelectorAll(cards).length;
        $('title').textContent = left ? `${left} ${left === 1 ? 'theme' : 'themes'} ${words}` : `Themes ${words}`;
        $('pages').querySelector('[data-page="taken"]').textContent = takenCount ? `Taken down (${takenCount})` : 'Taken down';
        // A card that says it was just taken down, or restored, stays for as long as the page is open.
        if (!$('list').querySelector('.card')) $('list').replaceChildren(make('p', { className: 'empty', textContent: none }));
    }

    async function open() {
        const load = ++loads;
        for (const src of shown) URL.revokeObjectURL(src);
        shown = [];
        $('list').replaceChildren();
        say('Loading…');
        try {
            const { themes, taken, published: told } = await (await ask()).json();
            const published = page === 'published' ? await readPublished(told) : taken;
            if (load !== loads) return;
            $('enter').hidden = true;
            $('top').hidden = $('pages').hidden = false;
            say('');
            $('pages').querySelector('[data-page="waiting"]').textContent = themes.length ? `Waiting (${themes.length})` : 'Waiting';
            takenCount = taken.length;
            $('list').className = page === 'waiting' ? page : 'published';
            $('list').replaceChildren(...page === 'waiting' ? themes.map(card) : published.map(publishedCard));
            count();
        } catch (error) {
            if (load !== loads) return;
            if (error.reason === 'no-key') leave();
            say(error.message, 'error');
        }
    }

    function leave() {
        loads++;
        localStorage.removeItem(KEY);
        $('list').replaceChildren();
        $('enter').hidden = false;
        $('top').hidden = $('pages').hidden = true;
        $('key').value = '';
        say('');
    }

    $('enter').addEventListener('submit', event => {
        event.preventDefault();
        localStorage.setItem(KEY, $('key').value.trim());
        open();
    });
    $('pages').addEventListener('click', event => {
        const next = event.target.closest('button')?.dataset.page;
        if (!next || next === page) return;
        page = next;
        for (const button of $('pages').children) button.setAttribute('aria-pressed', String(button.dataset.page === page));
        open();
    });
    $('again').addEventListener('click', open);
    $('leave').addEventListener('click', leave);
    $('say').addEventListener('click', () => say(''));
    if (localStorage.getItem(KEY)) open();
})();
