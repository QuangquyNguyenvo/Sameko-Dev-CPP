# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [1.6.3] - 2026-12-30

Themes made by everyone, a stopwatch and timer beside Run, your hours in the IDE, and a faster start.

### Added

- **Community themes** in the Theme Marketplace: put on a theme somebody else made with one press, and undo it with another. Search by name, dark or light, and tags. **Share** sends your own theme straight from the app, without an account; its background can be a picture, a GIF or a short video. It is there for everyone right away. **Edit** on your own card changes it later, its name too, and whoever has it is offered the update. You can also remove it again, and unsuitable themes are taken down, which Community tells whoever shared or has them.
- **A whole theme in one file**: Share › **Save as a file** packs your theme with its background, and Import File opens it on another computer. Themes from a file or from Community are checked first; one that would load anything from the internet is refused.
- **Tags on your own themes**: up to three on each card, and Search, dark or light and tags narrow **My themes** too.
- **HOURS**, a new tab in the bottom panel (#112, by @Pelmeni6): how long you have spent in the IDE. It shows today's time on a digital clock against your usual day, a chart of today's 24 hours, and a map of the days with your streak and totals. Time while the computer is asleep is not counted.
- **Stopwatch and Timer beside Run** (#118, #120, by @hareeshmacha): one clock button with two tabs. The stopwatch counts up, pauses and resets, and each problem keeps its own time, also after a restart; it replaces the one in the tests panel. The timer starts the explorer's countdown with 15, 30 or 45 minutes, 1 hour or your own length.
- **Settings › Editor › Line Height** (#117, requested by @Onlyanadvisor): a slider from 1× to 2.5× the font size, so the spacing follows when you zoom. Left alone, lines look as before.
- **Editor opacity in Theme Customizer** (#111, requested by @yxm114514): Backgrounds › Editor background can make the code area see-through. The picture's own slider is now called **Image opacity**.

### Changed

- **Faster start, less memory**: on our Windows test PC the window appears about 20% sooner (1.05 → 0.84 s the first time, 0.88 → 0.66 s after that). With a video background the app takes about 20% less memory (431 → 345 MB); how much depends on your graphics card.
- **A tidier Theme Marketplace**: it opens on **Community**, your own and the built-in themes are under **My themes**, and Import and Create New are there too.
- **More of the app speaks Vietnamese and Chinese**, among it the debugger's step history and breakpoints, the explorer's problem status and the messages of Format Code.

### Fixed

- **Theme Customizer**: a picked color keeps its transparency, Revert puts back exactly what was there, Undo and Redo also cover typed JSON, and the search finds a row by its name in your language. Right-click menus, the find box and hovers over the code follow the theme.
- **Input, Output and Expected**: a verdict belongs to the test that was run, also when you pick, delete or edit tests meanwhile, and only the lines that are really wrong are red. Tests of an untitled, closed or deleted file come back with it. View All shows the start of a very long output instead of nothing.
- **Stress test and interactive problems**: a slow interactor is no longer the time limit of your solution, a crash in the middle is a runtime error rather than a wrong answer, and Stop reaches every program.
- **Nothing keeps running behind your back**: ending a program or a compiler also ends what it started, closing the app ends every program, and half-built files left by a crash are cleaned up.
- **Files changed by another program** are still noticed after that program deleted them and wrote them again (a git checkout, a generator).
- **Contests**: a `.sameko` file that cannot be read is left alone instead of replaced, the time and verdicts survive a refresh and closing the app, and a verdict only goes to a problem of the open contest.
- **Format Code only moves white space**: it no longer adds braces, and raw strings stay as they are.
- **Add Missing Prototypes** and **submitting as one file** understand `#if` branches, comments, raw strings and Windows line endings.
- **Rename Symbol**: Enter renames and Escape cancels again, and a function shared through a header is no longer renamed in one file only.
- **The terminal shows everything** a program printed while its panel was hidden.
- **Settings**: the Checkpoints options are saved and used, and **Check for Updates** says what it found.
- **Quick Fix always opens**: when new errors appeared just as you pressed it, its menu sometimes never came.
- **The errors in the status bar** are those of the tab in front, also right after you switch.
- **Zooming the code with a touchpad** (#119, reported by @Peter007s): a pinch jumped through the font sizes and kept going for seconds after it ended. The size now follows how far you pinch, and the editor is laid out once per frame. The terminal and the input and output panels zoom the same way.
- **New contest problems start from your own template** (#115, reported by @Peter007s): files made with a contest, or with the "+" in its header, used a fixed built-in template.
- **Sameko Companion 0.2.2 reads Codeforces in Russian** (#113, reported by @Peter007s, limits fixed by @NaavyaV): "3 секунды" and "256 мегабайт" came in as 3 ms and 256 KB, and a verdict such as "Полное решение" was not recognized.

## [1.6.2] - 2026-12-23

A real terminal, pictures of your variables in the debugger, a contest clock, and a tidier explorer and Settings.

### Added

- **A real terminal** in the TERMINAL panel (#103, by @wudream813). The panel now has tabs: **OUTPUT** keeps the program's output and its stdin box exactly as before, and the **+** button (or ``Ctrl+Shift+` ``) opens as many real, PTY-backed shell tabs as you need. Commands run in a genuine pseudoterminal, so the shell gets line editing, Tab completion, ANSI colours and `Ctrl+C` like a normal console. `Ctrl`+letter keys belong to the shell there (`Ctrl+D`, `Ctrl+P`, `Ctrl+K`…), `Ctrl+C` and right-click copy a selection, `Ctrl+V` and right-click paste, each line run once, and a long paste arrives whole. A command that floods its output waits until it is drawn, so the app stays quick. On macOS the shell starts as a login shell, so tools installed with Homebrew are found. A tab's × closes it, the clear button clears whichever page is on screen, and the shells follow the active theme.
- **Settings › Execution › Shell Path / Terminal Working Directory / Terminal Font Size** (#103, by @wudream813): choose the shell (PowerShell, cmd, bash, zsh…), where a new terminal starts (the file's folder, the open folder, or home), and the font size of the shell tabs. The PTY comes from `@lydell/node-pty` 1.1.0, whose prebuilt binaries cover Windows (ConPTY), Linux and macOS, so nothing has to be compiled and the app keeps `npmRebuild: false`.
- **Pictures of variables in the debugger**: the new button on a container in Variables or Watch draws it as a graph (`vector<vector<int>> adj`), a tree (`parent[]`) or a coloured table (`dp[i][j]`), redrawn at every step with what changed marked. The app picks the kind of picture and you can switch it; type `dist` in the box beside it to see those values next to the nodes. Every container has its own shape: a stack is a cup with its `top`, a queue a pipe with `front` and `back`, a priority_queue is in the order it comes out, maps are key and value, and vectors show the index under each value. Each kind has its own colour from your theme; click the type name on a picture to choose another. The arrows in a picture's corner enlarge it over the window, for a large graph or tree. Back shows the pictures as they were. Pointers are followed too: a linked list is drawn as boxes and arrows with `head`, `cur` and `prev` under the nodes they stand on, and binary trees and tries as trees; doubly linked and circular lists and smart pointers work the same (Windows and Linux). Large arrays show their first 100 × 100 cells, so stepping stays quick.
- **Timer and contest clock**: the clock button at the top of the explorer starts a countdown, with or without a contest open: drag the end of the ring to set how long it lasts, also for a contest that already began. It stays in the status bar, where a click shows it large with a ring that empties, goes on after a restart, warns at 15 and 5 minutes (turning yellow, then red), and notes when each problem was solved.
- **A cleaner explorer**: larger, bolder names; problem names and contest names are no longer cut short by labels (a failed verdict is a short code: WA, TLE, RE); collections look like folders; FILES stays folded while it only repeats a contest's problems.
- **UPSOLVE** in the explorer: when the clock ends, the problems you did not solve are listed there, across all contests. One leaves the list when the judge accepts it, when you mark it Accepted, or with ✕; right-click a problem to add it yourself.
- **Binary view in the debugger**: double-click a number in Watch or Variables to cycle decimal, hex (`0x5`) and binary (`0b101`) — handy for bitmasks. The row keeps that form as you step.
- **More compile-error explanations**: the hint under a failed build now also covers a missing header (including `bits/stdc++.h` on non-GCC compilers), array subscripts on non-arrays, too many or too few arguments, non-constant array sizes, unknown type names, operators used with the wrong types, `.` on a non-class value, and stray copy-pasted characters.

### Changed

- **Delete in the explorer goes to the Recycle Bin** (the Trash on macOS and Linux) (#109, by @hareeshmacha): files, folders, contest folders, problems and a collection's folder can be restored; they used to be erased for good. When the bin refuses one, as on a network drive, the app asks before deleting it permanently.
- **Settings › Discord follows your theme**: the preview card uses the theme's colours, and what is shared and never shared are two clear cards.
- **Settings › Backup has a moving picture**: your settings go into one file and out to another computer, which turns into the same IDE, drawn in the theme you use. Reduce Motion keeps it still.
- **Settings is easier to read**: settings are grouped by topic (Text, Suggestions, Cursor, Terminal…) in rows of one height, and all ten pages fit in the list on the left. A page opens at its top, and the search also finds the languages under Other Languages.
- **The debugger is easier to start with**: F5 without a breakpoint now stops at the first line instead of running to the end, and **Start Debugging Here** in the editor's right-click menu stops at the line you clicked. Values are written at the end of the line of code: what the line that just ran changed (`sum: 3 → 7`) and what the next one uses. **Next line** is a large button with its name, the less used ones are behind **⋯**, and a bubble points at **Next line** until you have used it once. Variables are listed once they have a value, not with whatever was in memory. A program that reads input while the Input box is empty is pointed out, with a button to fill it in. The guide that covered the editor on the first run is gone.
- **Shorter container values in the debugger**: `std::vector of length 6, capacity 6` now reads `vector (6)`, so a variable takes one line, and sizes are drawn quieter than real values.
- **Libraries**: Electron 45.8.2, Monaco 0.58, DOMPurify 3.5.1, marked 18.4.2, electron-updater 6.8.11; electron-builder 26.18 for packaging.

### Fixed

- **Vietnamese and other non-English text in the debugger**: strings such as `"Đường"` were garbled on Windows.
- **Stepping past the end of `main` finishes the program**: it used to stop once more inside Windows' start-up code (`__tmainCRTStartup`), with no line to show.
- **Watch** keeps room for its values in a small window; the pictures used to cover them.
- **The debugger on macOS** writes container sizes as `vector (6)` instead of `size=6`, shows `a[i]` at the end of the line, the top of a long stack and the order of a priority_queue, and no longer skips a line when you step while values are still being read. Large tables are read about 15 times faster, and stepping past the end of `main` finishes the program.
- **The debugger on Linux** starts at the first statement of `main`, as on Windows, instead of on the line `int main() {`, and stepping past the end no longer opens the C library's own code.
- **A program that floods its output no longer freezes the app** (#105, reported by @yxm114514): pressing Stop after a `while (true)` loop that printed millions of lines held the window for seconds while the Output card laid the text out. It now lays out only what is near the screen, and the scrollbar stays put while you scroll.
- **Program output reaches the terminal as soon as it is printed**: output used to wait for a 30 ms timer, which fires every ~47 ms on Windows, so a game redrawing at 60 frames a second showed about 21 and every reply to typed input came ~35 ms late. It now goes out at once, and the terminal takes it as fast as it can draw it, instead of at a fixed 1 MB/s. A program that prints a few MB no longer waits for the terminal for seconds, so its Time is its own again: 4.4 MB went from 4.7 s to 0.4 s.
- **Ctrl+C on the Output page**: it copies the text selected in the output, and with nothing selected it stops the running program, as in a console. It used to stop the program only while the input box had the focus. Shell tabs work the same way.
- **Enter after a finished `#include` line starts a new line**: once clangd was warm, typing `#include <bits/stdc++.h>` and pressing Enter could leave the cursor on the same line, because clangd's late suggestion `stdc++.h>` matched what was typed and Enter took it. Enter now takes a suggestion only when it changes the text.
- **Google format style indents `case` labels** (#104, reported by @JuggyBob): Format Document now puts `case` one level inside `switch`, as Google's C++ style guide does. They used to stay flush with `switch`.
- **GNU and Linux format styles follow their real standards**: GNU indents by 2 spaces, as the GNU coding standards do, instead of 4, which pushed code inside `if` and `while` 8 columns in. Linux indents with tabs, as the Linux kernel style does, instead of 4 spaces.
- **The Windows terminal prefers PowerShell 7** (#107, by @Pelmeni6): when both are installed, a new shell tab starts `pwsh.exe` instead of Windows PowerShell 5.1. Windows PowerShell and `cmd` stay as fallbacks.
- **The file menu in a contest folder works again** (#108, reported by @Pelmeni6): right-clicking a problem file opened a menu whose items did nothing and which could not be closed without restarting the app. Its items work again, and Esc now closes it and the other explorer menus.
- **Explorer menus and dialogs behave like the rest of the app**: clicking Mark Status, Add to Collection or Change Color opens the submenu instead of closing the menu; submenus open to the left near the window's right edge instead of running off-screen; Esc closes the explorer's small dialogs (Add to collection, names, notes) wherever the focus is. Deleting a problem, an approach or a contest folder, replacing a file and clearing local history now ask in the app's own dialog instead of a system one, which could leave text boxes unable to take typing on Windows, and errors show as notifications.
- **The "+" in a contest's header adds the next problem**: it suggests the ID after the last one (E → F, Z → AA, A1 → A2), creates that file and opens it. It used to open New Contest Category and make a contest folder inside the contest.
- **Long file names in the explorer show in full on hover** when the row cuts them short.
- **More of the app speaks Vietnamese and Chinese**: about 70 texts were still English in the explorer's menus, its contest and collection dialogs, problem results and Competitive Companion messages.
- **A collection whose folder could not be deleted stays in the list** and the failure is shown; it used to disappear while its folder was still on disk.
- **Rename on an approach works**: it used the browser's `prompt()`, which Electron does not have, so the new name was never asked for.

### Security

- **Electron 45.8.2** (was 44.9.3): a newer Chromium 156 with its security fixes, and Node.js 24.24.0, which carries the December 2026 Node.js security release (17 CVEs, 4 high).
- **DOMPurify 3.5.1**, also the copy inside Monaco (3.4.17 let template expressions through `SAFE_FOR_TEMPLATES`).
- **An update that fails a check is no longer installed**: the updater treated a signature error as a finished download.
- **The updater's semver** is 7.8.6 (a crafted version range could hang it) and **Discord Rich Presence's ws** is 7.5.16 (a flood of pings could exhaust memory).

## [1.6.1] - 2026-12-08

Code gets its theme's colours again, a flat Plain Dark theme, a Reduce Motion switch and fixes to word wrap, Settings and Competitive Companion imports.

### Added

- **Plain Dark theme** (#99): flat grey panels, one blue accent and quiet code colours, with no background picture or video.
- **Settings › Appearance › Reduce Motion** (#99): turns off every animation and transition, the background video and the cursor animations, as the reduce motion setting of Windows or macOS already did.

### Fixed

- **Code in the editor lost its theme colours in 1.6.0** (#98, #100): with every theme, built-in or your own, the editor drew code in its default blue, orange and green, while the Syntax tab and its preview showed the theme's colours. Themes store these colours without a `#`, and 1.6.0 dropped them.
- **Syntax colour fields in the Theme Customizer**: typing a hex code after the `#` shown in front (`ff79c6`) was refused, a short code (`f80`) showed a black swatch, and a colour name or `rgb()` was taken and then failed when the theme was saved. Each field now takes 3, 4, 6 or 8 hex digits, with or without `#`.
- **Word wrap broke lines a word or two past the edge of the editor.** The editor measured its font before JetBrains Mono had loaded (7.7 px instead of 8.4 px a character at 14 px), so it fitted about 9% too many characters on a line. It measures again once the font arrives, as VS Code does.
- **Hex numbers** such as `0x3f3f3f3f` use the theme's Number colour instead of Monaco's own green or blue.
- **`;` `,` `<` `>`** use the theme's text colour instead of Monaco's grey or black.
- **The Variable colour** now colours names in the editor; before, the row changed nothing. Kawaii Dark and Pixel Night keep their look.
- **The Bracket colour** sets the outermost bracket level when brackets are coloured by depth (before, it only applied in performance mode), and a theme's bracket-pair colours may be written without `#`.
- **The Customizer preview** colours code as the editor does: `int`, `std`, `;`, `cin`/`cout`, nested brackets, `\n` and the theme's italic types.
- **Theme cards** in Settings and the marketplace colour code as the editor does too, including colours written with `#`, as imported theme files often do.
- **Saving Settings cut a font size zoomed with Ctrl+wheel**: the Font Size sliders went from 10 to 24 px while Ctrl+wheel zooms the editor from 8 to 40 px (panels to 30), so a zoomed size went back to the slider's end. The sliders now cover the whole range.
- **Interface Scale set with Ctrl+= / Ctrl+- / Ctrl+0 while Settings was open** was undone by its Save, and Settings showed the old value.
- **Alt+Z in a text file** (`.txt`, `.md`) unwraps that file, or wraps it again; before, it changed nothing on screen, since these files always wrap, while the status bar said "Word wrap: off". A long line of test data can now be read unwrapped.
- **Settings › Reset** puts the interface back in the default language at once; before, it stayed in the language you had picked until a restart, while Settings showed the default.
- **A contest from Competitive Companion** made two or three "Fetched Problems" groups in the Explorer the first time, and its tabs could come out of order (B before A). Problems are now imported one at a time, in the order they arrive.
- **Closing another tab while a program runs** asked to stop that program, and stopped it; only closing the program's own tab asks now.
- **A file changed outside the app** (by git, another editor or an AI agent) went back to its old text at the next build when the Reload prompt was left unanswered: after 30 s the prompt closed and the build saved the tab's old text over the file. A file with no unsaved edits now takes the new text when the prompt closes by itself; one with unsaved edits keeps them, as before.
- **The test count** after turning tests off counts only the tests that are on: after **Turn off passed tests** it said 2/1, with 2 passed and 1 failed.
- **Problems** names an unsaved file's tab (`untitled.cpp:2`) instead of its temporary copy (`temp_code-tab_1796…_c6sl.cpp:2`).

## [1.6.0] - 2026-12-06

Make the window look and type like the IDE you know: layouts, panels you can move anywhere and keyboard profiles. Also a keyboard-friendly explorer, every test on one screen, QOJ.ac in the browser companion and the feature requests from #84 to #95.

### Added

- **Layouts.** Arrange the window like the IDE you know: VS Code, CLion, Code::Blocks, Dev-C++, a contest layout with tests beside the editor, or Sameko's own. Open them from the button at the right end of the status bar or **View → Layouts**, and save your own arrangements by name. Its second page, **Customize**, places each panel.
- **Move any panel.** Drag a panel by its title or tab to the left, right or bottom, stack it, put it in a new column, or make it a tab; a preview shows where it will land. Right-click a title to move it without dragging. Problems, Tests, Stress and the debugger can now be placed separately.
- **Window options.** The bottom panel can span the editor or the full width, file tabs can sit on the editor, and an icon bar can hold the panel buttons.
- **Keyboard profiles** in Settings → Keybindings: VS Code, Visual Studio, CLion, Code::Blocks, Dev-C++ and Vim, beside the shortcuts Sameko comes with. Changes are kept per profile, clashes are shown, and a shortcut can be removed with Backspace. A layout modelled on an IDE offers its shortcuts too, and Sameko's own layouts offer Sameko's.
- **Vim Mode**: the Vim profile lists Vim's commands, and more of them work: `gd`, `gr`, `K`, `]d`, `gcc`, `za`, `gt`, `Ctrl+W` for panes, `:e`, `:sp`, `:vs`, `:bn`, `:tabnew`, `:wa`, `:qa`, `:make`. `zz` / `zt` / `zb`, `H` / `M` / `L` and `cc` on the first line do what they should.
- **Toggle Breakpoint**, **Delete Line**, **Step Over**, **Step Into**, **Continue**, **Run All Tests** (Ctrl+Shift+F11, now changeable), **Next Test**, **Previous Test** and **Get Test Cases** can be given keys of their own.
- **Explorer**: follows files made, renamed or deleted outside the IDE and the file in the editor, and can be used with the keyboard (arrows, Home/End, letters, Enter, Space, F2).
- **Explorer, naming in place**: New File, New Folder and Rename are typed in the tree. A name without an extension is a C++ file, `graphs/bfs` also makes the folder, and a name that is taken says so. Folders can be renamed, and tabs, statuses and collections follow.
- **Explorer, folders**: the folder's name opens a menu with recent folders, the parent folder and Close Folder; with no folder open the recent ones are listed.
- **Explorer, moving**: drag files and folders onto a folder or the empty part; a copy pasted beside its original becomes "name copy".
- **Drag a file to split.** Drop a tab, a file of the explorer or a file from the system on an edge of the editor to split it left, right, up or down, on a pane to open it there, or on the far side of the other pane to swap; a preview shows the result. To go back to one editor, drop either tab in the middle, pull the divider over a pane, or press the button beside the tabs; the file you were in stays. The tab's right-click menu has Split Right and Split Down, the explorer's Open to the Side. Split direction and sizes come back with the session.
- **Hide All Panels** (Ctrl+Shift+F12) clears the window around the editor and brings the same panels back.
- **Alt+Z** turns word wrap on and off, as in VS Code; it is also in the command palette (#86).
- **Cursor** options in Settings → Editor: its shape (line, block, underline and thin variants), how it blinks (blink, smooth, phase, expand, solid) and smooth movement (#88).
- **Compact title bar** in Layouts → Customize → Title bar: a shorter title bar, so the code starts higher and more lines fit. Switching to another preset keeps it (#89).
- **After import** in the Companion options: keep your own input with no test selected (as before), or select test 1 right away (#93). With no test selected the counter reads `-/N` instead of `0/N`. `-` is your own input, one step back from test 1 with the arrows (they go round `-`, 1 … N), or a click on the counter; an empty Input box lets you type in the terminal.
- **View All tests** (#94, by @Saksham-Adhikari-NP): the button beside the test counter shows every test at once in the Input/Output panel, each a card with its input, expected output, result and buttons to run, delete or graph it. A box is as tall as its text, up to 8 lines.
- **Settings → Backup**: **Export Settings** saves your settings, keyboard profile, layouts, snippets, templates and custom themes to one file, and **Import Settings** loads it on another computer. Background pictures and videos come along if you say so. Window position and compiler paths stay with each computer, and an imported file names its extra compiler flags before anything changes. Only a file made with Export Settings is taken, not the settings of VS Code or another IDE.
- **Import VS Code snippets**: Settings → Snippets → Import from File(s) also takes a VS Code snippets file (`cpp.json`, `*.code-snippets`) and adds every snippet in it (#95).
- **Sameko Companion: QOJ.ac** problems can be fetched (#84) and submitted, with the verdict sent back to the app. Problems that need several files are submitted by hand.
- **Browser extension status**: the Get Test Cases button has a green dot while the Sameko Companion is connected, and the first connection after the app starts is announced in the corner.
- **Sameko Companion asks before fetching**: **Fetch problems** in its settings is Auto, Ask or Off. With Ask (the default), a problem page asks in its corner whether to fetch it, once per page. The settings are one line each, with the explanations as tooltips.

### Changed

- **Menus** list what fits the moment: Swap Editors with a split open, the step commands while debugging, Markdown Preview for a Markdown file. What needs an open file is dimmed without one. **View** switches panels with one row of icons, Settings moved to **File**, and shortcuts follow your keybindings.
- **Problem options** has a clearer layout and also holds the checker, which a narrow TESTS panel has no room for.
- Header menus open and close as one sheet instead of line by line, and with one open, pointing at another moves to it.
- With file tabs on the editor, the header is one title bar with **Go to File** in its centre, and the icon bar joins a column beside it that is one card of its height. The VS Code layout keeps only side panels in the icon bar, with the bottom panel's switch and Settings below.
- **Layouts closer to their IDEs.** Code::Blocks and Dev-C++ have their **toolbar** of icons, in the title bar where it fits (about 1280 px) and in a row below otherwise; in Code::Blocks the left column is as tall as the window. In VS Code the side bar keeps its width, and no tabs appear, when Debug takes it over. CLion shows the open folder in the header, and its bottom panel only the name of what is open. The toolbar and the folder name can be added to any layout. Also: VS Code has Find in Files on the icon bar, Run at the end of the file tabs, and the panel and layout buttons in the title bar; CLion has its menus behind a button, search as an icon and an icon bar on each side; Code::Blocks and Dev-C++ run from the toolbar, with the pictures known from there; Dev-C++ keeps a Debug tab beside the explorer.
- **Debugging guide** (the ? of the debugger): cards with the very icons of the buttons and the gutter, and the keys of your keyboard profile. The three-step card for the first time looks the same.
- A video wallpaper no longer makes menus, dividers and drags stutter on Windows.
- The Input/Output panel keeps its Output card when it is docked at the bottom.
- The bottom panel reopens as it was left instead of always starting folded.
- The explorer is denser and calmer: more files on screen, each with its language's letters, a soft mark on the open file that leaves its status readable, a dot on unsaved files, and buttons for a new file or folder on the folder under the pointer. Recent, Contest and Collections stay in sight at the bottom edge.
- A contest folder lists its other files below the problems, and the filter works there.
- **Pin to Top** in the explorer shows the file above the tree; it did nothing before.
- Right-click menus close with Escape, and one opened by a click no longer closes at once after an item of another was chosen.
- Explorer sorts names as people count (2.cpp before 10.cpp), and a refresh that finds nothing new leaves the list and its scrolling alone.
- Dragging a divider, opening a panel and switching its tabs are smoother, and panels slide into place.
- While debugging, F10 and F11 step even when Run or Compile & Run was given another key.
- With **IntelliSense** off, nothing pops up while typing, snippets included. A snippet still comes with its trigger and Tab, or with Ctrl+Space.

### Fixed

- **Competitive Companion port in use** (by @Saksham-Adhikari-NP): when another app, such as CPH in VS Code, holds port 27121, the Get Test Cases button shows a warning and its panel a **Retry** button. Problems used to stop arriving without a word.
- **Panels covered the editor's popups**: the right-click menu, the suggestions and Quick Fix of a line near the bottom or the edge of the editor went under the terminal and the other panels (reported by JuggyBob).
- Chinese interface: one word for each thing (预期输出, 单步跳过, 比赛, 低配模式 …), Chinese brackets and ellipses, and "Build & Run" no longer left in English in a debugger message.
- Chinese installer: "Install for all users" says 需要管理员权限 (needs administrator rights) instead of 管理员资格 (#97).
- **Other Languages** compiler paths (Settings → Compiler) were lost after a restart, at the first change of any setting.
- A custom theme with a see-through editor (an `rgba()` colour) lost its code colours and showed all code in one colour (#85).
- The template editor and the snippet editor follow **Intellisense** and **Snippets** in Settings; suggestions opened there with both off.
- **Stress Test: Stop** ends the programs that are running and starts none after it. The brute force and the solution used to follow a generator that was running.
- **Windows portable: samekodev:// links** stay with an installed copy; opening the portable build took them over.
- **Windows portable: custom backgrounds** are kept when the folder moves, and come along when a portable copy takes over the settings of %APPDATA%.
- A checker of a test kept on disk gets that test's input file; it got an empty one.
- An interactor or a solution that prints faster than the other side reads no longer fills the memory.
- A session that could not be written is written again at the next checkpoint.

### Performance

- **Scrolling the editor** (#87): on a computer that draws without the GPU (an old or blocked graphics driver, a virtual machine, Remote Desktop), a playing background video cut the scroll frame rate to a third; there the app offers once to show a still picture instead. Computers with a GPU, integrated ones included, are not asked. The cursor trail no longer works through every frame of a scroll.
- **Run All Tests** keeps large outputs on disk until their test is opened, limits the memory of a whole run, and compares expected files up to 64 MB.
- Switching tabs no longer asks clangd for completions with the whole file, and sends nothing when IntelliSense is off.
- The session checkpoint of an unchanged session costs almost nothing, also with many large tests.
- The explorer's filter reads a folder tree several times faster, and Find in Files stops a search that is no longer wanted.
- **Animated Background** off shows a still picture and loads no video, which takes about 100 MB less memory.
- **clangd** keeps the five C++ files used last open (and those with unsaved text): with 20 tabs it takes about 130 MB instead of 350.
- **Debugger**: with large containers a step takes about 0.1 s instead of over a second, and a session starts in less than half the time. The values recorded for **Back** are shorter when they are slow to read. Output of a program that prints much faster than it can be shown is cut in the middle, and one that has printed 256 MB is paused.
- **Graph Preview**: hovering, dragging and zooming a large graph no longer stutters.
- In Vietnamese and Chinese, text that the app adds is translated several times faster.
- Applying layouts again and again left a little behind each time.
- **Browser companion**: a judge's page loads only that judge's adapter, half the code or less.

### Development

- GSAP is gone (the Run button uses the browser's own animations), and so are unused styles, translations and functions.

## [1.5.2] - 2026-11-29

Graph Preview handles more inputs, the theme tools are easier to use, and the IDE does less work when editing and running tests.

### Added

- **Manual update notices for macOS and Windows portable.** The IDE announces each new version once, explains that these builds require manual updates, and links to the release notes and download.
- **Standalone Graph Preview** (#82). Open it from **View → Graph Preview** and paste graph input without creating a test. The TESTS and I/O panels also have Graph Preview buttons.
- **Adjacency matrix** (#83). Draw a square matrix as a directed or undirected graph. Both weighted values and compact binary rows such as `0101` are supported.
- **More Graph Preview inputs.** Read counted adjacency lists, including weighted neighbors. Use **Lines** to preview a range such as `3-8` from a larger input.
- **Edit graphs with the mouse.** Right-click nodes or edges to connect nodes, remove items, or edit weights where the input format allows. The `+` button adds a node to the draft input. Apply the draft to an existing test or add it as a new test.

### Changed

- **Graph input detection** handles more competitive programming tree formats, including cases with vertex data before the edges or queries after them. Several graphs with `n m q` headers can be framed using their query counts.
- **Theme Customizer** opens on Backgrounds with a larger live preview. Application and editor backgrounds have separate collapsible effects and a compact file picker. The preview shows the Welcome card while its opacity is being adjusted.
- **Theme backgrounds** support editor videos and apply the opacity and blur controls to the relevant surfaces, including the docked panels and terminal.
- **Theme Marketplace** separates custom and built-in themes, marks the active theme, and uses still thumbnails for bundled video backgrounds.

### Fixed

- **Copy program output** (#81). Ctrl+C copies selected text in the terminal and Output panel. It also copies an Output selection when the terminal input still has focus.
- **Homebrew GCC on macOS** (#58). Find GCC in custom Homebrew installations, including when the app is opened from Finder.
- **Input validation.** Improved how the IDE handles local media, debugger inputs, and requests from the browser companion.

### Performance

- **Graph dragging** groups pointer moves by animation frame and updates the dragged node and its connected edges.
- **Build & Run** sends one source snapshot for saving and compiling. It sends initial stdin as soon as the program starts and compares the complete output once when the run ends.
- **Run All Tests** skips a redundant warm-up when rerunning a recently warmed C/C++ build. Warm-up output stays out of IPC, debug hashes are computed on demand, and Python, JavaScript, and Java runs reuse recent runtime lookups.
- **C/C++ IntelliSense** warms up clangd when the first C/C++ tab is shown with IntelliSense or Live Check enabled and reuses cached GCC header paths across launches. Hover and autocomplete reuse acknowledged source revisions, and newer completion requests supersede older ones.

### Development

- **Focused tests and UI previews.** Select suites by name, number, or range. The test runner prepares Monaco only for GUI suites. Preview commands can open Theme Customizer and Graph Preview or capture screenshots on a temporary profile.
- **Compiler folders** group toolchain discovery, build support, and run helpers. macOS CI verifies compiler detection with a custom Homebrew prefix.
- **Release scanning** can add VirusTotal scan links for downloadable assets to the release notes. README artwork scales with the page width.

## [1.5.1] - 2026-11-25

A hotfix for 1.5.0: Format on Windows 10, GCC on macOS, and smoother panel resizing.

### Added

- **Add Function Prototypes** (#78): right-click in a C/C++ file, or use the Command Palette, to declare every function defined below `main` above it, types only (`float loadArray(float[], int);`). The "was not declared in this scope" error offers it as a Quick Fix. Running it twice adds nothing; templates, default arguments and `auto` functions are skipped and named.

### Fixed

- **Format failed on some Windows 10 PCs** with `AStyle exited with code 3221225595` (#79). The bundled AStyle was a 32-bit build that needed the Visual C++ runtime; it is now a 64-bit build that needs no extra DLLs.
- **macOS kept compiling with Apple Clang** after `brew install gcc`, so `<bits/stdc++.h>` was not found (#58). Closing the window does not quit a Mac app, and the compiler was only looked for at launch. Homebrew GCC is now picked up on the next build, without a restart, and the error says to install it when it is missing.
- **Dragging panel dividers was laggy** (#80), most of all with a long terminal output: the explorer slid behind the pointer, and the terminal reflowed its whole output on every frame. The terminal now refits once, when the divider is released.

## [1.5.0] - 2026-11-24

A macOS beta, judge-style testing, stress tests and checkers, submitting to online judges from the app, a debugger that watches arrays and values, tools on each test row, clangd navigation, seven more languages, and smaller, faster updates.

### Added

**macOS (beta)**

- **macOS on Apple Silicon** (#58): a DMG and a zip for M1 and later. It uses GCC from Homebrew, LLDB for debugging and clangd for code suggestions. Install steps are in the README.
- **Mac-style app**: native window buttons, ⌘ shortcuts and labels, and C/C++ files can be opened from Finder.
- **Debugger on Mac**: LLDB names crashes (a stack overflow too), lists threads, and changes a value while paused, as on Windows and Linux.
- The app is not signed with an Apple Developer account, so the first launch must be allowed once, and updates are downloaded by hand.

**Online judges**

- **Submit to Online Judge** (Ctrl+Alt+S) through the new **Sameko Companion** browser extension: Codeforces, AtCoder, CSES and DMOJ-based judges (VNOI, LQDOJ). It submits from your logged-in browser and shows the verdict in the app. The extension is not on the browser stores yet, so Submit and the extension section appear only after one has connected.
- **More judges in the extension**: HNOJ (hnoj.edu.vn), LTOJ (laptrinhonline.club) and 28tech (oj.28tech.com.vn).
- **Sameko Companion for Firefox** (128+), next to Chrome and Edge.
- **One-file submit**: quoted includes of your own headers (`#include "lib/dsu.hpp"`) are pasted into the submitted file, since a judge takes one file. Other includes are sent as written.
- **Open the app from the browser**: the extension's Open button starts Sameko Dev C++ through a `samekodev://` link (it only opens the app; the uninstaller removes the link).

**Testing**

- **Problems judged through files**: a solution that reads `BAI.INP` and writes `BAI.OUT` is judged as written. The names are read from `freopen` or `fstream` in your code, including `#define NAME`, or set in Problem options.
- **Manage tests**: turn single tests on or off, hide passed tests, use a program's output as the expected output, import a whole folder of tests (large files stay on disk), and save tests to a folder.
- **Problem options**: time and memory limit per problem, input and output files, interactor.
- **Interactor**: a testlib interactor plays against your solution and gives the verdict, in Run All Tests and on a single test.
- **Stopwatch** for each problem, and a **head comment** (name, link, limits, date) for files made from an online judge.
- **Stress test** (STRESS tab): runs a generator, a brute force and your solution on seeded tests until the first wrong answer; the failing test can be added to your tests.
- **Checkers**: judge a problem's tests with a testlib checker, or compare ignoring case. `testlib.h` ships with the app.
- **Memory limit** for tests (default 256 MB; Competitive Companion problems bring their own), reported as MLE.
- **Large Stack** (256 MB, on by default): deep recursion no longer overflows, as on judges.
- **Interactive problems by hand**: you answer the program's queries in the terminal. Your replies have their own colour, and the run ends with `Queries: N | Your replies: M`.
- **Flush warning**: a C/C++ solution that prints `?` queries but never flushes is warned when it starts. It works locally, but a judge gives Idleness limit exceeded.

**Tools on a test row**

- **Debug a test**: start the debugger from a test row with that test's input on stdin.
- **Re-run with checks**: build and run a failed test with STL checks and supported sanitizers, then inspect the diagnostics.
- **Test input graph**: draw a test's input as a graph (edge list, `n m` header, parent array, several test cases), drag nodes, zoom, and see which lines could not be read.
- **Profile a test**: run the selected input through a profiling build and show the top 15 functions from gprof.

**Debugger**

- **Watchpoints**: pause when a watched expression changes and see its old and new values.
- **Array and vector watch view**: inspect the first 200 numeric elements and see which indices changed since the last stop.
- **Change a value while paused**: Alt+click a variable's value in the debugger.
- **Crashes are shown in the debugger**: it stops at your line with the error's name and a hint, instead of a bare "Paused". A stack overflow no longer freezes the panel.
- **Threads panel**: a program with several threads lists them; click one to see its stack and variables.
- **std::map shows `[key] = value`** instead of keys and values as separate items, and std::string is one value.

**Editor**

- **Go to Definition and Find All References**: F12 and Shift+F12 use clangd to navigate C/C++ symbols across files.
- **Clangd Quick Fix**: Ctrl+. and the editor lightbulb apply suggested edits with undo support.
- **Find in Files**: Ctrl+Shift+F searches the Explorer folder with case and regex options and opens matching lines.
- **Rename Symbol** (F2), **parameter hints** while typing a call, and **Go to Symbol** (Ctrl+Shift+O), all from clangd.
- **Go to File** (Ctrl+P): open a tab or a file of the Explorer folder by typing part of its name; `name:12` goes to line 12.
- **More shortcuts**: Open Folder (Ctrl+K Ctrl+O), Command Palette (Ctrl+Shift+P), Reopen Closed Tab (Ctrl+Shift+T), Close All Tabs (Ctrl+K Ctrl+W), Ctrl+B for the sidebar and Ctrl+` for the terminal.
- **Compile error explanations**: the first GCC build error gets a short hint in English, Vietnamese or Chinese when it matches a common case.
- **Full-width punctuation fix**: Quick Fix can replace full-width punctuation on C/C++ error lines with ASCII.
- **Snippets per language**: the editor suggests only the snippets of the file's language.

**Languages and app**

- **Other languages** (#66, asked for by @hulgv): build and run Python, Java, Kotlin, Rust, Go, Pascal and JavaScript with the compiler already on your machine. Tests, stress tests and the external console work for them; IntelliSense and the debugger stay C/C++.
- **Templates for the other languages**, and a choice of what New File creates.
- **View › Reset Layout**.
- **Portable zip** keeps its data in `data\` next to the exe (#76, requested by @wudream813).

### Changed

- **Run All Tests judges like an online judge**: tests are built with -O2 into their own program, output is compared word by word with real numbers within 1e-6, and the time limit counts from the program's start.
- **Faster judging of large outputs**: Run All Tests compares in place and stops at the first difference (20 MB output: 1.1 s / 460 MB before, 0.3 s / 44 MB now). The diff view no longer copies or draws the whole output.
- **TESTS panel redesigned**: verdict, details, time and memory on each row, and a verdict bar.
- **Crashes are named** (stack overflow, access violation, division by zero…) instead of a bare exit code.
- **A test without an expected output** is RAN, not AC.
- **Updates download only what changed**, keep GCC when it did not change, and show a progress window. The first update from 1.4.1 still downloads the whole installer, since 1.4.1 cannot fetch only the changes.
- **Lighter on memory and disk**: clangd uses about half the memory (127 MB to 62 MB on a typical file), precompiled headers keep 3 variants and drop those unused for 14 days, and the app is about 75 MB smaller on disk.
- **Debugger help** is shorter, grouped by what you are doing, and readable on every theme.
- **Rounded Chinese font** (#73, suggested by @Onlyanadvisor): the Simplified Chinese interface uses WenYuan Rounded SC (SIL OFL 1.1), cut to the interface's characters (about 240 KB).

### Fixed

- **IntelliSense no longer fills the disk**: clangd kept a 13 MB preamble-*.pch file in TEMP for each C++ file opened, and they were never deleted (several GB after a few months). It now keeps them in memory.
- **Typing `else {` and pressing Enter** now opens an indented block. The suggestion list stayed open after the `{`, so Enter inserted clangd's `else` snippet without indentation, and Tab then turned it into `else if (condition)`. Reported by @JuggyBob.
- **Antivirus or Windows blocking a program**: the message says so and names the folder to exclude.
- **Run keeps working** after an antivirus deletes the app's run helper.
- **Output card verdict**: a program that prints the right answer but then crashes is RE, not AC, and the verdict follows the compare mode (Words, Ignore case) as TESTS does.
- **End of input**: Ctrl+D in the terminal (or Ctrl+Z in an empty box) sends EOF, so `while (cin >> x)` can finish. A program still running 2 s after the Input box was sent gets a hint that it may be waiting for more input.
- **Stress test** rechecks every test that looked like TLE in a parallel round, not only the first, so a real TLE is no longer reported as "All tests passed". It keeps its Tests/Max values, and stopping before any test ran is no longer shown as passed.
- **A file changed in another editor** is no longer overwritten by Build or Run Tests while its Reload prompt is unanswered.
- **Build and Debug wait** while tests or a stress test are running.
- **Adding a test with +** keeps the text you typed.
- **Samples under a "Ví dụ" heading** are now read from VNOJ-style problem pages.
- **Submitting twice** with a double click no longer sends two submissions; the problem link is remembered after a restart.
- **A submission whose browser was closed** ends with a message instead of showing "Judging" forever.
- **Competitive Companion** accepts problems only from browser extensions, not from web pages.
- **Python started through `py`** is timed and limited correctly; **Java** is no longer given MLE below the limit.
- **Restore session prompt** is translated (#74, reported by @Onlyanadvisor).
- **Linux memory limit**: a program that ends quickly is measured exactly, so going over the limit is always MLE.
- **Stop on Linux** also ends the processes the program started.
- **Linux without g++**: the app shows the command to install it instead of pointing to MinGW.
- **Linux and macOS prompts** printed before reading input now appear right away, without a flush.
- **Programs that print a lot are judged at full speed**: Run All Tests and stress tests no longer build with realtime output, which made a million lines of `printf` take 12 s instead of 0.4 s and could give a false TLE.
- **Debugger**: watching a `std::vector` before it is constructed no longer freezes the session.
- **IntelliSense safety**: clangd may run only the compiler the app detected, never a program named by a project's `compile_commands.json`.
- **Undocking a panel** keeps the view you were on, and menu shortcuts no longer overlap their labels.
- **Minimap switch** is greyed out while Performance Mode turns the minimap off.
- **Docking panels**: dragging Input/Output and the bottom panel around no longer leaves the wrong view showing.
- **Narrow panels**: the TESTS header (Run All, Submit and the verdict) and the Input card's test switcher no longer overlap or get cut off when the debugger or the I/O column leaves them little room; labels shorten to icons instead.
- **Linux**: the AppImage registers `samekodev://` links, Ptyxis, GNOME Console, foot and Ghostty work as the external terminal, C/C++ files can be opened with Sameko, and a blocked program no longer blames Windows.

## [1.4.1] - 2026-11-18

Bug fixes: copy and paste in the editor, builds under a Vietnamese Windows user name, and Restart to update.

### Fixed

- **Ctrl+C, Ctrl+V, Ctrl+X and Delete in the editor** work again while a file is selected in the Explorer. Before, the Explorer took them as file copy, paste and delete.
- **Unsaved work from the last session** is kept when the same file is opened again before Restore is answered. Before, closing the app then lost it.
- **Builds under a non-English Windows user name** (e.g. `C:\Users\Nguyễn`) no longer fail.
- **Restart to update** no longer leaves an app with no window that cannot be opened again, and the update shows its progress.
- **Vietnamese letters** use the app's fonts everywhere.
- **Vietnamese titles and buttons** are drawn in one font. Fredoka has no Vietnamese letters, so a word such as "đồ thị" mixed two fonts; in Vietnamese, Fredoka is now drawn wholly with Nunito.
- **Find widget Close button** is clickable (#71); Escape in Settings closes inner widgets first.
- **No blue line** above the current line with word wrap on (#72).
- **Run button edge** (#75, by @baodao211): hover no longer flickers and a click on the edge is no longer lost.

## [1.4.0] - 2026-11-07

Vietnamese and Chinese interface, Vim Mode, new themes, a Settings-style Theme Customizer, data-loss fixes and security fixes.

### Added

- **Interface languages** (#70): English, Tiếng Việt, 简体中文 (Settings › Appearance › Language). Code and program output are never translated.
- **Vim Mode** (Settings › Editor): `:w`, `:q`, `:wq`, with its own shortcut profile.
- **Cursor trail** (#68, by @baodao211).
- **Scroll Beyond Last Line** (#69, by @baodao211).
- **Stderr card** (#56): `cerr` output gets its own card under Input / Output / Expected.
- **Argument Placeholders** (#67, off by default): suggestions insert just `name()`.
- **Indentation per file**, as in VS Code; switch spaces/tabs from the status bar.
- **Built-in snippets** can be hidden or edited.
- **Show Terminal on Run** (Settings › Execution): turn it off and Build & Run no longer switches to the Terminal.
- **New themes** (#60): Catppuccin Mocha, Gruvbox Dark, Crimson, Event Horizon.
- **New Kawaii Dark and Kawaii Light**: new video backgrounds and colours. The old Kawaii Dark is still there as **Pixel Night**.

### Changed

- **Theme Customizer** looks like Settings: larger, bolder text, row cards, clearer labels.
- **Background files up to 512 MB** in the Customizer (was 64 MB).
- **Window buttons** sit in their own island, visible on any background.
- **Welcome card** no longer hides the background.
- **Explorer text** is lighter (Nunito instead of bold Fredoka).
- **Theme backgrounds** are VP9 1080p at 60 fps (1–8 MB each); Kawaii themes no longer dim theirs.
- **Faster start** after the first launch (`app://` + code cache).
- **clangd** starts with the first C++ tab.
- **Typing in large files** is lighter.
- **Suggestions** stay out of strings and comments.
- **Expected diff** shows at most 2,000 lines.
- **Output and AC/WA** use stdout only.
- **Less background work**: live check waits for a pause, the Explorer filter reads the folder once, the session is saved only when it changes.
- **Libraries**: Monaco 0.57 (esbuild bundle), Electron 44.9.3, DOMPurify 3.4.17, marked 18.1.1.
- **Smaller install**.

### Fixed

- **Saving**
  - No half-written files after a crash or a full disk.
  - A failed save stops Build, Run and F5.
  - Save As onto an open file no longer overwrites it with old text.
  - Auto-save saves every edited tab and retries failures.
  - Unsaved work survives the restore prompt.
- **Contests and Explorer**
  - Creating or switching contests keeps statuses, times and approaches.
  - Copy, cut and paste ask before replacing a file.
  - Moving or renaming folders keeps local history and contest data.
  - New File, New Problem and Competitive Companion never replace an existing file.
  - Deleting a folder works; a contest can no longer delete files outside its folder.
  - Collections keep items, pins and statuses after Refresh or a rename.
- **Build and Run**
  - Build & Run runs the program it built; each untitled tab has its own program.
  - A run is judged against its own tab; long correct output is no longer WA.
  - Run All Tests keeps tabs apart; batch tests stop at the time limit.
  - Programs get a correct `PATH`.
  - Input is sent as typed; an empty terminal line reaches `getline`.
  - Quoted paths in compile flags work.
- **Editor and tabs**
  - The installed app runs Monaco's background worker again.
  - Ctrl+W, Ctrl+Tab, error marks and checkpoints act on the focused pane.
  - One tab per file, whatever the letter case; split view is restored.
  - Enter after `for (…)`, `if (…)` etc. indents with spaces.
  - The editor recovers from a failed first load.
- **Debugger**
  - F5 in split view debugs the focused file, with your compiler flags.
  - Recursive calls show the right locals; breakpoint changes apply at once.
- **Themes and UI**
  - Popups open on top of the window that asked for them.
  - No flash of the default background at startup.
  - A saved video background is no longer half faded.
  - Theme author names are shown as text; Gist themes over 1 MB import.
- **Platforms**
  - Windows: a downloaded update is offered again after a restart.
  - macOS: files opened from Finder or the Dock open in the app.
  - Linux: paths that differ only in case no longer share a program.

### Security

- **Themes cannot load backgrounds from network paths**, which made Windows send your password hash (NTLM) to another computer.
- **External console**: a file name with `&` or `%` can no longer run commands.
- **Files from disk** are served with strict type checking, so a subtitle file cannot run as a script.
- **Monaco's DOMPurify** updated to 3.4.17 (3.4.15 had sanitizer bypasses).
- **File, collection and history names** are escaped everywhere.

### Removed

- About 41 KB of unused CSS and dead code.

## [1.3.2] - 2026-10-20

A Markdown preview, formatting styles with format on save, new file types and tab rename from the tab bar, and search in Settings.

### Added

- **Markdown preview**: a `.md` file opens with its rendered view beside the editor. It updates while you type, each side scrolls on its own, remembers where each file's preview was scrolled, colors code blocks, shows images next to the file, and opens web links in the browser and links to other files in a tab. Toggle it with the **Preview** button in the editor, **View > Markdown Preview** or **Ctrl+Shift+V**. Scripts, styles and form fields in the file are not rendered. Typing re-renders only the changed blocks, so images do not reload and code blocks do not flash.
- **Format style and format on save** (#59): pick one of 13 AStyle styles in **Settings > Editor > Format Style**, and turn on **Format on Save** to format C/C++ files on Ctrl+S (one Ctrl+Z undoes it; Auto Save does not format).
- **Settings > Appearance > Animated Background**: turn the theme's background video off. It is also off when Windows' animation effects are turned off.
- **New file of any type**: right-click the **+** next to the tabs to start a C++, C, input (.inp), output (.out), text or Markdown file. C++ and C files start from their template in **Settings > Template**; the others start empty.
- **Rename a tab**: right-click a tab > **Rename** edits its name in place (Enter to apply, Esc to cancel). A saved file is renamed on disk and in the Explorer, keeping its status, note, pin, collection, breakpoints and local history (renaming in the Explorer keeps them too); an untitled tab changes the name Save offers and its language.
- **Search in Settings**: type in the box at the top of Settings to see only the matching settings and shortcuts from every tab. Esc clears the search; clicking a tab goes back to that tab.
- **Import a template or snippets from files** (#62, #63, by @aguajardoc): **Import** on the Template card loads a file into the template (a `.c` file into the C one), and **Import from File(s)** under Snippets adds one snippet per file, named after the file.
- **Drop files onto the window to open them**; several files open in the order they were dropped. Dropping onto the Input box or an Explorer collection still does what it did before.

### Changed

- **Settings > Template** matches the other tabs: Reset and Import sit on the code card, the editor fills the rest of the page, and a **C++ / C** switch on the card sets a separate template for C files (also used by the Explorer's New File for `.c`). Import puts a `.c` file in the C template and a `.cpp` file in the C++ one.
- **The frosted glass is lighter**: the welcome card and other glass panels blur the background less.
- **Settings and dialogs respond at once**: they open and switch without animations, and dragging the split-editor divider follows the mouse without lag.
- **The background video pauses while you work in another window.** Each video frame repaints the whole window (about 6% GPU), and it kept playing behind other apps, which made screen sharing and recording lag.
- **Beta updates are opt-in**: auto-update now offers only stable releases. Turn on **Settings > About > Get beta updates** to also receive pre-releases (installs already on a beta keep getting betas).

### Fixed

- **Renaming in the Explorer no longer replaces an existing file** with the same name, and an open tab of the renamed file follows it instead of saving back to the old name.
- **Readable text in Settings**: descriptions under each heading are brighter, and the Snippets buttons use the theme's button text color instead of white on a bright accent.
- **Settings > Keybindings** shows readable names for the debugger, explorer and line-editing shortcuts instead of internal ids such as `debugStart`.
- **C++ highlighting** (#61): `1e5`, `1.`, `.5` and `2.5e-3f` are numbers, and digit separators (`1'000'000`) no longer start a character literal. Operators next to each other (`x=-1`, `a==-b`, `y=!z`) are colored, a comment right after an operator (`i++// note`) is a comment, raw strings `R"(...)"` (also over several lines) are one string, `L"…"`/`u8"…"` prefixes are part of the string, and an unclosed `'` no longer colors the rest of the file as a string.
- **Explorer's New File uses the template from Settings > Template** (#55), as Ctrl+N does; the starter solution is used only when the template is empty.
- **Format Code no longer reports "Format error"** after it has formatted the file.
- **Format Code no longer garbles accented letters or emoji** in files over about 64 KB (they came back as `�`).
- **Format Code keeps breakpoints, error marks and the caret on their code.** It now changes only the lines that differ instead of replacing the whole file.
- **Breakpoints follow the code when lines are added or removed above them.** Before, switching tabs drew them back on the old line number, and debugging stopped there.
- **The Linux dock shows the app's icon** (#64, by @aguajardoc): the desktop entry's `StartupWMClass` now matches the window.
- **`__int128` is highlighted as a type**, like `long long`.
- **UTF-16 files open as text** instead of a NUL after every character. Windows PowerShell's `>` and Notepad's "Unicode" save this way; the file is saved back as UTF-8.

### Removed

- **The one-window setup** (`sameko-dev-cpp-<version>-installer.exe`) is no longer part of the release: a few antivirus engines flagged it by heuristics, while the NSIS installer scans clean. `npm run build:setup` still builds it.

## [1.3.1] - 2026-10-10

A rebuilt theme customizer, files that open from Windows, and proper support for write-ups and test data.

### Added

- **Open with Sameko Dev C++**: files opened from Windows Explorer or the command line now open in the IDE, in the running window if it is already open.
- **Text and test files**: `.md` is highlighted as Markdown; `.txt`, `.inp`, `.out`, `.ans` and others open as plain text.
  - In plain text, lines starting with `# ` or `//` show as comments and `[SECTION]` lines as headers. Grid input such as `#..#` stays as data.
  - `.md` and `.txt` wrap long lines, and Vietnamese letters are no longer flagged as unusual characters.
  - Live check, IntelliSense, Format and Build skip these files; the status bar shows `Markdown` or `Plain Text`.
- **Undo one color** in the theme customizer with the ↺ button on a changed row; Ctrl+Z / Ctrl+Y undo and redo.
- **Highlighted Theme JSON**, with every color value underlined in its own color.

### Changed

- **Theme customizer** rebuilt in the Settings style, more compact:
  - the live preview is a small copy of the real window, background included; click any part to jump to its color;
  - color search, HEX / RGB / RGBA input, and help moved into a **?** tooltip;
  - edits stay in the preview until you save.
- **Ctrl+O** opens in the current file's folder (or the Explorer folder, or the last folder used) instead of the system default.
- **Open and Save As** list `.txt`, `.md`, `.inp`, `.out`, `.ans` and other test files; Save As preselects the filter that matches the file name.
- **Dialogs** (confirmations, name prompts, update and Competitive Companion) match the Settings window: thicker frame, icon badge (red for destructive actions), readable body text.
- **Discord preview** in Settings looks like the real Discord profile card, with a live timer and a list of what is and is not shared. The status line uses a hyphen instead of an em dash.
- The one-window setup is now named `sameko-dev-cpp-<version>-installer.exe` (was `Sameko-Setup-<version>.exe`), like the other downloads.
- Themes and background overrides are stored in `userData/state/themes.json` (moved over automatically). Saves are queued and failed saves are rolled back.
- Exported themes include uploaded background images and videos; importing can no longer overwrite a builtin theme.

### Fixed

- The Reset confirmation opened behind the theme customizer.
- The customizer could disappear after Reset or a quick reopen, and one click on Customize opened it twice.
- Apply JSON emptied the JSON box, and invalid JSON (such as `"appBackground": 42`) was accepted.
- Undo / Redo missed background sliders and could not redo a picked color.
- A cleared background was not saved, and saving Settings could remove a theme's background.
- Opening the customizer changed opacity values (0.4 became 0.004).
- The preview differed from the saved theme, and video backgrounds were blurred twice.
- "Copy from" another theme changed which theme Save overwrote.
- Saving another builtin theme's background switched to it without updating Settings.
- Import / Export in the customizer's Advanced tab did nothing.
- Closing the customizer reset the editor's color scheme.
- Syntax swatches showed black for themes that store colors without `#` (Nord).

## [1.3.0] - 2026-10-04

A full code audit, Electron 44, a reworked interface (floating cards, Explorer, Input / Output / Expected, dialogs) and test input from a file. Numbers were measured on the bundled GCC 16.1 toolchain (16-core Windows machine).

### Performance

- **Live Code Checking is ~10× faster**: diagnostics now come from the clangd process that already parses the open file for IntelliSense, instead of spawning `g++ -fsyntax-only` after every pause in typing. A check takes ~100–130 ms (was 1.5–2.2 s). `g++` remains the fallback when clangd is unavailable, and that path was fixed too (see below): ~0.6 s instead of ~1.5 s.
- **Accurate run time and memory**: programs are started through a small native launcher (built once with the bundled compiler) that reports the program's own wall time and peak memory as recorded by Windows. A 23 ms program used to be shown as 88–168 ms with no memory figure; it now shows ~20 ms and its real peak memory. The `tasklist` sampler it replaces cost ~150 ms per sample.
- **Run All Tests runs tests in parallel** on up to 4 workers: 8 tests went from 5.2 s to 2.7 s. Any test that times out or comes close to the limit is re-run on its own, so a time verdict is never taken from a crowded run. Set `execution.parallelTests` to `false` in `settings.json` to keep the old one-at-a-time behaviour.
- **Debug builds use a precompiled header**: the PCH is now keyed by every flag that affects it, so `-g` builds get their own instead of re-parsing `bits/stdc++.h` (1.9 s → ~0.9 s). The same fix restores the PCH for builds with `-D_GLIBCXX_DEBUG`, `-fsanitize=…` or `-Ofast` in Additional Compile Flags, which were silently compiled without it.
- **Building an unchanged file is instant**: Build & Run, Compile and Run All Tests reuse the last executable when the source, the flags and the compiler are the same as its last successful build and the file on disk is still the one that build wrote (~730 ms → ~3 ms). Anything the check cannot see - a local `#include "…"` header, or `-I`/`-L`/`-l`/`-Wl,` flags in Additional Compile Flags - always compiles again; the cache lives in memory and is empty after a restart.
- **Debugger steps faster across function calls**: all variable objects of a frame are created and deleted in one round trip instead of one per variable.
- **Smaller install**: README screenshots (16 MB), two oversized source images and the unused `golden-layout` dependency are no longer packaged; the logo shown in the splash and About is a 256 px image instead of 2508 px.
- **Downloads and the installed app are a third smaller** than 1.2.0: installer 271 → 173 MB, portable zip 370 → 238 MB, installed size 1,122 → 766 MB in 4,794 files instead of 7,589 (measured on Electron 28; the move to Electron 44 below adds ~106 MB to the installed size, and the final 1.3.0 downloads are 197 MB for the installer and 272 MB for the zip):
  - the bundled toolchain (825 → 540 MB) no longer ships what the IDE never runs: the Fortran and Objective-C compilers, `ld.lld`, the WinLibs package manager and extra tools (ccache, nasm/yasm, ninja, premake, ctags…) together with the 55 DLLs only they use, Python's test suite and IDLE/Tk (gdb's Python keeps its standard library), GCC plugin headers, `.idl` sources and static Python/Fortran libraries. The C/C++ compilers, LTO, OpenMP and the other runtime libraries a program may link, gdb, clangd and AStyle are all still there;
  - only the English Chromium locale is packaged (36 MB → 0.4 MB; the UI is English);
  - Monaco's TypeScript/CSS/HTML language services and non-English UI strings, which the editor never loads, are left out; with the removals listed above, `app.asar` is 10 MB (1.2.0: 48 MB).
- **Faster startup**: `electron-updater`, `electron-log` and `discord-rpc` were loaded before the window could answer the page - ~170 ms of the ~220 ms the main process spent loading modules. They are now loaded when first used, and the compiler warm-up, PCH build, update check and Discord connection start only after the window has loaded, so on a slow machine they no longer compete with the editor while it opens. The output terminal (xterm.js, ~140 ms of the page's start-up work) is loaded when the window is idle or on the first output instead of before the page is shown. Measured on the packaged app, launch until the editor is ready (median): 2.03 → 1.82 s on a 16-core machine, 3.49 → 2.69 s when the app is limited to 2 cores; memory use is 2–4% lower.
- **The background video pauses when no one can see it**: while the window is minimised or covered, or when a user background image hides it. With a file open and the window in the background, idle CPU use drops from ~11% to ~1.3% of one core, mostly in the GPU process, and memory by ~35 MB.
- **Electron 44 opens the editor ~15% sooner**: on the packaged app, launch until the editor is ready went from 1.82 to 1.55 s (median of 3 runs, 16-core machine). The cost: private memory at idle rose ~9% (383 → 416 MB measured from source) and the installed app grew from 766 to 872 MB, almost all of it the larger Electron runtime.
- **Blur without the cost**: the welcome card's frosted glass is a copy of the background blurred once when the theme is applied, instead of a live backdrop blur that re-blurred the playing background video every frame. The dimmed layers behind dialogs (Checkpoints, confirmations, Snippets, theme editor, ...) are a plain dim for the same reason.
- Chromium's spellchecker is turned off (it underlined identifiers typed in the app's text fields and used memory for nothing in a code editor).
- **File, checkpoint and app-state operations no longer block the main process**: opening, saving, listing folders, checkpoints and the saved app state use asynchronous file I/O, so a slow disk or a large file does not stall builds, output and the debugger while it is read or written.
- **The explorer saves its state in batches** instead of rewriting everything (including saved approaches, i.e. whole files) to browser storage on every click.
- Smaller wins: settings are written once when Ctrl+wheel zoom stops (not on every tick), clicking in the editor no longer rebuilds the tab strip, and clangd is not asked to re-parse a document whose text did not change.

### Changed

- **Floating layout**: the header, explorer, editor, bottom panel and status bar are separate rounded cards with the background showing between them. Tabs are soft pills: the open file gets a tinted fill and the rest are plain text, and a long row of tabs scrolls instead of pushing the window sideways.
- **One Run button**: Build & Run and a caret that opens Run without building (F10), Compile only (F9), Start debugging (F5) and the Debug panel. Stop appears next to it only while a program runs.
- **Bottom panel opens when needed**: it starts collapsed to its tab strip and opens on a run or a failed build. Click the open tab or the caret to collapse it again; Ctrl+J opens a collapsed panel. The Problems count is hidden at zero.
- **Explorer shows the folder's files again**: an opened folder lists its files and subfolders under **Files**, with indent guides and the open file as a filled pill that follows the active tab. The header shows the folder's name with New File, Refresh and Open Folder. A filter box at the top lists every matching file in the folder with the subfolder it is in (Enter opens the first, Esc clears it). **Recent** keeps the last three files, a folder shows how many files under it are marked Done, and a file's status is a coloured pill at the end of its row. Compiler output (`.exe`, `.o`, `.dSYM`, ...) is hidden behind a "build files hidden · Show" link and is never opened as text. Contest and Collections follow below.
- **Electron 44** (was 28): a newer Chromium and V8 (see Performance). Dropped files and a background image chosen in Settings get their path through `webUtils.getPathForFile`, since `File.path` no longer exists. Also updated: the terminal to xterm.js 6 (now `@xterm/xterm` and `@xterm/addon-fit`), electron-updater 6.8, electron-log 5.4.4, and electron-builder 26 for packaging. Monaco stays at 0.45: newer releases no longer ship the AMD loader the app is built on.
- **The loading screen follows your theme**: the splash takes the colours of the theme you last used (saved each time a theme is applied) and is redrawn as a soft card with a sliding progress bar instead of a thick border and spinner.
- The Debugger help card is shorter and uses one style throughout.
- **Input / Output / Expected**: the I/O column is three cards, each with a coloured dot. The new **Output** card shows what the last run printed, with an **AC** or **WA · N lines** badge when Expected is filled (Running / Stopped while it runs or after Stop), remembered per tab.
- **No theme flash at startup**: the window appears once the saved theme is applied, instead of opening in the default colours and switching, and the background video no longer blinks when the editor finishes loading.
- **Scrollbars are a thin pill kept inside their card**, clear of the rounded corners, in every theme. The Settings lists showed Windows' scrollbar with arrow buttons (on Chromium, `scrollbar-width` overrides the app's own style). The Terminal's scrollbar is the same pill instead of xterm's square 14 px bar, the terminal's padding follows its theme colour, and program output in red, green, yellow or blue uses the theme's error, success, warning and accent colours, as does selected text.
- **Dialogs, menus and notifications share one look**: a solid card in the theme's panel colour with its thin border, pill buttons in the theme's button colour (a soft tint for the other choice, red for Delete), and one plain dim behind dialogs. The large glowing shadows round menus, popups, the welcome card and the islands are gone; they were costly to paint over the background video. The tab's right-click menu (Checkpoints, Copy Path, ...) was drawn in Kawaii Light's blue glow in every theme and now follows the theme.
- **Updates install without the setup wizard**: after the download, "Restart to update" installs the new version silently and reopens the app, instead of showing the installer pages each time. An install in Program Files still asks for administrator rights.
- The classic installer (`sameko-dev-cpp-setup-1.3.0.exe`) uses the Kawaii Dark colours and its own artwork and wording, and offers to open the app when it finishes.
- **Performance Mode keeps the background video and animations**; it now only turns off the editor's costly options (minimap, bracket pair colours, smooth scrolling, cursor animation).
- The dimmed backdrop behind Settings takes the theme's colour instead of Kawaii Light's blue in every theme.
- **Debug panel is part of the layout**: it opens as a column beside the editor, which narrows to make room, instead of floating over the code.
- **Kawaii Light**: a light editor and terminal (they were Kawaii Dark's navy), syntax colours in pastel tones dark enough to read on white, and darker build-message colours. Its background image now shows, and fading it with the opacity slider lightens it instead of turning it grey.
- Program output in the terminal uses the theme's terminal text colour, so it is readable in Sakura.
- **Status bar**: error and warning counts, the last run's time and peak memory, and the selected C++ standard.
- **New icons and toolbar**: the interface uses Phosphor icons with rounded, bold strokes and a light tint, and an active button switches to the filled icon. Toolbar buttons are grouped (panels, run controls, settings) and behave like the Windows 11 taskbar: a soft tile on hover and a bar under each open panel's button, which widens on hover. The Run icon hops while a build is in progress, then bounces when it succeeds or the button shakes when it fails. Menus cascade in and Settings springs open. The window buttons are smaller and the close button turns red on hover. All of these effects are off when Windows is set to reduce animations.
- The bottom panel (Problems / Terminal / Tests) uses flat tabs with an underline instead of pill buttons; the editor no longer sits in a second frame inside its card (12 px more room each way); Settings rows use thin solid borders instead of dashed ones; the explorer shows one welcome block (Open Folder, with New Collection as a link) when no folder is open and there are no collections; the status bar text is easier to read.

### Added

- **A new Windows setup** (`Sameko-Setup-1.3.0.exe`): one rounded window in Kawaii Dark instead of the four-page wizard. It shows the folder to install to (the current install's folder when updating), a Browse button, the space needed and free, Desktop shortcut and Open when done, then a progress bar with each step (removing the old version, copying the editor, installing the compiler). It installs through the same NSIS installer, so Start Menu entries, uninstall and auto-update work as before; it asks for administrator rights only for a folder the user cannot write to, such as Program Files. The classic installer is still published and is what auto-update uses.
- **`struct` gets its `};`** (#52): typing `{` after `struct Name` (also `class`, `union`, `enum`) closes it as `{};`, like Code::Blocks, so Enter leaves the semicolon after the body. Ctrl+Z takes back just the `;`. Functions, lambdas and `= {` initialisers are left alone. Completion also offers common standard-library names (`setprecision`, `lower_bound`, `priority_queue`, ...) in the first seconds before clangd answers, which used to offer only keywords.
- **Test input from a file** (#49): the file button on the Input card, or a file dropped on it, makes the tab read its input from a `.txt` file instead of the Input box. The card shows the file's name, size and line count and its first 30 lines; the whole file is never loaded into the window. Run and Debug feed the file to the program from disk (a 6.6 MB, 1,000,000-number input runs in 1.4 s), the terminal shows one `< file` line instead of echoing it, and ✕ goes back to typed input. Each tab keeps its own file.
- **Ctrl+T** opens a new tab and **Ctrl+Tab / Ctrl+Shift+Tab** move to the next or previous tab (changeable in Settings › Keybindings). Ctrl/Alt shortcuts read the physical key, so they also work while a Vietnamese input method (Unikey, EVKey) is on.
- **Interface Scale** (Settings › Appearance, or Ctrl+= / Ctrl+- / Ctrl+0): enlarges or shrinks the whole interface, 80–200%. The default, **Auto**, enlarges it on 4K screens left at 100% or 125% scaling in Windows, where the app used to be too small to read (a 4K screen at 100% gets 150%); other screens stay at 100%. The editor and terminal stay sharp because this is the browser zoom, not a resize of the rendered image.

### Fixed

- **The Terminal came back empty after being dragged out of the bottom panel** (no output and no input box) when the Problems tab had been open: the panel hid the terminal's output and input with styles on the elements themselves, and they kept them when moved back. The terminal is now one block that moves between its own column and the panel as a unit, and the panel shows or hides it from its own state. Dragging the Terminal into the panel now also opens it.
- **"File changed on disk" after every Build & Run**: saving a file, or the build writing the editor's text to it, was reported by the file watcher as an outside change, so the IDE offered to reload the file it had just written. The IDE's own writes are now ignored.
- **The window slid sideways**: many open tabs, or opening the Debug panel, scrolled the whole page left (up to ~1,300 px), leaving the header half off-screen. Only the tab strip scrolls now, and the page itself can no longer scroll. The Debug panel also no longer covers the Run menu.
- **The Explorer listed no files**: an opened folder showed only Contest, Collections and Recent; its files and subfolders are back (see Changed).
- **A window last closed tall and narrow** (portrait on a landscape screen) reopens at the default 1400×900, centred.
- **The Terminal showed a second scrollbar** along its right edge: the output ran a few pixels past its box, which scrolled on its own; the last line could also be cut off. The output now fits the box exactly.
- The Explorer was the only see-through card: the Explorer, header and status bar are now solid like the editor.
- **F12 and Ctrl+Shift+I open DevTools only when running from source**, not in the installed app.
- **Rename, New File and other name prompts in the Explorer could not be used**: the dialog opened but OK, Cancel, Esc and Enter did nothing (a script error left it without its handlers). They work again.
- Confirmation dialogs: Enter answers with the focused button (Tab to Cancel then Enter no longer deletes), and the confirm button takes the theme's colour instead of a fixed blue.
- The Input / Output / Expected cards are the same height (Output was a fifth shorter) and line up with the editor's top and the bottom panel's bottom edge (they sat 2 px lower and ended 12 px higher).
- The docked Terminal no longer sits in a dark frame, the bottom panel's resize strip shows a grip and stays clear between the rounded cards (it was filled in Performance Mode), and a run's time and memory appear once, in the status bar.
- In the Explorer, the highlighted file follows the active tab (it only marked the first file opened).
- **Small and short windows**: the window can no longer be shrunk below the size the layout works at (760×520, times the interface scale). The docked Terminal/Problems panel took a fixed 320 px, leaving 8–10 editor lines on a 720 px-high screen; it now follows the window height (still 320 px from ~890 px up) and can be dragged up to 55% of the window instead of a fixed 400 px. Narrow windows give the Input/Expected column less width, the ☰ Run menu now has Compile and Get Tests from OJ (their toolbar buttons are hidden there), and the "install update" button no longer disappears.
- **A program printing in an infinite loop froze the whole IDE** (window unresponsive for ~25 s, Stop unreachable). Output is now rate-limited with back-pressure: the window stays responsive and Stop answers immediately. Nothing is dropped.
- **Undo history was lost when switching tabs.** Every tab now has its own editor document, so Ctrl+Z, markers and scroll position stay with the file; the same file shown in both split panes is one live document.
- **F10 / F11 / Shift+F5 did the wrong thing while debugging** when the cursor was in the editor (F10 tried to Run instead of Step Over), and keybindings changed in Settings had no effect inside the editor. All shortcuts now go through one table, and a changed keybinding applies immediately.
- **Stop could kill unrelated programs**: stopping or rebuilding ran `taskkill` by executable *name*, so a source file named `explorer.cpp` would take down Windows Explorer. Only the process started by the IDE is terminated now.
- **Text containing `<…>` was mangled** in the Problems panel (`std::vector<int>` showed as `std::vector`), the snippet list, tabs, test results, the explorer and theme lists.
- **Live Code Checking reported a false error on any code using `try`/`catch`** ("exception handling disabled").
- **"--- Stopped ---" was printed on every build** even when nothing was running.
- **Two files with the same name overwrote each other's executable** (every contest has an `A.cpp`), and "Run only" ran whichever file was built last instead of the current tab.
- **Buttons that did nothing**: the GitHub button, the portable "Download" button and the update dialog link had no handler; the portable link also pointed to the wrong repository.
- **The "compiler not found" warning at startup was never shown** (it crashed on an undefined function).
- **"Delete After (days)" for Checkpoints was ignored**, so old checkpoints were never removed; small checkpoints were listed as "0 KB".
- **Settings could be lost or reverted**: `settings.json` is now written atomically with a backup copy, and saving settings no longer overwrites the saved window position.
- **Saving or building a file asked to reload it** ("File has been changed externally"): the app's own write was reported by the file watcher before it was recorded as ours, so every Ctrl+S and every Build & Run of a saved file showed the prompt. Only changes made by other programs prompt now; a compile that writes the editor's text to disk is also recognised as the app's own write.
- **External changes were only detected for files opened through the Open dialog**, not for files opened from the explorer or restored from the previous session.
- **Test cases were shared by every tab**: switching tabs kept the other file's tests, and typing in INPUT overwrote them. Each tab now has its own test cases, selected test and results, and they are restored with the session.
- **The app changed clangd for the whole machine**: it wrote `%LOCALAPPDATA%\clangd\config.yaml`, forcing a MinGW target and its include paths onto clangd in VS Code, CLion and other projects. Flags are now passed to the app's own clangd only, and the file written by earlier versions is removed (only if it still carries the app's marker).
- **Session restore could silently stop working** once browser storage filled up (a large background image or many untitled checkpoints were enough). The session checkpoint, checkpoints of untitled tabs and theme background images/videos are now stored as files in the app's data folder; existing data is migrated automatically.
- **Restoring a checkpoint wiped the undo history** of the file. It is now a single edit: Ctrl+Z brings back the text from before the restore.
- **Opening a very large file could freeze the IDE.** Files over 16 MB are refused with a message instead; previously a failed open from the explorer or session showed nothing at all.
- Explorer state (folders, notes, statuses, collections, saved approaches) moved from browser storage to `userData/state/explorer.json` for the same reason as the session; existing data is migrated automatically.
- Previewing checkpoints created a new hidden editor every time and never freed it, and could switch the editor colour theme; the preview now reuses one editor.
- Checkpoints of an untitled tab were kept forever after the tab was closed; closed tabs stayed loaded in clangd for the whole session.
- Non-ASCII strings in the debugger's Variables panel were shown as digits.
- Dragging the split divider threw an error on release; resetting keybindings did not take effect until Settings was saved; Escape did not close Settings while the editor had focus; pasting many lines into the terminal input was slow; the app checked for updates three times per launch; Compile Only and Run All Tests ignored the "Use LLD Linker" setting.

### Security

- **Competitive Companion listener** now refuses requests coming from web pages (any site could previously push a "problem" into the IDE, creating files and stealing focus), limits the request size and validates the payload.
- Added a Content-Security-Policy (no inline scripts or inline event handlers) and blocked navigation and new windows in the main window.
- Imported themes and `.sameko` contest files can no longer inject markup into the UI.
- The checkpoint reader only reads checkpoint files; it used to read any path the renderer asked for.

### Removed

- **tree-sitter** (`tree-sitter`, `tree-sitter-cpp`): its only remaining jobs - a pre-check before the live syntax check and a fallback list of local variables for completion - are covered by clangd. Two native dependencies less to build and ship.
- Unused IPC surface: 18 preload functions nobody called, 13 handlers nothing could reach, and the constants, validators and legacy history channels behind them.
- `build-local.ps1`, superseded by `npm run build:win` (it pointed at an output folder that no longer exists).
- Eight renderer modules that were never loaded by `index.html` (`tab-manager.js`, `settings-manager.js`, `shortcuts-manager.js`, `panel-manager.js`, `build-system.js`, `snippets-manager.js`, `editor-core.js`, `split-manager.js`), the unused golden-layout theme, and a development HTTP server that was started but never used.

### Developer notes

- `npm run test:gui` now runs on a temporary profile instead of the developer's real session.
- **`src/renderer/app.js` (7,900 lines) is split into 17 files under `src/renderer/app/`**, cut at its existing section banners and loaded in the same order - no logic was moved between sections. `CODEBASE.md` §9 lists what is where.
- About 45 trace `console.log` calls removed from renderer code (theme customizer, explorer, update checks, init banners); warnings and errors are kept.
- Compile Only and Build & Run share one implementation (`buildActiveTab`) instead of two ~100-line copies.
- New: `app/shared/settings-store.js`, `app/ipc/state-handlers.js`, `app/services/compiler/run-launcher.js`, `src/renderer/boot.js`.
- `ld.lld.exe` is picked up from `Sameko-GCC/bin` when present, but measured only ~5% faster builds (link 154 → 122 ms) for +71 MB, so the packaging filter leaves it out even when a local toolchain has it.
- `npm run build:win` also builds `Sameko-Setup-<version>.exe` (`scripts/build-setup.js`): the window in `installer/setup/` is compiled with the C# compiler of .NET Framework 4.8, which ships with Windows, and the NSIS installer is embedded in it. `scripts/build-installer-art.js` draws the NSIS sidebar and header bitmaps.
- Linux builds pass `-c.productName=Sameko-Dev-CPP`: electron-builder 26 refuses the `+` of "Sameko Dev C++" in Linux file names. The menu entry keeps the full name.
- New `scripts/check-toolchain-deps.js`: after changing the toolchain filter in `package.json` or updating `Sameko-GCC`, build with `electron-builder --win dir` and run it; it fails if any packaged executable or DLL imports a DLL that was filtered out.

## [1.2.0] - 2026-08-01

### 🚀 Highlights & Major Features

- 🐛 **Integrated C++ Debugger (GDB)** ([`1ea1e5b`](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/commit/1ea1e5b)): Real source-level debugging inside Sameko! Features breakpoint gutters, conditional breakpoints, variable trees with STL pretty-printing (`vector`, `map`, `string`), Call Stack, hover evaluation, Auto dry run, and step history replay.
- 🐧 **Cross-Platform Linux Support** ([`1e0d1d6`](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/commit/1e0d1d6)): Sameko now natively supports Linux! Ships AppImage, `.deb`, and `.tar.gz` packages and auto-detects system `g++` and `gdb`.
- ⚡ **Blazing Fast Startup & Local Fonts** ([`b3f845c`](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/commit/b3f845c)): ~16% faster launch times via locally bundled fonts (no Google Fonts CDN dependency) and deferred Monaco editor loading.
- 📟 **Realtime Terminal Output Engine** ([`1588ea6`](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/commit/1588ea6)): High-performance xterm.js integration with C++ `std::cout` unbuffering for instant line-by-line output in competitive programming.
- 🎨 **SSOT Theme Architecture & Customizer** ([`74f5a9e`](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/commit/74f5a9e)): Single Source of Truth theme tokens, new dark backdrop customizer popup, and clean theme consistency.
- 🛠️ **GCC 16.1.0 Toolchain & C++26 Standard**: Updated WinLibs GCC 16.1.0 MinGW toolchain with official C++26 standard support.
- 📌 **Fixed Issues Sweep**: Fixes [#35](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/35), [#36](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/36), [#38](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/38), [#39](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/39), [#41](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/41), [#42](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/42), [#43](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/43), [#44](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/44), [#45](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/45), [#46](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/46), [#47](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/47), [#48](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/48).


### Added

- **[[FEATURE] Integrated C++ Debugger (GDB)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/commit/1ea1e5b)**:
  - The app now has a real source-level debugger built on the bundled MinGW GDB (Machine Interface), replacing the old "just run the exe" behavior. Debug a `-g` build without leaving the editor.
  - **Breakpoints**: click the left gutter to toggle a red breakpoint (the line number turns into a badge and the line is tinted, Dev-C++/Visual Studio style). `Alt`+click sets a **conditional** breakpoint (e.g. `i == n-1`); `Ctrl`+click **enables/disables** one without removing it. gdb-relocated breakpoints (off blank/comment lines) move automatically.
  - **Debug panel** (bug icon on the toolbar shows/hides it): a single smart **Run ▶ / Continue / Pause** button drives the whole session, plus **Step Over / Into / Out** and **Stop**. `F5` run/continue, `F10` step over, `F11` step into, `Shift+F11` step out, `Shift+F5` stop. Step Into stays in *your* code - it skips standard-library internals instead of diving into `std::` template guts.
  - **Variables & Watch**: locals and watch expressions are shown as expandable trees with full STL pretty-printing (`vector`, `map`, `string`, … expand to their elements). Values that changed since the last step are highlighted; double-click a numeric value to toggle **hex/decimal**.
  - **Call Stack** with clickable frames, **hover-to-evaluate** (hover any variable while paused to see its value), and **Run to Cursor** (right-click a line).
  - **Multi-file aware**: pausing in another file automatically opens/switches to it so the current-line arrow is visible.
  - **Beginner-friendly**: a one-time 3-step coach mark, a nudge when you start with no breakpoints, and program I/O routed cleanly to the terminal.
  - **Auto dry run**: one button walks the program a line at a time on its own while the Variables tree updates, so a loop can be watched instead of stepped by hand a hundred times. It needs no breakpoint - it starts the session paused at `main()` - steps *into* your own functions, and comes with a speed slider (0.15–3s per line, default 1s). **Pause**, `Esc`, or any manual step stops it.
  - **Back through the recording**: every pause is recorded (line + the values of the locals at that moment), and **Back** walks through that recording. GDB cannot run a program backwards on Windows, so this is an explicit read-only replay: the recorded line is marked with a hollow arrow, controls that would move the program are disabled, and **Back to live** (or `Esc`) returns to the present.
  - **Restart** stops the session and runs the whole program again from the top.
- **[[FEATURE] Cross-Platform Linux Support](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/commit/1e0d1d6)**: the app now runs on Linux, and the build produces Linux packages (AppImage, `.deb`, `.tar.gz`) alongside the Windows ones. Unlike the Windows build it does not bundle a compiler - install `g++` and `gdb` from your distribution and Sameko will detect them.
- **Active Contest Auto-Collapsing & Top Prioritization**:
  - Double-clicking a contest, clicking its quick-activate button, or opening any file inside it sets it as the active contest, automatically collapses all other contests, and expands the active one.
  - The active contest temporarily jumps/bubbles to the very top of the CONTEST list. Upon deactivation, it returns to the chronological "newest-first" sorting order.
- **Quick-Activation Button**:
  - Added a subtle lightning bolt button (`.cat-activate-btn`) next to non-active contest folders on hover, allowing quick activation with a single click.
- **PCH Cache-Clear with Background Rebuild**:
  - Added a "Clear PCH Cache" action to settings to delete corrupted or slow Precompiled Header files.
  - Wired it to an IPC call that runs asynchronously in the background to re-optimize/precompile libraries using the active compiler flags, keeping the UI smooth while restoring 200-400ms C++ compile speed.
- **[[FEATURE] Additional Compile Flags & Clangd Diagnostics Synchronization](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/commit/3a64f21)**:
  - Added a free-text "Additional Compile Flags" field (`compiler.extraFlags`) whose contents are appended to every compile command (e.g. `-DLOCAL -DDEBUG`), validated against unsafe flags (`-B`, `-plugin`, `@`, `--specs=`) before reaching the compiler.
  - The same flags and the chosen C++ standard now also drive clangd's `compile_flags.txt` and the live `-fsyntax-only` diagnostics, so IntelliSense, editor squiggles, and real builds agree on macros and `#ifdef` branches (e.g. code guarded by `-DLOCAL`).
- **[[FEATURE] Realtime program output with xterm.js & std::cout unbuffering](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/commit/1588ea6)**:
  - Rebuilt the output-unbuffering shim as C++ (`Sameko-GCC/lib/sameko_unbuffer.cpp`) so it also unit-buffers `std::cout`/`std::cerr`, not just C `stdio`. The old C-only `setvbuf` shim could not reach `std::cout`'s buffer, so programs using `ios_base::sync_with_stdio(false)` (standard in competitive programming) only showed output in one burst when the process exited.
  - Added a **Realtime Output** setting (Settings > Execution, default on). When disabled, the shim is not linked, restoring full buffering for maximum throughput on heavy output.
- **[[FEATURE] Add Save As support with Ctrl+Shift+S (Fixes #35)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/35)**:
  - Added `File > Save As...` and `Ctrl+Shift+S` for saving the active tab to a new path.
  - Updated tab title/path and file watching after Save As completes.
  - Preserved regular `Ctrl+S` behavior for saving to the current file path.

### Changed

- **Debug panel rebuilt around the data**:
  - Variables / Watch / Call Stack are now a flat accordion - hairline separators instead of three nested bordered boxes, a count badge on each header, its own scrollbar per section, and the open/closed state remembered between runs. Call Stack folds itself away while there is only one frame.
  - The static "Shortcuts & tips" footer, which cost about a fifth of the panel height, moved into a popover on a new **?** button. It now also explains what each mark in the gutter means.
  - When there is nothing to show, one centred message replaces the three per-section dashes.
  - The toolbar is a header row (title, status, **?**, close) over a transport row whose buttons share the width evenly and are 34px tall, so they stay easy to hit and cannot overflow at any panel width.
- **Gutter marks now say which is which**: a red dot is a breakpoint, a solid yellow arrow is where execution is paused, and the two combined (arrow inside the dot) is paused *on* a breakpoint. The first pause of each session also spells out the point beginners most often miss - the lines above a breakpoint have already run; a breakpoint stops the program, it does not start it.
- **Terminal input grows with its content**: the stdin box was clipped to one visible row, so a pasted multi-line test case could not be read back. It now grows up to a ceiling that adapts to the panel height, and always leaves room for the output above it.
- **Build produces every release artifact in one command**: `npm run build` now emits the three files a release needs - the Windows NSIS installer, the zipped portable Windows build, and the Linux AppImage - plus the update metadata (`latest.yml`, `latest-linux.yml` and `.blockmap`). Packing an AppImage needs permission to create symlinks, which Windows withholds outside an elevated terminal or Developer Mode, so `scripts/build-appimage.js` tests for it first and transparently runs the build through WSL when it is missing; the Windows targets are built first so they survive a Linux-side failure either way. `npm run build:linux` produces AppImage/deb/tar.gz (run it on Linux or WSL; `.deb` needs `fpm`, which has no Windows build), and `npm run build:all` does both. The standalone portable `.exe` was dropped - it was the same app as the `.zip`, only slower to start because it unpacks itself on every launch.
- **Clangd-Driven IntelliSense (Removed Hardcoded STL Tables)**:
  - Removed the hardcoded `STL_DOCS`, `STL_TYPE_METHODS`, and `STL_KEYWORDS` tables, the after-dot STL method completion logic, the STL hover provider, and the STL-only signature help provider from the C/C++ suggestion provider.
  - Member completions (e.g. `.push_back`, `.size`), hover info, and signature help are now served entirely by clangd, which is accurate and context-aware instead of pattern-matched.
  - Kept the custom snippets (CP template, `for`/`while`/`if`, `vec`, `ios`, `fre`, user-defined snippets), include-path completion, preprocessor directives, and language keywords as the fallback path when clangd has no result (e.g. unsaved files).
- **Bundled Completion Style**:
  - Switched clangd to `--completion-style=bundled` so overloaded members collapse into a single entry (e.g. `assign(…) [3 overloads]`, `push_back(…) [2 overloads]`) instead of one line per overload - a shorter, less noisy completion list better suited to competitive programming.
- **Explorer Rounded Cards and Thick-Border Aesthetic**:
  - Re-styled the outer file explorer sidebar container as a floating card with `border-radius: 16px`, `margin: 12px 0 12px 12px`, and a thick `2px solid var(--border)` outline, matching the layout of the main editor.
  - Re-styled collections and contests in the sidebar as floating rounded cards with explicit 2px borders, replacing flat borderless container boundaries.
  - Removed explicit borders from sub-items (chips and list items) by default to avoid nested border clutter, replacing them with a soft glass background that transitions to active borders only when selected.
  - Stripped solid backgrounds and bottom borders from the main CONTEST and COLLECTIONS section headers, turning them into clean, transparent, minimalist typography labels.
  - Tuned category section header margins: removed top margin from the first section (CONTEST) to eliminate excess top gap, and increased top margin on the second section (COLLECTIONS) for better vertical separation.
  - Increased list spacing gap to 6px and enabled floating pill backgrounds for category list items, matching the Kawaii rounded design system.
  - Normalized border colors for all explorer card containers and lists in Dracula, Nord, Monokai, and general dark themes.
- **Context Menu Danger Item & Layout Improvements**:
  - Styled the "Delete Collection" danger item to blend in with standard menu colors by default, turning red with a soft error background only on hover.
  - Prevented line wrapping in context menus using `white-space: nowrap`.
  - Upgraded submenus to use `min-width: max-content` for flexible, responsive widths that auto-fit the content text.
- **Visual Glow Removal**:
  - Removed pulsating drop-shadow glow animation (`lightning-glow`) and glowing filter from the active contest lightning bolt icon.
  - Eliminated colored box-shadow glows from active contest cards and active status badges, replacing them with flat solid borders.
  - Removed soft box-shadow glow (`var(--shadow-soft)`) from the editor panel container, replacing it with a clean, flat shadow (`var(--shadow-card)`).
  - Removed glow shadow from the header progress bar.
- **Active Contest & Test Case Runner State Synchronization**:
  - Wired compilation and execution events in the test case runner to the file explorer sidebar status updates.
  - Synchronized the active contest problems' statuses/tags dynamically with compilation and testing results (AC, WA, TLE, RE).
  - Updated the status decision matrix to allow downgrading/upgrading active contest tags on subsequent test executions (e.g. from AC to WA/TLE/RE if the latest run fails).
- **Settings Layout and C++26 Standard Option**:
  - Removed the "(Beta)" suffix from the C++26 compiler standard selector to reflect the official release status of the bundled GCC 16.1.0.
  - Cleaned up duplicate nested HTML `div` elements within the compiler settings block.
- **Bundled GCC 16.1.0 toolchain refresh and cleanup**:
  - Replaced the local `Sameko-GCC` bundle with the official WinLibs GCC 16.1.0 MinGW-w64 14.0.0 toolchain for newer C++ standard support.
  - Removed unused documentation, locale, Python test/GUI modules, and non-integrated helper tools from the bundled toolchain, reducing `Sameko-GCC` from ~918 MB to ~737 MB while preserving IDE compilation, syntax checking, `bits/stdc++.h`, and the realtime-output shim.
- **Faster app startup by bundling fonts locally (no Google Fonts CDN)**:
  - Replaced the runtime Google Fonts requests (`<link>` in `src/index.html` and the render-blocking `@import` in `src/styles/base.css`) with locally bundled `woff2` files served from `src/assets/fonts/` via `src/assets/fonts.css`.
  - Startup no longer waits on a network round-trip to `fonts.googleapis.com`/`fonts.gstatic.com`, so the IDE opens reliably and consistently even on a slow connection or fully offline. Measured `did-finish-load` dropped from ~1190ms to ~1004ms (~16% faster) in dev mode.
  - Bundled only the `latin` + `latin-ext` subsets of the three fonts in use (Fredoka, Nunito, JetBrains Mono), totaling ~596KB.
- **Terminal now renders with xterm.js instead of per-line DOM nodes**:
  - Output is written to an xterm.js terminal (canvas-based) rather than creating a `<pre>` element per output chunk. A tight `while(1) std::cout << ...` loop previously created thousands of DOM nodes per second and froze the UI.
  - Program output is written verbatim (program controls its own newlines/ANSI); IDE status/build messages render as discrete colored lines using the existing terminal color palette.
  - Kept the existing terminal UI: header, clear button, input textarea + send button, command history, Ctrl+C, docking, and per-theme colors.
  - The terminal now defaults to being docked at the bottom panel.

### Performance

- **Faster First-Launch (Packaging Trim)**:
  - Excluded ~1,870 files / ~115 MB of never-loaded assets from the packaged app: Monaco's `dev/`, `esm/`, and `min-maps/` folders (the app only uses `min/vs` via the AMD loader), tree-sitter-cpp's `src/` parser source and `.wasm`, non-Windows tree-sitter prebuilds (macOS/Linux/ARM), and source maps.
  - Smaller `app.asar` and far fewer files mean less to read from cold disk and less for Windows Defender to scan on the very first run - the slowest launch, before the OS file cache is warm.
- **Deferred (Lazy) Monaco Editor Load**:
  - Monaco (the editor engine) was the single biggest chunk of renderer startup (~46%, measured). It no longer blocks initial paint: the window shell, welcome screen, and UI theme appear first, and Monaco loads on demand the moment a file is opened/created (with an idle-time fallback so settings/snippet/theme-customizer/checkpoint panels still work if no file is opened).
  - Session restore now syncs restored tab content into the editor via an explicit editor-ready hook instead of a fragile fixed 300 ms delay, so reopened/restored files show reliably regardless of how long Monaco takes to load.
  - Measured `did-finish-load` dropped from ~1.44 s to ~1.0 s, with the shell interactive noticeably sooner.

### Fixed

- **Breakpoint marks were never actually visible**: the editor was created without `glyphMargin`, which Monaco defaults to `false`, collapsing the glyph strip to zero width. Every mark drawn there - the breakpoint dot, the paused-line arrow, the hover ghost, the compiler error glyph - was being painted into nothing, so a set breakpoint showed only as a tinted line.
- **Building while debugging failed with a linker error**: the debugger holds the program file open, so a build hit `cannot open output file … Permission denied` from `ld`, which reads like a broken toolchain. Compile / Build & Run / Run / Run tests are now refused with an explanation while a session is live. The old hint claimed it was "stopping background process..." while stopping nothing.
- **Stop then immediately run again could kill the new session**: a late `terminated`/`exited` event from the previous gdb arrived after the next session had started and tore it down.
- **Debug toolbar buttons no longer strobe** while auto-stepping - the session flickers between paused and running many times a second, and a click could land in a millisecond where the button was disabled.
- **`npm run clean` and `clean:dist` deleted the wrong directories**: `clean` removed `%APPDATA%/cpp-ide` while the settings folder is `sameko-dev-cpp`, and `clean:dist` removed `release_build` while the build output goes to `samekodevcpp` - so `rebuild:win` was not rebuilding from scratch. Both now use `scripts/clean.js` and work on Linux and macOS too.
- **Right-clicking the terminal input pasted the clipboard twice** (the handler was registered both directly and at the document level).
- **[[BUG] IntelliSense Completions & Hover Were Silently Disabled](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/commit/a9e6b69)**:
  - clangd-backed member completions (`v.` → `push_back`, `size`, …) and hover never fired: the C/C++ provider gated both features on `window.TabManager`, a module `index.html` never loads, so the condition was always false and the editor silently fell back to buffer-word suggestions (showing `main`/`v` instead of real STL members).
  - Rewrote the provider to resolve the active document from the app's own `App` tab state via a `clangdFileId(model)` helper that always yields a valid identifier (saved path → tab id → Monaco model URI), and removed the tab-existence gate so clangd is queried unconditionally - a missing or stale tab can no longer drop IntelliSense to the fallback.
  - Fixed a latent `afterDot is not defined` ReferenceError in the completion provider (the flag was declared only in a sibling function's scope) that would otherwise throw the moment the clangd branch became reachable.
- **Clangd Member Completions for `bits/stdc++.h`**:
  - clangd 22.1.6 (bundled) now correctly resolves member completions like `vector::begin`, `vector::push_back`, `string::size` for files using `<bits/stdc++.h>` - the previous combination of clangd 18 and missing include flags was returning zero or only-prefix-matched items.
  - Added a `compile_flags.txt` writer in `app/services/syntax/clangd-service.js` that queries `g++ -Wp,-v` for the MinGW system include paths and writes them to `<basePath>/compile_flags.txt` once at startup. clangd walks up from each source file's directory to find it, so untitled tabs (mocked as `temp_untitled_tab-N.cpp` under the base path) and saved files both pick it up.
  - The `--target=x86_64-pc-windows-gnu` flag is passed in `compile_flags.txt` so clangd uses the MinGW ABI; `--query-driver=...g++*` is also passed so clangd will fall back to invoking g++ for system include extraction if needed.
  - Stable URI for untitled tabs in `getFileUri()`: the previous code generated a fresh random URI per call, which forced clangd to re-open the file on every keystroke and wiped its parsed state. Now untitled tabs map deterministically to `temp_untitled_<tabId>.cpp` so `didChange` (incremental) is used instead of `didOpen` (full re-parse).
  - Completion items now use clangd's `textEdit.range` when present (for correct insertion at member-access points like `v.b|` → `v.begin()`), falling back to the current word range otherwise.
- **Monaco Word-Based Suggestions Conflict**:
  - Set `wordBasedSuggestions: 'off'` in `src/renderer/app.js` (both editor instances) so Monaco no longer pollutes the dropdown with tokens scraped from the document (e.g. showing `main` when typing `v`). clangd's results are complete enough on their own; the previous `'allDocuments'` setting caused duplicate, context-free suggestions to out-rank clangd's typed results.
- **[[BUG] Premature Auto-Update Restart Trigger](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/commit/f5f9f02)**:
  - Prevented the "Restart to Update" button from appearing before an update is completely downloaded by requiring both the installer `.exe` and the corresponding `update-info.json` file to exist in the pending directory before declaring it as downloaded from a previous session.
  - Reset the `updateDownloaded` state and hid the restart button on update check start, update availability, download start, and update errors to ensure users cannot click the restart button while a new download is in progress.
  - Reverted update button styling to a flat ocean theme color with clean hover animations (1px translation and soft shadow) without visual gradients or outer glow animations to keep it consistent with the overall IDE theme.
- **Competitive Companion Import Target Setting** ([#46](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/46)):
  - Added an option in the CC popup to choose where imported tests land: **"Open in a new tab"** (default, existing behavior) or **"Import into current tab"** (keeps your code, only updates tests).
  - When importing into the current tab, users can choose to **replace** existing tests or **append** new ones.
  - Setting is persisted in `settings.json` under `oj.importTarget` and `oj.importMerge`.
- **[[BUG] Snippet button position, empty selection copy & Ctrl+C output pollution (Fixes #38, #44, #45)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/38)**:
  - Fixed snippet button placement in editor toolbar.
  - Prevented empty text selection copy operations from overwriting clipboard content with empty strings.
  - Prevented Ctrl+C in terminal output from polluting output stream.
- **[[UI] Vietnamese language string cleanup and terminal element structure (Fixes #36, #42, #43, #47, #48)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/42)**:
  - Completed localization pass by replacing lingering Vietnamese strings with clean English UI labels.
  - Re-architected terminal container into unified element structure to avoid CSS conflicts.
- **Main-process output flooding**: stdout/stderr chunks are now coalesced and flushed on a short timer (or at a 64KB threshold) instead of emitting one IPC message per `data` event, with a guaranteed flush before process exit.
- **Unbounded memory growth on infinite output**: removed the write-only `output`/`errorOutput` accumulators that grew without limit under `while(1)`-style loops.
- **Docked terminal height**: the xterm terminal now fills the full panel height when docked and re-fits after dock/undock/resize/show transitions.
- **[[BUG] Startup untitled.cpp is marked unsaved even when untouched (Fixes #41)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/41)**:
  - Treats generated startup/template content as the clean tab baseline.
  - Prevents untouched generated `untitled.cpp` tabs from triggering unsaved-change prompts.
  - Avoids restoring untouched generated untitled tabs as recoverable unsaved work.
- **[[BUG] Switching tabs reuses the previous tab scroll position (Fixes #39)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/39)**:
  - Saves Monaco editor view state per tab before switching away.
  - Restores each tab's own scroll/cursor viewport when switching back.
  - Resets new tabs without saved view state to the top of the file.

## [1.1.0] - 2026-04-06

### Added
- **Run All diagnostics metadata**: Added per-test debug metadata for `Run All` failures (exit/signal, timeout flag, stderr preview, and output hashes) to help investigate intermittent verdict issues.
- **Shared judge utility module**: Added `app/shared/judge.js` as a single source of truth for output normalization and output comparison.
- **[[FEATURE] Allow users to customize the editor font (Fixes #28)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/28)**:
  - Added clean support for both built-in font options and custom font-family input.
  - Normalized font-family persistence so custom values apply consistently across sessions.
- **Editor productivity shortcuts (VS Code-style, tier 1)**: Added default keybindings for `Ctrl+/`, `Ctrl+D`, `Ctrl+Shift+L`, `Alt+Up/Down`, and `Shift+Alt+Up/Down`.
- **Smart WA Diff Viewer + Single Test Run**:
  - Added character-level WA diff highlighting (actual vs expected) with better readability in Input/Expected panel.
  - Added per-test "Run" action directly in TESTS list to quickly run one testcase without running all.
  - Enabled `Ctrl + Mouse Wheel` zoom support inside diff view (same panel font scaling behavior as IO/terminal).

### Fixed
- **[[BUG] Random "RTE" (Runtime Error) when using the "Run All" feature for Test Cases (Fixes #27)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/27)**:
  - Unified output normalization/comparison rules between normal run comparison and batch `Run All` judging.
  - Fixed expected-output comparison guard so empty expected output is still judged correctly.
  - Improved runtime error details to include exit signal/code and stderr preview.
- **Preload reliability regression**: Prevented preload startup failure from breaking `window.electronAPI` exposure when optional judge import is unavailable.
- **[[BUG] Editor does not support multi-cursor selection with modifier-click (Fixes #31)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/31)**: Enabled configurable Monaco `multiCursorModifier` with clean platform-aware fallback.
- **[[BUG] Window reopens off-screen after disconnecting a secondary monitor (Fixes #30)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/30)**: Added display-change safety checks to revalidate and reposition the main window when monitor topology changes.
- **[[FEATURE] Improve startup session restore behavior with configurable On Startup options (Fixes #32)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/32)**:
  - Unified startup restore messaging and behavior with the configured `On Startup` option.
  - Improved restore notification copy and session summary clarity for safer restore decisions.
- **[[BUG] Input/Expected panel state is shared across tabs (Fixes #33)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/33)**: Input/Expected data is now persisted per-tab and restored on tab switch, preventing cross-tab overwrite.
- **[[BUG] Terminal log severity classes become inconsistent with aliases (Fixes #34)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/34)**: Normalized log type aliases (`warn`/`ok`) before applying classes and color mapping to keep terminal status styling consistent.
- **CP status regression on tab/file switch**: Prevented accepted status from being downgraded to editing/coding when switching/opening tabs without actual content edits.
- **Explorer startup + reveal behavior**: Explorer now starts closed and auto-reveals only when opening a file if it was open in the previous session.
- **Test diff visibility reliability**: Fixed missing diff after `Run Single`/`Run All` by normalizing `actualOutput` handling.
- **Responsive editor clipping on different aspect ratios**: Fixed Monaco editor being visually covered by side panels instead of shrinking correctly.

### Improved
- **Run All timing stability**: Added warm-up execution before measured test loop to reduce first-test cold-start skew.
- **Shortcut map behavior**: Shortcut mapping now merges saved keybindings with defaults, so newly added defaults stay available without forcing users to reset settings.
- **[[FEATURE] Improve Checkpoint recovery for unsaved files (Fixes #29)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/29)**:
  - Kept checkpoint persistence flow centralized and startup-aware to avoid stale or conflicting restores.
  - Improved session restore summary to clearly distinguish unsaved and modified files before recovery.
- **Responsive behavior and layout consistency**: Improved responsive handling across panels/layout breakpoints for better usability on different window sizes.
- **Performance mode animation behavior**: `Reduce Animations` now disables UI transitions/animations globally for a clearly smoother low-motion mode.
- **Compile speed workflow**:
  - Added startup background compiler warm-up + default PCH prebuild to reduce first-run compile latency.
  - Added `Single-file Compile Mode` (default ON, configurable in Compiler settings) for faster CP-style builds.
  - Added linker-error hint when single-file mode is ON, suggesting multi-file mode for project-style builds.
  - Improved multi-file auto-linking strategy by resolving only include-related source candidates instead of scanning the full folder.
  - Reduced compile pipeline overhead by trimming unnecessary pre-compile waits and keeping debug builds lightweight by default.
- **External terminal reliability**:
  - Fixed premature "process finished" notifications in external terminal mode.
  - External run summary now reports completion timing and peak memory after the external CMD session actually exits.
- **Startup compiler preparation**: Compiler warmup + default PCH are now prepared in background after app launch to reduce first Build/Run latency.
- **Debug-build compile speed**: `-s` stripping is skipped for non-optimized builds (`-O0`) to reduce compile overhead in normal coding workflow.


## [1.0.4] - 2026-02-15

### Added
- **[[FEATURE] Syntax highlighting for special characters (\\n, \\t, \\0) (Fixes #25)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/25)**: Added highlighting for escaped special characters.
- **[[FEATURE] Adjustable Font Size for Input, Output, and Terminal panels (Fixes #23)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/23)**: Added font size controls for Input, Output, and Terminal panels.

### Fixed
- **[[BUG] Enter key intermittently fails to insert new line after brace (Fixes #26)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/26)**: Fixed intermittent newline insertion after brace.
- **[[BUG] Menu shortcut label does not update after customization (Fixes #24)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/24)**: Menu shortcut labels now refresh after customization.
- **Monaco color scheme**: Adjusted Monaco editor color palette for better consistency.

## [1.0.3] - 2026-02-04

### Added
- **Custom Confirm Popup**: Replaced native browser `confirm()` dialogs with custom, theme-aware confirmation modals with smooth animation and backdrop blur.
- **Delete All Test Cases**: Added "Delete All" button in TESTS panel header to quickly remove all test cases at once.
- **Per-Test Delete Button**: Each test case now shows a delete button on hover for quick individual removal.
- **Test Result Diff on Switch**: Selecting a test case after "Run All" now displays the expected vs actual output diff inline.
- **Auto-Expand TESTS Panel**: Problems panel automatically expands when test cases are present, similar to docked terminal behavior.

### Fixed
- **[[BUG] Testcase result shows "Failed" even when Expected aligns with Input (Fixes #22)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/22)**:
  - *Case 2*: Fixed Permission Denied error when closing tab (Ctrl+W) while a program is running - process is now stopped before closing.
  - *Case 3*: Synced disable state between main terminal input and docked terminal input to prevent ambiguous input sources.
  - *Case 4*: Fixed keyboard input freeze after deleting all test cases - editor focus is now restored properly.
- **[[BUG] Unsaved changes indicator (dot) appears on unchanged files (Fixes #21)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/21)**: Corrected file change detection to prevent false-positive unsaved indicators.
- **[[BUG] Expected output panel incorrectly displays input data (Fixes #20)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/20)**: Fixed panel data binding to properly show expected output instead of input.
- **[[BUG] Remaining Vietnamese Strings (Fixes #19)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/19)**: Completed localization by translating remaining Vietnamese strings to English.
- **[[BUG] Output buffering: Input prompts appear after user input in C programs (Fixes #18)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/18)**: Improved terminal buffer handling to ensure proper prompt/input ordering.
- **[[UI] Window size and position resets on restart (Fixes #16)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/16)**: Window bounds are now persisted and restored correctly across sessions.
- **[[Editor] Auto-indentation missing after control statements (if/loop) (Fixes #15)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/15)**: Fixed automatic indentation after control structures.
- **Native Confirm Dialog Blocking Input**: Fixed issue where native confirm dialogs would block all input until window regain focus via alt-tab.
- **Auto-Update Stuck at 100%**: Fixed issue where auto-update would get stuck at 100% download progress for unsigned builds due to signature verification error.
- **Panel Gap After Undocking**: Fixed empty space appearing in TESTS panel after undocking terminal or I/O.

### Improved
- **Lazy Loading Optimization**: Implemented lazy loading for Monaco Editor to prevent initialization conflicts and reduce startup time.
- **Input/Output Color Scheme**: Enhanced color differentiation between input and output panels for better readability.
- **Terminal Buffer Optimization**: Improved buffer management and input handling performance for faster and more responsive text input.
- **Confirm Dialog UX**: All confirmation dialogs now use theme-aware styling with CSS variables, ensuring proper contrast across all themes (including Sakura).
- **Sakura Theme Test Results**: Improved text contrast for test result status, summary stats, and action buttons on light backgrounds.
- **Performance Enhancements**: General performance optimizations for smoother operation.

## [1.0.2] - 2026-01-31

### Added
- **Auto-Update UI**: Added download progress bar to the update notification to show download status clearly.
- **Update Optimization**: Optimized the update process for better reliability.

### Fixed
- **[[BUG] Shortcut customization not working (Fixes #14)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/14)**: Resolved issue where custom keybindings were not being saved/applied correctly.
- **[[BUG] Random keyboard input freeze in editor (Fixes #13)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/13)**: Fixed intermittent input freezing requiring restart.
- **[[BUG] Linker/Build error when switching C++ versions quickly (Fixes #12)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/12)**: Fixed race condition by using settings snapshot during build and deferring compiler settings changes until build completes.
- **[[BUG] Test Detail View ignores trailing output (Fixes #10)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/10)**: Corrected output comparison logic to handle trailing output/whitespace properly.
- **[[BUG] Lỗi bản portable (Fixes #9)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/9)**: Addressed issues with the portable distribution build.

### Improved
- **Video Background Performance**: Video backgrounds now pause when window loses focus, reducing CPU/GPU usage when alt-tabbing.
- **Theme Customizer Cleanup**: Fixed potential video memory leak when closing theme customizer with video preview.
- **CSS Transition Optimization**: Replaced ~50 instances of `transition: all` with specific properties, reducing browser repaint overhead during hover/active states.
- **Panel Resizer Throttling**: Added requestAnimationFrame throttling to panel resize handlers for smoother dragging.

## [1.0.1] - 2026-01-29

### Fixed
- **[[Performance] High CPU/Memory usage or UI Lag observed (Fixes #6)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/6)**:
    - Implemented `Performance Mode` which optimizes background rendering (using `scroll` instead of `fixed` attachment) to reduce repaint lag.
    - Disabled heavy visual effects like `backdrop-filter` and minimap rendering in Performance Mode.
    - Limited terminal buffer size to 1000 lines to prevent DOM overload.
- **[[UI] Background Blur setting has no effect on main window (Fixes #5)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/5)**: Adjusted window transparency handling and backdrop filter application.
- **[[BUG] G++ fails to initialize on startup on specific machines (Fixes #4)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/4)**: Improved compiler path detection and initialization logic (LLD linker adjustments).
- **[[BUG] Created snippets do not trigger/expand (Fixes #3)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/3)**: Fixed snippet registration logic to correctly load user-defined snippets from `App.settings`.
- **[[BUG] Competitive Companion parser does not load template (Fixes #2)](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues/2)**: Fixed issue where the default code template was not applying when receiving problems from OJ.


### Added
- **External Terminal Integration**: Launch external terminal for interactive debugging and testing
- **Video Background Support**: Use custom video files as editor background with opacity control
- **Enhanced C++ IntelliSense**: Improved suggestions for STL functions, keywords, and common patterns
- **Performance Optimizations**: Faster compilation, improved editor responsiveness, optimized memory usage

### Changed
- Bundled GCC/MinGW compiler included in all distributions for seamless setup
- Improved theme rendering and editor performance

### Fixed
- Various stability improvements and bug fixes from beta releases

## [1.0.0] - 2026-01-27

### Added
- **External Terminal Integration**: Launch external terminal for interactive debugging and testing
- **Video Background Support**: Use custom video files as editor background with opacity control
- **Enhanced C++ IntelliSense**: Improved suggestions for STL functions, keywords, and common patterns
- **Performance Optimizations**: Faster compilation, improved editor responsiveness, optimized memory usage

### Changed
- Bundled GCC/MinGW compiler included in all distributions for seamless setup
- Improved theme rendering and editor performance

### Fixed
- Various stability improvements and bug fixes from beta releases

## [1.0.0-beta.9] - 2026-01-18

### Added
- **Documentation Overhaul**: Rewrote README, CONTRIBUTING with wiki-style format
- **Visual Badges**: New Wiki, Download, Website buttons in Sameko ocean style
- **Batch Testing UI**: Enhanced competitive programming test runner

### Changed
- **Modular Architecture**: Refactored main.js into app/ directory structure
- **PCH Logging**: Clearer precompiled header build status messages

### Fixed
- Various UI stability improvements and theme consistency fixes

## [1.0.0-beta.8] - 2026-01-01

### Added
- Maintenance release for stability improvements.
- Updated dependencies and internal optimizations.

## [1.0.0-beta.7] - 2025-12-29

### Added
- **AStyle Integration**: Professional C++ code formatting with `Ctrl + Shift + A`.
- **Auto-Save**: Customizable auto-save functionality with configurable intervals.
- **Template Manager**: Create and manage code templates for new files.
- **Custom Keybindings**: Ability to redefine shortcuts for various IDE actions.

## [1.0.0-beta.6] - 2025-12-28

### Added
- **Snippet Editor**: Built-in tool to create and manage custom IntelliSense code snippets.
- **IntelliSense Enhancements**: Improved keyword and snippet suggestions.
- **UI Glitches Fixes**: Improved modal backgrounds and theme consistency.

## [1.0.0-beta.5] - 2025-12-22

### Added
- **Smart Header Linking**: Automatically detects and links corresponding `.cpp` files when using `#include "header.h"`.
- **File Watcher**: Real-time detection of external file changes with prompt to reload.
- **Multi-file Compilation**: Improved handling of projects with multiple source files.

## [1.0.0-beta.1] - 2025-12-17

### Added
- Initial release
- Monaco Editor integration with C++ syntax highlighting
- Multi-tab file management
- Split editor support
- Integrated terminal with interactive I/O
- Input/Expected output panels for testing
- Problems panel for compilation errors
- Kawaii Ocean theme (light and dark variants)
- Dracula theme
- Precompiled headers (PCH) support for faster compilation
- Customizable settings:
  - Font size and family
  - Tab size
  - Minimap toggle
  - Word wrap
  - C++ standard selection (C++11/14/17/20)
  - Optimization level
  - Time limit for execution
  - Custom background image
  - Accent color
- Keyboard shortcuts for all major actions
- Custom frameless window with native controls

[Unreleased]: https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/compare/v1.6.3...HEAD
[1.6.3]: https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/compare/v1.6.2...v1.6.3
[1.6.2]: https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/compare/v1.6.1...v1.6.2
[1.6.1]: https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/compare/v1.6.0...v1.6.1
[1.6.0]: https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/compare/v1.5.2...v1.6.0
[1.5.2]: https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/compare/v1.5.1...v1.5.2
[1.5.1]: https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/compare/v1.5.0...v1.5.1
[1.5.0]: https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/compare/v1.3.2...v1.4.0
[1.3.2]: https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/compare/v1.3.1...v1.3.2
[1.3.1]: https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/compare/v1.0.4...v1.1.0
[1.0.4]: https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/compare/v1.0.0...v1.0.4
[1.0.0]: https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/releases/tag/v1.0.0
[1.0.0-beta.1]: https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/releases/tag/v1.0.0-beta.1

