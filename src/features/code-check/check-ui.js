/**
 * CodeCheck is one dock view. The worker keeps running independently of the
 * selected view, but hidden lists and open settings never redraw as you type.
 */
const CodeCheckUI = (() => {
    const byId = id => document.getElementById(id);
    const icon = id => `<svg class="ico" aria-hidden="true"><use href="#i-${id}"/></svg>`;
    const t = (text, ...args) => escHtml(I18n.t(text, ...args));
    const severityNames = { info: 'Info', warning: 'Warning', error: 'Error' };
    const severityIcons = { info: 'info-duo', warning: 'warning-fill', error: 'x-circle-fill' };
    const pageSize = 100;
    const initialSettings = new WeakMap();
    let panel;
    let state = { status: 'idle', report: null, name: '', visible: false };
    let view = 'issues';
    let count = pageSize;

    function init() {
        panel = byId('code-check-panel');
        // This view translates at render time. Source text, file names and
        // diagnostics must never be matched against the UI dictionary.
        panel.setAttribute('data-i18n-skip', '');
        byId('code-check-run').addEventListener('click', () => CodeCheck.runFull());
        byId('code-check-config').addEventListener('click', () => {
            if (byId('cc-settings')) closeSettings();
            else openSettings(App.settings.codeCheck);
        });
        panel.addEventListener('click', event => {
            const button = event.target.closest('button');
            if (!button) return;
            const { ccView, peak, index } = button.dataset;
            if (ccView) {
                view = ccView;
                count = pageSize;
                draw();
                panel.querySelector('[aria-pressed="true"]')?.focus();
            } else if (index !== undefined) {
                CodeCheck.reveal(state.report[view][index]);
            } else if (peak) {
                const { functions, max } = state.report;
                const fn = functions.find(item => item[peak] === max[peak]);
                if (fn) CodeCheck.reveal(fn);
            } else if (button.id === 'cc-more') {
                count += pageSize;
                const start = count - pageSize;
                button.insertAdjacentHTML('beforebegin', rows(start));
                if (count >= state.report[view].length) button.remove();
                panel.querySelector(`[data-index="${start}"]`)?.focus({ preventScroll: true });
            } else if (button.id === 'cc-check-now') CodeCheck.runFull();
            else if (button.id === 'cc-cancel') closeSettings();
            else if (button.id === 'cc-reset') openSettings(CodeCheckRules.preset());
        });
        I18n.onChange(() => {
            const form = byId('cc-settings');
            if (form) openSettings(readSettings(form));
            // Translate cached diagnostics and Monaco hover messages as well.
            CodeCheck.applySettings();
        });
    }

    function render(next) {
        if (state.name !== next.name || state.report !== next.report) count = pageSize;
        state = next;
        const total = next.report?.issues.length || 0;
        const badge = byId('code-check-count');
        badge.textContent = total > 99 ? '99+' : String(total);
        badge.classList.toggle('hidden', !total);
        byId('code-check-run').disabled = !!byId('cc-settings') || ['running', 'unsupported'].includes(state.status);
        if (panel && state.visible && !byId('cc-settings')) draw();
    }

    function notice(symbol, text, action = '') {
        return `<div class="cc-notice" role="status">${icon(symbol)}
            <span>${text}</span>
            ${action ? `<button type="button" class="cc-action cc-primary" id="cc-check-now">${t(action)}</button>` : ''}
        </div>`;
    }

    function scoreSummary({ scoring, deduction, unknown, incomplete }) {
        if (!scoring) return '';
        const points = deduction ? '−' + deduction : '0';
        const total = unknown || incomplete ? (deduction ? points + ' + ?' : '?') : points;
        return `<span class="cc-score${deduction || incomplete || unknown ? ' cc-over' : ''}" role="status">
            ${t('Estimated deduction')} <b>${total}</b>
        </span>`;
    }

    function draw() {
        const { name, status, report, mode } = state;
        if (!report || status !== 'ready') {
            if (status === 'error') panel.innerHTML = notice('warning-circle-duo', t('CodeCheck could not analyze this file.'), 'Retry');
            else if (status === 'unsupported') panel.innerHTML = notice('file-text-duo', t('Open a C or C++ file to check its code.'));
            else if (status === 'idle') panel.innerHTML = notice('list-checks-duo', t('Check this file for complexity and coding issues.'), 'Full Check');
            else panel.innerHTML = notice('magnifying-glass', t('Checking…'));
            return;
        }
        const config = App.settings.codeCheck;
        const tab = (id, title) => `<button type="button" data-cc-view="${id}" aria-pressed="${id === view}">${t(title)} <b>${report[id].length}</b></button>`;
        const notes = [
            report.incomplete && t('Some code could not be parsed. Results are partial.'),
            report.conditional && t('All conditional compilation branches are included.'),
            report.markerLimit && t('Only the first {0} issues are marked in the editor.', report.markerLimit),
            report.scoring && report.unknown && t('The deduction above the last limit is unset.')
        ].filter(Boolean);
        panel.innerHTML = `<div class="cc-overview">
            <div class="cc-switch">${tab('issues', 'Issues')}${tab('functions', 'Functions')}</div>
            <span class="cc-filename" title="${escHtml(name)}">${escHtml(name)}</span>
            ${mode === 'live' ? `<span class="cc-live">${t('Live')}</span>` : ''}
            ${scoreSummary(report)}
        </div>
        <div class="cc-metrics">
            ${metric(config.metric, config.metric === 'cc' ? 'Max CC' : 'Max CCA', 'complexity')}
            ${metric('length', 'Function lines')}${metric('depth', 'Depth')}${metric('params', 'Params')}
        </div>
        ${notes.length ? `<div class="cc-notes">${notes.join(' ')}</div>` : ''}
        ${list()}`;
    }

    function metric(key, label, rule = key) {
        const { enabled, limit } = App.settings.codeCheck.rules[rule];
        const value = state.report.max[key];
        const title = `${CodeCheckRules.label(rule)} · ${I18n.t('Jump to maximum')}`;
        return `<button type="button" data-peak="${key}" title="${escHtml(title)}"
            ${state.report.functions.length ? '' : 'disabled'} class="${enabled && value > limit ? 'cc-over' : ''}">
            <span>${t(label)}</span><b>${state.report.functions.length ? value : '–'}</b>${enabled ? `<span>/ ${limit}</span>` : ''}
        </button>`;
    }

    function list() {
        const report = state.report;
        if (!report[view].length) {
            if (view === 'functions') return notice('code-duo', t('No functions found.'));
            if (report.incomplete) return notice('info-duo', t('No issues in the parsed code.'));
            return notice('check-circle', t('No issues'));
        }
        return `<div class="cc-list">
            ${view === 'functions' ? `<div class="cc-function-head"><span>${t('Function')}</span>
                <span>CC</span><span>CCA</span><span>${t('Code lines')}</span><span>${t('Depth')}</span><span>${t('Params')}</span></div>` : ''}
            ${rows(0)}
            ${report[view].length > count ? `<button type="button" id="cc-more" class="cc-action">${t('Show more rows')}</button>` : ''}
        </div>`;
    }

    function rows(start) {
        const row = view === 'functions' ? functionRow : issueRow;
        return state.report[view].slice(start, count).map((item, index) => row(item, start + index)).join('');
    }

    function issueRow(issue, index) {
        const { severity, line, col, points, message } = issue;
        const hint = `${I18n.t(severityNames[severity])} · ${CodeCheckRules.label(issue.rule)}`;
        return `<button type="button" class="cc-issue cc-${severity}" data-index="${index}" title="${escHtml(hint)}">
            <span class="cc-symbol" aria-label="${t(severityNames[severity])}">${icon(severityIcons[severity])}</span>
            <span class="cc-message">${escHtml(message)}</span>
            ${state.report.scoring ? `<b>${points === null ? '?' : points ? '−' + points : ''}</b>` : ''}
            <span class="cc-line">${line}:${col}</span></button>`;
    }

    function functionRow(fn, index) {
        const config = App.settings.codeCheck;
        const cell = key => {
            const rule = config.rules[key === config.metric ? 'complexity' : key];
            const high = rule?.enabled && fn[key] > rule.limit;
            return `<span class="${high ? 'cc-over' : ''}">${fn[key]}</span>`;
        };
        return `<button type="button" class="cc-function" data-index="${index}">
            <span title="${escHtml(fn.name)}"><small>${fn.line}</small> ${escHtml(fn.name)}</span>
            ${['cc', 'cca', 'length', 'depth', 'params'].map(cell).join('')}
        </button>`;
    }

    // Settings are a draft until Save. Every field has a keyboard-accessible
    // label, including the repeated controls in the rule table.
    function check(name, checked, label) {
        return `<input type="checkbox" name="${name}" aria-label="${escHtml(label)}" ${checked ? 'checked' : ''}>`;
    }

    function number(name, value, label, min = 0, max = 100, optional = false) {
        return `<input type="number" min="${min}" max="${max}" name="${name}" value="${escHtml(value)}"
            aria-label="${escHtml(label)}" ${optional ? 'placeholder="?"' : 'required'}>`;
    }

    function select(name, value, all, label) {
        const options = Object.entries(all).map(([key, text]) =>
            `<option value="${key}" ${key === value ? 'selected' : ''}>${t(text)}</option>`);
        return `<select name="${name}" aria-label="${escHtml(label)}">${options.join('')}</select>`;
    }

    function ruleRow(id, rule) {
        const label = CodeCheckRules.label(id);
        const field = key => label + ' · ' + I18n.t(key);
        const limit = ['complexity', 'length', 'depth', 'params'].includes(id);
        return `<div class="cc-rule">
            <label>${check(id + '.enabled', rule.enabled, label)}${escHtml(label)}</label>
            ${select(id + '.severity', rule.severity, severityNames, field('Severity'))}
            ${limit ? number(id + '.limit', rule.limit, field('Limit'), 1, 9999) : '<span>–</span>'}
            ${check(id + '.score', rule.score, field('Score'))}
            ${id === 'complexity' ? '<span>–</span>' : number(id + '.points', rule.points, field('Points'))}
        </div>`;
    }

    function bandRow(band, i) {
        const max = band.max === null ? '∞' : number('band' + i, band.max, I18n.t('Limit') + ' ' + (i + 1), 1, 9999 + i * 5);
        const points = i ? number('bandPoints' + i, band.points, I18n.t('Points') + ' ' + (i + 1), 0, 100, i === 3) : '0';
        return `<div class="cc-band"><span data-from="${i}"></span> – ${max} <span>→</span> ${i ? '−' : ''}${points}</div>`;
    }

    function importProfile(form) {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.json';
        input.addEventListener('change', async () => {
            const file = input.files[0];
            if (!file || !form.isConnected) return;
            if (file.size > CodeCheckRules.profileMaxBytes) {
                showToast(I18n.t('CodeCheck profiles must be {0} KB or smaller.', CodeCheckRules.profileMaxBytes / 1024), 'error');
                return;
            }
            let next;
            try {
                const text = await file.text();
                if (!form.isConnected) return;
                next = CodeCheckRules.importProfile(text, readSettings(form));
            } catch {
                if (form.isConnected) showToast(I18n.t('Choose a valid CodeCheck JSON profile.'), 'error');
                return;
            }
            openSettings(next);
            showToast(I18n.t('Profile imported. Save to apply it.'));
        }, { once: true });
        input.click();
    }

    async function exportProfile(form) {
        if (!form.reportValidity()) return;
        try {
            const content = CodeCheckRules.exportProfile(readSettings(form));
            const result = await window.electronAPI.saveFileDialog({ content, defaultPath: 'codecheck-profile.json' });
            if (result?.canceled) return;
            if (!result?.success) throw new Error(result?.error);
            showToast(I18n.t('CodeCheck profile exported.'), 'success');
        } catch {
            showToast(I18n.t('Could not export the CodeCheck profile.'), 'error');
        }
    }

    function openSettings(config) {
        const { presets, callLists } = CodeCheckRules;
        const metrics = { cc: 'CC · Count each case', cca: 'CCA · Count each switch' };
        byId('code-check-run').disabled = true;
        byId('code-check-config').setAttribute('aria-pressed', 'true');
        panel.innerHTML = `<form id="cc-settings">
            <div class="cc-actions">
                <button type="button" id="cc-reset" class="cc-action">${t('Reset to Defaults')}</button>
                <button type="button" id="cc-cancel" class="cc-action">${t('Cancel')}</button>
                <button type="submit" id="cc-save" class="cc-action cc-primary">${t('Save')}</button>
            </div>
            <div class="cc-fields">
                <div class="cc-config-options">
                    <label>${t('Preset')} ${select('preset', config.preset, presets, I18n.t('Preset'))}</label>
                    <div class="cc-profile-actions">
                        <button type="button" id="cc-import" class="cc-action">${t('Import JSON')}</button>
                        <button type="button" id="cc-export" class="cc-action">${t('Export JSON')}</button>
                    </div>
                </div>
                <div class="cc-config-options">
                    <label>${check('live', config.live, I18n.t('Live checks'))} ${t('Live checks')}</label>
                    <label>${t('Delay (ms)')} ${number('delay', config.delay, I18n.t('Delay (ms)'), 100, 5000)}</label>
                    <label>${check('markers', config.markers, I18n.t('Editor markers'))} ${t('Editor markers')}</label>
                    <label>${check('scoring', config.scoring, I18n.t('Enable scoring'))} ${t('Enable scoring')}</label>
                </div>
                <div class="cc-config-options">
                    <label>${t('Cyclomatic complexity')} ${select('metric', config.metric, metrics, I18n.t('Cyclomatic complexity'))}</label>
                    <label>${t('Risky function list')} ${select('callList', config.callList, callLists, I18n.t('Risky function list'))}</label>
                </div>
                <label class="cc-extra">${t('Custom risky functions')}
                    <input type="text" name="extraCalls" autocomplete="off" spellcheck="false"
                        value="${escHtml(config.extraCalls.join(', '))}" placeholder="freopen, system"
                        title="${t('Enter function names separated by commas or spaces.')}">
                </label>
                <fieldset class="cc-grading">
                    <legend>${t('Complexity range → deduction. Leave the last value blank if unknown.')}</legend>
                    <div class="cc-bands">${config.bands.map(bandRow).join('')}</div>
                    <p>${t('Limits are scored once per file using the maximum. Other rules deduct points per issue.')}</p>
                </fieldset>
                <div class="cc-rule-grid">
                    <div class="cc-rule cc-head">${['Rule', 'Severity', 'Limit', 'Score', 'Points'].map(text => `<span>${t(text)}</span>`).join('')}</div>
                    ${CodeCheckRules.ids.map(id => ruleRow(id, config.rules[id])).join('')}
                </div>
            </div>
        </form>`;
        const form = byId('cc-settings');
        const controls = form.elements;
        initialSettings.set(form, config);
        if (config.imported) {
            const name = I18n.t('Imported: {0}', config.imported.name);
            controls.preset.add(new Option(name, 'imported', false, config.preset === 'imported'));
        }
        byId('cc-import').addEventListener('click', () => importProfile(form));
        byId('cc-export').addEventListener('click', () => exportProfile(form));
        const validateCalls = () => {
            const valid = controls.extraCalls.value.split(/[\s,，]+/).every(s => !s || /^[a-zA-Z_]\w*$/.test(s));
            controls.extraCalls.setCustomValidity(valid ? '' : I18n.t('Enter function names separated by commas or spaces.'));
        };
        controls.extraCalls.addEventListener('input', validateCalls);
        validateCalls();
        // Editing either representation of the same limit updates the other.
        const limit = controls['complexity.limit'];
        const updateRanges = () => {
            form.querySelectorAll('[data-from]').forEach((from, i) => {
                const previous = i && controls['band' + (i - 1)].valueAsNumber;
                from.textContent = Number.isFinite(previous) ? previous + 1 : '?';
                if (i < 3) controls['band' + i].min = previous + 1 || 1;
            });
        };
        const toggleScoring = () => {
            const enabled = controls.scoring.checked;
            const grading = form.querySelector('.cc-grading');
            grading.hidden = grading.disabled = !enabled;
            form.querySelector('.cc-rule-grid').classList.toggle('cc-unscored', !enabled);
            for (const el of form.querySelectorAll('input[name$=".score"], input[name$=".points"]')) el.disabled = !enabled;
            if (enabled) {
                // An independently edited threshold can exceed a hidden scoring band.
                for (let i = 1; i <= 2; ++i) {
                    const prev = controls['band' + (i - 1)].valueAsNumber;
                    const next = controls['band' + i];
                    if (next.valueAsNumber <= prev) next.value = prev + 5;
                }
                updateRanges();
            }
        };
        toggleScoring();
        controls.scoring.addEventListener('change', toggleScoring);
        form.addEventListener('input', event => {
            if (event.target === limit) controls.band0.value = limit.value;
            if (event.target === controls.band0) limit.value = controls.band0.value;
            if (event.target === limit || event.target.name.startsWith('band')) updateRanges();
        });
        controls.preset.addEventListener('change', () => {
            openSettings(CodeCheckRules.selectPreset(controls.preset.value, readSettings(form)));
        });
        form.addEventListener('keydown', event => {
            if (event.key === 'Escape') {
                event.stopPropagation();
                closeSettings();
            }
        });
        form.addEventListener('submit', async event => {
            event.preventDefault();
            const previous = App.settings.codeCheck;
            const next = CodeCheckRules.normalize(readSettings(form));
            App.settings.codeCheck = next;
            byId('cc-save').disabled = true;
            try {
                const saved = await saveSettings();
                if (saved?.success === false) throw new Error(saved.error);
            } catch {
                if (App.settings.codeCheck === next) App.settings.codeCheck = previous;
                showToast(I18n.t('Save failed'), 'error');
                form.querySelector('#cc-save').disabled = false;
                return;
            }
            CodeCheck.applySettings();
            closeSettings();
        });
    }

    function readSettings(form) {
        const fields = form.elements;
        // A change event already has the new selection. Keep the outgoing preset
        // and the original imported rules separate from the edited values.
        const config = structuredClone(initialSettings.get(form));
        config.live = fields.live.checked;
        config.markers = fields.markers.checked;
        config.delay = fields.delay.valueAsNumber;
        config.metric = fields.metric.value;
        config.scoring = fields.scoring.checked;
        config.callList = fields.callList.value;
        config.extraCalls = fields.extraCalls.value.split(/[\s,，]+/).filter(Boolean);
        for (const id of CodeCheckRules.ids) {
            const rule = config.rules[id];
            rule.enabled = fields[id + '.enabled'].checked;
            rule.score = fields[id + '.score'].checked;
            rule.severity = fields[id + '.severity'].value;
            for (const field of ['limit', 'points']) {
                const el = fields[id + '.' + field];
                if (el) rule[field] = el.valueAsNumber;
            }
        }
        config.bands.forEach((band, i) => {
            if (!i) {
                band.max = config.rules.complexity.limit;
                return;
            }
            if (i < 3) band.max = fields['band' + i].valueAsNumber;
            const el = fields['bandPoints' + i];
            band.points = el.value === '' ? null : el.valueAsNumber;
        });
        return config;
    }

    function closeSettings() {
        byId('code-check-config').setAttribute('aria-pressed', 'false');
        panel.replaceChildren();
        render(state);
    }

    return { init, render };
})();
