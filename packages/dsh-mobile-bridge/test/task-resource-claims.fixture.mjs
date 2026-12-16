import { TaskResourceClaims } from '../lib/task-resource-claims.js';

export function idle(claim, phase) {
  return {
    inventory: 'complete', directDsh: 'idle', externalWriters: 'idle', worktree: 'clean', residual: 'idle',
    ownerRun: phase === 'release' ? 'stopped' : 'notStarted', resources: claim.resources.map(() => 'idle'),
  };
}

if (process.send && process.argv[2]) {
  const store = new TaskResourceClaims(process.argv[2], 'host', idle);
  process.on('message', request => process.send(store.acquire(request)));
  process.send('ready');
}
