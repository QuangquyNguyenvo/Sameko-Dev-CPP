'use strict';

/**
 * The gate for community themes: what a stranger's theme may hold, and nothing else.
 *
 * It never passes its input on. It builds a new theme from the values it recognises, so anything
 * it does not know cannot get through. What it lets by is colours, numbers, short plain text and
 * pictures, one of which may be a short silent video: nothing in it runs, and nothing in it names
 * another computer (a CSS url() in a colour would load a picture from a stranger's server every time
 * the theme is used).
 *
 * The same file runs in the app, before sharing and again before installing, and on the server
 * (theme-server/), so it needs neither Electron nor any package. What the server uses of it does
 * without Node's Buffer too.
 */

const FORMAT = 'sameko-theme';
const INDEX_FORMAT = 'sameko-theme-index';
const FORMAT_VERSION = 1;

const KB = 1024;
const MB = 1024 * KB;

/** The pictures of a theme: the names a theme gives them and their limits. */
const IMAGES = {
    appBackground: { file: 'app.webp', maxBytes: 4 * MB, maxSide: 2560 },
    editorBackground: { file: 'editor.webp', maxBytes: 3 * MB, maxSide: 2560 },
    thumb: { file: 'thumb.webp', maxBytes: 96 * KB, maxSide: 640 },
};
const BACKGROUNDS = ['appBackground', 'editorBackground'];
/** What the background of the window may be instead of a still picture. */
const VIDEO = { kind: 'appBackground', file: 'app.webm', maxBytes: 8 * MB, maxSide: 1920, maxMs: 20000, maxFrames: 1200 };

/** A shared file: the pictures as base64 and some room for the colours. */
const MAX_PACKAGE_BYTES = 16 * MB;
const MAX_INDEX_BYTES = 8 * MB;
const MAX_THEMES = 2000;

const TEXT = { name: 40, author: 30, description: 120 };
const MAX_TAGS = 3;
const EDITOR_COLORS = [
    'background', 'foreground', 'lineHighlight', 'selection', 'cursor',
    'lineNumber', 'lineNumberActive', 'scrollbar', 'scrollbarHover', 'scrollbarActive',
];
const SYNTAX = ['comment', 'keyword', 'string', 'escape', 'number', 'type', 'function', 'variable', 'operator', 'bracket'];
const MAX_BRACKET_PAIRS = 6;
/** Looks that component CSS knows by name (@container style(--component-style: …)). */
const COMPONENT_STYLES = ['kawaii-light', 'sakura', 'nord'];
/** Without these the app falls back to colours of its own, which may not be readable on the theme's. */
const REQUIRED_COLORS = ['accent', 'textPrimary', 'textSecondary', 'bgPanel', 'editorBg'];
const REQUIRED_EDITOR = ['background', 'foreground'];

const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_ID = 40;
// Folder names Windows cannot create.
const RESERVED_ID = /^(?:con|prn|aux|nul|com\d|lpt\d)$/;
const SHA256 = /^[0-9a-f]{64}$/;

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const SYNTAX_COLOR = /^#?(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const ALPHA = '(?:0|1|0?\\.\\d{1,6}|1\\.0{1,6})';
const RGB = `rgba?\\(\\s*\\d{1,3}\\s*,\\s*\\d{1,3}\\s*,\\s*\\d{1,3}\\s*(?:,\\s*${ALPHA}\\s*)?\\)`;
const RGB_COLOR = new RegExp(`^${RGB}$`, 'i');
const LENGTH = '-?\\d{1,3}(?:\\.\\d{1,3})?(?:px)?';
const SHADOW = new RegExp(`^(?:inset )?${LENGTH}(?: ${LENGTH}){1,3} (?:#[0-9a-f]{3,8}|${RGB})$`, 'i');
const POSITION = /^(?:left|center|right|\d{1,3}%)(?: (?:top|center|bottom|\d{1,3}%))?$/;
const RGB_CHANNELS = /^\d{1,3}, ?\d{1,3}, ?\d{1,3}$/;
const FONT_STYLES = ['', 'italic', 'bold', 'italic bold', 'bold italic'];

// Letters of any script, digits, emoji and everyday punctuation. Not in it: control characters
// (they can reverse or hide text) and what HTML and Markdown give a meaning to.
const PLAIN_TEXT = /^[\p{L}\p{M}\p{N}\p{Extended_Pictographic} .,'"!?&+()%:;~_\-‘’“”…–—·・，。！？、（）：；《》「」『』【】～]+$/u;
// Letters and marks that show nothing, such as the Hangul filler: a name could look empty or like
// another one. Only the one that turns a sign into an emoji (U+FE0F) stays.
const INVISIBLE = /(?!\uFE0F)\p{Default_Ignorable_Code_Point}/u;
const TOO_MANY_MARKS = /\p{M}{4,}/u;
const LINK = /[\p{L}\p{N}-]\.\p{L}{2,}/u;

const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
// RegExp.test() turns its argument into text, so ['#fff'] would pass for a colour.
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value);
const isColor = (value) => matches(HEX_COLOR, value) || (matches(RGB_COLOR, value) && value.length <= 64);

function isShadow(value) {
    if (typeof value !== 'string' || value.length > 240) return false;
    if (value === 'none') return true;
    const layers = value.split(/, ?(?![^(]*\))/);
    return layers.length <= 4 && layers.every(layer => SHADOW.test(layer));
}

/** [r, g, b, a] of a colour isColor() accepts (channels 0-255, alpha 0-1). */
function channels(color) {
    if (color.startsWith('#')) {
        let hex = color.slice(1);
        if (hex.length <= 4) hex = hex.replace(/./g, c => c + c);
        const at = (i) => parseInt(hex.slice(i, i + 2), 16);
        return [at(0), at(2), at(4), hex.length === 8 ? at(6) / 255 : 1];
    }
    const [r, g, b, a = 1] = color.match(/[\d.]+/g).map(Number);
    return [Math.min(255, r), Math.min(255, g), Math.min(255, b), a];
}

const over = (top, below) => [0, 1, 2].map(i => top[i] * top[3] + below[i] * (1 - top[3])).concat(1);

/** WCAG contrast of two opaque colours, 1 to 21. */
function contrast(a, b) {
    const light = (c) => {
        const [r, g, b2] = c.slice(0, 3).map(v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b2;
    };
    const [x, y] = [light(a), light(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
}

/** A theme whose text cannot be read leaves its user unable to find the way back. */
const MIN_CONTRAST = 2.5;

/** The folder name for a theme's name ("Hoa Anh Đào" -> "hoa-anh-dao"), or '' when no Latin letter is in it. */
function slugOf(name) {
    const slug = (typeof name === 'string' ? name : '').normalize('NFKD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd')
        .toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, MAX_ID).replace(/^-+|-+$/g, '');
    return isId(slug) ? slug : '';
}

function isId(id) {
    return matches(ID, id) && id.length <= MAX_ID && !RESERVED_ID.test(id);
}

const ascii = (bytes, from, to) => String.fromCharCode(...bytes.subarray(from, to));
const viewOf = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/**
 * The size of a still, lossy, opaque WebP that holds nothing else, or an Error saying what is
 * wrong. One kind of picture, the plainest one, keeps what a stranger can feed the decoder small;
 * the app re-encodes every picture to it before sharing (theme-share.js), so honest themes pass.
 */
function checkImage(bytes, kind) {
    const limit = own(IMAGES, kind) ? IMAGES[kind] : null;
    if (!limit) throw new Error('unknown picture');
    if (!(bytes instanceof Uint8Array) || bytes.length < 30) throw new Error('not a WebP picture');
    if (bytes.length > limit.maxBytes) throw new Error('picture too large');
    if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 16) !== 'WEBPVP8 ') throw new Error('not a plain WebP picture');
    const view = viewOf(bytes);
    // The one chunk fills the file: nothing is hidden behind the picture.
    const chunk = view.getUint32(16, true);
    if (view.getUint32(4, true) !== bytes.length - 8 || 20 + chunk + (chunk & 1) !== bytes.length) {
        throw new Error('picture has other data in it');
    }
    const keyFrame = (bytes[20] & 1) === 0;
    if (!keyFrame || bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) throw new Error('damaged picture');
    const width = view.getUint16(26, true) & 0x3fff;
    const height = view.getUint16(28, true) & 0x3fff;
    if (Math.min(width, height) < 16 || Math.max(width, height) > limit.maxSide) throw new Error('picture has the wrong size');
    return { width, height };
}

/**
 * A WebP reduced to its picture, as checkImage() wants it: Chromium's encoder adds a colour
 * profile. Anything else comes back as it was, for checkImage() to refuse.
 */
function plainWebp(bytes) {
    if (bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 16) !== 'WEBPVP8X') return bytes;
    for (let at = 12, end; at + 8 <= bytes.length; at = end) {
        const size = bytes.readUInt32LE(at + 4);
        end = at + 8 + size + (size & 1);
        if (bytes.toString('latin1', at, at + 4) !== 'VP8 ') continue;
        const header = Buffer.from('RIFF\0\0\0\0WEBP', 'latin1');
        header.writeUInt32LE(4 + end - at, 4);
        return Buffer.concat([header, bytes.subarray(at, end)]);
    }
    return bytes;
}

// ---------------------------------------------------------------- the video
// One shape of WebM and no other: a fixed head, then one cluster of VP9 frames. The app encodes every
// video or GIF anew and this file wraps it, so an honest video always has it, and checkVideo() only
// has to compare. Sound, subtitles, attachments, tags or anything else has no place to be in.

const element = (id, ...parts) => {
    const body = parts.flat();
    if (body.length > 126) throw new Error('needs a longer size');
    return [...id, 0x80 | body.length, ...body];
};
const letters = (text) => [...text].map(letter => letter.charCodeAt(0));
/** `value` in `count` bytes, the largest first. */
const big = (value, count) => Array.from({ length: count }, (_, i) => Math.floor(value / 256 ** (count - 1 - i)) % 256);
const longSize = (value) => [0x01, ...big(value, 7)];

const BLOCK_HEAD = 9;   // id, size in 4 bytes, track, time in 2, flags

/** Everything before the first frame. */
function videoHead({ width, height, duration }, blockBytes) {
    const time = new Uint8Array(8);
    viewOf(time).setFloat64(0, duration);
    const about = [
        ...element([0x15, 0x49, 0xa9, 0x66],
            element([0x2a, 0xd7, 0xb1], big(1000000, 3)),   // times are in milliseconds
            element([0x44, 0x89], ...time), element([0x4d, 0x80], letters('Sameko')), element([0x57, 0x41], letters('Sameko'))),
        ...element([0x16, 0x54, 0xae, 0x6b],
            element([0xae], element([0xd7], 1), element([0x73, 0xc5], 1), element([0x83], 1), element([0x9c], 0),
                element([0x86], letters('V_VP9')), element([0xe0], element([0xb0], big(width, 2)), element([0xba], big(height, 2))))),
    ];
    const start = element([0xe7], 0);
    const cluster = [0x1f, 0x43, 0xb6, 0x75, ...longSize(start.length + blockBytes), ...start];
    return Uint8Array.from([
        ...element([0x1a, 0x45, 0xdf, 0xa3],
            element([0x42, 0x86], 1), element([0x42, 0xf7], 1), element([0x42, 0xf2], 4), element([0x42, 0xf3], 8),
            element([0x42, 0x82], letters('webm')), element([0x42, 0x87], 4), element([0x42, 0x85], 2)),
        0x18, 0x53, 0x80, 0x67, ...longSize(about.length + cluster.length + blockBytes), ...about, ...cluster,
    ]);
}

/** Where the three values of a head stand in it: the places that change with them. */
const HEAD = (() => {
    const base = { width: 0, height: 0, duration: 0 };
    const zero = videoHead(base, 0);
    const at = (key, value) => videoHead({ ...base, [key]: value }, 0).findIndex((byte, i) => byte !== zero[i]);
    return { bytes: zero.length, width: at('width', 0xffff), height: at('height', 0xffff), duration: at('duration', -1) };
})();

/** The size a VP9 key frame gives, null for another frame. */
function vp9KeySize(data) {
    if (data.length < 1 || (data[0] & 0xf0) !== 0x80) throw new Error('damaged video');   // profile 0
    if (data[0] & 0x0c) return null;
    if (data.length < 10 || data[1] !== 0x49 || data[2] !== 0x83 || data[3] !== 0x42) throw new Error('damaged video');
    return {
        width: ((data[4] & 15) << 12 | data[5] << 4 | data[6] >> 4) + 1,
        height: ((data[6] & 15) << 12 | data[7] << 4 | data[8] >> 4) + 1,
    };
}

/**
 * Wrap encoded frames into the one kind of WebM checkVideo() takes.
 * @param {{width: number, height: number, duration: number, frames: {time: number, data: Uint8Array}[]}} video
 *   times in whole milliseconds
 * @returns {Uint8Array}
 */
function writeVideo({ width, height, duration, frames }) {
    const blockBytes = frames.reduce((sum, { data }) => sum + BLOCK_HEAD + data.length, 0);
    const out = new Uint8Array(HEAD.bytes + blockBytes);
    out.set(videoHead({ width, height, duration }, blockBytes));
    let at = HEAD.bytes;
    for (const { time, data } of frames) {
        out.set([0xa3, ...big(0x10000000 + 4 + data.length, 4), 0x81, ...big(time, 2), vp9KeySize(data) ? 0x80 : 0], at);
        out.set(data, at + BLOCK_HEAD);
        at += BLOCK_HEAD + data.length;
    }
    return out;
}

/** The size and length of a video that is exactly what writeVideo() makes, or an Error saying what is wrong. */
function checkVideo(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length <= HEAD.bytes) throw new Error('not a plain WebM video');
    if (bytes.length > VIDEO.maxBytes) throw new Error('video too large');
    const view = viewOf(bytes);
    const about = { width: view.getUint16(HEAD.width), height: view.getUint16(HEAD.height), duration: view.getFloat64(HEAD.duration) };
    if (videoHead(about, bytes.length - HEAD.bytes).some((byte, i) => byte !== bytes[i])) throw new Error('not a plain WebM video');
    const { width, height, duration } = about;
    if (Math.min(width, height) < 16 || Math.max(width, height) > VIDEO.maxSide) throw new Error('video has the wrong size');
    if (!Number.isInteger(duration) || duration < 1 || duration > VIDEO.maxMs) throw new Error('video is too long');
    let count = 0;
    let last = -1;
    for (let at = HEAD.bytes; at < bytes.length; count++) {
        if (at + BLOCK_HEAD >= bytes.length || bytes[at] !== 0xa3) throw new Error('video has other data in it');
        const size = view.getUint32(at + 1) - 0x10000000;
        const end = at + 5 + size;
        if (size < 5 || end > bytes.length || bytes[at + 5] !== 0x81) throw new Error('video has other data in it');
        const time = view.getUint16(at + 6);
        const key = vp9KeySize(bytes.subarray(at + BLOCK_HEAD, end));
        if (bytes[at + 8] !== (key ? 0x80 : 0) || (count === 0 && (!key || time !== 0))) throw new Error('damaged video');
        if (time <= last || time >= duration) throw new Error('damaged video');
        if (key && (key.width !== width || key.height !== height)) throw new Error('video has the wrong size');
        last = time;
        at = end;
    }
    if (count < 2 || count > VIDEO.maxFrames) throw new Error('video has too few or too many frames');
    return about;
}

/** The name a picture of a theme is filed under: its background may be a video. */
const fileOf = (theme, kind) => (kind === VIDEO.kind && theme.colors[kind] === VIDEO.file ? VIDEO.file : IMAGES[kind].file);
const limitOf = (theme, kind) => (fileOf(theme, kind) === VIDEO.file ? VIDEO : IMAGES[kind]);

/** Check a picture as what the theme says it is. */
function checkPicture(bytes, kind, theme) {
    return own(IMAGES, kind) && fileOf(theme, kind) === VIDEO.file ? checkVideo(bytes) : checkImage(bytes, kind);
}

/**
 * @param {object} options
 * @param {object} options.definitions ThemeTokens.definitions: the colours and numbers a theme may set
 * @param {string[]} options.tags the names in ThemeTokens.tags, the only words a theme can be tagged with
 * @param {string[]} options.bundled pictures and videos that come with the app, which a theme may name
 */
function createThemePackage({ definitions, tags, bundled }) {
    const bundledFiles = new Set(bundled);

    /**
     * The theme rebuilt from what was recognised, and what was wrong with the rest.
     * @param {object} input
     * @param {object} [options]
     * @param {boolean} [options.allowUnknown] skip unknown names instead of reporting them: a theme
     *   made with a newer app, read by an older one
     * @returns {{theme: object, problems: string[]}}
     */
    function checkTheme(input, { allowUnknown = false } = {}) {
        const problems = [];
        const bad = (where, what) => { problems.push(`${where} ${what}`); };
        const unknown = (where) => { if (!allowUnknown) bad(where, 'is not allowed'); };
        if (!isObject(input)) return { theme: null, problems: ['the theme is not an object'] };
        for (const key of Object.keys(input)) {
            if (!['name', 'author', 'description', 'type', 'tags', 'colors', 'editor'].includes(key)) unknown(shown(key));
        }

        const text = (key, required) => {
            const value = own(input, key) ? input[key] : '';
            if (typeof value !== 'string') { bad(key, 'is not text'); return ''; }
            if (!value) { if (required) bad(key, 'is missing'); return ''; }
            if ([...value].length > TEXT[key]) bad(key, 'is too long');
            else if (LINK.test(value) || value.includes('://')) bad(key, 'has a link in it');
            else if (value !== value.normalize('NFC') || value !== value.trim() || /\s{2}/.test(value)
                || !PLAIN_TEXT.test(value) || INVISIBLE.test(value) || TOO_MANY_MARKS.test(value)) {
                const sign = [...value].find(char => /[\p{P}\p{S}]/u.test(char) && !PLAIN_TEXT.test(char));
                bad(key, 'has characters that are not allowed' + (sign ? ': ' + sign : ''));
            }
            else return value;
            return '';
        };
        const theme = { name: text('name', true), author: text('author', true), description: text('description', false) };
        theme.type = input.type;
        if (input.type !== 'dark' && input.type !== 'light') { bad('type', 'is neither dark nor light'); theme.type = 'dark'; }

        theme.tags = [];
        const given = own(input, 'tags') ? input.tags : [];
        if (!Array.isArray(given) || given.length > MAX_TAGS || !given.every(tag => typeof tag === 'string')) bad('tags', 'has a value that is not allowed');
        else if (!given.length) bad('tags', 'is missing');
        else {
            for (const tag of given) if (!tags.includes(tag)) unknown('tags.' + shown(tag));
            theme.tags = tags.filter(tag => given.includes(tag));
        }

        theme.colors = {};
        const colors = own(input, 'colors') ? input.colors : null;
        if (!isObject(colors)) bad('colors', 'is missing');
        else {
            for (const key of Object.keys(colors)) {
                if (key !== 'appOverlay' && !own(definitions, key)) unknown('colors.' + shown(key));
            }
            // In the definitions' order, so the same theme always gives the same file.
            for (const key of ['appOverlay', ...Object.keys(definitions)]) {
                if (!own(colors, key)) continue;
                const value = colors[key];
                if (validToken(key, value)) theme.colors[key] = value;
                else bad('colors.' + key, 'has a value that is not allowed');
            }
            for (const key of REQUIRED_COLORS) if (!own(colors, key)) bad('colors.' + key, 'is missing');
        }

        theme.editor = {};
        const editor = own(input, 'editor') ? input.editor : null;
        if (!isObject(editor)) bad('editor', 'is missing');
        else checkEditor(editor, theme.editor, bad, unknown);

        if (!problems.length) for (const [where, ratio] of unreadable(theme)) {
            bad(where, `is too hard to read on its background (contrast ${ratio.toFixed(1)}, needs ${MIN_CONTRAST})`);
        }
        return { theme, problems };
    }

    function validToken(key, value) {
        if (key === 'appOverlay') return value === 'none' || matches(RGB_CHANNELS, value);
        const within = (max) => typeof value === 'number' && value >= 0 && value <= max;
        switch (definitions[key].type) {
            case 'color': return isColor(value);
            case 'opacity': case 'blur': return within(100);
            case 'brightness': return within(200);
            case 'position': return matches(POSITION, value);
            case 'image': return typeof value === 'string'
                && (value === '' || value === IMAGES[key]?.file || (key === VIDEO.kind && value === VIDEO.file) || bundledFiles.has(value));
            case 'raw': return key === 'componentStyle' ? COMPONENT_STYLES.includes(value) : isShadow(value);
            default: return false;
        }
    }

    function checkEditor(editor, out, bad, unknown) {
        for (const key of Object.keys(editor)) {
            if (!['base', 'inherit', 'bracketPairs', 'syntax', ...EDITOR_COLORS].includes(key)) unknown('editor.' + shown(key));
        }
        if (editor.base === 'vs' || editor.base === 'vs-dark') out.base = editor.base;
        else bad('editor.base', 'is neither vs nor vs-dark');
        if (own(editor, 'inherit')) {
            if (typeof editor.inherit === 'boolean') out.inherit = editor.inherit;
            else bad('editor.inherit', 'has a value that is not allowed');
        }
        for (const key of EDITOR_COLORS) {
            if (!own(editor, key)) { if (REQUIRED_EDITOR.includes(key)) bad('editor.' + key, 'is missing'); continue; }
            if (isColor(editor[key])) out[key] = editor[key];
            else bad('editor.' + key, 'has a value that is not allowed');
        }
        if (own(editor, 'bracketPairs')) {
            const pairs = editor.bracketPairs;
            if (Array.isArray(pairs) && pairs.length <= MAX_BRACKET_PAIRS && pairs.every(isColor)) out.bracketPairs = [...pairs];
            else bad('editor.bracketPairs', 'has a value that is not allowed');
        }
        out.syntax = {};
        if (!isObject(editor.syntax)) { bad('editor.syntax', 'is missing'); return; }
        for (const key of Object.keys(editor.syntax)) if (!SYNTAX.includes(key)) unknown('editor.syntax.' + shown(key));
        for (const key of SYNTAX) {
            if (!own(editor.syntax, key)) continue;
            const entry = editor.syntax[key];
            const where = 'editor.syntax.' + key;
            if (!isObject(entry) || !matches(SYNTAX_COLOR, entry.color)
                || (own(entry, 'fontStyle') && !FONT_STYLES.includes(entry.fontStyle))) {
                bad(where, 'has a value that is not allowed');
                continue;
            }
            for (const part of Object.keys(entry)) if (part !== 'color' && part !== 'fontStyle') unknown(`${where}.${shown(part)}`);
            out.syntax[key] = { color: entry.color, ...(entry.fontStyle ? { fontStyle: entry.fontStyle } : {}) };
        }
    }

    /** [what, contrast] of text the theme's own colours leave unreadable. */
    function unreadable({ type, colors, editor }) {
        const page = type === 'light' ? [255, 255, 255, 1] : [0, 0, 0, 1];
        const solid = (...layers) => layers.filter(Boolean).reduceRight((below, color) => over(channels(color), below), page);
        const base = colors.bgOceanDark || colors.bgBase || colors.editorBg;
        const panel = solid(colors.bgPanel, colors.editorBg, base);
        const code = solid(editor.background, colors.editorBg, base);
        const pairs = [
            ['colors.textPrimary', colors.textPrimary, panel],
            ['colors.textSecondary', colors.textSecondary, panel],
            ['editor.foreground', editor.foreground, code],
            ['colors.btnPrimaryText', colors.btnPrimaryText || colors.buttonTextOnAccent,
                solid(colors.btnPrimaryBg || colors.accent, colors.editorBg, base)],
        ];
        return pairs.filter(([, color]) => color)
            .map(([where, color, back]) => [where, contrast(over(channels(color), back), back)])
            .filter(([, ratio]) => ratio < MIN_CONTRAST);
    }

    /** What is wrong between a checked theme and the pictures that came with it. */
    function checkPictures(theme, has) {
        const problems = [];
        for (const key of BACKGROUNDS) {
            const named = theme.colors[key] === fileOf(theme, key);
            if (named && !has(key)) problems.push(`the picture of ${key} is missing`);
            if (!named && has(key)) problems.push(`the picture of ${key} is not used`);
        }
        const needsThumb = theme.colors.appBackground === fileOf(theme, 'appBackground');
        if (needsThumb && !has('thumb')) problems.push('the small picture is missing');
        if (!needsThumb && has('thumb')) problems.push('the small picture is not used');
        return problems;
    }

    /**
     * Read a shared theme file.
     * @param {string|Buffer} source
     * @returns {{theme: object|null, images: Object<string, Buffer>, problems: string[]}}
     */
    function readPackage(source) {
        const fail = (...problems) => ({ theme: null, images: {}, problems });
        if (Buffer.byteLength(source) > MAX_PACKAGE_BYTES) return fail('the file is too large');
        let file;
        try { file = JSON.parse(source.toString()); } catch (_) { return fail('the file is not a Sameko theme'); }
        if (!isObject(file) || file.format !== FORMAT) return fail('the file is not a Sameko theme');
        if (file.formatVersion !== FORMAT_VERSION) return fail('the file was made with another version of Sameko Dev C++');
        const { theme, problems } = checkTheme(file.theme);
        for (const key of Object.keys(file)) {
            if (!['format', 'formatVersion', 'theme', 'images'].includes(key)) problems.push(`${shown(key)} is not allowed`);
        }
        const images = {};
        if (own(file, 'images') && !isObject(file.images)) problems.push('images has a value that is not allowed');
        for (const [kind, data] of Object.entries(isObject(file.images) ? file.images : {})) {
            if (!own(IMAGES, kind)) { problems.push(`images.${shown(kind)} is not allowed`); continue; }
            const bytes = theme && typeof data === 'string' && data.length <= limitOf(theme, kind).maxBytes * 1.4 ? Buffer.from(data, 'base64') : null;
            // Decoding skips what is not base64; the same text must come back.
            if (!bytes || bytes.toString('base64') !== data) { problems.push(`images.${kind} is damaged or too large`); continue; }
            try { checkPicture(bytes, kind, theme); images[kind] = bytes; } catch (error) { problems.push(`images.${kind}: ${error.message}`); }
        }
        if (!problems.length) problems.push(...checkPictures(theme, kind => own(images, kind)));
        return problems.length ? fail(...problems) : { theme, images, problems };
    }

    /** The shared file of a theme. Throws an Error with `problems` when it would not pass the gate. */
    function writePackage(theme, images) {
        const data = Object.fromEntries(Object.entries(images).map(([kind, bytes]) => [kind, bytes.toString('base64')]));
        const text = JSON.stringify({ format: FORMAT, formatVersion: FORMAT_VERSION, theme, images: data }, null, 1);
        const checked = readPackage(text);
        if (checked.problems.length) throw Object.assign(new Error('The theme cannot be shared'), { problems: checked.problems });
        return text;
    }

    /**
     * Read the list of published themes. An entry with anything wrong is left out, so one bad theme
     * never hides the rest.
     * @param {string|Buffer} source
     * @returns {{themes: object[], dropped: number}}
     */
    function readIndex(source) {
        if (Buffer.byteLength(source) > MAX_INDEX_BYTES) throw new Error('the list is too large');
        const file = JSON.parse(source.toString());
        if (!isObject(file) || file.format !== INDEX_FORMAT || !Array.isArray(file.themes)) throw new Error('not a theme list');
        if (file.formatVersion !== FORMAT_VERSION) throw Object.assign(new Error('newer list'), { code: 'newer' });
        const themes = [];
        const seen = new Set();
        for (const entry of file.themes.slice(0, MAX_THEMES)) {
            const clean = readIndexEntry(entry);
            if (!clean || seen.has(clean.id)) continue;
            seen.add(clean.id);
            themes.push(clean);
        }
        const down = (Array.isArray(file.down) ? file.down : []).slice(0, MAX_THEMES)
            .filter(one => isObject(one) && isId(one.id) && Number.isSafeInteger(one.at)).map(({ id, at }) => ({ id, at }));
        return { themes, down, dropped: file.themes.length - themes.length };
    }

    /**
     * The hash and size of each picture of a checked theme, without what is not known; null when
     * they are no such list or do not fit the theme.
     */
    function readListed(theme, listed) {
        if (!isObject(listed)) return null;
        const images = {};
        for (const kind of Object.keys(IMAGES)) {
            if (!own(listed, kind)) continue;
            const { sha256, bytes } = listed[kind] || {};
            if (!matches(SHA256, sha256) || !Number.isInteger(bytes) || bytes < 1 || bytes > limitOf(theme, kind).maxBytes) return null;
            images[kind] = { sha256, bytes };
        }
        return checkPictures(theme, kind => own(images, kind)).length ? null : images;
    }

    function readIndexEntry(entry) {
        if (!isObject(entry) || !isId(entry.id) || !matches(SHA256, entry.rev) || !isObject(entry.images)) return null;
        const { theme, problems } = checkTheme(entry.theme, { allowUnknown: true });
        if (problems.length) return null;
        const images = readListed(theme, entry.images);
        if (!images) return null;
        const added = matches(/^\d{4}-\d{2}-\d{2}$/, entry.added) ? entry.added : '';
        return { id: entry.id, rev: entry.rev, added, theme, images };
    }

    return { checkTheme, checkPicture, checkPictures, readListed, readPackage, writePackage, readIndex };
}

/** A name from the input, made safe to show. */
function shown(key) {
    const text = String(key).replace(/[^\w.-]/g, '?');
    return text.length > 40 ? text.slice(0, 40) + '…' : text;
}

module.exports = {
    FORMAT, INDEX_FORMAT, FORMAT_VERSION, IMAGES, VIDEO, BACKGROUNDS, COMPONENT_STYLES, TEXT, MAX_TAGS, MIN_CONTRAST,
    MAX_PACKAGE_BYTES, MAX_INDEX_BYTES,
    createThemePackage, checkImage, checkVideo, checkPicture, writeVideo, fileOf, plainWebp, slugOf, isId, isColor,
};
