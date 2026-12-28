import assert from 'node:assert/strict';
import test from 'node:test';
import { runRc1Probe } from './personal-rc1/run.mjs';

test('M0 personal App recovers a dropped RC1 receipt by its original id after both processes restart', {
  skip: !process.env.DSH_INSTALL_DIR && 'requires an installed RC1 CLI via DSH_INSTALL_DIR',
}, () => {
  const result = runRc1Probe(new URL('./personal-access.mjs', import.meta.url));
  assert.equal(result.paired, true);
  assert.equal(result.busyRejected, true);
  assert.equal(result.usedInviteRejected, true);
  assert.equal(result.visibleSessions, 1);
  assert.equal(result.deniedReads, 1);
  assert.equal(result.deniedWrites, 1);
  assert.equal(result.droppedAccepted, 1);
  assert.equal(result.pendingBeforeRestart, 1);
  assert.equal(result.hostDispatches, 1);
  assert.equal(result.controllerCalls, 1);
  assert.equal(result.targetCalls, 1);
  assert.equal(result.liveText, true);
  assert.equal(result.lookups, 1);
  assert.equal(result.recoveredAccepted, 1);
  assert.equal(result.recoveryWrites, 0);
  assert.equal(result.recoveryCalls, 0);
  assert.equal(result.recoveryPrompts, 0);
  assert.equal(result.recoveredReplies, 1);
  assert.equal(result.otherUnchanged, true);
  assert.equal(result.revoked, true);
  assert.equal(result.offlineRevoked, true);
  assert.equal(result.managedRecords, 0);
  assert.equal(result.remainingListeners, 0);
  assert.equal(result.externalConnections, 0);
  assert.equal(result.cleaned, true);
});
