import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { PersonalStore } from '@dsh-mobile/protocol/personal-store';
import { dispatchPersonal } from '@dsh-mobile/protocol/src/personal-dispatch.ts';
import { createWorkbench, prepareWorkbench, WORKBENCH_CAPS } from '../../src/personal-workbench.ts';

// This probe starts after authentication. Synthetic identity fields are never used to sign anything.
const bytes = (size, n) => Buffer.alloc(size, n).toString('base64url');
const identity = { kind: 'workbench', targetId: bytes(16, 1), signKey: bytes(32, 2), pin: bytes(32, 3) };
const bindingId = bytes(16, 4), operationId = 'a'.repeat(32);
export const evidence = {};

async function verify(host, saved) {
  const { ctx, cwd, home, allowedId, otherId } = host;
  const workspaceId = saved?.workspaceId ?? (await ctx.workspaceRegistry.create(cwd)).id;
  for (const id of [allowedId, otherId]) assert.equal(ctx.workspaceRegistry.resolveBySession(id), undefined);
  const directory = join(home, 'creation-ledger');
  if (!saved) mkdirSync(directory, { mode: 0o700 });
  const store = new PersonalStore(directory, identity, !saved);
  try {
    return await host.withBridge(async deps => {
      const scope = { rules: [{ type: 'workspace', id: workspaceId, actions: ['session.create'] }] };
      if (!saved) store.bind({ bindingId, deviceName: 'Test', deviceKey: bytes(32, 5), scope, witness: await prepareWorkbench(deps, scope) });
      const peer = { ...store.get(bindingId), connectionId: bytes(16, saved ? 7 : 6), caps: WORKBENCH_CAPS,
        recheck() { assert.equal(store.get(bindingId)?.grantRev, 1); }, emit() {},
        created: () => store.created(bindingId, 1),
        commitCreated: (op, id, witness) => store.mark(bindingId, 1, op, 'completed', id, witness) };
      const client = await createWorkbench(deps, peer);
      const call = (method, args, write = false) => dispatchPersonal(store, peer, client,
        { t: 'req', id: 'req', method, args, ...(write ? { operationId } : {}) });
      try {
        if (!saved) assert.equal((await call('session/list/page', { limit: 10 })).total, 0);
        for (const sessionId of [allowedId, otherId]) {
          await assert.rejects(call('session/history', { sessionId, throughSeq: 0 }), { code: 'permission/denied' });
        }
        evidence.ungroupedExcluded = 2;
        const id = saved?.createdSessionId ?? (await call('session/create', { workspaceId }, true)).sessionId;
        assert.equal(store.created(bindingId, 1).length, 1);
        assert.deepEqual(await call('personal/operation/get', { operationId }),
          { operationId, method: 'session/create', status: 'completed', resourceId: workspaceId, resultId: id });
        assert.equal(ctx.workspaceRegistry.resolveBySession(id)?.id, workspaceId);
        assert.equal((await ctx.sessionPersistence.stat(id))?.location?.kind, 'jsonl');
        assert.equal((await ctx.sessionPersistence.list()).length, 3);
        const page = await call('session/list/page', { limit: 10 });
        assert.equal(page.total, 1);
        assert.deepEqual(page.actionsBySession, { [id]: ['session.read', 'session.send'] });
        const opening = await call('session/subscribe', { sessionId: id });
        assert.deepEqual(opening.snapshot.header, { id });
        await call('session/unsubscribe', { subId: opening.subId });
        if (saved) {
          assert.equal(ctx.agents.get(id), undefined);
          evidence.coldCreationVerified = true;
        } else evidence.createdAndFlushed = true;
        return { workspaceId, createdSessionId: id };
      } finally { client.close(); }
    });
  } finally { store.close(); }
}

export const exercise = host => verify(host);
export const recover = (host, state) => verify(host, state);
