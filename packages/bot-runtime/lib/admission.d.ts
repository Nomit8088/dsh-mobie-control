import { createPrivateKey, type KeyObject } from "node:crypto";
import { BOT_CAP_TOOL_TRACE, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_REPLY_ACTIONS, BOT_CAP_DISPATCH_CONFIG, type BotAcceptedFrame, type BotAccessRevokedReason, type BotAccountPermissions, type BotAccountPolicyEntry, type BotAccountQuotas, type BotActiveTurnSnapshot, type BotAuthEpoch, type BotBinding, type BotChallengeFrame, type BotChatFeatures, type BotComputerContext, type BotContextV1, type BotDefinitionPolicyEntry, type BotErrorCode, type BotHandshakeRejectCode, type BotHelloFrame, type TrustKeyset, type BotLease, type BotModelOptions, type BotNodeCapabilitiesReport, type BotNodePolicySnapshot, type BotOfferFrame, type BotPurpose, type BotReasoningEffort, type BotRejectedFrame, type BotSha256Hex, type BotSigned, type BotSubjectEpochEntry, type BotSharedGroupPolicy, type BotSharedGroupScope, type BotUnsigned, type BotVerify, type PlatformTime } from "@dsh-mobile/protocol";
import { type BotRuntimeConfig, type EffectiveBotDefinition } from "./config.ts";
import type { BotLedger } from "./ledger.ts";
import { BotModelCatalogManager } from "./model-catalog.ts";
import type { BotActorScope } from "./types.ts";
export interface Ed25519KeyPair {
    readonly publicKeyB64Url: string;
    readonly fingerprint: string;
    readonly privateKey: KeyObject;
    readonly publicKey: KeyObject;
}
export declare const nodeSha256Hex: BotSha256Hex;
export declare const nodeVerifyEd25519: BotVerify;
export declare function generateBotEd25519KeyPair(): Ed25519KeyPair;
export declare function signBotEnvelope<P extends BotPurpose>(unsigned: BotUnsigned<P> & {
    readonly purpose: P;
}, privateKey: KeyObject): BotSigned<P>;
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
export type BotRuntimeFenceResult = {
    readonly allowed: true;
    readonly policy: BotNodePolicySnapshot;
} | {
    readonly allowed: false;
    readonly code: BotErrorCode;
    readonly revokeReason: BotAccessRevokedReason;
    readonly currentEpoch?: BotAuthEpoch;
};
export type BotNodeHandshakeStep = {
    readonly ok: true;
    readonly state: "awaiting-hello";
    readonly frame: BotChallengeFrame;
} | {
    readonly ok: true;
    readonly state: "accepted";
    readonly frame: BotAcceptedFrame;
    readonly session: BotAuthenticatedSession;
} | {
    readonly ok: false;
    readonly frame: BotRejectedFrame;
    readonly code: BotHandshakeRejectCode;
};
export interface PolicyApplyDiff {
    readonly policyRevision: number;
    readonly revokedUserBots: ReadonlyArray<{
        readonly botId: string;
        readonly accountId: string;
    }>;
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
    readonly getPublicWebReadiness?: (bot: EffectiveBotDefinition) => {
        search: boolean;
        read: boolean;
    };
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
export declare class BotAdmissionController {
    #private;
    readonly taskBindRefusalEnabled: boolean;
    constructor(options: BotAdmissionControllerOptions);
    get nodeId(): string;
    get platformId(): string;
    get platformOrigin(): string;
    get nodeKeyPair(): Ed25519KeyPair;
    get ledger(): BotLedger;
    get modelCatalog(): BotModelCatalogManager;
    /** True only when node config explicitly opts into `dshDispatch.enabled && dshDispatch.taskWrites`. */
    taskWritesEnabled(): boolean;
    routeOptionsEnabled(): boolean;
    autoReviewStage(accountId: string): false | import("@dsh-mobile/protocol").BotReviewStage;
    privateChatEnabled(accountId: string, cap: typeof BOT_CAP_PRIVATE_RECORDS | typeof BOT_CAP_PRIVATE_APPROVAL | typeof BOT_CAP_REPLY_ACTIONS | typeof BOT_CAP_DISPATCH_CONFIG | typeof BOT_CAP_TOOL_TRACE): boolean;
    /** Requires DSH dispatch and an enabled personal queue. Host authorization is checked separately. */
    personalQueueEnabled(): boolean;
    workDispatchEnabled(scope: BotActorScope): boolean;
    workModel(scope: BotActorScope, override?: string): string | undefined;
    workFollowEnabled(_botId: string): boolean;
    coordEnabled(cap: string): boolean;
    coordTopicOptions(): {
        autoCreate: boolean;
        autoArchive: boolean;
        archiveDays: number;
        maxPerBot: number;
    };
    coordPlanOptions(): {
        maxConcurrent: number;
    };
    /** True only when the runtime wired a task file snapshot store (P4-D). */
    /** P5 node queue switch (`dshDispatch.taskQueue === true`). Gates `BOT_CAP_TASK_QUEUE`. Default false. */
    taskQueueEnabled(): boolean;
    taskFilesEnabled(): boolean;
    /** P7 node switch: space routing is wired. */
    spacesEnabled(): boolean;
    /** P6 node switch: a knowledge service is wired (implies spaces). */
    knowledgeEnabled(): boolean;
    getNodeCapabilities(): BotNodeCapabilitiesReport;
    observeSharedRestriction(revision: number | null): void;
    getBotConfig(botId: string): EffectiveBotDefinition | undefined;
    getAccountPolicy(policy: BotNodePolicySnapshot, accountId: string): BotAccountPolicyEntry | undefined;
    isComputerAuthorizedForAccount(accountId: string, accountPolicy?: BotAccountPolicyEntry): boolean;
    /**
     * Reads the latest account-level quotas from the verified signed policy snapshot
     * (clamped by optional node `maxQuotas`), taking effect immediately on the next
     * turn, search, browser page, or schedule operation without disconnecting active WS clients.
     */
    getLiveAccountQuotas(accountId: string): BotAccountQuotas;
    /**
     * Computes effective trusted time incorporating the monotonic high-water mark
     * persisted in `ledger.sqlite`. Any clock rollback below `lastTrustedNow` fails closed.
     */
    getEffectiveTime(): PlatformTime;
    getKeyset(): TrustKeyset | null;
    getSignedPolicyEnvelope(): BotSigned<"bot-policy"> | null;
    /**
     * Verifies a Gateway-signed `BotNodePolicySnapshot`, persists it into `ledger.sqlite`,
     * and returns any newly revoked `(botId, accountId)` grants or `loginSessionId`s so
     * callers can immediately abort in-flight streams and pause schedules.
     */
    applySignedPolicy(signedPolicy: BotSigned<"bot-policy">, options?: {
        allowRevisionReset?: boolean;
        controlCursor?: number;
    }): PolicyApplyDiff;
    /**
     * Verifies a Gateway-signed standalone `bot-login-revocation` envelope and persists it
     * into `ledger.sqlite` (optionally advancing `control_cursor` atomically).
     */
    applyLoginRevocation(signedRevocation: BotSigned<"bot-login-revocation">, options?: {
        controlCursor?: number;
    }): {
        readonly loginSessionId: string;
        readonly accountId: string;
        readonly operationId: string;
    };
    /**
     * Loads and verifies the current signed policy snapshot (fail-closed if missing,
     * expired, invalid signature, or untrusted/rolled-back clock).
     */
    loadFreshPolicy(time?: PlatformTime): {
        readonly ok: true;
        readonly policy: BotNodePolicySnapshot;
    } | {
        readonly ok: false;
        readonly code: "authority/unavailable";
        readonly reason: BotAccessRevokedReason;
    };
    isPolicyFresh(): boolean;
    /**
     * Account-level Bot access check (without tying to a specific phone registration):
     * - Fails closed when policy is expired or clock is untrusted.
     * - Denies when node/bot/accountPolicy/grant is disabled or revoked, or account is inactive.
     * - Optionally enforces a specific account permission (`search` / `browser` / `schedules` / `connectors`).
     * - Crucially: disabling/revoking a SINGLE phone registration does NOT block account-level schedules!
     */
    checkAccountBotAccess(botId: string, accountId: string, requirePermission?: keyof BotAccountPermissions): {
        readonly allowed: true;
        readonly policy: BotNodePolicySnapshot;
        readonly accountPolicy: BotAccountPolicyEntry;
    } | {
        readonly allowed: false;
        readonly reason: string;
    };
    /**
     * Account-level schedule access check (ADR-2):
     * Requires both active account/bot access and `accountPolicy.permissions.schedules === true`.
     */
    checkScheduleAccess(botId: string, accountId: string): {
        readonly allowed: true;
        readonly policy: BotNodePolicySnapshot;
        readonly accountPolicy: BotAccountPolicyEntry;
    } | {
        readonly allowed: false;
        readonly reason: string;
    };
    /**
     * Group-level push authorization check (personal owner vs. signed shared-group membership).
     * Fails closed on expired/untrusted policy, disabled node/account, or dissolved/stale group.
     */
    checkGroupPushAccess(groupId: string, groupKind: "personal" | "shared", ownerAccountId?: string): {
        readonly allowed: true;
        readonly policy: BotNodePolicySnapshot;
        readonly ownerAccountId: string;
    } | {
        readonly allowed: false;
        readonly reason: string;
    };
    checkPersonalQueueAccess(session: BotSessionActor): BotRuntimeFenceResult;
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
    }): BotRuntimeFenceResult;
    private checkActorAccess;
    private personalPolicyAllows;
    evaluatePolicyForLease(policy: BotNodePolicySnapshot, lease: Pick<BotLease, "nodeId" | "botId" | "accountId" | "registrationId" | "deviceId" | "loginSessionId" | "deviceKeyFingerprint" | "authEpoch" | "expiresAt" | "loginAbsoluteExpiresAt" | "groupScope">, time: PlatformTime): {
        readonly ok: true;
        readonly kind: "personal";
        readonly subjectEpoch: BotSubjectEpochEntry;
        readonly botPolicy: BotDefinitionPolicyEntry;
        readonly localBot: EffectiveBotDefinition;
        readonly accountPolicy: BotAccountPolicyEntry;
    } | {
        readonly ok: true;
        readonly kind: "shared";
        readonly subjectEpoch: BotSubjectEpochEntry;
        readonly accountPolicy: BotAccountPolicyEntry;
    } | {
        readonly ok: false;
        readonly code: BotHandshakeRejectCode;
        readonly revokeReason: BotAccessRevokedReason;
        readonly currentEpoch?: BotAuthEpoch;
    };
    private findSharedGroup;
    isSharedMembershipRetired(actor: BotSessionActor): boolean;
    getSharedGroup(actor: BotSessionActor): BotSharedGroupPolicy | undefined;
    /** Resolve a group's public speaker identity under the triggering account's live model policy. */
    resolveSharedGroupSpeaker(anchor: BotSessionActor, botId: string): BotSessionActor | null;
    buildSharedGroupScope(anchor: Pick<BotSessionActor, "accountId" | "authEpoch" | "groupScope">, account: BotAccountPolicyEntry, botId?: string, definitionRevision?: number, ownerAccountId?: string): BotActorScope;
    /** Resolve a same-owner speaker against the current signed policy for the original phone and login. */
    resolveGroupSpeaker(anchor: BotAuthenticatedSession, botId: string): BotSessionActor | null;
    buildActorScope(lease: Pick<BotLease, "botId" | "accountId" | "authEpoch">, localBot: EffectiveBotDefinition, _botPolicy: BotDefinitionPolicyEntry, accountPolicy: BotAccountPolicyEntry): BotActorScope;
    getModelReasoningEfforts(model: string): readonly BotReasoningEffort[] | undefined;
    private describeModelEfforts;
    describeModelOptions(bot: EffectiveBotDefinition, scope: BotActorScope, includeReasoning: boolean): BotModelOptions;
    describeChatFeatures(bot: EffectiveBotDefinition, scope: BotActorScope): BotChatFeatures;
    getActiveTurnSnapshot(botId: string, accountId: string): BotActiveTurnSnapshot | null;
    getMemoryMaxPerScope(): number;
    managedSkillSpace(accountId: string, botId: string): import("./config.ts").BotManagedSpace | undefined;
    supportsSkills(): boolean;
    getSkillContextCounts(scope: BotActorScope, authEpoch: BotAuthEpoch, caps: readonly string[]): {
        readonly maxPrivateSkills: number;
        readonly publicCount: number;
        readonly privateCount: number;
    } | null;
    createHandshakeSession(googleConnectionEnabled?: boolean, cliConnectors?: import("@dsh-mobile/protocol").BotCliConnectorsContext, mcpConnections?: import("@dsh-mobile/protocol").BotMcpConnectionsContext, mailConnection?: import("@dsh-mobile/protocol").BotMailConnectionContext, getComputerContext?: () => BotComputerContext | null, connectorAccessEnabled?: boolean): BotNodeHandshakeSession;
}
export declare class BotNodeHandshakeSession {
    #private;
    private readonly googleConnectionEnabled;
    private readonly cliConnectors?;
    private readonly mcpConnections?;
    private readonly mailConnection?;
    private readonly getComputerContext?;
    private readonly connectorAccessEnabled;
    constructor(controller: BotAdmissionController, googleConnectionEnabled?: boolean, cliConnectors?: import("@dsh-mobile/protocol").BotCliConnectorsContext | undefined, mcpConnections?: import("@dsh-mobile/protocol").BotMcpConnectionsContext | undefined, mailConnection?: import("@dsh-mobile/protocol").BotMailConnectionContext | undefined, getComputerContext?: (() => BotComputerContext | null) | undefined, connectorAccessEnabled?: boolean);
    handleOffer(rawFrame: unknown): BotNodeHandshakeStep;
    handleHello(rawFrame: unknown): BotNodeHandshakeStep;
}
export type BotAppHandshakeResult = {
    readonly ok: true;
    readonly hello: BotHelloFrame;
} | {
    readonly ok: false;
    readonly code: BotHandshakeRejectCode;
};
export declare class BotAppHandshakeClient {
    #private;
    constructor(deps: {
        binding: BotBinding;
        lease: BotSigned<"bot-lease">;
        deviceKeyPair: Ed25519KeyPair;
        time: () => PlatformTime;
    });
    createOffer(caps?: readonly string[]): BotOfferFrame;
    respondToChallenge(rawFrame: unknown): BotAppHandshakeResult;
}
export { createPrivateKey };
