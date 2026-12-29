/*
 * Home page languages: English is the HTML itself; Tiếng Việt and 简体中文 come from
 * window.SAMEKO_I18N (assets/js/i18n-home.js), keyed by the exact English HTML of each text
 * element, as the app's I18n does. Icons (<svg>) inside a text are kept: the key and the
 * translations write each one as ⟦svg⟧.
 *
 * Load order: after the page body, before the scripts that change the page (script.js,
 * comparison.js, homepage.js), so headings are translated before they are split into words.
 * Other scripts translate text they create with SamekoI18n.t('English').
 *
 * Language: ?lang=en|vi|zh, else the last choice (localStorage), else the browser's language.
 */
(function () {
    'use strict';
    var LANGS = ['en', 'vi', 'zh'];
    var HTML_LANG = { en: 'en', vi: 'vi', zh: 'zh-CN' };
    var SVG = '⟦svg⟧';
    var TEXT_TAGS = 'h1,h2,h3,h4,p,li,dt,dd,th,td,button,a,figcaption,caption,summary,label,option,' +
        '.eyebrow,.badge,.drop-title,.drop-desc,.drop-group__label,.badge-rec,.bench__caption,' +
        '.hero__sticker,.hero__chip,.cmp__legend span,.cmp__hint';
    var SKIP = 'script,style,noscript,svg,.ide,.stack__line,.nav__brand,#hero-badge,[translate="no"],[data-i18n-skip]';
    // Containers whose parts are translated one by one (a script fills other parts of them).
    var DESCEND = '.drop-item';
    var dict = window.SAMEKO_I18N || {};
    var entries = [];
    var current = 'en';

    function hasLetters(s) { return /[A-Za-z]/.test(s); }

    /** The element's HTML with each <svg> as ⟦svg⟧ and runs of white space as one space. */
    function keyOf(el) {
        var copy = el.cloneNode(true);
        copy.querySelectorAll('svg').forEach(function (svg) { svg.replaceWith(document.createTextNode(SVG)); });
        return copy.innerHTML.replace(/\s+/g, ' ').trim();
    }

    function register(el, source) {
        if (el.__i18n) return;
        var key = source || keyOf(el);
        if (!hasLetters(key.split(SVG).join('').replace(/<[^>]*>/g, ''))) return;
        el.__i18n = { key: key, svgs: Array.prototype.slice.call(el.querySelectorAll('svg')) };
        entries.push(el);
    }

    /** Every text element not inside another one (top-down, like the extractor in build scripts). */
    function scan(root) {
        var walker = document.createTreeWalker(root || document.body, NodeFilter.SHOW_ELEMENT, {
            acceptNode: function (el) {
                if (el.matches(SKIP)) return NodeFilter.FILTER_REJECT;
                if (el.__i18n) return NodeFilter.FILTER_REJECT;
                if (el.matches(DESCEND)) return NodeFilter.FILTER_SKIP;
                if (el.matches(TEXT_TAGS)) {
                    register(el, el.getAttribute('data-i18n-src'));
                    return NodeFilter.FILTER_REJECT;
                }
                return NodeFilter.FILTER_SKIP;
            }
        });
        while (walker.nextNode()) { /* register() does the work */ }
    }

    function put(el, html) {
        var info = el.__i18n;
        if (info.svgs.length && html.indexOf(SVG) !== -1) {
            var n = 0;
            el.innerHTML = html.split(SVG).join('<i data-i18n-svg></i>').replace(/<i data-i18n-svg><\/i>/g, function () {
                return '<i data-i18n-svg="' + (n++) + '"></i>';
            });
            el.querySelectorAll('i[data-i18n-svg]').forEach(function (slot) {
                var svg = info.svgs[+slot.getAttribute('data-i18n-svg')];
                if (svg) slot.replaceWith(svg); else slot.remove();
            });
        } else {
            el.innerHTML = html;
        }
    }

    function t(english, lang) {
        var table = dict[lang || current];
        return (table && table[english]) || english;
    }

    function apply(lang) {
        if (LANGS.indexOf(lang) === -1) lang = 'en';
        scan(document.body);
        var table = dict[lang] || {};
        entries.forEach(function (el) {
            var key = el.__i18n.key;
            var next = lang === 'en' ? key : table[key];
            if (!next && lang !== 'en') next = key;
            if (el.__i18n.shown !== next) {
                put(el, next);
                el.__i18n.shown = next;
            }
        });
        if (dict[lang] && dict[lang].__title) document.title = dict[lang].__title;
        else if (lang === 'en' && apply.title) document.title = apply.title;
        var meta = document.querySelector('meta[name="description"]');
        if (meta) {
            if (!apply.description) apply.description = meta.getAttribute('content');
            meta.setAttribute('content', (dict[lang] && dict[lang].__description) || apply.description);
        }
        document.documentElement.lang = HTML_LANG[lang];
        // A link's own address is not part of its text, so the pages that exist per language name it.
        document.querySelectorAll('a[data-href-vi]').forEach(function (a) {
            if (!a.dataset.hrefEn) a.dataset.hrefEn = a.getAttribute('href');
            a.setAttribute('href', a.getAttribute('data-href-' + lang) || a.dataset.hrefEn);
        });
        // Labels, tooltips and picture descriptions, remembering the English to switch back to.
        document.querySelectorAll('[aria-label],[title],img[alt]').forEach(function (el) {
            if (el.closest('.ide')) return;
            ['aria-label', 'title', 'alt'].forEach(function (name) {
                var value = el.getAttribute(name);
                if (!value) return;
                var store = 'data-en-' + name;
                if (!el.hasAttribute(store)) el.setAttribute(store, value);
                var english = el.getAttribute(store);
                el.setAttribute(name, (lang !== 'en' && table[english]) || english);
            });
        });
        current = lang;
        document.querySelectorAll('[data-set-lang]').forEach(function (button) {
            button.setAttribute('aria-pressed', button.getAttribute('data-set-lang') === lang ? 'true' : 'false');
        });
        document.dispatchEvent(new CustomEvent('sameko:lang', { detail: { lang: lang } }));
    }

    function chosen() {
        var param = new URLSearchParams(location.search).get('lang');
        if (param && LANGS.indexOf(param) !== -1) return param;
        try {
            var saved = localStorage.getItem('lang');
            if (saved && LANGS.indexOf(saved) !== -1) return saved;
        } catch (e) { /* storage off */ }
        var nav = (navigator.language || '').toLowerCase();
        if (nav.indexOf('vi') === 0) return 'vi';
        if (nav.indexOf('zh') === 0) return 'zh';
        return 'en';
    }

    /** All English keys of the page (used to build the translation table). */
    function keys() {
        scan(document.body);
        return entries.map(function (el) { return el.__i18n.key; })
            .filter(function (k, i, all) { return all.indexOf(k) === i; });
    }

    apply.title = document.title;
    window.SamekoI18n = { t: function (s) { return t(s); }, apply: apply, keys: keys, scan: scan, get lang() { return current; } };

    document.querySelectorAll('[data-set-lang]').forEach(function (button) {
        button.addEventListener('click', function () {
            var lang = button.getAttribute('data-set-lang');
            try { localStorage.setItem('lang', lang); } catch (e) { /* storage off */ }
            var url = new URL(location.href);
            if (lang === 'en') url.searchParams.delete('lang'); else url.searchParams.set('lang', lang);
            history.replaceState(null, '', url);
            apply(lang);
        });
    });

    var first = chosen();
    if (first !== 'en') apply(first);
    else { scan(document.body); apply('en'); }
})();
