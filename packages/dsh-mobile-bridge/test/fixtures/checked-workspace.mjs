import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BridgeError, WORKSPACE_MANAGEMENT_METHODS } from '@dsh-mobile/protocol';
import { WorkspaceManagement } from '../../src/workspace-management.ts';

export const target = { workspaceId: 'example' };
const preview = 'workspace/archive/preview';
export const ticket = ({ previewId, revision, includePinned }, operationId = 'batch') =>
  ({ ...target, previewId, revision, includePinned, operationId });

export function fixture(t, count = 2) {
  const dir = mkdtempSync(join(tmpdir(), 'cetus-workspace-'));
  const sessions = Array.from({ length: count }, (_, i) => `s${i}`);
  const workspace = { id: target.workspaceId, title: '官网改版', defaultEnvironmentId: 'env', sessionIds: sessions,
    updatedAt: 'a', createdAt: 't' };
  const rows = [workspace, { ...workspace, id: 'another', sessionIds: [] }, { ...workspace, id: 'last', sessionIds: [] }];
  const registry = {
    list: () => rows, get: id => rows.find(row => row.id === id),
    resolveBySession: id => rows.find(row => row.sessionIds.includes(id)),
    archivedSessionIds: [], pinnedSessionIds: [],
    environments: { get: id => ({ id, updatedAt: '1', resources: [{ kind: 'dir', path: dir }] }), mainDirectory: () => dir },
  };
  const facts = new Map(), receipts = new Map(), pending = new Set(), writes = [], reads = [];
  const scope = {
    owner: 'owner', authorize() { if (scope.revoked) throw new BridgeError('permission/denied'); },
    negotiated: WORKSPACE_MANAGEMENT_METHODS, now: () => scope.time, time: 5, budget: 4096, canRead: () => true,
  };
  // This provider exists only in the fixture. The separate RC1 case below verifies that no unguarded verb is used.
  const checked = {
    actions: ['reorder', 'rename', 'remove', 'archive'],
    inspect: id => ({ complete: true, members: registry.get(id).sessionIds.map(sessionId => ({ sessionId,
      revision: 'r1', active: false, pending: false, unknown: false, worktree: false, ...facts.get(sessionId) })) }),
    async commit(change, check) {
      const { action, requestId, workspaceId, sessionId } = change;
      await checked.before?.(change);
      check();
      writes.push(change);
      const result = { requestId, state: 'committed' };
      if (action === 'archive') {
        if (checked.fail?.has(sessionId)) return { requestId, state: 'failed' };
        registry.archivedSessionIds.push(sessionId);
        registry.pinnedSessionIds = registry.pinnedSessionIds.filter(id => id !== sessionId);
      } else if (action === 'rename') registry.get(workspaceId).title = change.title;
      else {
        const item = rows.splice(rows.indexOf(registry.get(workspaceId)), 1)[0];
        if (action === 'reorder') {
          const at = change.beforeWorkspaceId === undefined ? rows.length : rows.indexOf(registry.get(change.beforeWorkspaceId));
          rows.splice(at, 0, item);
          result.workspaceIds = rows.map(row => row.id);
        }
      }
      receipts.set(requestId, result);
      checked.after?.(change);
      if (checked.lost?.has(sessionId ?? action)) throw new Error('disconnected');
      return result;
    },
    async status(key) { reads.push(key); return receipts.get(key); },
  };
  const unsupported = () => assert.fail('an unconditional RC1 method was called');
  const controller = { checkedManagementV1: checked, create: unsupported, rename: unsupported, delete: unsupported,
    archiveSession: unsupported, archiveAllSessions: unsupported, insertBefore: unsupported };
  const services = { workspaceController: controller, workspaceRegistry: registry, sessions: new Map() };
  const host = { sessionController: {}, get: name => services[name], waterfall: async () => [] };
  const start = () => new WorkspaceManagement(host, dir, () => pending);
  let manager = start();
  t.after(() => { manager.close(); rmSync(dir, { recursive: true, force: true }); });
  return { dir, host, scope, pending, rows, registry, controller, checked, workspace, sessions, writes, reads, facts,
    restart() { manager.close(); manager = start(); },
    rpc: (method, args = target, actor = scope) => manager.request(method, args, actor),
    plan: (includePinned = false) => manager.request(preview, { ...target, includePinned }, scope) };
}
