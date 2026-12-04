<img src="src/assets/docs/readme-header-v2.svg" width="100%" />

<div align="center">
  <br />
  <img src="src/assets/vectors/logo-v2.svg" alt="Sameko Logo" width="400" />
  <br />
  
  # 🤝 Contributing to Sameko IDE ⚓
  
  <b>Thanks for wanting to contribute! (ﾉ◕ヮ◕)ﾉ*:･ﾟ✧</b>
  <br/>
  <i>Every contribution, big or small, is appreciated~ 💙</i>
  
</div>

<br />

## 🫧 How to Contribute

| Type              | Description                 |
| :---------------- | :-------------------------- |
| 🐞 Bug Report      | Found a bug? Let us know!   |
| ✨ Feature Request | Have a cool idea? Share it~ |
| 📖 Documentation   | Help improve docs           |
| 💻 Code            | Submit a pull request       |

<br />

## 🐞 Bug Reports

1. **Check Issues first** — maybe someone already reported it!
   👉 [Issues Page](https://github.com/QuangquyNguyenvo/Sameko-Dev-CPP/issues)

2. **Create a new Issue** with:
   - Title: short description
   - Steps to reproduce
   - Expected vs actual behavior
   - Screenshots if possible 📸

<br />

## ✨ Feature Requests

1. Open an issue with the `enhancement` label
2. Describe what you want
3. Explain why it would be useful

> 💡 The more specific, the easier to implement!

<br />

## ⚓ Pull Request Workflow

```bash
# 1. Fork the repo on GitHub

# 2. Clone your fork
git clone https://github.com/YOUR_USERNAME/Sameko-Dev-CPP.git
cd Sameko-Dev-CPP

# 3. Create a new branch
git checkout -b feat/your-feature-name

# 4. Install dependencies
npm install

# 5. Code and test
npm start

# 6. Commit with a proper message
git commit -m "feat: add XYZ feature"

# 7. Push to your fork
git push origin feat/your-feature-name

# 8. Open a Pull Request on GitHub
```

<br />

## 🎨 Code Style

| Rule        | Description                                     |
| :---------- | :---------------------------------------------- |
| Indentation | 4 spaces                                        |
| Naming      | Meaningful names (e.g., `fileContent`, not `x`) |
| Comments    | Explain complex logic                           |
| Format      | Run AStyle before committing                    |

<br />

## 📝 Commit Messages

We use Conventional Commits:

| Prefix     | Meaning          | Example                      |
| :--------- | :--------------- | :--------------------------- |
| `feat`     | New feature      | `feat: add dark mode`        |
| `fix`      | Bug fix          | `fix: compile error on Win7` |
| `docs`     | Documentation    | `docs: update install guide` |
| `style`    | Code formatting  | `style: run AStyle`          |
| `refactor` | Code refactoring | `refactor: split utils file` |
| `chore`    | Maintenance      | `chore: update deps`         |

<br />

## 🛠️ Development Setup

```bash
# Install dependencies
npm install

# Run dev mode
npm start

# Run unit tests and suites covering changed files
npm test

# Run every suite
npm run test:all

# Build for production
npm run build:win
```

<br />

## 🧰 Bundled Compiler (Sameko-GCC)

The Windows build ships with MinGW GCC. For local Windows development, put the toolchain in
`Sameko-GCC/` at the repo root (gitignored).

1. Download **GCC 16.x + MinGW-w64 (UCRT), Win64, POSIX threads, without LLVM** from [WinLibs](https://winlibs.com/#download).
2. Extract it so that `Sameko-GCC/bin/g++.exe` exists. The folder must be named exactly
   `Sameko-GCC`. For IntelliSense, put `clangd.exe` next to `g++.exe`. GDB and AStyle can also
   be placed there, or installed separately and made available on `PATH`.
3. Run `npm start` and check the log for `[Compiler] Selected bundled:`.
4. Before a release built from a new toolchain, run `node scripts/patch-toolchain-utf8.js`
   (needs `mt.exe` from the Windows SDK). The script checks `as.exe`, `ld.exe`, `ld.bfd.exe`,
   `collect2.exe`, `lto-wrapper.exe`, and `lto1.exe`, and patches only files that need the UTF-8
   code-page manifest. Run `node scripts/patch-toolchain-utf8.js --check` to see what remains.
   This matters for Windows paths such as `C:\Users\Nguyễn\...`, which can also be used for
   `%TEMP%` and the default install folder. `scripts/check-toolchain-deps.js` fails until the
   required files are fixed.
5. `npm run build:win` packs the toolchain into its own archive (`build/toolchain/`, once per
   toolchain, a few minutes), so that updates which keep the same GCC do not reinstall it. Any
   change to the files in `Sameko-GCC/` gives it a new id, and the next update reinstalls it.

Without it the IDE falls back to a system compiler (`C:\TDM-GCC-64`, `C:\TDM-GCC-32`,
`C:\MinGW`, `C:\MinGW64`, `C:\msys64\mingw64`, `C:\msys64\mingw32`, or `g++` on `PATH`).
Optional tools picked up from `Sameko-GCC/bin` when present are `gdb` (debugger), `clangd`
(IntelliSense and live checking), `astyle` (formatting), and `ld.lld` (faster linker).

| Problem | Check |
| :------ | :---- |
| `bits/stdc++.h` not found | Check that the selected compiler is MinGW GCC and that the archive's C++ headers were fully extracted |
| `g++.exe` not found | `Sameko-GCC/bin/g++.exe` exists |
| Slow first start | The compiler warm-up and default precompiled header build run in the background after launch |
| Compile fails | Run `node scripts/patch-toolchain-utf8.js --check` for non-ANSI Windows paths and check that antivirus is not blocking the toolchain executables |

<br />

## 💌 Questions?

Just open an issue or ask in Discussions! We're friendly~ 🐟

<div align="center">
  <br/>
  <b>Thank you for contributing! 💙</b>
  <br/><br/>
</div>

<img src="src/assets/docs/readme-footer-v2.svg" width="100%" />
