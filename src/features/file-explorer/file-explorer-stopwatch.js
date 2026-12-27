/**
 * File Explorer — the quick clock beside Run: a stopwatch, and the explorer's clock as a timer.
 * Part of the FileExplorer object; loaded after file-explorer-clock.js (see index.html).
 *
 * The stopwatch is `stopwatch: { startedAt, carriedMs }` in the explorer's state: `startedAt` is
 * set while it runs, `carriedMs` holds the time of the runs before a pause, so it goes on after a
 * restart like the clock does. The Timer tab starts and shows the clock of file-explorer-clock.js,
 * so the app still has one countdown, with its notices, its status bar item and contest timing.
 */

Object.assign(FileExplorer, {
    stopwatch: { startedAt: null, carriedMs: 0 },
    quickClockTab: 'stopwatch',
    _stopwatchTimer: null,
    QUICK_TIMER_MINUTES: [15, 30, 45, 60],

    // ---------------------------------------------------------------- stopwatch

    /** A stopwatch read from the state file, which anyone can edit. */
    validStopwatch(sw) {
        const carriedMs = Number.isFinite(sw?.carriedMs) && sw.carriedMs >= 0 && sw.carriedMs <= this.CLOCK_MAX_MS ? sw.carriedMs : 0;
        const startedAt = Number.isFinite(sw?.startedAt) && sw.startedAt <= Date.now() ? sw.startedAt : null;
        return { startedAt, carriedMs };
    },

    stopwatchMs(now = Date.now()) {
        const { startedAt, carriedMs } = this.stopwatch;
        return Math.min(this.CLOCK_MAX_MS, carriedMs + (startedAt === null ? 0 : now - startedAt));
    },

    stopwatchRunning() { return this.stopwatch.startedAt !== null; },

    /** After the saved state is loaded. */
    resumeStopwatch() {
        this.stopwatch = this.validStopwatch(this.stopwatch);
        this.runStopwatch();
    },

    runStopwatch() {
        clearInterval(this._stopwatchTimer);
        if (this.stopwatchRunning()) this._stopwatchTimer = setInterval(() => this.paintQuickClock(), 1000);
        this.paintQuickClock();
    },

    startStopwatch() {
        if (this.stopwatchRunning()) return;
        this.stopwatch = { startedAt: Date.now(), carriedMs: this.stopwatch.carriedMs };
        this.saveState();
        this.runStopwatch();
    },

    pauseStopwatch() {
        if (!this.stopwatchRunning()) return;
        this.stopwatch = { startedAt: null, carriedMs: this.stopwatchMs() };
        this.saveState();
        this.runStopwatch();
    },

    resetStopwatch() {
        this.stopwatch = { startedAt: null, carriedMs: 0 };
        this.saveState();
        this.runStopwatch();
    },

    // ---------------------------------------------------------------- the button beside Run

    /**
     * What the button shows: a running stopwatch, else a running timer, else a paused stopwatch,
     * else only its icon. Called every second while either runs, and from paintClock().
     */
    paintQuickClock() {
        const button = document.getElementById('btn-header-clock');
        if (!button) return;
        const clock = this.runningClock;
        const swMs = this.stopwatchMs();
        let text = '';
        let low = false;
        let soon = false;
        if (this.stopwatchRunning()) {
            text = this.clockText(swMs);
        } else if (clock) {
            const now = Date.now();
            const waiting = now < clock.startedAt;
            const left = waiting ? clock.startedAt - now : clock.startedAt + clock.durationMs - now;
            text = (waiting ? '−' : '') + this.clockText(left);
            const [soonAt, lowAt] = this.CLOCK_WARNINGS;
            low = !waiting && left <= lowAt * 60000;
            soon = !waiting && !low && left <= soonAt * 60000;
        } else if (swMs > 0) {
            text = this.clockText(swMs);
        }
        const time = document.getElementById('header-clock-time');
        if (time.textContent !== text) time.textContent = text;
        button.classList.toggle('has-time', !!text);
        button.classList.toggle('paused', !!text && !this.stopwatchRunning() && !clock);
        button.classList.toggle('low', low);
        button.classList.toggle('soon', soon);
        this.paintQuickClockPopover();
    },

    bindQuickClock() {
        const button = document.getElementById('btn-header-clock');
        if (!button) return;
        button.addEventListener('click', () => this.toggleQuickClock());
        this.paintQuickClock();
    },

    // ---------------------------------------------------------------- the popover

    toggleQuickClock() {
        const open = document.querySelector('.quick-clock-pop');
        if (open) { open.remove(); return; }
        this.openQuickClock();
    },

    openQuickClock() {
        const button = document.getElementById('btn-header-clock');
        // A running timer with the stopwatch at rest opens on the timer, where its time is.
        if (this.runningClock && !this.stopwatchRunning() && this.stopwatchMs() === 0) this.quickClockTab = 'timer';
        const pop = document.createElement('div');
        pop.className = 'quick-clock-pop';
        pop.setAttribute('role', 'dialog');
        pop.setAttribute('aria-label', 'Stopwatch and Timer');
        const tab = (name, label) => `<button type="button" role="tab" data-tab="${name}">${label}</button>`;
        const quick = this.QUICK_TIMER_MINUTES.map(m => `<button type="button" class="quick-clock-chip" data-minutes="${m}">${m < 60 ? `${m} min` : `${m / 60} h`}</button>`).join('');
        pop.innerHTML = `
            <div class="quick-clock-tabs" role="tablist">${tab('stopwatch', 'Stopwatch')}${tab('timer', 'Timer')}</div>
            <div class="quick-clock-pane" data-pane="stopwatch" role="tabpanel">
                <div class="quick-clock-digits" role="timer" translate="no"></div>
                <div class="quick-clock-row">
                    <button type="button" class="note-dialog-btn note-dialog-save" data-sw="toggle"></button>
                    <button type="button" class="note-dialog-btn note-dialog-cancel" data-sw="reset">Reset</button>
                </div>
            </div>
            <div class="quick-clock-pane" data-pane="timer" role="tabpanel">
                <div class="quick-clock-digits" role="timer" translate="no"></div>
                <p class="quick-clock-sum"></p>
                <div class="quick-clock-row quick-clock-chips quick-clock-idle">${quick}</div>
                <div class="quick-clock-row quick-clock-idle">
                    <button type="button" class="note-dialog-btn note-dialog-cancel" data-timer="custom">Custom…</button>
                </div>
                <div class="quick-clock-row quick-clock-busy">
                    <button type="button" class="note-dialog-btn note-dialog-save" data-timer="show">Show</button>
                    <button type="button" class="note-dialog-btn note-dialog-cancel" data-timer="end">End</button>
                </div>
            </div>`;
        document.body.appendChild(pop);

        // Under the button, its right edge on the button's, inside the window.
        const box = button.getBoundingClientRect();
        pop.style.top = `${Math.round(box.bottom + 8)}px`;
        pop.style.left = `${Math.round(Math.max(8, Math.min(box.right - pop.offsetWidth, window.innerWidth - pop.offsetWidth - 8)))}px`;

        for (const t of pop.querySelectorAll('[data-tab]')) {
            t.onclick = () => { this.quickClockTab = t.dataset.tab; this.paintQuickClockPopover(); };
        }
        pop.querySelector('[data-sw="toggle"]').onclick = () => (this.stopwatchRunning() ? this.pauseStopwatch() : this.startStopwatch());
        pop.querySelector('[data-sw="reset"]').onclick = () => this.resetStopwatch();
        for (const chip of pop.querySelectorAll('[data-minutes]')) chip.onclick = () => this.startQuickTimer(Number(chip.dataset.minutes));
        pop.querySelector('[data-timer="custom"]').onclick = () => { this.closeQuickClock(); this.promptClock(); };
        pop.querySelector('[data-timer="show"]').onclick = () => { this.closeQuickClock(); this.showTimer(); };
        pop.querySelector('[data-timer="end"]').onclick = () => { this.closeQuickClock(); this.askEndClock(); };

        // Closes on a press outside it (the button toggles it itself) or Escape.
        const away = (e) => {
            if (!pop.isConnected) return document.removeEventListener('pointerdown', away, true);
            if (pop.contains(e.target) || button.contains(e.target)) return;
            this.closeQuickClock();
        };
        const onKey = (e) => {
            if (!pop.isConnected) return document.removeEventListener('keydown', onKey, true);
            if (e.key !== 'Escape') return;
            e.stopPropagation();
            this.closeQuickClock();
            button.focus();
        };
        document.addEventListener('pointerdown', away, true);
        document.addEventListener('keydown', onKey, true);
        this.paintQuickClockPopover();
        pop.querySelector(`[data-tab="${this.quickClockTab}"]`)?.focus();
    },

    closeQuickClock() {
        document.querySelector('.quick-clock-pop')?.remove();
    },

    /** A length from the chips: a plain timer at once; in a contest folder the clock dialog asks first. */
    startQuickTimer(minutes) {
        this.closeQuickClock();
        const ms = minutes * 60000;
        if (this.contestFolder && this.contestMeta) {
            this.clockLength = this.clockText(ms);
            this.promptClock();
            return;
        }
        this.startClock(Date.now(), ms);
    },

    paintQuickClockPopover() {
        const pop = document.querySelector('.quick-clock-pop');
        if (!pop) return;
        for (const t of pop.querySelectorAll('[data-tab]')) t.setAttribute('aria-selected', String(t.dataset.tab === this.quickClockTab));
        for (const pane of pop.querySelectorAll('[data-pane]')) pane.hidden = pane.dataset.pane !== this.quickClockTab;

        const sw = pop.querySelector('[data-pane="stopwatch"]');
        sw.querySelector('.quick-clock-digits').textContent = this.clockText(this.stopwatchMs());
        const toggle = sw.querySelector('[data-sw="toggle"]');
        const label = this.stopwatchRunning() ? 'Pause' : this.stopwatchMs() > 0 ? 'Resume' : 'Start';
        if (toggle.dataset.label !== label) toggle.textContent = toggle.dataset.label = label;

        const timer = pop.querySelector('[data-pane="timer"]');
        const clock = this.runningClock;
        timer.classList.toggle('busy', !!clock);
        const digits = timer.querySelector('.quick-clock-digits');
        const sum = timer.querySelector('.quick-clock-sum');
        if (!clock) {
            digits.hidden = true;
            sum.textContent = '';
            return;
        }
        const now = Date.now();
        const waiting = now < clock.startedAt;
        digits.hidden = false;
        digits.textContent = (waiting ? '−' : '') + this.clockText(waiting ? clock.startedAt - now : clock.startedAt + clock.durationMs - now);
        const ends = I18n.t('Ends at {0}', this.hourText(clock.startedAt + clock.durationMs));
        const text = clock.name ? `${clock.name} · ${ends}` : ends;
        if (sum.textContent !== text) sum.textContent = text;
    },
});
