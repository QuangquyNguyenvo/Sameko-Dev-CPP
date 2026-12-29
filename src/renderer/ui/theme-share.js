/**
 * "Share a theme": packs one of the person's themes and sends it to the server that takes them in
 * (theme-server/), or saves it as a file. Loaded on first use (ThemeMarketplace.shareTheme).
 *
 * Here the theme is only brought into the form the gate asks for: plain colours, whole numbers and
 * freshly encoded pictures, so nothing that was hidden in a picture file is passed on. A video or an
 * animated picture behind the app becomes a short silent video. Whether it may be shared is decided
 * in the main process (app/shared/theme-package.js), the same check that the server
 * and every app that installs it run again.
 */
const ThemeShare = (() => {
    const EDITOR_COLORS = [
        'background', 'foreground', 'lineHighlight', 'selection', 'cursor',
        'lineNumber', 'lineNumberActive', 'scrollbar', 'scrollbarHover', 'scrollbarActive',
    ];
    const SYNTAX = ['comment', 'keyword', 'string', 'escape', 'number', 'type', 'function', 'variable', 'operator', 'bracket'];
    /** Names of the pictures in the file, and what they are made to fit (the gate allows about twice this). */
    const PICTURES = {
        appBackground: { file: 'app.webp', side: 2560, bytes: 2 * 1024 * 1024 },
        editorBackground: { file: 'editor.webp', side: 2560, bytes: 1024 * 1024 },
    };
    const THUMB = { side: 640, bytes: 64 * 1024 };
    /** The same for a moving background, with the least time between two frames: 30 a second. */
    const VIDEO = { key: 'appBackground', file: 'app.webm', side: 1920, bytes: 7.5 * 1024 * 1024, ms: 20000, gap: 30, bitrate: 4e6 };
    const MAX = { name: 40, author: 30, description: 120 };

    let overlay = null;
    let theme = null;
    let isKept = false;   // it is one of the person's themes, not one that is being edited
    let tags = [];
    let author = '';      // as typed, or kept from the last time
    let savedFile = '';
    let isSent = false;   // exactly what stands there
    let isWaiting = false;   // an earlier version waits for somebody to look at it
    let sharedId = '';    // its id in the community, once it is there
    let busy = '';        // what is being done, in words
    let hint = '';        // what happens to the background of this theme
    let last = null;      // how it was shared before (ThemeStore.sentOf), if it was
    let standing = [''];  // what is said about it while nothing else is: the hint, or what became of it

    const $ = selector => overlay.querySelector(selector);
    const icon = name => `<svg class="ico" aria-hidden="true"><use href="#i-${name}"/></svg>`;

    // ---------------------------------------------------------------- the theme in plain values
    const PLAIN_COLOR = /^(?:#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(?:,\s*(?:0|1|0?\.\d{1,6})\s*)?\))$/i;

    /** Colours of any other kind (names, hsl()) as hex. What the browser cannot read stays, for the gate to name. */
    function color(value) {
        const text = String(value).trim();
        return PLAIN_COLOR.test(text) ? text : ThemeManager._monacoColor(text) || text;
    }

    /** "top" -> "center top", "33.3% 0" -> "33% 0%"; anything the gate does not take -> centred. */
    function position(value) {
        const words = String(value).toLowerCase().trim().split(/\s+/)
            .map(word => (/^\d+(\.\d+)?%?$/.test(word) ? Math.min(100, Math.round(parseFloat(word))) + '%' : word));
        if (/^(?:top|bottom)$/.test(words[0])) words.splice(0, words.length, words[1] || 'center', words[0]);
        const text = words.join(' ');
        return /^(?:left|center|right|\d+%)(?: (?:top|center|bottom|\d+%))?$/.test(text) ? text : 'center center';
    }

    function plainColors(source) {
        const colors = ThemeTokens.fillDefaults({ ...source });
        const out = {};
        if (colors.appOverlay) out.appOverlay = String(colors.appOverlay).trim();
        for (const [key, { type }] of Object.entries(ThemeTokens.definitions)) {
            const value = colors[key];
            if (value === undefined || value === null || value === '' || type === 'image') continue;
            if (type === 'color') out[key] = color(value);
            else if (type === 'position') out[key] = position(value);
            else if (type === 'raw') out[key] = String(value).trim();
            else out[key] = Math.max(0, Math.min(type === 'brightness' ? 200 : 100, Number(value) || 0));
        }
        return out;
    }

    function plainEditor(source, colors) {
        const editor = source || {};
        const out = { base: /^(?:vs|hc-light)$/.test(editor.base) ? 'vs' : 'vs-dark', inherit: editor.inherit !== false };
        const values = { ...editor, background: editor.background || colors.editorBg, foreground: editor.foreground || colors.textPrimary };
        for (const key of EDITOR_COLORS) if (values[key]) out[key] = color(values[key]);
        const pairs = (Array.isArray(editor.bracketPairs) ? editor.bracketPairs : []).filter(Boolean).slice(0, 6).map(color);
        if (pairs.length) out.bracketPairs = pairs;
        out.syntax = {};
        for (const key of SYNTAX) {
            const entry = editor.syntax?.[key];
            if (!entry?.color) continue;
            const fontStyle = ['italic', 'bold'].filter(word => String(entry.fontStyle || '').includes(word)).join(' ');
            out.syntax[key] = { color: ThemeManager._monacoColor(entry.color).slice(1) || String(entry.color), ...(fontStyle ? { fontStyle } : {}) };
        }
        return out;
    }

    // ---------------------------------------------------------------- pictures
    /** The address in a background value, or '' for none. */
    function address(value) {
        const text = typeof value === 'string' ? value.trim() : '';
        const inner = /^url\(\s*(['"]?)(.*?)\1\s*\)$/i.exec(text);
        const url = inner ? inner[2] : text;
        return url === 'none' ? '' : url;
    }

    const isBundled = url => url.startsWith('assets/backgrounds/');

    function load(url, second = 1) {
        return new Promise((resolve, reject) => {
            const video = ThemeTokens.isVideoBackground(url);
            const node = document.createElement(video ? 'video' : 'img');
            if (video) node.muted = true;
            node.addEventListener(video ? 'loadeddata' : 'load', () => resolve(node), { once: true });
            node.addEventListener('error', () => reject(new Error('The background picture could not be read.')), { once: true });
            // A little way into a video: many loops fade in from black.
            node.src = localUrl(url) + (video && second && !url.startsWith('data:') ? '#t=' + second : '');
        });
    }

    /** Draw the picture anew as a WebP that fits. What is see-through in it gets the theme's own colour. */
    async function encode(source, { side, bytes }, backdrop) {
        const width = source.videoWidth || source.naturalWidth || 1920;
        const height = source.videoHeight || source.naturalHeight || 1080;
        for (let scale = Math.min(1, side / Math.max(width, height)); ; scale *= 0.75) {
            const canvas = new OffscreenCanvas(Math.max(16, Math.round(width * scale)), Math.max(16, Math.round(height * scale)));
            const context = canvas.getContext('2d', { alpha: false });
            context.imageSmoothingQuality = 'high';
            context.fillStyle = backdrop;
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.drawImage(source, 0, 0, canvas.width, canvas.height);
            for (const quality of [0.88, 0.8, 0.7, 0.6, 0.5]) {
                const blob = await canvas.convertToBlob({ type: 'image/webp', quality });
                if (blob.size <= bytes) return new Uint8Array(await blob.arrayBuffer());
            }
        }
    }

    /** Hand every frame of a video, as it plays, to `take(picture, ms)`. A promise from that holds the video. */
    async function playVideo(url, take, isWanted) {
        const node = await load(url, 0);
        const total = Math.min(VIDEO.ms, Number.isFinite(node.duration) ? Math.round(node.duration * 1000) : VIDEO.ms);
        const follow = () => (document.hidden ? node.pause() : node.play().catch(() => { }));   // no frames come to a hidden window
        document.addEventListener('visibilitychange', follow);
        try {
            await new Promise((resolve, reject) => {
                const next = async (_, { mediaTime }) => {
                    try {
                        if (!isWanted() || mediaTime * 1000 >= total) { resolve(); return; }
                        const wait = take(node, mediaTime * 1000, total);
                        node.requestVideoFrameCallback(next);
                        if (wait) { node.pause(); await wait; if (!document.hidden) await node.play(); }
                    } catch (error) { reject(error); }
                };
                node.addEventListener('ended', resolve, { once: true });
                node.addEventListener('error', () => reject(new Error('The background picture could not be read.')), { once: true });
                node.requestVideoFrameCallback(next);
                node.play().catch(reject);
            });
        } finally {
            document.removeEventListener('visibilitychange', follow);
            node.removeAttribute('src');
            node.load();
        }
        return total;
    }

    const STARTS = [['image/gif', /^GIF8/], ['image/webp', /^RIFF....WEBP/s], ['image/png', /^\x89PNG/], ['image/avif', /^....ftypavis/s]];

    /** A decoder for a picture that moves, or null for one that does not. */
    async function openAnimation(url) {
        const data = url.startsWith('data:') ? Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), letter => letter.charCodeAt(0))
            : new Uint8Array(await (await fetch(localUrl(url))).arrayBuffer());
        const start = String.fromCharCode(...data.subarray(0, 12));
        const type = STARTS.find(([, looks]) => looks.test(start))?.[0];
        if (!type || !await ImageDecoder.isTypeSupported(type)) return null;
        const decoder = new ImageDecoder({ data, type });
        await decoder.tracks.ready;
        await decoder.completed;   // only then all frames are counted
        if (decoder.tracks.selectedTrack?.animated && decoder.tracks.selectedTrack.frameCount > 1) return decoder;
        decoder.close();
        return null;
    }

    async function playAnimation(decoder, take, isWanted) {
        const { frameCount } = decoder.tracks.selectedTrack;
        let time = 0;
        for (let frameIndex = 0; frameIndex < frameCount && time < VIDEO.ms && isWanted(); frameIndex++) {
            const { image } = await decoder.decode({ frameIndex });
            const wait = take(image, time, frameIndex ? Math.min(VIDEO.ms, time / frameIndex * frameCount) : VIDEO.ms);
            time += (image.duration || 100000) / 1000;
            image.close();
            await wait;
        }
        return Math.min(VIDEO.ms, Math.round(time));
    }

    /**
     * Encode a moving background anew as VP9 frames, for the gate's writeVideo().
     * @param {(take: Function) => Promise<number>} play gives the frames, then how long it lasts
     * @returns {Promise<object|null>} null when it has one frame only, or the dialog was closed
     */
    async function encodeVideo(play, { width, height, seconds }, backdrop, isWanted) {
        // With some room, so that a video that plays for 20 seconds rarely has to play twice.
        let bitrate = Math.min(VIDEO.bitrate, 0.75 * VIDEO.bytes * 8 / Math.min(seconds || 1, VIDEO.ms / 1000));
        let scale = Math.min(1, VIDEO.side / Math.max(width, height));
        for (let tries = 0; tries < 4; tries++) {
            const even = side => Math.max(16, Math.round(side * scale / 2) * 2);
            const canvas = new OffscreenCanvas(even(width), even(height));
            const context = canvas.getContext('2d', { alpha: false });
            context.imageSmoothingQuality = 'high';
            const frames = [];
            let failure = null;
            const encoder = new VideoEncoder({
                output: chunk => {
                    const data = new Uint8Array(chunk.byteLength);
                    chunk.copyTo(data);
                    frames.push({ time: chunk.timestamp / 1000, data });
                },
                error: error => { failure = error; },
            });
            encoder.configure({ codec: 'vp09.00.50.08', width: canvas.width, height: canvas.height, bitrate, framerate: 30, hardwareAcceleration: 'prefer-software' });
            let first = null;
            let last = -Infinity;
            const duration = await play((picture, time, total) => {
                if (failure) throw failure;
                first ??= time;
                const at = Math.round(time - first);
                if (at - last < VIDEO.gap) return null;
                context.fillStyle = backdrop;
                context.fillRect(0, 0, canvas.width, canvas.height);
                context.drawImage(picture, 0, 0, canvas.width, canvas.height);
                const frame = new VideoFrame(canvas, { timestamp: at * 1000 });
                encoder.encode(frame, { keyFrame: last < 0 });
                frame.close();
                last = at;
                busy = I18n.t('Packing… {0}%', Math.min(99, Math.round(at / total * 100)));
                if (overlay) steps();
                return encoder.encodeQueueSize < 8 ? null : new Promise(resolve => {
                    const check = () => { if (failure || encoder.encodeQueueSize < 3) { encoder.removeEventListener('dequeue', check); resolve(); } };
                    encoder.addEventListener('dequeue', check);
                });
            });
            if (!isWanted()) { encoder.close(); return null; }
            await encoder.flush();
            encoder.close();
            if (frames.length < 2) return null;
            const bytes = frames.reduce((sum, { data }) => sum + data.length + 9, 0);
            if (bytes <= VIDEO.bytes) return { width: canvas.width, height: canvas.height, duration: Math.max(last + 1, duration), frames };
            bitrate *= 0.8 * VIDEO.bytes / bytes;
            scale *= 0.8;
        }
        throw new Error('The video is too large to share. Pick a shorter one.');
    }

    /** The background of the app as a video, or null when it does not move. */
    async function takeVideo(url, picture, backdrop, isWanted) {
        if (ThemeTokens.isVideoBackground(url)) {
            const size = { width: picture.videoWidth, height: picture.videoHeight, seconds: picture.duration };
            return encodeVideo(take => playVideo(url, take, isWanted), size, backdrop, isWanted);
        }
        const decoder = await openAnimation(url);
        if (!decoder) return null;
        try {
            const size = { width: picture.naturalWidth, height: picture.naturalHeight };
            return await encodeVideo(take => playAnimation(decoder, take, isWanted), size, backdrop, isWanted);
        } finally { decoder.close(); }
    }

    /** The theme's own pictures, freshly encoded, and in `colors` the names they are filed under. */
    async function takePictures(source, colors, isWanted) {
        const images = {};
        for (const [key, limit] of Object.entries(PICTURES)) {
            const url = address(source[key]);
            colors[key] = isBundled(url) ? url : url && limit.file;
            if (!url || isBundled(url)) continue;
            // Another site's picture cannot be read from here, and its address must not go to strangers.
            if (/^(?:https?:)?\/\//i.test(url)) throw new Error('The background is a picture on a website. Save it on this computer, choose that file, then share.');
            const picture = await load(url);
            const backdrop = colors.bgOceanDark || colors.editorBg || '#000000';
            const video = key === VIDEO.key && await takeVideo(url, picture, backdrop, isWanted);
            if (video) colors[key] = VIDEO.file;
            images[key] = video || await encode(picture, limit, backdrop);
            if (key === 'appBackground') images.thumb = await encode(picture, THUMB, backdrop);
        }
        return images;
    }

    // ---------------------------------------------------------------- the dialog
    const tidy = text => text.normalize('NFC').replace(/\s+/g, ' ').trim();
    const cut = (text, key) => [...tidy(String(text || ''))].slice(0, MAX[key]).join('');

    /** The gate's words (theme-package.js) in the person's, with the field they are about. */
    function explain(problem) {
        const field = /^(name|author|description|tags) /.exec(problem)?.[1];
        if (/^name is missing/.test(problem)) return ['Give the theme a name.', field];
        if (/^author is missing/.test(problem)) return ['Write who made the theme.', field];
        const sign = field && /not allowed: (.+)$/u.exec(problem)?.[1];
        if (sign) return [I18n.t('“{0}” cannot be used here.', sign), field];
        if (/^tags is missing/.test(problem)) return ['Pick at least one tag.', field];
        if (field && /has a link/.test(problem)) return ['A link cannot be shared.', field];
        if (field && /too long/.test(problem)) return ['This is too long.', field];
        if (field) return ['Use only letters, numbers, emoji and common punctuation.', field];
        if (/too hard to read/.test(problem)) {
            if (problem.startsWith('editor.')) return ['The code is too hard to read on its background.'];
            if (problem.startsWith('colors.btnPrimaryText')) return ['The text on the main buttons is too hard to read.'];
            return [problem.startsWith('colors.textSecondary') ? 'The secondary text is too hard to read on its background.'
                : 'The main text is too hard to read on its background.'];
        }
        return [I18n.t('This theme has a value that cannot be shared: {0}', problem)];
    }

    const NOTE_ICONS = { info: 'info-duo', error: 'warning-circle-fill', warning: 'warning-circle-fill', done: 'check-circle' };

    /** @param {string[]} fields those it is about; the first one gets the focus */
    function say(text, kind = 'info', fields = []) {
        const line = $('.ts-message');
        line.textContent = text;
        line.dataset.type = kind;
        $('.ts-note').hidden = !text;
        $('.ts-end').dataset.kind = text ? kind : '';
        $('.ts-remove').hidden = !isWaiting || text !== standing[0];   // it belongs to the words about the one that waits
        $('.ts-note use').setAttribute('href', '#i-' + (NOTE_ICONS[kind] || NOTE_ICONS.info));
        for (const input of overlay.querySelectorAll('[data-field]')) {
            input.setAttribute('aria-invalid', String(fields.includes(input.dataset.field)));
        }
        $('.ts-tags').dataset.wrong = String(fields.includes('tags'));
        if (fields.length) $(fields[0] === 'tags' ? '.mp-picks > button' : `[data-field="${fields[0]}"]`).focus();
    }

    /** Draw the theme as it will look in the community. */
    function draw() {
        $('.ts-picture').innerHTML = ThemeMarketplace._renderPreview(ThemeMarketplace.drawingOf(theme), 'mp-card-preview');
        const own = Object.keys(PICTURES).map(key => address(theme.colors[key])).filter(url => url && !isBundled(url));
        $('[data-field="source"]').closest('.ts-field').hidden = !own.length;
        hint = own.some(url => ThemeTokens.isVideoBackground(url)) ? 'The first 20 seconds of the video are shared, without sound.' : '';
        standing = [hint];
        say(hint);
    }

    const WORDS = {
        waiting: () => 'You sent this theme. Someone will look at it soon.',
        published: () => 'This theme is in Community. Share it again to update it, also under a new name.',
        refused: note => I18n.t('This theme was not taken: {0}', note),
        'taken-down': note => I18n.t('This theme was taken down: {0}', note),
    };
    const FOOT = {
        open: 'Everyone sees it right away, and you can remove it at any time. Share only pictures you may use.',
        watched: 'Someone looks at it before it appears. Share only pictures you may use.',
    };

    /** The words about a theme that was sent, and their kind. */
    const standingOf = (state, note) => [[WORDS[state](note), hint].filter(Boolean).map(text => I18n.t(text)).join(' '),
        ['refused', 'taken-down'].includes(state) ? 'warning' : 'info'];

    /** What became of this theme, if it was sent before. */
    async function recall() {
        const asked = theme;
        // One that was fetched back to be edited (ThemeStore) was sent as another theme of this computer.
        const result = last && (last.id || !ThemeStore.isOwn(last.themeId) ? await window.electronAPI.themeStoreSent(last.id) : { success: true, state: 'published' });
        if (overlay && theme === asked && !busy && !isSent && result?.success && Object.hasOwn(WORDS, result.state)) {
            isWaiting = result.state === 'waiting';
            if (result.state !== 'published') $('.ts-foot').textContent = FOOT.watched;
            standing = standingOf(result.state, result.note);
            say(...standing);
        }
    }

    /** Typing makes what was sent or saved an old one. */
    function changed() {
        savedFile = '';
        isSent = false;
        sharedId = '';
        $('.ts-name').textContent = $('[data-field="name"]').value;
        $('.ts-author').textContent = $('[data-field="author"]').value;
        $('.mp-card-tags').innerHTML = ThemeMarketplace.tagPills(tags);
        steps();
    }

    function steps() {
        const share = $('.ts-send');
        const file = $('.ts-file');
        share.innerHTML = `${icon(sharedId ? 'storefront-duo' : isSent ? 'check' : 'paper-plane-right-fill')}<span></span>`;
        share.lastChild.textContent = busy || (sharedId ? 'See it' : isSent ? 'Done' : 'Share');
        file.innerHTML = `${icon(savedFile ? 'check' : 'floppy-disk-duo')}<span>${savedFile ? 'Show the file' : 'Save as a file'}</span>`;
        share.dataset.done = String(isSent);
        // disabled would drop the focus out of the dialog
        share.setAttribute('aria-disabled', String(!!busy));
        file.setAttribute('aria-disabled', String(!!busy));
        for (const part of ['.ts-fields', '.ts-tags']) $(part).inert = !!busy;   // what is being packed is what stands there
    }

    /** Why the server did not take it (theme-server/api.mjs), with the field it is about. */
    const REFUSALS = {
        taken: ['This name is already taken in Community. Pick another one.', 'name'],
        'too-many': ['You shared a lot today. Try again tomorrow.'],
        full: ['Community cannot take more themes right now. Try again tomorrow.'],
        offline: ['Could not reach the server. Try again later, or save it as a file.'],
    };

    /**
     * Pack the theme and deliver it.
     * @param {(theme: object, images: object) => Promise<object>} deliver
     * @param {() => boolean} isWanted false once the dialog was closed
     * @returns {Promise<{result?: object, words?: string, fields?: string[]}>} what came of it, or what is
     *   wrong, or neither when the person changed their mind
     */
    async function pack(deliver, isWanted) {
        const text = Object.fromEntries(Object.keys(MAX).map(key => [key, tidy($(`[data-field="${key}"]`).value)]));
        const source = tidy($('[data-field="source"]').value);   // the dialog may be gone when the answer comes
        const [packed, chosen, isOwn] = [theme, tags, isKept];   // another theme may stand there by then
        // Before the pictures are made, which can take a while.
        const missing = ['name', 'author'].filter(key => !text[key]).concat(tags.length ? [] : 'tags');
        if (missing.length) return { words: missing.length > 1 ? 'Fill in the marked fields first.' : explain(`${missing[0]} is missing`)[0], fields: missing };
        const type = theme.type === 'light' ? 'light' : 'dark';
        const colors = plainColors(theme.colors);
        const editor = plainEditor(theme.editor, colors);
        const images = await takePictures(theme.colors, colors, isWanted);
        if (!isWanted()) return {};
        const result = await deliver({ ...text, type, tags: chosen, colors, editor }, images);
        if (!result.success) {
            const [words, field] = result.problems.length ? explain(result.problems[0]) : REFUSALS[result.reason] || ['Could not share the theme.'];
            return { words, fields: field ? [field] : [] };
        }
        if (result.id && packed.id && !ThemeManager.builtinThemeIds.includes(packed.id)) {
            const sent = { id: result.id, themeId: result.themeId, name: text.name, description: text.description, source };
            if (theme === packed) last = sent;
            await ThemeStore.keepSent(packed, sent);
        }
        if (result.path || result.id) {
            await ThemeStore.keepAuthor(text.author);
            if (isOwn && String(chosen) !== String(packed.tags)) {
                await ThemeManager.setTags(packed.id, chosen);
                ThemeMarketplace.refreshCatalog();
            }
        }
        return { result };
    }

    /** Run pack() with the dialog showing it. What came of it, with `isGone` when the dialog was closed meanwhile. */
    async function run(deliver) {
        if (busy) return {};
        const dialog = overlay;
        busy = 'Packing…';
        say(hint);
        steps();
        const { result = {}, words, fields } = await pack(deliver, () => overlay === dialog).catch(error => ({ words: error.message }));
        busy = '';
        if (overlay) steps();
        if (overlay !== dialog) return { ...result, words, isGone: true };   // perhaps opened again on another theme
        if (words) say(words, 'error', fields);
        return result;
    }

    async function save() {
        const { path, isGone } = await run((packed, images) => window.electronAPI.themePackageSave(packed, images));
        if (!path || isGone) return;
        savedFile = path;
        steps();
    }

    const SENT = {
        out: 'Thank you! Your theme is in Community now.',
        waiting: 'Thank you! It appears in Community once someone has looked at it.',
    };

    /** Take back the version that waits. */
    async function takeBack() {
        const asked = theme;
        if (!await ThemeStore.takeBack(last.themeId, last.name) || !overlay || theme !== asked) return;
        isWaiting = false;
        standing = [hint];
        say('Removed from Community.', 'done');
        $('.ts-send').focus();
    }

    async function send() {
        if (busy) return;
        if (isSent) {
            const id = sharedId;
            close();
            if (id) await ThemeMarketplace.showShared(id);
            return;
        }
        let isOnItsWay = false;
        const { id, themeId, state, words, isGone } = await run((packed, images) => {
            busy = 'Sending…';
            isOnItsWay = true;
            steps();
            return window.electronAPI.themeStoreSend(packed, images, $('[data-field="source"]').value, last?.themeId);
        });
        const isOut = state === 'published';
        if (isGone) {   // closing the dialog does not call it back, so the person is told
            if (id) ThemeMarketplace._notify(isOut ? SENT.out : SENT.waiting, 'success');
            else if (isOnItsWay && words) ThemeMarketplace._notify(words, 'error');
            if (isOut) await ThemeStore.read();
            return;
        }
        if (!id) return;
        isWaiting = !isOut;
        isSent = true;
        sharedId = isOut ? themeId : '';
        standing = isOut ? [hint] : standingOf('waiting');
        if (isWaiting) $('.ts-foot').textContent = FOOT.watched;
        steps();
        say(isOut ? SENT.out : SENT.waiting, 'done');
        if (isOut) await ThemeStore.read();
    }

    function close() {
        const back = overlay?.returnFocus;
        document.removeEventListener('keydown', onKey, true);
        overlay?.remove();
        overlay = null;
        if (back?.isConnected) back.focus({ preventScroll: true });
        else if (isKept) ThemeMarketplace.focusOn(theme.id, 'share');
    }

    function onKey(event) {
        if (document.querySelector('#confirm-dialog.active')) return;   // it lies over this one
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close();
        } else ThemeMarketplace.keepTab(event, overlay);
    }

    const field = (key, label, hint = '') => `
        <label class="ts-field${hint === 'Optional' ? ' ts-optional ts-wide' : ''}"><span>${label}</span>
            <input type="text" data-field="${key}" maxlength="${MAX[key] || 200}" placeholder="${hint}" autocomplete="off" spellcheck="false"></label>`;

    function show(next) {
        theme = next;
        last = ThemeStore.sentOf(theme);
        isWaiting = false;
        // A draft of a theme of the app still has that one's name.
        const isTheirs = ThemeManager.builtinThemeIds.some(id => ThemeManager.themes.get(id)?.name === theme.name);
        $('[data-field="name"]').value = last?.from === theme.name ? last.name : (isTheirs ? '' : cut(theme.name, 'name'));
        $('[data-field="author"]').value = author || cut(theme.author === 'Unknown' ? '' : theme.author, 'author');
        $('[data-field="description"]').value = last ? last.description : cut(theme.description, 'description');
        tags = ThemeMarketplace.tagsOf(theme).slice(0, 3);
        ThemeMarketplace.pickTags($('.mp-picks'), tags, picked => { tags = picked; changed(); say(...standing); });
        $('[data-field="source"]').value = last?.source || '';
        $('.ts-foot').textContent = FOOT.open;
        changed();
        draw();
        recall().catch(() => { });   // only a kindness: without a connection it says nothing
    }

    /**
     * @param {string|object} which the id of a theme, or one that is being edited
     * @param {{id: string, name: string}[]} choices themes the person can pick from, if they have not chosen one
     */
    async function open(which, choices = []) {
        await loadScript('renderer/ui/theme-store.js');   // keeps the author's name
        author = await ThemeStore.author();
        if (overlay) return;
        overlay = document.createElement('div');
        overlay.className = 'note-dialog-overlay ts-overlay';
        overlay.returnFocus = document.activeElement;
        overlay.innerHTML = `
            <div class="note-dialog ts-dialog" role="dialog" aria-modal="true" aria-labelledby="ts-title">
                <div class="note-dialog-header">
                    <h3 id="ts-title">Share a theme</h3>
                    <button type="button" class="note-dialog-close" title="Close" aria-label="Close">×</button>
                </div>
                <div class="note-dialog-body">
                    <div class="ts-card" aria-hidden="true">
                        <div class="ts-picture"></div>
                        <div class="mp-card-words" translate="no">
                            <span class="mp-card-name ts-name"></span>
                            <span class="mp-card-author">${icon('user')}<span class="ts-author"></span></span>
                        </div>
                        <div class="mp-card-tags"></div>
                    </div>
                    <div class="ts-words">
                    <div class="ts-fields">
                        <label class="ts-field ts-wide" ${choices.length > 1 ? '' : 'hidden'}><span>Theme</span>
                            <select translate="no">${choices.map(({ id, name }) => `<option value="${escHtml(id)}"${id === which ? ' selected' : ''}>${escHtml(name)}</option>`).join('')}</select></label>
                        ${field('name', 'Name')}
                        ${field('author', 'Made by', 'Your nickname')}
                        ${field('description', 'In a few words', 'Optional')}
                        ${field('source', 'Where is the picture from?', 'Optional')}
                    </div>
                    <div class="ts-field ts-tags" role="group" aria-labelledby="ts-tags"><span id="ts-tags">Tags (1 to 3)</span><div class="mp-picks"></div></div>
                    </div>
                </div>
                <div class="ts-end">
                    <div class="ts-note" hidden>${icon(NOTE_ICONS.info)}<p class="ts-message" role="status"></p><button type="button" class="mp-button ts-remove" hidden>Remove</button></div>
                    <p class="ts-foot"></p>
                    <button type="button" class="ts-step ts-file"></button>
                    <button type="button" class="ts-step ts-send"></button>
                </div>
            </div>`;
        document.body.append(overlay);
        document.addEventListener('keydown', onKey, true);
        $('.note-dialog-close').addEventListener('click', close);
        $('.ts-fields').addEventListener('input', event => {
            if (!event.target.matches('input')) return;
            if (event.target.dataset.field === 'author') author = event.target.value;
            changed();
            say(...standing);
        });
        $('select').addEventListener('change', event => show(ThemeManager.getEffectiveTheme(event.target.value)));
        $('.ts-remove').addEventListener('click', takeBack);
        $('.ts-send').addEventListener('click', send);
        $('.ts-file').addEventListener('click', () => (savedFile ? window.electronAPI.showItemInFolder(savedFile) : save()));
        isKept = typeof which === 'string';
        show(isKept ? ThemeManager.getEffectiveTheme(which) : which);
        (['name', 'author'].map(key => $(`[data-field="${key}"]`)).find(input => !input.value) || $('.ts-send')).focus();
    }

    return { open };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = ThemeShare;
else window.ThemeShare = ThemeShare;
