import assert from 'node:assert/strict';
import test from 'node:test';
import { runRc1Probe } from './personal-rc1/run.mjs';

test('M0 App pairs from a locally decoded QR and resumes the real private RC1 WSS listener', {
  skip: process.env.CETUS_TEST_LAN_INTERFACE === undefined && 'opt in with CETUS_TEST_LAN_INTERFACE=0',
}, () => {
  assert.equal(process.env.CETUS_TEST_LAN_INTERFACE, '0');
  const result = runRc1Probe(new URL('./personal-lan/roundtrip.mjs', import.meta.url));
  assert.equal(result.qrDecoded, true);
  assert.equal(result.pinRejected, true);
  assert.equal(result.paired, true);
  assert.equal(result.visibleSessions, 1);
  assert.equal(result.visibleFiles, 2);
  assert.equal(result.fileBoundsChecked, true);
  assert.equal(result.exportBytes, 262161);
  assert.equal(result.fileWindows, 3);
  assert.equal(result.changedFileRefused, true);
  assert.equal(result.liveText, true);
  assert.equal(result.targetCalls, 1);
  assert.equal(result.restoredListener, true);
  assert.equal(result.recoveredAccepted, 1);
  assert.equal(result.recoveredReplies, 1);
  assert.equal(result.recoveryCalls, 0);
  assert.equal(result.recoveryWrites, 0);
  assert.equal(result.otherUnchanged, true);
  assert.equal(result.revoked, true);
  assert.equal(result.externalConnections, 0);
  assert.equal(result.remainingListeners, 0);
  assert.equal(result.cleaned, true);
});
