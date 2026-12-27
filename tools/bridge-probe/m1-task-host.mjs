import assert from 'node:assert/strict';
import { appendFileSync, readFileSync } from 'node:fs';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { taskHash } from '../../packages/mobile-protocol/lib/task-journal.js';
import { CordisTaskHost } from '../../packages/dsh-mobile-bridge/lib/task-cordis-host.js';
import { environmentRepoKey, environmentRootIdentity } from '../../packages/dsh-mobile-bridge/lib/environment-probe.js';
import { sessionReady, taskEnvironments } from '../../packages/dsh-mobile-bridge/lib/task-environment.js';
import {
  assembleSyntheticTaskResourceClaims, createGitWorktreeObserver, createInProcessDshObserver,
} from '../../packages/dsh-mobile-bridge/lib/task-resource-adapter.js';
import { syntheticRepo } from '../../packages/dsh-mobile-bridge/test/fixtures/synthetic-repo.mjs';
import { GIT, makeFence } from '../../packages/dsh-mobile-bridge/test/task-resource-adapter.fixture.mjs';
import { taskContext, taskRegistry, taskSession, taskWorkspace } from '../../packages/dsh-mobile-bridge/test/fixtures/task-environment.mjs';

// The verified P2 plan, registry, live idle agents and OS exclusion proof are synthetic.
// Git identity, mapping, session checks, resource claims and host command journal run unchanged.
export async function openHost(dir, { hostId, accountId, now, authEpoch, grantEpoch }, saved) {
  const volume = await realpath(dir);
  const root = join(volume, 'project'), file = join(volume, 'mapping.json');
  const branch = 'release/4.5', version = '4.5.x', remote = 'https://example.invalid/team/demo.git';
  const repoKey = environmentRepoKey(remote);
  if (!saved) {
    await mkdir(root);
    await syntheticRepo(root, branch, remote);
    await writeFile(file, JSON.stringify({
      roots: { disk: { path: volume, identity: await environmentRootIdentity(volume) } },
      projects: { ws: { root, repoKey, version, runtime: 'none', workspaceIdentity: await environmentRootIdentity(root) } },
    }));
  }
  const authority = { accountId, hostEpoch: authEpoch.host, grantEpoch, policyRevision: 1 };
  const plan = {
    ...authority, issuedAt: now - 1000, expiresAt: now + 30000,
    configDigest: taskHash(['ws', 7]), environmentRevision: 7,
    host: { hostId, platform: process.platform, arch: process.arch, roots: [{ ref: 'disk' }], worktreeRootRef: 'disk' },
    template: { projectId: 'demo', templateId: 'ws', versionFamily: version, platforms: [process.platform],
      requirements: { inspect: [], test: [], deliver: [] } },
    instance: { hostId, instanceId: 'ws', projectId: 'demo', templateId: 'ws', workspaceId: 'ws', repoKey,
      rootRef: 'disk', runtime: 'none', branch },
  };
  const histories = new Map(saved ?? [['native', []]]);
  const agents = new Map();
  function attach(id, events) {
    histories.set(id, events);
    agents.set(id, { id, status: 'idle', inbox: { nextTurn: [], nextStep: [] },
      session: { ...taskSession(id, root), id, inheritedEventCount: 0, get seq() { return events.length; }, snapshotEvents: (offset = 0) => events.slice(offset) } });
  }
  for (const [id, events] of histories) attach(id, events);
  const workspace = { ...taskWorkspace('ws', [...histories.keys()], root), title: 'Untrusted title' };
  const registry = taskRegistry([workspace]);
  const sessions = { get: id => agents.get(id)?.session,
    async flush(session) {
      if (sessions.get(session.id) !== session) return false;
      await writeFile(join(dir, 'fixture-history.json'), JSON.stringify([...histories]), { flush: true });
      return true;
    } };
  const ctx = taskContext(sessions);
  const query = { async observeSession(id) {
    const session = sessions.get(id);
    return { source: 'live', header: session.header, cursor: session.seq - 1, data: session.readonlyView(), [Symbol.dispose]() {} };
  } };
  // Append-only synthetic business sink. No request-id uniqueness constraint masks duplicates.
  const sink = join(dir, 'effects.jsonl');
  if (!saved) await writeFile(sink, '');
  const effects = () => readFileSync(sink, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
  const initial = effects();
  const calls = { creates: [], prompts: [], get effects() { return effects().slice(initial.length); } };
  const fence = makeFence();
  const controller = {
    async state({ sessionId }) {
      const active = agents.has(sessionId);
      return { cursor: sessions.get(sessionId).seq - 1, running: false, pendingInput: [], active, queue: active ? [] : null };
    },
    async create({ sessionId, workspaceId, ...other }) {
      assert.equal(workspaceId, workspace.id);
      assert.deepEqual(other, {});
      calls.creates.push(sessionId);
      registry.get(workspaceId).sessionIds.push(sessionId);
      attach(sessionId, []);
      return { sessionId };
    },
    async prompt({ sessionId, requestId, content }, signal) {
      signal.throwIfAborted();
      calls.prompts.push({ sessionId, requestId, content });
      // No deduplication here. Each delivery consumes one synthetic turn, even on a duplicate.
      const events = histories.get(sessionId), turn = events.length + 1;
      const emit = (type, data) => events.push({ type, data, seq: events.length, time: now });
      const message = { id: `msg_${turn}`, role: 'user', source: { kind: 'user', rpcId: requestId }, content };
      emit('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 0, inserted: [structuredClone(message)] });
      emit('turn/start', { turn });
      emit('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] });
      emit('user/message', message);
      emit('turn/end', { turn, reason: { kind: 'completed' } });
      appendFileSync(sink, JSON.stringify({ sessionId, requestId, content }) + '\n');
      fence.descendants.set(requestId, 'stopped');
      return { accepted: true };
    },
  };
  const environments = taskEnvironments({ authority: () => ({ ...authority, hostId, time: { trusted: true, now } }) },
    async probe => { await probe(structuredClone(plan)); }, file, id => registry.environments.mainDirectory(registry.get(id)?.defaultEnvironmentId),
    sessionReady(() => query, controller, () => registry, ctx));
  const adapter = assembleSyntheticTaskResourceClaims({
    assembly: 'synthetic-test', ledgerPath: join(dir, 'claims.sqlite'), machineId: 'synthetic',
    host: ctx, agents: () => agents, workspaceRegistry: () => registry, fence: fence.fence,
    // Model a supported host in this synthetic stack. The observer still checks the real Git worktree.
    observers: [createGitWorktreeObserver({ git: GIT, platform: 'darwin' }), createInProcessDshObserver({
      host: ctx, workspaceRegistry: () => registry, agents: () => agents, runOf(id) {
        const row = host.resourceClaimRecords().find(r => r.requestId === id);
        return row && { sessionId: row.sessionId, settled: row.releasable };
      },
    })],
    map: () => ({ version: 1, workspaces: { ws: { revision: 1, directory: root, shared: [] } } }),
  });
  const host = new CordisTaskHost({
    hostId, dbPath: join(dir, 'host.sqlite'), now: () => now, controlPollAgeMs: () => 0, grant: () => grantEpoch,
    host: ctx, workspaceRegistry: () => registry, agents: () => agents, sessionController: controller,
    sessionQuery: () => query, sessions: () => sessions,
    taskEnvironments: environments, resourceClaims: adapter.resourceClaims,
  });
  await host.recover();
  return { host, calls, initial, fence, plan, histories, close() { host.close(); adapter.close(); } };
}
