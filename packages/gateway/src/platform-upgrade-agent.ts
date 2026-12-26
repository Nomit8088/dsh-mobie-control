import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  BOT_NODE_IDENTITY_HEADER, BOT_NODE_PROOF_HEADER, PLATFORM_CHALLENGE_LIFETIME_MS, PLATFORM_REPLAY_RETENTION_MS,
  UPGRADE_AGENT_CHALLENGE_PATH, UPGRADE_AGENT_PROOF_HEADER, UPGRADE_AGENT_PULL_PATH, UPGRADE_AGENT_REGISTER_PATH,
  parseUpgradeAgentAccept, parseUpgradeAgentChallenge, parseUpgradeAgentChallengeRequest, parseUpgradeAgentProof,
  parseUpgradeAgentRegister, classifyUpgradeAgentReport, platformCanonicalJson, upgradeAgentAcceptPath,
  upgradeAgentProofPurpose, upgradeAgentReportPath, verifyUpgradeAgentProof, type UpgradeAgentChallengeRequest,
} from '@dsh-mobile/protocol';
import { PlatformHttpError, platformId, requirePlatform, sha256 } from './platform-common.ts';
import { emptyBody, encodedHeader, header, jsonBody, jsonResponse } from './platform-http-wire.ts';
import { verifyEd25519 } from './platform-signing.ts';
import type { PlatformStore } from './platform-store.ts';
import type { PlatformUpgradeLedger } from './platform-upgrade-ledger.ts';

function identity(ledger: PlatformUpgradeLedger, target: UpgradeAgentChallengeRequest) {
  if (target.path === UPGRADE_AGENT_REGISTER_PATH) {
    requirePlatform(target.publicKey, 'auth/invalid');
    return target.publicKey;
  }
  const agent = ledger.agent(target.executorId);
  requirePlatform(agent?.authorized && agent.nodeId === target.targetId, 'permission/denied');
  return agent.publicKey;
}

function dispatch(ledger: PlatformUpgradeLedger, target: UpgradeAgentChallengeRequest, body: unknown) {
  const { path, executorId, targetId, pull } = target;
  if (path === UPGRADE_AGENT_PULL_PATH && pull) return ledger.pull({ executorId, targetId, ...pull });
  if (path === UPGRADE_AGENT_REGISTER_PATH) {
    const input = parseUpgradeAgentRegister(body);
    requirePlatform(input && input.publicKey === target.publicKey && input.executorId === executorId && input.targetId === targetId);
    return ledger.register(input);
  }
  if (path.endsWith('/accept')) {
    const input = parseUpgradeAgentAccept(body);
    requirePlatform(input && path === upgradeAgentAcceptPath(input.operationId) && input.executorId === executorId && input.targetId === targetId);
    return ledger.accept(input);
  }
  const input = classifyUpgradeAgentReport(body)?.report;
  requirePlatform(input && path === upgradeAgentReportPath(input.operationId) && input.executorId === executorId && input.targetId === targetId);
  return ledger.report(input);
}

export async function handleUpgradeAgent(store: PlatformStore, ledger: PlatformUpgradeLedger, req: IncomingMessage, res: ServerResponse, path: string) {
  const issue = path === UPGRADE_AGENT_CHALLENGE_PATH;
  const get = path === UPGRADE_AGENT_PULL_PATH;
  requirePlatform((issue || upgradeAgentProofPurpose(path)) && req.method === (get ? 'GET' : 'POST'), 'resource/not-found');
  for (const name of ['authorization', 'cookie', 'x-platform-proof', 'x-platform-identity', BOT_NODE_IDENTITY_HEADER,
    BOT_NODE_PROOF_HEADER, 'x-upgrade-agent-identity']) requirePlatform(header(req, name) === undefined, 'permission/denied');
  store.rate(issue ? 'upgrade:issue' : 'upgrade:use', 600, 60_000);
  if (issue) {
    requirePlatform(header(req, UPGRADE_AGENT_PROOF_HEADER) === undefined);
    const target = parseUpgradeAgentChallengeRequest(await jsonBody(req));
    requirePlatform(target);
    store.rate(`upgrade:issue:${target.executorId}`, 120, 60_000);
    const challenge = store.transaction(now => {
      identity(ledger, target);
      const parsed = parseUpgradeAgentChallenge({ ...target, schemaVersion: 1, challengeId: platformId('ch_'),
        nonce: randomBytes(32).toString('base64url'), platformId: store.issuer, origin: store.origin,
        method: target.path === UPGRADE_AGENT_PULL_PATH ? 'GET' : 'POST', purpose: upgradeAgentProofPurpose(target.path),
        issuedAt: now, expiresAt: now + PLATFORM_CHALLENGE_LIFETIME_MS });
      requirePlatform(parsed);
      store.db.prepare('DELETE FROM platform_upgrade_challenges WHERE retain_until<=?').run(now);
      store.db.prepare('INSERT INTO platform_upgrade_challenges(id,payload,retain_until) VALUES (?,?,?)')
        .run(parsed.challengeId, platformCanonicalJson(parsed), parsed.expiresAt + PLATFORM_REPLAY_RETENTION_MS);
      return parsed;
    });
    jsonResponse(res, 201, challenge);
    return;
  }
  requirePlatform(header(req, UPGRADE_AGENT_PROOF_HEADER), 'auth/invalid');
  const proof = parseUpgradeAgentProof(encodedHeader(req, UPGRADE_AGENT_PROOF_HEADER));
  requirePlatform(proof, 'auth/invalid');
  if (get) emptyBody(req);
  const body = get ? null : await jsonBody(req);
  const digest = sha256(get ? '' : platformCanonicalJson(body));
  const result = store.transaction(now => {
    const id = proof.challenge.challengeId;
    const row = store.db.prepare('SELECT payload,consumed_at FROM platform_upgrade_challenges WHERE id=?').get(id);
    requirePlatform(row, 'auth/invalid');
    requirePlatform(row.consumed_at === null, 'auth/replay');
    const expectedChallenge = parseUpgradeAgentChallenge(JSON.parse(String(row.payload)));
    requirePlatform(expectedChallenge && expectedChallenge.origin === store.origin && expectedChallenge.platformId === store.issuer
      && expectedChallenge.path === path && expectedChallenge.method === req.method && expectedChallenge.bodyDigest === digest
      && verifyUpgradeAgentProof(proof, { expectedChallenge, publicKey: identity(ledger, expectedChallenge), now, verify: verifyEd25519 }), 'auth/invalid');
    store.db.prepare('UPDATE platform_upgrade_challenges SET consumed_at=? WHERE id=?').run(now, id);
    // A rejected ledger action still consumes its valid proof.
    store.db.exec('SAVEPOINT upgrade_action');
    try {
      const value = dispatch(ledger, expectedChallenge, body);
      store.db.exec('RELEASE upgrade_action');
      return { value };
    } catch (error) {
      if (!(error instanceof PlatformHttpError)) throw error;
      store.db.exec('ROLLBACK TO upgrade_action; RELEASE upgrade_action');
      return { error };
    }
  });
  if (result.error) throw result.error;
  jsonResponse(res, 200, result.value);
}
