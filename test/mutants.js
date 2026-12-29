'use strict';

/*
 * Would the tests notice a mistake? Makes one at a time in the code a wrong verdict or a hostile theme
 * would get through, and runs the suites that should fail then. The files on the disk stay as they are:
 * the mistake is put in while the suite loads them.
 *   npm run test:mutants [-- <words in a mutant's file or name>]
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');

const ROOT = path.join(__dirname, '..');

/** file: [suites, [what is broken, the code, what stands there instead]] */
const MUTANTS = {
    'app/shared/judge.js': [['judge', 'random-checks'], [
        ['ten times the tolerance', 'const EPS = 1e-6', 'const EPS = 1e-5'],
        ['a tenth of the tolerance', 'const EPS = 1e-6', 'const EPS = 1e-7'],
        ['no relative error', ' || diff <= EPS * Math.abs(e)', ''],
        ['no absolute error', 'diff <= EPS || ', ''],
        ['integers are compared loosely', '!/[.eE]/.test(expected) || ', ''],
        ['any number is right for a huge one', 'if (!Number.isFinite(a) || !Number.isFinite(e)) return false;', ''],
        ['more output than expected is right', 'matched = !ma && !me; break;', 'matched = !me; break;'],
        ['less output than expected is right', 'matched = !ma && !me; break;', 'matched = !ma; break;'],
        ['nocase minds the case', "mode === 'nocase'", 'false'],
        ['lines is tokens', "if (mode === 'lines')", 'if (false)'],
        ['spaces at the end of a line count', 'line.trimEnd()', 'line'],
        ['a lone CR is no line end', ".replace(/\\r/g, '\\n')", ''],
    ]],
    'app/shared/theme-package.js': [['theme-package', 'random-checks', 'theme-store', 'theme-server'], [
        ['any text is a colour', "matches(HEX_COLOR, value) ||", "typeof value === 'string' ||"],
        ['a colour may be in a list', "typeof value === 'string' && pattern.test(value)", 'pattern.test(value)'],
        ['a colour may have more behind it', '[0-9a-f]{8})$/i;\nconst SYNTAX_COLOR', '[0-9a-f]{8})/i;\nconst SYNTAX_COLOR'],
        ['any shadow', "if (value === 'none') return true;", 'return true;'],
        ['any background', 'bundledFiles.has(value))', 'true)'],
        ['unknown values are not named', "if (!allowUnknown) bad(where, 'is not allowed');", ''],
        ['links in a name', "else if (LINK.test(value) || value.includes('://'))", 'else if (false)'],
        ['invisible letters in a name', ' || INVISIBLE.test(value)', ''],
        ['any sign in a name', '|| !PLAIN_TEXT.test(value) ', ''],
        ['unreadable text', 'const MIN_CONTRAST = 2.5', 'const MIN_CONTRAST = 0'],
        ['Windows device names as folders', ' && !RESERVED_ID.test(id)', ''],
        ['data behind a picture', '|| 20 + chunk + (chunk & 1) !== bytes.length', ''],
        ['a picture of any size', '|| Math.max(width, height) > limit.maxSide', ''],
        ['any head on a video', 'if (videoHead(about, bytes.length - HEAD.bytes).some((byte, i) => byte !== bytes[i]))', 'if (false)'],
        ['any flags on a frame', 'bytes[at + 8] !== (key ? 0x80 : 0) || ', ''],
        ['a frame longer than the file', ' || end > bytes.length', ''],
        ['a video of any length', ' || duration > VIDEO.maxMs', ''],
        ['a video of any size', 'if (Math.min(width, height) < 16 || Math.max(width, height) > VIDEO.maxSide)', 'if (false)'],
        ['frames of another size than the head says', 'if (key && (key.width !== width || key.height !== height))', 'if (false)'],
        ['frames that go back in time', 'time <= last || ', ''],
        ['a listed picture of any size', ' || bytes > limitOf(theme, kind).maxBytes) return null', ') return null'],
        ['a hash that is a path', '!matches(SHA256, sha256) || ', ''],
    ]],
    'src/renderer/ui/theme-marketplace.js': [['theme-trying'], [
        ['Undo leads to the last theme, not the first', 'before: last && !isSettled ? last.before : now', 'before: now'],
        ['a theme used for a while is not the one to go back to', 'last.visit !== this._visit && Date.now() - last.at > this.SETTLED_MS', 'false'],
        ['a look at the window forgets where Undo leads', ' && Date.now() - last.at > this.SETTLED_MS', ''],
        ['a theme used for a while goes away', 'if (isSettled && App.settings.appearance.theme !== now) this._tried.delete(last.themeId);', ''],
        ['a theme used for a while stays only tried when the next one fails', 'if (isSettled && App.settings.appearance.theme !== now)', 'if (isSettled)'],
        ['Undo leaves what was tried', 'if (App.settings.appearance.theme === worn.before) await this._tidyTried();', ''],
        ['the theme that is on is tidied away', 'filter(([id]) => id !== App.settings.appearance.theme)', 'filter(() => true)'],
        ['Undo is lost when a theme cannot be saved', 'this._worn = lastWorn;', ''],
        ['what was tried is forgotten when a theme cannot be saved', 'for (const [id, undo] of lastTried) this._tried.set(id, undo);', ''],
        ['a theme left in Settings goes away', 'this._tried.delete(this._worn?.themeId);', ''],
        ['a theme chosen in Settings goes away', 'this._tried.delete(themeId);\n            this._worn = null;', 'this._worn = null;'],
        ['Undo leads to a deleted theme', 'if (this._worn?.before === themeId)', 'if (false)'],
        ['deleting any theme ends Undo', 'if (this._worn?.before === themeId)', 'if (true)'],
    ]],
    'src/features/file-explorer/file-explorer.js': [['contest-states'], [
        ['a file that cannot be read is replaced', "if (error) return { meta: null, error };", ''],
        ['a file that is no contest is replaced', "if (!data || typeof data !== 'object' || Array.isArray(data)) return { meta: null, error: 'not a contest' };", 'if (!data) return { meta: null };'],
        ['a refresh forgets the time since the last save', 'Math.max(this.accumulated[p.id] || 0, Number(p.timeSpentMs) || 0)', 'Number(p.timeSpentMs) || 0'],
        ['closing the app forgets the time', 'if (this.contestMeta && this.SessionTimer.currentProblem) this', 'if (false) this'],
        ['a verdict during a refresh is lost', 'error || changes !== this._metaChanges', 'error'],
        ['a changed file is not read again', 'error || changes !== this._metaChanges', 'true'],
        ['a folder left while it was read is drawn', 'if (folder !== this.currentFolder) return;   // another folder was opened: its own refresh draws it', ''],
        ['a file of the same letter elsewhere is the problem', "if (key.slice(0, at) !== pathKey(this.contestFolder).replace(/\\/+$/, '')) return null;", ''],
        ['a renamed file is no problem any more', 'if (own) return own;', ''],
        ['any file of the letter is the problem', '\\.(cpp|cc|cxx|c)$/i.exec(key.slice(at + 1))', '\\.(\\w+)$/i.exec(key.slice(at + 1))'],
        ['running an accepted problem takes the verdict away', "prob.ojAccepted && ns !== 'ac' && this.isClockOf(this.contestFolder)", 'false'],
        ['a verdict of the judge can never change', "prob.ojAccepted && ns !== 'ac' && this.isClockOf(this.contestFolder)", "prob.ojAccepted && ns !== 'ac'"],
        ['a solve with another folder open is not counted', "if (event === 'judge-ac' && !prob)", 'if (false)'],
        ['problems without an id', ".filter(p => p && ((typeof p.id === 'string' && p.id) || Number.isFinite(p.id)))", '.filter(p => p)'],
    ]],
    'src/features/file-explorer/file-explorer-clock.js': [['contest-states'], [
        ['accepted before the start is forgotten', "if (prob.status === 'ac') prob.ojAccepted = true;", ''],
        ['a solve is kept after the judge refused it', 'else if (undone) { delete prob.solvedAtMs; delete prob.ojAccepted; }', ''],
        ['a clock set back makes the timer longer', "if (typeof heedClockSetBack === 'function') heedClockSetBack();", ''],
        ['wide digits are refused', "        text = text.normalize('NFKC');\n", ''],
    ]],
    'src/renderer/app/test-manager.js': [['contest-states'], [
        ['only the stopwatch on screen is kept when the clock is set back', ', ...App.tabs.map(tab => tab.testState?.problem)', ''],
        ['a paused stopwatch runs when the clock is set back', 'if (watch?.startedAt) watch.startedAt -= back;', 'if (watch) watch.startedAt -= back;'],
    ]],
    'app/shared/cpp-text.js': [['code-tools'], [
        ['the sign in a number opens a character', "(?<!\\w)\\d[\\w'.]*|", ''],
        ['a lost raw string is not noticed', 'return at === raws.length ? out : null;', 'return out;'],
    ]],
    'app/services/formatter/styles.js': [['code-tools'], [
        ['Format adds braces', "'--align-pointer=type'", "'--add-braces', '--align-pointer=type'"],
    ]],
    'app/services/formatter/astyle.js': [['code-tools'], [
        ['Format changes raw strings', "withRawStringsOf(code, Buffer.concat(out).toString('utf-8'))", "Buffer.concat(out).toString('utf-8')"],
    ]],
    'app/services/competitive/source-bundler.js': [['code-tools'], [
        ['an include in a comment is pasted', "if (isHidden(offset + line.indexOf('#'))) return line;", ''],
        ['pasted in an #if counts as pasted', 'p.branch.every((id, i) => branch[i] === id)', 'true'],
        ['#else is the same branch', 'else if (inner.length) inner[inner.length - 1] = ++branches;', ''],
        ['pasted twice without a guard', 'branch.length || before.length ?', 'false ?'],
        ['the BOM of a header stays', "return fs.readFileSync(full, 'utf8').replace(/^\\uFEFF/, '');", "return fs.readFileSync(full, 'utf8');"],
    ]],
    'src/features/suggestions/function-prototypes.js': [['code-tools', 'function-prototypes'], [
        ['CRLF breaks macros', "text = text.replace(/\\r\\n/g, '\\n');", ''],
        ['types from below main are used above it', 'late.has(word) || ', ''],
        ['functions in an #if get a prototype', ' || branchAt(f.startOffset).some((id, i) => mainBranch[i] !== id)', ''],
        ['a destructor gets a prototype', '~?\\s*$/.test(ret)', '$/.test(ret)'],
        ['const string s has no name', ' || ONLY_QUALIFIERS.test(before)', ''],
        ['a type known above main counts as late', 'if (!known.has(name)) (main', 'if (true) (main'],
        ['extern "C" is lost', '|| /\\bextern\\s*"/.test(f.seg) ', ''],
    ]],
    'src/renderer/ui/theme-customizer-view.js': [['gui/theme-colours'], [
        ['a picked colour loses its transparency', "target.value + (alpha === '00' ? '' : alpha)", 'target.value'],
        ['a clear colour stays clear when picked', "(alpha === '00' ? '' : alpha)", 'alpha'],
        ['the swatch paints without transparency', "swatch.style.setProperty('--tcf-swatch', isSafeCssValue(text) ? text : swatchColor(text));", "swatch.style.setProperty('--tcf-swatch', swatchColor(text));"],
        ['any text is a colour', "if (!text || /[<>{};]/.test(text)) return false;", 'return true;'],
        ['the search knows only English', "label + ' ' + (typeof I18n !== 'undefined' ? I18n.t(label) : '')", 'label'],
    ]],
    'src/renderer/ui/theme-customizer.js': [['gui/theme-colours'], [
        ['Revert forgets the colours made from this one', 'for (const name of [key, ...derived])', 'for (const name of [key])'],
        ['Revert leaves a colour the theme did not have', 'if (base.colors?.[name] === undefined) delete theme.colors[name];', "if (base.colors?.[name] === undefined) theme.colors[name] = '';"],
    ]],
    'src/renderer/ui/theme-manager.js': [['gui/theme-colours'], [
        ['a CSS colour is read without its transparency', "const alpha = rgb[4] === undefined ? '' : channel(rgb[4], 1);", "const alpha = '';"],
        ['menus over the code have the text colour of the app', "const back = solid(background) || '#1a2530', text = solid(foreground) || '#e0f0ff';", "const back = solid(background) || '#1a2530', text = back;"],
        ['text on the editor colour is never checked', 'return contrast < 3 ? ', 'return contrast < 0 ? '],
    ]],
    'src/renderer/app/core.js': [['gui/editor-actions'], [
        ['Enter does nothing in the rename box', "Enter: 'acceptRenameInput', ", ''],
        ['Escape does nothing in the rename box', ", Escape: 'cancelRenameInput'", ''],
        ['keys of the right pane go to the left one', '(App.activeEditor === 2 && App.editor2 ? App.editor2 : App.editor).trigger', 'App.editor.trigger'],
    ]],
    'src/features/terminal/terminal-manager.js': [['gui/editor-actions'], [
        ['a hidden terminal is written to', 'if (terminal && wasShown) {', 'if (terminal) {'],
        ['a program waits for a hidden terminal', '    if (terminal) releaseQueued();\n    while', '    while'],
        ['the newest line is below the edge', 'terminal?.scrollToBottom()', 'terminal'],
    ]],
    'src/features/suggestions/cpp-suggestions.js': [['gui/editor-actions'], [
        ["1'000 opens a character", " && !/(?:^|[^\\w'])\\d[\\w']*$/.test(text.slice(0, i))", ''],
    ]],
    'src/renderer/app/build.js': [['gui/input-output'], [
        ['judged by the test picked when it ends', "if (run.test) return run.test.outputPath ? '' : run.test.output || '';", ''],
        ['another test\'s answer judges a run on the own input', "if (selectedTestOf(tab)) return '';", ''],
        ['the diff covers another test', 'const shown = focused && selectedTestOf(tab) === run.test;', 'const shown = focused;'],
        ['the verdict goes to the old number', 'ccProblem.tests.indexOf(run.test) : -1', '0 : -1'],
        ['a checker program is not asked', ' || checkerFilePath(checkerChoice(run.problem))', ''],
        ['an answer in a file is wrong', '(run.fileIO || ', '('],
        ['accepted lines are red', 'if (accepted) return buildCompactDiffHtml(actual, actual);', ''],
        ['Stop says it stopped nothing', '    if (!App.isRunning) return;\n    setRunning(false);', '    setRunning(false);'],
    ]],
    'src/renderer/app/batch-tests.js': [['gui/input-output'], [
        ['verdicts keep the numbers of deleted tests', 'finalResults = renumberResults(run.problem, run.tests, finalResults);', ''],
        ['a single verdict goes to the test that took its place', 'const index = problem.tests.indexOf(test);', 'const index = testIndex;'],
        ['the first blank line is lost', 'placeholder="Input...">\\n', 'placeholder="Input...">'],
        ['an app message is shown as stderr', "(result?.exitCode !== undefined ? result.error : '')", 'result?.error'],
    ]],
    'src/renderer/app/companion.js': [['gui/input-output'], [
        ['the own answer is lost', "own?.expected ?? ''", "''"],
        ['another problem loses a test', 'confirmed && ccProblem === problem ? problem.tests.indexOf(test) : -1', 'confirmed ? index : -1'],
        ['all tests of another import are deleted', ' || ccProblem?.tests !== tests', ''],
        ['a test\'s text comes back as the own one', 'selectedTestOf(tab) ? ownInputByTab.get(tab.id) : live', 'live'],
        ['the selection slips', 'ccTestIndex > index || ', ''],
        ['an automatic problem takes the keyboard', 'if (quiet && focused?.isConnected', 'if (false && focused?.isConnected'],
    ]],
    'src/renderer/app/session.js': [['gui/input-output'], [
        ['tests of a deleted file are lost', '                    modified: true,\n                    testState: restoredTestState(tabData),\n                };\n\n                App.tabs.push(fallbackTab);', '                    modified: true,\n                };\n\n                App.tabs.push(fallbackTab);'],
        ['tests of a file opened again are lost', '        giveTabItsTests(existing, restoredTestState(tabData));\n', ''],
        ['an untitled tab with tests is not kept', '\n            || t.testState?.problem?.tests?.length > 0', ''],
        ['an untitled tab with tests is not restored', ' || t.tests?.tests?.length > 0', ''],
    ]],
    'src/renderer/app/tabs.js': [['gui/input-output'], [
        ['the tests of the closed tab in front are old', 'if (id === getPreferredTabId()) saveTestStateToTab(tab);', ''],
        ['Reopen Closed Tab forgets the tests', 'if (tab) giveTabItsTests(tab, testState);', ''],
    ]],
    'src/renderer/app/test-manager.js': [['gui/input-output'], [
        ['CRLF becomes LF', "return value === String(stored || '').replace(/\\r\\n?/g, '\\n') ? stored || '' : value;", 'return value;'],
    ]],
    'src/renderer/app/stress-test.js': [['stress-orders'], [
        ['a double click starts two runs', 'if (Stress.running || Stress.starting) return;', 'if (Stress.running) return;'],
        ['older text is written over what was saved', "['sol', tab.path, tab.name, () => solContent],\n            ['gen', genPath, choice.gen, () => stressSource(genPath)],", "['gen', genPath, choice.gen, () => stressSource(genPath)],\n            ['sol', tab.path, tab.name, () => solContent],"],
        ['a stopped build is a compile error', '            if (Stress.stopping) break;\n            if (!res.success)', '            if (!res.success)'],
        ['a stopped interactor build is an error', "if (Stress.stopping) run.result = { kind: 'stopped' };\n            else if", 'if'],
        ['the interactor does not play', 'judging = { ...judging, ...await prepareInteractor(problem) };', ''],
        ['Stop does not reach the programs', "const stop = window.electronAPI.stopTestRun(Stress.run?.runId);", 'const stop = null;'],
    ]],
    'app/services/competitive/interactor.js': [['test-manager', 'interactor-pipe'], [
        ['a crash in the middle is a wrong answer', "if (crashedFirst) return 'RE';", ''],
        ['a crash told late is a wrong answer', '(endedFirst || judgeIsThere())', 'judgeIsThere()'],
        ['a crash after the refusal is no wrong answer', 'endedFirst = judgeIsThere();', 'endedFirst = true;'],
        ['a solution that goes on after it was accepted is killed', "if (judgeExit && verdictOf(judgeExit.code) === 'AC') return;", ''],
        ['a slow interactor is the solution\'s time limit', 'if (solutionExit) clearTimeout(limitTimer);', ''],
        ['a slow interactor is killed', 'judging ? JUDGE_GRACE_MS : EXIT_GRACE_MS', 'EXIT_GRACE_MS'],
        ['a known time limit waits for the interactor', 'const judging = solutionExit && !(stats && (stats.timedOut || stats.memLimitHit));', 'const judging = solutionExit;'],
    ]],
    'app/services/competitive/test-runs.js': [['test-run-stop'], [
        ['a program without an id outlives the app', 'running.add(entry);\n            if (!id)', 'if (id) running.add(entry);\n            if (!id)'],
    ]],
    'src/renderer/i18n.js': [['locales'], [
        ['the first template wins', 'dict.templates.sort((a, b) => b.literal - a.literal);', ''],
        ['a number place takes any text', "return m[1] ? ", 'return false ? '],
    ]],
    'app/shared/platform.js': [['test-run-stop', 'test-outputs'], [
        ['files of the running app are swept', '!pid || pid === process.pid) continue;\n        const file', '!pid) continue;\n        const file'],
        ['files of other running apps are swept', 'isProcessGone(pid) || Date.now()', 'true || Date.now()'],
        ['files of programs that are gone stay', 'isProcessGone(pid) || Date.now()', 'Date.now()'],
        ['old files stay', '.mtimeMs > maxAgeMs', '.mtimeMs > Infinity'],
        ['what a stopped process started runs on', "() => { try { child.kill(); } catch (_) { } });\n        }", "() => { });\n        }\n        try { child.kill(); } catch (_) { }"],
    ]],
    'src/renderer/app/ide-hours.js': [['ide-hours'], [
        ['a sleep moves the work before it', 'if (gap > ASLEEP_MS) {', 'if (gap > ASLEEP_MS) { active.startedAt += gap; } else if (false) {'],
        ['time asleep is counted', 'if (gap > ASLEEP_MS) {', 'if (false) {'],
        ['a clock set back is counted', 'if (gap < 0) active.startedAt += gap;', ''],
    ]],
    'scripts/build-monaco.js': [['quick-fix-order'], [
        ['new errors cancel Quick Fix', "const QUICK_FIX_WAITS = 'setStateAfter(this, newState);'", 'const QUICK_FIX_WAITS = QUICK_FIX_CUT_OFF'],
        ['new errors ask for no light bulb', "const QUICK_FIX_WAITS = 'setStateAfter(this, newState);'", "const QUICK_FIX_WAITS = ''"],
        ['blank space cancels Quick Fix', 'if (this._state.trigger?.type === 1) setStateAfter(this, CodeActionsState.Empty);\n                    else ', ''],
        ['the first press cancels the second', 'if (model._state === pressed || model._state.trigger?.type !== 1) model', 'model'],
        ['only the first request for the light bulb counts', ' || model._state.trigger?.type !== 1', ''],
        ['a failed answer leaves the light bulb behind', 'pressed.actions.catch(() => { }).then', 'pressed.actions.then'],
    ]],
    'app/services/theme-store.js': [['theme-store'], [
        ['pictures take the slow way', 'put(THEME_STORE.UPLOADS)', 'put()'],
        ['a blocked fast address is tried again', 'throw error; return put(); })', 'throw error; return put(THEME_STORE.UPLOADS); })'],
        ['a refused picture is sent again', 'if (error.status) throw error; return put()', 'return put()'],
        ['taken back although the server failed', 'if (error.status !== 404) throw error;', ''],
        ['another picture than the approved one', ' || sha256(bytes) !== expected.sha256', ''],
        ['an approved picture is not looked at', 'packages.checkPicture(bytes, kind, entry.theme);', ''],
        ['an endless download', 'if (size > maxBytes) throw', 'if (false) throw'],
        ['a new key for every theme', 'if (/^[0-9a-f]{64}$/.test(key)) return key;', ''],
    ]],
    'theme-server/api.mjs': [['theme-server', 'theme-server-orders'], [
        ['any key opens the review', '|| await sha256(given) !== await sha256(secret)', ''],
        ['a key that was never set', 'if (!secret || secret.length < 32 || !given || ', 'if ('],
        ['no key for the review', 'await requireKey(request, env.REVIEW_KEY);', ''],
        ['the theme is not checked', "if (problems.length) throw new Refusal(422, 'problems', { problems: problems.slice(0, 20) });", ''],
        ['the pictures are not checked', 'gate.checkPicture(bytes, kind, sent.theme);', ''],
        ['anybody may add pictures', "if (sent.sender !== sender) throw new Refusal(404, 'not-found');", ''],
        ['anybody may ask about a theme', "if (owner !== sender) throw new Refusal(404, 'not-found');", ''],
        ['somebody else\'s theme can be replaced', 'near.filter(one => one.sender === sender)', 'near'],
        ['a name that is taken is only found out later', "if (near.some(one => one !== old && [one.id, one.name_id].includes(nameId))) throw new Refusal(409, 'taken');", ''],
        ['a new name makes a second theme', 'let old = own.find(one => one.id === updates);', 'let old;'],
        ['the present name of a renamed theme makes a second one', 'old ||= own.find(one => one.name_id === nameId)', 'old ||= null'],
        ['a new theme replaces the renamed one that had its name', 'own.find(one => one.name_id === nameId)', 'own.find(one => [one.id, one.name_id].includes(nameId))'],
        ['one that waits cannot be renamed', '(isWaiting ? updates : nameId)', 'nameId'],
        ['one that waits becomes another theme with its new name', 'if (!isWaiting) old ||=', 'old ||='],
        ['a new name of what waits goes to an id somebody else has', '!old && !near.some(one => one.id === updates)\n        && await', '!old && await'],
        ['anybody can rename what waits', "WHERE theme_id = ? AND sender = ? AND state IN ('uploading', 'waiting')\").bind(updates, sender)", "WHERE theme_id = ? AND ? <> 0 AND state IN ('uploading', 'waiting')\").bind(updates, sender)"],
        ['two people publish one new name at the same moment', "sent.state = 'waiting' AND NOT ${isNameUsed('sent')}${", "sent.state = 'waiting' AND ? <> 0${"],
        ['the new name is not noted', "SELECT theme_id, ? FROM sent WHERE id = ? AND state = 'published'\"", "SELECT theme_id, ? FROM sent WHERE id = ? AND 0\""],
        ['put back although another theme has its new name', "FROM taken WHERE id = ? AND NOT ${isNameUsed('taken')}", 'FROM taken WHERE id = ? AND ? <> 0'],
        ['told by a name it had before', ' AND (other.at, other.rowid) > (sent.at, sent.rowid))', ' AND (other.at, sent.rowid) > (sent.at, other.rowid))'],
        ['no limit for one network', 'if (await count(env, day, who) > LIMITS.perPerson)', 'if (false)'],
        ['no limit for a day', "if (await count(env, day, 'all') > LIMITS.perDay)", 'if (false)'],
        ['no limit for what is stored', 'held + bytes > LIMITS.storedBytes || ', ''],
        ['a body of any length', "if (size > max) { await reader.cancel(); throw new Refusal(413, 'too-large'); }", ''],
        ['a page elsewhere can send', "throw new Refusal(415, 'not-json')", 'void 0'],
        ['another picture than announced', ' || await sha256(bytes) !== sent.files[kind].sha256', ''],
        ['a decided theme can be refused', "note = ? WHERE id = ? AND state = 'waiting' RETURNING id", 'note = ? WHERE id = ? RETURNING id'],
        ['published although another tab refused it', "sent.id = ? AND sent.state = 'waiting'", "sent.id = ? AND sent.state <> 'x'"],
        ['approving takes somebody else\'s name', '.bind(sent.id, await idOf(sent.theme.name)).first())', ".bind('', '').first())"],
        ['somebody whose new name was taken meanwhile is left waiting', "OR ${isNameUsed('sent')})", 'OR ? = 0)'],
        ['listed without its pictures', "if (!bytes) throw new Refusal(410, 'gone');\n        const copy", 'if (!bytes) return;\n        const copy'],
        ['a picture another theme shows is deleted', "                    AND NOT EXISTS (SELECT 1 FROM themes WHERE instr(images, ?3)) RETURNING", '                    AND ?3 = ?3 RETURNING'],
        ['a picture goes while a theme with it is being published', 'AND NOT EXISTS (SELECT 1 FROM dropped AS other WHERE other.name = ?1 AND other.until > ?2)', ''],
        ['publishing with a picture that is just being deleted', "if (isGoing) {", 'if (false) {'],
        ['old pictures stay public', 'WHERE themes.id = ? AND themes.sender = ?`).bind(now, themeId, sender)', 'WHERE themes.id = ? AND themes.sender = ? AND 0`).bind(now, themeId, sender)'],
        ['pictures of what was taken down stay public', "`${DROP} WHERE ${isIt}`", "`${DROP} WHERE ${isIt} AND 0`"],
        ['pictures of what was never published stay public', "UPDATE dropped SET until = ? WHERE hold = ?", "UPDATE dropped SET until = 9e15 + ? WHERE hold = ?"],
        ['told of the first failure while the other picture is still copied', 'await Promise.allSettled(kinds.map(', "await Promise.all(kinds.map("],
        ['a video is deleted as a picture', "'.webm' ELSE '.webp'", "'.webp' ELSE '.webp'"],
        ['one picture for two uses is written twice', 'const kinds = Object.entries(Object.fromEntries(', 'const kinds = (('],
        ['a picture can be sent a hundred times at once', "if (!claim) return json({ state: await openState(env, id) });", ''],
        ['a picture that failed cannot be sent again', "json_remove(files, '$.${kind}.claimed')", 'files'],
        ['an upload whose last step failed is stuck', "sent.state === 'uploading' && Object.values", 'false && Object.values'],
        ['any name is looked up as a public picture', "ext && await env.FILES.get(`files/${name}`", "await env.FILES.get(`files/${name}`"],
        ['anybody can take a theme back', 'DELETE FROM themes WHERE id = ? AND sender = ? RETURNING id', 'DELETE FROM themes WHERE id = ? AND ? <> 0 RETURNING id'],
        ['what was taken back leaves its pictures', 'WHERE themes.id = ? AND themes.sender = ?`).bind(Date.now(), themeId, sender)', 'WHERE themes.id = ? AND themes.sender = ? AND 0`).bind(Date.now(), themeId, sender)'],
        ['nobody is watched after a theme was taken down', 'WHERE ${isIt} AND sender IS NOT NULL', 'WHERE ${isIt} AND 0'],
        ['the maintainer is watched', ' AND sender IS NOT NULL', ''],
        ['another version than the one on the page is taken down', "typeof body.rev === 'string' ? body.rev : null", 'null'],
        ['what was taken down stays longer than 30 days', "SELECT * FROM taken WHERE id = ? AND at >= ?", "SELECT * FROM taken WHERE id = ? AND at >= 0 * ?"],
        ['put back over another theme', "ON CONFLICT (id) DO NOTHING", "ON CONFLICT (id) DO UPDATE SET sender = excluded.sender, rev = excluded.rev, changed = excluded.changed, theme = excluded.theme, images = excluded.images"],
        ['put back, but its sender is still told it is gone', "UPDATE sent SET state = 'published', note = ''", "UPDATE sent SET state = 'taken-down', note = ''"],
        ['put back, but its sender stays watched', "DELETE FROM watched WHERE sender = ? AND", "DELETE FROM watched WHERE sender = ? AND 0 AND"],
        ['put back, and its sender is free although another one was taken down', "AND NOT EXISTS (SELECT 1 FROM sent WHERE sent.sender = watched.sender AND state IN ('taken-down', 'refused'))", ''],
        ['put back twice', 'DELETE FROM taken WHERE id = ? AND ${isBack} RETURNING id', 'UPDATE taken SET at = at WHERE id = ? AND ${isBack} RETURNING id'],
        ['pictures that could not be kept stop the taking down', "return copies.every(({ status }) => status === 'fulfilled');", "if (copies.some(({ status }) => status === 'rejected')) throw new Error('x'); return true;"],
        ['offered to be put back without its pictures', "return copies.every(({ status }) => status === 'fulfilled');", 'return true;'],
        ['the private copies stay when nothing was taken down', 'if (!taken) await dropFiles(env, id, images);', ''],
        ['the private copies stay when it is put back', '    await dropFiles(env, id, taken.files);\n', ''],
        ['taken down although it was not there when it was looked at', 'if (!shown) return refuse();', "if (!shown) return json({ taken: null });"],
        ['nobody is told of a refusal', "?1 AND state IN ('taken-down', 'refused')\n", "?1 AND state IN ('taken-down')\n"],
        ['told that a theme is gone which is in the list', "\n            AND theme_id NOT IN (SELECT id FROM themes WHERE sender = ?1)", ''],
        ['no app hears that a theme was taken down', "WHERE state = 'taken-down' UNION ALL SELECT theme_id, at FROM taken)", "WHERE state = 'x')"],
        ['the apps do not hear of one of the maintainer', ' UNION ALL SELECT theme_id, at FROM taken)', ')'],
        ['the apps hear that a theme is gone which is in the list', "taken)\n            WHERE theme_id NOT IN (SELECT id FROM themes)", 'taken)\n           '],
        ['the apps do not hear of it until another theme comes', 'id + rev), down]', 'id + rev)]'],
        ['nobody is watched after a refusal', "SELECT sender FROM sent WHERE id = ? AND state = 'refused'", 'SELECT sender FROM sent WHERE id = ? AND 0'],
        ['a watched sender publishes at once', ".bind(sender).first()) return openState(env, id);", '.bind(sender).first()) isUnseen = false;'],
        ['an update comes out although its sender was just put on the list', "isUnseen ? ' AND NOT EXISTS", "false ? ' AND NOT EXISTS"],
        ['two versions replace each other', "\n        AND rowid < (SELECT rowid FROM sent WHERE id = ?)", ' AND id <> ?'],
        ['another person\'s waiting theme is replaced', "SELECT id, files FROM sent WHERE theme_id = ? AND sender = ? AND state IN ('uploading', 'waiting')\n", "SELECT id, files FROM sent WHERE theme_id = ? AND ? IS NOT NULL AND state IN ('uploading', 'waiting')\n"],
        ['the same tag for every list', 'JSON.stringify([results.map(({ id, rev }) => id + rev), down])', "''"],
        ['pictures stay after a refusal', "if (!refused) throw new Refusal(409, 'closed');\n    await dropFiles(env, id, sent.files);", "if (!refused) throw new Refusal(409, 'closed');"],
        ['half a theme is shown to the reviewer', 'Object.values(JSON.parse(now.files)).every(', 'Object.values(JSON.parse(now.files)).some('],
        ['names in other scripts share an id', 'if (slug && isWhole) return slug;', 'if (slug) return slug;'],
        ['the list grows beyond what the app reads', ' || listBytes > LIMITS.listBytes || (isNew && themes >= LIMITS.themes)', ''],
        ['who shared long ago is not told', "AND NOT (state = 'published'", "AND NOT (0"],
        ['a store that is full uses up the tries', "    // Counted last: a try", "    await count(env, day, who);\n    // Counted last: a try"],
    ]],
};

const { MUTANT } = process.env;
if (require.main !== module && MUTANT) {
    // Loaded with -r in front of a suite: put the mistake into the file as it is read.
    const { file, from, to } = JSON.parse(MUTANT);
    const target = path.join(ROOT, file);
    const { readFileSync } = fs;
    const mistaken = () => readFileSync(target, 'utf8').replace(/\r\n/g, '\n').replace(from, () => to);
    require('node:module').registerHooks({
        load(url, context, next) {
            const loaded = next(url, context);
            if (!url.startsWith('file:') || path.resolve(fileURLToPath(url)) !== target) return loaded;
            return { ...loaded, source: mistaken(), shortCircuit: true };
        },
    });
    // Page scripts are read by the suite itself, which runs them in a page of its own.
    module.exports = { target, mistaken };   // helpers/quiet.js gives it to the page of a gui suite
    fs.readFileSync = (from, ...options) => (typeof from === 'string' && path.resolve(from) === target ? mistaken() : readFileSync(from, ...options));
} else if (require.main === module) main();

/** 'judge' is a unit suite, 'gui/input-output' one that starts the app. */
function suiteFile(suite) { return path.join(__dirname, suite.includes('/') ? '' : 'unit', suite + '.js'); }

/** Whether the suite passes, with the mistake or without one. */
function passes(suite, mutant) {
    return new Promise(resolve => {
        const env = { ...process.env, SEED: '1', ...(mutant ? { MUTANT: JSON.stringify(mutant) } : {}) };
        const child = spawn(process.execPath, ['-r', __filename, suiteFile(suite)], { cwd: ROOT, env, stdio: 'ignore' });
        const timer = setTimeout(() => child.kill(), suite.includes('/') ? 90000 : 30000);   // a mistake may also make it run for ever
        child.on('exit', code => { clearTimeout(timer); resolve(code === 0); });
    });
}

async function main() {
    const words = process.argv.slice(2);
    const jobs = Object.entries(MUTANTS).flatMap(([file, [suites, list]]) => list.map(([name, from, to]) => ({ file, suites, name, from, to })))
        .filter(({ file, name }) => !words.length || words.some(word => `${file} ${name}`.includes(word)));
    let bad = 0;
    for (const { file, name, from } of jobs) {
        const found = fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n').split(from).length - 1;
        if (found !== 1) { bad++; console.log(`  FAIL  ${file}: the code of "${name}" is there ${found} times; bring mutants.js up to date`); }
    }
    for (const suite of new Set(jobs.flatMap(({ suites }) => suites))) {
        if (!await passes(suite)) { bad++; console.log(`  FAIL  ${suite} fails without any mistake`); }
    }
    if (bad) { process.exitCode = 1; return; }

    let missed = 0;
    const waiting = [...jobs];
    const work = async () => {
        for (let job = waiting.shift(); job; job = waiting.shift()) {
            const { file, suites, name, from, to } = job;
            let noticed = '';
            for (const suite of suites) if (!noticed && !await passes(suite, { file, from, to })) noticed = suite;
            if (!noticed) missed++;
            console.log(noticed ? `  PASS  ${file}: ${name} (${noticed})` : `  MISSED  ${file}: ${name}`);
        }
    };
    const apps = jobs.some(({ suites }) => suites.some(suite => suite.includes('/')));
    await Promise.all(Array.from({ length: apps ? 2 : 4 }, work));
    console.log(`\n${jobs.length - missed} of ${jobs.length} mistakes noticed`);
    process.exitCode = missed ? 1 : 0;
}
