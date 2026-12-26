import {
  BOT_NODE_PRESENCE_MS, BOT_UPGRADE_INTENT_LIFETIME_MS, PLATFORM_CLOCK_TOLERANCE_MS, isBotNodeId, isBotUpgradeCompatible,
  parseUpgradeAgentAccept, parseUpgradeAgentPull, parseUpgradeAgentRegister, classifyUpgradeAgentReport, platformCanonicalJson, verifyBotUpgradeIntent,
  upgradeAgentResultDigest, type SignedBotUpgradeIntent, type UpgradeAgentAccept, type UpgradeAgentPull, type UpgradeAgentPullResult,
  type UpgradeAgentRegister, type UpgradeAgentReport,
} from '@dsh-mobile/protocol';
import { platformId, requirePlatform, sha256 } from './platform-common.ts';
import { compareVersion, releaseIdIsValid } from './platform-release-contract.ts';
import type { PlatformReleaseCatalog } from './platform-release.ts';
import { ed25519Fingerprint, verifyEd25519, type PlatformSigning } from './platform-signing.ts';
import type { PlatformStore } from './platform-store.ts';
import type { PlatformVersionInventory } from './platform-version.ts';
import { UPGRADE_SCHEMA } from './platform-upgrade-ledger-schema.ts';

export interface UpgradeAgent {
  agentId: string; nodeId: string; fingerprint: string; status: 'pending' | 'approved' | 'revoked';
  authEpoch: number | null; online: boolean; authorized: boolean; lastSeenAt: number | null;
  currentVersion: string | null; currentReference: string | null; buildReference: string | null;
}
export type UpgradePhase = 'awaiting-confirmation' | 'queued' | 'accepted' | 'cancel-requested' | 'expired' | 'resolved' | UpgradeAgentReport['phase'];
export type UpgradeEvent = {
  seq: number; at: number; actor: string; phase: UpgradePhase; errorCode: string | null; detail: string | null;
};
export interface UpgradeOperation extends UpgradeAgentAccept, UpgradeAgentPull {
  actor: string; targetProduct: 'bot-runtime'; expectedTargetRevision: number; phase: UpgradePhase;
  confirmationDigest: string; intentDelivered: boolean; rollbackReference: string | null; errorCode: string | null;
  resolutionNote: string | null; resolvedBy: string | null; evidenceDigest: string | null;
  observedVersion: string | null; observedReference: string | null;
  actualVersion: string | null; actualReference: string | null; actualBuildReference: string | null;
  preflightExpiresAt: number; intentExpiresAt: number | null; lastReportSeq: number; lastReportAt: number | null;
  createdAt: number; confirmedAt: number | null; startedAt: number | null; updatedAt: number; finishedAt: number | null;
  events: UpgradeEvent[];
}
export interface UpgradeSnapshot { agents: UpgradeAgent[]; operations: UpgradeOperation[] }
type Binding = Pick<UpgradeAgent, 'agentId' | 'nodeId' | 'fingerprint'>;
type Target = { targetProduct: string; targetId: string; releaseId: string };
type Confirmation = Target & { operationId: string; confirmationDigest: string };
type Resolution = { operationId: string; observedVersion: string; observedReference: string; note: string; evidenceDigest: string };
type Stored = Omit<UpgradeOperation, 'events' | 'intentDelivered'> & {
  intentDelivered: number; signedIntent: string | null; lastReportDigest: string | null; runningRegistration: number | null;
};
const OPERATIONS = `SELECT operation_id AS operationId,target_product AS targetProduct,target_id AS targetId,
  executor_id AS executorId,release_id AS releaseId,actor,expected_target_revision AS expectedTargetRevision,
  expected_auth_epoch AS expectedAuthEpoch,phase,current_version AS currentVersion,current_reference AS currentReference,
  build_reference AS buildReference,target_version AS targetVersion,target_reference AS targetReference,target_sha256 AS targetSha256,
  confirmation_digest AS confirmationDigest,intent_delivered AS intentDelivered,signed_intent AS signedIntent,
  rollback_reference AS rollbackReference,error_code AS errorCode,resolution_note AS resolutionNote,resolved_by AS resolvedBy,
  evidence_digest AS evidenceDigest,observed_version AS observedVersion,observed_reference AS observedReference,
  actual_version AS actualVersion,actual_reference AS actualReference,actual_build_reference AS actualBuildReference,
  preflight_expires_at AS preflightExpiresAt,intent_expires_at AS intentExpiresAt,last_report_seq AS lastReportSeq,
  last_report_at AS lastReportAt,last_report_digest AS lastReportDigest,created_at AS createdAt,updated_at AS updatedAt,
  confirmed_at AS confirmedAt,started_at AS startedAt,finished_at AS finishedAt,running_registration AS runningRegistration
  FROM platform_upgrade_operations`;
const ACTIVE = "phase NOT IN ('reconciled','failed','rolled-back','cancelled','expired','resolved')";
const PREFLIGHT_MS = 600_000;
const HEARTBEAT_MS = 600_000;
const digest = (data: unknown) => sha256(platformCanonicalJson(data));
const receipt = ({ operationId, phase, lastReportSeq }: Stored) => ({ operationId, phase, lastReportSeq });
function identity({ operationId, executorId, targetId, releaseId, expectedAuthEpoch, targetVersion, targetReference, targetSha256 }: UpgradeAgentAccept) {
  return { operationId, executorId, targetId, releaseId, expectedAuthEpoch, targetVersion, targetReference, targetSha256 };
}
function view({ signedIntent, lastReportDigest, runningRegistration, intentDelivered, ...op }: Stored, events: UpgradeEvent[] = []): UpgradeOperation {
  return { ...op, intentDelivered: Boolean(intentDelivered), events };
}

const AGENTS = `SELECT a.agent_id AS agentId,a.node_id AS nodeId,a.public_key AS publicKey,a.fingerprint,a.status,
  a.auth_epoch AS authEpoch,a.last_seen_at AS lastSeenAt,a.current_version AS currentVersion,
  a.current_reference AS currentReference,a.build_reference AS buildReference,
  a.status='approved' AND a.auth_epoch=n.node_epoch AND n.status='enabled' AND n.approval='approved'
    AND NOT EXISTS (SELECT 1 FROM platform_bot_nodes WHERE public_key=a.public_key) AS authorized
  FROM platform_upgrade_agents a JOIN platform_bot_nodes n USING(node_id)`;
type AgentRow = Omit<UpgradeAgent, 'authorized' | 'online'> & { publicKey: string; authorized: number };
function agentView({ publicKey, authorized, ...agent }: AgentRow, now: number): UpgradeAgent {
  const online = !!authorized && agent.lastSeenAt !== null && agent.lastSeenAt <= now && now - agent.lastSeenAt < BOT_NODE_PRESENCE_MS;
  return { ...agent, authorized: !!authorized, online };
}

/** The caller checks credentials and revalidates the principal in the same transaction as the mutation. */
export class PlatformUpgradeLedger {
  private readonly store: PlatformStore;
  private readonly versions: PlatformVersionInventory;
  private readonly catalog: PlatformReleaseCatalog | undefined;
  private readonly signing: PlatformSigning;

  constructor(store: PlatformStore, versions: PlatformVersionInventory, catalog: PlatformReleaseCatalog | undefined, signing: PlatformSigning) {
    this.store = store;
    this.versions = versions;
    this.catalog = catalog;
    this.signing = signing;
    store.transaction(() => store.db.exec(UPGRADE_SCHEMA));
  }

  agent(agentId: string) {
    const row = this.store.db.prepare(`${AGENTS} WHERE agent_id=?`).get(agentId) as AgentRow | undefined;
    return row && { ...agentView(row, this.store.trustedNow()), publicKey: row.publicKey };
  }

  snapshot(): UpgradeSnapshot {
    const now = this.store.trustedNow();
    const agents = this.store.db.prepare(`${AGENTS} ORDER BY a.created_at DESC`).all() as AgentRow[];
    const operations = this.store.db.prepare(`${OPERATIONS} WHERE ${ACTIVE} OR operation_id IN
      (SELECT operation_id FROM platform_upgrade_operations ORDER BY updated_at DESC LIMIT 100) ORDER BY updated_at DESC`).all() as Stored[];
    return { agents: agents.map(row => agentView(row, now)), operations: operations.map(op => view(op)) };
  }

  private load(operationId: string) {
    const op = this.store.db.prepare(`${OPERATIONS} WHERE operation_id=?`).get(operationId) as Stored | undefined;
    requirePlatform(op, 'resource/not-found');
    return op;
  }

  private active(targetId: string) {
    return this.store.db.prepare(`${OPERATIONS} WHERE target_id=? AND ${ACTIVE}`).get(targetId) as Stored | undefined;
  }

  detail(operationId: string): UpgradeOperation {
    const op = this.load(operationId);
    const events = this.store.db.prepare(`SELECT seq,at,actor,phase,error_code AS errorCode,detail
      FROM platform_upgrade_events WHERE operation_id=? ORDER BY seq`).all(operationId) as UpgradeEvent[];
    return view(op, events);
  }

  register(input: UpgradeAgentRegister) {
    requirePlatform(parseUpgradeAgentRegister(input));
    const { executorId, targetId, publicKey } = input;
    return this.store.transaction(now => {
      const db = this.store.db;
      const fp = ed25519Fingerprint(publicKey);
      requirePlatform(db.prepare("SELECT 1 FROM platform_bot_nodes WHERE node_id=? AND status='enabled' AND approval='approved'").get(targetId)
        && !db.prepare('SELECT 1 FROM platform_bot_nodes WHERE public_key=?').get(publicKey), 'permission/denied');
      const existing = this.agent(executorId);
      if (existing) requirePlatform(existing.nodeId === targetId && existing.publicKey === publicKey
        && (existing.status === 'pending' || existing.authorized), 'permission/denied');
      else {
        requirePlatform(!db.prepare('SELECT 1 FROM platform_upgrade_agents WHERE fingerprint=?').get(fp), 'operation/conflict');
        db.prepare(`INSERT INTO platform_upgrade_agents(agent_id,node_id,public_key,fingerprint,status,created_at)
          VALUES (?,?,?,?,'pending',?)`).run(executorId, targetId, publicKey, fp, now);
        this.store.audit(now, 'upgrade.agent.register', executorId, targetId, fp);
      }
      return { executorId, targetId, status: existing?.status ?? 'pending', authEpoch: existing?.authEpoch ?? null };
    });
  }

  approve(actor: string, input: Binding) { return this.bind(actor, input, 'approved'); }
  revoke(actor: string, input: Binding) { return this.bind(actor, input, 'revoked'); }

  private bind(actor: string, { agentId, nodeId, fingerprint }: Binding, status: 'approved' | 'revoked') {
    return this.store.transaction(now => {
      const agent = this.agent(agentId);
      requirePlatform(agent && agent.nodeId === nodeId && agent.fingerprint === fingerprint, 'revision/conflict');
      const db = this.store.db;
      if (status === 'approved') {
        requirePlatform(agent.status === 'pending' && !db.prepare("SELECT 1 FROM platform_upgrade_agents WHERE node_id=? AND status='approved'").get(nodeId), 'operation/conflict');
        db.prepare(`UPDATE platform_upgrade_agents SET status='approved',auth_epoch=(SELECT node_epoch FROM platform_bot_nodes WHERE node_id=?)
          WHERE agent_id=?`).run(nodeId, agentId);
        requirePlatform(this.agent(agentId)?.authorized, 'permission/denied');
      } else {
        requirePlatform(agent.status !== 'revoked', 'operation/conflict');
        db.prepare("UPDATE platform_upgrade_agents SET status='revoked' WHERE agent_id=?").run(agentId);
        const op = this.active(nodeId);
        if (op && op.executorId === agentId && op.phase !== 'unknown') {
          this.transition(op, op.intentDelivered ? 'unknown' : 'cancelled', actor, now, 'upgrade/agent-revoked');
        }
      }
      this.store.audit(now, `upgrade.agent.${status}`, actor, agentId, JSON.stringify({ nodeId, fingerprint }));
      const { publicKey, ...result } = this.agent(agentId)!;
      return result;
    });
  }

  private revision(targetId: string) {
    const row = this.store.db.prepare('SELECT revision,registration FROM platform_upgrade_revisions WHERE target_id=?').get(targetId);
    return { revision: Number(row?.revision ?? 0), registration: Number(row?.registration ?? 0) };
  }

  private inspect({ targetProduct, targetId, releaseId }: Target, operationId: string, actor: string, preflightExpiresAt: number) {
    requirePlatform(targetProduct === 'bot-runtime' && isBotNodeId(targetId) && releaseIdIsValid(releaseId));
    const row = this.store.db.prepare(`${AGENTS} WHERE a.node_id=? AND a.status='approved'`).get(targetId) as AgentRow | undefined;
    const agent = row && agentView(row, this.store.trustedNow());
    const item = this.versions.list({ product: targetProduct, nodeId: targetId }).items[0];
    requirePlatform(agent?.online && agent.authEpoch && agent.currentVersion && agent.currentReference && agent.buildReference
      && item?.authorized && item.observation && item.version === agent.currentVersion
      && item.observation.actualReference === agent.buildReference, 'revision/conflict');
    const candidate = this.catalog?.botUpgradeCandidate(releaseId, agent.currentReference);
    requirePlatform(candidate && isBotUpgradeCompatible(candidate.manifest, item.observation)
      && compareVersion(agent.currentVersion, candidate.manifest.version) === 1
      && !agent.currentReference.endsWith(`@sha256:${candidate.manifest.sha256}`), 'revision/conflict');
    const { manifest } = candidate;
    const intent = { operationId, executorId: agent.agentId, targetProduct, targetId, releaseId, expectedAuthEpoch: agent.authEpoch,
      currentVersion: agent.currentVersion, currentReference: agent.currentReference, buildReference: agent.buildReference,
      targetVersion: manifest.version, targetReference: manifest.reference, targetSha256: manifest.sha256 } as const;
    const expectedTargetRevision = this.revision(targetId).revision;
    const confirmationDigest = digest({ actor, intent, expectedTargetRevision, preflightExpiresAt, candidate, fingerprint: agent.fingerprint });
    return { intent, expectedTargetRevision, confirmationDigest, manifest };
  }

  preflight(actor: string, target: Target) {
    return this.store.transaction(now => {
      const operationId = platformId('uop_');
      const until = now + PREFLIGHT_MS;
      const { intent: i, expectedTargetRevision, confirmationDigest } = this.inspect(target, operationId, actor, until);
      requirePlatform(!this.active(i.targetId), 'operation/conflict');
      this.store.db.prepare(`INSERT INTO platform_upgrade_operations(operation_id,target_product,target_id,executor_id,release_id,
        actor,expected_target_revision,expected_auth_epoch,phase,current_version,current_reference,build_reference,target_version,
        target_reference,target_sha256,confirmation_digest,preflight_expires_at,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,'awaiting-confirmation',?,?,?,?,?,?,?,?,?,?)`)
        .run(operationId, i.targetProduct, i.targetId, i.executorId, i.releaseId, actor, expectedTargetRevision, i.expectedAuthEpoch,
          i.currentVersion, i.currentReference, i.buildReference, i.targetVersion, i.targetReference, i.targetSha256, confirmationDigest, until, now, now);
      const op = this.load(operationId);
      this.event(op, actor, now, confirmationDigest);
      return { ...view(op), checks: { online: true, executorOnline: true, capability: true, authorized: true, idle: true,
        busyReasons: [], compatibility: true, artifact: true, offlineSignature: true, noActiveOperation: true } };
    });
  }

  private recheck(op: Stored) {
    const check = this.inspect(op, op.operationId, op.actor, op.preflightExpiresAt);
    requirePlatform(op.confirmationDigest === check.confirmationDigest, 'revision/conflict');
    return check;
  }

  confirm(actor: string, input: Confirmation) {
    return this.store.transaction(now => {
      const op = this.load(input.operationId);
      requirePlatform(actor === op.actor && op.targetProduct === input.targetProduct && op.targetId === input.targetId
        && op.releaseId === input.releaseId && op.confirmationDigest === input.confirmationDigest, 'revision/conflict');
      if (op.phase === 'queued' && op.intentExpiresAt! > now) return view(op);
      requirePlatform(op.phase === 'awaiting-confirmation' && op.preflightExpiresAt > now, 'operation/conflict');
      const { intent, manifest } = this.recheck(op);
      op.confirmedAt = now;
      op.intentExpiresAt = Math.min(now + BOT_UPGRADE_INTENT_LIFETIME_MS, manifest.expiresAt);
      op.signedIntent = platformCanonicalJson(this.signing.signBotUpgradeIntent({ ...intent, issuedAt: now, expiresAt: op.intentExpiresAt }));
      this.transition(op, 'queued', actor, now);
      return view(op);
    });
  }

  cancel(actor: string, { operationId }: { operationId: string }) {
    return this.store.transaction(now => {
      const op = this.load(operationId);
      if (this.expire(op, now) || op.phase === 'cancel-requested' || op.phase === 'cancelled') return view(op);
      requirePlatform(op.phase === 'awaiting-confirmation' || op.phase === 'queued', 'operation/conflict');
      this.transition(op, op.intentDelivered ? 'cancel-requested' : 'cancelled', actor, now);
      return view(op);
    });
  }

  resolve(actor: string, { operationId, observedVersion, observedReference, note, evidenceDigest }: Resolution) {
    requirePlatform(typeof note === 'string' && note.trim() && note.length <= 512 && !/[\p{Cc}\p{Cs}]/u.test(note)
      && typeof evidenceDigest === 'string' && /^[a-f0-9]{64}$/.test(evidenceDigest));
    return this.store.transaction(now => {
      const op = this.load(operationId);
      requirePlatform(op.phase === 'unknown', 'operation/conflict');
      const item = this.versions.list({ product: 'bot-runtime', nodeId: op.targetId }).items[0];
      requirePlatform(item?.authorized && item.version && item.version === observedVersion && item.observation?.actualReference
        && item.observation.actualReference === observedReference && item.observedAt! > op.updatedAt, 'revision/conflict');
      Object.assign(op, { observedVersion, observedReference, resolutionNote: note.trim(), resolvedBy: actor, evidenceDigest });
      this.transition(op, 'resolved', actor, now, op.errorCode, JSON.stringify({ observedVersion, observedReference,
        observedAt: item.observedAt, health: item.observation.health, evidenceDigest, note: op.resolutionNote }));
      return view(op);
    });
  }

  private authorize(executorId: string, targetId: string) {
    const agent = this.agent(executorId);
    requirePlatform(agent?.authorized && agent.nodeId === targetId, 'permission/denied');
    return agent;
  }

  private signedIntent(op: Stored, now: number) {
    const signed: SignedBotUpgradeIntent = JSON.parse(op.signedIntent!);
    const verified = verifyBotUpgradeIntent(signed, { ...op, issuer: this.store.issuer, keyset: this.signing.trust.currentKeyset(),
      time: { now, lastTrustedNow: now, trusted: true }, verify: verifyEd25519 });
    requirePlatform(verified && digest(identity(verified)) === digest(identity(op)) && verified.issuedAt === op.confirmedAt
      && verified.expiresAt === op.intentExpiresAt, 'revision/conflict');
    return signed;
  }

  pull({ executorId, targetId, ...facts }: UpgradeAgentPull & { executorId: string; targetId: string }): UpgradeAgentPullResult {
    requirePlatform(parseUpgradeAgentPull(facts));
    return this.store.transaction(now => {
      this.authorize(executorId, targetId);
      this.store.db.prepare(`UPDATE platform_upgrade_agents SET last_seen_at=?,current_version=?,current_reference=?,build_reference=? WHERE agent_id=?`)
        .run(now, facts.currentVersion, facts.currentReference, facts.buildReference, executorId);
      const op = this.active(targetId);
      const empty = { intent: null, manifest: null, cancel: null };
      if (!op || op.executorId !== executorId || this.expire(op, now)) return empty;
      if (op.phase === 'cancel-requested') return { ...empty, cancel: identity(op) };
      if (op.phase !== 'queued' || op.intentDelivered) return empty;
      const { manifest } = this.recheck(op);
      const intent = this.signedIntent(op, now);
      op.intentDelivered = 1;
      this.transition(op, 'queued', executorId, now, null, 'intent-delivered');
      return { intent, manifest, cancel: null };
    });
  }

  private delivered(input: UpgradeAgentAccept) {
    const agent = this.authorize(input.executorId, input.targetId);
    const op = this.load(input.operationId);
    requirePlatform(agent.authEpoch === op.expectedAuthEpoch && op.intentDelivered
      && digest(identity(op)) === digest(identity(input)), 'operation/conflict');
    return op;
  }

  accept(input: UpgradeAgentAccept) {
    requirePlatform(parseUpgradeAgentAccept(input));
    return this.store.transaction(now => {
      const op = this.delivered(input);
      if (this.expire(op, now) || op.phase === 'cancel-requested') return receipt(op);
      requirePlatform(op.phase === 'queued' || op.phase === 'accepted', 'operation/conflict');
      this.recheck(op);
      this.signedIntent(op, now);
      if (op.phase === 'accepted') return receipt(op);
      op.startedAt = now;
      this.transition(op, 'accepted', op.executorId, now);
      return receipt(op);
    });
  }

  private matches(op: Stored, report: UpgradeAgentReport) {
    const rollback = report.phase === 'rolled-back';
    const item = this.versions.list({ product: 'bot-runtime', nodeId: op.targetId }).items[0];
    return report.resultDigest === upgradeAgentResultDigest(report)
      && report.actualVersion === (rollback ? op.currentVersion : op.targetVersion)
      && report.actualReference === (rollback ? op.currentReference : op.targetReference)
      && (!rollback || report.buildReference === op.buildReference)
      && op.runningRegistration !== null && this.revision(op.targetId).registration > op.runningRegistration
      && item?.authorized && item.version === report.actualVersion && item.observation?.health === 'healthy'
      && item.observation.actualReference === report.buildReference;
  }

  report(input: UpgradeAgentReport) {
    const parsed = classifyUpgradeAgentReport(input);
    requirePlatform(parsed);
    const { report, conflict } = parsed;
    return this.store.transaction(now => {
      const op = this.delivered(report);
      const hash = digest(report);
      if (this.expire(op, now)) return receipt(op);
      if (op.lastReportSeq === report.seq && op.lastReportDigest === hash) return receipt(op);
      requirePlatform(report.seq > op.lastReportSeq, 'revision/conflict');
      const allowed: Partial<Record<UpgradePhase, UpgradePhase[]>> = {
        queued: ['unknown'], 'cancel-requested': ['cancelled','unknown'], accepted: ['draining','unknown'],
        draining: ['draining','running','failed','unknown'], running: ['running','verifying','rolled-back','failed','unknown'],
        verifying: ['verifying','reconciled','rolled-back','unknown'],
      };
      requirePlatform(allowed[op.phase]?.includes(report.phase), 'operation/conflict');
      requirePlatform(report.reportedAt >= op.confirmedAt! - PLATFORM_CLOCK_TOLERANCE_MS
        && report.reportedAt <= now + PLATFORM_CLOCK_TOLERANCE_MS, 'revision/conflict');
      let phase = report.phase, error = report.errorCode;
      if (phase === 'running' && op.phase === 'draining') {
        // The old container may already be stopped. Recheck both signatures without requiring its heartbeat.
        this.signedIntent(op, now);
        const candidate = this.catalog?.botUpgradeCandidate(op.releaseId, op.currentReference);
        requirePlatform(candidate?.manifest.reference === op.targetReference && candidate.manifest.version === op.targetVersion, 'revision/conflict');
        op.runningRegistration = this.revision(op.targetId).registration;
        op.rollbackReference = report.rollbackReference;
      }
      // A failed receipt denies execution. Once running was acknowledged it cannot prove a clean abort.
      if (conflict || (op.phase === 'running' && phase === 'failed')
        || ((phase === 'reconciled' || phase === 'rolled-back') && !this.matches(op, report))
        || (op.rollbackReference && report.rollbackReference && op.rollbackReference !== report.rollbackReference)) {
        phase = 'unknown';
        error = 'upgrade/evidence-mismatch';
      }
      op.lastReportSeq = report.seq;
      op.lastReportAt = now;
      op.lastReportDigest = hash;
      op.actualVersion = report.actualVersion;
      op.actualReference = report.actualReference;
      op.actualBuildReference = report.buildReference;
      op.evidenceDigest = conflict ? hash : report.resultDigest;
      this.transition(op, phase, op.executorId, now, error, JSON.stringify({ seq: report.seq, phase: report.phase,
        ...(conflict ? { executionStarted: report.executionStarted, health: report.health, rollbackEvidence: report.rollbackEvidence,
          actualVersion: report.actualVersion, actualReference: report.actualReference, buildReference: report.buildReference,
          errorCode: report.errorCode } : {}),
        digest: hash, resultDigest: report.resultDigest, rollbackReference: report.rollbackReference }));
      return receipt(op);
    });
  }

  private expire(op: Stored, now: number) {
    if (op.phase === 'awaiting-confirmation' && op.preflightExpiresAt <= now) {
      this.transition(op, 'expired', 'system:upgrade', now, 'upgrade/preflight-expired');
    } else if (op.phase === 'queued' && op.intentExpiresAt! <= now) {
      this.transition(op, op.intentDelivered ? 'unknown' : 'expired', 'system:upgrade', now, 'upgrade/intent-expired');
    } else if (['accepted','draining','running','verifying','cancel-requested'].includes(op.phase)
      && now - (op.lastReportAt ?? op.updatedAt) >= HEARTBEAT_MS) {
      this.transition(op, 'unknown', 'system:upgrade', now, 'upgrade/heartbeat-timeout');
    } else return false;
    return true;
  }

  recover() {
    return this.store.transaction(now => {
      const rows = this.store.db.prepare(`${OPERATIONS} WHERE ${ACTIVE} AND phase<>'unknown'`).all() as Stored[];
      for (const op of rows) {
        if (this.expire(op, now)) continue;
        const agent = this.agent(op.executorId);
        if (!agent?.authorized || agent.nodeId !== op.targetId || agent.authEpoch !== op.expectedAuthEpoch) {
          this.transition(op, op.intentDelivered ? 'unknown' : 'cancelled', 'system:upgrade', now, 'upgrade/authorization-changed');
        }
      }
    });
  }

  private event(op: Stored, actor: string, now: number, detail: string | null) {
    this.store.db.prepare(`INSERT INTO platform_upgrade_events(operation_id,seq,at,actor,phase,error_code,detail)
      SELECT ?,COALESCE(MAX(seq),0)+1,?,?,?,?,? FROM platform_upgrade_events WHERE operation_id=?`)
      .run(op.operationId, now, actor, op.phase, op.errorCode, detail, op.operationId);
    this.store.audit(now, `upgrade.${op.phase}`, actor, op.operationId, detail ?? op.errorCode ?? undefined);
  }

  private transition(op: Stored, phase: UpgradePhase, actor: string, now: number, error: string | null = null, detail: string | null = null) {
    const prior = op.phase;
    op.phase = phase;
    op.updatedAt = now;
    op.errorCode = error;
    if (['reconciled','failed','rolled-back','cancelled','expired','resolved'].includes(phase)) op.finishedAt = now;
    const result = this.store.db.prepare(`UPDATE platform_upgrade_operations SET phase=?,updated_at=?,error_code=?,
      confirmed_at=?,intent_expires_at=?,signed_intent=?,intent_delivered=?,started_at=?,running_registration=?,rollback_reference=?,
      last_report_at=?,last_report_seq=?,last_report_digest=?,actual_version=?,actual_reference=?,actual_build_reference=?,
      evidence_digest=?,observed_version=?,observed_reference=?,resolution_note=?,resolved_by=?,finished_at=?
      WHERE operation_id=? AND phase=?`).run(phase, now, error, op.confirmedAt, op.intentExpiresAt, op.signedIntent,
        op.intentDelivered, op.startedAt, op.runningRegistration, op.rollbackReference, op.lastReportAt, op.lastReportSeq,
        op.lastReportDigest, op.actualVersion, op.actualReference, op.actualBuildReference, op.evidenceDigest, op.observedVersion,
        op.observedReference, op.resolutionNote, op.resolvedBy, op.finishedAt, op.operationId, prior);
    requirePlatform(result.changes === 1, 'revision/conflict');
    this.event(op, actor, now, detail);
  }
}
