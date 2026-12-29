'use strict';

/*
 * The colour rows of the Theme Customizer, all of them and in several themes: what is only looked at
 * does not change, a picked colour keeps its transparency, a typed one arrives as typed, Revert gives
 * the old one back exactly, and the search finds every row. Then the colours the app works out itself.
 *   node test/gui/theme-colours.js       (SEED=n repeats a run)
 */

const assert = require('node:assert/strict');
const { launchApp, checker } = require('../helpers/app');

const SEED = Number(process.env.SEED) || Date.now() % 1e6;
let state = SEED;
const random = () => { state = (state * 1103515245 + 12345) % 2147483648; return state / 2147483648; };
const whole = (max) => Math.floor(random() * (max + 1));
const hex = (n) => n.toString(16).padStart(2, '0');

async function main() {
    const t = checker();
    const { page, pageErrors, close } = await launchApp({ settings: { appearance: { theme: 'kawaii-dark', language: 'en' } } });
    page.setDefaultTimeout(10000);
    /** Opens a theme in the Customizer. */
    const open = id => page.evaluate(async id => { await ThemeCustomizer.close(true); await ThemeCustomizer.open(id); }, id);
    console.log(`seed ${SEED}`);
    try {
        // A theme of the person's own in which every colour is see-through, and one with gaps.
        const themes = await page.evaluate(() => {
            const copy = id => { const theme = ThemeManager.exportTheme(id); return typeof theme === 'string' ? JSON.parse(theme) : theme; };
            const glass = copy('kawaii-dark'), gaps = copy('sakura');
            glass.meta = { ...glass.meta, id: 'glass-test', name: 'Glass test' };
            for (const [key, def] of Object.entries(ThemeTokens.definitions)) if (def.type === 'color') glass.colors[key] = 'rgba(10, 120, 200, 0.4)';
            for (const key of ['border', 'btnBg', 'accentHover']) glass.colors[key] = 'rgba(10, 120, 200, 0)';   // a picked colour must show
            for (const entry of Object.values(glass.editor.syntax)) entry.color = '0a78c8';
            gaps.meta = { ...gaps.meta, id: 'gaps-test', name: 'Gaps test' };
            for (const key of ['shadowCard', 'borderStrong', 'testPending', 'termLineInfo', 'scrollbarThumb']) delete gaps.colors[key];
            for (const theme of [glass, gaps]) {
                const result = ThemeManager.importTheme(JSON.stringify(theme));
                if (result && result.success === false) throw new Error(result.message);
            }
            return [...ThemeManager.builtinThemeIds, 'glass-test', 'gaps-test'].filter(id => ThemeManager.themes.has(id));
        });
        await t.check('looking at every control changes nothing', async () => {
            assert.ok(themes.includes('glass-test') && themes.includes('gaps-test'), 'the two test themes are there');
            for (const id of ['kawaii-light', 'glass-test', 'gaps-test']) {
                await open(id);
                const before = await page.evaluate(() => JSON.stringify(ThemeCustomizer.workingTheme));
                for (const panel of ['backgrounds', 'colors', 'syntax', 'advanced']) {
                    await page.locator(`[data-tcf-panel="${panel}"]`).click();
                    const stops = await page.evaluate(() => {
                        const all = [...document.querySelectorAll('.theme-customizer-view input, .theme-customizer-view select, .theme-customizer-view textarea')].filter(el => el.getClientRects().length && !el.disabled);
                        for (const el of all) { el.focus(); el.blur(); }
                        all[0]?.focus();
                        return all.length;
                    });
                    for (let i = 0; i < Math.min(stops, 40); i++) await page.keyboard.press('Tab');
                }
                assert.deepEqual(await page.evaluate(() => [JSON.stringify(ThemeCustomizer.workingTheme), ThemeCustomizer.dirty, document.querySelector('[data-tcf-action="undo"]').disabled]), [before, false, true], id);
            }
        });
        await t.check('every colour row: picked, typed, refused and put back', async () => {
            for (const id of ['kawaii-dark', 'kawaii-light', 'sakura', 'glass-test', 'gaps-test']) {
                await open(id);
                const problems = await page.evaluate(({ picked, typed }) => {
                    const bad = [], view = ThemeCustomizer.view.element, model = () => ThemeCustomizer.workingTheme;
                    const hexOf = value => ThemeManager._monacoColor(String(value ?? ''));
                    const send = (el, value) => { el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
                    ThemeCustomizer.selectPanel('colors');
                    const keys = [...view.querySelectorAll('[data-tcf-token-row]')].map(row => row.dataset.key);
                    for (const key of keys) {
                        const row = () => view.querySelector(`[data-tcf-token-row][data-key="${key}"]`);
                        const note = (what, got) => bad.push(`${key}: ${what} (${got})`);
                        const start = JSON.stringify(model());
                        const alpha = hexOf(row().querySelector('[data-tcf-token-input]').value).slice(7), keep = alpha === '00' ? '' : alpha;
                        send(row().querySelector('[data-tcf-color-picker]'), picked);
                        if (hexOf(model().colors[key]) !== picked + keep) note('picked', model().colors[key]);
                        const paint = getComputedStyle(row().querySelector('.tcf-swatch')).getPropertyValue('--tcf-swatch').trim();
                        if (hexOf(paint) !== picked + keep) note('swatch', paint);
                        const revert = row().querySelector('[data-tcf-action="revert"]');
                        if (revert.hidden) note('no Revert', ''); else revert.click();
                        if (JSON.stringify(model()) !== start) note('Revert left something', model().colors[key]);
                        if (!row().querySelector('[data-tcf-action="revert"]').hidden) note('Revert stays', '');
                        for (const text of [typed[keys.indexOf(key) % typed.length]]) {
                            send(row().querySelector('[data-tcf-token-input]'), text);
                            if (hexOf(model().colors[key]) !== hexOf(text)) note('typed ' + text, model().colors[key]);
                        }
                        const good = JSON.stringify(model());
                        for (const text of ['', '#12', 'url(x)', 'red;', '<b>', '12px']) {
                            const input = row().querySelector('[data-tcf-token-input]');
                            send(input, text);
                            if (JSON.stringify(model()) !== good) { note('took ' + text, model().colors[key]); break; }
                            if (input.getAttribute('aria-invalid') !== 'true') note('no warning for ' + text, '');
                        }
                        ThemeCustomizer.revertToken(key);
                        if (JSON.stringify(model()) !== start) note('Revert after typing left something', model().colors[key]);
                    }
                    if (keys.length < 40) bad.push(`only ${keys.length} rows`);
                    ThemeCustomizer.selectPanel('syntax');
                    const names = [...view.querySelectorAll('[data-tcf-syntax-picker]')].map(el => el.dataset.syntaxKey);
                    for (const name of names) {
                        const start = JSON.stringify(model());
                        send(view.querySelector(`[data-tcf-syntax-picker][data-syntax-key="${name}"]`), picked);
                        if (hexOf(ThemeCustomizer.codeColor(model(), name)) !== picked) bad.push(`code ${name}: ${ThemeCustomizer.codeColor(model(), name)}`);
                        view.querySelector(`[data-tcf-syntax-picker][data-syntax-key="${name}"]`).closest('.tcf-token-row').querySelector('[data-tcf-action="revert"]').click();
                        if (JSON.stringify(model()) !== start) bad.push(`code ${name}: Revert left something`);
                    }
                    if (names.length < 8) bad.push(`only ${names.length} code rows`);
                    return bad;
                }, { picked: `#${hex(whole(254))}${hex(whole(255))}${hex(whole(255))}`, typed: ['#1a2b3c', '#1a2b3c80', 'rgba(9, 8, 7, 0.5)', 'hsl(200 50% 40%)', 'tomato'] });
                assert.deepEqual(problems, [], id);
            }
        });
        await t.check('the search finds every row by its name, in every language', async () => {
            await open('kawaii-dark');
            for (const lang of ['en', 'vi', 'zh-CN']) {
                const lost = await page.evaluate(lang => {
                    I18n.setLanguage(lang);
                    const out = [], view = ThemeCustomizer.view.element, search = view.querySelector('[data-tcf-search]');
                    const find = text => { search.value = text; search.dispatchEvent(new Event('input', { bubbles: true })); };
                    for (const [panel, rows] of [['colors', '[data-tcf-color-list] .tcf-token-row'], ['syntax', '[data-tcf-panel-view="syntax"] .tcf-token-row']]) {
                        ThemeCustomizer.selectPanel(panel);
                        find('');
                        // Just drawn, so the names are still the English ones.
                        const keyOf = row => row.dataset.key || row.dataset.syntaxKey || row.querySelector('[data-syntax-key]').dataset.syntaxKey;
                        const words = [...view.querySelectorAll(rows)].map(row => [keyOf(row), row.querySelector('.tcf-token-name').textContent]);
                        if (words.length < 8) out.push(`${panel}: only ${words.length} rows`);
                        for (const [key, name] of words) for (const text of [name, I18n.t(name)]) {
                            find(text.toUpperCase());
                            if (![...view.querySelectorAll(rows)].some(row => keyOf(row) === key)) out.push(`${panel}: ${text}`);
                        }
                        find('');
                    }
                    return out;
                }, lang);
                assert.deepEqual(lost, [], lang);
            }
            await page.evaluate(() => I18n.setLanguage('en'));
        });
        await t.check('a colour is read as the browser paints it, however it is written', async () => {
            const samples = Array.from({ length: 600 }, () => {
                const [r, g, b] = [whole(255), whole(255), whole(255)], a = whole(100) / 100, [h, s, l] = [whole(359), whole(100), whole(100)];
                return [`#${hex(r)}${hex(g)}${hex(b)}`, `#${hex(r)}${hex(g)}${hex(b)}${hex(whole(255))}`, `#${hex(r)[0]}${hex(g)[0]}${hex(b)[0]}`, `rgb(${r}, ${g}, ${b})`, `rgba(${r},${g},${b},${a})`,
                    `rgb(${r} ${g} ${b} / ${whole(100)}%)`, `hsl(${h}, ${s}%, ${l}%)`, `hsla(${h}, ${s}%, ${l}%, ${a})`, `oklch(0.${whole(9)} 0.1 ${h})`, ['red', 'TOMATO', 'transparent', 'rebeccapurple'][whole(3)]][whole(9)];
            });
            const wrong = await page.evaluate(samples => {
                const ctx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
                // Two grounds give the colour and its share without the rounding of a see-through pixel.
                const over = (color, ground) => { ctx.fillStyle = ground; ctx.fillRect(0, 0, 1, 1); ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3); };
                return samples.filter(text => {
                    const read = ThemeManager._monacoColor(text);
                    return !/^#(?:[\da-f]{6}|[\da-f]{8})$/.test(read) || ['#000', '#fff'].some(ground => over(text, ground).some((v, i) => Math.abs(v - over(read, ground)[i]) > 2));
                });
            }, samples);
            assert.deepEqual(wrong, []);
        });
        await t.check('what the app draws in the colours of a theme can be read, in every built-in theme', async () => {
            const pale = await page.evaluate(async themes => {
                const bad = [];
                const light = color => { const hex = ThemeManager._monacoColor(color); const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
                const contrast = (a, b) => { const [x, y] = [light(a), light(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
                const need = (what, a, b, least) => { const c = contrast(a, b); if (!(c >= least)) bad.push(`${what}: ${a} on ${b} is ${c.toFixed(2)}`); };
                await ThemeCustomizer.close(true);
                for (const id of themes) {
                    applyTheme(id);
                    const theme = ThemeManager.getEffectiveTheme(id), popup = ThemeManager._editorPopupColors(theme);
                    for (const [text, back] of [['menu.foreground', 'menu.background'], ['menu.selectionForeground', 'menu.selectionBackground'], ['input.foreground', 'input.background'], ['editorHoverWidget.foreground', 'editorHoverWidget.background']]) need(`${id} ${text}`, popup[text], popup[back], 3);
                    const style = getComputedStyle(document.documentElement);
                    const editorText = style.getPropertyValue('--editor-fg').trim() || style.getPropertyValue('--text-primary').trim();
                    need(`${id} text on the editor colour`, editorText, theme.colors.editorBg, 3);
                    for (const type of ['success', 'error', 'warning', 'info', 'system', 'input']) need(`${id} terminal ${type}`, terminalMessageColor(type), style.getPropertyValue('--terminal-bg').trim(), 2.5);
                }
                return bad;
            }, themes.filter(id => !/-test$/.test(id)));
            assert.deepEqual(pale, []);
        });
        await t.check('no page errors', async () => assert.deepEqual(pageErrors, []));
    } finally {
        await close();
    }
    t.finish();
}
main().catch(e => { console.error(e); process.exit(1); });
