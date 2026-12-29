/**
 * File Explorer — contest clock and the UPSOLVE list.
 * Part of the FileExplorer object; loaded after file-explorer.js (see index.html).
 *
 * The clock of a contest is `clock: { startedAt, durationMs, endedAt }` in its .sameko, and a
 * problem solved while it runs gets `solvedAtMs` (from the start). One clock runs at a time;
 * `runningClock` (saved with the explorer's state) says which, so it goes on in the status bar
 * with another folder open and after a restart. Problems not solved when it ends go to `upsolve`,
 * one list for all contests. With no contest open the clock is a plain timer: its folder is ''.
 */

Object.assign(FileExplorer, {
    runningClock: null,     // { folder, name, startedAt, durationMs }; folder '' = a plain timer
    upsolve: [],            // { path, id, contest, label, addedAt }
    upsolveSectionCollapsed: false,
    _clockTimer: null,
    _clockWarned: 0,        // minutes of the last "time left" notice
    CLOCK_WARNINGS: [15, 5],
    CLOCK_MAX_MS: 14 * 24 * 3600 * 1000,

    // ---------------------------------------------------------------- times

    /** "2:30", "2:30:00" or "150" (minutes) as milliseconds; null when it is neither. */
    parseClockDuration(text) {
        text = text.normalize('NFKC');   // the full-width digits and colon of a Chinese keyboard
        const m = /^\s*(?:(\d{1,3}):([0-5]?\d)(?::([0-5]?\d))?|(\d{1,5}))\s*$/.exec(text);
        if (!m) return null;
        const ms = (m[4] ? Number(m[4]) * 60 : Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] || 0)) * 1000;
        return ms > 0 && ms <= this.CLOCK_MAX_MS ? ms : null;
    },

    /** "20:05" as the time closest to now, so 23:50 typed after midnight is last night. Empty = now. */
    parseClockStart(text, now = Date.now()) {
        text = text.normalize('NFKC');
        if (!text.trim()) return now;
        const m = /^\s*([01]?\d|2[0-3]):([0-5]\d)\s*$/.exec(text);
        if (!m) return null;
        const at = new Date(now);
        at.setHours(Number(m[1]), Number(m[2]), 0, 0);
        const HALF_DAY = 12 * 3600 * 1000;
        if (at.getTime() - now > HALF_DAY) at.setDate(at.getDate() - 1);
        else if (now - at.getTime() > HALF_DAY) at.setDate(at.getDate() + 1);
        return at.getTime();
    },

    /** 01:02:03, always with the hours: 2:03 could be read either way. */
    clockText(ms) {
        const s = Math.max(0, Math.ceil(ms / 1000));
        const two = (n) => String(n).padStart(2, '0');
        return `${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
    },

    /** 0:42, 1:05: hours and minutes, as standings show the time of a solve. */
    solveText(ms) {
        const minutes = Math.floor(Math.max(0, ms) / 60000);
        return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
    },

    /** A clock read from .sameko or the state file, both of which anyone can edit. */
    validClock(clock) {
        return clock && Number.isFinite(clock.startedAt) && Number.isFinite(clock.durationMs)
            && clock.durationMs > 0 && clock.durationMs <= this.CLOCK_MAX_MS ? clock : null;
    },

    isClockOf(folder) {
        return !!this.runningClock && !!folder && pathKey(this.runningClock.folder) === pathKey(folder);
    },

    // ---------------------------------------------------------------- running

    /** After the saved state is loaded: a clock that ran out while the app was closed ends now. */
    resumeClock() {
        this.runningClock = this.validClock(this.runningClock) && typeof this.runningClock.folder === 'string' ? this.runningClock : null;
        if (this.runningClock) this.runClock();
    },

    runClock() {
        clearInterval(this._clockTimer);
        const left = this.runningClock.startedAt + this.runningClock.durationMs - Date.now();
        // Notices whose moment has passed already are not given.
        this._clockWarned = this.CLOCK_WARNINGS.filter(m => left <= m * 60000).pop() || Infinity;
        this._clockTimer = setInterval(() => this.tickClock(), 1000);
        this.tickClock();
    },

    tickClock() {
        const clock = this.runningClock;
        if (!clock) return;
        if (typeof heedClockSetBack === 'function') heedClockSetBack();
        const now = Date.now();
        const left = clock.startedAt + clock.durationMs - now;
        if (left <= 0) { this.endClock(); return; }
        const due = this.CLOCK_WARNINGS.filter(m => left <= m * 60000 && m < this._clockWarned).pop();
        if (due && now >= clock.startedAt) {
            this._clockWarned = due;
            showToast(clock.folder ? I18n.t('{0} minutes left in {1}', due, clock.name) : I18n.t('{0} minutes left', due), 'warning');
            const item = document.getElementById('status-clock');
            item?.classList.add('notice');
            setTimeout(() => item?.classList.remove('notice'), 20000);
        }
        this.paintClock();
    },

    /** Only the text changes every second; the tree is not drawn again. */
    paintClock() {
        this.paintQuickClock?.();
        const clock = this.runningClock;
        const item = document.getElementById('status-clock');
        item?.classList.toggle('hidden', !clock);
        // A contest's strip is under its name in the tree; a plain timer's is under the header.
        const own = document.getElementById('explorer-clock');
        const plain = clock?.folder === '';
        if (own && plain !== !!own.firstChild) {
            own.innerHTML = plain ? this.clockStrip('') : '';
            this.bindStrip(own);
        }
        const timer = document.querySelector('.cp-timer');
        if (!clock) { timer?.parentElement.remove(); return; }
        const now = Date.now();
        const waiting = now < clock.startedAt;
        const left = waiting ? clock.startedAt - now : clock.startedAt + clock.durationMs - now;
        const text = (waiting ? '−' : '') + this.clockText(left);
        // The colour says how much is left, at the moments of the two notices.
        const [soonAt, lowAt] = this.CLOCK_WARNINGS;
        const low = !waiting && left <= lowAt * 60000;
        const soon = !waiting && !low && left <= soonAt * 60000;
        const colour = (el) => { el.classList.toggle('low', low); el.classList.toggle('soon', soon); };
        if (item) {
            document.getElementById('status-clock-time').textContent = text;
            colour(item);
            item.title = clock.name || I18n.t('Timer');
        }
        if (timer) {
            colour(timer);
            const digits = timer.querySelector('.cp-clock-digits');
            digits.textContent = text;
            digits.classList.toggle('long', text.length > 8);
            this.paintRing(timer.querySelector('.cp-clock-face'), waiting ? 1 : left / clock.durationMs);
            const problems = this.isClockOf(this.contestFolder) && Array.isArray(this.contestMeta?.problems) ? this.contestMeta.problems : [];
            const solved = `${problems.filter(p => this.countsAsSolved(p)).length} / ${problems.length} solved`;
            const count = timer.querySelector('.cp-timer-solved');
            if (count.dataset.text !== solved) count.textContent = count.dataset.text = problems.length ? solved : '';
        }
        const strip = document.querySelector('#explorer-sidebar .cp-clock.running');
        if (!strip) return;
        colour(strip);
        strip.querySelector('.cp-clock-time').textContent = text;
        strip.querySelector('.cp-clock-fill').style.width = `${waiting ? 100 : Math.max(0, left / clock.durationMs * 100)}%`;
    },

    async startClock(startedAt, durationMs) {
        const folder = this.contestFolder;
        const meta = this.contestMeta;
        if (!folder || !meta) {
            this.runningClock = { folder: '', name: '', startedAt, durationMs };
            this.saveState();
            this.runClock();
            return;
        }
        if (!Array.isArray(meta.problems)) meta.problems = [];
        for (const prob of meta.problems) {
            delete prob.solvedAtMs;
            delete prob.ojAccepted;
            if (prob.status === 'ac') prob.ojAccepted = true;   // accepted before the start: running it again changes nothing
        }
        meta.clock = { startedAt, durationMs };
        this.runningClock = { folder: folder.replace(/\\/g, '/'), name: meta.name || this.baseOf(folder), startedAt, durationMs };
        await this.saveContestMeta(folder, meta);
        this.saveState();
        this.renderTree();
        this.runClock();
    },

    /** Time is up, or End was clicked: what is not solved goes to UPSOLVE. */
    async endClock() {
        const clock = this.runningClock;
        if (!clock) return;
        clearInterval(this._clockTimer);
        this.runningClock = null;
        this.saveState();
        this.paintClock();
        if (!clock.folder) {
            if (Date.now() >= clock.startedAt + clock.durationMs) showToast('Time is up', 'info');
            return;
        }
        await this._closedNotes;
        const isOpen = () => !!this.contestMeta && this.isSameFolder(this.contestFolder, clock.folder);
        let meta = isOpen() ? this.contestMeta : await this.loadContestMeta(clock.folder);
        if (isOpen()) meta = this.contestMeta;   // opened while the file was being read
        if (!meta || !Array.isArray(meta.problems)) {
            showToast(I18n.t('{0} is over.', clock.name), 'info');
            return;
        }
        const ranFor = Math.min(Date.now() - clock.startedAt, clock.durationMs);
        const end = clock.startedAt + ranFor;
        const solved = [];
        const missed = [];
        // Ended before it started: nothing was attempted, nothing to catch up on.
        for (const prob of ranFor >= 0 ? meta.problems : []) (this.countsAsSolved(prob) ? solved : missed).push(prob);
        if (ranFor >= 0) meta.clock = { startedAt: clock.startedAt, durationMs: clock.durationMs, endedAt: end, solved: solved.length };
        else delete meta.clock;
        if (isOpen()) await this.saveContestMeta(this.contestFolder, meta);
        else await window.electronAPI.writeSameko(clock.folder, meta).catch(() => { });
        if (isOpen() && this.contestMeta !== meta) {   // opened from the file as it was before
            this.contestMeta.clock = meta.clock;
            await this.saveContestMeta(this.contestFolder, this.contestMeta);
        }
        for (const prob of missed) this.addUpsolve(this.contestFilePath(clock.folder, prob), prob, meta.name || clock.name);
        this.saveState();
        this.renderTree();
        if (ranFor < 0) return;
        const total = solved.length + missed.length;
        showToast(missed.length
            ? I18n.t('{0} is over: {1} of {2} solved. The rest is in UPSOLVE.', clock.name, solved.length, total)
            : I18n.t('{0} is over: {1} of {2} solved.', clock.name, solved.length, total), 'success');
    },

    /** problemFilePath() for a contest that is not the open one. */
    contestFilePath(folder, prob) {
        const name = typeof prob.fileName === 'string' && prob.fileName && !/[\\/:]/.test(prob.fileName) && !/^\.\.?$/.test(prob.fileName)
            ? prob.fileName : `${String(prob.id).replace(/[\\/:]|\.\./g, '_')}.cpp`;
        return `${folder}/${name}`.replace(/\\/g, '/');
    },

    /**
     * A problem of the open contest got a status. The first time it is solved while the clock runs
     * counts; `undone` takes that back (the judge refused it, or the user marked it otherwise).
     */
    noteSolve(prob, solved, undone = false) {
        if (!this.isClockOf(this.contestFolder)) return;
        const at = Date.now() - this.runningClock.startedAt;
        if (solved) {
            if (!Number.isFinite(prob.solvedAtMs) && at >= 0) prob.solvedAtMs = at;
        } else if (undone) { delete prob.solvedAtMs; delete prob.ojAccepted; }
    },

    /** Solved while the clock ran, or already accepted when it started. */
    countsAsSolved(prob) { return Number.isFinite(prob.solvedAtMs) || prob.status === 'ac'; },

    /** Put a verdict on a problem. An accepted problem stays accepted until the clock ends. */
    applyVerdict(prob, status, fromJudge, running) {
        if (running && prob.ojAccepted && status !== 'ac') return;
        prob.status = status;
        if (status === 'ac' && fromJudge) prob.ojAccepted = true;
    },

    /** The online judge's verdict for a file (oj-submit.js). It outweighs the samples. */
    notifyOjVerdict(filePath, code) {
        const status = { AC: 'ac', WA: 'wa', TLE: 'tle', RE: 're', MLE: 're', OLE: 'wa' }[code];
        if (!filePath || !status) return;
        const path = filePath.replace(/\\/g, '/');
        const prob = this.contestFolder && this.contestMeta?.problems?.find(p => pathKey(this.problemFilePath(p.id)) === pathKey(path));
        if (prob) {
            this.applyVerdict(prob, status, true, this.isClockOf(this.contestFolder));
            this.noteSolve(prob, status === 'ac', !prob.ojAccepted);
            this.saveContestMeta(this.contestFolder, this.contestMeta);
        } else this.noteClosedContest(path, status, true);
        const done = status === 'ac' && this.removeUpsolve(path);
        if (prob || done) { this.saveState(); this.renderTree(); }
    },

    /** A verdict for a problem of the running contest while another folder is open. */
    noteClosedContest(path, status, fromJudge) {
        const clock = this.runningClock;
        if (!clock || this.isClockOf(this.contestFolder) || !pathKey(path).startsWith(pathKey(clock.folder) + '/')) return;
        const at = Date.now() - clock.startedAt;
        // One after the other: each reads the file the one before it wrote.
        this._closedNotes = Promise.resolve(this._closedNotes).then(async () => {
            const open = this.isSameFolder(this.contestFolder, clock.folder) && this.contestMeta;
            const meta = open || await this.loadContestMeta(clock.folder);
            const prob = meta?.problems.find(p => pathKey(this.contestFilePath(clock.folder, p)) === pathKey(path));
            if (!prob) return;
            this.applyVerdict(prob, status, fromJudge, true);
            if (status === 'ac') { if (!Number.isFinite(prob.solvedAtMs) && at >= 0) prob.solvedAtMs = at; }
            else if (!prob.ojAccepted) delete prob.solvedAtMs;
            await window.electronAPI.writeSameko(clock.folder, meta);
        }).catch(err => console.error('[FileExplorer] Verdict not saved:', err));
    },

    isSameFolder(a, b) { return !!a && !!b && pathKey(a) === pathKey(b); },

    /** The status bar's clock was clicked: go to the contest it belongs to. */
    async openClockContest() {
        if (this.isClockOf(this.contestFolder)) { this.open(); this.showTimer(); return; }
        const folder = this.runningClock?.folder;
        if (folder === '') { this.showTimer(); return; }
        if (!folder) return;
        if (!this.isClockOf(this.contestFolder)) await this.openFolder(folder);
        this.open();
    },

    /** A folder was deleted: its clock stops and its problems leave UPSOLVE. */
    forgetContestFolder(folder) {
        const prefix = pathKey(folder).replace(/\/+$/, '') + '/';
        if (this.runningClock && (pathKey(this.runningClock.folder) + '/').startsWith(prefix)) {
            clearInterval(this._clockTimer);
            this.runningClock = null;
            this.paintClock();
        }
        this.upsolve = this.upsolve.filter(item => !pathKey(item.path).startsWith(prefix));
    },

    renameClock(name) {
        if (!this.isClockOf(this.contestFolder)) return;
        this.runningClock.name = name;
        this.saveState();
    },

    // ---------------------------------------------------------------- upsolve

    inUpsolve(path) { return this.upsolve.some(item => pathKey(item.path) === pathKey(path)); },

    addUpsolve(path, prob, contest) {
        if (this.inUpsolve(path)) return;
        this.upsolve.push({ path: path.replace(/\\/g, '/'), id: String(prob.id), contest: String(contest || ''), label: String(prob.label || ''), addedAt: Date.now() });
    },

    removeUpsolve(path) {
        const before = this.upsolve.length;
        this.upsolve = this.upsolve.filter(item => pathKey(item.path) !== pathKey(path));
        return this.upsolve.length !== before;
    },

    renderUpsolveSection() {
        if (!this.upsolve.length) return '';
        let html = '<div class="explorer-upsolve-section">' + this.renderSectionHeader('upsolve', 'UPSOLVE', this.upsolveSectionCollapsed, { count: this.upsolve.length });
        if (!this.upsolveSectionCollapsed) {
            html += this.upsolve.map(item => `
                <div class="explorer-item file upsolve-item ${this.isActiveFile(item.path) ? 'active' : ''}" data-path="${escHtml(item.path)}" style="padding-left: ${this.indent(0)}px" title="${escHtml(item.path)}">
                    <span class="explorer-file-spacer"></span>
                    <span class="upsolve-id" translate="no">${escHtml(item.id)}</span>
                    <span class="explorer-item-name">${escHtml(item.label || item.path.split('/').pop())}</span>
                    <span class="upsolve-contest" translate="no">${escHtml(item.contest)}</span>
                    <button type="button" class="upsolve-remove" data-upsolve-remove title="Remove from Upsolve" aria-label="Remove from Upsolve">${this.ICONS.close}</button>
                </div>`).join('');
        }
        return html + '</div>';
    },

    // ---------------------------------------------------------------- drawing

    clockStrip(solved) {
        return `
            <div class="cp-clock running">
                <button type="button" class="cp-clock-time" data-action="show-clock" title="Show the timer" translate="no"></button>
                <span class="cp-clock-solved" title="Solved" translate="no">${escHtml(solved)}</span>
                <button type="button" class="cp-clock-end" data-action="end-clock" title="End">End</button>
                <span class="cp-clock-bar"><span class="cp-clock-fill"></span></span>
            </div>`;
    },

    /** The strip under the contest's name: time left while it runs, the result once it is over. */
    renderClock() {
        const clock = this.validClock(this.contestMeta?.clock);
        if (!clock) return '';
        if (this.isClockOf(this.contestFolder)) {
            const problems = this.contestMeta.problems;
            return this.clockStrip(`${problems.filter(p => this.countsAsSolved(p)).length} / ${problems.length}`);
        }
        if (!Number.isFinite(clock.endedAt) || this.contestCollapsed) return '';
        const solved = Number.isInteger(clock.solved) ? clock.solved : this.contestMeta.problems.filter(p => Number.isFinite(p.solvedAtMs)).length;
        return `<div class="cp-clock">${escHtml(I18n.t('Contest over: {0} of {1} solved in {2}', solved, this.contestMeta.problems.length, this.solveText(clock.endedAt - clock.startedAt)))}</div>`;
    },

    bindStrip(root) {
        root.querySelector('[data-action="show-clock"]')?.addEventListener('click', () => this.showTimer());
        root.querySelector('[data-action="end-clock"]')?.addEventListener('click', () => this.askEndClock());
    },

    attachClockListeners() {
        const tree = this.elements.tree;
        this.bindStrip(tree);
        this.paintClock();
    },

    CLOCK_ROUND: 360,       // minutes in one turn of the ring when a length is set

    /** The timer's ring. Its bands start at the top; paintRing() sets how far they go (0 to 1). */
    ringHtml(knob) {
        const band = name => `<circle class="${name}" cx="120" cy="120" r="104" pathLength="1000" transform="rotate(-90 120 120)"/>`;
        return `<svg class="cp-clock-face" viewBox="0 0 240 240" aria-hidden="true">
            ${band('track')}${band('span')}${band('gone')}${knob ? `${band('grip')}<circle class="knob" r="7"/>` : ''}</svg>`;
    },

    paintRing(ring, part, gone = 0) {
        for (const [name, share] of [['.span', part], ['.gone', gone]]) {
            const band = ring.querySelector(name);
            band.style.display = share > 0 ? '' : 'none';
            band.setAttribute('stroke-dasharray', `${Math.min(share, 1) * 1000} 1001`);
        }
        const angle = Math.min(part, 1) * 2 * Math.PI;
        const knob = ring.querySelector('.knob');
        knob?.setAttribute('cx', (120 + 104 * Math.sin(angle)).toFixed(2));
        knob?.setAttribute('cy', (120 - 104 * Math.cos(angle)).toFixed(2));
    },

    hourText(at) {
        const d = new Date(at);
        return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    },

    /** The running clock, large: the ring empties as the time goes. paintClock() keeps it current. */
    showTimer() {
        const clock = this.runningClock;
        if (!clock || document.querySelector('.cp-timer')) return;
        const overlay = document.createElement('div');
        overlay.className = 'note-dialog-overlay';
        overlay.innerHTML = `
            <div class="note-dialog cp-clock-dialog cp-timer" role="dialog" aria-modal="true" aria-label="Contest Clock">
                <div class="note-dialog-header">
                    ${clock.name ? `<h3 translate="no">${escHtml(clock.name)}</h3>` : '<h3>Timer</h3>'}
                    <button class="note-dialog-close" title="Close">${this.ICONS.close}</button>
                </div>
                <div class="note-dialog-body">
                    <div class="cp-clock-ring">${this.ringHtml(false)}
                        <div class="cp-clock-digits" role="timer" translate="no"></div>
                    </div>
                    <p class="cp-clock-sum"><span>${escHtml(I18n.t('Ends at {0}', this.hourText(clock.startedAt + clock.durationMs)))}</span><span class="cp-timer-solved"></span></p>
                </div>
                <div class="note-dialog-footer">
                    <button class="note-dialog-btn note-dialog-cancel" data-timer-end>End</button>
                </div>
            </div>`;
        document.body.appendChild(overlay);
        this.dismissOnEscape(overlay);
        const close = () => overlay.remove();
        const x = overlay.querySelector('.note-dialog-close');
        overlay.onclick = (e) => { if (e.target === overlay) close(); };
        x.onclick = close;
        overlay.querySelector('[data-timer-end]').onclick = () => { close(); this.askEndClock(); };
        this.paintClock();
        x.focus();
    },

    async askEndClock() {
        if (this.runningClock?.folder === '') {
            if (await this.ask('Stop the timer?', 'End')) this.endClock();
        } else if (await this.ask('End the contest now? Problems you have not solved go to UPSOLVE.', 'End')) this.endClock();
    },

    /** The clock button of the explorer: the running clock, or a new one (the open contest's, if any). */
    promptClock() {
        if (this.runningClock) { this.showTimer(); return; }
        const title = this.contestFolder && this.contestMeta ? 'Contest Clock' : 'Timer';
        const overlay = document.createElement('div');
        overlay.className = 'note-dialog-overlay';
        overlay.innerHTML = `
            <div class="note-dialog cp-clock-dialog" role="dialog" aria-modal="true" aria-label="${title}">
                <div class="note-dialog-header">
                    <h3>${title}</h3>
                    <button class="note-dialog-close" title="Close">${this.ICONS.close}</button>
                </div>
                <div class="note-dialog-body">
                    <div class="cp-clock-dial">
                        <button type="button" data-step="-15" title="15 minutes less" aria-label="15 minutes less">−</button>
                        <div class="cp-clock-ring">${this.ringHtml(true)}
                        <input type="text" id="cp-clock-length" aria-label="Length" value="${this.clockText(this.parseClockDuration(this.clockLength || '2:00'))}" spellcheck="false" autocomplete="off" /></div>
                        <button type="button" data-step="15" title="15 minutes more" aria-label="15 minutes more">+</button>
                    </div>
                    <div class="cp-clock-from"${title === 'Timer' ? ' hidden' : ''}>
                        <div class="cp-clock-switch">
                            <button type="button" data-from="now">Start now</button>
                            <button type="button" data-from="earlier">Already started</button>
                        </div>
                        <input type="text" id="cp-clock-start" aria-label="Started at" maxlength="5" spellcheck="false" autocomplete="off" hidden />
                    </div>
                    <p class="cp-clock-sum" role="status"></p>
                </div>
                <div class="note-dialog-footer">
                    <button class="note-dialog-btn note-dialog-save">Start</button>
                </div>
            </div>`;
        document.body.appendChild(overlay);
        const length = overlay.querySelector('#cp-clock-length');
        const start = overlay.querySelector('#cp-clock-start');
        const sum = overlay.querySelector('.cp-clock-sum');
        const save = overlay.querySelector('.note-dialog-save');
        this.dismissOnEscape(overlay);
        const hour = at => this.hourText(at);
        const read = () => {
            const durationMs = this.parseClockDuration(length.value);
            // A time field would show AM/PM by the system's language; this one is 20:05 like the rest.
            const startedAt = start.hidden ? Date.now() : start.value.trim() ? this.parseClockStart(start.value) : null;
            const problem = !durationMs ? 'Write the length as 2:30:00 or in minutes.'
                : startedAt === null ? 'Write the start time as 20:05.'
                : startedAt + durationMs <= Date.now() ? 'That contest is already over.' : '';
            return { durationMs, startedAt, problem };
        };
        const ring = overlay.querySelector('.cp-clock-face');
        const write = (minutes) => { length.value = this.clockText(minutes * 60000); };
        /** What Start will do, said before it is pressed. */
        const show = () => {
            const { durationMs, startedAt, problem } = read();
            const end = hour(startedAt + durationMs);
            sum.textContent = problem || (start.hidden ? I18n.t('Ends at {0}', end)
                : startedAt > Date.now() ? I18n.t('Starts at {0}, ends at {1}', hour(startedAt), end)
                    : I18n.t('Ends at {0}, {1} left', end, this.clockText(startedAt + durationMs - Date.now())));
            sum.classList.toggle('wrong', !!problem);
            length.classList.toggle('long', length.value.length > 8);
            save.disabled = !!problem;
            if (durationMs) {
                const round = this.CLOCK_ROUND * 60000;
                const gone = start.hidden || startedAt === null ? 0 : Math.min(Date.now() - startedAt, durationMs);
                this.paintRing(ring, durationMs / round, gone / round);
            }
            for (const button of overlay.querySelectorAll('[data-from]')) button.setAttribute('aria-pressed', String((button.dataset.from === 'now') === start.hidden));
        };
        const step = (minutes) => {
            const now = (this.parseClockDuration(length.value) || 0) / 60000;
            // To the next quarter of an hour, in the direction asked for.
            const next = Math.max(15, (minutes > 0 ? Math.floor(now / 15) + 1 : Math.ceil(now / 15) - 1) * 15);
            if (next * 60000 > this.CLOCK_MAX_MS) return;
            write(next);
            show();
        };
        // The end of the band is the length.
        let held = false;
        const drag = (e) => {
            const ROUND = this.CLOCK_ROUND;
            const box = ring.getBoundingClientRect();
            const angle = Math.atan2(e.clientX - box.left - box.width / 2, box.top + box.height / 2 - e.clientY);
            const was = Math.min((this.parseClockDuration(length.value) || 0) / 60000, ROUND);
            const next = Math.round(((angle / (2 * Math.PI) + 1) % 1) * ROUND / 15) * 15;
            // Past either end of the round it stays there instead of jumping to the other.
            write(e.type === 'pointermove' && Math.abs(next - was) > ROUND / 2 ? (was > ROUND / 2 ? ROUND : 15) : Math.max(15, next));
            show();
        };
        ring.addEventListener('pointerdown', (e) => {
            held = e.target.matches('.knob, .grip');
            if (!held) return;
            e.preventDefault();
            ring.setPointerCapture(e.pointerId);
            if (!e.target.matches('.knob')) drag(e);
        });
        ring.addEventListener('pointermove', (e) => { if (held) drag(e); });
        for (const type of ['pointerup', 'pointercancel']) ring.addEventListener(type, () => { held = false; });
        const go = () => {
            const { durationMs, startedAt, problem } = read();
            if (problem) { show(); return; }
            this.clockLength = this.clockText(durationMs);
            close();
            this.startClock(startedAt, durationMs);
        };
        const ticking = setInterval(() => { if (overlay.isConnected) show(); else clearInterval(ticking); }, 1000);
        const close = () => { clearInterval(ticking); overlay.remove(); };
        for (const button of overlay.querySelectorAll('[data-step]')) button.onclick = () => step(Number(button.dataset.step));
        for (const button of overlay.querySelectorAll('[data-from]')) {
            button.onclick = () => {
                start.hidden = button.dataset.from === 'now';
                if (!start.hidden) {
                    // Rounds begin on a five-minute mark; the last one is the likeliest.
                    if (!start.value) start.value = hour(Math.floor(Date.now() / 300000) * 300000);
                    start.focus();
                    start.select();
                }
                show();
            };
        }
        save.onclick = go;
        overlay.querySelector('.note-dialog-close').onclick = close;
        // A press that began on the ring and ended out here is a drag, not a click outside.
        overlay.onpointerdown = (e) => { if (e.target === overlay) close(); };
        // "2:30" and "150" are written out once typed.
        length.onchange = () => { const { durationMs } = read(); if (durationMs) write(durationMs / 60000); };
        for (const field of [length, start]) {
            field.oninput = show;
            field.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
        }
        length.addEventListener('keydown', (e) => {
            if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
            e.preventDefault();
            step(e.key === 'ArrowUp' ? 15 : -15);
        });
        start.addEventListener('keydown', (e) => {
            const at = this.parseClockStart(start.value);
            if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || at === null) return;
            e.preventDefault();
            start.value = hour(at + (e.key === 'ArrowUp' ? 300000 : -300000));
            show();
        });
        show();
        setTimeout(() => { length.focus(); length.select(); }, 50);
    },
});
