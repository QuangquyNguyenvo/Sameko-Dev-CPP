'use strict';

const companionServer = require('./companion-server');
const batchTester = require('./batch-tester');
const testRuns = require('./test-runs');

module.exports = {
    // Companion Server
    startServer: companionServer.startServer,
    openExtensionPage: companionServer.openExtensionPage,
    setOnProblemReceived: companionServer.setOnProblemReceived,
    setOnFocusWindow: companionServer.setOnFocusWindow,
    // Sameko Companion extension (/sameko/v1/*, extension-bridge.js)
    configureBridge: companionServer.configureBridge,
    getBridge: companionServer.getBridge,

    // Batch Tester
    runTest: batchTester.runTest,
    stopTestRun: testRuns.stopTestRun,
    readTestOutput: (request) => require('./test-output-store').getStore().readForView(request || {}),
};
