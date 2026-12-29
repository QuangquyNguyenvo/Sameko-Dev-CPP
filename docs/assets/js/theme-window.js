// The app's main window drawn small in a theme's own colors, over its background: the picture on a theme's
// card in the app (_renderPreview() in src/renderer/ui/theme-marketplace.js), for sameko.dev/theme-review.
// test/gui/theme-store.js compares the two, so change them together. Its styles are theme-window.css and its
// icons stand in theme-review.html.
(() => {
    const icon = (id, more = '') => `<svg class="tp-ico${more && ' ' + more}"><use href="#${id}"/></svg>`;
    const code = (key, text) => `<span data-code="${key}">${text}</span>`;
    const LINES = [
        `${code('keyword', '#include &lt;')}${code('string', 'bits/stdc++.h')}${code('keyword', '&gt;')}`,
        `${code('keyword', 'using namespace')} ${code('variable', 'std')};`,
        `${code('type', 'int')} ${code('function', 'main')}${code('bracket', '()')} ${code('bracket', '{')}`,
        `    ${code('type', 'int')} ${code('variable', 'n')}; ${code('function', 'cin')} ${code('operator', '&gt;&gt;')} ${code('variable', 'n')};<span class="tp-caret"></span>`,
        `    ${code('function', 'cout')} ${code('operator', '&lt;&lt;')} ${code('string', '"Hi "')} ${code('operator', '&lt;&lt;')} ${code('variable', 'n')};`,
        code('bracket', '}'),
    ].map((line, i) => `<span class="tp-ln${i === 3 ? ' tp-ln-active' : ''}"><b>${i + 1}</b>${line}</span>`).join('');
    const io = (dot, title, text, verdict = '') => `<span class="tp-island tp-io" style="--tp-dot: var(${dot})"><span class="tp-io-head"><b></b>${title}${verdict}</span><span class="tp-io-text">${text}</span></span>`;

    // The same for every theme. Nothing a stranger wrote goes in here: colors are set one by one below.
    const WINDOW = document.createElement('template');
    WINDOW.innerHTML = '<span class="tp" aria-hidden="true" translate="no"><span class="tp-ui">'
        + `<span class="tp-head"><span class="tp-island tp-nav"><span class="tp-logo">C++</span><span class="tp-btn tp-on">${icon('i-folder-simple-fill')}</span><span class="tp-btn">${icon('i-list')}</span></span>`
        + `<span class="tp-island tp-tabs"><span class="tp-tab">main.cpp${icon('i-x', 'tp-x')}</span>${icon('i-plus', 'tp-plus')}</span>`
        + `<span class="tp-island tp-actions"><span class="tp-btn tp-on">${icon('i-terminal-window-fill')}</span><span class="tp-run">${icon('i-play-fill')}${icon('i-caret-down', 'tp-run-caret')}</span><span class="tp-btn">${icon('i-gear-six-duo')}</span></span>`
        + `<span class="tp-island tp-win">${icon('i-minus')}${icon('i-square')}${icon('i-x')}</span></span>`
        + `<span class="tp-main"><span class="tp-island tp-editor"><span class="tp-code">${LINES}</span></span>`
        + `<span class="tp-side">${io('--tp-accent', 'Input', '5')}${io('--tp-warn', 'Output', 'Hi 5', '<span class="tp-ac">AC</span>')}${io('--tp-ok', 'Expected', 'Hi 5')}</span></span>`
        + '<span class="tp-island tp-status"><b></b>Ready<span class="tp-status-right">Ln 4, Col 21<span class="tp-chip">C++20</span></span></span>'
        + '</span></span>';

    const css = (value, fallback) => (/^[#\w(),.%\s-]{1,64}$/.test(String(value ?? '')) ? String(value) : fallback);
    const hex = (value, fallback) => {
        const digits = /^#?([\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i.exec(String(value ?? ''));
        return digits ? '#' + digits[1] : fallback;
    };
    const share = (value, fallback) => (Number.isFinite(Number(value ?? NaN)) ? Math.max(0, Math.min(200, Number(value))) : fallback) / 100;

    /**
     * @param {{colors: object, editor: object}} theme one that passed the gate (app/shared/theme-package.js)
     * @returns {HTMLElement} put its background in as the first child, with the class tp-wall
     */
    window.drawThemeWindow = ({ colors: c, editor = {} }) => {
        const { syntax = {} } = editor;
        // What a theme leaves out follows from its other colors, as in ThemeTokens.fillDefaults().
        const accent = css(c.accent, '#88c9ea');
        const text = css(c.textPrimary, '#e0f0ff');
        const muted = css(c.textMuted ?? c.textSecondary, '#7a8a99');
        const button = css(c.btnPrimaryBg ?? c.accent, accent);
        const buttonText = css(c.btnPrimaryText, css(c.buttonTextOnAccent, '#ffffff'));
        const panel = css(c.bgPanel, '#1a2530');
        const vars = {
            base: css(c.bgOceanLight ?? c.bgPanel, '#1a2530'),
            'base-2': css(c.bgOceanMedium ?? c.bgPanel, '#101820'),
            panel,
            border: css(c.border ?? c.textSecondary, 'rgba(255, 255, 255, 0.12)'),
            editor: css(c.editorBg, css(editor.background, '#1a2530')),
            'code-bg': css(editor.background, css(c.editorBg, '#1a2530')),
            line: css(editor.lineHighlight, 'transparent'),
            gutter: css(editor.lineNumber, muted),
            'gutter-active': css(editor.lineNumberActive, text),
            'io-text': css(c.terminalText ?? c.textPrimary, text),
            fg: css(editor.foreground, text),
            'text-2': css(c.textSecondary, muted),
            accent,
            logo: css(c.bgOceanDeep ?? c.accent, accent),
            btn: button,
            'btn-text': buttonText,
            ok: css(c.success, '#4cc38a'),
            warn: css(c.warning, '#f5a23a'),
            cursor: css(editor.cursor, accent),
            'wall-opacity': share(c.bgOpacity, /\.(webm|mp4)$/i.test(c.appBackground ?? '') ? 100 : 50),
            'wall-brightness': share(c.bgBrightness, 100),
            'wall-position': css(c.bgPosition, 'center'),
        };
        const isLight = /^(vs|hc-light)$/.test(editor.base ?? '');
        const inks = {
            comment: hex(syntax.comment?.color, muted),
            keyword: hex(syntax.keyword?.color, '#88c9ea'),
            string: hex(syntax.string?.color, '#a3d9a5'),
            type: hex(syntax.type?.color, '#e8a8b8'),
            function: hex(syntax.function?.color, '#7ec8e3'),
            variable: hex(syntax.variable?.color, 'inherit'),
            operator: hex(syntax.operator?.color, 'inherit'),
            // Monaco has its own bracket colors for a theme that names none.
            bracket: hex(syntax.bracket?.color, isLight ? '#0431fa' : '#ffd700'),
        };
        if (editor.bracketPairs?.length) inks.bracket = css(editor.bracketPairs[0], inks.bracket);

        const picture = WINDOW.content.firstElementChild.cloneNode(true);
        for (const [key, value] of Object.entries(vars)) picture.style.setProperty('--tp-' + key, value);
        for (const part of picture.querySelectorAll('[data-code]')) {
            part.style.color = inks[part.dataset.code];
            if (part.dataset.code === 'type' && /\bitalic\b/.test(syntax.type?.fontStyle ?? '')) part.style.fontStyle = 'italic';
        }
        return picture;
    };
})();
