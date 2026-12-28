// sameko.dev/theme-review: the maintainer looks at the themes people sent in and decides about each.
// Everything shown was written by strangers: texts go in with textContent, pictures as blobs.
// The key stays in this browser and is sent only to /api/themes (theme-server/api.mjs).
(() => {
    const KEY = 'sameko-review-key';
    const CAPTIONS = { preview: 'Its colors', appBackground: 'The background', editorBackground: 'Behind the code', thumb: 'On its card: has to show the same picture' };
    const REASONS = { 'no-key': 'This key is not the right one.', closed: 'This theme was decided already, or is being published.', github: 'GitHub did not take it. Check GITHUB_TOKEN, then try again.', gone: 'Its pictures are gone.', 'not-set-up': 'The server is not set up yet.' };
    const NOT_SAID = 'Not said';
    const $ = id => document.getElementById(id);
    let hiding = 0;
    let loads = 0;    // the list that was asked for last
    let shown = [];   // addresses of the pictures on the page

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
        const facts = [['About', theme.description], ['Picture from', theme.source || (theme.files.length ? NOT_SAID : '')], ['Tags', theme.tags.join(', ')], ['Folder', theme.themeId]];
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
        if (theme.state === 'publishing') node.prepend(make('p', { className: 'note', textContent: 'Being published. If it is still here after ten minutes, approve it again.' }));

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
            decide({ approve: true }, `“${theme.name}” is being published. It shows up in the app in about ten minutes.`);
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

    /** How many are left, in the title; and that there are none. */
    function count() {
        const left = $('list').querySelectorAll('.card').length;
        $('title').textContent = left ? `${left} ${left === 1 ? 'theme' : 'themes'} waiting` : 'Themes waiting';
        if (!left) $('list').replaceChildren(make('p', { className: 'empty', textContent: 'Nothing is waiting.' }));
    }

    async function open() {
        const load = ++loads;
        for (const src of shown) URL.revokeObjectURL(src);
        shown = [];
        $('list').replaceChildren();
        say('Loading…');
        try {
            const { themes } = await (await ask()).json();
            if (load !== loads) return;
            $('enter').hidden = true;
            $('top').hidden = false;
            say('');
            $('list').replaceChildren(...themes.map(card));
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
        $('top').hidden = true;
        $('key').value = '';
        say('');
    }

    $('enter').addEventListener('submit', event => {
        event.preventDefault();
        localStorage.setItem(KEY, $('key').value.trim());
        open();
    });
    $('again').addEventListener('click', open);
    $('leave').addEventListener('click', leave);
    $('say').addEventListener('click', () => say(''));
    if (localStorage.getItem(KEY)) open();
})();
