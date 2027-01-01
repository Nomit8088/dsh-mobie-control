import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign as cryptoSign,
  verify as cryptoVerify,
  type KeyObject,
} from "node:crypto";
import { isPersonalQueueActor } from './personal-queue.ts';
import {
  BOT_CAP_AGENT_PROFILE,
  BOT_CAP_BROWSER,
  BOT_CAP_CHAT_FEATURES,
  BOT_CAP_CORE,
  BOT_CAP_COMPUTER,
  BOT_CAP_MEMORY,
  BOT_CAP_PERSONAL_SETTINGS, BOT_CAP_PERSONAL,
  BOT_CAP_ACCOUNT_CONNECTORS,
  BOT_CAP_CONNECTOR_ACCESS,
  BOT_CAP_GOOGLE_CONNECTION,
  BOT_CAP_CLI_CONNECTORS,
  BOT_CAP_MCP_CONNECTIONS,
  BOT_CAP_MCP_TOOL_DIRECTORY,
  BOT_CAP_MAIL_CONNECTION,
  BOT_CAP_GITLAB_CONNECTION, BOT_CAP_GITLAB_PROJECT_READ,
  BOT_CAP_CTEAM_CONNECTION,
  BOT_CAP_DSH_DISPATCH, BOT_CAP_TASKS, BOT_CAP_TASKS_VIEW, BOT_CAP_TASK_INTERACTIONS, BOT_CAP_TASK_FILES, BOT_CAP_TASK_QUEUE, BOT_CAP_TASK_REFUSAL, BOT_CAP_TASK_BIND_REFUSAL, BOT_CAP_TASK_ANCHORS, BOT_CAP_TASK_COMMAND_READ, BOT_CAP_TASKS_EXECUTE,
  BOT_CAP_OBSIDIAN_CONNECTION,
  BOT_CAP_ROUTE_OPTIONS,
  BOT_CAP_CHAT_FOLLOW, BOT_CAP_COORD_PLAN, BOT_CAP_COORD_TOPICS, BOT_CAP_COORD_VIEW, BOT_CAP_PENDING_DISPATCH, BOT_CAP_TASK_PUSH,
  BOT_CAP_WORK_LOOKUP, BOT_CAP_WORK_ENTRY, BOT_CAP_TOOL_TRACE, isBotChatModelId, isBotWorkThread,
  BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_PRIVATE_LEGACY_LIVE, BOT_CAP_REPLY_ACTIONS, BOT_CAP_AUTO_REVIEW, BOT_CAP_REVIEW_ROUTING,
  BOT_CAP_DISPATCH_CONFIG,
  BOT_CAP_DISPATCH_RECEIPTS, BOT_CAP_DISPATCH_PLAN, BOT_CAP_PRIVATE_REVISE,
  BOT_CAP_MODEL_OPTIONS,
  BOT_CAP_REASONING,
  BOT_CAP_RECENT_HISTORY,
  BOT_CAP_SCHEDULES,
  BOT_CAP_SEARCH,
  BOT_CAP_SKILLS,
  BOT_CAP_MANAGED_SKILLS,
  BOT_CAP_MANAGED_SKILLS_DISPATCH,
  BOT_CAP_THREADS,
  BOT_CAP_THREAD_SUGGEST,
  isBotCoordTopicId,
  BOT_CAP_TURN_SOURCES,
  BOT_CAP_TURN_STATUS,
  BOT_CHAT_ATTACHMENT_MIME_TYPES,
  BOT_DEFAULT_LIMITS,
  BOT_CAP_GROUPS,
  BOT_CAP_GROUP_SENDER_NAME,
  BOT_CAP_KNOWLEDGE, BOT_CAP_KNOWLEDGE_HUB,
  BOT_CAP_SPACES,
  BOT_CAP_MULTI_USER_GROUPS,
  BOT_SHARED_GROUP_ANCHOR,
  BOT_SHARED_GROUP_MAX_PER_ACCOUNT,
  BOT_GROUP_MAX_BOTS,
  BOT_GROUP_MAX_CHAIN_REPLIES,
  BOT_GROUP_MAX_GROUPS_PER_ACCOUNT,
  BOT_PROTOCOL_PATH,
  BOT_PROTOCOL_VERSION,
  BotError,
  PLATFORM_CHALLENGE_LIFETIME_MS,
  b64urlDecode,
  b64urlEncode,
  botAuthEpochsEqual,
  botMainThreadId,
  botSigningBytes,
  checkPlatformTime,
  computeBotBindingId,
  sameBotSharedGroupScope,
  computeBotOfferDigest,
  isBotChatImageMimeType,
  parseBotHandshakeFrame,
  verifyBotAppProof,
  verifyBotNodeProof,
  verifyBotSigned,
  type BotAcceptedFrame,
  type BotAccessRevokedReason,
  type BotAccountPermissions,
  type BotAccountPolicyEntry,
  type BotAccountQuotas,
  type BotActiveTurnSnapshot,
  type BotAuthEpoch,
  type BotBinding,
  type BotChallengeFrame,
  type BotChatFeatures,
  type BotComputerContext,
  type BotContextV1,
  type BotDefinitionPolicyEntry,
  type BotErrorCode,
  type BotHandshakeChallenge,
  type BotHandshakeRejectCode,
  type BotHelloFrame,
  type TrustKeyset,
  type BotLease,
  type BotModelOptions,
  type BotNodeCapabilitiesReport,
  type BotNodePolicySnapshot,
  type BotOfferFrame,
  type BotPurpose,
  type BotReasoningEffort,
  type BotRejectedFrame,
  type BotSha256Hex,
  type BotSigned,
  type BotSubjectEpochEntry,
  type BotSharedGroupPolicy,
  type BotSharedGroupScope,
  type BotUnsigned,
  type BotVerify,
  type PlatformTime,
} from "@dsh-mobile/protocol";
import {
  autoReviewRollout,
  dshTaskQueueEnabled,
  dshTaskWritesEnabled,
  getEffectiveBotDefinition,
  privateChatAccountEnabled,
  readToolExclusion,
  workFollowEnabled,
  resolveBotMemoryConfig,
  resolveBotDefaultMaxSteps,
  resolveBotThreadsConfig,
  resolveEffectiveQuotas,
  type BotRuntimeConfig,
  type EffectiveBotDefinition,
} from "./config.ts";
import type { BotLedger } from "./ledger.ts";
import { BotModelCatalogManager } from "./model-catalog.ts";
import type { BotActorScope, BotCapabilityPack } from "./types.ts";

// ---------------------------------------------------------------------------
// Node.js Ed25519 / SHA-256 adapters for @dsh-mobile/protocol callbacks
// ---------------------------------------------------------------------------

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export interface Ed25519KeyPair {
  readonly publicKeyB64Url: string;
  readonly fingerprint: string;
  readonly privateKey: KeyObject;
  readonly publicKey: KeyObject;
}

export const nodeSha256Hex: BotSha256Hex = (data: Uint8Array): string =>
  createHash("sha256").update(data).digest("hex");

export const nodeVerifyEd25519: BotVerify = (
  rawPublicKey: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
): boolean => {
  if (rawPublicKey.length !== 32 || signature.length !== 64) return false;
  try {
    const der = Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(rawPublicKey)]);
    const key = createPublicKey({ key: der, format: "der", type: "spki" });
    return cryptoVerify(null, Buffer.from(message), key, Buffer.from(signature));
  } catch {
    return false;
  }
};

export function generateBotEd25519KeyPair(): Ed25519KeyPair {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  const rawPub = spki.subarray(spki.length - 32);
  const publicKeyB64Url = b64urlEncode(rawPub);
  const fingerprint = nodeSha256Hex(rawPub);
  return { publicKeyB64Url, fingerprint, privateKey, publicKey };
}

export function signBotEnvelope<P extends BotPurpose>(
  unsigned: BotUnsigned<P> & { readonly purpose: P },
  privateKey: KeyObject,
): BotSigned<P> {
  const bytes = botSigningBytes(unsigned);
  const sig = cryptoSign(null, Buffer.from(bytes), privateKey);
  return {
    ...unsigned,
    signature: b64urlEncode(sig),
  } as unknown as BotSigned<P>;
}

// ---------------------------------------------------------------------------
// Authenticated session descriptor & runtime fence result types
// ---------------------------------------------------------------------------

/** Transport-fenced execution identity. A delegated group speaker carries policy evidence, not a new signed lease. */
export interface BotSessionActor {
  readonly groupScope?: BotSharedGroupScope;
  readonly nodeId: string;
  readonly botId: string;
  readonly accountId: string;
  readonly registrationId: string;
  readonly deviceId: string;
  readonly loginSessionId: string;
  readonly deviceKeyFingerprint: string;
  readonly leaseId: string;
  readonly bindingId: string;
  readonly authEpoch: BotAuthEpoch;
  readonly leaseExpiresAt: number;
  readonly loginAbsoluteExpiresAt: number;
  readonly scope: BotActorScope;
  readonly context: BotContextV1;
}

export interface BotAuthenticatedSession extends BotSessionActor {
  readonly workOffer?: readonly string[];
  /** Pinned at handshake. A connector-only session cannot grow a computer grant. */
  readonly workDispatch?: true;
  readonly traceOffer?: readonly string[];
  /** Server-only accessor for the original authenticated envelope. */
  readonly getSignedLease: () => BotSigned<"bot-lease">;
}

export type BotRuntimeFenceResult =
  | { readonly allowed: true; readonly policy: BotNodePolicySnapshot }
  | {
      readonly allowed: false;
      readonly code: BotErrorCode;
      readonly revokeReason: BotAccessRevokedReason;
      readonly currentEpoch?: BotAuthEpoch;
    };

export type BotNodeHandshakeStep =
  | { readonly ok: true; readonly state: "awaiting-hello"; readonly frame: BotChallengeFrame }
  | {
      readonly ok: true;
      readonly state: "accepted";
      readonly frame: BotAcceptedFrame;
      readonly session: BotAuthenticatedSession;
    }
  | { readonly ok: false; readonly frame: BotRejectedFrame; readonly code: BotHandshakeRejectCode };

export interface PolicyApplyDiff {
  readonly policyRevision: number;
  readonly revokedUserBots: ReadonlyArray<{ readonly botId: string; readonly accountId: string }>;
  readonly revokedAccounts: readonly string[];
  readonly schedulesDisabledAccounts: readonly string[];
  readonly computerDisabledAccounts: readonly string[];
  readonly connectorsDisabledAccounts: readonly string[];
  readonly enterpriseConnectorsDisabledAccounts: readonly string[];
  readonly intranetConnectorsDisabledAccounts: readonly string[];
  readonly dshDispatchDisabledAccounts: readonly string[];
  readonly revokedRegistrations: ReadonlyArray<{
    readonly accountId: string;
    readonly botId: string;
    readonly deviceId: string;
    readonly registrationId: string;
    readonly previousAuthEpoch: BotAuthEpoch;
    readonly authEpoch?: BotAuthEpoch;
  }>;
  readonly revokedLoginSessions: readonly string[];
}

export interface BotAdmissionControllerOptions {
  readonly config: BotRuntimeConfig;
  readonly nodeKeyPair: Ed25519KeyPair;
  readonly ledger: BotLedger;
  readonly modelCatalog?: BotModelCatalogManager;
  readonly getNodeCapabilities?: () => BotNodeCapabilitiesReport;
  readonly getTime: () => PlatformTime;
  readonly getKeyset?: () => TrustKeyset | null;
  readonly getSignedPolicy?: () => BotSigned<"bot-policy"> | null;
  readonly getActiveTurnSnapshot?: (botId: string, accountId: string) => BotActiveTurnSnapshot | null;
  readonly getPublicWebReadiness?: (bot: EffectiveBotDefinition) => { search: boolean; read: boolean };
  readonly managedSkillsEnabled?: boolean;
  /** P4-D: a node-local task file snapshot store is configured. Gates `BOT_CAP_TASK_FILES`. Default false. */
  readonly taskFilesEnabled?: boolean;
  /** Only an assembly with both negotiated bind send and lookup clients may opt in. */
  readonly taskBindRefusalEnabled?: boolean;
  /** P7: the runtime wired space routing (`spaces.enabled`). Gates `BOT_CAP_SPACES`. Default false. */
  readonly spacesEnabled?: boolean;
  /** P6: the runtime wired a knowledge service (requires spaces). Gates `BOT_CAP_KNOWLEDGE`. Default false. */
  readonly knowledgeEnabled?: boolean;
  readonly getSkillContext?: (scope: BotActorScope, authEpoch: BotAuthEpoch, caps: readonly string[]) => {
    readonly maxPrivateSkills: number;
    readonly publicCount: number;
    readonly privateCount: number;
  };
  readonly allowedAttachmentMimeTypes?: readonly string[];
}

const DEFAULT_NODE_CAPABILITIES: BotNodeCapabilitiesReport = {
  webSearch: false,
  webRead: false,
  browser: false,
  schedules: true,
  googleConnector: false,
};

function rejectStep(code: BotHandshakeRejectCode, message?: string): BotNodeHandshakeStep {
  return {
    ok: false,
    code,
    frame: message ? { t: "bot/rejected", code, message } : { t: "bot/rejected", code },
  };
}

/**
 * Authoritative `/bot/v1` admission & runtime fence controller.
 *
 * Responsibilities:
 * - Verifies Gateway-signed `BotNodePolicySnapshot` and caches verified policy
 *   signature while synchronously re-checking clock monotonicity, snapshot TTL,
 *   4-dimension `authEpoch`, `loginRevocations`, account policies, and grant/registration states
 *   on every handshake step, streaming chunk, tool step, heartbeat, and schedule fire.
 * - Fails closed (`authority/unavailable`) whenever the local signed policy is
 *   missing, invalid, expired, or the node clock is untrusted / rolled back.
 */
export class BotAdmissionController {
  readonly #config: BotRuntimeConfig;
  readonly #nodeKeyPair: Ed25519KeyPair;
  readonly #ledger: BotLedger;
  readonly #modelCatalog: BotModelCatalogManager;
  readonly #getNodeCapabilities: () => BotNodeCapabilitiesReport;
  readonly #getTime: () => PlatformTime;
  readonly #getKeysetOverride?: () => TrustKeyset | null;
  readonly #getSignedPolicyOverride?: () => BotSigned<"bot-policy"> | null;
  readonly #getActiveTurnSnapshot?: (botId: string, accountId: string) => BotActiveTurnSnapshot | null;
  readonly #getPublicWebReadiness?: BotAdmissionControllerOptions["getPublicWebReadiness"];
  readonly #managedSkillsEnabled: boolean;
  readonly #taskFilesEnabled: boolean;
  readonly taskBindRefusalEnabled: boolean;
  readonly #spacesEnabled: boolean;
  readonly #knowledgeEnabled: boolean;
  readonly #getSkillContext?: BotAdmissionControllerOptions["getSkillContext"];
  readonly #allowedAttachmentMimeTypes?: readonly string[];
  #sharedRestrictionRevision = 0;

  // Signature verification memoization for hot-path runtime chunk checks.
  // Expiry, clock trust, and every policy field are ALWAYS checked live.
  #verifiedPolicyCache: {
    readonly rawSig: string;
    readonly keysetVersion: number;
    readonly kid: string;
    readonly envelope: BotSigned<"bot-policy">;
  } | null = null;

  constructor(options: BotAdmissionControllerOptions) {
    this.#config = options.config;
    this.#nodeKeyPair = options.nodeKeyPair;
    this.#ledger = options.ledger;
    this.#modelCatalog = options.modelCatalog ?? new BotModelCatalogManager({ config: options.config });
    this.#getNodeCapabilities = options.getNodeCapabilities ?? (() => DEFAULT_NODE_CAPABILITIES);
    this.#getTime = options.getTime;
    this.#getKeysetOverride = options.getKeyset;
    this.#getSignedPolicyOverride = options.getSignedPolicy;
    this.#getActiveTurnSnapshot = options.getActiveTurnSnapshot;
    this.#getPublicWebReadiness = options.getPublicWebReadiness;
    this.#managedSkillsEnabled = options.managedSkillsEnabled === true;
    this.#taskFilesEnabled = options.taskFilesEnabled === true;
    this.taskBindRefusalEnabled = options.taskBindRefusalEnabled === true;
    this.#spacesEnabled = options.spacesEnabled === true;
    this.#knowledgeEnabled = this.#spacesEnabled && options.knowledgeEnabled === true;
    this.#getSkillContext = options.getSkillContext;
    this.#allowedAttachmentMimeTypes = options.allowedAttachmentMimeTypes;
  }

  get nodeId(): string {
    return this.#config.nodeId;
  }

  get platformId(): string {
    return this.#config.platformId;
  }

  get platformOrigin(): string {
    return this.#config.platformOrigin;
  }

  get nodeKeyPair(): Ed25519KeyPair {
    return this.#nodeKeyPair;
  }

  get ledger(): BotLedger {
    return this.#ledger;
  }

  get modelCatalog(): BotModelCatalogManager {
    return this.#modelCatalog;
  }

  /** True only when node config explicitly opts into `dshDispatch.enabled && dshDispatch.taskWrites`. */
  taskWritesEnabled(): boolean {
    return dshTaskWritesEnabled(this.#config);
  }

  routeOptionsEnabled(): boolean {
    return this.#config.dshDispatch?.enabled === true && this.#config.dshDispatch.executionTargets === true;
  }

  autoReviewStage(accountId: string) {
    return this.privateChatEnabled(accountId, BOT_CAP_PRIVATE_APPROVAL) && autoReviewRollout(this.#config.privateChat, accountId);
  }

  privateChatEnabled(accountId: string, cap: typeof BOT_CAP_PRIVATE_RECORDS | typeof BOT_CAP_PRIVATE_APPROVAL | typeof BOT_CAP_REPLY_ACTIONS | typeof BOT_CAP_DISPATCH_CONFIG | typeof BOT_CAP_TOOL_TRACE): boolean {
    const chat = this.#config.privateChat;
    return chat?.records === true && privateChatAccountEnabled(chat, accountId)
      && (cap === BOT_CAP_PRIVATE_RECORDS
        || (cap === BOT_CAP_REPLY_ACTIONS ? chat.replyActions === true
          : cap === BOT_CAP_TOOL_TRACE ? chat.toolTrace !== false && this.#config.readToolTrial?.enabled !== false
          : cap === BOT_CAP_DISPATCH_CONFIG ? chat.dispatchConfig === true && chat.approval === true && this.#config.dshDispatch?.enabled === true
          : chat.approval === true));
  }

  /** Requires DSH dispatch and an enabled personal queue. Host authorization is checked separately. */
  personalQueueEnabled(): boolean {
    return this.#config.dshDispatch?.enabled === true && this.#config.dshDispatch.personalQueue === true;
  }

  workDispatchEnabled(scope: BotActorScope) {
    return scope.permissions.dshDispatch === true && this.coordEnabled(BOT_CAP_COORD_VIEW)
      && this.#ledger.getDshDispatchSettings(scope.botId, scope.accountId).enabled;
  }

  workModel(scope: BotActorScope, override?: string) {
    if (resolveBotDefaultMaxSteps(this.#config) < 2 || (!scope.permissions.connectors && !this.workDispatchEnabled(scope))) return;
    const allowed = scope.allowedModels.filter(isBotChatModelId);
    const model = override ?? this.#ledger.getUserModel(scope.botId, scope.accountId, allowed)
      ?? (scope.defaultModel && allowed.includes(scope.defaultModel) ? scope.defaultModel : allowed[0]);
    if (model && allowed.includes(model) && !readToolExclusion(this.#config, model, this.#modelCatalog)) return model;
  }

  workFollowEnabled(_botId: string) {
    return workFollowEnabled(this.#config) && this.coordEnabled(BOT_CAP_TASK_PUSH);
  }

  coordEnabled(cap: string): boolean {
    const dsh = this.#config.dshDispatch;
    if (!dsh?.enabled) return false;
    if (cap === BOT_CAP_PENDING_DISPATCH) return dsh.pendingDispatch === true;
    return dsh.coordView !== false && (cap === BOT_CAP_COORD_VIEW || cap === BOT_CAP_CHAT_FOLLOW && workFollowEnabled(this.#config) || cap === BOT_CAP_TASK_PUSH && dsh.taskPush !== false
      || cap === BOT_CAP_COORD_TOPICS && dsh.coordTopics === true
      || cap === BOT_CAP_COORD_PLAN && dsh.coordPlan === true);
  }

  coordTopicOptions() {
    const enabled = this.coordEnabled(BOT_CAP_COORD_TOPICS);
    const dsh = this.#config.dshDispatch;
    return {
      autoCreate: enabled && dsh?.autoCreateTopics === true,
      autoArchive: enabled && dsh?.autoArchiveTopics === true,
      archiveDays: dsh?.topicArchiveDays ?? 7,
      maxPerBot: resolveBotThreadsConfig(this.#config).maxPerBot,
    };
  }
  coordPlanOptions() {
    return { maxConcurrent: Math.min(8, Math.max(1, this.#config.dshDispatch?.coordMaxConcurrent ?? 2)) };
  }

  /** True only when the runtime wired a task file snapshot store (P4-D). */
  /** P5 node queue switch (`dshDispatch.taskQueue === true`). Gates `BOT_CAP_TASK_QUEUE`. Default false. */
  taskQueueEnabled(): boolean {
    return dshTaskQueueEnabled(this.#config);
  }

  taskFilesEnabled(): boolean {
    return this.#taskFilesEnabled;
  }

  /** P7 node switch: space routing is wired. */
  spacesEnabled(): boolean {
    return this.#spacesEnabled;
  }

  /** P6 node switch: a knowledge service is wired (implies spaces). */
  knowledgeEnabled(): boolean {
    return this.#knowledgeEnabled;
  }

  getNodeCapabilities(): BotNodeCapabilitiesReport {
    return this.#getNodeCapabilities();
  }

  observeSharedRestriction(revision: number | null): void {
    if (revision !== null) this.#sharedRestrictionRevision = Math.max(this.#sharedRestrictionRevision, revision);
  }

  getBotConfig(botId: string): EffectiveBotDefinition | undefined {
    return getEffectiveBotDefinition(this.#config, this.#ledger, botId);
  }

  getAccountPolicy(policy: BotNodePolicySnapshot, accountId: string): BotAccountPolicyEntry | undefined {
    return policy.accountPolicies.find(entry => entry.accountId === accountId);
  }

  isComputerAuthorizedForAccount(accountId: string, accountPolicy?: BotAccountPolicyEntry): boolean {
    return (
      this.#config.computer?.enabled === true &&
      this.#config.computer.ownerAccountId === accountId &&
      accountPolicy?.status === "enabled" &&
      accountPolicy.permissions.computer === true
    );
  }

  /**
   * Reads the latest account-level quotas from the verified signed policy snapshot
   * (clamped by optional node `maxQuotas`), taking effect immediately on the next
   * turn, search, browser page, or schedule operation without disconnecting active WS clients.
   */
  getLiveAccountQuotas(accountId: string): BotAccountQuotas {
    const fresh = this.loadFreshPolicy();
    const accountPolicy = fresh.ok ? this.getAccountPolicy(fresh.policy, accountId) : undefined;
    return resolveEffectiveQuotas(this.#config, accountPolicy?.quotas);
  }

  /**
   * Computes effective trusted time incorporating the monotonic high-water mark
   * persisted in `ledger.sqlite`. Any clock rollback below `lastTrustedNow` fails closed.
   */
  getEffectiveTime(): PlatformTime {
    const raw = this.#getTime();
    const persistedHighWater = this.#ledger.getTrustedClockHighWater();
    return {
      now: raw.now,
      lastTrustedNow: Math.max(raw.lastTrustedNow, persistedHighWater),
      trusted: raw.trusted,
    };
  }

  getKeyset(): TrustKeyset | null {
    return this.#getKeysetOverride ? this.#getKeysetOverride() : this.#ledger.getKeyset();
  }

  getSignedPolicyEnvelope(): BotSigned<"bot-policy"> | null {
    return this.#getSignedPolicyOverride
      ? this.#getSignedPolicyOverride()
      : this.#ledger.getSignedPolicy();
  }

  /**
   * Verifies a Gateway-signed `BotNodePolicySnapshot`, persists it into `ledger.sqlite`,
   * and returns any newly revoked `(botId, accountId)` grants or `loginSessionId`s so
   * callers can immediately abort in-flight streams and pause schedules.
   */
  applySignedPolicy(
    signedPolicy: BotSigned<"bot-policy">,
    options: { allowRevisionReset?: boolean; controlCursor?: number } = {},
  ): PolicyApplyDiff {
    const time = this.getEffectiveTime();
    const keyset = this.getKeyset();
    if (!keyset) {
      throw new BotError("authority/unavailable", "platform keyset not bootstrapped");
    }

    const prevPolicy = this.getSignedPolicyEnvelope()?.payload ?? null;
    const verified = verifyBotSigned(signedPolicy, {
      purpose: "bot-policy",
      issuer: this.#config.platformId,
      audience: { kind: "bot-node", nodeId: this.#config.nodeId },
      keyset,
      time,
      verify: nodeVerifyEd25519,
    });
    if (!verified.ok) {
      throw new BotError(verified.error, "signed policy snapshot verification failed");
    }

    const nextPolicy = verified.value.payload;
    if (nextPolicy.nodeId !== this.#config.nodeId) {
      throw new BotError("auth/invalid", "policy snapshot nodeId mismatch");
    }


    const revokedUserBots: Array<{ botId: string; accountId: string }> = [];
    const seen = new Set<string>();
    const addRevoked = (botId: string, accountId: string) => {
      const k = `${botId}\0${accountId}`;
      if (!seen.has(k)) {
        seen.add(k);
        revokedUserBots.push({ botId, accountId });
      }
    };

    for (const grant of nextPolicy.grants) {
      if (grant.status !== "enabled") {
        addRevoked(grant.botId, grant.accountId);
      }
    }
    if (prevPolicy) {
      for (const prevGrant of prevPolicy.grants) {
        if (prevGrant.status === "enabled") {
          const next = nextPolicy.grants.find(
            g => g.botId === prevGrant.botId && g.accountId === prevGrant.accountId,
          );
          if (!next || next.status !== "enabled" || next.grantEpoch !== prevGrant.grantEpoch) {
            addRevoked(prevGrant.botId, prevGrant.accountId);
          }
        }
      }
    }

    // Account-level disable affects all grants for that account
    const revokedAccounts = new Set<string>();
    const schedulesDisabledAccounts = new Set<string>();
    const computerDisabledAccounts = new Set<string>();
    const connectorsDisabledAccounts = new Set<string>();
    const enterpriseConnectorsDisabledAccounts = new Set<string>();
    const intranetConnectorsDisabledAccounts = new Set<string>();
    const dshDispatchDisabledAccounts = new Set<string>();
    const connectorNodeRevoked = nextPolicy.nodeStatus !== "enabled" || nextPolicy.nodeApproval !== "approved" ||
      (prevPolicy !== null && nextPolicy.nodeEpoch !== prevPolicy.nodeEpoch);
    const revokedRegMap = new Map<string, PolicyApplyDiff["revokedRegistrations"][number]>();
    const addRevokedReg = (subject: BotSubjectEpochEntry, authEpoch?: BotAuthEpoch) => {
      const { accountId, botId, deviceId, registrationId, authEpoch: previousAuthEpoch } = subject;
      // A registration can have distinct grant epochs for several Bots. Retain the old tuple to revoke.
      revokedRegMap.set(`${accountId}\0${botId}\0${deviceId}\0${registrationId}`, {
        accountId, botId, deviceId, registrationId, previousAuthEpoch, ...(authEpoch ? { authEpoch } : {}),
      });
    };
    if (
      this.#config.computer?.enabled === true &&
      (nextPolicy.nodeStatus !== "enabled" ||
        nextPolicy.nodeApproval !== "approved" ||
        (prevPolicy !== null && nextPolicy.nodeEpoch !== prevPolicy.nodeEpoch))
    ) {
      computerDisabledAccounts.add(this.#config.computer.ownerAccountId);
    }
    for (const se of nextPolicy.subjectEpochs) {
      if (se.botId === BOT_SHARED_GROUP_ANCHOR) continue;
      if (se.accountStatus !== "active") {
        addRevoked(se.botId, se.accountId);
        revokedAccounts.add(se.accountId);
        schedulesDisabledAccounts.add(se.accountId);
        computerDisabledAccounts.add(se.accountId);
      }
      if (se.registrationStatus !== "enabled" || se.registrationApproval !== "approved") {
        addRevokedReg(se, se.authEpoch);
      }
    }
    if (prevPolicy) {
      for (const prevSe of prevPolicy.subjectEpochs) {
        if (prevSe.botId === BOT_SHARED_GROUP_ANCHOR) continue;
        const nextSe = nextPolicy.subjectEpochs.find(
          s =>
            s.nodeId === prevSe.nodeId &&
            s.botId === prevSe.botId &&
            s.accountId === prevSe.accountId &&
            s.registrationId === prevSe.registrationId &&
            s.deviceId === prevSe.deviceId,
        );
        if (nextSe && nextSe.authEpoch.account !== prevSe.authEpoch.account) connectorsDisabledAccounts.add(prevSe.accountId);
        if (
          !nextSe ||
          nextSe.registrationStatus !== "enabled" ||
          nextSe.registrationApproval !== "approved" ||
          !botAuthEpochsEqual(prevSe.authEpoch, nextSe.authEpoch)
        ) {
          addRevokedReg(prevSe, nextSe?.authEpoch);
        }
      }
    }
    for (const ap of nextPolicy.accountPolicies) {
      if (connectorNodeRevoked || ap.status !== "enabled" || (!prevPolicy && !ap.permissions.connectors)) {
        connectorsDisabledAccounts.add(ap.accountId);
      }
      if (ap.status !== "enabled") {
        revokedAccounts.add(ap.accountId);
        schedulesDisabledAccounts.add(ap.accountId);
        computerDisabledAccounts.add(ap.accountId);
      } else {
        if (!ap.permissions.schedules) {
          schedulesDisabledAccounts.add(ap.accountId);
        }
        if (ap.permissions.computer !== true) {
          computerDisabledAccounts.add(ap.accountId);
        }
      }
    }
    if (prevPolicy) {
      for (const prevAp of prevPolicy.accountPolicies) {
        const nextAp = nextPolicy.accountPolicies.find(a => a.accountId === prevAp.accountId);
        if (prevAp.permissions.dshDispatch === true && (nextAp?.permissions.dshDispatch !== true || nextAp.status !== "enabled")) {
          dshDispatchDisabledAccounts.add(prevAp.accountId);
        }
        if (!nextAp || nextAp.status !== "enabled") {
          connectorsDisabledAccounts.add(prevAp.accountId);
          revokedAccounts.add(prevAp.accountId);
          schedulesDisabledAccounts.add(prevAp.accountId);
          computerDisabledAccounts.add(prevAp.accountId);
        } else {
          if (prevAp.permissions.connectors && !nextAp.permissions.connectors) {
            connectorsDisabledAccounts.add(prevAp.accountId);
          }
          if (prevAp.permissions.schedules && !nextAp.permissions.schedules) {
            schedulesDisabledAccounts.add(prevAp.accountId);
          }
          if (prevAp.permissions.computer === true && nextAp.permissions.computer !== true) {
            computerDisabledAccounts.add(prevAp.accountId);
          }
          if (prevAp.permissions.enterpriseConnectors === true && nextAp.permissions.enterpriseConnectors !== true) {
            enterpriseConnectorsDisabledAccounts.add(prevAp.accountId);
          }
          if (prevAp.permissions.intranetConnectors === true && nextAp.permissions.intranetConnectors !== true) {
            intranetConnectorsDisabledAccounts.add(prevAp.accountId);
          }
        }
      }
    }
    for (const def of this.#ledger.listPersonalBotDefinitions()) {
      if (revokedAccounts.has(def.ownerAccountId)) {
        addRevoked(def.botId, def.ownerAccountId);
      }
    }

    this.#ledger.saveSignedPolicy(verified.value, time.now, {
      ...options,
      onSaved: () => {
        for (const accountId of [...new Set([...connectorsDisabledAccounts, ...revokedAccounts])]) {
          this.#ledger.appConnections.queueCleanup(accountId, "all");
        }
        for (const accountId of enterpriseConnectorsDisabledAccounts) this.#ledger.appConnections.queueCleanup(accountId, "enterprise");
        for (const accountId of intranetConnectorsDisabledAccounts) this.#ledger.appConnections.queueCleanup(accountId, "intranet");
      },
    });
    this.#verifiedPolicyCache = {
      rawSig: verified.value.signature,
      keysetVersion: keyset.version,
      kid: verified.value.kid,
      envelope: verified.value,
    };

    this.#ledger.appendAudit({
      at: time.now,
      event: "policy.applied",
      nodeId: this.#config.nodeId,
      subject: `rev:${nextPolicy.policyRevision}`,
      outcome: "ok",
    });

    return {
      policyRevision: nextPolicy.policyRevision,
      revokedUserBots,
      revokedAccounts: [...revokedAccounts],
      schedulesDisabledAccounts: [...schedulesDisabledAccounts],
      computerDisabledAccounts: [...computerDisabledAccounts],
      connectorsDisabledAccounts: [...new Set([...connectorsDisabledAccounts, ...revokedAccounts])],
      enterpriseConnectorsDisabledAccounts: [...enterpriseConnectorsDisabledAccounts],
      intranetConnectorsDisabledAccounts: [...intranetConnectorsDisabledAccounts],
      dshDispatchDisabledAccounts: [...dshDispatchDisabledAccounts],
      revokedRegistrations: [...revokedRegMap.values()],
      revokedLoginSessions: nextPolicy.revokedLoginSessions.map(r => r.loginSessionId),
    };
  }

  /**
   * Verifies a Gateway-signed standalone `bot-login-revocation` envelope and persists it
   * into `ledger.sqlite` (optionally advancing `control_cursor` atomically).
   */
  applyLoginRevocation(
    signedRevocation: BotSigned<"bot-login-revocation">,
    options: { controlCursor?: number } = {},
  ): { readonly loginSessionId: string; readonly accountId: string; readonly operationId: string } {
    const time = this.getEffectiveTime();
    const keyset = this.getKeyset();
    if (!keyset) {
      throw new BotError("authority/unavailable", "platform keyset not bootstrapped");
    }
    const verified = verifyBotSigned(signedRevocation, {
      purpose: "bot-login-revocation",
      issuer: this.#config.platformId,
      audience: { kind: "bot-node", nodeId: this.#config.nodeId },
      keyset,
      time,
      verify: nodeVerifyEd25519,
    });
    if (!verified.ok) {
      throw new BotError(verified.error, "signed login revocation verification failed");
    }
    const payload = verified.value.payload;
    if (payload.nodeId !== this.#config.nodeId) {
      throw new BotError("auth/invalid", "login revocation nodeId mismatch");
    }
    this.#ledger.recordLoginRevocation(payload, time.now, options.controlCursor);
    this.#ledger.appendAudit({
      at: time.now,
      event: "login.revoked",
      nodeId: this.#config.nodeId,
      accountId: payload.accountId,
      subject: payload.loginSessionId,
      outcome: "ok",
    });
    return {
      loginSessionId: payload.loginSessionId,
      accountId: payload.accountId,
      operationId: payload.operationId,
    };
  }

  /**
   * Loads and verifies the current signed policy snapshot (fail-closed if missing,
   * expired, invalid signature, or untrusted/rolled-back clock).
   */
  loadFreshPolicy(
    time: PlatformTime = this.getEffectiveTime(),
  ):
    | { readonly ok: true; readonly policy: BotNodePolicySnapshot }
    | { readonly ok: false; readonly code: "authority/unavailable"; readonly reason: BotAccessRevokedReason } {
    const clock = checkPlatformTime(time);
    if (!clock.ok) {
      return { ok: false, code: "authority/unavailable", reason: "time_untrusted" };
    }
    const keyset = this.getKeyset();
    const signedPolicy = this.getSignedPolicyEnvelope();
    if (!keyset || !signedPolicy) {
      return { ok: false, code: "authority/unavailable", reason: "policy_expired" };
    }

    // Fast path: reuse verified signature only if identical snapshot & keyset version,
    // while strictly re-checking every expiry boundary live.
    if (
      this.#verifiedPolicyCache &&
      this.#verifiedPolicyCache.rawSig === signedPolicy.signature &&
      this.#verifiedPolicyCache.keysetVersion === keyset.version &&
      this.#verifiedPolicyCache.kid === signedPolicy.kid &&
      this.#verifiedPolicyCache.envelope.payload.policyRevision === signedPolicy.payload.policyRevision
    ) {
      const key = keyset.keys.find(k => k.kid === signedPolicy.kid);
      const p = signedPolicy.payload;
      if (
        key &&
        time.now < keyset.expiresAt &&
        !keyset.revokedKeys.includes(key.kid) &&
        time.now < key.verifyUntil &&
        p.expiresAt <= key.verifyUntil &&
        time.now < p.expiresAt &&
        p.nodeId === this.#config.nodeId
      ) {
        return { ok: true, policy: p };
      }
    }

    const verified = verifyBotSigned(signedPolicy, {
      purpose: "bot-policy",
      issuer: this.#config.platformId,
      audience: { kind: "bot-node", nodeId: this.#config.nodeId },
      keyset,
      time,
      verify: nodeVerifyEd25519,
    });
    if (!verified.ok || verified.value.payload.nodeId !== this.#config.nodeId) {
      return { ok: false, code: "authority/unavailable", reason: "policy_expired" };
    }

    this.#verifiedPolicyCache = {
      rawSig: verified.value.signature,
      keysetVersion: keyset.version,
      kid: verified.value.kid,
      envelope: verified.value,
    };
    return { ok: true, policy: verified.value.payload };
  }

  isPolicyFresh(): boolean {
    return this.loadFreshPolicy().ok;
  }

  /**
   * Account-level Bot access check (without tying to a specific phone registration):
   * - Fails closed when policy is expired or clock is untrusted.
   * - Denies when node/bot/accountPolicy/grant is disabled or revoked, or account is inactive.
   * - Optionally enforces a specific account permission (`search` / `browser` / `schedules` / `connectors`).
   * - Crucially: disabling/revoking a SINGLE phone registration does NOT block account-level schedules!
   */
  checkAccountBotAccess(
    botId: string,
    accountId: string,
    requirePermission?: keyof BotAccountPermissions,
  ):
    | { readonly allowed: true; readonly policy: BotNodePolicySnapshot; readonly accountPolicy: BotAccountPolicyEntry }
    | { readonly allowed: false; readonly reason: string } {
    const fresh = this.loadFreshPolicy();
    if (!fresh.ok) {
      return { allowed: false, reason: fresh.reason };
    }
    const policy = fresh.policy;
    if (policy.nodeStatus !== "enabled" || policy.nodeApproval !== "approved") {
      return { allowed: false, reason: "node_disabled" };
    }
    const accountPolicy = this.getAccountPolicy(policy, accountId);
    if (!accountPolicy || accountPolicy.status !== "enabled") {
      return { allowed: false, reason: "account_policy_disabled" };
    }
    if (requirePermission && !accountPolicy.permissions[requirePermission]) {
      return { allowed: false, reason: `permission_${requirePermission}_disabled` };
    }
    if (requirePermission === "browser" && !this.#getNodeCapabilities().browser) {
      return { allowed: false, reason: "node_browser_disabled" };
    }
    if (requirePermission === "computer" && !this.isComputerAuthorizedForAccount(accountId, accountPolicy)) {
      return { allowed: false, reason: "computer_not_authorized" };
    }
    const localBot = this.getBotConfig(botId);
    const policyBot = policy.bots.find(b => b.botId === botId);
    if (!localBot || !policyBot || policyBot.status !== "enabled" ||
        !this.personalPolicyAllows(localBot, policyBot, accountId)) {
      return { allowed: false, reason: "bot_disabled" };
    }
    const grant = policy.grants.find(g => g.botId === botId && g.accountId === accountId);
    if (!grant || grant.status !== "enabled") {
      return { allowed: false, reason: grant ? `grant_${grant.status}` : "grant_missing" };
    }
    const accountDisabled = policy.subjectEpochs.some(
      se => se.accountId === accountId && se.accountStatus !== "active",
    );
    if (accountDisabled) {
      return { allowed: false, reason: "account_disabled" };
    }
    return { allowed: true, policy, accountPolicy };
  }

  /**
   * Account-level schedule access check (ADR-2):
   * Requires both active account/bot access and `accountPolicy.permissions.schedules === true`.
   */
  checkScheduleAccess(
    botId: string,
    accountId: string,
  ):
    | { readonly allowed: true; readonly policy: BotNodePolicySnapshot; readonly accountPolicy: BotAccountPolicyEntry }
    | { readonly allowed: false; readonly reason: string } {
    return this.checkAccountBotAccess(botId, accountId, "schedules");
  }

  /**
   * Group-level push authorization check (personal owner vs. signed shared-group membership).
   * Fails closed on expired/untrusted policy, disabled node/account, or dissolved/stale group.
   */
  checkGroupPushAccess(
    groupId: string,
    groupKind: "personal" | "shared",
    ownerAccountId?: string,
  ):
    | { readonly allowed: true; readonly policy: BotNodePolicySnapshot; readonly ownerAccountId: string }
    | { readonly allowed: false; readonly reason: string } {
    const fresh = this.loadFreshPolicy();
    if (!fresh.ok) {
      return { allowed: false, reason: fresh.reason };
    }
    const policy = fresh.policy;
    if (policy.nodeStatus !== "enabled" || policy.nodeApproval !== "approved") {
      return { allowed: false, reason: "node_disabled" };
    }
    const localGroup = this.#ledger.groups.getGroup(groupId);
    if (localGroup && localGroup.status !== "active") {
      return { allowed: false, reason: "group_inactive" };
    }
    if (groupKind === "shared") {
      if (localGroup && localGroup.visibilityMode !== "multi_account") {
        return { allowed: false, reason: "group_kind_mismatch" };
      }
      const shared = policy.sharedGroups?.find(g => g.groupId === groupId);
      if (!shared || shared.members.length === 0) {
        return { allowed: false, reason: "shared_group_missing" };
      }
      const localEpoch = this.#ledger.groups.getSharedGroupEpoch(groupId);
      if (localEpoch !== null && localEpoch !== shared.groupEpoch) {
        return { allowed: false, reason: "shared_group_epoch_mismatch" };
      }
      const ownerPolicy = this.getAccountPolicy(policy, shared.ownerAccountId);
      if (!ownerPolicy || ownerPolicy.status !== "enabled") {
        return { allowed: false, reason: "owner_policy_disabled" };
      }
      return { allowed: true, policy, ownerAccountId: shared.ownerAccountId };
    }
    if (localGroup && localGroup.visibilityMode !== "single_account") {
      return { allowed: false, reason: "group_kind_mismatch" };
    }
    const resolvedOwner = ownerAccountId ?? localGroup?.ownerAccountId;
    if (!resolvedOwner || (localGroup && localGroup.ownerAccountId !== resolvedOwner)) {
      return { allowed: false, reason: "group_owner_mismatch" };
    }
    const ownerPolicy = this.getAccountPolicy(policy, resolvedOwner);
    if (!ownerPolicy || ownerPolicy.status !== "enabled") {
      return { allowed: false, reason: "account_policy_disabled" };
    }
    const accountDisabled = policy.subjectEpochs.some(
      se => se.accountId === resolvedOwner && se.accountStatus !== "active",
    );
    if (accountDisabled) {
      return { allowed: false, reason: "account_disabled" };
    }
    return { allowed: true, policy, ownerAccountId: resolvedOwner };
  }

  // Only sealed queue operations can outlive the phone connection. Keep the original login deadline,
  // device, policy, owner, definition and revocation checks, without issuing or modifying a lease.
  checkPersonalQueueAccess(session: BotSessionActor): BotRuntimeFenceResult {
    if (!this.personalQueueEnabled() || !isPersonalQueueActor(session) || session.groupScope || !session.context.personal
      || !session.context.negotiatedCaps.includes(BOT_CAP_PERSONAL)
      || this.getBotConfig(session.botId)?.ownerAccountId !== session.accountId
      || !Number.isSafeInteger(session.loginAbsoluteExpiresAt)) {
      return { allowed: false, code: 'permission/denied', revokeReason: 'grant_disabled' };
    }
    return this.checkActorAccess(session, session.loginAbsoluteExpiresAt);
  }

  /**
   * Synchronous runtime access fence invoked on every streaming chunk, tool step,
   * RPC call, and heartbeat.
   */
  checkRuntimeAccess(session: {
    readonly nodeId: string;
    readonly botId: string;
    readonly accountId: string;
    readonly registrationId: string;
    readonly deviceId: string;
    readonly loginSessionId: string;
    readonly deviceKeyFingerprint: string;
    readonly authEpoch: BotAuthEpoch;
    readonly leaseExpiresAt: number;
    readonly loginAbsoluteExpiresAt: number;
    readonly scope?: BotActorScope;
    readonly groupScope?: BotSharedGroupScope;
  }): BotRuntimeFenceResult {
    return this.checkActorAccess(session, session.leaseExpiresAt);
  }

  private checkActorAccess(session: Parameters<BotAdmissionController['checkRuntimeAccess']>[0], deadline: number): BotRuntimeFenceResult {
    const time = this.getEffectiveTime();
    const fresh = this.loadFreshPolicy(time);
    if (!fresh.ok) {
      return { allowed: false, code: "authority/unavailable", revokeReason: fresh.reason };
    }
    if (time.now >= deadline || time.now >= session.loginAbsoluteExpiresAt) {
      return { allowed: false, code: "auth/expired", revokeReason: "lease_expired" };
    }

    const evalRes = this.evaluatePolicyForLease(fresh.policy, {
      nodeId: session.nodeId,
      botId: session.botId,
      accountId: session.accountId,
      registrationId: session.registrationId,
      deviceId: session.deviceId,
      loginSessionId: session.loginSessionId,
      deviceKeyFingerprint: session.deviceKeyFingerprint,
      authEpoch: session.authEpoch,
      ...(session.groupScope ? { groupScope: session.groupScope } : {}),
      expiresAt: deadline,
      loginAbsoluteExpiresAt: session.loginAbsoluteExpiresAt,
    }, time);

    if (!evalRes.ok) {
      return {
        allowed: false,
        code: evalRes.code,
        revokeReason: evalRes.revokeReason,
        ...(evalRes.currentEpoch ? { currentEpoch: evalRes.currentEpoch } : {}),
      };
    }

    const scope = session.scope;
    if (scope && evalRes.kind === "personal") {
      const { localBot, accountPolicy } = evalRes;
      const modelRevoked = scope.allowedModels.some(
        model => !accountPolicy.allowedModels.includes(model) || !this.#modelCatalog.hasModel(model),
      );
      if (
        scope.personalDefinitionRevision !== localBot.definitionRevision ||
        modelRevoked
      ) {
        return { allowed: false, code: "permission/denied", revokeReason: "grant_disabled" };
      }
    }
    return { allowed: true, policy: fresh.policy };
  }

  private personalPolicyAllows(bot: EffectiveBotDefinition, policy: BotDefinitionPolicyEntry, accountId: string): boolean {
    return (
      bot.ownerAccountId === accountId &&
      bot.definitionRevision === policy.definitionRevision
    );
  }

  evaluatePolicyForLease(
    policy: BotNodePolicySnapshot,
    lease: Pick<
      BotLease,
      | "nodeId"
      | "botId"
      | "accountId"
      | "registrationId"
      | "deviceId"
      | "loginSessionId"
      | "deviceKeyFingerprint"
      | "authEpoch"
      | "expiresAt"
      | "loginAbsoluteExpiresAt"
      | "groupScope"
    >,
    time: PlatformTime,
  ):
    | {
        readonly ok: true;
        readonly kind: "personal";
        readonly subjectEpoch: BotSubjectEpochEntry;
        readonly botPolicy: BotDefinitionPolicyEntry;
        readonly localBot: EffectiveBotDefinition;
        readonly accountPolicy: BotAccountPolicyEntry;
      }
    | { readonly ok: true; readonly kind: "shared"; readonly subjectEpoch: BotSubjectEpochEntry; readonly accountPolicy: BotAccountPolicyEntry }
    | {
        readonly ok: false;
        readonly code: BotHandshakeRejectCode;
        readonly revokeReason: BotAccessRevokedReason;
        readonly currentEpoch?: BotAuthEpoch;
      } {
    if (time.now >= lease.expiresAt || time.now >= lease.loginAbsoluteExpiresAt) {
      return { ok: false, code: "auth/expired", revokeReason: "lease_expired" };
    }
    if (policy.nodeStatus !== "enabled" || policy.nodeApproval !== "approved") {
      return { ok: false, code: "permission/denied", revokeReason: "node_revoked" };
    }
    if (policy.nodeEpoch !== lease.authEpoch.node) {
      return { ok: false, code: "permission/denied", revokeReason: "epoch_mismatch" };
    }
    if (
      policy.revokedLoginSessions.some(
        r => r.nodeId === policy.nodeId && r.loginSessionId === lease.loginSessionId,
      ) ||
      this.#ledger.isLoginSessionRevoked(lease.loginSessionId, time.now)
    ) {
      return { ok: false, code: "permission/denied", revokeReason: "login_revoked" };
    }

    const accountPolicy = this.getAccountPolicy(policy, lease.accountId);
    if (!accountPolicy || accountPolicy.status !== "enabled") {
      return { ok: false, code: "permission/denied", revokeReason: "account_disabled" };
    }

    if (lease.groupScope) {
      if (lease.botId !== BOT_SHARED_GROUP_ANCHOR || lease.authEpoch.botGrant !== 1) {
        return { ok: false, code: "auth/invalid", revokeReason: "epoch_mismatch" };
      }
      const group = this.findSharedGroup(policy, lease);
      if (accountPolicy.permissions.multiUserGroups !== true || (policy.sharedGroups !== undefined && !group)) {
        return { ok: false, code: "permission/denied", revokeReason: "grant_revoked" };
      }
      if (!group || policy.policyRevision < this.#sharedRestrictionRevision || time.now >= (policy.sharedGroupsExpiresAt ?? 0)) {
        return { ok: false, code: "authority/unavailable", revokeReason: "policy_expired" };
      }
    } else if (lease.botId === BOT_SHARED_GROUP_ANCHOR) {
      return { ok: false, code: "auth/invalid", revokeReason: "grant_revoked" };
    }

    let personal: { botPolicy: BotDefinitionPolicyEntry; localBot: EffectiveBotDefinition } | undefined;
    if (!lease.groupScope) {
      const localBot = this.getBotConfig(lease.botId);
      const botPolicy = policy.bots.find(b => b.botId === lease.botId);
      if (!localBot || !botPolicy || botPolicy.status !== "enabled" ||
          !this.personalPolicyAllows(localBot, botPolicy, lease.accountId)) {
        return { ok: false, code: "permission/denied", revokeReason: "grant_disabled" };
      }

      const grant = policy.grants.find(g => g.botId === lease.botId && g.accountId === lease.accountId);
      if (!grant || grant.status !== "enabled") {
        return {
          ok: false,
          code: "permission/denied",
          revokeReason: grant?.status === "disabled" ? "grant_disabled" : "grant_revoked",
        };
      }
      if (grant.grantEpoch !== lease.authEpoch.botGrant) {
        return { ok: false, code: "permission/denied", revokeReason: "epoch_mismatch" };
      }
      personal = { botPolicy, localBot };
    }

    const subjectEpoch = policy.subjectEpochs.find(
      s =>
        s.nodeId === lease.nodeId &&
        s.botId === lease.botId &&
        s.accountId === lease.accountId &&
        s.registrationId === lease.registrationId &&
        s.deviceId === lease.deviceId,
    );
    if (!subjectEpoch) {
      return { ok: false, code: "permission/denied", revokeReason: "registration_revoked" };
    }
    if (subjectEpoch.accountStatus !== "active") {
      return {
        ok: false,
        code: "permission/denied",
        revokeReason: "account_disabled",
        currentEpoch: subjectEpoch.authEpoch,
      };
    }
    if (subjectEpoch.registrationStatus !== "enabled" || subjectEpoch.registrationApproval !== "approved") {
      return {
        ok: false,
        code: "permission/denied",
        revokeReason: "registration_revoked",
        currentEpoch: subjectEpoch.authEpoch,
      };
    }
    if (subjectEpoch.deviceKeyFingerprint !== lease.deviceKeyFingerprint) {
      return { ok: false, code: "auth/invalid", revokeReason: "registration_revoked" };
    }
    if (!botAuthEpochsEqual(subjectEpoch.authEpoch, lease.authEpoch)) {
      return {
        ok: false,
        code: "permission/denied",
        revokeReason: "epoch_mismatch",
        currentEpoch: subjectEpoch.authEpoch,
      };
    }
    if (nodeSha256Hex(b64urlDecode(subjectEpoch.devicePublicKey)) !== subjectEpoch.deviceKeyFingerprint) {
      return { ok: false, code: "auth/invalid", revokeReason: "registration_revoked" };
    }

    return personal
      ? { ok: true, kind: "personal", subjectEpoch, ...personal, accountPolicy }
      : { ok: true, kind: "shared", subjectEpoch, accountPolicy };
  }

  private findSharedGroup(policy: BotNodePolicySnapshot, actor: Pick<BotSessionActor, "accountId" | "authEpoch" | "groupScope">): BotSharedGroupPolicy | undefined {
    const scope = actor.groupScope;
    const group = scope && policy.sharedGroups?.find(item => item.groupId === scope.groupId);
    return group && group.groupEpoch === scope.groupEpoch && group.members.some(member =>
      member.accountId === actor.accountId && member.accountEpoch === actor.authEpoch.account && member.memberEpoch === scope.memberEpoch)
      ? group : undefined;
  }

  isSharedMembershipRetired(actor: BotSessionActor): boolean {
    const fresh = this.loadFreshPolicy();
    if (!fresh.ok || !actor.groupScope || fresh.policy.sharedGroups === undefined) return false;
    return this.findSharedGroup(fresh.policy, actor) === undefined;
  }

  getSharedGroup(actor: BotSessionActor): BotSharedGroupPolicy | undefined {
    if (!actor.groupScope || !actor.context.multiUserGroups) return undefined;
    const current = this.checkRuntimeAccess({ ...actor, botId: BOT_SHARED_GROUP_ANCHOR });
    return current.allowed ? this.findSharedGroup(current.policy, actor) : undefined;
  }

  /** Resolve a group's public speaker identity under the triggering account's live model policy. */
  resolveSharedGroupSpeaker(anchor: BotSessionActor, botId: string): BotSessionActor | null {
    if (!anchor.groupScope || !anchor.context.multiUserGroups) return null;
    const current = this.checkRuntimeAccess({ ...anchor, botId: BOT_SHARED_GROUP_ANCHOR });
    if (!current.allowed) return null;
    const group = this.findSharedGroup(current.policy, anchor);
    const account = this.getAccountPolicy(current.policy, anchor.accountId);
    if (!group?.botIds.includes(botId) || !account) return null;
    const localBot = this.getBotConfig(botId);
    const policyBot = current.policy.bots.find(bot => bot.botId === botId && bot.status === "enabled");
    const ownerGrant = current.policy.grants.find(grant => grant.botId === botId && grant.accountId === group.ownerAccountId);
    if (!localBot || !policyBot || ownerGrant?.status !== "enabled" || !this.personalPolicyAllows(localBot, policyBot, group.ownerAccountId)) return null;
    const scope = this.buildSharedGroupScope(anchor, account, botId, localBot.definitionRevision, group.ownerAccountId);
    if (!scope.allowedModels.length) throw new BotError("turn/model-not-allowed");
    return { ...anchor, botId, scope, context: { ...anchor.context, botId, threadId: scope.threadId,
      capabilityPacks: scope.capabilityPacks, modelCatalog: scope.allowedModels, selectedModel: scope.defaultModel ?? null } };
  }

  buildSharedGroupScope(
    anchor: Pick<BotSessionActor, "accountId" | "authEpoch" | "groupScope">,
    account: BotAccountPolicyEntry,
    botId = BOT_SHARED_GROUP_ANCHOR as string,
    definitionRevision?: number,
    ownerAccountId?: string,
  ): BotActorScope {
    const allowedModels = ownerAccountId ? account.allowedModels.filter(model => this.#modelCatalog.hasModel(model)) : [];
    const preferred = ownerAccountId && this.#ledger.getUserModel(botId, ownerAccountId, allowedModels);
    const defaultModel = preferred || (account.defaultModel && allowedModels.includes(account.defaultModel)
      ? account.defaultModel : allowedModels[0]) || null;
    const search = account.permissions.search;
    return {
      nodeId: this.nodeId, botId, accountId: anchor.accountId, threadId: `group:${anchor.groupScope!.groupId}`,
      botGrantEpoch: anchor.authEpoch.botGrant, accountPolicyRevision: account.policyRevision,
      ...(definitionRevision === undefined ? {} : { personalDefinitionRevision: definitionRevision }),
      allowedModels, defaultModel,
      permissions: { search, browser: false, schedules: false, connectors: false },
      capabilityPacks: search ? ["core", "search"] : ["core"],
      quotas: resolveEffectiveQuotas(this.#config, account.quotas),
    };
  }

  /** Resolve a same-owner speaker against the current signed policy for the original phone and login. */
  resolveGroupSpeaker(anchor: BotAuthenticatedSession, botId: string): BotSessionActor | null {
    if (anchor.groupScope || !anchor.context.groups || !anchor.context.negotiatedCaps.includes(BOT_CAP_GROUPS)) return null;
    const current = this.checkRuntimeAccess(anchor);
    if (!current.allowed) return null;
    const subject = current.policy.subjectEpochs.find(entry => entry.nodeId === anchor.nodeId && entry.botId === botId
      && entry.accountId === anchor.accountId && entry.deviceId === anchor.deviceId && entry.registrationId === anchor.registrationId);
    if (!subject || subject.authEpoch.account !== anchor.authEpoch.account || subject.authEpoch.node !== anchor.authEpoch.node
      || subject.authEpoch.registration !== anchor.authEpoch.registration) return null;
    const identity = {
      nodeId: anchor.nodeId, botId, accountId: anchor.accountId, registrationId: anchor.registrationId,
      deviceId: anchor.deviceId, loginSessionId: anchor.loginSessionId, deviceKeyFingerprint: anchor.deviceKeyFingerprint,
      authEpoch: subject.authEpoch, expiresAt: anchor.leaseExpiresAt, loginAbsoluteExpiresAt: anchor.loginAbsoluteExpiresAt,
    };
    const checked = this.evaluatePolicyForLease(current.policy, identity, this.getEffectiveTime());
    if (!checked.ok || checked.kind !== "personal") return null;
    const scope = this.buildActorScope(identity, checked.localBot, checked.botPolicy, checked.accountPolicy);
    if (!scope.allowedModels.length) return null;
    // The personal socket can also host a group speaker. Its private approvals never travel with that speaker.
    const { privateRecords, toolTrace, privateApproval, privateRevise, autoReview, reviewRouting, replyActions, dispatchConfig, dispatchPlan, chatFollow, ...groupContext } = anchor.context;
    return {
      nodeId: anchor.nodeId, botId, accountId: anchor.accountId, registrationId: anchor.registrationId, deviceId: anchor.deviceId,
      loginSessionId: anchor.loginSessionId, deviceKeyFingerprint: anchor.deviceKeyFingerprint, leaseId: anchor.leaseId,
      bindingId: anchor.bindingId, authEpoch: subject.authEpoch, leaseExpiresAt: anchor.leaseExpiresAt,
      loginAbsoluteExpiresAt: anchor.loginAbsoluteExpiresAt, scope,
      context: { ...groupContext, botId, threadId: scope.threadId, authEpoch: subject.authEpoch,
        negotiatedCaps: groupContext.negotiatedCaps.filter(cap => cap !== BOT_CAP_PRIVATE_RECORDS && cap !== BOT_CAP_PRIVATE_APPROVAL
          && cap !== BOT_CAP_TOOL_TRACE && cap !== BOT_CAP_PRIVATE_LEGACY_LIVE && cap !== BOT_CAP_REPLY_ACTIONS && cap !== BOT_CAP_DISPATCH_CONFIG
          && cap !== BOT_CAP_DISPATCH_RECEIPTS && cap !== BOT_CAP_DISPATCH_PLAN && cap !== BOT_CAP_PRIVATE_REVISE && cap !== BOT_CAP_CHAT_FOLLOW
          && cap !== BOT_CAP_AUTO_REVIEW && cap !== BOT_CAP_REVIEW_ROUTING),
        capabilityPacks: scope.capabilityPacks, modelCatalog: scope.allowedModels, selectedModel: scope.defaultModel ?? null,
        activeTurn: null, pendingConfirmations: [] },
    };
  }

  buildActorScope(
    lease: Pick<BotLease, "botId" | "accountId" | "authEpoch">,
    localBot: EffectiveBotDefinition,
    _botPolicy: BotDefinitionPolicyEntry,
    accountPolicy: BotAccountPolicyEntry,
  ): BotActorScope {
    const nodeCaps = this.#getNodeCapabilities();
    const effectiveModels = accountPolicy.allowedModels.filter(m => this.#modelCatalog.hasModel(m));
    const defaultModel =
      accountPolicy.defaultModel && effectiveModels.includes(accountPolicy.defaultModel)
        ? accountPolicy.defaultModel
        : effectiveModels[0] ?? null;
    const computerAllowed = this.isComputerAuthorizedForAccount(lease.accountId, accountPolicy);
    const permissions: BotAccountPermissions = {
      search: accountPolicy.permissions.search,
      browser: accountPolicy.permissions.browser && nodeCaps.browser,
      schedules: accountPolicy.permissions.schedules,
      connectors: accountPolicy.permissions.connectors,
      ...(accountPolicy.permissions.connectors && accountPolicy.permissions.enterpriseConnectors === true ? { enterpriseConnectors: true } : {}),
      ...(accountPolicy.permissions.connectors && accountPolicy.permissions.intranetConnectors === true ? { intranetConnectors: true } : {}),
      ...(computerAllowed ? { computer: true } : {}),
      ...(nodeCaps.dshDispatch === true && accountPolicy.permissions.dshDispatch === true ? { dshDispatch: true } : {}),
    };
    const capabilityPacks: BotCapabilityPack[] = ["core"];
    if (permissions.search) capabilityPacks.push("search");
    if (permissions.browser) capabilityPacks.push("browser");

    const modelReasoningEfforts = this.describeModelEfforts(effectiveModels);

    return {
      nodeId: this.#config.nodeId,
      botId: lease.botId,
      accountId: lease.accountId,
      threadId: botMainThreadId(lease.botId, lease.accountId),
      botGrantEpoch: lease.authEpoch.botGrant,
      personalDefinitionRevision: localBot.definitionRevision,
      accountPolicyRevision: accountPolicy.policyRevision,
      allowedModels: effectiveModels,
      defaultModel,
      ...(Object.keys(modelReasoningEfforts).length > 0 ? { modelReasoningEfforts } : {}),
      permissions,
      capabilityPacks,
      quotas: resolveEffectiveQuotas(this.#config, accountPolicy.quotas),
    };
  }

  getModelReasoningEfforts(model: string): readonly BotReasoningEffort[] | undefined {
    return this.#modelCatalog.getReasoningEfforts(model);
  }

  private describeModelEfforts(models: readonly string[]): BotModelOptions["modelEfforts"] {
    const entries: Array<[string, readonly BotReasoningEffort[]]> = [];
    for (const model of models) {
      const efforts = this.getModelReasoningEfforts(model);
      if (efforts?.length) entries.push([model, efforts]);
    }
    return Object.fromEntries(entries);
  }

  describeModelOptions(bot: EffectiveBotDefinition, scope: BotActorScope, includeReasoning: boolean): BotModelOptions {
    const { allowedModels, botId, accountId } = scope;
    const selection = this.#ledger.getUserModelSelection(botId, accountId, allowedModels);
    const modelEfforts = includeReasoning ? this.describeModelEfforts(allowedModels) : {};
    const effort = selection?.reasoningEffort;
    const { imageModels, attachmentMimeTypes } = this.describeChatFeatures(bot, scope);
    return {
      modelCatalog: allowedModels,
      selectedModel: selection?.model ?? null,
      modelEfforts,
      selectedReasoningEffort: selection && effort && includeReasoning &&
        this.getModelReasoningEfforts(selection.model)?.includes(effort) ? effort : null,
      imageModels,
      attachmentMimeTypes,
    };
  }

  describeChatFeatures(bot: EffectiveBotDefinition, scope: BotActorScope): BotChatFeatures {
    const allowsSearch = scope.permissions.search;
    const web = allowsSearch ? this.#getPublicWebReadiness?.(bot) : undefined;
    const imageModels = scope.allowedModels.filter(model => this.#modelCatalog.supportsImages(model));
    return {
      webSearch: allowsSearch ? (web?.search ? "available" : "unconfigured") : "disabled",
      webRead: allowsSearch ? (web?.read ? "available" : "unconfigured") : "disabled",
      defaultModel: scope.defaultModel ?? scope.allowedModels[0] ?? null,
      imageModels,
      attachmentMimeTypes: BOT_CHAT_ATTACHMENT_MIME_TYPES.filter(mime =>
        (imageModels.length > 0 || !isBotChatImageMimeType(mime)) &&
        (this.#allowedAttachmentMimeTypes?.includes(mime) ?? true)),
    };
  }

  getActiveTurnSnapshot(botId: string, accountId: string): BotActiveTurnSnapshot | null {
    return this.#getActiveTurnSnapshot ? this.#getActiveTurnSnapshot(botId, accountId) : null;
  }

  getMemoryMaxPerScope(): number {
    const cfg = resolveBotMemoryConfig(this.#config);
    return Math.min(cfg.maxAccountMemories, cfg.maxBotMemories);
  }

  managedSkillSpace(accountId: string, botId: string) {
    return this.#managedSkillsEnabled && this.getBotConfig(botId)?.ownerAccountId === accountId
      ? this.#config.skills?.managedSpaces?.find(space => space.accountId === accountId && space.botId === botId)
      : undefined;
  }

  supportsSkills(): boolean {
    return this.#getSkillContext !== undefined;
  }

  getSkillContextCounts(scope: BotActorScope, authEpoch: BotAuthEpoch, caps: readonly string[]): {
    readonly maxPrivateSkills: number;
    readonly publicCount: number;
    readonly privateCount: number;
  } | null {
    return this.#getSkillContext ? this.#getSkillContext(scope, authEpoch, caps) : null;
  }

  createHandshakeSession(
    googleConnectionEnabled = false,
    cliConnectors?: import("@dsh-mobile/protocol").BotCliConnectorsContext,
    mcpConnections?: import("@dsh-mobile/protocol").BotMcpConnectionsContext,
    mailConnection?: import("@dsh-mobile/protocol").BotMailConnectionContext,
    getComputerContext?: () => BotComputerContext | null,
    connectorAccessEnabled = false,
  ): BotNodeHandshakeSession {
    return new BotNodeHandshakeSession(
      this,
      googleConnectionEnabled,
      cliConnectors,
      mcpConnections,
      mailConnection,
      getComputerContext,
      connectorAccessEnabled,
    );
  }
}

// ---------------------------------------------------------------------------
// Node-side 4-step `/bot/v1` handshake session
// ---------------------------------------------------------------------------

export class BotNodeHandshakeSession {
  readonly #controller: BotAdmissionController;
  #stage: "offer" | "hello" | "done" | "failed" = "offer";
  #expectedAppChallenge: BotHandshakeChallenge | null = null;
  #verifiedLease: BotSigned<"bot-lease"> | null = null;
  #offerBinding: BotBinding | null = null;
  #offeredCaps: readonly string[] = [];

  constructor(
    controller: BotAdmissionController,
    private readonly googleConnectionEnabled = false,
    private readonly cliConnectors?: import("@dsh-mobile/protocol").BotCliConnectorsContext,
    private readonly mcpConnections?: import("@dsh-mobile/protocol").BotMcpConnectionsContext,
    private readonly mailConnection?: import("@dsh-mobile/protocol").BotMailConnectionContext,
    private readonly getComputerContext?: () => BotComputerContext | null,
    private readonly connectorAccessEnabled = false,
  ) {
    this.#controller = controller;
  }

  handleOffer(rawFrame: unknown): BotNodeHandshakeStep {
    if (this.#stage !== "offer") {
      this.#stage = "failed";
      return rejectStep("auth/invalid");
    }

    const parsed = parseBotHandshakeFrame(rawFrame);
    if (!parsed || parsed.t !== "bot/offer") {
      this.#stage = "failed";
      const maybeSchema =
        rawFrame && typeof rawFrame === "object" && "schemaVersion" in rawFrame
          ? (rawFrame as { schemaVersion?: unknown }).schemaVersion
          : undefined;
      return rejectStep(maybeSchema !== undefined && maybeSchema !== 1 ? "protocol/incompatible" : "auth/invalid");
    }
    const offer: BotOfferFrame = parsed;

    const time = this.#controller.getEffectiveTime();
    const keyset = this.#controller.getKeyset();
    if (!keyset) {
      this.#stage = "failed";
      return rejectStep("authority/unavailable");
    }

    // 1. Offline verification of Gateway-signed BotLease
    const leaseRes = verifyBotSigned(offer.lease, {
      purpose: "bot-lease",
      issuer: this.#controller.platformId,
      audience: { kind: "bot-node", nodeId: this.#controller.nodeId },
      keyset,
      time,
      verify: nodeVerifyEd25519,
    });
    if (!leaseRes.ok) {
      this.#stage = "failed";
      this.#controller.ledger.appendAudit({
        at: time.now,
        event: "handshake.offer",
        nodeId: this.#controller.nodeId,
        botId: offer.binding.botId,
        accountId: offer.binding.accountId,
        subject: offer.binding.deviceId,
        outcome: `rejected:${leaseRes.error}`,
      });
      return rejectStep(leaseRes.error);
    }
    const lease = leaseRes.value.payload;
    if (lease.groupScope && (!offer.caps.includes(BOT_CAP_GROUPS) || !offer.caps.includes(BOT_CAP_MULTI_USER_GROUPS))) {
      this.#stage = "failed";
      return rejectStep("protocol/incompatible");
    }

    // 2. Verify binding identity consistency with verified lease & node
    const expectedBindingId = computeBotBindingId(
      {
        platformId: this.#controller.platformId,
        platformOrigin: this.#controller.platformOrigin,
        nodeId: lease.nodeId,
        botId: lease.botId,
        accountId: lease.accountId,
        registrationId: lease.registrationId,
        deviceId: lease.deviceId,
        deviceKeyFingerprint: lease.deviceKeyFingerprint,
        ...(lease.groupScope ? { groupScope: lease.groupScope } : {}),
      },
      nodeSha256Hex,
    );
    if (
      offer.binding.platformId !== this.#controller.platformId ||
      offer.binding.platformOrigin !== this.#controller.platformOrigin ||
      offer.binding.nodeId !== this.#controller.nodeId ||
      offer.binding.botId !== lease.botId ||
      offer.binding.accountId !== lease.accountId ||
      offer.binding.registrationId !== lease.registrationId ||
      offer.binding.deviceId !== lease.deviceId ||
      offer.binding.deviceKeyFingerprint !== lease.deviceKeyFingerprint ||
      offer.binding.leaseId !== lease.leaseId ||
      !sameBotSharedGroupScope(offer.binding.groupScope, lease.groupScope) ||
      offer.binding.bindingId !== expectedBindingId
    ) {
      this.#stage = "failed";
      return rejectStep("auth/invalid");
    }

    // 3. Load and verify fresh local signed policy snapshot (fail-closed)
    const policyRes = this.#controller.loadFreshPolicy(time);
    if (!policyRes.ok) {
      this.#stage = "failed";
      return rejectStep(policyRes.code);
    }

    const admission = this.#controller.evaluatePolicyForLease(policyRes.policy, lease, time);
    if (!admission.ok) {
      this.#stage = "failed";
      this.#controller.ledger.appendAudit({
        at: time.now,
        event: "handshake.offer",
        nodeId: this.#controller.nodeId,
        botId: lease.botId,
        accountId: lease.accountId,
        subject: lease.deviceId,
        outcome: `rejected:${admission.revokeReason}`,
      });
      return rejectStep(admission.code);
    }

    // 4. Construct bound challenges (node -> device, then app -> node) & sign node-proof
    const offerDigest = computeBotOfferDigest(offer, nodeSha256Hex);
    const challengeId = `ch_${b64urlEncode(randomBytes(16))}`;
    const nonce = b64urlEncode(randomBytes(32));
    const baseChallenge = {
      schemaVersion: 1 as const,
      challengeId,
      nonce,
      purpose: "bot-handshake" as const,
      issuer: this.#controller.nodeId,
      subject: {
        nodeId: lease.nodeId,
        botId: lease.botId,
        accountId: lease.accountId,
        registrationId: lease.registrationId,
        deviceId: lease.deviceId,
      },
      origin: this.#controller.platformOrigin,
      path: BOT_PROTOCOL_PATH,
      offerDigest,
      connectionNonce: offer.connectionNonce,
      loginSessionId: lease.loginSessionId,
      leaseId: lease.leaseId,
      bindingId: offer.binding.bindingId,
      issuedAt: time.now,
      expiresAt: time.now + PLATFORM_CHALLENGE_LIFETIME_MS,
    };

    const nodeChallenge: BotHandshakeChallenge = {
      ...baseChallenge,
      audience: { kind: "device", deviceId: lease.deviceId },
    };
    const appChallenge: BotHandshakeChallenge = {
      ...baseChallenge,
      audience: { kind: "bot-node", nodeId: this.#controller.nodeId },
    };

    const nodeProof = signBotEnvelope(
      {
        schemaVersion: 1,
        purpose: "node-proof",
        issuer: this.#controller.nodeId,
        audience: { kind: "device", deviceId: lease.deviceId },
        kid: this.#controller.nodeKeyPair.fingerprint,
        payload: {
          schemaVersion: 1,
          challenge: nodeChallenge,
          keyFingerprint: this.#controller.nodeKeyPair.fingerprint,
        },
      },
      this.#controller.nodeKeyPair.privateKey,
    );

    this.#expectedAppChallenge = appChallenge;
    this.#verifiedLease = offer.lease;
    this.#offerBinding = offer.binding;
    this.#offeredCaps = [...offer.caps];
    this.#stage = "hello";

    return {
      ok: true,
      state: "awaiting-hello",
      frame: { t: "bot/challenge", proof: nodeProof },
    };
  }

  handleHello(rawFrame: unknown): BotNodeHandshakeStep {
    const parsed = parseBotHandshakeFrame(rawFrame);
    if (!parsed || parsed.t !== "bot/hello") {
      this.#stage = "failed";
      return rejectStep("auth/invalid");
    }
    const hello: BotHelloFrame = parsed;

    // Distinguish explicit replay of an already-consumed challenge even out of order / on fresh session
    if (this.#controller.ledger.hasConsumedChallenge(hello.proof.payload.challenge.challengeId)) {
      this.#stage = "failed";
      return rejectStep("auth/replay");
    }

    if (
      this.#stage !== "hello" ||
      !this.#expectedAppChallenge ||
      !this.#verifiedLease ||
      !this.#offerBinding
    ) {
      this.#stage = "failed";
      return rejectStep("auth/invalid");
    }

    const challenge = this.#expectedAppChallenge;
    const signedLease = this.#verifiedLease;
    const lease = signedLease.payload;
    const binding = this.#offerBinding;
    const time = this.#controller.getEffectiveTime();

    const policyRes = this.#controller.loadFreshPolicy(time);
    if (!policyRes.ok) {
      this.#stage = "failed";
      return rejectStep(policyRes.code);
    }

    const admission = this.#controller.evaluatePolicyForLease(policyRes.policy, lease, time);
    if (!admission.ok) {
      this.#stage = "failed";
      this.#controller.ledger.appendAudit({
        at: time.now,
        event: "handshake.hello",
        nodeId: this.#controller.nodeId,
        botId: lease.botId,
        accountId: lease.accountId,
        subject: lease.deviceId,
        outcome: `rejected:${admission.revokeReason}`,
      });
      return rejectStep(admission.code);
    }

    const appVerified = verifyBotAppProof(hello.proof, {
      expectedChallenge: challenge,
      devicePublicKey: admission.subjectEpoch.devicePublicKey,
      deviceKeyFingerprint: admission.subjectEpoch.deviceKeyFingerprint,
      isChallengeConsumed: id => this.#controller.ledger.hasConsumedChallenge(id),
      time,
      verify: nodeVerifyEd25519,
      sha256Hex: nodeSha256Hex,
    });
    if (!appVerified.ok) {
      this.#stage = "failed";
      this.#controller.ledger.appendAudit({
        at: time.now,
        event: "handshake.hello",
        nodeId: this.#controller.nodeId,
        botId: lease.botId,
        accountId: lease.accountId,
        subject: lease.deviceId,
        outcome: `rejected:${appVerified.error}`,
      });
      return rejectStep(appVerified.error);
    }

    // Consume challenge single-use atomically in ledger.sqlite
    const consumed = this.#controller.ledger.consumeChallenge(
      challenge.challengeId,
      challenge.expiresAt,
      time.now,
    );
    if (!consumed) {
      this.#stage = "failed";
      return rejectStep("auth/replay");
    }

    this.#stage = "done";
    const scope = admission.kind === "shared"
      ? this.#controller.buildSharedGroupScope(lease, admission.accountPolicy)
      : this.#controller.buildActorScope(lease, admission.localBot, admission.botPolicy, admission.accountPolicy);
    const selection = admission.kind === "shared" ? null : this.#controller.ledger.getUserModelSelection(
      lease.botId,
      lease.accountId,
      scope.allowedModels,
    );
    const selectedModel = selection?.model ?? null;
    const pendingConfirmations = admission.kind === "shared" ? [] : this.#controller.ledger.listPendingConfirmations(
      lease.botId,
      lease.accountId,
      time.now,
    );
    const activeTurn = admission.kind === "shared" ? null : this.#controller.getActiveTurnSnapshot(lease.botId, lease.accountId);
    const rawComputerContext = scope.permissions.computer === true ? (this.getComputerContext?.() ?? null) : null;
    const botComputerSettings = rawComputerContext
      ? this.#controller.ledger.getBotComputerSettings(lease.botId, lease.accountId)
      : null;
    const computerContext: BotComputerContext | null =
      rawComputerContext && botComputerSettings
        ? {
            ...rawComputerContext,
            botEnabled: botComputerSettings.enabled,
            execPolicy: botComputerSettings.execPolicy,
          }
        : null;
    const nodeCaps = this.#controller.getNodeCapabilities();
    const managedSpace = this.#offeredCaps.includes(BOT_CAP_MANAGED_SKILLS) && this.#offeredCaps.includes(BOT_CAP_SKILLS)
      && this.#controller.supportsSkills() ? this.#controller.managedSkillSpace(lease.accountId, lease.botId) : undefined;
    // An owner can provision a library before the first signed space exists. No read, sync or
    // write is possible until its resource is included in a live, signed space policy.
    const hubOffered = admission.kind === "personal" && nodeCaps.knowledgeHub === true && admission.localBot.ownerAccountId === lease.accountId
      && this.#controller.knowledgeEnabled() && scope.permissions.connectors === true && !scope.threadId.startsWith("group:")
      && !isBotCoordTopicId(scope.threadId) && this.#offeredCaps.includes(BOT_CAP_KNOWLEDGE_HUB)
      && this.#offeredCaps.includes(BOT_CAP_KNOWLEDGE);
    const spacesOffered = admission.kind === "personal" && this.#controller.spacesEnabled() && !lease.groupScope
      && lease.botId !== BOT_SHARED_GROUP_ANCHOR && this.#offeredCaps.includes(BOT_CAP_SPACES)
      && (admission.accountPolicy.spaces !== undefined || hubOffered);
    const autoReview = this.#controller.autoReviewStage(lease.accountId);
    const privateRead = admission.kind === 'personal' && !lease.groupScope && !managedSpace
      && admission.localBot.ownerAccountId === lease.accountId && isBotWorkThread(scope.threadId)
      && this.#offeredCaps.includes(BOT_CAP_THREADS) && this.#offeredCaps.includes(BOT_CAP_WORK_LOOKUP)
      && !this.#controller.managedSkillSpace(lease.accountId, lease.botId)
      && !this.#controller.ledger.spaces.threadScope(lease.botId, lease.accountId, scope.threadId)
      && !!this.#controller.workModel(scope);
    const workDispatch = privateRead && !!admission.accountPolicy.dshHosts?.length
      && this.#offeredCaps.includes(BOT_CAP_COORD_VIEW) && this.#offeredCaps.includes(BOT_CAP_DSH_DISPATCH)
      && this.#controller.workDispatchEnabled(scope);
    const serviceRead = privateRead && scope.permissions.connectors && (
      this.googleConnectionEnabled && this.#offeredCaps.includes(BOT_CAP_GOOGLE_CONNECTION)
      || this.mailConnection !== undefined && this.#offeredCaps.includes(BOT_CAP_MAIL_CONNECTION)
      || nodeCaps.gitlabConnector && this.#offeredCaps.includes(BOT_CAP_GITLAB_CONNECTION));
    const negotiatedCaps = this.#offeredCaps.filter(cap => {
      if (cap === BOT_CAP_GITLAB_PROJECT_READ) return serviceRead && nodeCaps.gitlabConnector && this.#offeredCaps.includes(BOT_CAP_GITLAB_CONNECTION);
      if (cap === BOT_CAP_WORK_LOOKUP) return workDispatch || serviceRead;
      if (cap === BOT_CAP_WORK_ENTRY) return workDispatch;
      if (admission.kind === "shared") return cap === BOT_CAP_CORE || cap === BOT_CAP_GROUPS || cap === BOT_CAP_MULTI_USER_GROUPS;
      if (cap === BOT_CAP_TOOL_TRACE) return !lease.groupScope && admission.localBot.ownerAccountId === lease.accountId
        && isBotWorkThread(scope.threadId) && !this.#controller.managedSkillSpace(lease.accountId, lease.botId)
        && !this.#controller.ledger.spaces.threadScope(lease.botId, lease.accountId, scope.threadId)
        && this.#offeredCaps.includes(BOT_CAP_THREADS) && this.#offeredCaps.includes(BOT_CAP_PRIVATE_RECORDS)
        && this.#controller.privateChatEnabled(lease.accountId, cap);
      if (cap === BOT_CAP_AUTO_REVIEW || cap === BOT_CAP_REVIEW_ROUTING) {
        return !!autoReview && !lease.groupScope && lease.botId !== BOT_SHARED_GROUP_ANCHOR && !scope.threadId.startsWith("group:")
          && !isBotCoordTopicId(scope.threadId) && !!computerContext && scope.permissions.computer === true
          && [BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_COMPUTER, BOT_CAP_AUTO_REVIEW].every(c => this.#offeredCaps.includes(c));
      }
      const dispatchExtension = cap === BOT_CAP_DISPATCH_RECEIPTS || cap === BOT_CAP_DISPATCH_PLAN;
      const approvalExtension = cap === BOT_CAP_PRIVATE_LEGACY_LIVE || cap === BOT_CAP_PRIVATE_REVISE;
      if (cap === BOT_CAP_PRIVATE_RECORDS || cap === BOT_CAP_PRIVATE_APPROVAL || approvalExtension || cap === BOT_CAP_REPLY_ACTIONS || cap === BOT_CAP_DISPATCH_CONFIG || dispatchExtension) {
        return !lease.groupScope && lease.botId !== BOT_SHARED_GROUP_ANCHOR && !scope.threadId.startsWith("group:")
          && ((cap !== BOT_CAP_REPLY_ACTIONS && cap !== BOT_CAP_PRIVATE_REVISE) || !isBotCoordTopicId(scope.threadId))
          && ((cap !== BOT_CAP_DISPATCH_CONFIG && !dispatchExtension) || (!isBotCoordTopicId(scope.threadId) && scope.permissions.dshDispatch === true
            && this.#offeredCaps.includes(BOT_CAP_PRIVATE_APPROVAL) && this.#offeredCaps.includes(BOT_CAP_DSH_DISPATCH)))
          && (!dispatchExtension || this.#offeredCaps.includes(BOT_CAP_DISPATCH_CONFIG))
          && (cap !== BOT_CAP_DISPATCH_PLAN || this.#controller.ledger.getDshDispatchSettings(lease.botId, lease.accountId).enabled)
          && this.#offeredCaps.includes(BOT_CAP_THREADS) && this.#offeredCaps.includes(BOT_CAP_PRIVATE_RECORDS)
          && (!approvalExtension || this.#offeredCaps.includes(BOT_CAP_PRIVATE_APPROVAL))
          && this.#controller.privateChatEnabled(lease.accountId, approvalExtension ? BOT_CAP_PRIVATE_APPROVAL : dispatchExtension ? BOT_CAP_DISPATCH_CONFIG : cap);
      }
      if (cap === BOT_CAP_SPACES) return spacesOffered;
      if (cap === BOT_CAP_KNOWLEDGE_HUB) return spacesOffered && hubOffered;
      if (cap === BOT_CAP_KNOWLEDGE) return spacesOffered && this.#controller.knowledgeEnabled() && scope.permissions.connectors;
      if (cap === BOT_CAP_MULTI_USER_GROUPS) return false;
      if (cap === BOT_CAP_GROUPS) return Boolean(admission.localBot.ownerAccountId === lease.accountId && scope.allowedModels.length);
      if (cap === BOT_CAP_GROUP_SENDER_NAME) {
        return this.#offeredCaps.includes(BOT_CAP_GROUPS) && Boolean(admission.localBot.ownerAccountId === lease.accountId && scope.allowedModels.length);
      }
      if (cap === BOT_CAP_PERSONAL_SETTINGS) return true;
      if (cap === BOT_CAP_PERSONAL) return !lease.groupScope && this.#controller.personalQueueEnabled()
        && admission.localBot.ownerAccountId === lease.accountId
        && scope.permissions.dshDispatch === true && this.#offeredCaps.includes(BOT_CAP_DSH_DISPATCH);
      if (cap === BOT_CAP_MEMORY) return true;
      if (cap === BOT_CAP_THREADS) return true;
      if (cap === BOT_CAP_THREAD_SUGGEST) return this.#offeredCaps.includes(BOT_CAP_THREADS);
      if (cap === BOT_CAP_AGENT_PROFILE) return true;
      if (cap === BOT_CAP_MANAGED_SKILLS) return !!managedSpace;
      // Read-only rows on top of the managed list, never on their own.
      if (cap === BOT_CAP_MANAGED_SKILLS_DISPATCH) return !!managedSpace;
      if (cap === BOT_CAP_SKILLS) return this.#controller.supportsSkills();
      if (cap === BOT_CAP_SEARCH) return scope.permissions.search;
      if (cap === BOT_CAP_BROWSER) return scope.permissions.browser;
      if (cap === BOT_CAP_SCHEDULES) return scope.permissions.schedules;
      if (cap === BOT_CAP_CONNECTOR_ACCESS || cap === BOT_CAP_ACCOUNT_CONNECTORS) {
        return this.connectorAccessEnabled && this.#offeredCaps.includes(BOT_CAP_CONNECTOR_ACCESS)
          && !lease.groupScope
          && lease.botId !== BOT_SHARED_GROUP_ANCHOR
          && !scope.threadId.startsWith("group:")
          && scope.permissions.connectors;
      }
      if (cap === BOT_CAP_GOOGLE_CONNECTION) return this.googleConnectionEnabled && scope.permissions.connectors;
      if (cap === BOT_CAP_CLI_CONNECTORS) return this.cliConnectors !== undefined && scope.permissions.connectors;
      if (cap === BOT_CAP_MCP_CONNECTIONS || cap === BOT_CAP_MCP_TOOL_DIRECTORY) {
        return this.mcpConnections !== undefined && scope.permissions.connectors && this.#offeredCaps.includes(BOT_CAP_MCP_CONNECTIONS);
      }
      if (cap === BOT_CAP_MAIL_CONNECTION) return this.mailConnection !== undefined && scope.permissions.connectors;
      if (cap === BOT_CAP_GITLAB_CONNECTION) return nodeCaps.gitlabConnector === true && scope.permissions.connectors;
      if (cap === BOT_CAP_CTEAM_CONNECTION) return nodeCaps.cteamConnector === true && scope.permissions.connectors && scope.permissions.enterpriseConnectors === true;
      if (cap === BOT_CAP_OBSIDIAN_CONNECTION) return nodeCaps.obsidianConnector === true && scope.permissions.connectors;
      if (cap === BOT_CAP_TASKS) return !!managedSpace && scope.permissions.dshDispatch === true
        && this.#offeredCaps.includes(BOT_CAP_DSH_DISPATCH) && this.#offeredCaps.includes(BOT_CAP_THREADS);
      if (cap === BOT_CAP_TASKS_VIEW || cap === BOT_CAP_TASK_REFUSAL) return !!managedSpace && scope.permissions.dshDispatch === true
        && this.#offeredCaps.includes(BOT_CAP_TASKS) && this.#offeredCaps.includes(BOT_CAP_DSH_DISPATCH)
        && this.#offeredCaps.includes(BOT_CAP_THREADS);
      if (cap === BOT_CAP_TASK_COMMAND_READ && !this.#offeredCaps.includes(BOT_CAP_TASK_ANCHORS)) return false;
      if (cap === BOT_CAP_TASK_BIND_REFUSAL || cap === BOT_CAP_TASK_ANCHORS || cap === BOT_CAP_TASK_COMMAND_READ)
        return (cap !== BOT_CAP_TASK_BIND_REFUSAL || this.#controller.taskBindRefusalEnabled) && this.#controller.taskWritesEnabled() && !!managedSpace
        && scope.permissions.dshDispatch === true && this.#offeredCaps.includes(BOT_CAP_TASKS_EXECUTE)
        && this.#offeredCaps.includes(BOT_CAP_TASKS_VIEW) && this.#offeredCaps.includes(BOT_CAP_TASKS)
        && this.#offeredCaps.includes(BOT_CAP_DSH_DISPATCH) && this.#offeredCaps.includes(BOT_CAP_THREADS);
      if (cap === BOT_CAP_TASK_INTERACTIONS) return !!managedSpace && scope.permissions.dshDispatch === true
        && this.#offeredCaps.includes(BOT_CAP_TASKS_VIEW) && this.#offeredCaps.includes(BOT_CAP_TASKS)
        && this.#offeredCaps.includes(BOT_CAP_DSH_DISPATCH) && this.#offeredCaps.includes(BOT_CAP_THREADS);
      if (cap === BOT_CAP_TASK_FILES) return this.#controller.taskFilesEnabled() && !!managedSpace
        && scope.permissions.dshDispatch === true
        && this.#offeredCaps.includes(BOT_CAP_TASKS_VIEW) && this.#offeredCaps.includes(BOT_CAP_TASKS)
        && this.#offeredCaps.includes(BOT_CAP_DSH_DISPATCH) && this.#offeredCaps.includes(BOT_CAP_THREADS);
      if (cap === BOT_CAP_TASK_QUEUE) return this.#controller.taskQueueEnabled() && !!managedSpace
        && scope.permissions.dshDispatch === true
        && this.#offeredCaps.includes(BOT_CAP_TASKS_VIEW) && this.#offeredCaps.includes(BOT_CAP_TASKS)
        && this.#offeredCaps.includes(BOT_CAP_DSH_DISPATCH) && this.#offeredCaps.includes(BOT_CAP_THREADS);
      if (cap === BOT_CAP_TASKS_EXECUTE) return this.#controller.taskWritesEnabled() && !!managedSpace
        && scope.permissions.dshDispatch === true && this.#offeredCaps.includes(BOT_CAP_TASKS)
        && this.#offeredCaps.includes(BOT_CAP_DSH_DISPATCH) && this.#offeredCaps.includes(BOT_CAP_THREADS);
      if (cap === BOT_CAP_DSH_DISPATCH) return scope.permissions.dshDispatch === true;
      if (cap === BOT_CAP_COORD_VIEW || cap === BOT_CAP_CHAT_FOLLOW || cap === BOT_CAP_PENDING_DISPATCH || cap === BOT_CAP_TASK_PUSH || cap === BOT_CAP_COORD_TOPICS || cap === BOT_CAP_COORD_PLAN) {
        return !lease.groupScope && this.#controller.coordEnabled(cap) && scope.permissions.dshDispatch === true
          && (cap !== BOT_CAP_COORD_TOPICS && cap !== BOT_CAP_COORD_PLAN || !!admission.accountPolicy.dshHosts?.length
            && this.#controller.ledger.getDshDispatchSettings(lease.botId, lease.accountId).enabled)
          && this.#offeredCaps.includes(BOT_CAP_DSH_DISPATCH) && this.#offeredCaps.includes(BOT_CAP_THREADS)
          && (cap === BOT_CAP_COORD_VIEW || (this.#offeredCaps.includes(BOT_CAP_COORD_VIEW) && this.#controller.coordEnabled(BOT_CAP_COORD_VIEW)));
      }
      if (cap === BOT_CAP_ROUTE_OPTIONS) return !lease.groupScope && this.#controller.routeOptionsEnabled()
        && scope.permissions.dshDispatch === true && this.#offeredCaps.includes(BOT_CAP_DSH_DISPATCH);
      if (cap === BOT_CAP_COMPUTER) return scope.permissions.computer === true && computerContext !== null;
      return true;
    });

    const threadsTotalCount = negotiatedCaps.includes(BOT_CAP_THREADS)
      ? (() => {
          this.#controller.ledger.threads.ensureMainThread(lease.botId, lease.accountId, time.now);
          return this.#controller.ledger.threads.countThreads(lease.botId, lease.accountId);
        })()
      : null;
    const skillCounts = negotiatedCaps.includes(BOT_CAP_SKILLS)
      ? this.#controller.getSkillContextCounts(scope, lease.authEpoch, negotiatedCaps)
      : null;

    const context: BotContextV1 = {
      schemaVersion: 1,
      protocolVersion: BOT_PROTOCOL_VERSION,
      nodeId: this.#controller.nodeId,
      botId: lease.botId,
      accountId: lease.accountId,
      registrationId: lease.registrationId,
      deviceId: lease.deviceId,
      leaseId: lease.leaseId,
      bindingId: binding.bindingId,
      threadId: scope.threadId,
      negotiatedCaps,
      ...(negotiatedCaps.includes(BOT_CAP_WORK_LOOKUP) && { workLookup: true as const }),
      ...(negotiatedCaps.includes(BOT_CAP_GROUPS) ? { groups: {
        enabled: true as const, maxGroupsPerAccount: admission.kind === "shared" ? BOT_SHARED_GROUP_MAX_PER_ACCOUNT : BOT_GROUP_MAX_GROUPS_PER_ACCOUNT,
        maxBotsPerGroup: BOT_GROUP_MAX_BOTS, maxChainReplies: BOT_GROUP_MAX_CHAIN_REPLIES,
      } } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_GROUPS) && negotiatedCaps.includes(BOT_CAP_GROUP_SENDER_NAME) ? { groupSenderName: true as const } : {}),
      ...(admission.kind === "shared" ? { multiUserGroups: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_CONNECTOR_ACCESS) ? { connectorAccess: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_ACCOUNT_CONNECTORS) ? { accountConnectors: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_GOOGLE_CONNECTION) ? { googleConnection: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_CLI_CONNECTORS) && this.cliConnectors ? { cliConnectors: this.cliConnectors } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_MCP_CONNECTIONS) && this.mcpConnections ? { mcpConnections: this.mcpConnections } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_MAIL_CONNECTION) && this.mailConnection ? { mailConnection: this.mailConnection } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_GITLAB_CONNECTION) ? { gitlabConnection: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_CTEAM_CONNECTION) ? { cteamConnection: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_OBSIDIAN_CONNECTION) ? { obsidianConnection: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_TASKS) ? { tasks: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_TASKS_VIEW) ? { tasksView: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_TASK_INTERACTIONS) ? { taskInteractions: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_TASK_FILES) && negotiatedCaps.includes(BOT_CAP_TASKS_VIEW) ? { taskFiles: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_TASK_QUEUE) && negotiatedCaps.includes(BOT_CAP_TASKS_VIEW)
        && negotiatedCaps.includes(BOT_CAP_TASKS) && negotiatedCaps.includes(BOT_CAP_DSH_DISPATCH) && managedSpace
        ? { taskQueue: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_TASK_COMMAND_READ) ? { taskCommandRead: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_TASK_ANCHORS) ? { taskAnchors: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_TASKS_EXECUTE) ? { tasksExecute: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_DSH_DISPATCH) ? { dshDispatch: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_ROUTE_OPTIONS) ? { routeOptions: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_COORD_VIEW) ? { coordView: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_COORD_TOPICS) ? { coordTopics: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_COORD_PLAN) ? { coordPlan: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_CHAT_FOLLOW) ? { chatFollow: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_PENDING_DISPATCH) ? { pendingDispatch: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_TASK_PUSH) ? { taskPush: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_PERSONAL) ? { personal: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_SPACES) ? { spaces: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_SPACES) && negotiatedCaps.includes(BOT_CAP_KNOWLEDGE) ? { knowledge: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_KNOWLEDGE_HUB) ? { knowledgeHub: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_COMPUTER) && computerContext ? { computer: computerContext } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_TURN_STATUS) ? { turnStatus: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_PRIVATE_RECORDS) ? { privateRecords: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_TOOL_TRACE) && { toolTrace: true as const }),
      ...(negotiatedCaps.includes(BOT_CAP_PRIVATE_APPROVAL) ? { privateApproval: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_PRIVATE_REVISE) && { privateRevise: true as const }),
      ...(autoReview && negotiatedCaps.includes(BOT_CAP_AUTO_REVIEW) ? { autoReview } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_REVIEW_ROUTING) ? { reviewRouting: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_REPLY_ACTIONS) ? { replyActions: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_DISPATCH_CONFIG) ? { dispatchConfig: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_DISPATCH_PLAN) && { dispatchPlan: true as const }),
      ...(negotiatedCaps.includes(BOT_CAP_RECENT_HISTORY) ? { recentHistory: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_TURN_SOURCES) ? { turnSources: true as const } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_MEMORY)
        ? { memory: { enabled: true as const, maxPerScope: this.#controller.getMemoryMaxPerScope() } }
        : {}),
      ...(negotiatedCaps.includes(BOT_CAP_THREADS) && threadsTotalCount !== null
        ? { threadsSummary: { activeThreadId: scope.threadId, totalCount: threadsTotalCount } }
        : {}),
      ...(negotiatedCaps.includes(BOT_CAP_AGENT_PROFILE) ? { agentProfile: true as const } : {}),
      ...(managedSpace && negotiatedCaps.includes(BOT_CAP_MANAGED_SKILLS) ? { managedSkillSpaceId: managedSpace.spaceId } : {}),
      ...(negotiatedCaps.includes(BOT_CAP_SKILLS) && skillCounts
        ? {
            skills: {
              enabled: true as const,
              maxPrivateSkills: skillCounts.maxPrivateSkills,
              publicCount: skillCounts.publicCount,
              privateCount: skillCounts.privateCount,
            },
          }
        : {}),
      ...(admission.kind === "personal" && negotiatedCaps.includes(BOT_CAP_CHAT_FEATURES)
        ? { chatFeatures: this.#controller.describeChatFeatures(admission.localBot, scope) }
        : {}),
      limits: {
        maxFrameBytes: BOT_DEFAULT_LIMITS.maxFrameBytes,
        maxAttachmentBytes: BOT_DEFAULT_LIMITS.maxAttachmentBytes,
        maxAttachmentChunkBytes: BOT_DEFAULT_LIMITS.maxAttachmentChunkBytes,
        maxDeliverableChunkBytes: BOT_DEFAULT_LIMITS.maxDeliverableChunkBytes,
        confirmationTtlMs: BOT_DEFAULT_LIMITS.confirmationTtlMs,
      },
      authEpoch: lease.authEpoch,
      policyRevision: policyRes.policy.policyRevision,
      leaseExpiresAt: lease.expiresAt,
      policyExpiresAt: policyRes.policy.expiresAt,
      selectedModel,
      modelCatalog: [...scope.allowedModels],
      ...(negotiatedCaps.includes(BOT_CAP_MODEL_OPTIONS) ? { modelOptions: true as const } : {}),
      capabilityPacks: [...scope.capabilityPacks],
      activeTurn,
      pendingConfirmations: pendingConfirmations.filter(item => {
        if (this.#controller.ledger.getTurnById(item.turnId)?.threadId.startsWith("group:")) return false;
        // A personal route preview belongs only to the socket that selected the target.
        if (item.toolName === "bot_dsh_personal") return false;
        if (item.toolName !== "bot_dsh_dispatch" && item.toolName !== "bot_dsh_stop") return true;
        return negotiatedCaps.includes(BOT_CAP_DSH_DISPATCH)
          && admission.accountPolicy.dshHosts?.some(host => host.hostId === item.argsPreview.hostId) === true;
      }),
      // Older Apps validate the context as an exact record, so the reasoning keys exist only when offered.
      ...(negotiatedCaps.includes(BOT_CAP_REASONING)
        ? {
            modelEfforts: Object.fromEntries(
              Object.entries(scope.modelReasoningEfforts ?? {}).map(([model, efforts]) => [model, [...efforts]]),
            ),
            selectedReasoningEffort:
              selection?.reasoningEffort != null &&
              scope.modelReasoningEfforts?.[selection.model]?.includes(selection.reasoningEffort)
                ? selection.reasoningEffort
                : null,
          }
        : {}),
    };

    const session: BotAuthenticatedSession = {
      nodeId: this.#controller.nodeId,
      botId: lease.botId,
      accountId: lease.accountId,
      registrationId: lease.registrationId,
      deviceId: lease.deviceId,
      loginSessionId: lease.loginSessionId,
      deviceKeyFingerprint: lease.deviceKeyFingerprint,
      leaseId: lease.leaseId,
      bindingId: binding.bindingId,
      authEpoch: lease.authEpoch,
      leaseExpiresAt: lease.expiresAt,
      loginAbsoluteExpiresAt: lease.loginAbsoluteExpiresAt,
      getSignedLease: () => signedLease,
      ...(context.workLookup && { workOffer: [...this.#offeredCaps] }),
      ...(workDispatch && { workDispatch: true }),
      ...(context.toolTrace && { traceOffer: [...this.#offeredCaps] }),
      ...(lease.groupScope ? { groupScope: lease.groupScope } : {}),
      scope,
      context,
    };

    this.#controller.ledger.appendAudit({
      at: time.now,
      event: "handshake.accepted",
      nodeId: this.#controller.nodeId,
      botId: lease.botId,
      accountId: lease.accountId,
      subject: lease.deviceId,
      outcome: "ok",
    });

    return {
      ok: true,
      state: "accepted",
      session,
      frame: { t: "bot/accepted", context },
    };
  }
}

// ---------------------------------------------------------------------------
// App-side handshake client (built on @dsh-mobile/protocol verifyBotNodeProof)
// ---------------------------------------------------------------------------

export type BotAppHandshakeResult =
  | { readonly ok: true; readonly hello: BotHelloFrame }
  | { readonly ok: false; readonly code: BotHandshakeRejectCode };

export class BotAppHandshakeClient {
  readonly #binding: BotBinding;
  readonly #lease: BotSigned<"bot-lease">;
  readonly #deviceKeyPair: Ed25519KeyPair;
  readonly #getTime: () => PlatformTime;
  #offer: BotOfferFrame | null = null;

  constructor(deps: {
    binding: BotBinding;
    lease: BotSigned<"bot-lease">;
    deviceKeyPair: Ed25519KeyPair;
    time: () => PlatformTime;
  }) {
    this.#binding = deps.binding;
    this.#lease = deps.lease;
    this.#deviceKeyPair = deps.deviceKeyPair;
    this.#getTime = deps.time;
  }

  createOffer(caps: readonly string[] = ["bot/v1/core"]): BotOfferFrame {
    const offer: BotOfferFrame = {
      t: "bot/offer",
      schemaVersion: 1,
      caps: [...caps],
      binding: this.#binding,
      connectionNonce: b64urlEncode(randomBytes(32)),
      lease: this.#lease,
    };
    this.#offer = offer;
    return offer;
  }

  respondToChallenge(rawFrame: unknown): BotAppHandshakeResult {
    if (!this.#offer) return { ok: false, code: "auth/invalid" };
    const parsed = parseBotHandshakeFrame(rawFrame);
    if (!parsed || parsed.t !== "bot/challenge") {
      return { ok: false, code: "auth/invalid" };
    }

    const verified = verifyBotNodeProof(parsed.proof, {
      binding: this.#binding,
      offer: this.#offer,
      time: this.#getTime(),
      verify: nodeVerifyEd25519,
      sha256Hex: nodeSha256Hex,
    });
    if (!verified.ok) {
      return { ok: false, code: verified.error };
    }

    const ch = verified.value.payload.challenge;
    const appChallenge: BotHandshakeChallenge = {
      ...ch,
      audience: { kind: "bot-node", nodeId: this.#binding.nodeId },
    };

    const appProof = signBotEnvelope(
      {
        schemaVersion: 1,
        purpose: "app-proof",
        issuer: this.#binding.deviceId,
        audience: { kind: "bot-node", nodeId: this.#binding.nodeId },
        kid: this.#deviceKeyPair.fingerprint,
        payload: {
          schemaVersion: 1,
          challenge: appChallenge,
          keyFingerprint: this.#deviceKeyPair.fingerprint,
        },
      },
      this.#deviceKeyPair.privateKey,
    );

    return { ok: true, hello: { t: "bot/hello", proof: appProof } };
  }
}

export { createPrivateKey };
