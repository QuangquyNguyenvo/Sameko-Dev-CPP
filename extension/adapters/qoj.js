/*
 * QOJ.ac adapter (a UOJ-based judge). Written from real pages saved in test/fixtures/qoj/.
 *
 * Problems come in three shapes:
 *   - an HTML statement (article.uoj-article) whose samples are <pre> blocks under headings
 *     such as "Input 1" / "SAMPLE OUTPUT:" / "样例 1 输入";
 *   - a PDF statement (iframe#statements-pdf) with an "Attachments" tab: a zip at
 *     /download.php?type=problem&id=<id> holding ex_1.in / ex_1.ans …, downloadable without
 *     logging in. completeProblem() reads the samples from it;
 *   - a PDF statement without attachments: the samples exist only in the PDF, so the problem is
 *     sent without tests.
 *
 * Submitting is not supported yet: the submission pages need a login and were not saved, so
 * submitUrl() returns null and the worker reports "submitting is not supported".
 */
(function (root) {
    'use strict';

    const A = root.SamekoAdapters;
    const PROBLEM_PATH = /^\/(?:contest\/(\d+)\/)?problem\/(\d+)(?:\/statement\/[A-Za-z_]+)?\/?$/;

    // Attachments larger than this are not downloaded (some hold sample files of 10 MB).
    const MAX_ZIP_BYTES = 8 * 1024 * 1024;
    const MAX_TEST_BYTES = 2 * 1024 * 1024;
    const MAX_TESTS = 30;

    function parse(url) {
        try { return new URL(url); } catch (_) { return null; }
    }

    const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');

    function ensureNewline(s) {
        const t = String(s || '').replace(/\r\n/g, '\n');
        return t.endsWith('\n') ? t : t + '\n';
    }

    /** A sample block's text: <pre> keeps its line breaks; the blank first line USACO uses goes. */
    function sampleText(pre) {
        return ensureNewline(pre.textContent.replace(/^\r?\n/, ''));
    }

    const INPUT_LABEL = /input|输入|輸入|入力|ввод|wejście|entrada|^\s*in\s*$/i;
    const OUTPUT_LABEL = /output|输出|輸出|出力|вывод|wyjście|salida|answer|^\s*out\s*$/i;

    /** 'in', 'out' or null for a <pre>, from its class or the nearest heading before it. */
    function sampleSide(pre) {
        if (pre.classList.contains('in')) return 'in';
        if (pre.classList.contains('out')) return 'out';
        for (let el = pre.previousElementSibling; el; el = el.previousElementSibling) {
            if (el.tagName === 'PRE') return null;
            if (/^H[1-6]$/.test(el.tagName) || el.tagName === 'P' && el.querySelector('strong, b')) {
                const label = text(el);
                if (OUTPUT_LABEL.test(label)) return 'out';
                if (INPUT_LABEL.test(label)) return 'in';
                if (/^H[1-6]$/.test(el.tagName)) return null;
            }
        }
        return null;
    }

    /** Samples written in an HTML statement, paired input → output. */
    function htmlTests(article) {
        const pres = Array.from(article.querySelectorAll('pre'));
        if (!pres.length) return [];
        const sides = pres.map(sampleSide);
        const tests = [];
        if (sides.some(s => s)) {
            let input = null;
            pres.forEach((pre, i) => {
                if (sides[i] === 'in') input = sampleText(pre);
                else if (sides[i] === 'out' && input !== null) {
                    tests.push({ input, output: sampleText(pre) });
                    input = null;
                }
            });
        } else if (pres.length % 2 === 0) {
            for (let i = 0; i < pres.length; i += 2) tests.push({ input: sampleText(pres[i]), output: sampleText(pres[i + 1]) });
        }
        return tests;
    }

    /**
     * Sample tests in a QOJ attachment zip: every X.in with an X.ans or X.out, in natural order.
     * Reads the zip's central directory; entries are stored or deflated (DecompressionStream).
     * @param {ArrayBuffer} buffer
     * @returns {Promise<{input: string, output: string}[]>}
     */
    async function testsFromZip(buffer) {
        const view = new DataView(buffer);
        const bytes = new Uint8Array(buffer);
        let eocd = -1;
        for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
            if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
        }
        if (eocd < 0) return [];
        const count = view.getUint16(eocd + 10, true);
        let p = view.getUint32(eocd + 16, true);
        const files = new Map();
        const decoder = new TextDecoder('utf-8');
        for (let n = 0; n < count && p + 46 <= bytes.length; n++) {
            if (view.getUint32(p, true) !== 0x02014b50) break;
            const method = view.getUint16(p + 10, true);
            const compressed = view.getUint32(p + 20, true);
            const size = view.getUint32(p + 24, true);
            const nameLen = view.getUint16(p + 28, true);
            const extraLen = view.getUint16(p + 30, true);
            const commentLen = view.getUint16(p + 32, true);
            const local = view.getUint32(p + 42, true);
            const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
            p += 46 + nameLen + extraLen + commentLen;
            if (/\/$/.test(name) || !/\.(in|ans|out)$/i.test(name) || size > MAX_TEST_BYTES) continue;
            if (view.getUint32(local, true) !== 0x04034b50) continue;
            const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
            files.set(name.replace(/^.*\//, ''), { method, data: bytes.subarray(start, start + compressed) });
        }

        async function read(entry) {
            if (entry.method === 0) return decoder.decode(entry.data);
            if (entry.method !== 8 || typeof DecompressionStream === 'undefined') return null;
            const stream = new Blob([entry.data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
            return decoder.decode(await new Response(stream).arrayBuffer());
        }

        const stems = Array.from(files.keys())
            .filter(n => /\.in$/i.test(n))
            .map(n => n.replace(/\.in$/i, ''))
            .filter(s => files.has(s + '.ans') || files.has(s + '.out'))
            .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
            .slice(0, MAX_TESTS);
        const tests = [];
        for (const stem of stems) {
            const input = await read(files.get(stem + '.in'));
            const output = await read(files.get(stem + '.ans') || files.get(stem + '.out'));
            if (input === null || output === null) continue;
            tests.push({ input: ensureNewline(input), output: ensureNewline(output) });
        }
        return tests;
    }

    const adapter = {
        id: 'qoj',
        name: 'QOJ.ac',
        hosts: ['qoj.ac'],

        // ── pure: also runs in the worker ──────────────────────────────────────────────────
        classify(url) {
            const u = parse(url);
            if (!u) return { kind: 'other' };
            if (PROBLEM_PATH.test(u.pathname)) return { kind: 'problem' };
            return { kind: 'other' };
        },

        submitUrl() {
            return null;
        },

        // ── DOM: content script only ───────────────────────────────────────────────────────
        parseProblem(doc, url) {
            const u = parse(url);
            const m = u && PROBLEM_PATH.exec(u.pathname);
            const pane = doc.querySelector('#tab-statement');
            if (!m || !pane) return null;

            // Problem pages: <h1 class="page-header">#9000. Name</h1>; contest pages: a row of two
            // h1s, the contest's short name (in <small>) and "A. Name".
            const contestTitle = doc.querySelector('.page-header.row h1.text-center');
            const name = contestTitle
                ? text(contestTitle).replace(/^[A-Za-z0-9]+\.\s*/, '')
                : text(doc.querySelector('h1.page-header')).replace(/^#\d+\.\s*/, '');
            if (!name) return null;
            const contest = text(doc.querySelector('.page-header.row h1.text-left small'));

            const badge = (label) => {
                const el = Array.from(doc.querySelectorAll('.uoj-content .badge'))
                    .find(b => b.textContent.trim().toLowerCase().startsWith(label));
                return el ? text(el).replace(/^[^:]*:/, '') : '';
            };
            const memoryKb = A.parseMemoryKb(badge('memory limit'));
            const article = pane.querySelector('article.uoj-article');
            return {
                name,
                group: contest ? `QOJ.ac - ${contest}` : 'QOJ.ac',
                url: String(url).replace(/#.*$/, ''),
                timeLimit: A.parseTimeMs(badge('time limit')),
                memoryLimit: memoryKb ? Math.round(memoryKb / 1024) : null,
                tests: article ? htmlTests(article) : []
            };
        },

        /**
         * Optional extension of the contract: called for "send problem" only (not to test whether
         * a page holds a problem). A PDF statement's samples come from its attachment zip.
         */
        async completeProblem(problem, doc) {
            if (!problem || problem.tests.length) return problem;
            const link = doc.querySelector('a[href*="download.php?type=problem"]');
            if (!link) return problem;
            try {
                const res = await fetch(link.href, { credentials: 'include' });
                const length = +res.headers.get('content-length') || 0;
                if (!res.ok || length > MAX_ZIP_BYTES || !/zip|octet-stream/i.test(res.headers.get('content-type') || '')) return problem;
                const buffer = await res.arrayBuffer();
                if (buffer.byteLength > MAX_ZIP_BYTES) return problem;
                return Object.assign({}, problem, { tests: await testsFromZip(buffer) });
            } catch (_) {
                return problem;
            }
        },

        isLoggedIn(doc) {
            return !!doc.querySelector('[data-logged-in="1"]');
        },

        async fillAndSubmit(doc, job, h) {
            throw h.error('unsupported-site', 'Submitting to QOJ.ac is not supported yet.');
        },

        readVerdict() {
            return null;
        },

        testsFromZip
    };

    A.register(adapter);
    if (typeof module !== 'undefined' && module.exports) module.exports = adapter;
})(typeof globalThis !== 'undefined' ? globalThis : this);
