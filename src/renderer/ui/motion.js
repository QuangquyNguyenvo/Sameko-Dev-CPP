/**
 * Sameko Dev C++ IDE - Motion
 * The Run button reacting to a build result. Menus and popups open with CSS alone
 * (components/popups.css). Nothing moves while the OS "reduce motion" setting is on.
 *
 * @module src/renderer/ui/motion
 */

const Motion = (() => {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

    /** Falls back and bounces three times, each lower. */
    const BOUNCE = (() => {
        const n = 7.5625;
        const at = (t) => {
            if (t < 1 / 2.75) return n * t * t;
            if (t < 2 / 2.75) return n * (t - 1.5 / 2.75) ** 2 + 0.75;
            if (t < 2.5 / 2.75) return n * (t - 2.25 / 2.75) ** 2 + 0.9375;
            return n * (t - 2.625 / 2.75) ** 2 + 0.984375;
        };
        return `linear(${Array.from({ length: 41 }, (_, i) => at(i / 40).toFixed(3)).join(', ')})`;
    })();

    /** Run button after a build: a bounce on success, a shake on failure. */
    function buildResult(button, ok) {
        if (!button || reducedMotion.matches) return;
        const icon = button.querySelector('.ico');
        for (const el of [button, icon]) el?.getAnimations().filter(a => a.id === 'build-result').forEach(a => a.cancel());
        if (ok) {
            const up = 'translateY(-6px) scale(1.25)';
            icon?.animate([
                { transform: 'none', easing: 'cubic-bezier(0.215, 0.61, 0.355, 1)' },
                { transform: up, offset: 0.16 / 0.66, easing: BOUNCE },
                { transform: 'none' }
            ], { duration: 660, id: 'build-result' });
        } else {
            button.animate([0, -6, 6, -4, 4, -2, 0].map(x => ({ transform: `translateX(${x}px)`, easing: 'ease-in-out' })),
                { duration: 420, id: 'build-result' });
        }
    }

    return { buildResult };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = Motion; else window.Motion = Motion;
