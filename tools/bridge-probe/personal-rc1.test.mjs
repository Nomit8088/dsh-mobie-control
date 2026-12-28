import assert from 'node:assert/strict';
import test from 'node:test';
import { runRc1Probe } from './personal-rc1/run.mjs';

test('M0 RC1 admits one marked prompt, streams its controlled reply and reopens both JSONL sessions', {
  skip: !process.env.DSH_INSTALL_DIR && 'requires an installed RC1 CLI via DSH_INSTALL_DIR',
}, () => {
  const result = runRc1Probe();
  assert.equal(result.dsh, '0.4.0-rc.1');
  assert.equal(result.cordis, '4.3.0');
  assert.equal(result.backend, 'session-persistence-jsonl');
  assert.equal(result.initialSessions, 0);
  assert.equal(result.seedCalls, 2);
  assert.equal(result.sessions, 2);
  assert.equal(result.materialized, 2);
  assert.equal(result.stableSessionIdentities, 2);
  assert.equal(result.liveDomain, true);
  assert.equal(result.coldDomain, true);
  assert.equal(result.liveEnvironment, true);
  assert.equal(result.coldEnvironment, true);
  assert.equal(result.loopbackAdmin, true);
  assert.equal(result.managedRecords, 0);
  assert.equal(result.bridgeStopped, true);
  assert.equal(result.remainingListeners, 0);
  assert.equal(result.scopedSessions, 1);
  assert.equal(result.admittedBeforeReply, true);
  assert.equal(result.streamed, true);
  assert.equal(result.targetCalls, 1);
  assert.equal(result.recoveryCalls, 0);
  assert.equal(result.recoveredInputs, 1);
  assert.equal(result.recoveredReplies, 1);
  assert.equal(result.otherUnchanged, true);
  assert.equal(result.externalConnections, 0);
  assert.equal(result.cleaned, true);
});
