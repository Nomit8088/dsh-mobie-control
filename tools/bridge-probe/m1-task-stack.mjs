import assert from 'node:assert/strict';
import { sign } from 'node:crypto';
import { once } from 'node:events';
import { BOT_DSH_PATH, BOT_TASK_PATH, botTaskSigningBytes } from '../../packages/mobile-protocol/lib/index.js';
import { BotSandboxFs, BotWssServer, MastraEngine } from '../../packages/bot-runtime/lib/index.js';
import { BotPlatformSync } from '../../packages/bot-runtime/lib/platform-sync.js';
import { BotDshDispatch } from '../../packages/bot-runtime/lib/dsh-dispatch.js';
import { createDshTaskCall, createDshTaskLookup } from '../../packages/bot-runtime/lib/dsh-task-call.js';
import { scriptedModel } from '../../packages/bot-runtime/test/p7-transport-fixture.mjs';
import { Bridge } from '../../packages/dsh-mobile-bridge/lib/bridge.js';
import { fixture, id, issuer, listener } from '../../packages/dsh-mobile-bridge/test/bot-dsh-fixture.mjs';
import { trustBundleFor } from '../../packages/dsh-mobile-bridge/test/trust-fixture.mjs';
import { createP4aIsolatedStack } from './p4a-task-center-demo.mjs';
import { openHost } from './m1-task-host.mjs';

// Only the Gateway HTTP response and trusted clock are simulated. Both consumers verify the signatures.
function taskSync(f, config, nodeKeyPair, endpoint, fault) {
  const { hostId, accountId, now, authEpoch, gateway } = f;
  const { nodeId } = config;
  const keyset = trustBundleFor(issuer, gateway.b64, { now }).keyset.payload;
  const sync = new BotPlatformSync({ config, nodeKeyPair, ledger: { getKeyset: () => keyset }, admission: {} });
  sync.getTrustedTime = () => f.plane.time();
  sync.authenticatedNodeRequest = async ({ body, reauthorize }) => {
    reauthorize();
    const directory = { schemaVersion: 1, accountId, hostId, nodeId, authEpoch, ...endpoint,
      hostPublicKey: f.host.b64, nodeKeyFingerprint: f.node.fingerprint, botHostGrantEpoch: 8, policyRevision: 1,
      issuedAt: now - 100, expiresAt: now + 24000,
      capabilities: ['task/discover', 'task/bind', 'task/submit', 'task/status', 'task/context/put'] };
    const unsigned = { schemaVersion: 1, issuer, kid: gateway.fingerprint, ...(body.purpose ? {
      purpose: 'bot-task-lease', audience: { kind: 'host', hostId },
      payload: { ...directory, leaseId: id('lease_'), requestedCaps: body.requestedCaps,
        purpose: body.purpose, scopeDigest: body.scopeDigest, ...(body.taskId && { taskId: body.taskId }) },
    } : { purpose: 'bot-task-directory', audience: { kind: 'node', nodeId }, payload: directory }) };
    const invalid = fault.mode === 'signature' && !body.purpose;
    if (invalid) fault.hits++;
    const signature = sign(null, botTaskSigningBytes(unsigned), invalid ? f.node.privateKey : gateway.privateKey);
    return { status: 200, body: { ...unsigned, signature: signature.toString('base64url') } };
  };
  return sync;
}

export async function openStack(t) {
  const f = await fixture(t, true, true);
  const { hostId, accountId, now, authEpoch } = f;
  const identity = { hostId, accountId, now, authEpoch, grantEpoch: 8 };
  const fault = { mode: null, hits: 0 }, frames = [];
  let dsh, engine, bridge;
  const { open, transport } = await listener(t, f, { tasks: true, async onRequest(scope, frame) {
    const entry = { ...frame, lease: scope.taskLease.payload };
    frames.push(entry);
    entry.response = await bridge.handleTaskRequest(scope, frame);
    return entry.response;
  } });
  const origin = 'wss://fixture.ts.net:8877';
  const pin = transport.deps.tls.spkiFingerprint;
  const endpoint = { tailnetEndpoint: origin + BOT_TASK_PATH, tlsSpkiSha256B64: pin };
  await f.plane.reportBusinessEndpoint({ socketUrl: origin + '/mobile/v3',
    tlsSpkiSha256B64: Buffer.from(pin, 'base64url').toString('base64') }, origin + BOT_DSH_PATH);
  // Replace Tailnet DNS/dial only. The fixture validates the TLS pin and uses the real upgrade router.
  async function dial(target) {
    assert.deepEqual(target, { ...endpoint, taskVersion: 2 });
    const socket = await open(BOT_TASK_PATH, target.tlsSpkiSha256B64);
    let method;
    return {
      send(text) {
        const frame = JSON.parse(text);
        method = frame.method;
        if (fault.mode === 'lease' && frame.lease) {
          fault.hits++;
          frame.lease.payload.leaseId = id('lease_');
          text = JSON.stringify(frame);
        }
        socket.send(text);
      },
      async next(signal) {
        const [data] = await once(socket, 'message', { signal });
        // Hold a real Bridge reply past a shortened receive deadline or until the phone redials.
        if ((method === 'task/submit' && ['timeout', 'redial'].includes(fault.mode))
          || (method === 'task/bind' && fault.mode === 'bind-timeout')) {
          fault.hits++;
          const deadline = fault.mode === 'redial' ? signal : AbortSignal.any([signal, AbortSignal.timeout(20)]);
          if (!deadline.aborted) await once(deadline, 'abort');
          deadline.throwIfAborted();
        }
        if (fault.mode === 'lease') fault.rejected = JSON.parse(data.toString()).code;
        return data.toString();
      },
      close: () => socket.close(),
    };
  }
  const managed = {
    ...identity, nodeId: f.lease().payload.nodeId, platformId: issuer,
    nodeKey: { ...f.node, publicKeyB64Url: f.node.b64 },
    async createServer({ config, admission, ledger, nodeKey: nodeKeyPair }) {
      dsh = await openHost(config.dataDir, identity);
      bridge = new Bridge({ get: () => undefined }, {}, { taskWrites: true, now: () => now },
        dsh.host.discover.bind(dsh.host), dsh.host);
      const sandbox = new BotSandboxFs(config.dataDir), model = scriptedModel();
      engine = new MastraEngine({ config, ledger, sandbox, modelResolver: () => model });
      await engine.start();
      const sync = taskSync(f, config, nodeKeyPair, endpoint, fault);
      const dshDispatch = new BotDshDispatch({ admission, ledger, nodeKeyPair, dial, taskSync: () => sync,
        taskWrites: true, taskActions: ['inspect'], issueLease: () => assert.fail('legacy lease') });
      const client = { nodeKeyPair, sync, dial, trackOperation: dshDispatch.trackTaskOperation.bind(dshDispatch) };
      return new BotWssServer({ admission, engine, ledger, sandbox, host: '127.0.0.1', port: 0, now: () => now,
        dshDispatch, dshTaskWrites: true, dshTaskQueue: true,
        isHostOnline: id => id === hostId && frames.some(r => r.response?.value !== undefined) ? true : undefined,
        createTaskCall: ({ session, ...options }) => createDshTaskCall({ ...client, ...options,
          verifyHostGrant: (id, epoch) => assert.equal(dshDispatch.grantEpochForHost(session, id), epoch) }),
        createTaskLookup: ({ session, ...options }) => createDshTaskLookup({ ...client, ...options,
          resolveGrantEpoch: id => dshDispatch.grantEpochForHost(session, id) }),
      });
    },
    async stop() { await engine.stop(); dsh.close(); },
  };
  const stack = await createP4aIsolatedStack({ managed, taskWrites: true, taskQueue: true });
  t.after(() => stack.close());
  await stack.store.openBot(stack.nodeId, stack.botId);
  return { ...stack, dsh, identity, frames, engine, fault,
    afterClose(check) { managed.afterClose = check; },
  };
}
