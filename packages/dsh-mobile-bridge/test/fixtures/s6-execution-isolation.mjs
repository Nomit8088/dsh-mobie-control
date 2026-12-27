import assert from 'node:assert/strict';
import { TaskResourceClaims } from '../../lib/task-resource-claims.js';
import { createTaskResourceInventory, createTaskResourceProbe } from '../../lib/task-resource-adapter.js';
import { checkTaskExecution, executionResourceProbe } from '../../lib/task-execution-isolation.js';
import { createDsh, makeFence, makeTree } from '../task-resource-adapter.fixture.mjs';

export function isolationFixture(t) {
  const tree = makeTree(t, { withGit: false });
  const shared = [{ kind: 'databaseFile', path: tree.testDb }, { kind: 'service', id: 'shared' }, { kind: 'port', port: 40124 }];
  const workspace = { directory: tree.wt1, shared, revision: 4 };
  const map = { version: 1, workspaces: { ws: workspace, alias: structuredClone(workspace) } };
  const dsh = createDsh({ ws: tree.wt1, alias: tree.wt1 });
  dsh.addSession('ws', 'session');
  const inventory = createTaskResourceInventory({ host:dsh.host,agents:()=>dsh.agentRegistry,map: () => map, workspaceRegistry: () => dsh.workspaceRegistry });
  const fence = makeFence();
  const context = { run: 'notStarted', worktree: 'clean', establishments: 0 };
  const probe = createTaskResourceProbe({ inventory: inventory.inventory, fence: fence.fence,
    observers: [{ run: () => context.run, worktree: () => context.worktree }] });
  const connections = new Set();
  t.after(() => { for (const db of connections) db.close(); });
  const open = () => {
    const db = new TaskResourceClaims(tree.ledgerPath, 'machine', executionResourceProbe(probe, inventory, () => context.original));
    connections.add(db);
    return db;
  };
  const reopen = () => {
    ledger.close();
    connections.delete(ledger);
    return open();
  };
  const ledger = open();
  const held = ledger.acquire({ owner: 'principal', taskId: 'task', ownerRunId: 'request', resources: inventory.workspaceResources('ws') });
  assert.equal(held.state, 'acquired');
  const target = { claim: held.claim, hostId: 'bridge', commandId: 'command', workspaceId: 'ws', sessionId: 'session',
    mapRevision: 4, grantEpoch: 3, policyRevision: 2, environmentRevision: 1, environmentIdentity: 'environment' };
  context.original = structuredClone(target);
  context.authorization = { target: structuredClone(target), executorIdentity: 'fixture-process' };
  const request = { target, action: 'inspect', tools: [], fileReferenceIds: [], pendingApproval: false, pendingQuestion: false,
    inventory, ledger, authorized: () => context.authorization,
    environment: { identity: 'environment', environmentRevision: 1, policyRevision: 2, actions: ['inspect'],
      current: path => path === tree.wt1, sessionReady: async id => id === 'session' } };
  const boundary = { target: structuredClone(target), executorIdentity: 'fixture-process', readOnly: true, containsDescendants: true, active: true };
  const adapter = { mode: 'synthetic', platform: process.platform, establish: () => { context.establishments++; return boundary; }, observe: () => boundary };
  return { request, adapter, boundary, context, ledger, inventory, dsh, fence, map, tree, open, reopen, preflight: () => checkTaskExecution(request, adapter) };
}
