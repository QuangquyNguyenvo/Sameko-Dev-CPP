'use strict';

const companionServer = require('./companion-server');
const batchTester = require('./batch-tester');
const testRuns = require('./test-runs');

module.exports = {
    // Companion Server
    startServer: companionServer.startServer,
    stopServer: companionServer.stopServer,
    getServerStatus: companionServer.getStatus,
    openExtensionPage: companionServer.openExtensionPage,
    setOnProblemReceived: companionServer.setOnProblemReceived,
    setOnFocusWindow: companionServer.setOnFocusWindow,
    // Sameko Companion extension (/sameko/v1/*, extension-bridge.js)
    configureBridge: companionServer.configureBridge,
    getBridge: companionServer.getBridge,
    CC_PORT: companionServer.CC_PORT,

    // Batch Tester
    runTest: batchTester.runTest,
    runBatchTests: batchTester.runBatchTests,
    stopTestRun: testRuns.stopTestRun,
    readTestOutput: (request) => require('./test-output-store').getStore().readForView(request || {}),
    normalizeOutput: batchTester.normalizeOutput,
};
