'use strict';

const { createHash } = require('crypto');
const fs = require('fs').promises;
const path = require('path');
const { writeFileAtomic } = require('../../shared/fs-atomic');

const MAX_CACHE_BYTES = 128 * 1024;
const DISCOVERY_ENV = [
    'PATH', 'Path', 'CPATH', 'CPLUS_INCLUDE_PATH', 'C_INCLUDE_PATH', 'OBJC_INCLUDE_PATH',
    'COMPILER_PATH', 'LIBRARY_PATH', 'GCC_EXEC_PREFIX', 'SDKROOT', 'MACOSX_DEPLOYMENT_TARGET',
];

/** Capture the cache key before discovery so a compiler replacement invalidates the result. */
async function gccIncludeCacheKey(compiler, cwd) {
    if (!path.isAbsolute(compiler)) return null;
    try {
        const stat = await fs.stat(compiler);
        if (!stat.isFile()) return null;
        const identity = [1, compiler, cwd, stat.size, stat.mtimeMs, stat.ctimeMs, stat.ino,
            ...DISCOVERY_ENV.map(name => process.env[name] || '')];
        return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
    } catch (_) {
        return null;
    }
}

function validPaths(paths) {
    return Array.isArray(paths) && paths.length > 0
        && paths.every(entry => typeof entry === 'string' && path.isAbsolute(entry));
}

async function readGccIncludePathsCache(file, key) {
    if (!key) return null;
    try {
        const stat = await fs.stat(file);
        if (!stat.isFile() || stat.size > MAX_CACHE_BYTES) return null;
        const data = await fs.readFile(file);
        if (data.length > MAX_CACHE_BYTES) return null;
        const entry = JSON.parse(data.toString('utf8'));
        return entry?.key === key && validPaths(entry.paths) ? entry.paths : null;
    } catch (_) {
        return null;
    }
}

async function writeGccIncludePathsCache(file, key, paths) {
    if (!key || !validPaths(paths)) return;
    const data = JSON.stringify({ key, paths });
    if (Buffer.byteLength(data) > MAX_CACHE_BYTES) return;
    await writeFileAtomic(file, data);
}

module.exports = { gccIncludeCacheKey, readGccIncludePathsCache, writeGccIncludePathsCache };
