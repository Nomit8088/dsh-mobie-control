import assert from 'node:assert/strict';
import test from 'node:test';
import { runBotProbe } from './personal-bot/run.mjs';

test('B01–03 real terminal QR, personal WSS and Mastra recover one lost Bot terminal across two fresh processes', {
  skip: process.env.CETUS_TEST_LAN_INTERFACE === undefined && 'opt in with CETUS_TEST_LAN_INTERFACE=0',
}, () => {
  const result = runBotProbe();
  assert.ok(result.qrDecoded && result.pinRejected && result.paired && result.liveText);
  assert.equal(result.modelCalls, 1);
  assert.equal(result.tools, 0);
  assert.equal(result.unresolved, 1);
  assert.equal(result.recoveryModelCalls, 0);
  assert.equal(result.recoveryWrites, 0);
  assert.equal(result.originalLookups, 1);
  assert.equal(result.historyMessages, 2);
  assert.ok(result.restored && result.receiptMatched && result.revoked && result.cleaned);
  assert.equal(result.externalConnections, 0);
  assert.equal(result.remainingListeners, 0);
});
