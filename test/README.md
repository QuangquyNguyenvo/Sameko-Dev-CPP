# Tests

```powershell
npm test                     # unit, and the gui/e2e suites that cover what changed since the last commit
npm run test:all             # every suite, with one app suite at a time
npm test -- --list           # IDs, names and files, no tests run
npm test -- 2-3 6            # suites 2 through 3, plus suite 6
npm test -- unit theme       # only matching suites in the unit group
npm test -- checker oj       # suites whose names contain either word
npm test -- -v docking       # one feature, with full suite output
npm run test:unit            # unit group
npm run test:gui             # the real app on a temp profile (Playwright + Electron)
npm run test:mutants         # breaks the code on purpose, to see whether the tests notice
npm run test:e2e             # debugger E2E: g++ + gdb (bundled on Windows, system tools on POSIX)
```

IDs refer to the current catalog and stay the same when `--list` is filtered. Use names
or listed file paths in scripts that need to keep working as suites are added. The runner
checks the Monaco bundle once when it reaches a stage with selected GUI suites. Listing,
unit-only and debugger-only runs skip that step.

For a copy or documentation edit, review the diff and check the syntax of any edited code.
For a behavior change, `npm test` selects the suites that exercise it (`covers` in `run.js`). Use
`npm run test:all` for changes that affect several parts of the app or for release validation.

By default, the runner uses below-normal priority where supported and runs up to four unit suites
at a time, followed by one GUI or E2E suite at a time. The `--parallel` flag runs selected GUI/E2E
suites together. GUI windows open off screen by default (`helpers/quiet.js`). To show them, use
`$env:TEST_SHOW='1'; npm test -- docking` in PowerShell or `TEST_SHOW=1 npm test -- docking` in Bash.

| Folder | What goes there | Speed |
|---|---|---|
| `unit/` | Plain Node: no Electron, no compiler. Pure logic (judge rules, theme tokens, the OJ bridge on a local port). | seconds |
| `gui/` | The real app through Playwright, on a throwaway profile (never the developer's own). | 10–60 s each |
| `e2e/` | Debugger E2E needs both `g++` and `gdb`. Windows uses the bundled `Sameko-GCC`; Linux/macOS use system tools. It skips when either is missing. | ~5 s |
| `helpers/` | `app.js`: `launchApp()` and `checker()` (PASS/FAIL lines) for gui suites. | |

The browser extension keeps its own tests in `extension/test/`; `run.js` lists them too.

## Random checks, every order, and mutants

`unit/random-checks.js` makes up new cases on every run for the judge and for the gate that strangers'
themes pass, and holds them against a slow, obvious version or a rule that is always true. A failure
prints its `SEED`; `SEED=<number> node test/unit/random-checks.js` repeats it.

Two suites leave nothing to chance, because there the order of things is what goes wrong:
`unit/theme-trying.js` does everything a person can do with themes in every state that can come of it,
and `unit/quick-fix-order.js` plays every order of up to six things around Quick Fix. A failure prints
the shortest way to it. What they prove holds for the rules written in them and the small world they
build (five themes, one thing at a time), not for the looks or the real server: the gui suites see to those.

`npm run test:mutants` answers the other question: would the tests notice a mistake? It makes one small
mistake at a time in the files listed in `mutants.js`, in memory only, and runs the suites that should
fail. Each line that says `MISSED` is a mistake nobody would have seen: add the check that finds it. After a change in one of those files, add its likely mistakes to
the list in `mutants.js`.

## UI previews

```powershell
npm run dev:preview -- theme-customizer
npm run dev:preview -- test-graph --screenshot
npm run dev:preview -- marketplace
npm run dev:preview -- theme-customizer --theme kawaii-light --screenshot
```

`theme-customizer` opens Backgrounds with the theme's built-in video and a sample editor image.
`test-graph` opens a test row's editor with a directed, weighted graph. `marketplace` opens the
community themes, from `theme-server/` running on this computer instead of the internet. All use the real
app on a temporary profile. Leave off `--screenshot` to interact with the preview until
you close it. With `--screenshot`, the command saves a 1440 × 900 PNG in your temp directory,
prints its path, and closes the app. Keep the same scenario and theme for before/after shots.

## Adding a suite

1. Write `test/<group>/<name>.js`. Print `  PASS  <check>` / `  FAIL  <check>` lines and exit
   non-zero on a failure; `run.js` counts those lines. A gui suite starts from
   `helpers/app.js` instead of copying the launch code of `gui/app.js`.
2. Add one line to `SUITES` in `run.js`.

Keep a suite about one feature. When one file grows past a few hundred lines, split it.
