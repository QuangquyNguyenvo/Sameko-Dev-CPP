/**
 * Sameko Dev C++ IDE - Compiler Executor
 * Handles compilation and execution of C++ programs
 * @module app/services/compiler/executor
 */

'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawn, exec, execFile } = require('child_process');
const { StringDecoder } = require('string_decoder');
const { getDetectedCompiler, getCompilerInfo, getCompilerEnv, getUnbufferObjectPath } = require('./toolchain/detector');
const { ensurePCH } = require('./build-support/pch-manager');
const { ensureLauncher, getLauncherIfReady, launcherEnv, newStatsFile, readStats } = require('./run/run-launcher');
const languages = require('./toolchain/languages');
const { testlibIncludeDir } = require('../competitive/checker');
const { validateCompilerFlags, splitFlags, joinFlags } = require('../../shared/validators');
const { describeExit, describeStartError, startErrorCode } = require('../../shared/exit-codes');
const { blockedStartMessage, EXE_SUFFIX, IS_WIN, IS_MAC, IS_LINUX, ensurePrivateDir, readProcMemoryKB, which, appTempDir, killProcessTree } = require('../../shared/platform');

let runningProcess = null;
let runningRunId;
let activeCompilerProcess = null;

let runningMemoryPollInterval = null;
/** @type {((chars: number) => void)|null} - the running program's output flow control, fed by acks */
let runningOutputAck = null;

const MAX_BUILD_ARTIFACTS = 30;

/** @type {Function|null} - Callback for file watcher mtime update */
let updateFileWatcherMtimeCallback = null;

/** @type {Function|null} - Callback for sending messages to renderer */
let sendToRendererCallback = null;

function setFileWatcherCallback(callback) {
    updateFileWatcherMtimeCallback = callback;
}

function setSendToRendererCallback(callback) {
    sendToRendererCallback = callback;
}

function cleanupOldBuildArtifacts(buildsDir) {
    try {
        if (!fs.existsSync(buildsDir)) return;
        // buildsDir is app-owned (<temp>/cpp-ide-builds) and only ever holds
        // compiler output: `<name>.exe` on Windows, extension-less `<name>` on POSIX.
        const isArtifact = (name) => (IS_WIN
            ? name.toLowerCase().endsWith('.exe')
            : path.extname(name) === '');
        const artifacts = fs.readdirSync(buildsDir, { withFileTypes: true })
            .filter((e) => e.isFile() && isArtifact(e.name));
        if (artifacts.length <= MAX_BUILD_ARTIFACTS) return;

        const entries = artifacts
            .map((e) => {
                const fullPath = path.join(buildsDir, e.name);
                const stat = fs.statSync(fullPath);
                return { fullPath, mtimeMs: stat.mtimeMs };
            })
            .sort((a, b) => b.mtimeMs - a.mtimeMs);

        for (const item of entries.slice(MAX_BUILD_ARTIFACTS)) {
            try {
                fs.unlinkSync(item.fullPath);
            } catch (_) { }
        }
    } catch (_) { }
}

// Last good build per output path: { key, size, mtimeMs, warnings, buildId }. In memory
// only, so the first build after a restart always runs the compiler.
const buildCache = new Map();

// Every executable this session built successfully. One that is missing afterwards was not
// "never compiled": something removed it, nearly always an antivirus quarantining it.
const builtThisSession = new Set();

function wasBuiltThisSession(exePath) {
    return !!exePath && builtThisSession.has(exePath);
}

/** The error for Run when its executable does not exist. */
function missingExeMessage(exePath) {
    if (wasBuiltThisSession(exePath)) {
        return `The program built a moment ago is gone: an antivirus most likely quarantined it. Add this folder to its exclusions: ${path.dirname(exePath)}`;
    }
    return 'Executable not found. Please compile first.';
}

// Node's code for a spawn Windows refused: "UNKNOWN" is what an antivirus block looks like.
const SPAWN_BLOCKED = new Set(['UNKNOWN', 'EACCES', 'EPERM']);

/** The error for a program (or the run launcher) that could not be spawned at all. */
function startFailureMessage(err, file) {
    if (err && SPAWN_BLOCKED.has(err.code)) {
        return blockedStartMessage(path.dirname(file));
    }
    return `Could not start the program: ${err && err.message ? err.message : err}`;
}

/** The launcher could not start the program: tell the user why, and where the build folder is. */
function reportStartError(winError, exePath) {
    sendToRenderer('system-message', { type: 'error', message: describeStartError(winError) });
    const folder = path.dirname(exePath);
    sendToRenderer('system-message', { type: 'info', message: IS_WIN ? `Windows error ${winError}. Build folder: ${folder}` : `Error ${startErrorCode(winError).replace(/^error /, '')}. Build folder: ${folder}` });
}

// Flags that make a build read files the cache key cannot see. `-Wl,--stack=N` and macOS's
// `-Wl,-stack_size,0xN` (the Large Stack setting) read nothing, so they keep the build cacheable.
const UNCACHEABLE_FLAG = /^(-I|-iquote|-isystem|-idirafter|-include|-imacros|-L|-l(?!stdc\+\+exp$)|-Wl,(?!--stack=\d+$|-stack_size,0x[0-9a-f]+$)|-Wa,|-Wp,|-T|-B|-specs|--sysroot|@)/;

/**
 * Hash of everything that decides the output of this build, or null when the
 * build also reads inputs the hash cannot see: a local header (`#include "x.h"`,
 * or `<x.h>` found next to the source through `-I <dir>`), or a user flag that
 * adds include/library paths, linker scripts or response files.
 */
function buildCacheKey(compilerExe, args, content, dir, extraInputs = []) {
    // A quoted include is a local file the key cannot see, except the bundled testlib.h
    // (checkers, generators) when no testlib.h of the user's is next to the source: its text
    // is fixed, and its size and time go into the key.
    let testlibStamp = '';
    for (const inc of content.match(/#\s*include\s*"[^"]*"/g) || []) {
        const name = inc.slice(inc.indexOf('"') + 1, -1).trim();
        if (name !== 'testlib.h' || fs.existsSync(path.join(dir, name))) return null;
        const bundled = testlibIncludeDir();
        if (!bundled) return null;
        try {
            const st = fs.statSync(path.join(bundled, name));
            testlibStamp = `${st.size}:${st.mtimeMs}`;
        } catch (_) { return null; }
    }
    // `#include MACRO`, `#include_next`, `#import` and `#embed` read files whose
    // name or content the key cannot follow.
    if (/#\s*(?:include\s*[^\s<"]|include_next\b|import\b|embed\b)/.test(content)) return null;
    const angleIncludes = content.match(/#\s*include\s*<[^>]+>/g) || [];
    for (const inc of angleIncludes) {
        const name = inc.slice(inc.indexOf('<') + 1, -1).trim();
        if (fs.existsSync(path.join(dir, name))) return null;
    }
    // args holds `-I <dir>` itself; only flags after it come from the user.
    const userArgs = args.slice(args.indexOf('-pipe') + 1);
    if (userArgs.some((a) => UNCACHEABLE_FLAG.test(a))) return null;
    // A bare operand (helper.cpp, lib.o, libx.a, -x/-o values) is another input
    // whose content the key does not see: no cache. The shim object is ours.
    const known = new Set(extraInputs);
    if (userArgs.some((a) => a && !a.startsWith('-') && !known.has(a))) return null;
    let compilerStamp = '';
    try {
        const st = fs.statSync(compilerExe);
        compilerStamp = `${st.size}:${st.mtimeMs}`;
    } catch (_) { return null; }
    return crypto.createHash('sha1')
        .update(JSON.stringify([compilerExe, compilerStamp, args, content, testlibStamp]))
        .digest('hex');
}

/** The cached build for this key, if its executable is still the one we wrote. */
function reusableBuild(outputPath, key) {
    const entry = buildCache.get(outputPath);
    if (!entry || entry.key !== key) return null;
    try {
        const st = fs.statSync(outputPath);
        if (st.size === entry.size && st.mtimeMs === entry.mtimeMs) return entry;
    } catch (_) { }
    buildCache.delete(outputPath);
    return null;
}

function rememberBuild(outputPath, key, warnings) {
    try {
        const st = fs.statSync(outputPath);
        // This identity is deliberately opaque: the renderer only needs to know that the
        // exact artifact it compiled is still the one being tested. A new real build gets a
        // new identity; validated cache hits retain the identity stored here.
        const buildId = crypto.randomBytes(16).toString('hex');
        buildCache.set(outputPath, { key, size: st.size, mtimeMs: st.mtimeMs, warnings: warnings || '', buildId });
        return buildId;
    } catch (_) {
        return null;
    }
}

function sanitizeUserFlags(flags, content) {
    const tokens = splitFlags(flags);
    const hasMain = /\b(?:int\s+)?main\s*\(/.test(content);
    const hasWinMain = /\b(?:w)?WinMain\s*\(/.test(content);

    if (hasMain && !hasWinMain) {
        const hadMwindows = tokens.includes('-mwindows');
        const sanitized = tokens.filter((f) => f !== '-mwindows');
        return {
            flags: joinFlags(sanitized),
            removedMwindows: hadMwindows
        };
    }

    return {
        flags: joinFlags(tokens),
        removedMwindows: false
    };
}

/**
 * Terminate every process whose executable is exactly `exePath` (Windows).
 * The path travels through an environment variable, so nothing from a file
 * name is ever interpolated into a command line.
 * @param {string} exePath
 * @returns {Promise<void>}
 */
function killProcessesByExePath(exePath) {
    return new Promise((resolve) => {
        const script = '$p = $env:SAMEKO_KILL_EXE; '
            + 'Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($p)) -ErrorAction SilentlyContinue | '
            + 'Where-Object { $_.Path -eq $p } | Stop-Process -Force -ErrorAction SilentlyContinue';
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
            env: { ...process.env, SAMEKO_KILL_EXE: exePath },
            windowsHide: true,
            timeout: 5000
        }, () => resolve());
    });
}

/**
 * Send message to renderer if callback is set
 * @param {string} channel
 * @param {*} data
 */
function sendToRenderer(channel, ...args) {
    if (sendToRendererCallback) {
        sendToRendererCallback(channel, ...args);
    }
}

/** Stops the compiler that is running, of any language. The compile then ends as cancelled. */
function cancelCompile() {
    const compiler = activeCompilerProcess;
    activeCompilerProcess = null;
    // g++ removes its temporary files when it is asked to stop, which only POSIX can do.
    if (compiler) { try { if (IS_WIN) killProcessTree(compiler); else compiler.kill(); } catch (_) { } }
    languages.cancelBuild();
    return compiler;
}

/**
 * Stop whatever the previous request left running: a compiler, another language's
 * build, the running program (releasing executable locks) and a live syntax check.
 * @returns {Promise<void>}
 */
async function cancelActiveWork() {
    const compiler = cancelCompile();
    if (compiler && compiler.exitCode === null && compiler.signalCode === null) {
        console.log(`[Compile] Cancelled previous active compilation`);
        // Its programs must be gone before the next build writes the same files.
        await new Promise(done => { compiler.once('exit', done); setTimeout(done, 500); });
    }

    // Terminate any running process and release executable locks
    stopProcess();

    try {
        const syntax = require('../syntax');
        syntax.cancelSyntaxCheck();
    } catch (e) { }
}

/**
 * The file to compile: `filePath`, or a temp file if no filePath provided (unsaved file).
 * @returns {{ actualFilePath: string, usingTempFile: boolean }} usingTempFile is true only
 *   for an untitled C++ tab.
 */
function resolveSourceFile({ filePath, content, untitledId, untitledExt }) {
    let actualFilePath = filePath;
    let usingTempFile = false;

    if (!filePath) {
        const tempDir = appTempDir('cpp-ide');
        if (!fs.existsSync(tempDir)) {
            ensurePrivateDir(tempDir);
        }
        // One source (and so one .exe) per untitled tab: building another untitled
        // tab must not replace the program Run Only starts for this one.
        const tag = String(untitledId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
        const ext = String(untitledExt || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        if (ext && languages.languageOfFile('x.' + ext)) {
            // An untitled tab of another language: its own folder, so the file can be named as its
            // compiler wants (Java: after the public class).
            const javaClass = ext === 'java' && (String(content).match(/\bpublic\s+(?:final\s+|abstract\s+)*class\s+([A-Za-z_$][\w$]*)/) || [])[1];
            const folder = path.join(tempDir, `untitled-${tag || 'tab'}`);
            fs.mkdirSync(folder, { recursive: true });
            actualFilePath = path.join(folder, `${javaClass || 'Main'}.${ext}`);
        } else {
            actualFilePath = path.join(tempDir, tag ? `temp_code-${tag}.cpp` : 'temp_code.cpp');
            usingTempFile = true;
        }
    }
    return { actualFilePath, usingTempFile };
}

/** OPTIMIZATION: Only write file if different */
function writeSourceIfChanged(actualFilePath, content) {
    let needsWrite = true;
    try {
        if (fs.existsSync(actualFilePath)) {
            const existingContent = fs.readFileSync(actualFilePath, 'utf-8');
            if (existingContent === content) {
                needsWrite = false;
            }
        }
    } catch (e) { }

    if (needsWrite) {
        fs.writeFileSync(actualFilePath, content, 'utf-8');
        if (updateFileWatcherMtimeCallback) {
            updateFileWatcherMtimeCallback(actualFilePath);
        }
    }
}

/**
 * Python, Java, Kotlin, Rust, Go, Pascal, JavaScript: their own compiler, found on the machine
 * (languages.js).
 */
async function buildOtherLanguage(language, actualFilePath, content, startTime) {
    const built = await languages.build(language, { src: actualFilePath, content, startTime });
    if (built.success && built.outputPath && !languages.isRunFile(built.outputPath)) builtThisSession.add(built.outputPath);
    return built;
}

/**
 * Where the executable goes, creating the builds folder.
 * @returns {{ buildsDir: string, outputPath: string }}
 */
function outputPathFor(actualFilePath, usingTempFile, variant) {
    const baseName = path.basename(actualFilePath, path.extname(actualFilePath));

    // Use system temp directory for compiler output.
    // On POSIX `temp` is the shared /tmp, so the dir is both per-user
    // (appTempDir) and private (0700).
    const buildsDir = appTempDir('cpp-ide-builds');
    if (!fs.existsSync(buildsDir)) {
        ensurePrivateDir(buildsDir);
    }
    // Tag the artifact with a hash of the full source path: every contest has
    // an A.cpp, and two of them used to share (and overwrite) one A.exe.
    const outputTag = usingTempFile
        ? ''
        : '-' + crypto.createHash('sha1').update(IS_LINUX ? path.resolve(actualFilePath) : path.resolve(actualFilePath).toLowerCase()).digest('hex').slice(0, 8);
    const variantTag = ['judge', 'debug-test', 'checks', 'profile'].includes(variant) ? '-' + variant : '';
    const outputPath = path.join(buildsDir, baseName + outputTag + variantTag + EXE_SUFFIX);
    return { buildsDir, outputPath };
}

/**
 * ===== MULTI-FILE PROJECT SUPPORT (fast lookup) =====
 * `#include "x.h"` also compiles a sibling x.cpp/.c/.cc/.cxx.
 * @returns {{ sourceFiles: string[], linkedFiles: string[] }}
 */
function findProjectSources(actualFilePath, dir, content, usingTempFile, singleFileMode) {
    let sourceFiles = [actualFilePath];
    let linkedFiles = [];

    if (!usingTempFile && !singleFileMode) {
        try {
            if (content.includes('#include "')) {
                const includedHeaders = includedHeaderBases(content);
                if (includedHeaders.size > 0) {
                    const currentBase = path.basename(actualFilePath).toLowerCase();
                    const seen = new Set();
                    for (const base of includedHeaders) {
                        const candidate = siblingSourceFor(base, dir, currentBase, seen);
                        if (candidate) {
                            sourceFiles.push(candidate);
                            linkedFiles.push(path.basename(candidate));
                        }
                    }
                }
            }
        } catch (e) { }
    }
    return { sourceFiles, linkedFiles };
}

/** Lowercased base names (no extension) of every `#include "..."` in the source. */
function includedHeaderBases(content) {
    const includeRegex = /#include\s*"([^"]+)"/g;
    let match;
    const includedHeaders = new Set();
    while ((match = includeRegex.exec(content)) !== null) {
        const headerBase = path.basename(match[1], path.extname(match[1])).toLowerCase();
        if (headerBase) includedHeaders.add(headerBase);
    }
    return includedHeaders;
}

/** The first existing `<base>.{cpp,c,cc,cxx}` in `dir`, other than the current file; recorded in `seen`. */
function siblingSourceFor(base, dir, currentBase, seen) {
    const sourceExts = ['.cpp', '.c', '.cc', '.cxx'];
    for (const ext of sourceExts) {
        const candidate = path.join(dir, base + ext);
        const candidateName = (base + ext).toLowerCase();
        if (candidateName === currentBase) continue;
        if (seen.has(candidateName)) continue;

        if (fs.existsSync(candidate)) {
            seen.add(candidateName);
            return candidate;
        }
    }
    return null;
}

/**
 * Resolve flags FIRST so PCH uses the same flags as compilation: drop -mwindows from a
 * console program and add the default standard when none is given.
 */
function resolveFlags(flags, content) {
    let resolvedFlags = flags;
    if (flags) {
        const sanitized = sanitizeUserFlags(flags, content);
        resolvedFlags = sanitized.flags;

        if (sanitized.removedMwindows) {
            sendToRenderer('system-message', {
                type: 'warning',
                message: 'Ignored -mwindows for console program (main). Use WinMain if you need GUI subsystem.'
            });
        }

        const flagsArr = splitFlags(resolvedFlags);
        const hasStdFlag = flagsArr.some(f => f.startsWith('-std='));
        if (!hasStdFlag) {
            // Inject default standard so PCH and compilation match
            resolvedFlags = '-std=c++17 ' + resolvedFlags;
        }
    } else {
        resolvedFlags = '-std=c++17 -O0 -w';
    }
    return resolvedFlags;
}

/** The realtime-output shim object, built on POSIX when missing. */
async function resolveUnbufferObject(realtimeOutput) {
    let unbufferObj = getUnbufferObjectPath();
    if (!unbufferObj && !IS_WIN && realtimeOutput !== false) {
        unbufferObj = await require('./build-support/unbuffer-shim').ensureUnbufferObject(getDetectedCompiler() || 'g++');
    }
    return unbufferObj;
}

/**
 * The compiler and its argument list (everything but PCH).
 * @returns {{ args: string[], compilerExe: string, compilerInfo: Object }}
 */
function buildCompilerCommand({ sourceFiles, outputPath, dir, unbufferObj, realtimeOutput, resolvedFlags, content, useLLD }) {
    // `#include "testlib.h"` (checkers, generators): the bundled copy, after every other
    // include folder so a testlib.h next to the source wins (competitive/checker.js). Before
    // '-pipe': flags after it are the user's, and buildCacheKey treats those as uncacheable.
    const testlibDir = testlibIncludeDir();
    const args = [
        ...sourceFiles,
        '-o', outputPath,
        '-I', dir,
        ...(testlibDir ? ['-idirafter', testlibDir] : []),
        '-pipe'
    ];

    // Link the realtime-output shim (unit-buffers std::cout/cerr) so program
    // output appears line-by-line in the terminal. Skipped when the user
    // disables it for max throughput on heavy competitive-programming output.
    if (unbufferObj && realtimeOutput !== false) {
        args.push(unbufferObj);
    }

    // Apply resolved flags
    args.push(...splitFlags(resolvedFlags));

    // Link libstdc++exp for C++23/C++26 experimental stdlib features (such as std::print, std::println, <stacktrace>)
    const isCpp23Or26 = /-std=(c\+\+|gnu\+\+)(23|26|2b|2c)/.test(resolvedFlags) || /#include\s*<print>|#include\s*<stacktrace>/.test(content);
    if (isCpp23Or26 && !args.includes('-lstdc++exp')) {
        args.push('-lstdc++exp');
    }

    const compilerExe = getDetectedCompiler() || 'g++';
    const compilerInfo = getCompilerInfo();

    // LLD Linker support
    if (useLLD !== false && compilerInfo.hasLLD) {
        args.push('-fuse-ld=lld');
    }

    // Strip only when optimization enabled to keep debug builds faster
    const hasOptimization = /(^|\s)-O(1|2|3|s|fast)(\s|$)/.test(resolvedFlags);
    if (hasOptimization) {
        args.push('-s');
    }
    return { args, compilerExe, compilerInfo };
}

/** The `linker` field of a successful result. */
function linkerName(useLLD, compilerInfo) {
    return (useLLD !== false && compilerInfo.hasLLD) ? 'LLD' : null;
}

/** The result for a build reused from the cache. */
function cachedBuildResult({ cached, outputPath, compilerInfo, useLLD, startTime, linkedFiles }) {
    console.log(`[Compile] Unchanged, reusing ${outputPath}`);
    builtThisSession.add(outputPath);
    return {
        success: true,
        cached: true,
        message: 'Compilation successful!',
        outputPath,
        warnings: cached.warnings,
        compiler: compilerInfo.name,
        linker: linkerName(useLLD, compilerInfo),
        time: Date.now() - startTime,
        linkedFiles,
        ...(cached.buildId ? { buildId: cached.buildId } : {})
    };
}

/** Release file lock on target output executable if it exists */
async function releaseOutputFile(outputPath) {
    if (fs.existsSync(outputPath)) {
        try {
            fs.unlinkSync(outputPath);
        } catch (e) {
            if (IS_WIN) {
                // Something still holds the file — typically a previous run in an
                // external terminal, which we have no handle for. Terminate only
                // processes whose image IS this exact file, never by name alone.
                await killProcessesByExePath(outputPath);
                try {
                    fs.unlinkSync(outputPath);
                } catch (_) { }
            }
        }
    }
}

/** PCH optimization - use resolvedFlags so PCH matches actual compilation */
async function applyPCH(args, resolvedFlags, content, noBuildCache) {
    const pch = (!noBuildCache && content.includes('bits/stdc++.h'))
        ? await ensurePCH(resolvedFlags, (msg) => sendToRenderer('system-message', msg))
        : { ready: false };

    if (pch.ready) {
        args.push('-I', pch.pchSubDir);
        args.push('-include', 'stdc++.h');
        console.log(`[Compile] Using PCH from: ${pch.pchSubDir}`);
    }
}

/** The result for a compiler that exited with `code` != 0. */
function compileFailureResult({ code, stderr, compilerExe, compileTime, linkedFiles }) {
    // Apple Clang answers to "g++" on macOS but ships no <bits/stdc++.h> (#58).
    if (IS_MAC && compilerExe === '/usr/bin/g++' && /bits\/stdc\+\+\.h'? file not found/.test(stderr)) {
        stderr += '\nApple Clang (/usr/bin/g++) has no <bits/stdc++.h>. Run "brew install gcc" in Terminal: '
            + 'Sameko switches to Homebrew GCC by itself once it is installed.\n';
    }

    return {
        success: false,
        error: stderr || `Compilation failed with code ${code}`,
        outputPath: null,
        time: compileTime,
        linkedFiles: linkedFiles
    };
}

/** The result for a compiler that could not start. */
function compilerStartErrorResult(err, compilerExe) {
    let errorMessage = err.message;
    if (err.code === 'ENOENT') {
        const hint = IS_WIN ? 'Please ensure the bundled compiler is available or install MinGW/TDM-GCC.'
            : IS_MAC ? 'Run "brew install gcc" in Terminal, then restart the app.'
                : 'Install it, for example with "sudo apt install g++ gdb", then restart the app.';
        errorMessage = `Compiler not found: ${compilerExe}\n\n${hint}`;
        console.error(`[Compile] ENOENT - Compiler not found at: ${compilerExe}`);
    }
    return {
        success: false,
        error: errorMessage,
        outputPath: null
    };
}

/**
 * Spawn the compiler and turn its exit into a CompileResult. It becomes the active
 * compile, so a newer request can cancel it.
 */
function runCompiler({ compilerExe, args, dir, startTime, cacheKey, outputPath, compilerInfo, useLLD, linkedFiles }) {
    const env = getCompilerEnv();

    return new Promise((resolve) => {
        const compiler = spawn(compilerExe, args, { cwd: dir, env: env });
        activeCompilerProcess = compiler;

        let stderr = '';

        // GCC quotes names with ‘ ’ (UTF-8): decode across chunk boundaries.
        compiler.stderr.setEncoding('utf8');
        compiler.stderr.on('data', (data) => {
            stderr += data;
        });

        compiler.on('close', (code) => {
            // Unset if it's still us
            if (activeCompilerProcess === compiler) {
                activeCompilerProcess = null;
            } else {
                // Return cancelled state if we were killed by newer compile
                return resolve({
                    success: false,
                    cancelled: true,
                    error: 'Compilation cancelled by new request.',
                    outputPath: null,
                    time: Date.now() - startTime
                });
            }

            const compileTime = Date.now() - startTime;
            console.log(`[Compile] Finished in ${compileTime}ms (exit code: ${code})`);

            if (code !== 0) {
                resolve(compileFailureResult({ code, stderr, compilerExe, compileTime, linkedFiles }));
            } else {
                const buildId = cacheKey ? rememberBuild(outputPath, cacheKey, stderr) : null;
                builtThisSession.add(outputPath);
                resolve({
                    success: true,
                    message: 'Compilation successful!',
                    outputPath: outputPath,
                    warnings: stderr || '',
                    compiler: compilerInfo.name,
                    linker: linkerName(useLLD, compilerInfo),
                    time: compileTime,
                    linkedFiles: linkedFiles,
                    ...(buildId ? { buildId } : {})
                });
            }
        });

        compiler.on('error', (err) => {
            if (activeCompilerProcess === compiler) activeCompilerProcess = null;
            resolve(compilerStartErrorResult(err, compilerExe));
        });
    });
}

/**
 * Compile C++ source code
 *
 * @param {Object} options
 * @param {string|null} options.filePath - Source file path (null for unsaved)
 * @param {string} options.content - Source code content
 * @param {string} [options.flags] - Compiler flags
 * @param {string} [options.variant] - Use a separate artifact for judge, debug-test, checks or profile.
 * @returns {Promise<import('../../shared/types').CompileResult>}
 */
async function compile({ filePath, content, flags, useLLD, noBuildCache = false, singleFileMode = false, realtimeOutput = true, untitledId = '', untitledExt = '', variant = '' }) {
    const startTime = Date.now();

    const flagsCheck = validateCompilerFlags(flags);
    if (!flagsCheck.valid) {
        return {
            success: false,
            error: `${flagsCheck.error}. Check your Additional Compile Flags in Settings > Compiler.`,
            outputPath: null,
            time: Date.now() - startTime
        };
    }

    await cancelActiveWork();

    const { actualFilePath, usingTempFile } = resolveSourceFile({ filePath, content, untitledId, untitledExt });
    writeSourceIfChanged(actualFilePath, content);

    // An untitled tab is another language when its name says so (untitledExt), else C++.
    const language = usingTempFile ? null : languages.languageOfFile(actualFilePath);
    if (language) return buildOtherLanguage(language, actualFilePath, content, startTime);

    const dir = path.dirname(actualFilePath);
    const { buildsDir, outputPath } = outputPathFor(actualFilePath, usingTempFile, variant);
    const { sourceFiles, linkedFiles } = findProjectSources(actualFilePath, dir, content, usingTempFile, singleFileMode);
    const resolvedFlags = resolveFlags(flags, content);
    const unbufferObj = await resolveUnbufferObject(realtimeOutput);
    const { args, compilerExe, compilerInfo } = buildCompilerCommand({
        sourceFiles, outputPath, dir, unbufferObj, realtimeOutput, resolvedFlags, content, useLLD
    });

    // Nothing that decides the output changed since the last good build of this
    // file: reuse the executable instead of spending ~0.7 s on an identical one.
    const cacheKey = noBuildCache ? null : buildCacheKey(compilerExe, args, content, dir, unbufferObj ? [unbufferObj] : []);
    const cached = cacheKey && reusableBuild(outputPath, cacheKey);
    if (cached) return cachedBuildResult({ cached, outputPath, compilerInfo, useLLD, startTime, linkedFiles });
    buildCache.delete(outputPath);

    // Prune only when a real build is needed. Cached builds should not pay the
    // synchronous directory scan/stat cost on every compile request.
    cleanupOldBuildArtifacts(buildsDir);
    await releaseOutputFile(outputPath);
    await applyPCH(args, resolvedFlags, content, noBuildCache);

    console.log(`[Compile] Command: ${compilerExe} ${args.join(' ')}`);
    return runCompiler({ compilerExe, args, dir, startTime, cacheKey, outputPath, compilerInfo, useLLD, linkedFiles });
}

/**
 * Run compiled executable in an external terminal window.
 * Dispatches to a per-platform implementation; Windows keeps the original
 * `start /wait cmd /c` behaviour untouched.
 *
 * @param {Object} options
 * @param {string} options.exePath - Path to executable
 * @param {string} [options.cwd] - Working directory
 * @returns {Promise<import('../../shared/types').RunResult>}
 */
async function runExternal({ exePath, cwd }) {
    if (!exePath || !fs.existsSync(exePath)) {
        return { success: false, error: missingExeMessage(exePath) };
    }

    let command;
    try {
        command = languages.runCommand(exePath, { interactive: true });
    } catch (err) {
        return { success: false, error: err.message };
    }
    const workingDir = cwd || path.dirname(exePath);
    const env = { ...getCompilerEnv(), ...command.env };
    const startTime = Date.now();

    if (IS_WIN) return runExternalWindows({ command, workingDir, env, startTime });
    if (IS_MAC) return runExternalMac({ command, workingDir, env, startTime });
    return runExternalLinux({ command, workingDir, env, startTime });
}

/** Env vars that carry the program path (and an interpreter's arguments) into the external console. */
const WIN_RUN_EXE_VAR = 'SAMEKO_RUN_EXE';
const WIN_RUN_ARGS_VAR = 'SAMEKO_RUN_ARGS';

/**
 * Build the cmd.exe command line for the external console run on Windows.
 *
 * The program path is NOT part of the text: it travels in the
 * `SAMEKO_RUN_EXE` env var and the inner cmd (`/v:on`) reads it with delayed
 * expansion (`!SAMEKO_RUN_EXE!`). Delayed expansion runs after cmd has parsed
 * `&`, `|`, `^`, `%`, `(` ... and its result is never re-parsed, so a file
 * named `a&calc&.exe` or `a%PATH%.exe` is just a file name. The outer cmd
 * runs with `/v:off`, so it never expands the `!...!` itself, even when the
 * user enabled DelayedExpansion in the registry. Both use `/d` (no AutoRun).
 *
 * The arguments of an interpreted program (python, java) travel the same way in
 * `SAMEKO_RUN_ARGS`, already quoted for the program's command line; they are only
 * referenced when there are some (an undefined `!VAR!` stays as literal text).
 *
 * @param {{ pause?: boolean, newWindow?: boolean, withArgs?: boolean }} [opts] - tests turn off
 *   the final `pause` and the new window so they do not block.
 * @returns {string} the argument for `cmd.exe /d /v:off /s /c "<here>"`
 */
function buildWindowsRunnerCommand({ pause = true, newWindow = true, withArgs = false } = {}) {
    const inner = [
        'cls',
        `"!${WIN_RUN_EXE_VAR}!"${withArgs ? ` !${WIN_RUN_ARGS_VAR}!` : ''}`,
        'echo.',
        'echo.',
        'echo --------------------------------',
        'echo Program finished. Press any key to close...',
        ...(pause ? ['pause >nul'] : []),
    ].join(' & ');
    return `start "" ${newWindow ? '' : '/b '}/wait cmd /d /v:on /c "${inner}"`;
}

/** One argument quoted for a Windows command line (the CRT's rules: backslashes before a quote double). */
function quoteWindowsArg(arg) {
    const a = String(arg);
    if (a && !/[\s"]/.test(a)) return a;
    return '"' + a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
}

/**
 * Windows implementation: open a dedicated console window, wait until it closes.
 * @returns {Promise<import('../../shared/types').RunResult>}
 */
async function runExternalWindows({ command, workingDir, env, startTime }) {
    const exePath = command.file;
    const exeName = path.basename(exePath);
    const withArgs = command.args.length > 0;
    let peakMemoryKB = 0;
    let memoryPollInterval = null;

    // Open in a dedicated external CMD window and wait for it to fully close.
    // `start /wait` keeps this outer cmd alive until the window is closed.
    const externalShell = spawn(process.env.ComSpec || 'cmd.exe',
        ['/d', '/v:off', '/s', '/c', `"${buildWindowsRunnerCommand({ withArgs })}"`], {
            cwd: workingDir,
            env: { ...env, [WIN_RUN_EXE_VAR]: exePath, ...(withArgs ? { [WIN_RUN_ARGS_VAR]: command.args.map(quoteWindowsArg).join(' ') } : {}) },
            windowsHide: false,
            windowsVerbatimArguments: true,
            stdio: 'ignore',
        });

    // Windows-only: on POSIX the program runs as a grandchild of the terminal
    // emulator (see phase-05), so we have no reliable pid to sample. External
    // runs therefore report peakMemoryKB = 0 on Linux/macOS by design.
    // By image name, so not for an interpreter: every python.exe on the machine would count.
    const pollExternalMemory = () => {
        if (process.platform !== 'win32' || command.interpreted) return;
        // execFile, not exec: the name may contain `&` / `%`, so no shell.
        execFile('tasklist', ['/FI', `IMAGENAME eq ${exeName}`, '/FO', 'CSV', '/NH'],
            { windowsHide: true }, (err, stdout) => {
            if (err || !stdout) return;

            const rows = String(stdout)
                .split(/\r?\n/)
                .map((r) => r.trim())
                .filter((r) => r && !/^INFO:/i.test(r));

            for (const row of rows) {
                const match = row.match(/"([0-9][0-9.,\s]*)\s*K"/i);
                if (!match) continue;
                const memKB = parseInt(match[1].replace(/[,\.\s]/g, ''), 10);
                if (!Number.isNaN(memKB) && memKB > peakMemoryKB) {
                    peakMemoryKB = memKB;
                }
            }
        });
    };

    if (process.platform === 'win32') {
        pollExternalMemory();
        memoryPollInterval = setInterval(pollExternalMemory, 500);
    }

    externalShell.on('exit', () => {
        if (memoryPollInterval) {
            clearInterval(memoryPollInterval);
            memoryPollInterval = null;
        }

        const execTime = Date.now() - startTime;
        sendToRenderer('process-external-exit', {
            executionTime: execTime,
            peakMemoryKB
        });
    });

    externalShell.on('error', () => {
        if (memoryPollInterval) {
            clearInterval(memoryPollInterval);
            memoryPollInterval = null;
        }
    });

    sendToRenderer('process-external-started');
    return { success: true, external: true, message: 'Running in external terminal' };
}

/**
 * Build the shell script that a POSIX terminal emulator will execute: run the
 * program, show the exit code, then wait for a keypress so the window does not
 * vanish instantly.
 *
 * Paths are single-quoted (with `'` escaped as `'\''`) so spaces, `$`, backticks
 * and double quotes in the path are all inert.
 *
 * @param {string} exePath
 * @param {string} workingDir
 * @param {string[]} [args] - an interpreter's arguments (python3 /path/a.py)
 * @returns {string}
 */
function buildPosixRunnerScript(exePath, workingDir, args = []) {
    const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
    return [
        '#!/usr/bin/env bash',
        '# self-delete: the file stays readable via the open fd while bash runs it',
        'rm -f -- "$0"',
        `cd ${q(workingDir)} || exit 1`,
        'clear',
        [exePath, ...args].map(q).join(' '),
        'CODE=$?',
        'echo',
        'echo "--------------------------------"',
        'echo "Program finished (exit code: $CODE). Press ENTER to close..."',
        'read -r _',
    ].join('\n') + '\n';
}

/** Remove leftover runner scripts (crash / terminal killed before self-delete). */
function sweepStaleRunnerScripts() {
    try {
        const dir = os.tmpdir();
        const cutoff = Date.now() - 6 * 60 * 60 * 1000;   // 6h
        for (const name of fs.readdirSync(dir)) {
            if (!/^sameko-run-.*\.(sh|command)$/.test(name)) continue;
            const full = path.join(dir, name);
            try {
                if (fs.statSync(full).mtimeMs < cutoff) fs.unlinkSync(full);
            } catch (_) { }
        }
    } catch (_) { }
}

// Ordered by "most likely to be installed AND behaves correctly".
// `waits: true`  -> the spawned process stays alive until the window closes
//                   => child 'exit' is a trustworthy end-of-run signal.
// `waits: false` -> it forks immediately; we must NOT treat 'exit' as end-of-run.
const LINUX_TERMINALS = [
    { bin: 'konsole', waits: true, args: (s) => ['--nofork', '-e', 'bash', s] },
    { bin: 'gnome-terminal', waits: true, args: (s) => ['--wait', '--', 'bash', s] },
    { bin: 'xterm', waits: true, args: (s) => ['-e', 'bash', s] },
    { bin: 'alacritty', waits: true, args: (s) => ['-e', 'bash', s] },
    { bin: 'wezterm', waits: true, args: (s) => ['start', '--', 'bash', s] },
    { bin: 'kitty', waits: true, args: (s) => ['bash', s] },
    { bin: 'xfce4-terminal', waits: true, args: (s) => ['--disable-server', '-x', 'bash', s] },
    { bin: 'mate-terminal', waits: false, args: (s) => ['--', 'bash', s] },
    { bin: 'tilix', waits: false, args: (s) => ['-e', `bash ${s}`] },
    { bin: 'foot', waits: true, args: (s) => ['bash', s] },
    // These hand the window to a running instance, so their process ending says nothing.
    { bin: 'ptyxis', waits: false, args: (s) => ['--new-window', '-x', `bash '${s.replace(/'/g, "'\\''")}'`] },
    { bin: 'kgx', waits: false, args: (s) => ['--', 'bash', s] },
    { bin: 'ghostty', waits: false, args: (s) => ['-e', 'bash', s] },
    // Debian's generic alternative — LAST on purpose: it may resolve to
    // gnome-terminal, whose `-e` is deprecated/removed in newer versions, so we
    // only reach for it when nothing above exists.
    { bin: 'x-terminal-emulator', waits: false, args: (s) => ['-e', 'bash', s] },
];

/** @returns {{bin:string, waits:boolean, args:Function}|null} */
function findLinuxTerminal() {
    for (const t of LINUX_TERMINALS) {
        if (which(t.bin)) return t;
    }
    return null;
}

/**
 * Linux implementation — write a runner script to tmp, hand it to whichever
 * terminal emulator is installed.
 * @returns {Promise<import('../../shared/types').RunResult>}
 */
async function runExternalLinux({ command, workingDir, env, startTime }) {
    sweepStaleRunnerScripts();

    const term = findLinuxTerminal();
    if (!term) {
        return {
            success: false,
            error: 'No terminal emulator found. Install one of: gnome-terminal, konsole, ptyxis, foot, xterm — '
                + 'or turn off "Run in external terminal" in Settings.',
        };
    }

    const scriptPath = path.join(os.tmpdir(), `sameko-run-${process.pid}-${Date.now()}.sh`);
    try {
        fs.writeFileSync(scriptPath, buildPosixRunnerScript(command.file, workingDir, command.args), { mode: 0o700 });
    } catch (err) {
        return { success: false, error: `Failed to prepare runner script: ${err.message}` };
    }

    let child;
    try {
        // spawn (not exec) — no shell, so no quoting problems with the args array.
        child = spawn(term.bin, term.args(scriptPath), { cwd: workingDir, env });
    } catch (err) {
        try { fs.unlinkSync(scriptPath); } catch (_) { }
        return { success: false, error: `Failed to launch ${term.bin}: ${err.message}` };
    }

    child.on('error', (err) => {
        console.warn(`[Run] external terminal error (${term.bin}):`, err.message);
        try { fs.unlinkSync(scriptPath); } catch (_) { }
        // Let the UI leave "running" state instead of hanging forever.
        sendToRenderer('process-external-exit', { executionTime: Date.now() - startTime, peakMemoryKB: 0 });
    });

    child.on('exit', () => {
        // NOTE: do NOT unlink scriptPath here — forking terminals fire 'exit'
        // immediately and the script would vanish before bash reads it. The script
        // deletes itself (`rm -f -- "$0"`); sweepStaleRunnerScripts() is the backstop.
        if (!term.waits) return;   // meaningless timing for forking terminals
        sendToRenderer('process-external-exit', {
            executionTime: Date.now() - startTime,
            peakMemoryKB: 0,       // no reliable pid through the terminal — see phase-04 4B
        });
    });

    sendToRenderer('process-external-started');
    if (!term.waits) {
        // The terminal detached; we will never learn when the program ends.
        // Tell the UI right away so it doesn't sit in "running" forever.
        sendToRenderer('process-external-exit', { executionTime: 0, peakMemoryKB: 0 });
    }
    return { success: true, external: true, message: `Running in external terminal (${term.bin})` };
}

/**
 * macOS implementation — hand a .command script to Terminal.app. `open` returns
 * immediately, so there is no reliable exit signal.
 * @returns {Promise<import('../../shared/types').RunResult>}
 */
async function runExternalMac({ command, workingDir, env, startTime }) {
    sweepStaleRunnerScripts();
    const scriptPath = path.join(os.tmpdir(), `sameko-run-${process.pid}-${Date.now()}.command`);
    try {
        fs.writeFileSync(scriptPath, buildPosixRunnerScript(command.file, workingDir, command.args), { mode: 0o700 });
    } catch (err) {
        return { success: false, error: `Failed to prepare runner script: ${err.message}` };
    }
    const child = spawn('open', ['-a', 'Terminal', scriptPath], { cwd: workingDir, env });
    child.on('error', () => { try { fs.unlinkSync(scriptPath); } catch (_) { } });

    sendToRenderer('process-external-started');
    sendToRenderer('process-external-exit', { executionTime: 0, peakMemoryKB: 0 });
    return { success: true, external: true, message: 'Running in external terminal' };
}

/**
 * Run compiled executable
 *
 * @param {Object} options
 * @param {string} options.exePath - Path to executable
 * @param {string} [options.cwd] - Working directory
 * @param {string} [options.runId] - Renderer run identity for output and lifecycle events
 * @param {string} [options.initialInput] - Text to send when stdin opens
 * @returns {Promise<import('../../shared/types').RunResult>}
 */
async function run({ exePath, cwd, runId, initialInput }) {
    if (!exePath || !fs.existsSync(exePath)) {
        return { success: false, error: missingExeMessage(exePath) };
    }

    // "Run only" pressed while a program is still running: never orphan it.
    stopProcess();

    const workingDir = cwd || path.dirname(exePath);
    const runStartTime = Date.now();
    let peakMemoryKB = 0;

    const env = getCompilerEnv();

    // Windows: run through the native launcher when it is available. It
    // reports the exact wall time and peak memory of the program itself, so no
    // sampling is needed (see run-launcher.js).
    // A Python/Java/Node program is its interpreter plus arguments (languages.js); C++ is the exe.
    let command;
    try {
        command = languages.runCommand(exePath, { interactive: true });
    } catch (err) {
        return { success: false, error: err.message };
    }
    const runEnv = { ...env, ...command.env };

    // Linux measures memory and gives Large Stack only through the launcher: wait for its first build.
    if (IS_LINUX) await ensureLauncher();
    const launcher = getLauncherIfReady();
    const statsFile = launcher ? newStatsFile() : null;

    try {
        runningProcess = launcher
            ? spawn(launcher, command.args.length ? [statsFile, command.file, '0', '0', ...command.args] : [statsFile, exePath],
                { cwd: workingDir, env: { ...runEnv, ...launcherEnv() }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: !IS_WIN })
            : spawn(command.file, command.args, { cwd: workingDir, env: runEnv, stdio: ['pipe', 'pipe', 'pipe'], detached: !IS_WIN });
    } catch (err) {
        // Windows refused to create the process. Node throws ("spawn UNKNOWN") instead of
        // emitting 'error': an antivirus block, or a file that is not a program. The renderer
        // showed "Error invoking remote method 'run'" for it.
        readStats(statsFile);
        console.warn('[Run] spawn failed:', err && err.message);
        return { success: false, error: startFailureMessage(err, launcher || exePath) };
    }

    const child = runningProcess;
    runningRunId = runId;
    const pid = child.pid;

    // Memory polling. Windows: `tasklist` (instantaneous working set, so we
    // keep the running max). Linux: /proc/<pid>/status VmHWM, which IS the
    // kernel-tracked peak — one successful read is enough.
    const pollMemory = () => {
        if (!runningProcess || !pid) return;
        if (IS_WIN) {
            exec(`tasklist /FI "PID eq ${pid}" /FO CSV /NH`, (err, stdout) => {
                if (!err && stdout) {
                    const match = stdout.match(/"([0-9][0-9.,\s]*)\s*K"/i);
                    if (match) {
                        const memKB = parseInt(match[1].replace(/[,.\s]/g, ''), 10);
                        if (memKB > peakMemoryKB) {
                            peakMemoryKB = memKB;
                        }
                    }
                }
            });
        } else {
            const memKB = readProcMemoryKB(pid);   // VmHWM on Linux; 0 on macOS
            if (memKB > peakMemoryKB) peakMemoryKB = memKB;
        }
    };

    // Start memory polling. On Windows each sample spawns `tasklist` (~150 ms),
    // so the first one is delayed: a typical short run finishes before it and
    // is no longer slowed down by a sampler that could not have reported
    // anything for it anyway. Linux reads /proc, which is cheap.
    if (pid && IS_LINUX) pollMemory();
    if (pid && !launcher && (IS_WIN || IS_LINUX)) {
        runningMemoryPollInterval = setInterval(pollMemory, IS_WIN ? 500 : 100);
    }

    // Program output reaches the terminal as fast as the terminal can draw it, and no faster.
    // - No timer. The old 30 ms one fired every ~47 ms on Windows' 15.6 ms clock: a game redrawing
    //   at 60 FPS showed ~21, and every reply to typed input came ~35 ms late.
    // - One batch in flight at a time: output goes out on the next turn of the loop (setImmediate)
    //   when xterm has processed everything sent before, which the renderer acknowledges
    //   (process-output-ack). What arrives meanwhile waits here and goes out as one batch, so a
    //   lone line or a game's frame is sent at once, and a flood becomes one message per round
    //   trip instead of one per pipe read.
    // - Past PAUSE_CHARS of backlog the pipes pause and the program blocks in write(): a
    //   `while (1) cout << ...` flood runs at the speed xterm draws instead of freezing the window
    //   (#105), and nothing is dropped. The old fixed 1 MB/s budget also slowed a program that
    //   printed a few MB, and its Time grew to seconds.
    const OUTPUT_BATCH = 256 * 1024;   // chars per message at most
    const PAUSE_CHARS = 256 * 1024;    // backlog here that pauses the pipes
    // A renderer that never acknowledges (reloaded, broken) must not stall the program forever:
    // after this long without an ack the next batch goes out anyway.
    const ACK_TIMEOUT_MS = 2000;

    // StringDecoder keeps a multi-byte UTF-8 character that straddles two
    // chunks intact (plain toString() turned it into two replacement chars).
    const outDecoder = new StringDecoder('utf8');
    const errDecoder = new StringDecoder('utf8');

    let pendingOut = '';
    let pendingErr = '';
    let flushQueued = null;
    let ackTimer = null;
    let unacked = 0;          // chars sent that xterm has not processed yet
    let paused = false;
    let outputChunks = 0;

    const backlog = () => pendingOut.length + pendingErr.length;

    const setPaused = (value) => {
        if (paused === value) return;
        paused = value;
        for (const stream of [child.stdout, child.stderr]) {
            if (!stream || stream.destroyed) continue;
            if (value) stream.pause(); else stream.resume();
        }
    };

    const clearAckTimer = () => {
        if (ackTimer) { clearTimeout(ackTimer); ackTimer = null; }
    };

    // Send the next batch once the last one is processed (everything at once when `all`: the
    // program has exited).
    const flush = (all = false) => {
        if (flushQueued) { clearImmediate(flushQueued); flushQueued = null; }
        // Stopped (or replaced by a newer run): its backlog must not reach the
        // terminal of the next program.
        if (runningProcess !== child) {
            pendingOut = '';
            pendingErr = '';
            clearAckTimer();
            return;
        }
        if (!all && unacked > 0) {
            if (!ackTimer) {
                ackTimer = setTimeout(() => {
                    ackTimer = null;
                    unacked = 0;
                    flush();
                }, ACK_TIMEOUT_MS);
            }
            return;
        }
        let budget = all ? Infinity : OUTPUT_BATCH;
        if (pendingOut) {
            const part = pendingOut.length > budget ? pendingOut.slice(0, budget) : pendingOut;
            pendingOut = pendingOut.slice(part.length);
            budget -= part.length;
            unacked += part.length;
            outputChunks++;
            sendToRenderer('process-output', part, runId);
        }
        if (pendingErr && budget > 0) {
            const part = pendingErr.length > budget ? pendingErr.slice(0, budget) : pendingErr;
            pendingErr = pendingErr.slice(part.length);
            unacked += part.length;
            outputChunks++;
            sendToRenderer('process-error', part, runId);
        }
        if (backlog() < PAUSE_CHARS) setPaused(false);
    };

    const scheduleFlush = () => {
        if (backlog() >= PAUSE_CHARS) setPaused(true);
        if (!flushQueued) flushQueued = setImmediate(flush);
    };

    const onOutputAck = (chars) => {
        unacked = Math.max(0, unacked - chars);
        if (unacked > 0) return;
        clearAckTimer();
        if (backlog() > 0) scheduleFlush();
    };
    runningOutputAck = onOutputAck;

    child.stdout.on('data', (data) => {
        pendingOut += outDecoder.write(data);
        scheduleFlush();
    });

    child.stderr.on('data', (data) => {
        pendingErr += errDecoder.write(data);
        scheduleFlush();
    });

    let finished = false;
    const finish = () => {
        if (finished) return;
        finished = true;
        pendingOut += outDecoder.end();
        pendingErr += errDecoder.end();
        // Emit whatever is left before signalling exit — unless the user
        // pressed Stop, in which case the backlog is discarded on purpose.
        if (runningProcess === child) flush(true);
        if (flushQueued) { clearImmediate(flushQueued); flushQueued = null; }
        clearAckTimer();
        if (runningOutputAck === onOutputAck) runningOutputAck = null;
        pendingOut = '';
        pendingErr = '';
        // Only forget the process if it is still the current one — a newer
        // run() may already have replaced it (and owns the poll timer now).
        if (runningProcess === child) {
            if (runningMemoryPollInterval) {
                clearInterval(runningMemoryPollInterval);
                runningMemoryPollInterval = null;
            }
            runningProcess = null;
            runningRunId = undefined;
            return true;
        }
        return false;
    };

    child.on('close', (code, signal) => {
        const wasCurrent = finish();
        const stats = readStats(statsFile); // also removes the file
        // A process stopped by the user already reported 'process-stopped'.
        if (!wasCurrent) return;
        // The launcher could not start the program (it exits 126): say why instead of a bare 126.
        if (stats && Number.isFinite(stats.startError)) reportStartError(stats.startError, exePath);
        const timed = stats && Number.isFinite(stats.wallMs) ? stats : null;
        sendToRenderer('process-exit', {
            runId,
            outputChunks,
            code,
            signal: signal || null,               // POSIX: a crash is a signal, code is null
            crash: describeExit(code, signal),    // what a crash code means (exit-codes.js)
            executionTime: timed ? Math.round(timed.wallMs) : Date.now() - runStartTime,
            cpuTime: timed ? Math.round(timed.cpuMs) : null,
            peakMemoryKB: timed ? timed.peakKB : peakMemoryKB
        });
    });

    child.on('error', (err) => {
        // A failed spawn emits no usable 'close': report an exit so the UI
        // does not stay in "Running".
        if (!finish()) return;
        readStats(statsFile);
        outputChunks++;
        sendToRenderer('process-error', `Could not start the program: ${err && err.message ? err.message : err}\n`, runId);
        // "spawn UNKNOWN" is what Node says when an antivirus blocks the file it starts.
        if (err && SPAWN_BLOCKED.has(err.code)) {
            sendToRenderer('system-message', { type: 'error', message: startFailureMessage(err, launcher || exePath) });
        }
        sendToRenderer('process-exit', { runId, outputChunks, code: -1, executionTime: Date.now() - runStartTime, cpuTime: null, peakMemoryKB: 0 });
    });

    // Send initial signal
    // A fast exit may close the pipe while the initial input is still queued.
    child.stdin.on('error', () => { });
    sendToRenderer('process-started', runId);
    if (typeof initialInput === 'string') sendInput(initialInput);
    return { success: true, started: true, pid };
}

/**
 * Send input to running process
 * @param {string} input
 * @returns {{success: boolean, error?: string}}
 */
function sendInput(input) {
    if (runningProcess && runningProcess.stdin && !runningProcess.stdin.destroyed) {
        if (runningProcess.stdin.writableEnded) return { success: false, error: 'Input is closed', closed: true };
        runningProcess.stdin.write(input + '\n');
        return { success: true };
    }
    return { success: false, error: 'No running process' };
}

/**
 * End of input (EOF) for the running process, as a judge gives after the test: a loop like
 * `while (cin >> x)` then ends. Pending writes are flushed first.
 * @returns {{success: boolean, error?: string}}
 */
function closeInput() {
    const stdin = runningProcess && runningProcess.stdin;
    if (!stdin || stdin.destroyed) return { success: false, error: 'No running process' };
    if (!stdin.writableEnded) stdin.end();
    return { success: true };
}

/**
 * Stream a file into the running process's stdin, a chunk at a time, so a large test input
 * never passes through the renderer. stdin stays open afterwards, as with typed input.
 * @param {string} filePath
 * @returns {Promise<{success: boolean, bytes?: number, error?: string}>}
 */
function sendInputFile(filePath, runId) {
    const child = runningProcess;
    if (!child || !child.stdin || child.stdin.destroyed || (runId !== undefined && runId !== runningRunId)) {
        return Promise.resolve({ success: false, error: 'No running process' });
    }
    return new Promise((resolve) => {
        let bytes = 0;
        let last = 0x0a;
        const stream = fs.createReadStream(filePath);
        stream.on('data', (chunk) => { bytes += chunk.length; last = chunk[chunk.length - 1]; });
        stream.on('error', (err) => resolve({ success: false, error: err.message }));
        stream.on('end', () => {
            // Like typed input, the last line ends with a newline.
            if (last !== 0x0a && !child.stdin.destroyed) child.stdin.write('\n');
            resolve({ success: true, bytes });
        });
        // The program may exit before reading everything; that is not an error.
        child.stdin.once('error', () => { });
        stream.pipe(child.stdin, { end: false });
    });
}

/**
 * Size, line count and the first lines of a test input file, for its preview. Only the first
 * maxBytes are decoded; lines are counted on the raw bytes.
 * @param {string} filePath
 * @param {number} [maxBytes]
 * @returns {Promise<{success: boolean, size?: number, lines?: number, head?: string, error?: string}>}
 */
async function inputFileInfo(filePath, maxBytes = 4096) {
    try {
        const { size } = await fs.promises.stat(filePath);
        let lines = 0;
        let last = 0x0a;
        let head = Buffer.alloc(0);
        await new Promise((resolve, reject) => {
            const stream = fs.createReadStream(filePath, { highWaterMark: 1 << 20 });
            stream.on('data', (chunk) => {
                if (head.length < maxBytes) head = Buffer.concat([head, chunk.subarray(0, maxBytes - head.length)]);
                for (let i = chunk.indexOf(0x0a); i !== -1; i = chunk.indexOf(0x0a, i + 1)) lines++;
                last = chunk[chunk.length - 1];
            });
            stream.on('error', reject);
            stream.on('end', resolve);
        });
        if (size && last !== 0x0a) lines++;
        return { success: true, size, lines, truncated: size > head.length, head: head.toString('utf8').replace(/�$/, '') };
    } catch (err) {
        return { success: false, error: err.message };
    }
}

/**
 * Stop the program started by run(), if any.
 *
 * Kills ONLY the process this module spawned, by its PID while we still hold
 * the handle (so the PID cannot have been recycled). It used to also run
 * `taskkill /im <name>.exe`, which terminated every process on the machine
 * with that image name — a source file called explorer.cpp took the Windows
 * shell down with it.
 * @returns {boolean} whether a process was actually stopped
 */
function stopProcess() {
    const child = runningProcess;
    if (!child) return false;
    const runId = runningRunId;
    runningProcess = null;
    runningRunId = undefined;
    runningOutputAck = null;

    if (runningMemoryPollInterval) {
        clearInterval(runningMemoryPollInterval);
        runningMemoryPollInterval = null;
    }

    const pid = child.pid;
    // Windows: /t takes the whole tree, in case the program spawned children.
    if (IS_WIN && pid && child.exitCode === null) {
        execFile('taskkill', ['/pid', String(pid), '/f', '/t'], { windowsHide: true }, () => { });
    }

    // Tear the pipes down first so no buffered output arrives after "Stopped".
    // macOS and Linux run the program in its own process group: the whole group goes, or the
    // program (or a child it forked) would outlive the launcher.
    try { if (child.stdin) child.stdin.destroy(); } catch (_) { }
    try { if (child.stdout) child.stdout.destroy(); } catch (_) { }
    try { if (child.stderr) child.stderr.destroy(); } catch (_) { }
    try { if (!IS_WIN) killProcessTree(child); else child.kill('SIGKILL'); } catch (_) { }

    sendToRenderer('process-stopped', runId);
    return true;
}

/**
 * The renderer's terminal has processed `chars` more of the running program's output (xterm's
 * write callback). Once everything sent is processed, the next batch goes out (see run()). An ack
 * for an earlier run is ignored.
 * @param {string} runId
 * @param {number} chars
 */
function ackOutput(runId, chars) {
    if (!runningOutputAck || runId !== runningRunId || !(chars > 0)) return;
    runningOutputAck(chars);
}

module.exports = {
    compile,
    run,
    runExternal,
    sendInput,
    closeInput,
    sendInputFile,
    inputFileInfo,
    stopProcess,
    cancelCompile,
    ackOutput,
    wasBuiltThisSession,
    setFileWatcherCallback,
    setSendToRendererCallback,
    buildWindowsRunnerCommand,   // exported for tests
};
