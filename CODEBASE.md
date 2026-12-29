# CODEBASE.md — Sameko Dev C++

A map of where things live; it answers "which file do I open?". Contribution guidelines are in
`CONTRIBUTING.md`.

**Sameko Dev C++** is a C++ IDE built on Electron 45 + Monaco Editor. It includes clangd
IntelliSense, competitive-programming judging, AStyle formatting, local history, Discord Rich
Presence and update checks. Windows is the primary target and ships MinGW GCC (`Sameko-GCC/`).
Linux and Apple Silicon macOS (beta) use system toolchains. Debugging uses GDB on Windows and
Linux and LLDB DAP on macOS.

## 1. Architecture

```
┌─────────────────────────────┐      IPC       ┌──────────────────────────────┐
│   MAIN PROCESS  (app/)      │  <---------->  │  RENDERER PROCESS  (src/)    │
│   Node.js, CommonJS         │   preload.js   │  Browser, no Node            │
│                             │  contextBridge │                              │
│  • Lifecycle, windows       │                │  • All UI                    │
│  • File system, compiler    │  window        │  • Monaco editor             │
│  • Debugger, clangd, etc.   │  .electronAPI  │  • Tabs, themes, features    │
└─────────────────────────────┘                └──────────────────────────────┘
```

Startup (`app/main.js`): Node compile cache (`module.enableCompileCache`) → single-instance lock → `setupAppEvents()` →
`app.whenReady()` → splash window → `initializeApp()` (dirs, compiler detection) →
`createMainWindow()` → register all IPC handlers (`app/ipc/index.js`) → the main window is
revealed on `did-finish-load` (10 s fallback) and the splash closes. The same trigger calls
`startDeferredWork()` once to schedule compiler warm-up, run-launcher and PCH builds. The updater
and Discord RPC start 1.5 s later. `electron-updater`, `electron-log` and
`discord-rpc` are required on first use, not at startup (they were ~170 ms of module loading).

The main window loads `app://app/src/index.html`, in development and when packaged
(`app/core/app-protocol.js` serves the app root; Chromium keeps a V8 code cache only for http(s)
and custom schemes with `codeCache`, not for file://). Such a page may not load `file://` URLs:
pictures, video and audio on disk (theme backgrounds, Markdown media) go through
`app://app/@local?u=<file URL>` / `?p=<path>` — wrap a stored `file://` URL or path in
`localUrl()` (`boot.js`) where it enters the DOM or `fetch`. The Markdown preview drops
network-share sources (`isNetworkPath()`), so opening a file never connects to an SMB host. The splash window still uses `loadFile`. Navigation away from the page
and `window.open` are denied in `app/windows/main-window.js`.

## 2. Main process — `app/`

| Path | Responsibility |
|---|---|
| `main.js` | Entry point: lifecycle, splash, IPC registration, service init. |
| `core/app-lifecycle.js` | `initializeApp()` (creates user-data and temp dirs), `setupAppEvents()`. |
| `core/app-protocol.js` | Serves the page (scripts, styles and fonts read directly, `TEXT_TYPES`; the rest through `net.fetch`) and local media over `app://` (see Startup above). |
| `core/portable.js` | The zip build keeps its user data in `data\` next to the exe (§8 "Persistence"). |
| `core/url-scheme.js` | `samekodev://` links from the browser extension: they only start or focus the app. |
| `windows/main-window.js` | Main `BrowserWindow`, native macOS window buttons, navigation guards and saved window bounds. |
| `windows/splash-window.js` | Splash shown while the main window loads (`src/splash.html`). |

### `app/ipc/` — one handler file per domain
`index.js` exports `registerAllHandlers(mainWindow)`, which wires every file below.

| File | Handles |
|---|---|
| `file-handlers.js` | Open, read, save, delete, rename and move files, list folders and watch for external changes. Saves use `fs-atomic.js`. `watchWanted` tracks requested file watches while a save temporarily closes the native watcher. |
| `compiler-handlers.js` | Compile, run, stop, stdin, compiler info. |
| `debug-handlers.js` | Debugger session control, including breakpoints, stepping, frames and variables. |
| `format-handlers.js` | AStyle formatting, syntax check, suggestions, clangd completions/hover. |
| `competitive-handlers.js` | Competitive Companion server, batch testing, judging. |
| `settings-handlers.js` | Load/save `settings.json`. |
| `history-handlers.js` | Local history: backup before save, list, read (snapshot files only), clear. Async I/O. |
| `dialog-handlers.js`, `window-handlers.js` | System dialogs; minimize/maximize/close. |
| `update-handlers.js`, `discord-handlers.js` | electron-updater, opening project pages; Discord Rich Presence. |
| `state-handlers.js` | JSON documents under `userData/state/` (`state-read/write/delete`) and theme assets (`theme-asset-save`, `theme-asset-import`). |
| `theme-store-handlers.js` | Community themes (`theme-store-list/thumb/install/visit/send/sent/mine/take-back`) and shared theme files (`theme-package-open/save`). Its service is loaded on first use. |
| `terminal-handlers.js` | Interactive terminal sessions: create/write/resize/kill of PTY-backed shells, `pty:ack` (what the page has drawn), plus `pty:data` / `pty:exit` events. A page reload or a closed window ends its shells. |

### `app/services/` — business logic behind the handlers

| Path | Responsibility |
|---|---|
| `compiler/toolchain/detector.js` | Finds the bundled and system compilers; resolves app/writable base paths. |
| `compiler/executor.js` | Spawns g++, runs the program, streams output. |
| `compiler/build-support/pch-manager.js`, `compiler/build-support/warmup.js`, `compiler/build-support/unbuffer-shim.js` | Precompiled-header cache, startup warm-up, and the output-unbuffer shim. |
| `compiler/toolchain/languages.js` | Python, Java, Kotlin, Rust, Go, Pascal, JavaScript: finds the machine's compiler/interpreter (PATH, the registry's PATH, usual folders, `settings.languages.<id>.path`), builds into `<temp>/cpp-ide-builds/lang/`, and `runCommand()` turns a build into the command that starts it. |
| `compiler/run/run-launcher.js`, `compiler/run/test-instrumentation.js` | Native run helper build/metrics and run-test instrumentation. |
| `debugger/index.js`, `debugger/gdb-session.js`, `debugger/lldb-session.js` | Session lifecycle and the two backends, GDB/MI on Windows and Linux and `lldb-dap` on macOS. |
| `debugger/value-tree.js` | gdb's printed value as plain data, and numbers read from raw memory, for the debugger's pictures (`readTree` in both sessions). |
| `debugger/mi-parser.js` | Pure GDB/MI output parser (unit-tested by `test/e2e/debugger.js --unit`). |
| `syntax/clangd-service.js` | clangd child process, JSON-RPC over stdio. |
| `syntax/gcc-include-cache.js` | GCC's include paths for clangd, kept in `userData` between starts. |
| `syntax/gcc-checker.js` | `g++ -fsyntax-only` check, the fallback when clangd is unavailable. |
| `competitive/companion-server.js` | HTTP listener for Competitive Companion on `127.0.0.1:27121`, configured by `COMPETITIVE_COMPANION`. |
| `competitive/batch-tester.js`, `competitive/interactor.js`, `competitive/test-files.js` | Test execution, interactive judging and file-backed test cases. |
| `competitive/test-runs.js`, `competitive/test-output-store.js` | Stopping a run by its id; large test outputs kept on disk (temp folder, 512 MB, removed on exit). |
| `competitive/checker.js` | testlib checkers: copies the bundled `app/assets/testlib/testlib.h` (0.9.41, MIT) to a temp folder that `executor.js` and clangd add with `-idirafter`, and `runChecker()` (`checker in out ans`, exit code = verdict). |
| `file-search.js`, `folder-watch.js` | Workspace search (one worker per window, a new search ends the one before), the file list of the Explorer's filter, and Explorer folder-change notifications. |
| `theme-store.js` | Community themes: reads the list of published ones from `THEME_STORE.SERVER` when the marketplace is opened, never before; keeps the last list and its small pictures for when there is no connection; sends a theme there with this computer's own random key (`state/theme-sender.json`) and asks what became of it; opens and makes shared theme files. Whatever arrives goes through `app/shared/theme-package.js`, and a picture must have the listed sha256. A development build uses the server in `SAMEKO_THEME_SERVER` instead. |
| `formatter/astyle.js`, `formatter/styles.js` | AStyle wrapper; style presets. |
| `terminal/pty-service.js`, `terminal/shell-config.js` | Interactive terminal sessions: one `@lydell/node-pty` process per shell tab (spawn, resize, write, kill, dispose on quit). `write` sends a paste in 16 KB pieces (up to 8 MB), on Linux and macOS with its own `fs.write` queue (`drainInput`), as node-pty's `write()` blocks the main thread there while the shell does not read; past 1 MB not yet drawn the pty is paused until `ack`; a failure is `{ ok:false, error, template, args }` so the renderer can translate it. `shell-config.js` holds the pure helpers (shell selection, working directory fallback, environment sanitising) and is unit-tested in plain Node. |
| `auto-update-service.js`, `discord-rpc-service.js` | electron-updater (unsigned builds: `verifyUpdateCodeSignature` is off, and any updater error, a signature one included, is an `update-error`, never a finished download); Discord RPC. |

### `app/shared/`

| File | Contents |
|---|---|
| `constants.js` | IPC channel names (`IPC.<GROUP>`), compiler default flags, the Companion listen address and port, and window defaults. |
| `platform.js` | OS helpers `IS_WIN`/`IS_MAC`/`IS_LINUX`, `binName`, `NULL_DEVICE`, `which`, `appTempDir`, process-tree cleanup by PID and system compiler paths. |
| `fs-atomic.js` | `writeFileAtomic` / `writeFileAtomicSync`: write a temp file next to the target, then rename over it (in-place fallback where rename cannot replace). Used for saves and `.sameko`. |
| `settings-store.js` | The only reader/writer of `settings.json`: atomic write, `.bak` fallback, keeps main-owned keys (`windowBounds`) when the renderer saves. |
| `settings-reader.js` | Compiler settings for main-process services, read through the store. |
| `judge.js` | `normalizeOutput()`, `compareOutputs()`; also loaded by `preload.js` so both sides judge alike. |
| `exit-codes.js` | `describeExit(code, signal)`: name and usual cause of a crash code (0xC00000FD stack overflow, 0xC0000409 abort/assert/uncaught exception…), `describeStartError(winError)`: why Windows would not start a program (antivirus, policy). English; the renderer translates. |
| `theme-assets.js` | Theme backgrounds in `userData/theme-assets/`: names, `app://app/@asset/` URLs, lookup, copying missing ones along. |
| `theme-package.js` | The gate for themes made by strangers: builds a new theme from the colours, numbers, plain text and WebP pictures it recognises, and names what it refused. The background of the window may be a video: one fixed shape of WebM, which `writeVideo()` makes from VP9 frames and `checkVideo()` compares byte by byte. The same file runs on the server. |
| `local-media.js` | `resolveLocalMedia()`: the real path of a picture, video or sound the page asks for; on Windows never through a link to a network share. |
| `types.js`, `validators.js` | JSDoc types; input validation. |

## 3. `preload.js`
Exposes `window.electronAPI`: file ops, explorer, settings, build/run, debugger, window controls,
main→renderer events, Competitive Companion, batch testing, judge utils, auto-update, formatting,
syntax/clangd, local history, Discord RPC, and the interactive terminal (`shellCreate` / `shellWrite`
/ `shellResize` / `shellKill` / `shellAck` with `onShellData` / `onShellExit`).

## 4. Renderer — `src/`

| Path | Responsibility |
|---|---|
| `index.html` | Root page. Loads startup scripts in order with plain `<script defer>` tags. `core.js` then loads the Monaco bundle. |
| `splash.html` | Splash screen. |
| `renderer/app/*.js` | The application itself, loaded in a fixed order (formerly one 7,900-line `app.js`). File index in §9. |
| `renderer/boot.js` | Loaded first: error hooks, `loadScript()` (one-time script/module loader), shared `escHtml`. |
| `vendor/monaco/` | Generated, gitignored Monaco ESM bundle. `scripts/build-monaco.js` runs for app startup, GUI test selections and platform builds. `vim.js` (monaco-vim) is a second entry sharing its chunks and loads when Vim Mode is enabled. |
| `renderer/ui/` | `theme-manager.js` (logic) + `theme-manager-builtins.js` (builtin theme data, `_getHardcodedThemes()`), `theme-tokens.js`, `theme-customizer.js` (draft/history/save), `theme-customizer-view.js` (controls/scoped IDE preview), `theme-marketplace.js`, `theme-store.js` (its Community page) and `theme-share.js` (the Share dialog), both loaded on first use, `confirm-dialog.js`, `motion.js`, `dock-model.js` (panel layouts as plain data: presets, moves, repair), `layout-picker.js` (Layouts popover, loaded on first use), `settings-profile.js` (Settings › Backup: Export / Import to one JSON file, loaded on first use). |
| `styles/` | `base.css` (imports `animations.css` and fonts), `components/*.css`, `themes/theme.css` + `themes/theme-{layout,editor,dock,tests,explorer,contest,categories}.css` (the app stylesheet, one cascade in eight files, linked in that order), `themes/themes.css` + `themes/themes-{dark-panels,sakura,marketplace}.css` (theme-variant styling, same arrangement). `components/toolbar.css` and `components/islands.css` load after `themes.css`: the header buttons, and the floating-card layout (header islands, editor / panel / status bar cards, Run split button) for every theme. `components/panel-layout.css` is the dock grid, dividers, drag preview, file tabs on the editor and the icon bar; `layout-picker.css` loads with its script. |
| `assets/` | Fonts, icons, backgrounds (one looping `.webm` per theme with a background, their stills in `posters/` and `thumbs/`, one `.jpg`), screenshots (README and release notes only). |

### Loaded scripts, in order (`index.html`)

1. `renderer/boot.js`, `renderer/i18n.js`, `renderer/locales/vi.js`, `renderer/locales/zh-CN.js`.
2. `features/suggestions/` loads `cpp-suggestions.js`, `cpp-language-tools.js` and `function-prototypes.js`, then `features/snippets/` loads `vscode-snippets.js` and `snippet-editor.js`.
3. `renderer/ui/` loads `theme-tokens.js`, `theme-manager.js`, `theme-manager-builtins.js`, `theme-marketplace.js`, `theme-customizer-view.js`, `theme-customizer.js`, `confirm-dialog.js`, `dock-model.js` and `motion.js`.
4. `features/local-history/history-manager.js`, then `features/file-explorer/` loads `file-explorer.js`, `find-in-files.js`, `quick-open.js` and the parts `file-explorer-{tree,nav,menus,edit,approaches,contest,clock,categories,category-ui}.js`.
5. `features/terminal/terminal-manager.js`, `features/markdown/markdown-preview.js`, then `features/debugger/` loads `debug-pictures.js`, `debug-inline.js` and `debugger-ui.js`, then `renderer/keymaps.js` and the app scripts in §9. `features/terminal/shell-terminal.js` loads right after `renderer/app/terminal-input.js` (it needs its globals and the panel markup).

| Feature | File | Global |
|---|---|---|
| Completion + hover (clangd, snippets) | `features/suggestions/cpp-suggestions.js` | `registerCppIntellisense` |
| C/C++ editor actions and function prototypes | `features/suggestions/cpp-language-tools.js`, `features/suggestions/function-prototypes.js` | `CppLanguageTools`, `FunctionPrototypes` |
| Snippets: settings list, per-language `lang` (none = C/C++), suggestions outside C/C++ | `features/snippets/snippet-editor.js` | `renderSnippetsList`, `editSnippet`, `snippetAppliesTo`, `registerSnippetCompletions` |
| Import of VS Code snippet files | `features/snippets/vscode-snippets.js` | `VsCodeSnippets` |
| Local history / checkpoints | `features/local-history/history-manager.js` | `LocalHistory` |
| Explorer, categories, contest mode | `features/file-explorer/file-explorer.js` (state, persistence, directory loading, contest/approach metadata) + `file-explorer-tree.js` (render), `-menus.js` (notes, dialogs, delete/open, file icons), `-edit.js` (naming in place, opening folders and the folder menu, following the open file, file and folder menus), `-approaches.js`, `-contest.js`, `-categories.js`, `-category-ui.js`, `-nav.js` (the tree's listeners, keyboard, moving files, following the disk through `app/services/folder-watch.js`); each part is `Object.assign(FileExplorer, {…})` | `FileExplorer` |
| Workspace search and opening files by name | `features/file-explorer/find-in-files.js`, `features/file-explorer/quick-open.js` | `FindInFiles`, `QuickOpen` |
| Terminal output (xterm, display only; xterm.js is loaded with `loadScript` when the page is idle or on the first write, earlier writes are queued) | `features/terminal/terminal-manager.js` | `TerminalManager` |
| Interactive terminal tabs (real PTY-backed shells beside the OUTPUT page; one xterm per session). Ctrl+C and right-click copy a selection; without one Ctrl+C goes to the shell and right-click pastes | `features/terminal/shell-terminal.js` | `ShellTerminal` |
| Markdown preview per editor | `features/markdown/markdown-preview.js` | `MarkdownPreview` |
| Debugger panel, breakpoints, variables | `features/debugger/debugger-ui.js` | `Debugger` |
| Values at the end of a line, which variables exist yet (text in, text out) | `features/debugger/debug-inline.js` | `DebugInline` |
| Variables drawn as a graph, tree or table (the graph itself by `TestRowTools.drawGraph`) | `features/debugger/debug-pictures.js` | `DebugPictures` |
| Run button's reaction to a build (menus and popups move with CSS alone, `--menu-in/out` in `components/popups.css`); nothing with reduced motion | `renderer/ui/motion.js` | `Motion` |

**Icons** are Phosphor (MIT) symbols in a sprite inside `index.html`, between the `icons:start` /
`icons:end` comments. Write `<svg class="ico" data-icon="gear-six" data-weight="duo" data-alt="fill"></svg>`
and run `npm run icons` (`scripts/build-icons.js`): it fills in the `<use>` references and bundles
only the symbols in use. `duo` is the bold outline over duotone's tint; `data-alt` is the weight
shown while the button is `.active`. Icons in markup built by JS reference `#i-<name>[-<weight>]`
directly and must be listed in `JS_ICONS` in that script. `@phosphor-icons/core` is a dev
dependency only.

Register new startup scripts in `index.html` after their dependencies. Modules used on demand,
such as Monaco and the Layouts popover, load through `loadScript()`.

### Interface language
- `renderer/i18n.js` (`I18n`) translates the page in place. App code keeps writing **English**;
  each locale file maps the English text to its translation (`I18n.register('vi', {...})`, keys
  with `{0}` are templates). Once a non-English language is on, a MutationObserver translates every
  text node and the `title`/`placeholder`/`aria-label`... attributes the app adds later; in English it
  costs nothing (no observer). Monaco, xterm, inputs, `pre`, file/tab names, debugger values, diff
  lines and anything under `translate="no"` / `data-i18n-skip` are skipped (`I18n.SKIP`).
- Setting: `appearance.language` (`en` default | `vi` | `zh-CN`), applied in `core.js` right after
  `loadSettings()` and on Settings save. Any other value (the old `auto`) resolves to English.
  Picked with flag buttons (`renderLanguagePicker()` in `settings.js`) over a hidden `#set-language`.
- `I18n.t('English {0}', x)` is for text that never reaches the DOM as-is.
- Installer: `package.json` › `build.nsis.installerLanguages` + the `LangString`s in `installer/installer.nsh`.

### Theme system
- **Data:** `ThemeManager._getHardcodedThemes()` (in `theme-manager-builtins.js`) defines the twelve builtin themes (`kawaii-dark`,
  `kawaii-light`, `sakura`, `dracula`, `monokai`, `nord`,
  `catppuccin-mocha`, `gruvbox-dark`, `crimson`, `event-horizon`, `pixel-night`, `plain-dark`) inline; the list of ids is
  `ThemeManager.builtinThemeIds`. Every builtin but `plain-dark` has a background video; a theme without
  `appBackground` shows the fallback gradient (editorBg -> bgOceanDark).
- **Tokens:** `ThemeTokens` maps each token to a CSS variable and type, holds defaults
  (`fillDefaults`) and is the single apply path (`applyToElement` / `applyValue` / `applySyntax`).
- **Apply:** `ThemeManager.setTheme(id, {editorScheme})` sets the variables on `:root`, sets
  `data-theme` and `data-theme-variant` (light/dark) and applies the Monaco theme.
- **Persistence:** custom themes and builtin background overrides share `userData/state/themes.json`
  through `electronAPI.stateRead/stateWrite`; old localStorage keys migrate after a successful write.
- **Settings dialog:** pages of `.setting-section` (an `h4` and a `.setting-card` of `.setting-row`s) in
  `index.html`, styled in `styles/components/settings.css` under `#settings-popup` only; a page's `h3`
  shows while searching. The moving picture of Backup is `settings-scenes.css` over the theme cards' drawing
  (`animations.css` stops other motion in dialogs). Tests: `test/gui/settings.js`.
- **Customizer:** a separate draft owns history and validation. The dialog reuses the Settings
  popup's classes (`.settings-*`, `.setting-row`, `.btn-save`); its Shadow DOM preview is a scaled
  copy of the islands layout fed with all `ThemeTokens`. Editing never changes the active Monaco theme.
  `test/gui/theme-customizer.js` (part of `npm test`) covers editing, save/restart, backgrounds and portable export on an isolated profile.
- **Community themes:** the marketplace opens on the themes people shared, read from the server; the other
  page is this computer's. One press installs a theme and puts it on, and **Undo** (on its card and in the
  header) goes back to the theme before the first try (`ThemeMarketplace.wear()`, `takeOff()`). Themes that were only tried are
  removed again (`tried()`, `_tidyTried()`). Search, dark/light and tags narrow both
  pages (`showOnly()`, `_filter()`). Tags come only from `ThemeTokens.tags`; a new one also needs `npm run icons` and its
  two translations. A builtin's are in its `meta`, one's own theme gets them on its card or in the Share dialog.
  An installed one is an ordinary custom theme with the id `community--<id>`. **Share** encodes
  the pictures anew (a video or GIF as a short silent VP9 video, `encodeVideo()`) and sends the theme to
  `sameko.dev/api/themes` (`theme-server/`: D1 for the themes, KV for their pictures), or saves it as
  `<name>.sameko-theme.json`. The same server lists it for every app at once. The maintainer takes themes down at
  `sameko.dev/theme-review`; whoever had one taken down waits there for approval from then on. **Restore** puts one back for 30 days (table `taken`, `restore()` in `api.mjs`). The sender's own themes are marked "Yours"
  and can be taken back in the app (`GET`/`DELETE /mine`, by the key in `state/theme-sender.json`), which also says in Community that one was taken down or refused and why, until they press Got it. Whoever has a theme that was taken down (`down` in the list) is told so there too, without the reason (`news()` in `theme-store.js`). What a theme was last
  shared as is kept by the id of the person's theme (`ThemeStore.keepSent()`), so sharing it again updates it, also under a new name: the app says which theme it means (`updates`), the id stays, and the server's table `names` keeps two themes from having one name (`idFor()`, `isNameUsed()` in `api.mjs`). **Edit** on one's own card opens the theme it was shared from, or a copy of the shared one if that is gone (`edit()` in `theme-store.js`). Try the marketplace with a local server: `npm run dev:preview -- marketplace`.
  Tests: `test/unit/theme-{package,store,server}.js`, `test/gui/theme-store.js`.
- **The gate refuses what it does not know:** a new kind of token, `componentStyle` or picture has to be allowed in
  `theme-package.js` before a theme that uses it can be shared. After a change there, to the tokens or to the bundled
  backgrounds, deploy the website, or the server refuses themes the app allows. A new
  bundled background also goes in `theme-server/bundled.mjs`.

## 5. Everything else at the root

| Path | What it is |
|---|---|
| `Sameko-GCC/` | Bundled toolchain (gitignored). Copied into the Windows build as an extra resource. |
| `scripts/` | Build: `build-monaco.js`, `build-win.js`, `build-setup.js` (themed setup window), `build-appimage.js`, `toolchain-package.js`, `split-update-asset.js` (the updater's own copy of the installer), `build-installer-art.js`, `pack-extension.js`. Toolchain: `check-toolchain-deps.js`, `patch-toolchain-utf8.js` (gives binutils the UTF-8 code page, §6). Assets: `build-icons.js`, `make-theme-thumbs.js`, `subset-zh-font.py`. Screenshots: `dev-preview.js` (one seeded screen), `listing-shots.js` (README, website and store pages). Website: `build-changelog.js`, `indexnow.js`. `clean.js` deletes user data or build output. |
| `.github/` | Issue forms, the pull request form, and the workflows: `linux-build.yml` and `mac-build.yml` (run the tests, then attach their packages to a published release), `mac-check.yml` (screenshots from a real Mac), `virustotal.yml` (scan links in the release notes), `winget.yml`. |
| `test/` | Every test suite (`test/README.md`). `run.js` is the runner and its `SUITES` list (`npm test`, `node test/run.js <group or word>`); `unit/` plain Node (theme tokens/manager/customizer state, judge rules, crash names, OJ bridge), `gui/` the real app on a temp profile (`app.js` boot, editor state, Build & Run; `theme-customizer.js`; `checker.js`), `e2e/debugger.js` (`--unit` MI parser / `--e2e` gdb), `helpers/app.js` launch + PASS/FAIL for new gui suites. |
| `theme-server/`, `functions/` | The website's Cloudflare functions. `theme-server/api.mjs` takes in the themes people share and lists them (`functions/api/themes/`); `theme-server/themes/` are those it starts with; its `README.md` says how it is set up. Not part of the app. |
| `docs/` | The sameko.dev website (landing page and wiki). Not part of the app. |
| `plans/` | Gitignored working plans. |
| `samekodevcpp/` | electron-builder output (gitignored). |
| `README.md`, `CHANGELOG.md`, `CONTRIBUTING.md` | User and contributor docs (`CONTRIBUTING.md` also covers placing the bundled compiler). |

`docs/changelog.html` (the site's release-notes page) is generated from `CHANGELOG.md` by
`node scripts/build-changelog.js`. Rerun it after editing a versioned release entry. The generator
starts at the first versioned heading.

## 6. Packaging (`package.json` › `build`)
- electron-builder, `asar: true`, output `samekodevcpp/`, appId `com.quangquy.cppide`.
- Packaged files: `app/`, `preload.js`, `src/`, `node_modules/` (trimmed by the exclusion list:
  Monaco is not packaged from `node_modules` (it is a devDependency); `src/vendor/monaco/` holds
  the esbuild bundle, without the TypeScript/JSON/CSS/HTML language services, the LSP client and
  the diff editor. Basic-language tokenizers are lazy chunks (the Markdown preview colours code
  blocks with them). `electronLanguages: ["en-US"]` keeps one Chromium locale.
- Windows: NSIS installer + zip, x64, with `Sameko-GCC/` as an extra resource. Its `filter` drops
  what the IDE never runs (Fortran/Objective-C compilers, `ld.lld`, WinLibs extras such as ccache,
  nasm, ninja, the `wl-*` package manager, the DLLs only they import, Python's test suite,
  GCC plugin headers, `.idl` files): 894 → 540 MB. The DLL list was derived from PE imports;
  after editing the filter or updating the toolchain, build `--win dir` and run
  `node scripts/check-toolchain-deps.js`. It checks DLL imports and the UTF-8 manifests used by
  GCC build tools. `scripts/patch-toolchain-utf8.js` checks `as`, `ld`, `ld.bfd`, `collect2`,
  `lto-wrapper` and `lto1` where present, then patches the ones that need the manifest for Unicode
  paths such as `C:\Users\Nguyễn\…`.
  Runtime DLLs a user's program may need (`libgomp`, `libquadmath`, `libatomic`, `libssp` and
  their dependency `libdl`) are kept on purpose.
- `npm run build:win` is `scripts/build-win.js`: the NSIS installer with the toolchain split out,
  then the zip packed from that same `win-unpacked` (`--prepackaged`) with the toolchain put back:
  electron-builder writes `resources/app-update.yml` (where to look for updates) only in a run
  that builds the installer, so a zip built in a run of its own never saw an update. The `afterPack` hook `scripts/toolchain-package.js` (active only with
  `SAMEKO_SPLIT_TOOLCHAIN=1`) names the filtered toolchain by content
  (`gcc-<version>-<hash>`), packs it once into `build/toolchain/<id>.7z` (~60 MB) and moves it out
  of the app package. `installer/installer.nsh` extracts it only when
  `resources/Sameko-GCC/.sameko-toolchain` names another id (or is missing), and on an update its
  uninstaller keeps that folder. An update with the same GCC takes ~20 s instead of ~1 min;
  installed paths are unchanged. A plain `electron-builder --win nsis` still packs the toolchain
  in the app package (the installer then drops the stamp). Updates from 1.4.x reinstall it once,
  since their uninstaller removes the whole folder.
- "Restart to update" runs the installer with its progress page only (Welcome/Finish skipped),
  unless the install folder does not contain the product name (a `/S /D=` deployment): the wizard
  would move it into a subfolder, so that one is updated silently.
- Linux: AppImage, deb, tar.gz; `npm run build:appimage` builds the AppImage via
  `scripts/build-appimage.js`. Linux uses the system `g++`/`gdb`/`clangd`/`astyle`.
- macOS: arm64 DMG and zip (`npm run build:mac` on macOS). The app discovers system tools such
  as Homebrew GCC and Apple's `lldb-dap`. The updater announces releases and links to the download.

**Interface Scale** (`appearance.uiScale`, `'auto'` or a percentage) is applied by the main process
as the page zoom: `applyUiScale()` in `app/windows/main-window.js` runs on `dom-ready`, on every
settings save, when the window moves and when displays change, and sets the minimum window size to
760×520 CSS px times the factor. Layout code and media queries therefore see CSS pixels and need
no knowledge of the scale.

## 7. Runtime data
- **User data**: `%APPDATA%/sameko-dev-cpp/` on Windows, `$XDG_CONFIG_HOME/sameko-dev-cpp/`
  (defaults to `~/.config/sameko-dev-cpp/`) on Linux, and
  `~/Library/Application Support/sameko-dev-cpp/` on macOS. It holds `settings.json`, `snippets.json`,
  `local-history/` (20 versions per file by default), `state/`, `theme-assets/` and `theme-store/`. See §8 for
  the Windows portable profile.
- **Temp** (via `appTempDir()`): `cpp-ide/` (scratch sources), `cpp-ide-pch/` (PCH cache),
  `cpp-ide-builds/` (build output), `cpp-ide-check/` (syntax-check scratch). On POSIX,
  `appTempDir()` adds a `-<uid>` suffix to each directory name.

## 8. How the main flows behave

The page's Content Security Policy blocks inline scripts and event-handler attributes such as
`onclick`. Attach listeners in JavaScript.

**Compile** (`buildActiveTab` in `renderer/app/build.js` → `compile` IPC → `executor.compile`)
- `buildCompileFlags()` assembles the flags in the renderer. Normal builds default to `-O0 -g0`
  and judge builds default to `-O2`. `executor` prepends `-std=c++17` when no `-std=` is present.
- Build & Run sends one source snapshot. Main saves a named file before compiling it and
  reports whether the save succeeded. An untitled C++ tab compiles from `temp_code-<tab-id>.cpp`
  in the `cpp-ide` temp directory.
- In the `cpp-ide-builds` temp directory, named C/C++ sources produce `<basename>-<path-hash>`
  and untitled ones produce `temp_code-<tab-id>`. Build variants add tags such as `-judge` and
  Windows adds `.exe`. The tab holds the output path (`tab.exePath`) for Run Only.
- If the source contains `bits/stdc++.h`, `ensurePCH(flags)` supplies
  `<key>/stdc++.h.gch` in the PCH temp directory, added as `-include stdc++.h`. `getPCHFlags()`
  selects relevant flags such as `-O`, `-std`, `-g`, `-D`/`-U` and `-pthread`. The basic key is
  `O0_stdc17`. Other relevant flags add a hash. Concurrent requests for one key share a build.
  Pruning targets the three most recently used variants and protects the current and in-flight
  builds. Deferred startup schedules a default PCH build.
- With Realtime Output enabled, the compiler links `sameko_unbuffer.o` when available. On POSIX
  the app can build the shim on demand.
- Build cache (`buildCacheKey` / `reusableBuild` in `executor.js`, in memory): when the full g++
  argument list, the source text and the compiler's size+mtime match the last successful build of
  that output path and the executable still has the expected size and mtime, `compile()` returns
  `{ cached: true }` without running g++. Local includes and flags that can add build inputs disable
  reuse. The bundled `testlib.h` is tracked by size and mtime. `execution.noBuildCache` disables
  both reuse and PCH for that build.
- With single-file mode off, `#include "x.h"` also compiles a sibling `x.cpp`.
- `compile()` stops a still-running program first; `process-stopped` is only emitted when one was
  actually running.
- `compile()` is a short list of named steps, each a function in `executor.js`: `cancelActiveWork`,
  `resolveSourceFile`, `writeSourceIfChanged`, `buildOtherLanguage`, `outputPathFor`, `findProjectSources`,
  `resolveFlags`, `buildCompilerCommand`, the cache check (`cachedBuildResult`), `releaseOutputFile`,
  `applyPCH`, `runCompiler`. Change a step in its own function.

**Run** (`run()` → `run` IPC → `executor.run`)
- `spawn` with piped stdio; stdout/stderr are sent as `process-output` / `process-error` without a
  timer, one batch (at most 256 K chars) in flight at a time: the next goes out once the renderer
  reports with `process-output-ack` that xterm has processed the last (`writeProgram`'s callback,
  acked in `ipc-events.js`). Output that arrives meanwhile is merged into that next batch, and the
  pipes pause above a 256 K backlog (back-pressure: the program blocks instead of flooding the
  renderer). With no ack for 2 s the next batch goes out anyway.
- The native launcher (`compiler/run/run-launcher.js`) supports Windows, Linux and macOS.
  It writes wall time, CPU time and peak memory. Windows uses a kill-on-close job and measures
  peak commit. The POSIX launcher measures peak resident memory with `wait4`. Linux waits for
  the launcher build. When no launcher is available, `executor.run()` spawns the program directly
  and uses Node timing, with memory sampling on Windows (`tasklist`) and Linux (`/proc`).
- Initial INPUT text travels with the Run request and is written to stdin on start. The
  terminal input box still sends its whole text in one IPC (Enter on an empty box sends an
  empty line). A run ID and final chunk count tie the exit verdict to its complete output.
- Judging uses only the program's stdout, captured per run in `build.js` (`beginRunCapture` /
  `captureRunOutput`, capped at 8 MiB, tied to the tab that ran). stderr is captured beside it
  (`captureRunStderr`, 1 MiB) for the Stderr card, shown when non-empty. The terminal keeps no copy of
  its lines (`TerminalManager.getLines()` reads xterm's buffer on demand, for probes). The
  Expected diff draws at most `DIFF_MAX_ROWS` lines plus `DIFF_MAX_MISMATCHES` mismatches.
- A crash is named: `process-exit` carries `crash` (`exit-codes.js`), printed under "--- Exit ---".
  When the launcher cannot start the program it writes `{startError}` (the Windows error code or POSIX `errno`)
  and exits 126; a spawn Windows refuses throws "spawn UNKNOWN" (caught); an `.exe` built this
  session that is missing at Run time is reported as quarantined (`wasBuiltThisSession`).
- Large Stack (default on) uses a linker flag on Windows (`-Wl,--stack=268435456`) and macOS
  (`-Wl,-stack_size,0x10000000`). On Linux the launcher sets the stack limit.
- External runs use `start /wait cmd` on Windows, a runner script and terminal emulator on Linux,
  and a `.command` script opened in Terminal on macOS.
- Stop is `executor.stopProcess()`: it kills only the child it spawned (`taskkill /pid /t` on
  Windows) while holding its handle. Never kill by image name.

**Live check** (`scheduleLiveCheck` → `syntax-check` IPC → `services/syntax/index.js`)
- Diagnostics come from clangd: `clangd-service.getDiagnostics()` syncs the document and waits for
  the `publishDiagnostics` notification of that version (~100 ms once the preamble is built).
- Fallback when clangd is not running or times out: `g++ -fsyntax-only` on a temp copy with the user's standard and extra flags (and the matching
  PCH when the source includes `bits/stdc++.h`).
- Results become Monaco markers (owner `live-check`) and the Problems list. Off by default.

**IntelliSense** (`cpp-suggestions.js` → `get-clangd-completions` / `get-clangd-hover`)
- The first C/C++ tab displayed warms up clangd in the background when IntelliSense or Live Check
  is enabled. With IntelliSense, a tab that stays on screen for 200 ms is also opened in clangd
  (`scheduleClangdWarmup` → `warmClangdDocument`), once per model version, so its preamble is ready.
  Only the 5 documents used last stay open there, and older ones with unsaved text (`trimDocuments`: ~15 MB each);
  one that was closed is opened again when its tab is shown or a request misses its revision.
  The first completion, hover or live-check request can also start it. GCC include
  paths are cached in `userData` by the compiler file and the discovery environment.
- `suggestionOptions()` (`app/core.js`) turns the suggestion switches into editor options for the two
  editors, the template editor and the snippet editor. With IntelliSense off nothing opens while typing;
  snippets stay on Ctrl+Space and Tab (`tabCompletion`).
- Completions and hover share a revision for each Monaco model. After the main process acknowledges
  the source, later requests on that revision only send positions. A newer completion cancels the
  previous one for that document. Changed text is sent to clangd via `didOpen` or `didChange`, and
  `clangd-close-document` sends `didClose` when a tab closes.
- `provideCppCompletions` picks the context at the cursor (string or comment, snippets only,
  after `<`, then clangd or the built-in list) and each context is its own function
  (`headerSuggestions`, `directiveSuggestions`, `keywordSuggestions`, `clangdCompletions`…);
  hover is `provideClangdHover`. Until clangd has parsed the file's headers its first answer is the
  words of the file; an open suggestion list is not asked again (known, test/gui/app.js waits for it).
  Enter takes a suggestion only when it changes the text (`acceptSuggestionOnEnter: 'smart'`): clangd's
  late `stdc++.h>` once the `>` was typed by hand used to swallow the Enter.
  Flags (standard, MinGW target, include paths, `-Wall -Wextra`, extra flags) are sent as
  `fallbackFlags` in the LSP `initialize` request; clangd is restarted when Settings change them
  or `editor.argumentPlaceholders` (off adds `--function-arg-placeholders=0`).
  Nothing is written to the machine-wide clangd config any more (a file left by an older version
  is removed if it still carries the app's marker).

**Debug** (`Debugger.start` → `compile` with `-g -O0` and its own PCH → `debug:start`)
- On Windows and Linux, `GdbSession` drives `gdb --interpreter=mi3`. It redirects program I/O
  through temp files and polls output every 120 ms. On macOS, `LldbSession` drives `lldb-dap`
  over the Debug Adapter Protocol.
- A debug run with no enabled breakpoint in reach (`canStop()`: other solutions' do not count) stops at main.
  `lineUp()` compares each stop with the last one in the same call (`frameSteps`) and drops from `d.locals` the variables
  that do not exist or were never set; `showInline()` writes the values, asking gdb (`debug:readInline`) for globals and elements
  only. It never evaluates a call or an `operator[]`: that would run the program, and a map's would add the key.
- `debugger-ui.js` keeps decoration state per editor (`paneState`): breakpoints, the current line
  and gutter clicks work in both split panes, and F5 debugs the focused pane's tab.
- Every stop sends frames and locals in one `debug:stopped` event. gdb on Windows looks for commands once per timer
  tick, so what does not depend on a reply is sent together (`pipelines`), and `listLocals()` prints as many elements
  as it can in ~0.1 s. With GDB, the UI creates the
  variable objects of the frame in one batched call (`debug:varCreateMany`) and patches values with
  `-var-update` on later stops in the same frame.
- Double-clicking a number in Watch or Variables cycles decimal → hex → binary: gdb's
  `-var-set-format` (which accepts `binary`); `lldb-session.js` formats the value itself (`formatValue`).
  Both give binary as bare digits; `shownValue()` in `debugger-ui.js` shows `0b101` for every update of that row.
- Pictures of single-value containers are "boxes" (`toBoxes`, `boxChanges` in `debug-pictures.js`); the comparator of a
  priority_queue, the top of a long stack and the bits of a bitset come from `_adapted` in `gdb-session.js`. Trees are read one at a time.
- A picture's colour is `--pic`, set per `data-family` (`familyOf`: array, stack, queue, set, map, struct, link) in `debug-pictures.css` from the theme's
  `--syntax-*` colours, which `ThemeManager` puts on `:root`; the user's own choice per family is `settings.debugger.pictureColors`.
- `lldb-session.js` lets reads (`evaluate`, `variables`) finish before a step or continue and refuses new ones until the stop: LLDB can run past a line otherwise.
  To try it on Linux: `apt install lldb-18` in WSL and point `findLldbDap()` at `lldb-dap-18` in a scratch copy.
- Pictures: `debug:readTree` returns a value as plain data, at most 100 elements per container and ~0.4 s
  a read; a `vector<vector<number>>` is read from raw memory, as the pretty printers take ~1.7 s for 100 × 100.
  A pointer to a struct that points to its own kind is followed node by node (`_readLinked`, `_walk`): each question by
  address, one level at a time. Long `a->next->next` expressions and reads of a null pointer cost gdb ~20 ms each.
  `refreshPictures()` runs after the trees at each stop and stores the values with the step for Back (24M characters at most).

**Explorer rows**: `renderVerdict()` gives a code only to failed verdicts, `renderCatItems()` draws the files of contests and
collections, `filesFolded()` decides whether FILES is folded beside a contest's problems.

**Contest clock** (`file-explorer-clock.js`)
- Without a contest open it is a plain timer (`runningClock.folder === ''`), drawn in `#explorer-clock`.
- `.sameko` holds `clock {startedAt, durationMs, endedAt}` and `solvedAtMs` per problem; the one running clock and
  the UPSOLVE list are in the explorer's state file. `promptClock()` sets the length, `showTimer()` is the
  running clock shown large; both draw their ring with `paintRing()`. `notifyOjVerdict()` (from `oj-submit.js`) outweighs the samples.
- The clock button beside Run (`file-explorer-quick-clock.js`) has two tabs: Timer starts that same clock, Stopwatch
  shows `problem.stopwatch` of the focused tab (`test-manager.js`); `renderStopwatch()` repaints it on every tab switch.

**Opening files**
- Dropping OS files onto the app opens tabs through `initFileDrop()` / `openFileFromPath()`;
  Input and Explorer category drop targets keep their own behavior. Multiple files open in drop order.
- Ctrl+O starts in the active file's folder (else the Explorer folder, else the folder of the last
  dialog). Its filters include write-ups and test data (`.txt .md .inp .out .ans …`).
- Files on the command line ("Open with", a second launch while the app runs) go through
  `app/services/launch-files.js`: the first launch's are fetched by the renderer with
  `getLaunchFiles()` after the session restore; later ones arrive as `file-opened` events.

**Tabs and editors**
- `languageForFile()` (`core.js`) picks the model language from the extension: C/C++ and untitled
  tabs are `cpp`, `.md` is `markdown`, the other languages their Monaco id (`OTHER_LANGUAGES`),
  everything else `plaintext`. `isCppTab()` gates Build,
  live check, Format and clangd; `.md`/`.txt` wrap lines (`isProseTab`; Alt+Z unwraps one such file,
  `tab.wordWrap`, while for code it flips Settings › Word Wrap) and text files do not flag non-ASCII
  letters. `renderTabs()` re-syncs the language after a rename or Save As.
- Monaco's suggestions, hovers and menus are in `#editor-popups` at the end of `body` (`editorPopupLayer`), over the
  panels, not in the editor's element. Its menus and Quick Fix need the `PATCHES` of `scripts/build-monaco.js`.
- Markdown preview (`src/features/markdown/markdown-preview.js`): `createEditor` attaches one
  `.md-preview` element per editor pane; it follows the pane's model (`onDidChangeModel`), so a
  `markdown` tab shows it unless `tab.mdPreview === false`. marked + DOMPurify load with
  `loadScript` on first use; the two sides scroll independently (by request). A re-render sanitizes
  only changed top-level blocks (`state.cache`) and `patch()` swaps only those DOM nodes. Links
  go to `electronAPI.openExternalLink` (http/https/mailto only) or open a tab.
- `App.tabs[]` holds `{id, name, path, content, original, modified, viewState, exePath, model}`.
  **Each tab owns a Monaco model** (`getTabModel`); showing a tab is `editor.setModel`, so undo
  history, markers and scroll state stay with the file, and one tab shown in both split panes is one
  live document. Use `showTabInEditor`, `setTabText` (replace text from outside) and
  `disposeTabModel`; do not call `editor.setValue()` to switch files. Once a tab has a model,
  `tab.content` is an accessor that returns the model's text on demand (`bindTabContent`); the
  change handler only updates `tab.modified` (a length check first, then a text compare), once
  per change even when both panes show the file.
- Editor-owned decorations (`deltaDecorations` on an editor) live on the model it shows:
  `clearEditorDecorationsBeforeSwitch()` (`Debugger.onFileHidden()`) runs before a model is
  swapped and `Debugger.onFileShown()` after. Build error lines are model decorations on the built
  tab (`highlightErrorLines(tab)`, only problems whose file is that tab's), cleared by an edit of
  that file or the next build. `App.problemsTabId` names the tab `App.problems` belong to.
- Each editor has an owned placeholder model (`editor.__emptyModel`) shown when no tab is open.
- Keyboard shortcuts: one capture-phase `document` keydown handler (`initShortcuts`) maps combos
  through `currentShortcutMap` to `ACTION_HANDLERS` and stops propagation when it handles a key,
  so the table in Settings wins over Monaco's built-ins. Do not add `editor.addCommand` bindings.
  Profiles (Sameko, VS Code, CLion...) are data in `renderer/keymaps.js`; settings keep only what the user
  changed, per profile (`activeKeymap()`, `getEffectiveKeybindings()` in `keybindings.js`). `DEBUG_ONLY` keys
  are looked up first while a debug session is live, so F10 can run a program and step over a line.
  Vim Mode (`settings.editor.vimMode`) is the Vim profile (`Keymaps.VIM`), which moves Ctrl+D/O/W/E/T/J off so
  Vim gets them; picking it in Settings › Keybindings and the switch in Settings › Editor are one choice.
  Run All Tests uses a separate Ctrl+Shift+F11 handler in `terminal-input.js`.

**Batch tests** (`runAllTests` → `run-test` IPC → `batch-tester.runTest`)
- `runAllTests` is a list of steps (`takeRunAllSnapshot`, `prepareRunAll`, `warmUpRunAll`,
  `runCountedTests`, `recheckTimeSensitiveTests`, `reportRunAllResults`, `publishRunAllResults`) that
  share one `run` object holding everything about that Run All; only `runAllTests` changes
  `isBatchTesting` / `batchTestResults`. In main, `judgeTest` runs one test the same way: the file-I/O
  folder, `executeTest` / `runTestProcess` with one `state` object, `settleTest`, then `decideVerdict`.
- A warm-up run discards stdout before IPC. A repeated Run All can skip it for the same recently
  warmed C/C++ build. Interactive tests skip warm-up. The counted tests run on a pool of up to 4 workers
  (`settings.execution.parallelTests`, default on); a test that timed out or used more than 60% of
  the limit is re-run alone. Non-interactive tests use the launcher when available.
- Run All and single tests pass `store: true`: a result in the renderer holds outputs up to 16 K
  characters (4 M per run); a larger one is an `outputRef` that `testResultOutput()` reads back through
  `readTestOutput`. Expected files are read only to be compared, within a common budget (64 MB each).
- A clean run with blank expected output and no checker or interactor is `RAN`. It does not mark
  a contest problem solved.
- Batch tests compile a separate `-judge` variant with `buildCompileFlags({ judge: true })`, which
  defaults to `-O2`. Limits fall back to Settings when the problem does not specify them. Windows
  enforces a job memory limit and reports peak commit. The POSIX launcher checks the peak
  resident size against the limit. The default comparison in `app/shared/judge.js` matches tokens
  and compares real numbers within `1e-6`. `nocase` ignores case and `lines` compares exact lines.
- **Checker** (`checker.js`): each problem may override that in `problem.checker` ('' = Settings,
  'tokens' / 'nocase' / 'lines', or `file:<path>` of a testlib checker). Problem options and the
  STRESS setup expose this setting. A checker file is compiled like the tests (`prepareChecker`), passed to
  `runTest({ checker })`, and judges every cleanly finished test, also one without an expected
  output: exit 0 AC, 1/2 WA, 7 partial (WA), anything else `FAIL` (the checker's fault). Its stderr
  line is the test's detail. A problem with only a checker and no tests is still saved in the session.
- **File I/O and interactors** (`test-manager.js`): `testRunArgs()` accepts inline test data or
  paths on disk. `problemRunOptions()` supplies a compiled interactor when configured. Otherwise it
  uses the problem's file I/O settings, with `FileIODetect` filling missing names from the solution.
  `batch-tester.js` prepares named input and output files in a temporary working directory or
  calls `interactor.js` to connect the solution and interactor and return a verdict.

**Other languages** (`app/services/compiler/toolchain/languages.js`)
- `executor.compile` hands a file whose extension is not C/C++ (`languageOfFile`) to
  `languages.build`. An untitled tab sends its name's extension (`untitledExt`) and is written to
  `<temp>/cpp-ide/untitled-<tab id>/Main.<ext>` (Java: named after the public class); other
  untitled tabs are C++ (`temp_code-<tab id>.cpp`). The + button's right-click menu and
  Settings › Code Template › New File create these tabs (`newFile(ext)`); they start from
  `settings.template.others[ext]` (the template's Other menu, saved only when changed), else
  `NEW_FILE_STARTERS`.
  Nothing is bundled: the tool comes from
  Settings › Compiler › Other Languages, else PATH (the process's and the registry's, read with
  PowerShell so a tool installed after start is found), the tool's home variable and its usual
  folders. The Microsoft Store `python.exe` stub is skipped unless it runs Python 3.
- Output per source: `<temp>/cpp-ide-builds/lang/<ascii name>-<hash of path>/` (40 kept). Rust
  (`-O`, 256 MB stack by link arg), Go (`GOTOOLCHAIN=local`, `CGO_ENABLED=0`) and Free Pascal
  (`-O2`, ASCII 8.3 paths because fpc uses the ANSI file API) leave `prog.exe`; Python and
  JavaScript are syntax-checked (`compile()` / `node --check`) and Java/Kotlin compiled, and leave
  `run.json` (`{tool, args}`). Compile errors become `problems` (each compiler's format), which
  `build.js` shows instead of parsing GCC lines. In-memory cache: same tool, flags and text.
- `runCommand(artifact, {memoryLimit, interactive})` is used by `executor.run`, `runExternal` and
  `batch-tester.runTest`: an exe is itself; `run.json` becomes the interpreter plus arguments,
  passed through the run launcher (which quotes arguments by the CRT rules). Python gets
  `PYTHONUTF8`/`PYTHONIOENCODING` (UTF-8 output) and `-u` in the terminal; a JVM gets
  `-Xss64m -XX:+UseSerialGC -Xms8m` and the memory limit as `-Xmx` (its default initial heap commits
  1/64 of the RAM, which a 256 MB limit refused).
- Renderer: `OTHER_LANGUAGES` / `languageForFile` (`core.js`) set the Monaco language;
  `isBuildableTab` gates Build & Run, Run All Tests and the stress test, `isCppTab` still gates
  clangd, live check, Format and the debugger. Settings › Compiler › Other Languages lists what was
  found (`languages-list` IPC) and saves `settings.languages.<id>.path`.

**Stress test** (STRESS tab, `stress-test.js`)
- Gen, brute force and solution are built like the tests (`variant: 'judge'`, so the solution
  shares Run All's build). Each test: the generator runs with its seed as `argv[1]` (`runTest({ args })`,
  passed on by the run launcher; plain words only), the brute force's output is the expected answer
  and the solution is judged with the problem's limits and its checker (the brute force's output is the
  answer file). Up to 4 workers like Run All;
  a TLE from a crowded run is re-run alone. Stops at the first failure (lowest test number), the
  test count or the time budget (`execution.stressTests`, `stressSeconds`). Seeds differ every run.
- Each run has a `runId`; Stop calls `stopTestRun(runId)`, which kills its programs (status `STOPPED`) and
  refuses further ones.
- Holds `isBatchTesting` while it runs. Gen and brute are picked from the files next to the focused
  tab (guessed from their names, `gen*` / `*brute*`); the failing test shows in the tab itself, and
  "Add to tests" appends it to the tested tab's tests (never into the Input/Expected boxes directly).

**Panels (the dock)**
- A layout (`ui/dock-model.js`) has three zones; a zone is lanes (columns), a lane a stack of groups, a
  group a set of tabs. Presets are one-line specs in `DockModel.PRESETS` (`'tests,stress/io@360'`).
  The live layout is `App.settings.panels.layout`, the user's own are `panels.saved`; settings of
  versions before layouts go through `DockModel.fromLegacy` once. Every layout read from disk goes
  through `DockModel.normalize`, which places each panel exactly once.
- **Panels are shown, hidden and moved only through `Dock`** (`show`, `open`, `hide`, `toggle`,
  `close`, `move`, `apply`). `show` selects the tab and unfolds the bottom; `open` only makes the card
  visible. `Dock.isShared(view)`: showing it would cover another panel. Nothing else may know where a
  panel is: look for the panel's own element, or `.dock-group[data-view="<view>"]`.
- Each panel is one live element, moved and never cloned (`put` in `panel-layout.js` keeps focus and
  scrolling; do not use `moveBefore`, it crashes Chromium 150's renderer). Elements start
  in `#dock-parking`; a header button belongs to its panel through `DOCK_VIEWS[view].actions` and
  travels to the card it is in. A panel alone in a side column with a head of its own (`head`) is a
  bare card; otherwise the card has class `problems-panel`, which carries the themes' tab-strip look.
- The grid in `panel-layout.css` does the sizing: JS sets `--dock-left`, `--dock-right` and
  `--dock-height`, and the tracks shrink before the editor. `body[data-dock-align|tabs|rail]` picks how
  wide the bottom is, where the file tabs are, and the icon bar; none of them moves a panel. The bar is one card with the
  column beside it only where that is a single card as tall as it (`DockModel.railLane`). `railItems: 'side'`
  (VS Code) lists only the panels of its own side, Find in Files and Settings, and puts a switch for the bottom and
  the Layouts button in the header; `rail: 'both'` (CLion) gives the right panels a bar of their own, with `btn-cc`; a preset's
  `defaults` are its sizes until the user drags one. `toolbar` picks the icon buttons
  (`icon-toolbar.js`: Code::Blocks', Dev-C++'s or none; in the header while they fit, else in a row under it) and `project` shows the open folder in the header (CLion).
  `menu`, `search` and `run` say where the menus, Go to File and Run are; only presets set them, and `data-dock-run`
  falls back to the header when its place is missing. `pinned` views have a tab although opened on demand
  (Dev-C++'s Debug): `Dock.leave(view)`, not `close`, when such a panel is done.
- Panels the icon bar switches (`isOnRail`) have no tabs: their card's head only names the one shown, and a side
  column keeps one width whichever it is. Tabs not shown wait in `#dock-parking` with their counters: a card may be
  dropped with whatever is still in it.
- Motion is opacity and transform only. `--dock-left`, `--dock-right` and `--dock-height` are registered as not
  inherited: an inherited custom property on the workspace made every frame of a divider drag recompute the
  style of the whole page. List rows use `content-visibility: auto`; do not read `scrollTop` or rects of all of
  them, it lays every one out. A wallpaper video is kept at 0.998 opacity (`base.css`): fully opaque, Windows puts
  it in a hardware overlay and each layer change waits up to 200 ms.
- A panel built later registers with `Dock.register(view, element, { onShow, onHide })` (the debugger).

**Persistence**

| Data | Where |
|---|---|
| (zip build) | `userData` is `data\` next to the exe (`app/core/portable.js`, before anything reads it); first start copies settings, snippets and state from %APPDATA%, theme backgrounds follow once the window has loaded. `samekodev://` stays with an installed copy. No uninstaller next to the exe = zip build: updates are only announced, with a download link |
| Settings, window bounds | `userData/settings.json` via `app/shared/settings-store.js` (+ `settings.json.bak`); `windowBounds` belongs to main. Read through `settingsFromSaved()` (settings.js), which an imported file goes through too: every key the renderer keeps must be listed there, or the next save drops it |
| Export / Import of the whole setup | one JSON file (`format: sameko-dev-cpp-settings`, `version: 1`) from `src/renderer/ui/settings-profile.js`: settings without `windowBounds`, `languages`, `oj.verified` and `terminal.shellPath` (a program on this machine: an import keeps the current one), the custom themes and builtin backgrounds with media embedded as data: URLs or left out |
| Checkpoints of saved files | `userData/local-history/<sha256(path)>/<timestamp>.snapshot`, pruned by age ("Delete After") |
| Session (open tabs, unsaved text, each tab's test cases) | `userData/state/session.json`, every 30 s and 5 s after an edit; unchanged data is recognised without serializing it (`sessionSnapshot`) |
| Checkpoints of untitled tabs | `userData/state/untitled-<key>.json`, removed when the tab closes (stale ones swept after 14 days) |
| Explorer state, categories, saved approaches | `userData/state/explorer.json` (batched writes, flushed on close); legacy `localStorage` keys are migrated once. `localStorage['cp-mode:<folder>']` is still read. |
| Custom themes, background overrides | `userData/state/themes.json` (`{version:1,themes,backgrounds}`); legacy localStorage keys migrate once; images/videos are files in `userData/theme-assets/<sha1>.<ext>`, stored as `app://app/@asset/<name>` (older ones as `file://` URLs, which are found by that name after a move), embedded into portable exports. With Animated Background off a video is shown as its first frame and not loaded: `assets/backgrounds/posters/` (`scripts/make-theme-thumbs.js`), or `userData/state/video-posters.json` for the user's own |
| Community themes | `userData/state/theme-store.json` (`{installed:{<id>:{rev,theme}},author,sent:{<id of the person's theme>:{id,themeId,from,name,description,source}},told:[<id>]}`: the installed version of each, as it came, to tell an update and the person's own changes, and what was shared); `userData/state/theme-sender.json` is the key they were shared with: without it they can no longer be updated; `userData/theme-store/` is the last list and its small pictures and may be deleted |
| Contest metadata | `<folder>/.sameko` |
| Panel layout, saved layouts | `settings.json` › `panels.layout`, `panels.saved` |
| Debugger panel prefs | `localStorage['sameko-debug-*']` |

## 9. `src/renderer/app/` file index

These plain `<script>` files share one global scope. The table follows `src/index.html`.
`renderer/file-io-detect.js` loads between `test-row-tools.js` and `batch-tests.js`. Scripts can
call functions from any file after startup. At load time, dependencies must already be loaded.

| File | Contents |
|---|---|
| `core.js` | Defaults (`DEFAULT_SETTINGS`), the global `App` state, startup (`DOMContentLoaded`), tab models, Monaco setup (`initMonaco`: `registerCppTokenizer`, `initThemesForMonaco`, `registerEditorLanguageProviders`…), `createEditor` (`editorCreateOptions`, `trackTabEdits`, `addControlStatementIndent`, `addEditorActions`…) |
| `cursor-trail.js` | The Neovide-style cursor trail (Settings › Editor), a canvas over the focused editor: `enableNeovideCursorTrail(editor)`, called from `createEditor` |
| `split.js` | Split editor with side-by-side or stacked panes (`App.splitDirection`), `assignPanes`, `placeTab`, `closeSplit({ keep })` and the divider. Closing a pane's tab or dragging the divider over a pane ends the split. |
| `editor-drop.js` | Dragging tabs, Explorer rows and system files through `EditorDrop` (editor drop zones) and `TabStripDrop` |
| `settings.js` | Settings load/save, the Settings dialog and auto-save. A plain control is one row in a `*_FORM_FIELDS` table (`{ id, path, kind, load?, save? }`), read by `loadFormFields` / `readFormFields`: a new setting is that row, its control in `index.html`, its default in `DEFAULT_SETTINGS` and its translations |
| `keybindings.js` | Keyboard profiles and their editor, `activeKeymap`, `setKeymap` |
| `session.js` | Session checkpoints, save and restore, including split direction and size |
| `live-check.js` | Live check, problem summary in the status bar, `applySettings` |
| `appearance.js` | `applyTheme`, `applyBackgroundSettings` |
| `shortcuts.js` | `ACTION_HANDLERS`, dispatch of active keybindings, `formatCode`. Inside a shell tab Ctrl+letter (except the Close Tab key) and Ctrl+Shift+V are left to the shell |
| `vim-mode.js` | Loads `vendor/monaco/vim.js`, attaches monaco-vim per editor, and manages its status bar and app commands (`defineVimExCommands`, `defineVimKeys`). `fixVimBundle` applies compatibility fixes. Settings lists `Keymaps.VIM_COMMANDS`. |
| `layout.js` | `updateUI`, header buttons, I/O controls, `refreshEditorLayout`, `fitTerminal`, `trackPanelDrag`, Discord presence |
| `icon-toolbar.js` | `IconToolbar` for layouts with icon buttons (`SETS`, `ITEMS`). It builds on demand, `place()` puts it in the header or the row below, and `refresh()` dims unavailable actions. |
| `panel-drag.js` | `PanelDrag` handles pointer events, drop previews and panel context menus. |
| `panel-layout.js` | `DOCK_VIEWS`, `Dock` layout rendering and panel operations, `resetLayout`, `showLayoutPicker` |
| `tabs.js` | `newFile`, `setActive`, `closeTab`, `openFileFromPath`, `renderTabs`, menu conditions (`data-when`, `data-needs`), `save` and `saveAs` |
| `compile-hints.js` | `CompileHints` maps compiler diagnostics to suggestions. |
| `build.js` | `buildActiveTab`, `run`, `stop`, Problems panel, `log`, `setStatus`, output diff |
| `ipc-events.js` | Handles main-process events for opened files, process output, exits and system messages. |
| `companion.js` | Competitive Companion, per-tab test state (`ccProblem`, `saveTestStateToTab`), test navigation |
| `file-watch.js` | External file changes and the reload prompt |
| `graph-adjacency-list.js` | `GraphAdjacencyList` parses adjacency-list input for Graph Preview. |
| `test-row-tools.js` | `TestRowTools` implements test row editing and Graph Preview. |
| `batch-tests.js` | `runAllTests`, single test, results list, `buildCompileFlags` |
| `checker.js` | `problem.checker`, checker selects, checker template creation and `prepareChecker` |
| `test-manager.js` | Problem options, file-backed test cases and import/export, file I/O and interactor setup, stopwatch and head comments |
| `stress-test.js` | `startStressTest`, the generator/brute-force/solution loop, and Add to tests |
| `oj-submit.js` | `submitToOJ`, per-tab verdict (`tab.ojSubmission`), browser extension pairing and theme snapshot |
| `terminal-input.js` | Terminal input box, xterm setup and the Run All Tests shortcut |
| `updates.js` | About tab, update status, portable detection, compiler check at startup, `showToast` |
| `tab-menu.js` | Tab context menu and local history settings |

Test cases (`ccProblem`, `ccTestIndex`, `batchTestResults`) and the Input/Expected boxes describe
the **focused tab** (`getPreferredTabId()`: the right pane's tab when it has focus). `setActive()`
and `focusEditorPane()` save them to `tab.testState` / `App.ioByTab` and load the next tab's.
Build & Run, Run All Tests and auto-save capture their tab when they start, so switching tabs
meanwhile cannot mix two files.

## 10. Where to change what

| To change... | Go to |
|---|---|
| Compile / run | `app/services/compiler/executor.js`, `app/ipc/compiler-handlers.js` |
| Compiler detection | `app/services/compiler/toolchain/detector.js`, `app/shared/platform.js` |
| Debugger | `app/services/debugger/`, `app/ipc/debug-handlers.js`, `src/features/debugger/debugger-ui.js` |
| IntelliSense | `app/services/syntax/clangd-service.js`, `src/features/suggestions/cpp-suggestions.js` |
| An IPC channel | `app/shared/constants.js` → `app/ipc/*-handlers.js` → `preload.js` |
| Window, splash | `app/windows/` |
| Competitive Companion / judging | `app/services/competitive/`, `app/ipc/competitive-handlers.js`, `app/shared/judge.js` |
| Submit to OJ / Sameko browser extension | `extension/` (contract: `extension/PROTOCOL.md`), `app/services/competitive/extension-bridge.js`, `src/renderer/app/oj-submit.js`; C/C++ headers pasted into one file before a submit: `app/services/competitive/source-bundler.js` (called from the `oj-submit` handler in `app/ipc/competitive-handlers.js`) |
| Formatting | `app/services/formatter/`, `app/ipc/format-handlers.js` |
| Global UI state and init | `src/renderer/app/core.js` |
| Tabs, settings, shortcuts, tests | the matching file in `src/renderer/app/` (see §9) |
| Panel placement, presets, docking | `src/renderer/ui/dock-model.js` (data), `src/renderer/app/panel-layout.js` (`Dock`), `panel-drag.js`, `src/renderer/ui/layout-picker.js`; §8 "Panels" |
| Explorer, terminal, debugger UI, checkpoints, completion | the loaded file under `src/features/` (see §4) |
| Interactive terminal (real shell tabs) | `src/features/terminal/shell-terminal.js` + `src/styles/components/shell-terminal.css`, main side `app/services/terminal/`, `app/ipc/terminal-handlers.js`, `IPC.PTY` in `app/shared/constants.js` |
| Theme colors / tokens / CSS | `theme-manager-builtins.js` (colors), `theme-manager.js` (logic) / `theme-tokens.js` / `src/styles/themes/*.css` |
| Community themes, sharing a theme | `app/shared/theme-package.js` (what a theme may hold), `app/services/theme-store.js`, `src/renderer/ui/theme-store.js` and `theme-share.js`, `theme-server/api.mjs` and `docs/theme-review.html` (taking in, listing, taking down); `docs/assets/js/theme-window.js` and `docs/assets/css/theme-window.css` draw the card picture of `theme-marketplace.js` there: change both together |
| Limits, flags, ports | `app/shared/constants.js` |

## 11. Browser extension — `extension/`

"Sameko Dev C++ Companion", Manifest V3, plain JS, no build step (load unpacked from the folder).
It submits the focused tab's code to an online judge inside the user's own logged-in browser tab,
reports the verdict back, and sends problems / sample tests to the app. The contract with the app
is `extension/PROTOCOL.md`; change it in the same commit as the code on either side.

```
renderer oj-submit.js ─IPC─► main extension-bridge.js ◄─HTTP 127.0.0.1:27121 /sameko/v1/*─► background/bridge.js
                                                                                              background/jobs.js ─► content/main.js ─► adapters/<id>.js
```

| File | Contents |
|---|---|
| `manifest.json` | One `content_scripts` entry per adapter, so a page loads only its own. Hosts of every supported judge appear twice: `host_permissions` and the entry's `matches`. The worker loads adapters from the content-script lists. `web_accessible_resources`: the Nunito fonts and the icon of the card a judge page shows, for judge hosts only. |
| `shared/adapters.js` | `SamekoAdapters` registry (`register`, `get`, `byUrl`, `classifyUrl`, `list`) and pure helpers: `pickLanguage`, `normalizeVerdict`, `isPendingVerdict`, `parseTimeMs`, `parseMemoryKb`. Loaded by the worker and by pages. |
| `adapters/<id>.js` | One judge each (`codeforces`, `atcoder`, `cses`, `dmoj` = VNOJ + LQDOJ + dmoj.ca + HNOJ + LTOJ + 28tech, `qoj`). Pure `classify` / `submitUrl`; DOM `parseProblem`, `isLoggedIn`, `fillAndSubmit`, `readVerdict`, optional `readSubmitError`. No DOM access at load time. |
| `background/bridge.js` | `hello` / long poll (`POST …/poll`) / `events` client, pairing loop, reconnect and the 30 s alarm, cached theme snapshot, connection state (`disconnected`, `unpaired`, `denied`, `connected`). |
| `background/jobs.js` | Submit job per tab (`fill` → `watch`, stored in `chrome.storage.session`), tab reuse, timeouts, `fetchProblem`, auto-send, MAIN-world `setEditorText`. |
| `background/service-worker.js` | Wires bridge + jobs to `chrome.*` events. |
| `content/main.js`, `content/page-world.js` | On judge pages: asks the worker `whoami`, runs the adapter stage with the `h` helpers, watches the verdict. `page-world.js` sets Ace / CodeMirror / Monaco text in the page's own world. |
| `popup/`, `welcome/`, `_locales/` | Popup (state, send button, foldable recent submissions with the judge's name, foldable settings with a language picker) and first-install page, coloured from the app's theme snapshot; en / vi / zh_CN. |
| `shared/i18n.js` | `SamekoI18n`: texts in the language picked in the popup (`chrome.storage.local` `uiLanguage`), loaded from `_locales/<lang>/messages.json`; "auto" and missing keys fall back to `chrome.i18n`. |
| `test/run.js` | Node suite with a fake `chrome` (`fake-chrome.js`) and a stub app (`stub-app.js`); in `npm test` as `extension`. |
| `test/adapter-fixtures.js` | Runs `test/adapters/<id>.cases.js` against saved judge HTML in `test/fixtures/<id>/` (Electron DOM); in `npm test` as `extension adapters`. |
| `scripts/pack-extension.js` (repo root) | Store zips for Chrome/Edge and Firefox; `firefoxManifest()` turns the Chrome manifest into Firefox's (event page with `background.scripts`, gecko id). `--firefox-dir` writes the Firefox build unpacked. |
| `test/mock-oj/`, `test/make-dev.js`, `test/e2e.js`, `test/e2e-firefox.js` | A local fake judge with a complete adapter (the worked example), a dev copy of the extension that includes it (`extension/.dev/`), and a real-browser end-to-end run (`node extension/test/e2e.js`, not in `npm test`). |

Messages inside the extension — content → worker: `whoami`, `pageInfo` (answered `{ askFetch: true }`
when auto-fetch is off: the page asks in its corner), `fetchAnswer`, `filled`, `submitted`,
`verdict`, `failed`, `setEditorText`; worker → content: `getProblem`; popup → worker:
`popup:getState`, `popup:sendProblem`, `popup:retry`, `popup:setSetting`, `popup:clearRecent`; content/popup → worker: `i18n` (a text in the language picked in the popup).

**Adding a judge:** copy `test/mock-oj/adapter.js` to `adapters/<id>.js`, add its hosts to both
lists in `manifest.json`, save real page HTML under `test/fixtures/<id>/`, write
`test/adapters/<id>.cases.js`. Nothing in the app changes: the extension tells the app which hosts
it supports in `hello`.

**Releases:** the extension ships through the browser stores only. Never publish a GitHub Release
for it: the app's auto-update and the winget workflow both read this repository's releases.
