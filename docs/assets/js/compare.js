// Dev-C++ comparison pages: theme toggle and the FAQ accordion.
// Every answer is open in the HTML; this script collapses them, so the page
// stays fully readable without JavaScript.
(function () {
    'use strict';
    const html = document.documentElement;

    const toggle = document.getElementById('theme-toggle');
    if (toggle) {
        toggle.addEventListener('click', function () {
            const dark = html.getAttribute('data-theme') !== 'dark';
            if (dark) html.setAttribute('data-theme', 'dark');
            else html.removeAttribute('data-theme');
            try { localStorage.setItem('theme', dark ? 'dark' : 'light'); } catch (error) { /* Storage may be disabled. */ }
        });
    }

    document.querySelectorAll('.faq-list').forEach(function (list) {
        const items = Array.from(list.querySelectorAll('.faq-item'));
        function setOpen(item, open) {
            item.classList.toggle('active', open);
            const button = item.querySelector('.faq-question');
            if (button) button.setAttribute('aria-expanded', open ? 'true' : 'false');
        }
        items.forEach(function (item) {
            setOpen(item, false);
            const button = item.querySelector('.faq-question');
            if (!button) return;
            button.addEventListener('click', function () {
                const open = !item.classList.contains('active');
                items.forEach(function (other) { if (other !== item) setOpen(other, false); });
                setOpen(item, open);
            });
        });
        list.classList.add('faq-list--js');
    });

    // Screenshots: a scroll-snap carousel with arrows and dots (buttons styled by homepage.css).
    const vi = (html.lang || '').indexOf('vi') === 0;
    const reducedMotion = function () { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; };
    document.querySelectorAll('.guide__shots').forEach(function (track) {
        const slides = Array.from(track.children);
        if (slides.length < 2) return;
        const box = document.createElement('div');
        box.className = 'guide__carousel';
        track.parentNode.insertBefore(box, track);
        box.appendChild(track);
        track.tabIndex = 0;
        track.setAttribute('aria-roledescription', 'carousel');
        track.classList.add('guide__shots--js');

        const nav = document.createElement('div');
        nav.className = 'keycarousel__nav';
        function arrow(dir, label, glyph) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'keycarousel__btn';
            button.setAttribute('aria-label', label);
            button.textContent = glyph;
            button.addEventListener('click', function () { go(current() + dir); });
            return button;
        }
        const prev = arrow(-1, vi ? 'Ảnh trước' : 'Previous screenshot', '←');
        const next = arrow(1, vi ? 'Ảnh sau' : 'Next screenshot', '→');
        const dotsBox = document.createElement('div');
        dotsBox.className = 'keycarousel__dots';
        const dots = slides.map(function (slide, i) {
            const dot = document.createElement('button');
            dot.type = 'button';
            dot.tabIndex = -1;
            dot.setAttribute('aria-label', (vi ? 'Ảnh ' : 'Screenshot ') + (i + 1));
            dot.addEventListener('click', function () { go(i); });
            dotsBox.appendChild(dot);
            return dot;
        });
        nav.append(prev, dotsBox, next);
        box.appendChild(nav);

        // The slide whose centre is nearest the track's centre.
        function current() {
            const mid = track.scrollLeft + track.clientWidth / 2;
            let best = 0;
            slides.forEach(function (slide, i) {
                const d = Math.abs(slide.offsetLeft - track.offsetLeft + slide.offsetWidth / 2 - mid);
                const b = Math.abs(slides[best].offsetLeft - track.offsetLeft + slides[best].offsetWidth / 2 - mid);
                if (d < b) best = i;
            });
            return best;
        }
        function go(i) {
            const slide = slides[Math.max(0, Math.min(slides.length - 1, i))];
            const left = slide.offsetLeft - track.offsetLeft - (track.clientWidth - slide.offsetWidth) / 2;
            track.scrollTo({ left: left, behavior: reducedMotion() ? 'auto' : 'smooth' });
        }
        // Strengths section: the text of the shown screenshot (figure data-why -> article id).
        const why = track.closest('.why');
        if (why) why.classList.add('why--js');
        function sync() {
            const i = current();
            slides.forEach(function (slide, s) { slide.classList.toggle('is-active', s === i); });
            if (why) {
                const id = slides[i].getAttribute('data-why');
                why.querySelectorAll('.why__item').forEach(function (item) {
                    const on = item.id === id;
                    if (on !== item.classList.contains('is-active')) item.classList.toggle('is-active', on);
                });
            }
            dots.forEach(function (dot, d) { dot.setAttribute('aria-current', d === i ? 'true' : 'false'); });
            prev.disabled = i <= 0;
            next.disabled = i >= slides.length - 1;
        }
        slides.forEach(function (slide, i) {
            slide.addEventListener('click', function () { if (!slide.classList.contains('is-active')) go(i); });
        });
        track.addEventListener('keydown', function (event) {
            const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
            if (!step) return;
            event.preventDefault();
            go(current() + step);
        });
        let ticking = false;
        track.addEventListener('scroll', function () {
            if (ticking) return;
            ticking = true;
            requestAnimationFrame(function () { ticking = false; sync(); });
        }, { passive: true });
        window.addEventListener('resize', sync);
        sync();
    });
})();
