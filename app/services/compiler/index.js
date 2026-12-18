/**
 * Sameko Dev C++ IDE - Compiler Services Index
 * Re-exports all compiler service modules
 * @module app/services/compiler
 */

'use strict';

const detector = require('./toolchain/detector');
const warmup = require('./build-support/warmup');
const pchManager = require('./build-support/pch-manager');
const executor = require('./executor');

const runLauncher = require('./run/run-launcher');

module.exports = {
    ensureRunLauncher: runLauncher.ensureLauncher,
    // Detector
    detectCompiler: detector.detectCompiler,
    getCompilerVersion: detector.getCompilerVersion,
    getDetectedCompiler: detector.getDetectedCompiler,
    getCompilerInfo: detector.getCompilerInfo,
    getCompilerBinDir: detector.getCompilerBinDir,
    getCompilerEnv: detector.getCompilerEnv,
    getBasePath: detector.getBasePath,
    getResourcesPath: detector.getResourcesPath,

    // Warmup
    performCompilerWarmup: warmup.performCompilerWarmup,
    quickWarmup: warmup.quickWarmup,

    // PCH Manager
    ensurePCH: pchManager.ensurePCH,
    getPCHKey: pchManager.getPCHKey,
    cleanPCHCache: pchManager.cleanPCHCache,
    getPCHDir: pchManager.getPCHDir,

    // Executor
    compile: executor.compile,
    run: executor.run,
    runExternal: executor.runExternal,
    sendInput: executor.sendInput,
    closeInput: executor.closeInput,
    sendInputFile: executor.sendInputFile,
    inputFileInfo: executor.inputFileInfo,
    stopProcess: executor.stopProcess,
    ackOutput: executor.ackOutput,
    isProcessRunning: executor.isProcessRunning,
    getRunningProcess: executor.getRunningProcess,
    setFileWatcherCallback: executor.setFileWatcherCallback,
    setSendToRendererCallback: executor.setSendToRendererCallback,
};
