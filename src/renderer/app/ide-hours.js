const IdeHours = (() => {
    const STATE_NAME = 'ide-hours';
    const HEARTBEAT_MS = 15000;
    const TICK_MS = 1000;

    let history = [];
    let active = null;
    let initPromise = null;
    let ready = false;
    let tickTimer = null;
    let heartbeatTimer = null;
    let sessionSeq = 0;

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
        if (active && now > active.lastSeenAt) active.lastSeenAt = now;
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
        const summary = IdeHoursModel.summarize({ history, active }, nowMs());
        setText('ide-hours-total', IdeHoursModel.formatHours(summary.totalMs));
        setText('ide-hours-history', IdeHoursModel.formatDuration(summary.historyMs));
        setText('ide-hours-active', IdeHoursModel.formatActive(summary.activeMs));
        setText('ide-hours-sessions', summary.sessions === 1 ? translate('1 session') : translate('{0} sessions', summary.sessions));
    }

    function tick() {
        touch();
        render();
    }

    function startTick() {
        render();
        if (!tickTimer) tickTimer = setInterval(tick, TICK_MS);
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
