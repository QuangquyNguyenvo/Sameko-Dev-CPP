/**
 * Sameko Dev C++ IDE - Clangd Service
 * Manages the clangd language server process and provides autocompletion and hover services
 * @module app/services/syntax/clangd-service
 */

'use strict';

const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const url = require('url');
const { app } = require('electron');
const { getCompilerBinDir, getBasePath, getWritableBasePath, getDetectedCompiler } = require('../compiler/toolchain/detector');
const { testlibIncludeDir } = require('../competitive/checker');
const { getCompilerSettings, getArgumentPlaceholdersSetting } = require('../../shared/settings-reader');
const { binName, NULL_DEVICE, IS_WIN, IS_MAC } = require('../../shared/platform');
const { splitFlags } = require('../../shared/validators');
const { gccIncludeCacheKey, readGccIncludePathsCache, writeGccIncludePathsCache } = require('./gcc-include-cache');

/**
 * Working directory for the tools we spawn (g++, clangd).
 *
 * `getBasePath()` rewrites `app.asar` to `app.asar.unpacked`, but electron-builder
 * only creates that tree for files it actually unpacks — so in a packaged build the
 * path usually does NOT exist. Passing a non-existent `cwd` to spawn() makes Node
 * fail with a misleading `ENOENT` naming the *binary*, which reads as "g++ is
 * missing" when g++ is perfectly fine. That killed IntelliSense in packaged builds.
 * Fall back to a directory that always exists.
 *
 * Use the writable base: with --background-index clangd writes its index under
 * `.cache/clangd` in this directory, which a read-only install dir (a .deb in
 * /opt, an AppImage mount) refuses.
 * @returns {string}
 */
function getSpawnCwd() {
    try {
        const base = getWritableBasePath();
        if (base && fs.existsSync(base)) return base;
    } catch (_) { /* fall through */ }
    try {
        if (process.resourcesPath && fs.existsSync(process.resourcesPath)) return process.resourcesPath;
    } catch (_) { /* fall through */ }
    return os.tmpdir();
}

let clangdProcess = null;
let isEnabled = false;
let isInitialized = false;
let isInitializing = false;
let isShuttingDown = false;
let isPermanentlyDisabled = false;

let clangdPath = null;
let binDir = null;

let gccIncludePathsRequest = null;

let nextRequestId = 1;
const pendingRequests = new Map(); // id -> { resolve, reject, timeout }
const latestCompletions = new Map(); // uri -> pending completion
const latestWarmups = new Map(); // uri -> pending warm-up

const openedDocuments = new Set();   // least recently used first
// clangd keeps a preamble (~15 MB with bits/stdc++.h) and an AST for every open document, so only
// the latest ones stay open; an older one is opened again when its tab is shown.
const MAX_OPEN_DOCUMENTS = 5;
/** Bumped by closeDocument: a request that was waiting for clangd to start must not reopen the file. */
const closeGeneration = new Map();
const closeGen = (uri) => closeGeneration.get(uri) || 0;
const documentVersions = {}; // uri -> version
const documentText = new Map(); // uri -> text clangd currently has
// Renderer completion and hover callers receive this stamp. It
// is deliberately independent from clangd's per-document LSP version so a
// restart, close/reopen, or another renderer request can never reuse a token
// for different text.
let nextDocumentRevision = 0;
const documentRevisions = new Map(); // uri -> monotonic process-local revision
const bumpDocumentRevision = (uri) => {
    const revision = ++nextDocumentRevision;
    documentRevisions.set(uri, revision);
    return revision;
};

// Diagnostics clangd publishes after each (re)parse. It computes them anyway;
// they used to be thrown away while a separate g++ process was spawned to
// produce the same information for the live check.
const publishedDiagnostics = new Map(); // uri -> { version, items }
const diagnosticWaiters = new Map();    // uri -> [{ version, resolve, timer }]

let crashTimestamps = [];
let restartTimer = null;

// Optimize initialization with a single promise
let initializationPromise = null;
let resolveInitialization = null;

/**
 * Find the clangd binary.
 * @returns {{clangdPath: string, binDir: string}|null}
 */
function findClangd() {
    // 1. Try to find clangd in the same directory as g++
    const detectedBinDir = getCompilerBinDir();
    if (detectedBinDir) {
        const p = path.join(detectedBinDir, binName('clangd'));
        if (fs.existsSync(p)) {
            return { clangdPath: p, binDir: detectedBinDir };
        }
    }
    // 2. Fallback: check Sameko-GCC/bin/clangd relative to app base path
    const basePath = getBasePath();
    const fallbackBinDir = path.join(basePath, 'Sameko-GCC', 'bin');
    const fallbackPath = path.join(fallbackBinDir, binName('clangd'));
    if (fs.existsSync(fallbackPath)) {
        return { clangdPath: fallbackPath, binDir: fallbackBinDir };
    }
    // 3. macOS: Homebrew GCC has no clangd. It comes from Homebrew LLVM or the Command Line Tools;
    // binDir stays GCC's, because --query-driver must name the compiler.
    if (IS_MAC && detectedBinDir) {
        const found = ['/opt/homebrew/opt/llvm/bin/clangd', '/usr/local/opt/llvm/bin/clangd',
            '/Library/Developer/CommandLineTools/usr/bin/clangd', '/usr/bin/clangd']
            .find((candidate) => fs.existsSync(candidate));
        if (found) return { clangdPath: found, binDir: detectedBinDir };
    }
    return null;
}

/**
 * LSP Message Parser for chunked buffers
 */
class LSPParser {
    constructor(onMessage) {
        this.buffer = Buffer.alloc(0);
        this.onMessage = onMessage;
    }

    append(chunk) {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        this.parse();
    }

    parse() {
        while (true) {
            // Find headers end "\r\n\r\n"
            const headerEndIndex = this.buffer.indexOf('\r\n\r\n');
            if (headerEndIndex === -1) {
                break;
            }

            const headerStr = this.buffer.toString('ascii', 0, headerEndIndex);
            const contentLengthMatch = headerStr.match(/(?:^|\r?\n)Content-Length:\s*(\d+)/i);
            if (!contentLengthMatch) {
                // Garbage or invalid header? Skip to next to avoid infinite loop
                console.error('[Clangd] Invalid header in JSON-RPC stream:', headerStr);
                this.buffer = this.buffer.subarray(headerEndIndex + 4);
                continue;
            }

            const contentLength = parseInt(contentLengthMatch[1], 10);
            const messageStartIndex = headerEndIndex + 4;
            const totalMessageLength = messageStartIndex + contentLength;

            if (this.buffer.length < totalMessageLength) {
                // Message body not fully loaded yet, wait for more chunks
                break;
            }

            const messageContent = this.buffer.subarray(messageStartIndex, totalMessageLength);
            this.buffer = this.buffer.subarray(totalMessageLength);

            try {
                const jsonStr = messageContent.toString('utf8');
                const message = JSON.parse(jsonStr);
                this.onMessage(message);
            } catch (err) {
                console.error('[Clangd] Failed to parse JSON body:', err);
            }
        }
    }

    clear() {
        this.buffer = Buffer.alloc(0);
    }
}

/**
 * Handle incoming JSON-RPC message
 * @param {object} message 
 */
function handleMessage(message) {
    if (message.method === 'textDocument/publishDiagnostics' && message.params) {
        const { uri, version, diagnostics } = message.params;
        const entry = { version: Number.isInteger(version) ? version : null, items: diagnostics || [] };
        publishedDiagnostics.set(uri, entry);
        const waiters = diagnosticWaiters.get(uri);
        if (waiters) {
            const still = [];
            for (const w of waiters) {
                // Without a version we cannot tell; accept the first publish.
                if (entry.version === null || entry.version >= w.version) {
                    clearTimeout(w.timer);
                    w.resolve(entry.items);
                } else {
                    still.push(w);
                }
            }
            if (still.length) diagnosticWaiters.set(uri, still); else diagnosticWaiters.delete(uri);
        }
        return;
    }
    if (message.id !== undefined && message.id !== null) {
        const pending = pendingRequests.get(message.id);
        if (pending) {
            clearTimeout(pending.timeout);
            pendingRequests.delete(message.id);
            if (message.error) {
                pending.reject(message.error);
            } else {
                pending.resolve(message.result);
            }
        }
    }
}

/**
 * Send a raw JSON-RPC string over process stdin
 * @param {object} message 
 */
function sendRaw(message) {
    if (!clangdProcess || clangdProcess.killed) {
        return;
    }
    const jsonStr = JSON.stringify(message);
    const payload = `Content-Length: ${Buffer.byteLength(jsonStr, 'utf8')}\r\n\r\n${jsonStr}`;
    try {
        clangdProcess.stdin.write(payload, 'utf8');
    } catch (err) {
        console.error('[Clangd] Error writing to stdin:', err);
    }
}

/**
 * Send an LSP request and wait for a response
 * @param {string} method 
 * @param {object} params 
 * @param {{id?: number}} [request] Tracks the LSP id for cancellation
 * @returns {Promise<any>}
 */
function sendRequest(method, params, request) {
    const id = nextRequestId++;
    if (request) request.id = id;
    const message = {
        jsonrpc: '2.0',
        id,
        method,
        params
    };

    return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
            pendingRequests.delete(id);
            reject(new Error(`Request ${method} (id: ${id}) timed out`));
        }, 15000); // 15s timeout for weak machines

        pendingRequests.set(id, { resolve, reject, timeout });
        sendRaw(message);
    });
}

function cancelRequest(id) {
    const pending = pendingRequests.get(id);
    if (!pending) return;
    pendingRequests.delete(id);
    clearTimeout(pending.timeout);
    sendNotification('$/cancelRequest', { id });
    pending.resolve(null);
}

/**
 * Send an LSP notification (no response expected)
 * @param {string} method 
 * @param {object} params 
 */
function sendNotification(method, params) {
    const message = {
        jsonrpc: '2.0',
        method,
        params
    };
    sendRaw(message);
}

/**
 * Initialize LSP server
 */
async function startLspInitialization() {
    isInitializing = true;
    isInitialized = false;

    // Maintain a single promise resolving once initialization completes
    initializationPromise = new Promise((resolve) => {
        resolveInitialization = resolve;
    });

    try {
        const rootUri = url.pathToFileURL(getWritableBasePath()).href;
        await sendRequest('initialize', {
            processId: process.pid,
            rootUri: rootUri,
            capabilities: {
                textDocument: {
                    completion: {
                        completionItem: {
                            snippetSupport: true,
                            resolveSupport: {
                                properties: ['documentation', 'detail', 'additionalTextEdits']
                            }
                        }
                    },
                    hover: {
                        contentFormat: ['markdown', 'plaintext']
                    },
                    publishDiagnostics: {
                        versionSupport: true
                    },
                    codeAction: {
                        codeActionLiteralSupport: { codeActionKind: { valueSet: ['quickfix'] } }
                    },
                    signatureHelp: {
                        signatureInformation: {
                            documentationFormat: ['markdown', 'plaintext'],
                            parameterInformation: { labelOffsetSupport: true }
                        }
                    },
                    documentSymbol: { hierarchicalDocumentSymbolSupport: true },
                    rename: { prepareSupport: true }
                }
            },
            // Flags for every file that has no compile_commands.json /
            // compile_flags.txt of its own — i.e. practically every file the
            // IDE opens. This replaces writing a machine-wide clangd config.
            initializationOptions: { fallbackFlags: currentFallbackFlags }
        });

        sendNotification('initialized', {});
        isInitialized = true;
        isInitializing = false;
        if (resolveInitialization) {
            resolveInitialization(true);
            resolveInitialization = null;
        }
        console.log('[Clangd] LSP initialized and ready');
    } catch (err) {
        isInitializing = false;
        if (resolveInitialization) {
            resolveInitialization(false);
            resolveInitialization = null;
        }
        console.error('[Clangd] LSP initialization failed:', err);
    }
}

/**
 * Query g++ for its system include paths and cache the result.
 * Clangd's --query-driver flag does not always pick up MinGW include paths
 * on Windows (a known issue), so we extract them explicitly and pass as -I.
 * @returns {Promise<string[]>} array of resolved include paths
 */
function getGccIncludePaths() {
    const compiler = getDetectedCompiler();
    if (!compiler) return Promise.resolve([]);
    const cwd = getSpawnCwd();
    if (gccIncludePathsRequest?.compiler === compiler && gccIncludePathsRequest.cwd === cwd) {
        return gccIncludePathsRequest.promise;
    }
    const request = { compiler, cwd };
    gccIncludePathsRequest = request;
    request.promise = loadGccIncludePaths(compiler, cwd).then(paths => {
        if (!paths.length && gccIncludePathsRequest === request) gccIncludePathsRequest = null;
        return paths;
    });
    return request.promise;
}

async function loadGccIncludePaths(compiler, cwd) {
    const cachePath = app && path.join(app.getPath('userData'), 'gcc-include-paths.json');
    const key = cachePath && await gccIncludeCacheKey(compiler, cwd);
    const cached = key && await readGccIncludePathsCache(cachePath, key);
    if (cached?.length) {
        console.log(`[Clangd] Reused ${cached.length} cached GCC include paths`);
        return cached;
    }
    const paths = await queryGccIncludePaths(compiler, cwd);
    if (key && paths.length) {
        writeGccIncludePathsCache(cachePath, key, paths).catch(() => {});
    }
    return paths;
}

function queryGccIncludePaths(compiler, cwd) {
    return new Promise((resolve) => {
        // Use the platform null device as a no-op input ('NUL' on Windows,
        // '/dev/null' on POSIX — 'nul' does NOT exist on Linux and makes g++
        // bail out before printing the include search list).
        // -E = preprocess only, -Wp,-v = verbose include path output (stderr,
        // printed between the "search starts here:" / "End of search list."
        // markers).
        const child = spawn(compiler, ['-E', '-Wp,-v', '-xc++', NULL_DEVICE], { cwd });
        let stderr = '';
        let settled = false;
        let timer;

        const finish = (paths) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            console.log(`[Clangd] Extracted ${paths.length} GCC include paths`);
            resolve(paths);
        };

        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (d) => { stderr += d; });
        child.on('close', (code) => {
            if (code !== 0) return finish([]);
            const paths = [];
            let inSearch = false;
            for (const raw of stderr.split(/\r?\n/)) {
                if (raw.includes('search starts here:')) {
                    inSearch = true;
                    continue;
                }
                if (raw.includes('End of search list.')) {
                    inSearch = false;
                    continue;
                }
                if (!inSearch) continue;
                const trimmed = raw.trim();
                if (!trimmed) continue;
                // Skip informational lines like "ignoring ..."
                if (trimmed.startsWith('ignoring')) continue;
                // Resolve ../ and normalize to absolute path
                const resolved = path.resolve(trimmed);
                if (!paths.includes(resolved)) {
                    paths.push(resolved);
                }
            }
            finish(paths);
        });
        child.on('error', (err) => {
            console.warn('[Clangd] getGccIncludePaths spawn error:', err.message);
            finish([]);
        });
        // Safety timeout: g++ -v rarely takes >2s
        timer = setTimeout(() => {
            if (!settled) {
                console.warn('[Clangd] getGccIncludePaths: timeout, killing g++');
                try { child.kill(); } catch (e) {}
                finish([]);
            }
        }, 3000);
    });
}

/**
 * Spawn the clangd child process
 */
// The Argument Placeholders setting the running clangd was started with.
let spawnedArgPlaceholders = true;

async function spawnProcess() {
    // 1. Process Leak guard: prevent spawning multiple active processes
    if (clangdProcess) {
        return;
    }

    if (!isEnabled || isPermanentlyDisabled || isShuttingDown) {
        return;
    }

    // The one compiler clangd may run, as an exact path. A project's compile_commands.json names
    // the program; with a `g++*` wildcard, whose `*` stops only at `/`, a Windows path such as
    // `bin/g++x\..\..\evil.exe` would match.
    const detectedDriver = getDetectedCompiler();
    const queryDriverPath = (path.isAbsolute(detectedDriver || '')
        ? detectedDriver
        : path.join(binDir, binName('g++'))).replace(/\\/g, '/');
    // Include paths and language flags are NOT passed here (clangd rejects -I
    // on its command line); they go in the LSP `initialize` request as
    // `fallbackFlags`. --enable-config stays on so a user's own clangd config
    // is still honoured.
    // No --clang-tidy: its checks cost CPU on every reparse and are style
    // advice a compile would never report.
    const flags = [
        // The background index doubles clangd's memory (62 -> 127 MB on a bits/stdc++.h file) and
        // only helps a real project: it stays off until a file has a compile_commands.json.
        ...(wantsBackgroundIndex
            ? ['--background-index', '--background-index-priority=low']
            // Each worker (one per core otherwise) keeps memory of its own; single files need a few.
            : ['--background-index=false', `-j=${Math.max(2, Math.min(4, os.cpus().length))}`]),
        // bundled groups function overloads into a single entry ("assign(…)
        // [3 overloads]") instead of one line per overload — a shorter, less
        // noisy completion list, better suited to competitive programming.
        '--completion-style=bundled',
        '--header-insertion=never',
        // Preambles (~13 MB per open file with bits/stdc++.h) in memory, not as
        // preamble-*.pch in TEMP: clangd is stopped, not asked to exit, when the app
        // closes, so those files were never deleted and filled the disk over time.
        '--pch-storage=memory',
        '--enable-config',
        `--query-driver=${queryDriverPath}`
    ];
    // Passed only to turn them off: without the flag a user's own clangd config
    // (Completion: ArgumentLists) still decides.
    spawnedBackgroundIndex = wantsBackgroundIndex;
    spawnedArgPlaceholders = getArgumentPlaceholdersSetting();
    if (!spawnedArgPlaceholders) flags.push('--function-arg-placeholders=0');

    console.log(`[Clangd] Spawning from ${clangdPath} with flags:`, flags);

    try {
        clangdProcess = spawn(clangdPath, flags, {
            cwd: getSpawnCwd(),
            env: process.env
        });

        // 2. Prevent Stdin Write Crash: catch EPIPE or write errors
        clangdProcess.stdin.on('error', (err) => {
            console.error('[Clangd] Stdin error:', err);
        });

        const parser = new LSPParser((message) => {
            handleMessage(message);
        });

        clangdProcess.stdout.on('data', (chunk) => {
            parser.append(chunk);
        });

        clangdProcess.stderr.on('data', (data) => {
            // stderr carries clangd's own diagnostic logs (preamble build
            // errors, missing headers, etc.) — surfaced only in debug mode
            // to avoid spamming the console in normal use.
            if (process.env.SAMEKO_CLANGD_DEBUG) {
                console.log('[Clangd-stderr]', data.toString());
            }
        });

        clangdProcess.on('error', (err) => {
            console.error('[Clangd] Process error:', err);
        });

        clangdProcess.on('close', (code, signal) => {
            clangdProcess = null;
            isInitialized = false;
            isInitializing = false;
            parser.clear();
            openedDocuments.clear();
            documentText.clear();
            documentRevisions.clear();
            publishedDiagnostics.clear();
            for (const waiters of diagnosticWaiters.values()) {
                for (const w of waiters) { clearTimeout(w.timer); w.resolve(null); }
            }
            diagnosticWaiters.clear();
            for (const key of Object.keys(documentVersions)) {
                delete documentVersions[key];
            }

            if (resolveInitialization) {
                resolveInitialization(false);
                resolveInitialization = null;
            }
            initializationPromise = null;

            for (const [id, pending] of pendingRequests) {
                clearTimeout(pending.timeout);
                pending.reject(new Error('Clangd process closed'));
            }
            pendingRequests.clear();

            if (isShuttingDown || isPermanentlyDisabled) {
                return;
            }

            console.warn(`[Clangd] Process exited (code: ${code}, signal: ${signal})`);

            const now = Date.now();
            crashTimestamps = crashTimestamps.filter(t => now - t < 5 * 60 * 1000);

            if (crashTimestamps.length >= 3) {
                isPermanentlyDisabled = true;
                console.warn('[Clangd] Process crashed more than 3 times within 5 minutes. Disabling Clangd service.');
                return;
            }

            crashTimestamps.push(now);

            restartTimer = setTimeout(() => {
                console.log('[Clangd] Restarting clangd process...');
                spawnProcess();
            }, 2000);
        });

        startLspInitialization();
    } catch (err) {
        console.error('[Clangd] Failed to spawn process:', err);
    }
}

/**
 * Build the shared list of clangd/g++ flags (std, target, includes, extra
 * flags) from the user's compiler settings plus MinGW's system include
 * paths. Mirrors what executor.js actually passes to g++ so clangd's
 * diagnostics/completions (macros, #ifdef branches like -DLOCAL) match real
 * compiles. Sent to clangd as `fallbackFlags`.
 * @param {string[]} includePaths
 * @param {{posixPaths?: boolean}} [opts] - convert `-I` paths to forward
 *   slashes; needed for YAML since backslashes are escape characters there.
 * @returns {string[]}
 */
function buildClangdFlagsList(includePaths, opts = {}) {
    const { cppStandard, extraFlags } = getCompilerSettings();
    // Default to the GNU dialect (matches g++'s own default) rather than
    // strict c++17, preserving prior behavior when the user hasn't picked
    // a standard in Settings. If the user did pick one, mirror it exactly
    // so clangd agrees with the real compile command.
    const stdFlag = cppStandard ? `-std=${cppStandard}` : '-std=gnu++17';
    const toPath = (p) => opts.posixPaths ? p.replace(/\\/g, '/') : p;

    const flags = [stdFlag];
    // The MinGW triple describes the bundled Windows toolchain only. On
    // Linux/macOS clangd's own default target already matches the system g++,
    // and forcing mingw here makes it parse Windows headers that do not exist.
    if (IS_WIN) flags.push('--target=x86_64-w64-mingw32');
    // The live check takes its diagnostics from clangd, so ask for the same
    // warnings the g++ check used; silence the clang-only complaint about a
    // GNU extension that g++ accepts and competitive code uses all the time.
    flags.push('-Wall', '-Wextra', '-Wno-unknown-warning-option', '-Wno-vla-cxx-extension', '-Wno-vla-extension');
    flags.push(...includePaths.flatMap(p => ['-I', toPath(p)]));
    // The bundled testlib.h, as executor.js adds it (competitive/checker.js).
    const testlibDir = testlibIncludeDir();
    if (testlibDir) flags.push('-idirafter', toPath(testlibDir));
    if (extraFlags) {
        flags.push(...splitFlags(extraFlags));
    }
    return flags;
}

// Flags handed to clangd at initialize time. Null until first computed.
let currentFallbackFlags = [];

// Earlier versions wrote the flags to two files instead: compile_flags.txt in
// the app's base directory, and — to cover files saved anywhere else —
// %LOCALAPPDATA%\clangd\config.yaml, which is the machine-wide clangd config
// shared with VS Code, CLion and every other clangd on the PC. That forced a
// MinGW target and our include paths onto unrelated projects. Both are removed
// once; the global one only if it still carries our marker.
const USER_CONFIG_MARKER = '# Managed by Sameko Dev C++';
let legacyFilesCleaned = false;

function getClangdUserConfigPath() {
    let baseDir;
    if (IS_WIN) {
        baseDir = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    } else if (IS_MAC) {
        baseDir = path.join(os.homedir(), 'Library', 'Preferences');
    } else {
        const xdg = process.env.XDG_CONFIG_HOME;
        baseDir = (xdg && path.isAbsolute(xdg)) ? xdg : path.join(os.homedir(), '.config');
    }
    return path.join(baseDir, 'clangd', 'config.yaml');
}

function removeLegacyFlagFiles() {
    if (legacyFilesCleaned) return;
    legacyFilesCleaned = true;
    try {
        const userConfig = getClangdUserConfigPath();
        if (fs.existsSync(userConfig) && fs.readFileSync(userConfig, 'utf-8').startsWith(USER_CONFIG_MARKER)) {
            fs.unlinkSync(userConfig);
            console.log('[Clangd] Removed the global clangd config written by an earlier version');
        }
    } catch (err) {
        console.warn('[Clangd] Could not remove legacy global config:', err.message);
    }
    try {
        // A stale compile_flags.txt here would take precedence over fallbackFlags
        // for untitled tabs (their mock paths live in this directory).
        const flagsFile = path.join(getWritableBasePath(), 'compile_flags.txt');
        if (fs.existsSync(flagsFile)) fs.unlinkSync(flagsFile);
    } catch (_) { }
}

/**
 * Recompute the flags clangd should use (C++ standard, target, MinGW include
 * paths, extra flags from Settings). They take effect when clangd is
 * (re)initialised.
 * @returns {Promise<boolean>} whether the flags changed
 */
async function regenerateCompileFlags() {
    removeLegacyFlagFiles();
    const includePaths = await getGccIncludePaths();
    if (includePaths.length === 0) return false;

    const next = buildClangdFlagsList(includePaths, { posixPaths: true });
    const changed = JSON.stringify(next) !== JSON.stringify(currentFallbackFlags);
    currentFallbackFlags = next;
    return changed;
}

/**
 * Called after the user saves Settings. Recomputes the flags to
 * match the (possibly changed) cppStandard/extraFlags, and cleanly restarts
 * clangd when they changed — fallback flags are only read at initialise time,
 * so without a restart e.g. a new -DLOCAL would not affect completions or
 * diagnostics until the next app launch. Argument Placeholders is a command
 * line flag, so changing it needs a restart too.
 * @returns {Promise<void>}
 */
async function onSettingsChanged() {
    if (!isEnabled || isPermanentlyDisabled) return;
    const flagsChanged = await regenerateCompileFlags();
    const placeholdersChanged = getArgumentPlaceholdersSetting() !== spawnedArgPlaceholders;
    if ((!flagsChanged && !placeholdersChanged) || !clangdProcess) return;

    isShuttingDown = true;
    try {
        clangdProcess.kill('SIGTERM');
    } catch (e) { }
    setTimeout(() => {
        isShuttingDown = false;
        spawnProcess();
    }, 300);
}

/**
 * Initialize the Clangd Service
 */
async function init() {
    if (isPermanentlyDisabled) {
        return;
    }
    const detected = findClangd();
    if (!detected) {
        console.warn('[Clangd] clangd binary not found. Clangd IntelliSense service is disabled.');
        isEnabled = false;
        return;
    }

    clangdPath = detected.clangdPath;
    binDir = detected.binDir;
    isEnabled = true;
    isShuttingDown = false;

    // Query GCC's include paths and compute the flags clangd needs so it
    // can resolve system headers. --query-driver alone does NOT pick up the
    // MinGW include paths on Windows, so they are passed explicitly.
    await regenerateCompileFlags();

    spawnProcess();
}

let startPromise = null;
let wantsBackgroundIndex = false;
let spawnedBackgroundIndex = false;
let indexRestart = null;
const compileDatabaseByDir = new Map();

/** Whether a folder or one of its parents (or their build/) has a compile_commands.json. */
function hasCompileDatabase(dir) {
    if (compileDatabaseByDir.has(dir)) return compileDatabaseByDir.get(dir);
    const parent = path.dirname(dir);
    const found = fs.existsSync(path.join(dir, 'compile_commands.json'))
        || fs.existsSync(path.join(dir, 'build', 'compile_commands.json'))
        || (parent !== dir && hasCompileDatabase(parent));
    compileDatabaseByDir.set(dir, found);
    return found;
}

/** clangd reads this flag only at launch: the first file of a real project restarts it once. */
async function restartWithIndex() {
    const old = clangdProcess;
    isShuttingDown = true;
    await new Promise((resolve) => {
        const timer = setTimeout(resolve, 1500);
        old.once('close', () => { clearTimeout(timer); resolve(); });
        try { old.kill('SIGTERM'); } catch (_) { resolve(); }
    });
    isShuttingDown = false;
    spawnProcess();
    if (initializationPromise) await initializationPromise;
}

/**
 * Start clangd when a C/C++ tab warms it up or when a request needs it.
 * @returns {Promise<void>}
 */
function start() {
    if (!startPromise && !isShuttingDown) startPromise = init();
    return startPromise || Promise.resolve();
}

/**
 * Ensure clangd is initialized and ready to accept requests
 * @returns {Promise<boolean>}
 */
async function ensureReady() {
    if (indexRestart) await indexRestart;
    if (isPermanentlyDisabled || isShuttingDown) return false;
    // Every caller waits for the same start: a second request arriving while the
    // first is still querying g++ would otherwise see "not initializing" and give up.
    await start();
    if (!isEnabled || isPermanentlyDisabled || isShuttingDown) {
        return false;
    }
    if (wantsBackgroundIndex && !spawnedBackgroundIndex && clangdProcess) {
        if (!indexRestart) indexRestart = restartWithIndex().finally(() => { indexRestart = null; });
        await indexRestart;
        if (!isEnabled || isPermanentlyDisabled || isShuttingDown) return false;
    }
    if (isInitialized) {
        return true;
    }
    // 3. EnsureReady Optimization: await the pending initialization promise
    if (isInitializing && initializationPromise) {
        return initializationPromise;
    }
    return false;
}

function prepareProjectIndex(filePath) {
    if (!wantsBackgroundIndex && hasCompileDatabase(path.dirname(filePath))) wantsBackgroundIndex = true;
}

/**
 * Start clangd without making an LSP completion request. With a document, clangd also opens it,
 * so its preamble is built before the first completion.
 * @param {string} [filePath]
 * @param {{filePath: string, content?: string, knownRevision?: number}} [document] knownRevision
 *   instead of the content asks whether clangd still has it
 * @returns {Promise<boolean|{revision: number|null}|{miss: true}>}
 */
async function warmup(filePath, document) {
    if (typeof filePath === 'string' && path.isAbsolute(filePath)) prepareProjectIndex(filePath);
    if (typeof document?.filePath !== 'string'
        || (typeof document.content !== 'string' && !Number.isInteger(document.knownRevision))) return ensureReady();

    const fileUri = getFileUri(document.filePath);
    if (Number.isInteger(document.knownRevision)) {
        if (documentRevisions.get(fileUri) !== document.knownRevision) return { miss: true };
        touchDocument(fileUri);
        return { revision: document.knownRevision };
    }
    const gen = closeGen(fileUri);
    const before = documentRevisions.get(fileUri);
    const pending = {};
    latestWarmups.set(fileUri, pending);
    try {
        const ready = await ensureReady();
        if (!ready || latestWarmups.get(fileUri) !== pending || closeGen(fileUri) !== gen) return { revision: null };
        // A request that came meanwhile has sent a newer text.
        const now = documentRevisions.get(fileUri);
        if (now !== undefined && now !== before) return { revision: null };
        return { revision: syncDocument(fileUri, document.content) };
    } finally {
        if (latestWarmups.get(fileUri) === pending) latestWarmups.delete(fileUri);
    }
}

/**
 * Map file paths (real or unsaved) to absolute file URIs
 * @param {string} filePath 
 * @returns {string}
 */
function getFileUri(filePath) {
    // 5. Path Type Safety: check if filePath is of type 'string'
    if (filePath && typeof filePath === 'string' && path.isAbsolute(filePath)) {
        prepareProjectIndex(filePath);
        return url.pathToFileURL(filePath).href;
    }
    // Handle unsaved files with a stable identifier. Use the provided
    // string (e.g. `tab-1`) directly so the same tab always maps to the
    // same URI — calling didOpen on a fresh random URI each time would
    // wipe clangd's parsed state and make completions stale.
    const id = (filePath && typeof filePath === 'string')
        ? filePath.replace(/[^a-zA-Z0-9-]/g, '_')
        : 'anon';

    const mockPath = path.join(getWritableBasePath(), `temp_untitled_${id}.cpp`);
    return url.pathToFileURL(mockPath).href;
}

/**
 * Synchronize document state with clangd
 * @param {string} fileUri 
 * @param {string} content 
 */
function syncDocument(fileUri, content) {
    touchDocument(fileUri);
    if (!openedDocuments.has(fileUri)) {
        const didOpenParams = {
            textDocument: {
                uri: fileUri,
                languageId: 'cpp',
                version: 1,
                text: content
            }
        };
        sendNotification('textDocument/didOpen', didOpenParams);
        openedDocuments.add(fileUri);
        documentVersions[fileUri] = 1;
        documentText.set(fileUri, content);
        trimDocuments();
        return bumpDocumentRevision(fileUri);
    } else {
        // Hover and repeated completions usually arrive with unchanged text;
        // re-sending it made clangd rebuild the AST for nothing.
        if (documentText.get(fileUri) === content) {
            return documentRevisions.get(fileUri) || bumpDocumentRevision(fileUri);
        }
        documentText.set(fileUri, content);
        documentVersions[fileUri] = (documentVersions[fileUri] || 1) + 1;
        const didChangeParams = {
            textDocument: {
                uri: fileUri,
                version: documentVersions[fileUri]
            },
            contentChanges: [
                {
                    text: content
                }
            ]
        };
        sendNotification('textDocument/didChange', didChangeParams);
        return bumpDocumentRevision(fileUri);
    }
}

/** The document is in use: it becomes the last one trimDocuments() would close. */
function touchDocument(fileUri) {
    if (openedDocuments.delete(fileUri)) openedDocuments.add(fileUri);
}

let trimming = null;
/**
 * Close all but the MAX_OPEN_DOCUMENTS used last. One with unsaved text stays: for an #include of
 * it clangd would read the file instead.
 */
function trimDocuments() {
    if (!trimming) trimming = new Promise(setImmediate).then(closeUnusedDocuments).finally(() => { trimming = null; });
}

async function closeUnusedDocuments() {
    const seen = new Set();
    for (;;) {
        const old = [...openedDocuments].slice(0, -MAX_OPEN_DOCUMENTS).find(uri => !seen.has(uri));
        if (!old) return;
        seen.add(old);
        const text = documentText.get(old);
        let saved = true;   // an untitled tab has no file that another one could include
        try { saved = sameText(await fs.promises.readFile(localPathFromUri(old), 'utf8'), text); } catch (_) { }
        const unused = [...openedDocuments].slice(0, -MAX_OPEN_DOCUMENTS).includes(old);
        if (!saved || !unused || latestCompletions.has(old) || diagnosticWaiters.has(old) || documentText.get(old) !== text) continue;
        if (isEnabled && isInitialized) sendNotification('textDocument/didClose', { textDocument: { uri: old } });
        forgetDocument(old);
    }
}

const sameText = (a, b) => a === b || (typeof b === 'string' && a.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n') === b.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n'));

function forgetDocument(fileUri) {
    openedDocuments.delete(fileUri);
    documentText.delete(fileUri);
    documentRevisions.delete(fileUri);
    publishedDiagnostics.delete(fileUri);
    delete documentVersions[fileUri];
}

/**
 * Tell clangd a document is no longer open so it can drop the AST and
 * preamble it keeps for it. Without this every tab ever shown stayed loaded
 * in clangd for the whole session.
 * @param {string} filePath - same identifier that was used for completions
 */
function closeDocument(filePath) {
    const fileUri = getFileUri(filePath);
    // Even before clangd is ready: a completion waiting in ensureReady() would
    // otherwise open the closed tab's document once initialization finishes.
    closeGeneration.set(fileUri, closeGen(fileUri) + 1);
    latestWarmups.delete(fileUri);
    const completion = latestCompletions.get(fileUri);
    latestCompletions.delete(fileUri);
    if (completion) cancelRequest(completion.id);
    const wasOpen = openedDocuments.has(fileUri);
    if (isEnabled && isInitialized && wasOpen) {
        sendNotification('textDocument/didClose', { textDocument: { uri: fileUri } });
    }
    forgetDocument(fileUri);
}

/**
 * Diagnostics for a document, taken from what clangd publishes after parsing
 * it — no extra compiler process. Resolves with null when clangd is not
 * available or does not answer in time, so the caller can fall back to g++.
 *
 * @param {string} filePath - saved path, or the stable id of an untitled tab
 * @param {string} content
 * @param {number} [timeoutMs=6000]
 * @returns {Promise<Array<{line:number,column:number,endLine:number,endColumn:number,severity:string,message:string,source:string}>|null>}
 */
async function getDiagnostics(filePath, content, timeoutMs = 6000) {
    const fileUri = getFileUri(filePath);
    const gen = closeGen(fileUri);
    // The live check falls back to g++ rather than wait out a slow clangd start
    // (initialize may take up to 15 s); clangd keeps starting in the background.
    let readyTimer;
    const ready = await Promise.race([
        ensureReady(),
        new Promise((resolve) => { readyTimer = setTimeout(() => resolve(false), 3000); }),
    ]);
    clearTimeout(readyTimer);
    if (!ready || closeGen(fileUri) !== gen) return null;

    syncDocument(fileUri, content);
    const items = await waitForDiagnostics(fileUri, documentVersions[fileUri], timeoutMs);
    if (!items) return null;

    const SEVERITY = { 1: 'error', 2: 'warning', 3: 'note' };
    return items
        .filter((d) => SEVERITY[d.severity] && d.range)   // 4 = hint: not shown
        .map((d) => ({
            line: d.range.start.line + 1,
            column: d.range.start.character + 1,
            endLine: d.range.end.line + 1,
            endColumn: d.range.end.character + 1,
            severity: SEVERITY[d.severity],
            message: String(d.message || '').split('\n')[0].replace(/\s*\(fix(es)? available\)\s*$/, ''),
            source: 'clangd'
        }));
}

function waitForDiagnostics(fileUri, wanted, timeoutMs) {
    const cached = publishedDiagnostics.get(fileUri);
    if (cached && cached.version !== null && cached.version >= wanted) {
        return cached.items;
    }
    return new Promise((resolve) => {
        const waiter = { version: wanted, resolve, timer: null };
        waiter.timer = setTimeout(() => {
            const list = (diagnosticWaiters.get(fileUri) || []).filter((w) => w !== waiter);
            if (list.length) diagnosticWaiters.set(fileUri, list); else diagnosticWaiters.delete(fileUri);
            resolve(null);
        }, timeoutMs);
        const list = diagnosticWaiters.get(fileUri) || [];
        list.push(waiter);
        diagnosticWaiters.set(fileUri, list);
    });
}

function localPathFromUri(uri) {
    try {
        return url.fileURLToPath(uri);
    } catch (_) {
        return null;
    }
}

async function getLocations({ filePath, content, position, includeDeclaration }, method) {
    const uri = getFileUri(filePath);
    const gen = closeGen(uri);
    if (!await ensureReady() || closeGen(uri) !== gen) return [];
    syncDocument(uri, content);
    const params = { textDocument: { uri }, position };
    if (method === 'textDocument/references') params.context = { includeDeclaration: !!includeDeclaration };

    try {
        const result = await sendRequest(method, params);
        if (closeGen(uri) !== gen || documentText.get(uri) !== content) return [];
        return (Array.isArray(result) ? result : result ? [result] : []).flatMap(location => {
            const target = location.targetUri || location.uri;
            const file = localPathFromUri(target);
            const range = location.targetSelectionRange || location.range || location.targetRange;
            return file && range ? [{ file, range, current: target === uri }] : [];
        });
    } catch (err) {
        console.error('[Clangd] Navigation request failed:', err);
        return [];
    }
}

async function getCodeActions({ filePath, content, range }) {
    const uri = getFileUri(filePath);
    const gen = closeGen(uri);
    if (!await ensureReady() || closeGen(uri) !== gen) return [];
    syncDocument(uri, content);
    const version = documentVersions[uri];
    const isCurrent = () => closeGen(uri) === gen && documentVersions[uri] === version && documentText.get(uri) === content;
    const items = await waitForDiagnostics(uri, version, 3000);
    if (!items || !isCurrent()) return [];
    // Keep the original diagnostics (including clangd's ID/data) for matching fixes.
    const diagnostics = items.filter(d => d.range &&
        d.range.start.line <= range.end.line && d.range.end.line >= range.start.line);
    if (!diagnostics.length) return [];

    try {
        const result = await sendRequest('textDocument/codeAction', {
            textDocument: { uri },
            range,
            context: { diagnostics, only: ['quickfix'] }
        });
        if (!isCurrent() || !Array.isArray(result)) return [];
        // Apply only complete, same-document text edits. Skip server commands and
        // changes to other files rather than partially applying a workspace edit.
        return result.flatMap(action => {
            if (!action.kind?.startsWith('quickfix') || !action.edit || action.command || action.disabled) return [];
            const { changes, documentChanges } = action.edit;
            let edits;
            if (documentChanges) {
                const doc = documentChanges[0];
                if (documentChanges.length !== 1 || doc?.textDocument?.uri !== uri ||
                    (doc.textDocument.version != null && doc.textDocument.version !== version)) return [];
                edits = doc.edits;
            } else if (changes && Object.keys(changes).length === 1) {
                edits = changes[uri];
            }
            if (!Array.isArray(edits) || !edits.length ||
                !edits.every(edit => edit.range && typeof edit.newText === 'string' && !edit.annotationId)) return [];
            return [{ title: action.title, preferred: action.isPreferred, edits }];
        });
    } catch (err) {
        console.error('[Clangd] Code action request failed:', err);
        return [];
    }
}

/** Sends the document, runs one request on it; null when it closed or changed meanwhile. */
async function requestOnDocument({ filePath, content }, run) {
    const uri = getFileUri(filePath);
    const gen = closeGen(uri);
    if (!await ensureReady() || closeGen(uri) !== gen) return null;
    syncDocument(uri, content);
    const result = await run(uri);
    return closeGen(uri) === gen && documentText.get(uri) === content ? { uri, result } : null;
}

async function getSignatureHelp(request) {
    try {
        const done = await requestOnDocument(request, uri =>
            sendRequest('textDocument/signatureHelp', { textDocument: { uri }, position: request.position }));
        return done ? done.result : null;
    } catch (err) {
        console.error('[Clangd] Signature help failed:', err);
        return null;
    }
}

async function getDocumentSymbols(request) {
    try {
        const done = await requestOnDocument(request, uri =>
            sendRequest('textDocument/documentSymbol', { textDocument: { uri } }));
        return done && Array.isArray(done.result) ? done.result : [];
    } catch (err) {
        console.error('[Clangd] Document symbols failed:', err);
        return [];
    }
}

const RENAME_REFUSED = 'This symbol cannot be renamed.';
const RENAME_OTHER_FILES = 'This symbol is used in other files, so it cannot be renamed here.';

async function prepareRename(request) {
    try {
        const done = await requestOnDocument(request, uri =>
            sendRequest('textDocument/prepareRename', { textDocument: { uri }, position: request.position }));
        const range = done?.result?.range || done?.result;
        return range?.start ? { range } : { error: RENAME_REFUSED };
    } catch (_) {
        return { error: RENAME_REFUSED };
    }
}

/**
 * clangd takes solve() in two solutions for one symbol. Files that each have a main() are programs of
 * their own, so what is in the others is another symbol.
 */
async function areOwnPrograms(uris) {
    for (const uri of uris) {
        let text = documentText.get(uri);
        if (text === undefined) {
            try { text = await fs.promises.readFile(localPathFromUri(uri), 'utf8'); } catch (_) { return false; }
        }
        if (!/^[ \t]*(?:[\w:]+[ \t\r\n]+)*main[ \t]*\(/m.test(text)) return false;
    }
    return true;
}

/** Only edits of this one document are applied: other files may have unsaved text in their tabs. */
async function rename(request) {
    try {
        let declared = null;
        const done = await requestOnDocument(request, async uri => {
            const at = { textDocument: { uri }, position: request.position };
            declared = await sendRequest('textDocument/declaration', at);
            return sendRequest('textDocument/rename', { ...at, newName: request.newName });
        });
        if (!done?.result) return { error: RENAME_REFUSED };
        const { changes, documentChanges } = done.result;
        const groups = documentChanges
            ? documentChanges.map(change => [change.textDocument?.uri, change.edits])
            : Object.entries(changes || {});
        const fold = (target) => {
            const file = localPathFromUri(target) || '';
            return IS_WIN || IS_MAC ? file.toLowerCase() : file;
        };
        const own = groups.filter(([target]) => fold(target) === fold(done.uri));
        // clangd does not list a header's own lines, but it knows that the name is declared there.
        const others = [...groups.map(([target]) => target), ...[declared || []].flat().map(place => place.uri || place.targetUri)]
            .filter(target => fold(target) !== fold(done.uri));
        if (own.length !== 1 || (others.length && !await areOwnPrograms([done.uri, ...others]))) return { error: RENAME_OTHER_FILES };
        const edits = own[0][1];
        if (!Array.isArray(edits) || !edits.every(edit => edit.range && typeof edit.newText === 'string')) {
            return { error: RENAME_REFUSED };
        }
        return { edits };
    } catch (_) {
        return { error: RENAME_REFUSED };
    }
}

/**
 * Fetch autocompletions from clangd
 * @param {string} filePath 
 * @param {string|undefined} content
 * @param {number} line 
 * @param {number} character
 * @param {number|null} [knownRevision] null sends source; a number reuses the acknowledged revision
 */
async function getCompletions(filePath, content, line, character, knownRevision) {
    const tokenMode = knownRevision !== undefined;
    const fileUri = getFileUri(filePath);
    const gen = closeGen(fileUri);
    const request = {};
    const previous = latestCompletions.get(fileUri);
    latestCompletions.set(fileUri, request);
    if (previous) cancelRequest(previous.id);
    const isCurrent = () => latestCompletions.get(fileUri) === request && closeGen(fileUri) === gen;
    const cancelled = () => tokenMode ? { cancelled: true } : [];
    const unavailable = () => tokenMode ? { items: [], isIncomplete: false, revision: null } : [];

    try {
        const ready = await ensureReady();
        if (!isCurrent()) return cancelled();
        if (!ready) return unavailable();

        const revision = requestDocumentRevision(fileUri, content, knownRevision);
        if (revision === null) return tokenMode ? { miss: true } : [];

        const result = await sendRequest('textDocument/completion', {
            textDocument: { uri: fileUri },
            position: { line, character }
        }, request);
        if (!isCurrent() || documentRevisions.get(fileUri) !== revision) return cancelled();
        const items = result ? (Array.isArray(result) ? result : result.items || []) : [];
        if (process.env.SAMEKO_CLANGD_DEBUG) {
            const labels = items.slice(0, 5).map(i => i.label).join(', ');
            console.log(`[Clangd-DBG] completions @${line}:${character} uri=${fileUri} → ${items.length} items [${labels}${items.length > 5 ? ', ...' : ''}]`);
        }
        // clangd caps the list (100 items); isIncomplete tells the editor to ask
        // again as the word grows instead of filtering the first, partial list.
        const completion = { items, isIncomplete: !!(result && !Array.isArray(result) && result.isIncomplete) };
        return tokenMode ? { ...completion, revision } : completion;
    } catch (err) {
        if (!isCurrent()) return cancelled();
        console.error('[Clangd] getCompletions request failed:', err);
        return unavailable();
    } finally {
        if (latestCompletions.get(fileUri) === request) latestCompletions.delete(fileUri);
    }
}

function requestDocumentRevision(fileUri, content, knownRevision) {
    if (knownRevision != null) {
        return documentRevisions.get(fileUri) === knownRevision ? knownRevision : null;
    }
    return typeof content === 'string' ? syncDocument(fileUri, content) : null;
}

/**
 * Fetch hover information from clangd.
 *
 * New callers pass a fifth argument. `null` means that `content` is included
 * and should become the current document; any other value is the revision
 * acknowledged by an earlier request, so the source can stay in main-process
 * state and need not cross the preload boundary again. The four-argument form
 * remains a raw LSP result for older callers.
 *
 * @param {string} filePath
 * @param {string|undefined} content
 * @param {number} line
 * @param {number} character
 * @param {number|null} [knownRevision]
 * @returns {Promise<object|null|{hover:object|null,revision:number|null}|{miss:true}>}
 */
async function getHover(filePath, content, line, character, knownRevision) {
    const tokenMode = knownRevision !== undefined;
    const fileUri = getFileUri(filePath);
    const gen = closeGen(fileUri);
    const ready = await ensureReady();
    if (!ready || closeGen(fileUri) !== gen) {
        return tokenMode ? { hover: null, revision: null } : null;
    }

    const revision = requestDocumentRevision(fileUri, content, knownRevision);
    if (revision === null) return tokenMode ? { miss: true } : null;

    const hoverParams = {
        textDocument: {
            uri: fileUri
        },
        position: {
            line: line,
            character: character
        }
    };

    try {
        const result = await sendRequest('textDocument/hover', hoverParams);
        // Do not let a hover computed for an older document or a closed tab
        // escape after a newer edit/reload has replaced the clangd document.
        const isCurrent = closeGen(fileUri) === gen && documentRevisions.get(fileUri) === revision;
        if (!isCurrent) return tokenMode ? { miss: true } : null;
        return tokenMode ? { hover: result, revision } : result;
    } catch (err) {
        console.error('[Clangd] getHover request failed:', err);
        return tokenMode ? { hover: null, revision: null } : null;
    }
}

/**
 * Clean up/terminate the clangd process
 */
function shutdown() {
    isShuttingDown = true;
    if (restartTimer) {
        clearTimeout(restartTimer);
        restartTimer = null;
    }
    if (clangdProcess) {
        try {
            clangdProcess.kill('SIGTERM');
            const forceKillTimer = setTimeout(() => {
                if (clangdProcess) {
                    clangdProcess.kill('SIGKILL');
                }
            }, 1000);
            clangdProcess.on('close', () => {
                clearTimeout(forceKillTimer);
            });
        } catch (err) {
            console.error('[Clangd] Error during shutdown:', err);
        }
    }
}

/**
 * Get whether clangd is available
 * @returns {boolean}
 */
function isAvailable() {
    return isEnabled && isInitialized && !isPermanentlyDisabled;
}

// Ensure cleanup on before-quit
if (app) {
    app.on('before-quit', () => {
        shutdown();
    });
}

module.exports = {
    init: start,
    warmup,
    getCompletions,
    getHover,
    getDefinition: (request) => getLocations(request, 'textDocument/definition'),
    getReferences: (request) => getLocations(request, 'textDocument/references'),
    getCodeActions,
    getSignatureHelp,
    getDocumentSymbols,
    prepareRename,
    rename,
    getDiagnostics,
    closeDocument,
    shutdown,
    isAvailable,
    onSettingsChanged
};
