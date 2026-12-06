/*
 * Content script on OJ pages (after shared/adapters.js and adapters/*.js).
 *
 * On load: find this page's adapter, tell the worker what the page is (pageInfo), ask it
 * `whoami`, and run the stage it returns:
 *   fill   isLoggedIn → adapter.fillAndSubmit(doc, job, h); `submitted` is sent from
 *          h.aboutToSubmit() before the form navigates, `filled` when autoSubmit is false
 *   watch  adapter.readVerdict() on DOM changes and once a second → `verdict` messages
 * It also answers the worker's `getProblem` with adapter.parseProblem(), and when the worker's
 * answer to pageInfo is `askFetch` (auto-fetch off), asks in the corner whether to send the problem.
 *
 * Everything takes its dependencies so test code can run it; in a page it starts itself.
 */
(function (root) {
    'use strict';

    function makeError(code, message) {
        const e = new Error(message || code);
        e.name = 'SamekoError';
        e.code = code;
        return e;
    }

    function sender(chrome) {
        return async function send(msg) {
            try { return await chrome.runtime.sendMessage(msg); } catch (_) { return null; }
        };
    }

    /** The helper object `h` passed to adapter.fillAndSubmit (PROTOCOL §6). */
    function makeHelpers({ chrome, win, adapters, onAboutToSubmit }) {
        const send = sender(chrome);
        return {
            error: makeError,
            aboutToSubmit: () => onAboutToSubmit(),
            pickLanguage: (options, job, preferences) => adapters.pickLanguage(options, job, preferences),

            /** Set an input/textarea/select value the way a user would (frameworks see it). */
            setValue(el, text) {
                if (!el) throw makeError('form-not-found', 'A form field is missing.');
                const proto = el.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement.prototype
                    : el.tagName === 'SELECT' ? win.HTMLSelectElement.prototype : win.HTMLInputElement.prototype;
                const desc = Object.getOwnPropertyDescriptor(proto, 'value');
                if (desc && desc.set) desc.set.call(el, text); else el.value = text;
                el.dispatchEvent(new win.Event('input', { bubbles: true }));
                el.dispatchEvent(new win.Event('change', { bubbles: true }));
            },

            /** Put `text` into an <input type=file> as a file called `name`. */
            setFile(input, name, text) {
                if (!input) throw makeError('form-not-found', 'The file input is missing.');
                const dt = new win.DataTransfer();
                dt.items.add(new win.File([text], name || 'main.cpp', { type: 'text/plain' }));
                input.files = dt.files;
                input.dispatchEvent(new win.Event('input', { bubbles: true }));
                input.dispatchEvent(new win.Event('change', { bubbles: true }));
            },

            /** Set the page's code editor (Ace / CodeMirror / Monaco) at `selector`. → true when it worked. */
            async setEditorText(selector, text) {
                const r = await send({ type: 'setEditorText', selector, text });
                return !!(r && r.ok);
            },

            /** Resolve fn()'s first truthy value, polling every 100 ms; null after timeoutMs. */
            waitFor(fn, timeoutMs) {
                const limit = timeoutMs == null ? 10000 : timeoutMs;
                const t0 = Date.now();
                return new Promise(resolve => {
                    const tick = () => {
                        let v = null;
                        try { v = fn(); } catch (_) { v = null; }
                        if (v) return resolve(v);
                        if (Date.now() - t0 >= limit) return resolve(null);
                        win.setTimeout(tick, 100);
                    };
                    tick();
                });
            }
        };
    }

    async function runFill({ chrome, doc, win, adapters, adapter, job }) {
        const send = sender(chrome);
        let submitted = false;
        const h = makeHelpers({
            chrome, win, adapters,
            onAboutToSubmit: async () => {
                if (submitted) return;
                // Stage → watch before navigating. A refusal means the worker has given up on this
                // job (it timed out, and the app was told it failed): pressing Submit now would
                // send code the app no longer tracks, and the user would submit it again.
                const r = await send({ type: 'submitted', id: job.id });
                if (!(r && r.ok)) throw makeError('timeout', 'This submission was cancelled: the submit page took too long. Submit again.');
                submitted = true;
            }
        });
        try {
            let loggedIn = false;
            try { loggedIn = !!adapter.isLoggedIn(doc); } catch (_) { loggedIn = false; }
            if (!loggedIn) {
                // One adapter can serve several sites (dmoj): name the one this tab is on.
                let site = adapter.name;
                try { if (typeof adapter.siteName === 'function') site = adapter.siteName(doc.location ? doc.location.href : '') || site; } catch (_) { }
                throw makeError('not-logged-in', `Log in to ${site} in this browser, then submit again.`);
            }
            await adapter.fillAndSubmit(doc, job, h);
        } catch (e) {
            await send({ type: 'failed', id: job.id, error: { code: (e && e.code) || 'internal', message: (e && e.message) || String(e) } });
            return 'failed';
        }
        if (!job.autoSubmit) {
            await send({ type: 'filled', id: job.id });
            return 'filled';
        }
        if (!submitted) {
            await send({ type: 'failed', id: job.id, error: { code: 'internal', message: `The ${adapter.name} adapter finished without submitting.` } });
            return 'failed';
        }
        // The form may have submitted without navigating (AJAX); watch this page too.
        startWatch({ chrome, doc, win, adapter, job });
        return 'submitted';
    }

    /** Watch stage: readVerdict on DOM changes and at least once a second, until a final result. */
    function startWatch({ chrome, doc, win, adapter, job }) {
        const send = sender(chrome);
        let done = false;
        let lastKey = null;
        let debounce = null;
        const interval = win.setInterval(check, 1000);
        const observer = win.MutationObserver ? new win.MutationObserver(() => {
            if (debounce) return;
            debounce = win.setTimeout(() => { debounce = null; check(); }, 150);
        }) : null;
        if (observer && doc.documentElement) observer.observe(doc.documentElement, { childList: true, subtree: true, characterData: true });

        function stop() {
            done = true;
            win.clearInterval(interval);
            if (debounce) win.clearTimeout(debounce);
            if (observer) observer.disconnect();
        }

        function check() {
            if (done) return;
            const url = win.location.href;
            let r = null;
            try {
                // Optional adapter extension: the judge refused the submission (duplicate code, …).
                if (typeof adapter.readSubmitError === 'function') {
                    const e = adapter.readSubmitError(doc, url, job);
                    if (e) {
                        stop();
                        const message = typeof e === 'string' ? e : (e.message || 'The judge rejected the submission.');
                        send({ type: 'failed', id: job.id, error: { code: (e && e.code) || 'rejected', message } });
                        return;
                    }
                }
                r = adapter.readVerdict(doc, url, job);
            } catch (_) {
                return;
            }
            if (!r) return;
            const key = JSON.stringify(r);
            if (key === lastKey) return;
            lastKey = key;
            if (r.final) {
                stop();
                showToast({ chrome, doc, win }, r.code === 'AC' ? 'ok' : 'bad', String(r.text || r.code || '').slice(0, 80));
            }
            send({ type: 'verdict', id: job.id, result: r });
        }

        check();
        return { stop, check };
    }

    const TOAST_KEYS = { sent: 'toastSent', offline: 'toastOffline', submitting: 'toastSubmitting' };
    const TOAST_FALLBACK = { sent: 'Sent to Sameko Dev C++', offline: 'Sameko Dev C++ is not running', submitting: 'Submitting\u2026' };

    /** A text in the language picked in the popup (the worker has it loaded), else the browser's. */
    async function uiText(chrome, key, fallback) {
        let label = '';
        try { label = ((await chrome.runtime.sendMessage({ type: 'i18n', key })) || {}).text || ''; } catch (_) { label = ''; }
        if (!label) { try { label = chrome.i18n.getMessage(key) || ''; } catch (_) { label = ''; } }
        return label || fallback || '';
    }

    /** The app's colours from its theme snapshot, or the companion's own (kawaii-dark). */
    async function colours(chrome) {
        let theme = null;
        try { theme = (await chrome.storage.local.get('theme')).theme || null; } catch (_) { theme = null; }
        return Object.assign({ variant: 'dark', bg: '#121633', text: '#eef0ff', textMuted: '#9aa0cc', border: '#2f3870', accent: '#ff9ec4', accentText: '#2a1030', success: '#8fe0b4', error: '#ff7a8f' }, theme || {});
    }

    /**
     * The app's Nunito, under a name of the companion's own so the page's fonts are untouched.
     * FontFace, not @font-face: a shadow root's @font-face is ignored. Without it: Segoe UI.
     */
    let fontsAdded = false;
    function addFonts(chrome, doc, win) {
        if (fontsAdded || !doc.fonts || typeof win.FontFace !== 'function') return;
        fontsAdded = true;
        const ranges = {
            'nunito-latin': 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD',
            'nunito-latin-ext': 'U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF',
            'nunito-vietnamese': 'U+0102-0103, U+0110-0111, U+0128-0129, U+0168-0169, U+01A0-01A1, U+01AF-01B0, U+0300-0301, U+0303-0304, U+0308-0309, U+0323, U+0329, U+1EA0-1EF9, U+20AB'
        };
        for (const [file, unicodeRange] of Object.entries(ranges)) {
            try {
                const face = new win.FontFace('Sameko Nunito', `url("${chrome.runtime.getURL(`fonts/${file}.woff2`)}") format("woff2")`, { weight: '200 1000', unicodeRange });
                doc.fonts.add(face);
                face.load().catch(() => {});
            } catch (_) { /* the system font stays */ }
        }
    }

    /** The look of the companion on a judge page: the popup's cards and pill buttons. */
    function pageCss(c) {
        const card = c.variant === 'light' ? c.bg : `color-mix(in srgb, ${c.bg}, ${c.text} 8%)`;
        return `
:host { all: initial; }
.box { display: flex; align-items: center; gap: 10px; max-width: 360px; box-sizing: border-box;
  border: 2px solid ${c.border}; background: ${card}; color: ${c.text};
  font: 700 13px/1.3 'Sameko Nunito', 'Segoe UI', system-ui, -apple-system, 'Microsoft YaHei', sans-serif;
  box-shadow: 0 10px 28px rgba(0,0,0,.28); -webkit-font-smoothing: antialiased;
  transition: opacity .2s, transform .2s; opacity: 0; transform: translateY(6px); }
.box.in { opacity: 1; transform: none; }
.ask { padding: 6px 6px 6px 8px; border-radius: 16px; }
.toast { padding: 7px 14px 7px 8px; border-radius: 999px; }
.icon { flex: none; width: 24px; height: 24px; border-radius: 7px; }
.text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dot { flex: none; width: 8px; height: 8px; border-radius: 50%; }
button { all: unset; box-sizing: border-box; flex: none; display: inline-flex; align-items: center; justify-content: center;
  cursor: pointer; border-radius: 999px; border: 2px solid transparent; font: 800 12px/1 'Sameko Nunito', 'Segoe UI', system-ui, sans-serif;
  transition: background-color .15s, border-color .15s, color .15s, transform .1s; }
button:active { transform: scale(.97); }
button:focus-visible { outline: 2px solid ${c.accent}; outline-offset: 2px; }
.primary { height: 30px; padding: 0 16px; background: ${c.accent}; border-color: ${c.accent}; color: ${c.accentText}; }
.primary:hover { background: color-mix(in srgb, ${c.accent} 86%, ${c.text}); border-color: color-mix(in srgb, ${c.accent} 86%, ${c.text}); }
.close { width: 28px; height: 28px; color: ${c.textMuted || c.text}; }
.close:hover { background: color-mix(in srgb, ${c.text} 8%, transparent); color: ${c.text}; }
.close svg { width: 12px; height: 12px; }
@media (prefers-reduced-motion: reduce) { .box, button { transition: none; } }`;
    }

    /** A host in the page's bottom-right corner with a shadow root styled like the companion. */
    async function cornerCard({ chrome, doc, win }, id, className) {
        const c = await colours(chrome);
        addFonts(chrome, doc, win);
        const old = doc.getElementById(id);
        if (old) old.remove();
        const host = doc.createElement('div');
        host.id = id;
        host.style.cssText = 'all:initial;position:fixed;right:16px;bottom:16px;z-index:2147483647;';
        const shadow = host.attachShadow({ mode: 'closed' });
        const style = doc.createElement('style');
        style.textContent = pageCss(c);
        const box = doc.createElement('div');
        box.className = 'box ' + className;
        const icon = doc.createElement('img');
        icon.className = 'icon';
        icon.alt = '';
        try { icon.src = chrome.runtime.getURL('icons/icon-48.png'); } catch (_) { /* no icon */ }
        icon.addEventListener('error', () => icon.remove());
        box.append(icon);
        shadow.append(style, box);
        return { host, box, c, show() { doc.body.append(host); win.setTimeout(() => box.classList.add('in'), 20); } };
    }

    /**
     * A small message in the corner of the judge page: the problem went to the app, a submit is
     * being filled in, the verdict. In a shadow root, so the page's CSS cannot restyle it and
     * ours cannot leak; coloured from the app's theme snapshot when there is one. `text` is
     * judge-provided (a verdict): inserted with textContent only.
     */
    async function showToast({ chrome, doc, win }, kind, text) {
        try {
            const label = text || await uiText(chrome, TOAST_KEYS[kind], TOAST_FALLBACK[kind]);
            if (!label || !doc.body) return;
            const { host, box, c, show } = await cornerCard({ chrome, doc, win }, 'sameko-companion-toast', 'toast');
            box.setAttribute('role', 'status');
            const dot = doc.createElement('span');
            dot.className = 'dot';
            dot.style.background = kind === 'sent' || kind === 'ok' ? c.success : (kind === 'offline' || kind === 'bad' ? c.error : c.accent);
            const span = doc.createElement('span');
            span.className = 'text';
            span.textContent = label;
            box.append(dot, span);
            doc.getElementById('sameko-companion-ask')?.remove();
            show();
            win.setTimeout(() => box.classList.remove('in'), 3200);
            win.setTimeout(() => host.remove(), 3500);
        } catch (_) { /* a toast must never break the page or the job */ }
    }

    /**
     * Auto-fetch off: a card in the corner asks whether to send this problem to the app. It stays
     * until answered; Fetch sends it (the worker then shows the "sent" toast), × leaves it. The
     * worker remembers the page either way, so it asks once. → the card's host element, or null.
     */
    async function askToFetch({ chrome, doc, win }, url) {
        try {
            if (!doc.body) return null;
            const send = sender(chrome);
            const [question, yes, no] = await Promise.all([
                uiText(chrome, 'askFetch', 'Fetch this problem?'),
                uiText(chrome, 'askFetchYes', 'Fetch'),
                uiText(chrome, 'askFetchNo', 'Not now')
            ]);
            const { host, box, show } = await cornerCard({ chrome, doc, win }, 'sameko-companion-ask', 'ask');
            box.setAttribute('role', 'dialog');
            box.setAttribute('aria-label', question);
            const label = doc.createElement('span');
            label.className = 'text';
            label.textContent = question;
            const fetchBtn = doc.createElement('button');
            fetchBtn.type = 'button';
            fetchBtn.className = 'primary';
            fetchBtn.textContent = yes;
            const closeBtn = doc.createElement('button');
            closeBtn.type = 'button';
            closeBtn.className = 'close';
            closeBtn.title = no;
            closeBtn.setAttribute('aria-label', no);
            closeBtn.innerHTML = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 2.5l7 7m0-7l-7 7" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
            box.append(label, fetchBtn, closeBtn);
            show();

            const close = () => { box.classList.remove('in'); win.setTimeout(() => host.remove(), 200); };
            closeBtn.addEventListener('click', () => { close(); send({ type: 'fetchAnswer', url, fetch: false }); });
            fetchBtn.addEventListener('click', async () => {
                fetchBtn.disabled = true;
                closeBtn.disabled = true;
                host.remove();          // the worker's toast takes this corner
                const r = await send({ type: 'fetchAnswer', url, fetch: true });
                if (r && !r.ok && r.error) showToast({ chrome, doc, win }, 'bad', String(r.error).slice(0, 80));
            });
            return host;
        } catch (_) { return null; }   // the question must never break the page
    }

    async function runContent({ chrome, doc, win, adapters }) {
        const send = sender(chrome);
        const url = win.location.href;
        const adapter = adapters.byUrl(url);
        if (!adapter) return null;

        chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
            if (msg && msg.type === 'toast') { showToast({ chrome, doc, win }, msg.kind, null); return false; }
            if (!msg || msg.type !== 'getProblem') return false;
            let problem = null, error = null;
            try { problem = adapter.parseProblem(doc, win.location.href) || null; } catch (e) { error = String(e && e.message || e); }
            // Optional: an adapter may fetch what the page does not show (QOJ's sample zip).
            if (problem && typeof adapter.completeProblem === 'function') {
                Promise.resolve()
                    .then(() => adapter.completeProblem(problem, doc, win.location.href))
                    .then(full => sendResponse({ problem: full || problem, error }),
                        () => sendResponse({ problem, error }));
                return true;   // keeps the message channel open for the async answer
            }
            sendResponse({ problem, error });
            return false;
        });

        const kind = adapters.classifyUrl(url) || 'other';
        let hasProblem = false;
        if (kind === 'problem') {
            try { hasProblem = !!adapter.parseProblem(doc, url); } catch (_) { hasProblem = false; }
        }
        const info = await send({ type: 'pageInfo', url, kind, hasProblem, adapterId: adapter.id });
        if (info && info.askFetch) askToFetch({ chrome, doc, win }, url);

        const me = await send({ type: 'whoami' });
        if (!me || !me.job) return null;
        const a = adapters.get(me.adapterId) || adapter;
        if (me.stage === 'fill') {
            showToast({ chrome, doc, win }, 'submitting', null);
            return runFill({ chrome, doc, win, adapters, adapter: a, job: me.job });
        }
        if (me.stage === 'watch') return startWatch({ chrome, doc, win, adapter: a, job: me.job });
        return null;
    }

    const SamekoContent = { makeHelpers, makeError, runFill, startWatch, runContent, askToFetch };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = SamekoContent;
    } else if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id && typeof document !== 'undefined') {
        // Once per page, even when the worker injects the scripts again (scripting.executeScript).
        if (!root.__samekoContentStarted) {
            root.__samekoContentStarted = true;
            runContent({ chrome, doc: document, win: window, adapters: root.SamekoAdapters })
                .catch(e => console.warn('[Sameko Companion]', e));
        }
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);
