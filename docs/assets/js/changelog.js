// Changelog: open a folded release when it is linked (version list, #hash, search result).
(function () {
    'use strict';
    function openTarget() {
        var id = decodeURIComponent(location.hash.slice(1));
        var target = id && document.getElementById(id);
        var more = target && target.querySelector('.rel__more');
        if (more) more.open = true;
    }
    window.addEventListener('hashchange', openTarget);
    openTarget();
})();
