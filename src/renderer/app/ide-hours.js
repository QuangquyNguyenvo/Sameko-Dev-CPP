const IdeHours = (() => {
    const STATE_NAME = 'ide-hours';
    const HEARTBEAT_MS = 15000;
    const TICK_MS = 1000;
    const WEEKS = 53;
    // The heartbeat never stops while the app runs (at worst once a minute, in a hidden window), so a
    // longer silence means the computer was asleep.
    const ASLEEP_MS = 2 * 60 * 1000;

    let history = [];
    let active = null;
    let initPromise = null;
    let ready = false;
    let tickTimer = null;
    let heartbeatTimer = null;
    let sessionSeq = 0;
    let mapKey = '';

    const byId = id => (typeof document !== 'undefined' ? document.getElementById(id) : null);
    const nowMs = () => Date.now();

    function translate(text, ...args) {
        if (typeof I18n !== 'undefined' && typeof I18n.t === 'function') return I18n.t(text, ...args);
        return args.length ? text.replace(/\{(\d+)\}/g, (m, i) => (args[i] !== undefined ? String(args[i]) : m)) : text;
    }

    function setText(id, text) {
        const el = byId(id);
        if (el && el.textContent !== text) el.textContent = text;
    }

    // A seven-segment digit in a 20 x 40 box: top, top right, bottom right, bottom, bottom left, top left, middle.
    const SEGMENTS = ['M6 3H14', 'M17 6V17', 'M17 23V34', 'M14 37H6', 'M3 34V23', 'M3 17V6', 'M6 20H14'];
    const LIT = ['012345', '12', '01346', '01236', '1256', '02356', '023456', '012', '0123456', '012356'];
    // Where each digit of hh:mm ss stands: x and scale; the seconds are smaller, on the same foot.
    const PLACES = [[0, 1], [25, 1], [59, 1], [84, 1], [113, 0.6], [128, 0.6]];

    /** Today's time on the display of the clock: only the lit segments show. */
    function drawLed(ms) {
        const led = byId('ide-hours-led');
        if (!led) return;
        if (!led.childElementCount) {
            const make = (tag, attributes) => {
                const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
                for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
                return el;
            };
            for (const [x, scale] of PLACES) {
                const digit = make('g', { class: 'digit', transform: `translate(${x} ${40 - 40 * scale}) scale(${scale})` });
                digit.append(...SEGMENTS.map(d => make('path', { d })));
                led.append(digit);
            }
            const colon = make('g', { class: 'colon' });
            colon.append(make('circle', { cx: 52, cy: 13, r: 2.6 }), make('circle', { cx: 52, cy: 27, r: 2.6 }));
            led.append(colon);
        }
        const seconds = Math.floor(ms / 1000);
        const text = [seconds / 3600, seconds / 60 % 60, seconds % 60].map(part => String(Math.floor(part)).padStart(2, '0')).join('');
        led.querySelectorAll('.digit').forEach((digit, i) => {
            [...digit.children].forEach((segment, n) => segment.classList.toggle('lit', LIT[text[i]].includes(n)));
        });
    }

    /** Today: a bar for each hour, filled by its minutes, and the sun or the moon where the time is now. */
    function drawClock(hours, now) {
        const box = byId('ide-hours-bars');
        const light = byId('ide-hours-light');
        if (!box || !light) return;
        if (!box.children.length) box.replaceChildren(...hours.map(() => document.createElement('i')));
        const time = new Date(now);
        const hour = time.getHours() + time.getMinutes() / 60;
        hours.forEach((ms, i) => {
            const bar = box.children[i];
            bar.style.setProperty('--part', Math.min(1, ms / 3600000).toFixed(3));
            bar.className = `${ms ? 'used' : ''}${i === time.getHours() ? ' now' : ''}`;
            bar.title = `${i}:00 · ${IdeHoursModel.formatDuration(ms)}`;
        });
        light.style.left = `${hour / 24 * 100}%`;
        light.style.top = `${50 - 50 * Math.cos(Math.PI * hour / 6)}%`;
        byId('ide-hours-clock').classList.toggle('night', hour < 6 || hour >= 18);
    }

    /** How strong a day's square is: 0 (not used), 1, 2 (an hour) or 3 (three hours and more). */
    function level(ms) {
        if (!ms) return 0;
        return [1, 3].filter(hours => ms >= hours * 3600000).length + 1;
    }

    /** The days shown: whole weeks from Monday, up to today. */
    const dayCount = now => (WEEKS - 1) * 7 + (new Date(now).getDay() + 6) % 7 + 1;

    /**
     * A square a day, a column a week, as on a GitHub profile. The newest week comes first in the
     * page, and CSS shows as many as fit. Only today's square changes while you watch.
     */
    function drawMap(days) {
        const box = byId('ide-hours-weeks');
        if (!box) return;
        const lang = typeof I18n !== 'undefined' && I18n.lang ? I18n.lang : 'en';
        const format = options => new Intl.DateTimeFormat(lang, options);
        const today = days.at(-1);
        const paint = (cell, day, date) => {
            cell.dataset.level = level(day.ms);
            cell.dataset.text = `${date} · ${IdeHoursModel.formatDuration(day.ms)}`;
        };
        const longDate = format({ weekday: 'long', day: 'numeric', month: 'long' });

        const key = `${today.start}|${lang}|${history.length}`;
        if (key !== mapKey) {
            mapKey = key;
            const month = format({ month: 'short' });
            const weeks = [];
            for (let i = 0; i < days.length; i += 7) {
                const week = document.createElement('div');
                week.className = 'ide-hours-week';
                const name = document.createElement('span');
                const first = days.slice(i, i + 7).find(day => new Date(day.start).getDate() === 1);
                if (first) name.textContent = month.format(first.start).replace('Tháng', 'Th');
                week.append(name, ...days.slice(i, i + 7).map(day => {
                    const cell = document.createElement('i');
                    paint(cell, day, longDate.format(day.start));
                    return cell;
                }));
                weeks.unshift(week);
            }
            weeks[0].lastElementChild.classList.add('today');
            box.replaceChildren(...weeks);
        }
        const current = box.querySelector('.today');
        paint(current, today, longDate.format(today.start));
        // Pointing at a day puts it in the line under the squares, in place of the totals.
        const show = cell => {
            byId('ide-hours-day').textContent = cell?.dataset.text || '';
        };
        show(box.querySelector('i:hover'));
        box.onmouseover = event => show(event.target);
        box.onmouseleave = () => show(null);
    }

    function newSessionId(now) {
        sessionSeq += 1;
        return `s-${now.toString(36)}-${sessionSeq.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    }

    function snapshot() {
        return {
            history: history.map(session => ({ ...session })),
            active: active ? { ...active } : null
        };
    }

    function touch(now = nowMs()) {
        if (!active) return;
        const gap = now - active.lastSeenAt;
        // Time asleep, or a clock set back, is left out: the session starts that much later.
        if (gap < 0 || gap > ASLEEP_MS) {
            // Back on another day is a new session, so that each day keeps its own hours.
            if (gap > 0 && new Date(now).toDateString() !== new Date(active.lastSeenAt).toDateString()) {
                finish(active, now);
                active = { id: newSessionId(now), startedAt: now, lastSeenAt: now };
                return;
            }
            active.startedAt += gap;
        }
        active.lastSeenAt = now;
    }

    function save(sync = false) {
        if (typeof window === 'undefined') return;
        const data = snapshot();
        try {
            if (sync && typeof window.electronAPI?.stateWriteSync === 'function') {
                window.electronAPI.stateWriteSync(STATE_NAME, data);
                return;
            }
            const result = window.electronAPI?.stateWrite?.(STATE_NAME, data);
            if (result && typeof result.catch === 'function') result.catch(() => { });
        } catch (error) {
            console.warn('[IdeHours] Failed to save time:', error);
        }
    }

    function finish(completed, now = nowMs()) {
        if (!completed) return;
        const end = Math.max(completed.startedAt, Math.min(completed.lastSeenAt, now));
        const durationMs = end - completed.startedAt;
        const duplicate = completed.id !== null && history.some(session => session.id === completed.id);
        if (durationMs > 0 && !duplicate) {
            history.push({ id: completed.id, startedAt: completed.startedAt, endedAt: end, durationMs });
        }
    }

    function finalizeActive() {
        if (!active) return;
        touch();
        finish(active, nowMs());
        active = null;
    }

    function render() {
        touch();
        const state = { history, active };
        const now = nowMs();
        const { totalMs } = IdeHoursModel.summarize(state, now);
        const stats = IdeHoursModel.stats(state, now, dayCount(now));
        const usual = stats.averageMs || 3600000;
        setText('ide-hours-today', IdeHoursModel.formatClock(stats.todayMs));
        drawLed(stats.todayMs);
        setText('ide-hours-streak', stats.streak === 1 ? translate('1 day in a row') : translate('{0} days in a row', stats.streak));
        setText('ide-hours-week', IdeHoursModel.formatDuration(stats.weekMs));
        setText('ide-hours-total', IdeHoursModel.formatDuration(totalMs));
        // Today against a usual day: full once the IDE has been used as long as on most days.
        const bar = byId('ide-hours-bar');
        if (bar) {
            bar.title = translate('A usual day: {0}', IdeHoursModel.formatDuration(usual));
            bar.firstElementChild.style.width = `${Math.min(100, stats.todayMs / usual * 100).toFixed(2)}%`;
        }
        const streak = byId('ide-hours-streak-line');
        if (streak) streak.title = translate('Best: {0}', stats.bestStreak);
        drawClock(stats.hours, now);
        drawMap(stats.days);
    }

    function startTick() {
        render();
        if (!tickTimer) tickTimer = setInterval(render, TICK_MS);
    }

    function stopTick() {
        if (!tickTimer) return;
        clearInterval(tickTimer);
        tickTimer = null;
    }

    function heartbeat() {
        if (!active) return;
        touch();
        save();
    }

    async function readStored() {
        if (typeof window === 'undefined' || typeof window.electronAPI?.stateRead !== 'function') return null;
        try {
            return await window.electronAPI.stateRead(STATE_NAME);
        } catch (error) {
            console.warn('[IdeHours] Failed to read time:', error);
            return null;
        }
    }

    function init() {
        if (initPromise) return initPromise;
        if (typeof window !== 'undefined') {
            window.addEventListener('beforeunload', () => {
                if (!ready) return;
                finalizeActive();
                save(true);
            });
        }
        if (typeof I18n !== 'undefined' && typeof I18n.onChange === 'function') I18n.onChange(render);
        initPromise = (async () => {
            const stored = await readStored();
            const state = IdeHoursModel.normalizeState(stored);
            history = state.history.slice();
            const now = nowMs();
            finish(state.active, now);
            active = { id: newSessionId(now), startedAt: now, lastSeenAt: now };
            ready = true;
            save();
            if (!heartbeatTimer) heartbeatTimer = setInterval(heartbeat, HEARTBEAT_MS);
            render();
        })();
        return initPromise;
    }

    function onShown() {
        startTick();
    }

    function onHidden() {
        stopTick();
    }

    return { init, render, onShown, onHidden };
})();
