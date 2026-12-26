const IdeHoursModel = (() => {
    const UNIT_MS = {
        ms: 1, msec: 1, millisecond: 1, milliseconds: 1,
        s: 1000, sec: 1000, secs: 1000, second: 1000, seconds: 1000,
        m: 60000, min: 60000, mins: 60000, minute: 60000, minutes: 60000,
        h: 3600000, hr: 3600000, hour: 3600000, hours: 3600000
    };
    const START_KEYS = ['startedAt', 'startTime', 'started', 'start'];
    const END_KEYS = ['endedAt', 'endTime', 'ended', 'end'];
    const SEEN_KEYS = ['lastSeenAt', 'lastSeen', 'updatedAt', 'heartbeatAt', 'seenAt'];
    const DURATION_FIELDS = [
        { factor: 1, keys: ['durationMs', 'durationMillis', 'durationMilliseconds', 'elapsedMs'] },
        { factor: 1000, keys: ['durationSec', 'durationSecs', 'durationSeconds', 'elapsedSec', 'elapsedSeconds', 'seconds'] },
        { factor: 60000, keys: ['durationMin', 'durationMins', 'durationMinutes', 'elapsedMin', 'elapsedMinutes', 'minutes'] }
    ];

    function toNumber(value) {
        if (typeof value === 'number') return Number.isFinite(value) ? value : null;
        if (typeof value === 'string' && value.trim() !== '') {
            const parsed = Number(value);
            return Number.isFinite(parsed) ? parsed : null;
        }
        return null;
    }

    function clampMs(value) {
        const number = toNumber(value);
        if (number === null || number < 0) return null;
        return Math.min(number, Number.MAX_SAFE_INTEGER);
    }

    function addMs(first, second) {
        const sum = first + second;
        if (!Number.isFinite(sum)) return Number.MAX_SAFE_INTEGER;
        return Math.min(sum, Number.MAX_SAFE_INTEGER);
    }

    function unitFactor(unit) {
        if (typeof unit !== 'string') return null;
        return UNIT_MS[unit.trim().toLowerCase()] ?? null;
    }

    function parseDurationText(text) {
        const value = text.trim().toLowerCase();
        if (!value) return null;
        let total = 0;
        let found = false;
        let index = 0;
        const token = /([+-]?(?:\d+\.?\d*|\.\d+))\s*([a-z]+)/y;
        while (index < value.length) {
            token.lastIndex = index;
            const match = token.exec(value);
            if (!match) return null;
            const factor = unitFactor(match[2]);
            if (factor === null) return null;
            const number = Number(match[1]);
            if (!Number.isFinite(number)) return null;
            total += number * factor;
            found = true;
            index = token.lastIndex;
            while (index < value.length && /\s/.test(value[index])) index++;
        }
        return found && Number.isFinite(total) ? total : null;
    }

    function explicitDuration(record) {
        for (const { factor, keys } of DURATION_FIELDS) {
            const key = keys.find(name => record[name] !== undefined && record[name] !== null && record[name] !== '');
            if (key === undefined) continue;
            const number = toNumber(record[key]);
            return { found: true, ms: number === null ? null : number * factor };
        }
        const raw = record.duration;
        if (raw === undefined || raw === null || raw === '') return { found: false, ms: null };
        if (typeof raw === 'object') {
            for (const { factor, keys } of DURATION_FIELDS) {
                const key = keys.find(name => raw[name] !== undefined && raw[name] !== null && raw[name] !== '');
                if (key === undefined) continue;
                const number = toNumber(raw[key]);
                return { found: true, ms: number === null ? null : number * factor };
            }
            const nested = raw.value ?? raw.amount ?? raw.count;
            const unitRaw = raw.unit ?? raw.units;
            const number = toNumber(nested);
            const factor = unitFactor(unitRaw);
            if (number === null || factor === null) return { found: true, ms: null };
            return { found: true, ms: number * factor };
        }
        if (typeof raw === 'string' && /[a-z]/i.test(raw)) {
            return { found: true, ms: parseDurationText(raw) };
        }
        const number = toNumber(raw);
        if (number === null) return { found: true, ms: null };
        const unit = record.durationUnit ?? record.unit;
        const factor = unit === undefined ? 1 : unitFactor(unit);
        if (factor === null) return { found: true, ms: null };
        return { found: true, ms: number * factor };
    }

    function firstNumber(record, keys) {
        for (const key of keys) {
            const value = toNumber(record[key]);
            if (value !== null) return value;
        }
        return null;
    }

    function normalizeId(value) {
        if (typeof value === 'string' && value.trim()) return value.trim();
        if (typeof value === 'number' && Number.isFinite(value)) return String(value);
        return null;
    }

    function recordSignature(record) {
        const start = firstNumber(record, START_KEYS);
        const end = firstNumber(record, END_KEYS);
        const explicit = explicitDuration(record);
        return `${start ?? ''}|${end ?? ''}|${explicit.found ? explicit.ms ?? '' : ''}`;
    }

    function normalizeSession(record) {
        if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
        const start = firstNumber(record, START_KEYS);
        const end = firstNumber(record, END_KEYS);
        if (start !== null && end !== null && end < start) return null;

        let durationMs;
        const explicit = explicitDuration(record);
        if (explicit.found) {
            durationMs = clampMs(explicit.ms);
            if (durationMs === null || durationMs <= 0) return null;
        } else if (start !== null && end !== null) {
            durationMs = clampMs(end - start);
            if (durationMs === null || durationMs <= 0) return null;
        } else {
            return null;
        }

        const startedAt = start !== null ? start : null;
        const endedAt = end !== null ? end : (startedAt !== null ? startedAt + durationMs : null);
        return {
            id: normalizeId(record.id ?? record.sessionId),
            startedAt,
            endedAt: Number.isFinite(endedAt) ? endedAt : null,
            durationMs
        };
    }

    function normalizeActive(record) {
        if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
        const startedAt = firstNumber(record, START_KEYS);
        if (startedAt === null) return null;
        const seen = firstNumber(record, SEEN_KEYS);
        return {
            id: normalizeId(record.id ?? record.sessionId),
            startedAt,
            lastSeenAt: seen !== null && seen >= startedAt ? seen : startedAt
        };
    }

    function normalizeState(raw) {
        let historySource = [];
        let activeSource = null;
        if (Array.isArray(raw)) {
            historySource = raw;
        } else if (raw && typeof raw === 'object') {
            if (Array.isArray(raw.history)) historySource = raw.history;
            else if (Array.isArray(raw.sessions)) historySource = raw.sessions;
            activeSource = raw.active ?? raw.currentSession ?? raw.current ?? null;
        }

        const history = [];
        const seenIds = new Set();
        const seenSignatures = new Set();
        for (const record of historySource) {
            const session = normalizeSession(record);
            if (!session) continue;
            const idKey = session.id !== null ? `id:${session.id}` : null;
            const signature = `sig:${recordSignature(record)}`;
            if (idKey ? seenIds.has(idKey) : seenSignatures.has(signature)) continue;
            if (idKey) seenIds.add(idKey);
            else seenSignatures.add(signature);
            history.push(session);
        }

        return {
            history,
            active: normalizeActive(activeSource)
        };
    }

    function summarize(raw, now = Date.now()) {
        const state = normalizeState(raw);
        const current = toNumber(now) ?? Date.now();
        let historyMs = 0;
        for (const session of state.history) historyMs = addMs(historyMs, session.durationMs);

        let activeMs = 0;
        let active = false;
        if (state.active) {
            const duplicate = state.history.some(session => (state.active.id !== null && session.id === state.active.id)
                || (session.startedAt !== null && session.startedAt === state.active.startedAt));
            if (!duplicate) {
                const elapsed = clampMs(current - state.active.startedAt);
                if (elapsed !== null && elapsed > 0) {
                    activeMs = elapsed;
                    active = true;
                }
            }
        }

        return {
            totalMs: addMs(historyMs, activeMs),
            historyMs,
            activeMs,
            sessions: state.history.length,
            active,
            empty: state.history.length === 0 && !active
        };
    }

    /**
     * What the tab shows: the last `count` local days (oldest first, the last one is today) and the
     * figures made from them. A session over midnight is split; one with no date counts only in the
     * total. The average is over the earlier days the IDE was used.
     */
    function stats(raw, now = Date.now(), count = 7) {
        const { active } = summarize(raw, now);
        const state = normalizeState(raw);
        const spans = state.history
            .filter(session => session.endedAt !== null)
            .map(session => [session.endedAt - session.durationMs, session.endedAt]);
        if (active) spans.push([state.active.startedAt, now]);

        const dayStart = (time, offset = 0) => {
            const date = new Date(time);
            return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset).getTime();
        };
        const perDay = new Map();
        for (const [from, to] of spans) {
            // The limit is for a broken record that claims to last for years.
            for (let start = dayStart(from), i = 0; start < to && i < 400; i++) {
                const end = dayStart(start, 1);
                const ms = Math.min(to, end) - Math.max(from, start);
                if (ms > 0) perDay.set(start, (perDay.get(start) || 0) + ms);
                start = end;
            }
        }

        const days = Array.from({ length: count }, (_, i) => {
            const start = dayStart(now, i - count + 1);
            return { start, ms: perDay.get(start) || 0 };
        });
        // Today, hour by hour.
        const today = new Date(now);
        const hours = Array.from({ length: 24 }, (_, hour) => {
            const at = add => new Date(today.getFullYear(), today.getMonth(), today.getDate(), hour + add).getTime();
            return spans.reduce((ms, [from, to]) => ms + Math.max(0, Math.min(to, at(1)) - Math.max(from, at(0))), 0);
        });
        const used = [...perDay].filter(([start]) => start < dayStart(now)).map(([, ms]) => ms);
        const sum = list => list.reduce((total, ms) => total + ms, 0);
        let streak = 0;
        while (perDay.has(dayStart(now, -streak))) streak++;
        let bestStreak = 0;
        for (const start of perDay.keys()) {
            if (perDay.has(dayStart(start, -1))) continue;
            let length = 1;
            while (perDay.has(dayStart(start, length))) length++;
            bestStreak = Math.max(bestStreak, length);
        }
        return {
            days,
            hours,
            todayMs: perDay.get(dayStart(now)) || 0,
            weekMs: sum(days.slice(-7).map(day => day.ms)),
            averageMs: used.length ? sum(used) / used.length : 0,
            streak,
            bestStreak
        };
    }

    function formatDuration(ms) {
        const value = clampMs(ms);
        if (value === null) return '—';
        if (value < 60000) return value > 0 ? '<1m' : '0m';
        const totalMinutes = Math.floor(value / 60000);
        const hours = Math.floor(totalMinutes / 60);
        const minutes = totalMinutes % 60;
        if (!hours) return `${minutes}m`;
        if (!minutes) return `${hours}h`;
        return `${hours}h ${minutes}m`;
    }

    function formatActive(ms) {
        const value = clampMs(ms);
        if (value === null) return '—';
        if (value < 1000) return value > 0 ? '<1s' : '0s';
        const totalSeconds = Math.floor(value / 1000);
        const hours = Math.floor(totalSeconds / 3600);
        const minutes = Math.floor((totalSeconds % 3600) / 60);
        const seconds = totalSeconds % 60;
        if (hours) return minutes ? `${hours}h ${minutes}m` : `${hours}h`;
        if (minutes) return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
        return `${seconds}s`;
    }

    /** A running clock: 4:07, 2:35:12. */
    function formatClock(ms) {
        const value = clampMs(ms);
        if (value === null) return '—';
        const seconds = Math.floor(value / 1000);
        const two = number => String(number).padStart(2, '0');
        const hours = Math.floor(seconds / 3600);
        const minutes = Math.floor(seconds / 60) % 60;
        return `${hours ? `${hours}:${two(minutes)}` : minutes}:${two(seconds % 60)}`;
    }

    return {
        UNIT_MS,
        toNumber,
        normalizeState,
        summarize,
        stats,
        formatClock,
        formatDuration,
        formatActive
    };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = IdeHoursModel; else window.IdeHoursModel = IdeHoursModel;
