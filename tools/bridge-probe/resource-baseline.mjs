// P0 characterization only. Run in a dedicated Node process with --experimental-transform-types.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import * as protocol from '../../packages/mobile-protocol/src/index.ts';

// Load the workspace sources without booting Mastra. Fail if the unrelated CTeam/GitLab adapters are used.
const protocolUrl = import.meta.resolve('../../packages/mobile-protocol/src/index.ts');
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@dsh-mobile/protocol') return { shortCircuit: true, url: protocolUrl };
    if (specifier === './cteam-api.ts' || specifier === './gitlab-api.ts') {
      const stub = `function unused() { throw new Error('Unexpected connector call'); }
        export { unused as executeCTeamAction, unused as probeCTeamConnection, unused as cteamOpenApiSchema,
          unused as executeGitLabAction, unused as isGitLabWriteAction, unused as probeGitLabConnection };`;
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(stub) };
    }
    return next(specifier, context);
  },
});
const { BotSkillManager } = await import('../../packages/bot-runtime/src/skills.ts');
const { openDirectDshSocket, parseDshRelayRequest } = await import('../../packages/bot-runtime/src/dsh-transport.ts');
const { BotAppConnections } = await import('../../packages/bot-runtime/src/app-connections.ts');
hooks.deregister();

const nodeId = `bn_${'a'.repeat(32)}`;
const accountId = `acc_${'A'.repeat(22)}`;
const challenge = { nodeId, publicKey: null, bodyDigest: '0'.repeat(64), path: protocol.PLATFORM_BOT_NODE_DSH_LEASES_PATH };
assert.deepEqual(protocol.parseBotNodeChallengeRequest(challenge), challenge);
assert.equal(protocol.parseBotNodeChallengeRequest({ ...challenge, path: '/api/v1/resources/skills/plan' }), null);
const target = { tailnetEndpoint: 'wss://fixture.example.ts.net:8443/mobile/bot-v1', tlsSpkiSha256B64: 'A'.repeat(43) };
assert.deepEqual(parseDshRelayRequest(JSON.stringify(target)), target);
const v2 = { ...target, tailnetEndpoint: target.tailnetEndpoint.replace('bot-v1', 'bot-v2') };
assert.throws(() => parseDshRelayRequest(JSON.stringify(v2)), /Invalid DSH Tailnet endpoint/);
await assert.rejects(openDirectDshSocket(v2, AbortSignal.timeout(1000), {
  lookup: () => assert.fail('Unexpected DNS lookup'), connectTls: () => assert.fail('Unexpected TLS connection'),
}), /Invalid DSH Tailnet endpoint/);

const entry = { skillId: 'fixture-id', slug: 'fixture', name: 'Fixture', description: 'Fixture only',
  requiredConnectors: ['dsh', 'cteam'], source: 'manual', content: 'Inert text.' };
const manager = new BotSkillManager({ store: { listByAccount: () => [entry], getBySlug: () => entry } });
const permissions = { dshDispatch: true, connectors: true, enterpriseConnectors: true };
const connected = new Set(entry.requiredConnectors);
const scope = { accountId, botId: 'fixture', permissions, isConnectorAuthorized: id => connected.has(id) };
function checkAccess(allowed, disabled = []) {
  assert.deepEqual(manager.getPromptCatalog(scope, disabled).map(item => item.slug), allowed ? [entry.slug] : []);
  const read = () => manager.readForTool(scope, disabled, entry.slug);
  if (allowed) assert.equal(read().content, entry.content);
  else assert.throws(read, error => ['permission/denied', 'skill/not-found'].includes(error.code));
}
checkAccess(true);
for (const id of entry.requiredConnectors) {
  connected.delete(id);
  checkAccess(false);
  connected.add(id);
}
for (const key of Object.keys(permissions)) {
  permissions[key] = false;
  checkAccess(false);
  permissions[key] = true;
}
checkAccess(false, [entry.skillId]);
checkAccess(true);

// Observe the existing write-capable policy. Never start a Git worker or use a real repository.
const actor = { ...scope, nodeId, authEpoch: { account: 1, node: 1 }, permissions: () => permissions };
const value = { accountEpoch: 1, nodeEpoch: 1, disabledBots: [], intranet: false, token: 'fixture',
  remoteUrl: 'https://vault.example.com/fixture.git', branch: 'main', writePolicy: 'always_ask' };
const calls = [];
const service = new BotAppConnections({ nodeId, obsidian: { enabled: true } },
  { pendingCleanups: () => [], protectedRepository: () => false, read: () => ({ value, revision: 1 }) }, {}, 1, Buffer.alloc(32), {
    resolve: async () => [{ family: 4, address: '1.1.1.1' }], dial: () => assert.fail('Unexpected outbound request'),
    obsidianVault: {
      sync() { calls.push('sync'); return { status: 'conflict', reason: 'pending-local' }; },
      list() { calls.push('list'); return []; },
      push() { calls.push('push'); return { status: 'pending', reason: 'push-unconfirmed' }; },
    },
  });
await service.readVault(actor, { action: 'list_tree' }, AbortSignal.timeout(1000), 1);
assert.deepEqual(calls, ['sync', 'list']);
assert.equal((await service.obsidian(actor, { action: 'sync' })).status, 'conflict');
assert.deepEqual(calls, ['sync', 'list', 'sync', 'push']);
console.log({ nodeChallengeAcceptsResourcePath: false, v1AcceptsTaskEndpoint: false,
  catalogAndReadGates: 'passed', pendingLocalVaultFixture: calls, realGitCalls: 0 });
