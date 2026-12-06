// Theme toggle in the shared nav, for pages without their own script (changelog).
(function () {
    'use strict';
    var button = document.getElementById('theme-toggle');
    if (!button) return;
    button.addEventListener('click', function () {
        var root = document.documentElement;
        var dark = root.getAttribute('data-theme') !== 'dark';
        if (dark) root.setAttribute('data-theme', 'dark');
        else root.removeAttribute('data-theme');
        try { localStorage.setItem('theme', dark ? 'dark' : 'light'); } catch (e) { /* private mode */ }
    });
})();
