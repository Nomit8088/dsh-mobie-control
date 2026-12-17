import { TaskResourceClaims } from '../../lib/task-resource-claims.js';

process.once('message', ({ db, claim, identity }) => {
  const ledger = new TaskResourceClaims(db, 'host', () => ({ inventory: 'complete', directDsh: 'idle', externalWriters: 'idle',
    residual: 'idle', worktree: 'clean', ownerRun: 'notStarted', resources: ['idle'] }),
  (claimId, challenge) => ({ claimId, challenge, identity, root: 'suspended', descendants: 0, pending: 0,
    complete: true, sealed: true, filesContained: true, timedOut: false }));
  const result = ledger.claimStart(claim, identity);
  // Deliberately exit without registration or closing the connection.
  process.exit(result.state === 'claimed' ? 42 : result.reason === 'identity' ? 43 : 44);
});
process.send('ready');
