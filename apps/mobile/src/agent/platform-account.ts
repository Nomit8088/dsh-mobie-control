/**
 * App single-account platform client (main design items 16–18, phase C).
 *
 * This is the App-side closed-loop client over the dedicated platform HTTP transport:
 *   login → register this install's phone (approval is separate) → list instances/registrations
 *   → request a center-signed BusinessLease bound to one host → direct-connect bootstrap.
 *
 * It is deliberately NOT the DeepSeek OAuth compat client in `agent/account.ts`; those are two
 * independent account systems and must never be conflated.
 *
 * Guarantees enforced here (all pure/isolated-testable against a fake gateway):
 *  - App access token lifetime is 15 min; the 30-day login ABSOLUTE expiry is never extended by a
 *    refresh (a refresh that tries to push `absoluteExpiresAt` later is rejected as invalid).
 *  - A BusinessLease expires at `min(issuedAt + 24h, loginAbsoluteExpiresAt)` and a new lease can
 *    never extend past the current login absolute expiry. A 15-min token expiry does NOT
 *    invalidate a still-valid lease.
 *  - Login/refresh success is committed to the in-memory session ONLY AFTER the secure-store write
 *    succeeds. A storage write failure leaves a recoverable state; the previous durable record is
 *    never overwritten by an uncommitted success.
 *  - Refresh recovery: on a transient failure a retry reuses the SAME requestId within a 30s window
 *    so the gateway returns the previously committed reply. Concurrent refreshes are serialized
 *    (one in-flight). A restart (or an over-window retry) falls back to full reauthentication.
 *  - Logout: in-flight generation is fenced FIRST, then local retirement is written durably. A
 *    secure-store delete failure is reported as a recoverable storage error — we never claim a safe
 *    logout by clearing only memory. An unconfirmed server logout is reported with
 *    `serverRevoked:false` (never displayed as center-revoked).
 *  - Single-account scope: switching account/host durably retires the previous scope's categories
 *    BEFORE the new scope is persisted; the install device key is preserved. Same hostId under a
 *    new account can never read/overwrite the old account's scoped state (scoped keys carry the
 *    full scope key).
 *  - Every network request carries a runtime generation tag; a late success whose generation no
 *    longer matches is refused and never committed to the current account/connection.
 */
import {
  advancePlatformTime,
  b64urlDecode,
  b64urlEncode,
  checkPlatformTime,
  checkPlatformWindow,
  fromUtf8,
  platformCanonicalJson,
  platformExact,
  platformLeaseExpiresAt,
  platformSigningBytes,
  parseBusinessLease,
  parsePhoneRegistration,
  parsePlatformAppVersionReport,
  PLATFORM_APP_VERSION_REPORT_PATH,
  PLATFORM_BUSINESS_BINDINGS_PATH,
  PLATFORM_BUSINESS_CONNECT_PATH,
  PLATFORM_IROH_ENDPOINTS_PATH,
  PLATFORM_INSTANCE_PRESENCE_HEADER,
  PLATFORM_INSTANCE_PRESENCE_VERSION,
  parsePlatformBusinessBinding,
  parsePlatformBusinessConnectResponse,
  parsePlatformComputerDirectory,
  platformBindingIdFromDigest,
  platformBindingIdInput,
  type PlatformBusinessBinding,
  parseOverlayEnrollRequest,
  parseOverlayEnrollResponse,
  parseOverlayNodeRequest,
  parseOverlayNodeResponse,
  PLATFORM_OVERLAY_ENROLL_PATH,
  PLATFORM_OVERLAY_NODES_PATH,
  parsePlatformChallenge,
  parsePlatformSigned,
  parsePlatformTimeRequest,
  parsePlatformTimeResponse,
  isPlatformPassword,
  parsePlatformAvatarRequest,
  parsePlatformAvatarView,
  parsePlatformProfile,
  parsePlatformProfileNameRequest,
  PLATFORM_APP_ACCOUNT_AVATAR_PATH,
  PLATFORM_APP_PROFILE_AVATAR_PATH,
  PLATFORM_APP_PROFILE_PATH,
  PLATFORM_APP_PROFILE_NAME_PATH,
  PLATFORM_APP_PROFILE_PASSWORD_PATH,
  sha256,
  toHex,
  utf8,
  verifyPlatformSigned,
  verifyPlatformTimeResponse,
  APP_EVENTS_CAPABILITY,
  APP_EVENTS_CAPABILITY_HEADER,
  PRIVATE_APPROVAL_HEADER,
  APP_EVENT_STREAM_HELLO,
  APP_EVENT_STREAM_PATH,
  type AppEventAuthFrame,
  type AppEventClientState,
  PLATFORM_APP_PUSH_CHANNEL_PATH,
  PLATFORM_APP_PUSH_PREFERENCES_PATH,
  PLATFORM_APP_PUSH_RESOLVE_PATH,
  PLATFORM_APP_PUSH_STATUS_PATH,
  PLATFORM_APP_PUSH_WEBHOOKS_PATH,
  PLATFORM_APP_PUSH_WEBHOOK_DELETE_PATH,
  PLATFORM_APP_PUSH_WEBHOOK_SAVE_PATH,
  PLATFORM_APP_PUSH_WEBHOOK_TEST_PATH,
  PLATFORM_PUSH_CAPABILITIES_PATH,
  PLATFORM_PUSH_CAPABILITIES_VERSION,
  PLATFORM_PUSH_CAPABILITIES_VERSION_HEADER,
  parsePushCapabilities,
  parsePushChannelRequest,
  parsePushChannelResponse,
  parsePushPreferencesRequest,
  parsePushPreferencesResponse,
  parsePushResolveRequest,
  parsePushResolveResponse,
  parsePushStatusRequest,
  parsePushStatusResponse,
  parseWebhookDeleteRequest,
  parseWebhookDeleteResponse,
  parseWebhookListResponse,
  parseWebhookSaveRequest,
  parseWebhookSaveResponse,
  parseWebhookTestRequest,
  parseWebhookTestResponse,
  type PushChannelRequest,
  type PushPreferencesRequest,
  type WebhookDeleteResponse,
  type WebhookListResponse,
  type WebhookSaveRequest,
  type WebhookSaveResponse,
  type WebhookTestResponse,
  PLATFORM_APP_BOTS_PATH,
  PLATFORM_APP_BOT_DSH_GRANTS_PATH,
  PLATFORM_APP_BOT_DSH_HOSTS_PATH,
  parseBotDshGrantRequest,
  parseBotDshHostGrantView,
  parseBotDshHostsDirectory,
  type BotDshGrantRequest,
  type BotDshHostGrantView,
  type BotDshHostsDirectory,
  PLATFORM_APP_BOT_SPACES_LIST_PATH,
  PLATFORM_APP_BOT_SPACES_POLICY_PATH,
  parsePlatformBotSpaceListRequest,
  parsePlatformBotSpaceListResponse,
  parsePlatformBotSpacePolicyRequest,
  parsePlatformBotSpacePolicyResponse,
  type PlatformBotSpaceListRequest,
  type PlatformBotSpaceListResponse,
  type PlatformBotSpacePolicyRequest,
  type PlatformBotSpacePolicyResponse,
  PLATFORM_APP_PERSONAL_BOTS_PATH,
  PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH,
  parseBotPersonalAppDirectory,
  parseBotPersonalItem,
  parseBotPersonalMutation,
  type BotPersonalAppDirectory,
  type BotPersonalItem,
  type BotPersonalMutation,
  PLATFORM_APP_BOT_PUSH_PREFERENCES_PATH,
  PLATFORM_APP_BOT_PUSH_RESOLVE_PATH,
  PLATFORM_APP_BOT_PUSH_STATUS_PATH,
  PLATFORM_APP_BOT_GROUP_PUSH_PREFERENCES_PATH,
  PLATFORM_APP_BOT_GROUP_PUSH_STATUS_PATH,
  parseBotGroupPushPreferencesRequest,
  parseBotGroupPushPreferencesResponse,
  parseBotGroupPushStatusRequest,
  parseBotGroupPushStatusResponse,
  type BotGroupPushPreferencesRequest,
  type BotGroupPushPreferencesResponse,
  type BotGroupPushStatusResponse,
  PLATFORM_BOT_CONNECT_PATH,
  BOT_TAILNET_HEADER,
  BOT_TAILNET_VERSION,
  PLATFORM_APP_BOT_GROUPS_PATH,
  PLATFORM_BOT_GROUP_CONNECT_PATH,
  BOT_SHARED_GROUP_ANCHOR,
  checkBotSharedGroupScope,
  parseAppBotGroupsResponse,
  parseBotSharedGroupConnectRequest,
  parseBotSharedGroupInvitesResponse,
  parseBotSharedGroupResult,
  parseBotSharedGroupRetired,
  sameBotSharedGroupScope,
  verifyBotSigned,
  type AppBotGroupsResponse,
  type BotSharedGroupInvitesResponse,
  type BotSharedGroupScope,
  type BotSharedGroupView,
  botBindingIdFromDigest,
  botBindingIdInput,
  parseAppBotsResponse,
  parseBotConnectRequest,
  parseBotConnectResponse,
  parseBotPushPreferencesRequest,
  parseBotPushPreferencesResponse,
  parseBotPushResolveRequest,
  parseBotPushResolveResponse,
  parseBotPushStatusRequest,
  parseBotPushStatusResponse,
  type BotConnectResponse,
  type BotPushPreferencesRequest,
  type BotPushPreferencesResponse,
  type BotPushResolveResponse,
  type BotPushStatusResponse,
  type BusinessLease,
  type PlatformAppVersionReport,
  type PlatformClockSample,
  type PlatformInstance,
  type PlatformInstancePresence,
  type PlatformAvatar,
  type PlatformAvatarView,
  type PlatformProfile,
  type PlatformProfilePasswordRequest,
  type PlatformTime,
  type PlatformTimeAnchor,
  type PlatformTimeRequest,
  type PhoneRegistration,
  applyTrustBundle,
  bootstrapTrust,
  parseTrustState,
  trustEffectiveKeyset,
  type TrustKeyset,
  type TrustState,
  parseSkillRequest,
  type SkillRequestMap,
  type SkillResponseMap,
} from "@dsh-mobile/protocol";
import {
  APP_SKILL_RESOURCES_PATH,
  SKILL_REQUEST_HEADERS,
  SKILL_RESOURCES_HEADERS,
  parseSkillResult,
  type AppSkillMethod,
  type SkillResourceReply,
} from "./skill-resources.ts";

/** Refresh the root-signed trust bundle when the local document is older than this. */
const APP_TRUST_REFRESH_MS = 6 * 3_600_000;
import { platformExceptionCode, safePlatformCode, type PlatformConnectionDiagnostic, type PlatformRequestDiagnostic } from "../contracts/platform-diagnostics.ts";
import { platformEd25519Verify } from "./platform-verify.ts";
import { PRIVATE_CHAT_V2 } from "../chat/private-chat-variant.ts";
import type { DeviceCrypto, DeviceIdentity } from "../contracts/crypto.ts";
import type { KeyValueStore } from "../contracts/storage.ts";
import {
  PLATFORM_BUSINESS_LEASES_PATH,
  PLATFORM_CHALLENGE_PATH,
  PLATFORM_INSTANCES_PATH,
  PLATFORM_LOGIN_PATH,
  PLATFORM_LOGOUT_PATH,
  PLATFORM_REFRESH_PATH,
  PLATFORM_REGISTRATIONS_PATH,
  PLATFORM_REGISTER_PHONE_PATH,
  PLATFORM_TRUST_KEYS_PATH,
  PLATFORM_TRUST_TIME_PATH,
  PlatformTransportError,
  createPlatformGeneration,
  platformGenerationMatches,
  platformOriginEquals,
  type PlatformApiRequest,
  type PlatformApiResponse,
  type PlatformApiTransport,
  type PlatformTransportGeneration,
} from "../contracts/platform-transport.ts";
import {
  PLATFORM_REFRESH_WINDOW_MS,
  createPlatformAccountProfileRecord,
  createPlatformSessionRecord,
  parsePlatformAccountProfileRecord,
  parsePlatformLoginResult,
  parsePlatformSessionRecord,
  platformAccountProfileStorageKey,
  platformLoginStorageKey,
  type PlatformAccountProfile,
  type PlatformSessionRecord,
} from "../contracts/platform-session.ts";
import {
  decidePlatformAccountStatus,
  type PlatformAccountStatus,
  type PlatformAccountStatusInput,
  type PlatformGrantFact,
  type PlatformInstanceFact,
  type PlatformLeaseFact,
  type PlatformMembershipFact,
  type PlatformPolicyFact,
  type PlatformRegistrationFact,
} from "../contracts/platform-status.ts";
import { readAccountSnapshot } from "./install-inspection.ts";
import {
  PLATFORM_SCOPE_RECORD_KEY,
  parsePlatformScope,
  platformRetirementManifest,
  platformScopeMatches,
  platformScopedStorageKey,
  type PlatformRetirementCategory,
  type PlatformScope,
} from "../store/platform-scope.ts";
import {
  PLATFORM_ECHO_MISSING,
  PLATFORM_RETIREMENT_STORAGE_KEY,
  PLATFORM_TIME_STORAGE_KEY,
  PLATFORM_TRUST_STORAGE_KEY,
  canonicalHeaderValue,
  missingEcho,
  diagnosticPaths,
  errorCodeFrom,
  fail,
  fingerprintOfPublicKey,
  ok,
  parsePlatformInstanceList,
  parsePlatformRegistrationList,
  parseRetirementMarker,
  safeJson,
  statusFailure,
  transportFailure,
  type AppBotsDirectoryResult,
  type PasswordChangeNotice,
  type PendingRefresh,
  type PlatformAccountClientOptions,
  type PlatformAccountErrorCode,
  type PlatformAccountErrorDetail,
  type PlatformAccountFailure,
  type PlatformAccountResult,
  type PlatformAccountSuccess,
  type PlatformActivation,
  type PlatformBusinessConnectBundle,
  type PlatformInvalidation,
  type PlatformInvalidationReason,
  type PlatformLogoutOutcome,
  type PlatformPhoneView,
  type PlatformScopeAcceptInput,
  type PlatformTimeSync,
  type ProfileRequestOptions,
  type ProvenTarget,
} from "./platform-account-wire.ts";

export type {
  AppBotsDirectoryResult,
  PlatformAccountClientOptions,
  PlatformAccountErrorCode,
  PlatformAccountErrorDetail,
  PlatformAccountFailure,
  PlatformAccountResult,
  PlatformAccountSuccess,
  PlatformActivation,
  PlatformBusinessConnectBundle,
  PlatformInvalidation,
  PlatformInvalidationReason,
  PlatformLogoutOutcome,
  PlatformPhoneView,
  PlatformScopeAcceptInput,
  PlatformTimeSync,
};

/**
 * Single-account platform client. One instance owns one install's platform account lifecycle.
 */
export type SharedBotGroupVersion = { groupId: string; expectedRevision: number };
export type SharedBotGroupWrite =
  | { action: "create"; nodeId: string; title: string; botIds: readonly string[] }
  | { action: "join"; token: string }
  | ({ action: "update"; title?: string; botIds?: readonly string[] } & SharedBotGroupVersion)
  | ({ action: "members/remove"; accountId: string } & SharedBotGroupVersion);
export type SharedBotGroupInviteAction =
  | { action: "list"; groupId: string }
  | ({ action: "create"; maxUses?: number } & SharedBotGroupVersion)
  | ({ action: "revoke"; inviteId: string } & SharedBotGroupVersion);

type BotConnectionRequest = { registrationId: string; signal?: AbortSignal; timeoutMs?: number };

export class PlatformAccountClient {
  private privateApprovalGeneration?: PlatformTransportGeneration;
  private timeline: readonly PlatformRequestDiagnostic[] = [];
  private readonly timelineListeners = new Set<() => void>();
  readonly getRequestTimeline = () => this.timeline;
  readonly subscribeRequestTimeline = (listener: () => void) => {
    this.timelineListeners.add(listener);
    return () => { this.timelineListeners.delete(listener); };
  };

  recordConnectionDiagnostic(connection: PlatformConnectionDiagnostic, generation: PlatformTransportGeneration): void {
    if (!platformGenerationMatches(generation, this.generation)) return;
    const safe = "stages" in connection ? { ...connection, code: safePlatformCode(connection.code) } : connection;
    const recent = this.timeline.filter(row => row.connection?.path === safe.path).slice(-1);
    this.publishTimeline([
      ...this.timeline.filter(row => row.connection?.path !== safe.path || recent.includes(row)),
      { path: safe.path, at: this.clock(), durationMs: safe.durationMs, connection: safe },
    ]);
  }

  private publishTimeline(rows: readonly PlatformRequestDiagnostic[]): void {
    this.timeline = rows;
    for (const listener of this.timelineListeners) {
      try { listener(); } catch { /* A diagnostics observer cannot interrupt account operations. */ }
    }
  }

  private readonly onRegistrationChanged?: () => void;
  private readonly isBotTailnetReady?: (registrationId: string) => boolean;
  private readonly transport: PlatformApiTransport;
  private readonly crypto: DeviceCrypto;
  private readonly store: KeyValueStore;
  private readonly origin: string;
  private readonly expectedPlatformId: string | null;
  private readonly clock: () => number;
  private readonly digest: (bytes: Uint8Array) => Promise<Uint8Array>;

  private generation: PlatformTransportGeneration;
  private loginEpoch = 0;
  private session: PlatformSessionRecord | null = null;
  private readonly sessionListeners = new Set<() => void>();
  private accountProfile: PlatformAccountProfile | null = null;
  private passwordChangeNotice: PasswordChangeNotice | null = null;
  readonly getPasswordChangeNotice = (): PasswordChangeNotice | null => this.passwordChangeNotice;
  private readonly profileListeners = new Set<() => void>();
  private rejectedLoginId: string | null = null;
  /** Avatars of this account and of shared-group members, kept in memory for the current login only. */
  private avatars = new Map<string, { view: PlatformAvatarView; fetchedAt: number }>();
  private readonly avatarReads = new Map<string, Promise<PlatformAccountResult<PlatformAvatarView>>>();
  private readonly avatarListeners = new Set<() => void>();
  private avatarLogin: string | null = null;

  private rejectLogin(record: PlatformSessionRecord): void {
    if (this.session !== record || this.rejectedLoginId === record.loginSessionId) return;
    this.rejectedLoginId = record.loginSessionId;
    this.bumpAll();
    this.fireInvalidation("expired");
    this.publishSession(null);
    // Refresh can be called from a logout already holding the lifecycle queue.
    // Queue durable retirement and leave any subsequently committed login intact.
    void this.withLifecycle(() => this.withSessionWrites(async () => {
      if (this.session === null) await this.retireLocal();
    }));
  }

  readonly subscribeSession = (listener: () => void): (() => void) => {
    this.sessionListeners.add(listener);
    return () => { this.sessionListeners.delete(listener); };
  };

  readonly subscribeAccountProfile = (listener: () => void): (() => void) => {
    this.profileListeners.add(listener);
    return () => { this.profileListeners.delete(listener); };
  };

  readonly getAccountProfile = (): PlatformAccountProfile | null =>
    this.getAuthorizedSession() === null ? null : this.accountProfile;

  readonly getAccountDisplayName = (): string => this.getAccountProfile()?.displayName ?? "平台账号";

  getPlatformOrigin(): string {
    return this.origin;
  }

  private publishProfile(profile: PlatformAccountProfile | null): void {
    const previous = this.accountProfile;
    if (previous?.accountId === profile?.accountId && previous?.username === profile?.username
      && previous?.displayName === profile?.displayName && previous?.accountRevision === profile?.accountRevision
      && previous?.role === profile?.role && previous?.status === profile?.status
      && previous?.createdAt === profile?.createdAt && previous?.updatedAt === profile?.updatedAt) return;
    this.accountProfile = profile;
    for (const listener of this.profileListeners) {
      try { listener(); } catch { /* A profile observer cannot interrupt account operations. */ }
    }
  }

  private publishSession(session: PlatformSessionRecord | null, profile: PlatformAccountProfile | null = null): void {
    this.session = session;
    if ((session?.loginSessionId ?? null) !== this.avatarLogin) {
      this.avatarLogin = session?.loginSessionId ?? null;
      this.avatarReads.clear();
      if (this.avatars.size) this.publishAvatars(new Map());
    }
    if (session !== null) this.passwordChangeNotice = null;
    this.publishProfile(profile);
    for (const listener of this.sessionListeners) listener();
  }

  private profileIsOlder(profile: PlatformAccountProfile): boolean {
    const current = this.accountProfile;
    return current?.accountId === profile.accountId && (current.accountRevision ?? 0) > (profile.accountRevision ?? 0);
  }

  /** Only an unexpired local login can mount the protected navigation tree. */
  readonly getAuthorizedSession = (): PlatformSessionRecord | null =>
    !this.futureSchemaBlocked && this.session && this.clock() < this.session.absoluteExpiresAt ? this.session : null;
  private scope: PlatformScope | null = null;
  private deviceId: string | null = null;
  private fingerprint: string | null = null;
  private trust: TrustState | null = null;
  /** Boot-scoped verified time anchor (IMMUTABLE within a boot — see sampleTrustedTime). */
  private timeAnchor: PlatformTimeAnchor | null = null;
  /** Highest trusted wall-clock value observed; also the persisted replay/rollback high-water. */
  private lastTrustedNow = 0;
  /**
   * Monotonic in-memory wall-clock floor for rolling samples. Separate from `lastTrustedNow` (the
   * persisted, verified high-water that must stay equal to `timeAnchor.trustedNow` for the protocol's
   * `advancePlatformTime` check). This floor only ever moves forward so repeated samples in one boot
   * stay trusted instead of diverging the anchor from the persisted high-water.
   */
  private timeNowFloor = 0;
  /** Challenge ids already consumed by an accepted signed time response (replay guard). */
  private consumedTimeChallenges: string[] = [];
  private readonly monotonic: () => number;
  private readonly onScopeRetired: ((scope: PlatformScope) => void | Promise<void>) | null;
  private readonly onLoginRetired: PlatformAccountClientOptions["onLoginRetired"];
  private readonly onInvalidated: ((event: PlatformInvalidation) => void) | null;

  /** A persisted time record written by a NEWER app schema: refuse trusted time rather than downgrade. */
  private timeFutureSchema = false;

  private pendingRefresh: PendingRefresh | null = null;
  private rotationInDoubt: string | null = null;
  private switchingAccess = false;
  private refreshInFlight: {
    readonly session: PlatformSessionRecord;
    readonly promise: Promise<PlatformAccountResult<PlatformSessionRecord>>;
  } | null = null;
  // Refresh performs HTTP outside the lifecycle queue because logout may refresh its access token.
  // Serialize its disk commit with login and retirement so a delayed write cannot revive old data.
  private sessionWriteTail: Promise<unknown> = Promise.resolve();
  private readonly installedVersion: PlatformAppVersionReport | null;
  private versionReport: {
    loginSessionId: string;
    generation: PlatformTransportGeneration;
    retryAt: number;
    inFlight: Promise<void> | null;
  } | null = null;
  private futureSchemaBlocked = false;
  /** Remember when an older Gateway does not implement POST /api/v1/business-connect. */
  private businessConnectUnsupported = false;
  /** Remember when an older Gateway does not implement GET /api/v1/app/bots within this login. */
  private botsUnsupported = false;
  /**
   * Serializes every account-lifecycle mutation (login / logout / switch / activate / acceptScope) so
   * two of them can never interleave their durable transitions. `refresh` is NOT queued here — it is
   * generation-fenced against a concurrent switch/logout instead (avoids the ensureAccess re-entrancy
   * that a plain mutex would deadlock on).
   */
  private lifecycleTail: Promise<unknown> = Promise.resolve();

  constructor(options: PlatformAccountClientOptions) {
    if (options.origin !== undefined && !platformOriginEquals(options.origin, options.transport.origin)) {
      throw new PlatformTransportError("origin-mismatch", "platform origin does not match the transport origin");
    }
    this.onRegistrationChanged = options.onRegistrationChanged;
    this.isBotTailnetReady = options.isBotTailnetReady;
    this.transport = options.transport;
    this.crypto = options.crypto;
    this.store = options.store;
    this.origin = options.transport.origin;
    this.expectedPlatformId = options.platformId !== undefined && options.platformId.length > 0 ? options.platformId : null;
    this.clock = options.now ?? (() => Date.now());
    this.digest = options.sha256 ?? sha256;
    this.installedVersion = parsePlatformAppVersionReport(options.installedVersion);
    const perf = (globalThis as { performance?: { now?: () => number } }).performance;
    this.monotonic =
      options.monotonic ??
      (perf && typeof perf.now === "function" ? () => Math.floor(perf.now!()) : () => this.clock());
    const bootId = options.bootId && options.bootId.length > 0 ? options.bootId : `boot-${this.clock()}-${Math.random().toString(36).slice(2)}`;
    this.generation = createPlatformGeneration(bootId, 0, 0);
    this.onScopeRetired = options.onScopeRetired ?? null;
    this.onLoginRetired = options.onLoginRetired;
    this.onInvalidated = options.onInvalidated ?? null;
    this.transport.setGeneration(this.generation);
  }

  /** Queues one account-lifecycle mutation behind any in-flight one (FIFO, never reentrant). */
  private withLifecycle<T>(task: () => Promise<T>): Promise<T> {
    const run = this.lifecycleTail.then(task, task);
    this.lifecycleTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private withSessionWrites<T>(task: () => Promise<T>): Promise<T> {
    const run = this.sessionWriteTail.then(task, task);
    this.sessionWriteTail = run.then(() => undefined, () => undefined);
    return run;
  }

  /** Fires the synchronous invalidation observer; an observer throw must never break fencing. */
  private fireInvalidation(reason: PlatformInvalidationReason, bindingOnly = false): void {
    if (this.timeline.length > 0) this.publishTimeline([]);
    if (this.onInvalidated === null) return;
    try {
      this.onInvalidated({ reason, ...(bindingOnly ? { bindingOnly: true } : {}), generation: this.generation, accountId: this.session?.accountId ?? null });
    } catch {
      // Observers are best-effort notification; fencing already happened before this call.
    }
  }

  // ----- generation fence -------------------------------------------------

  /** A dispatched refresh may have rotated the only usable credential. Let it commit before freezing. */
  prepareAccessSwitch(): Promise<boolean> {
    const loginId = this.session?.loginSessionId;
    return this.withLifecycle(async () => {
      await this.refreshInFlight?.promise;
      await this.sessionWriteTail;
      if (this.switchingAccess || this.refreshInFlight || this.session?.loginSessionId !== loginId
        || (this.session && this.rotationInDoubt === loginId)) return false;
      this.switchingAccess = true;
      try {
        if (await this.store.get(PLATFORM_RETIREMENT_STORAGE_KEY) === null) return true;
      } catch { /* An unreadable retirement marker must keep the old session in place. */ }
      this.switchingAccess = false;
      return false;
    });
  }

  currentGeneration(): PlatformTransportGeneration {
    return this.generation;
  }

  /** Fences the current connection (network switch / tailnet restart). Late successes are refused. */
  bumpConnection(): PlatformTransportGeneration {
    this.generation = {
      bootId: this.generation.bootId,
      connectionGeneration: this.generation.connectionGeneration + 1,
      taskGeneration: this.generation.taskGeneration,
    };
    this.transport.setGeneration(this.generation);
    return this.generation;
  }

  /** Fences the current task run (user switched task / closed the active session). */
  bumpTask(): PlatformTransportGeneration {
    this.generation = {
      bootId: this.generation.bootId,
      connectionGeneration: this.generation.connectionGeneration,
      taskGeneration: this.generation.taskGeneration + 1,
    };
    this.transport.setGeneration(this.generation);
    return this.generation;
  }

  private bumpAll(): void {
    this.loginEpoch++;
    this.generation = {
      bootId: this.generation.bootId,
      connectionGeneration: this.generation.connectionGeneration + 1,
      taskGeneration: this.generation.taskGeneration + 1,
    };
    this.transport.setGeneration(this.generation);
  }

  // ----- bootstrap --------------------------------------------------------

  /**
   * Loads the persisted single-account session + scope into memory and validates them against the
   * current install device key. A future-schema record is never reinterpreted (and never deleted).
   */
  init(inspected?: DeviceIdentity): Promise<PlatformAccountResult<void>> {
    return this.withLifecycle(() => this.withSessionWrites(() => this.initInner(inspected)));
  }

  private async initInner(inspected?: DeviceIdentity): Promise<PlatformAccountResult<void>> {
    try {
      if (this.transport.kind === "android" && !inspected) return fail("storage", false);
      const identity = inspected ? await this.crypto.getIdentity() : await this.crypto.ensureIdentity();
      if (!identity || (inspected && (identity.deviceId !== inspected.deviceId || identity.publicKeyB64url !== inspected.publicKeyB64url))) {
        return fail("storage", false);
      }
      // Android startup validates a single snapshot before any retirement callback or deletion.
      const snapshot = inspected ? await readAccountSnapshot(identity, this.store, this.origin, this.expectedPlatformId) : null;
      this.deviceId = identity.deviceId;
      this.fingerprint = await fingerprintOfPublicKey(identity.publicKeyB64url, this.digest);

      // Recover an interrupted retirement BEFORE hydrating anything. A durable pending marker means the
      // previous logout/switch did not finish; complete it (native retire + storage purge + session
      // delete) so no live credentials or business binding can revive. If the native retire still fails
      // we keep the marker and fail closed rather than report a false local retirement.
      const rawPending = snapshot ? snapshot[PLATFORM_RETIREMENT_STORAGE_KEY] ?? null : await this.store.get(PLATFORM_RETIREMENT_STORAGE_KEY);
      const marker = rawPending === null ? null : parseRetirementMarker(safeJson(rawPending));
      if (rawPending !== null) {
        if (marker === null || marker.reason === "logout" || marker.nextLoginSessionId !== null) await this.onLoginRetired?.();
        if (marker === null) {
          // Unparseable / legacy marker (older app shape): fail closed and force a full logout-style
          // retirement so no stale binding can revive, but keep the reported outcome honest.
          this.fireInvalidation("logout");
          await this.store.delete(platformLoginStorageKey(identity.deviceId));
          this.publishSession(null);
          this.scope = null;
          try {
            await this.store.delete(PLATFORM_RETIREMENT_STORAGE_KEY);
          } catch {
            return fail("storage", true);
          }
        } else {
          if (marker.scope !== null) {
            const retired = await this.runRetirement(marker.scope);
            if (!retired.ok) return retired;
          }
          // A logout marker deletes the login record; a switch marker leaves the (new or still-old)
          // login so recovery never logs out the freshly committed account.
          if (marker.reason === "logout") {
            await this.store.delete(platformLoginStorageKey(identity.deviceId));
          }
          try {
            await this.store.delete(PLATFORM_RETIREMENT_STORAGE_KEY);
          } catch {
            return fail("storage", true);
          }
        }
      }

      const loginKey = platformLoginStorageKey(identity.deviceId);
      const rawSession = snapshot ? (marker?.reason === "logout" ? null : snapshot[loginKey] ?? null) : await this.store.get(loginKey);
      let retiredOnExpiry = false;
      if (rawSession !== null) {
        const parsed = parsePlatformSessionRecord(safeJson(rawSession));
        if (parsed.ok) {
          if (parsed.record.platformOrigin !== this.origin || parsed.record.platformId !== this.expectedPlatformId) {
            await this.store.delete(platformLoginStorageKey(identity.deviceId));
            this.fireInvalidation("switch");
          } else if (parsed.record.deviceId === identity.deviceId && parsed.record.deviceKeyFingerprint === this.fingerprint) {
            if (parsed.record.absoluteExpiresAt <= this.clock()) {
              // An interruption must not leave an orphaned scope with neither a login nor a retirement marker.
              if (snapshot) {
                const raw = marker?.scope ? undefined : snapshot[PLATFORM_SCOPE_RECORD_KEY];
                const saved = raw === undefined ? null : parsePlatformScope(safeJson(raw));
                if (saved && !saved.ok) return fail("storage", false);
                const scope = saved?.scope ?? null;
                const staged = await this.stageRetirement(scope, "logout");
                if (!staged.ok) return staged;
                const retired = await this.retireLocal({ scope });
                if (!retired.ok) return retired;
                retiredOnExpiry = true;
              } else await this.store.delete(loginKey);
              this.fireInvalidation("expired");
            } else {
              const profile = await this.loadAccountProfile(parsed.record);
              this.publishSession(parsed.record, profile);
            }
          } else {
            // Belongs to a different device key (reinstall/forget): never trust it, retire it.
            await this.store.delete(platformLoginStorageKey(identity.deviceId));
            this.fireInvalidation("key-loss");
          }
        } else if (parsed.reason === "future-schema") {
          this.futureSchemaBlocked = true;
        } else {
          await this.store.delete(platformLoginStorageKey(identity.deviceId));
        }
      }

      if (this.session === null && !this.futureSchemaBlocked && !retiredOnExpiry) await this.storeAccountProfile(identity.deviceId, null);

      const rawScope = snapshot ? (marker?.scope || retiredOnExpiry ? null : snapshot[PLATFORM_SCOPE_RECORD_KEY] ?? null) : await this.store.get(PLATFORM_SCOPE_RECORD_KEY);
      if (rawScope !== null) {
        const stored = safeJson(rawScope);
        const parsed = parsePlatformScope(stored);
        if (parsed.ok) {
          // Only hydrate a business scope that matches a still-live session for THIS account. Without a
          // live session we retire the stale scope now with unified native retirement + purge (never
          // leave a stale active binding after an expired/key-lost offline session).
          if (this.session !== null && parsed.scope.accountId === this.session.accountId
            && this.matchesStoredAuthority(stored)) {
            this.scope = parsed.scope;
          } else {
            const retired = await this.retireScopedState(parsed.scope, "logout");
            if (!retired.ok) return retired;
          }
        } else if (parsed.reason !== "future-schema") {
          await this.store.delete(PLATFORM_SCOPE_RECORD_KEY);
        } else {
          this.futureSchemaBlocked = true;
        }
      }

      const rawTrust = snapshot ? snapshot[PLATFORM_TRUST_STORAGE_KEY] ?? null : await this.store.get(PLATFORM_TRUST_STORAGE_KEY);
      const storedTrust = rawTrust === null ? null : safeJson(rawTrust);
      if (this.matchesStoredAuthority(storedTrust) && "trust" in storedTrust) {
        // Legacy single-key trust (schema 1) does not parse and is simply re-bootstrapped.
        this.trust = parseTrustState(storedTrust.trust);
      }
      // A replaced platform authority ships a new issuer id, but the durable store is keyed per
      // install rather than per authority: anchors (and the signed-time high-water) of the PREVIOUS
      // authority must never be adopted for this one. They cannot verify its signatures, and their
      // clock high-water could permanently reject a new authority whose clock is lower. Discard them
      // and let the next syncTime bootstrap fresh anchors through TOFU (which still verifies the
      // keyset signature and pins the configured platform id).
      const foreignTrust = (rawTrust !== null && !this.matchesStoredAuthority(storedTrust)) || this.trustBelongsToOtherPlatform();
      if (foreignTrust) await this.discardForeignTrust();

      const rawTime = snapshot ? snapshot[PLATFORM_TIME_STORAGE_KEY] ?? null : await this.store.get(PLATFORM_TIME_STORAGE_KEY);
      const storedTime = rawTime === null ? null : safeJson(rawTime);
      if (!foreignTrust && this.matchesStoredAuthority(storedTime)) this.restoreTimeState(storedTime);

      this.transport.setGeneration(this.generation);
      void this.reportInstalledVersion();
      return ok(undefined);
    } catch {
      return fail("storage", true);
    }
  }

  // ----- accessors --------------------------------------------------------

  getSession(): PlatformSessionRecord | null {
    return this.session;
  }

  getScope(): PlatformScope | null {
    return this.scope;
  }

  getDeviceId(): string | null {
    return this.deviceId;
  }

  getDeviceKeyFingerprint(): string | null {
    return this.fingerprint;
  }

  isFutureSchemaBlocked(): boolean {
    return this.futureSchemaBlocked;
  }

  isBotsUnsupported(): boolean {
    return this.botsUnsupported;
  }

  /** Current trust anchors (root + keyset + seen keys), or null before first bootstrap. */
  getTrust(): TrustState | null {
    return this.trust;
  }

  /** Keyset to verify signed objects against: the document plus every kid this install saw revoked. */
  getEffectiveKeyset(): TrustKeyset | null {
    return this.trust === null ? null : trustEffectiveKeyset(this.trust);
  }

  /** The platform authority issuer recovered from the verified keyset, or null before bootstrap. */
  getTrustIssuer(): string | null {
    return this.trust?.keyset.issuer ?? null;
  }

  /**
   * A trustworthy wall-clock sample for handshake/socket expiry checks. `trusted:true` is returned
   * ONLY when it derives from a previously Ed25519-verified `POST /trust/time` anchor advanced within
   * this boot (protocol `advancePlatformTime`). Before the first successful `syncTime()` (or after a
   * reboot/anchor failure) it returns `trusted:false` rather than pretending structural time is real.
   */
  sampleTrustedTime(): PlatformTime {
    if (this.timeAnchor !== null) {
      // advancePlatformTime requires timeAnchor.trustedNow === persistedLastTrustedNow, so the verified
      // anchor MUST stay immutable: advancing it in place would break every subsequent sample once the
      // monotonic clock moves. Rolling forward uses the separate in-memory floor instead.
      const advanced = advancePlatformTime(this.timeAnchor, this.clockSample(), this.lastTrustedNow);
      if (advanced.ok) {
        const now = Math.max(advanced.value.time.now, this.timeNowFloor);
        this.timeNowFloor = now;
        return { now, lastTrustedNow: this.lastTrustedNow, trusted: true };
      }
    }
    return { now: this.clock(), lastTrustedNow: this.lastTrustedNow, trusted: false };
  }

  private clockSample(): PlatformClockSample {
    return { bootId: this.generation.bootId, monotonicMs: this.monotonic(), wallClockMs: this.clock() };
  }

  private restoreTimeState(value: unknown): void {
    if (value === null || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    if (record.schemaVersion !== 1) {
      // A newer time-state schema (or unknown version): never partially trust it. Refuse served time
      // this boot rather than downgrade the persisted high-water to whatever fields happen to parse.
      if (typeof record.schemaVersion === "number" && record.schemaVersion > 1) this.timeFutureSchema = true;
      return;
    }
    const last = record.lastTrustedNow;
    const consumed = record.consumedChallengeIds;
    // All-or-nothing restore: a partially-corrupt record must not silently lower the high-water / drop
    // consumed challenges (both are anti-replay/replay fences), so reject the whole record instead.
    if (typeof last !== "number" || !Number.isSafeInteger(last) || last < 0) return;
    if (!Array.isArray(consumed) || !consumed.every((x): x is string => typeof x === "string")) return;
    this.lastTrustedNow = last;
    this.consumedTimeChallenges = [...consumed];
  }

  private matchesStoredAuthority(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && "platformOrigin" in value && "platformId" in value
      && value.platformOrigin === this.origin && value.platformId === this.expectedPlatformId;
  }

  private async persistTimeState(): Promise<void> {
    const record = { schemaVersion: 1, platformOrigin: this.origin, platformId: this.expectedPlatformId, lastTrustedNow: this.lastTrustedNow, consumedChallengeIds: this.consumedTimeChallenges };
    await this.store.set(PLATFORM_TIME_STORAGE_KEY, platformCanonicalJson(record));
  }

  /** Persists the (possibly high-water-advanced) trust state. Returns a storage failure, if any. */
  private async persistTrust(next: TrustState): Promise<PlatformAccountResult<void>> {
    try {
      await this.store.set(PLATFORM_TRUST_STORAGE_KEY, platformCanonicalJson({ platformOrigin: this.origin, platformId: this.expectedPlatformId, trust: next }));
      return ok(undefined);
    } catch {
      return fail("storage", true);
    }
  }

  /**
   * True when the loaded trust anchors belong to a DIFFERENT platform authority than the one this
   * install is configured for (a rebuilt / replaced platform instance). Trust is bound to one issuer
   * id: another authority's keyset can never verify this authority's signed objects.
   */
  private trustBelongsToOtherPlatform(): boolean {
    return this.trust !== null && this.expectedPlatformId !== null && this.trust.keyset.issuer !== this.expectedPlatformId;
  }

  /**
   * Drops trust anchors + signed-time state left behind by a replaced platform authority. Deletion is
   * best effort: the in-memory state is already reset and the next bootstrap re-persists verified
   * anchors; a failed delete only makes a later boot repeat this check instead of trusting foreign
   * anchors.
   */
  private async discardForeignTrust(): Promise<void> {
    this.trust = null;
    this.timeAnchor = null;
    this.lastTrustedNow = 0;
    this.timeNowFloor = 0;
    this.consumedTimeChallenges = [];
    this.timeFutureSchema = false;
    try {
      await this.store.delete(PLATFORM_TRUST_STORAGE_KEY);
    } catch {
      // Best effort; the in-memory reset above already prevents using the foreign anchors.
    }
    try {
      await this.store.delete(PLATFORM_TIME_STORAGE_KEY);
    } catch {
      // Best effort; the reset state cannot be resurrected within this boot.
    }
  }

  private static trustFailure(error: string): PlatformAccountFailure {
    if (error === "trust/key-conflict") return fail("conflict", false, { code: error });
    return fail("invalid-response", false, { code: error });
  }

  // ----- trust bootstrap / signed time -----------------------------------

  /**
   * Bootstraps / refreshes the platform trust anchors from GET /api/v1/trust/keys (no Cookie/Bearer).
   *
   * The body is a root-signed trust bundle, verified with the shared protocol state machine:
   *  - First contact (TOFU over the hostname-verified single origin, configured platform id): the
   *    genesis root is pinned and the keyset must verify under it.
   *  - Later: the bundle must verify under the pinned root (or a root rotation chain from it). No
   *    trusted clock is needed, so an install that was offline past its document expiry recovers.
   * Older documents are a no-op; only a root-signed key rewrite / chain fork is a conflict.
   * The durable record is written BEFORE the anchors are adopted in memory.
   */
  async bootstrapTrustKeys(input: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<PlatformAccountResult<TrustState>> {
    const res = await this.send({
      path: PLATFORM_TRUST_KEYS_PATH,
      method: "GET",
      generation: this.generation,
      signal: input.signal,
      timeoutMs: input.timeoutMs,
    });
    if (!res.ok) return res;
    if (res.value.status !== 200) return statusFailure(res.value.status, res.value.body);

    const body = safeJson(res.value.body);
    if (body === null || typeof body !== "object") return fail("invalid-response", false);
    const issuer = (body as { keyset?: { issuer?: unknown } }).keyset?.issuer;
    if (typeof issuer !== "string") return fail("invalid-response", false);
    // Pin the configured platform authority id before any trust decision.
    if (this.expectedPlatformId !== null && issuer !== this.expectedPlatformId) {
      return fail("invalid-response", false, { code: "platform-id-mismatch" });
    }
    const applied = this.trust === null
      ? bootstrapTrust(body, { issuer: this.expectedPlatformId ?? issuer, verify: platformEd25519Verify })
      : applyTrustBundle(this.trust, body, { verify: platformEd25519Verify });
    if (!applied.ok) return PlatformAccountClient.trustFailure(applied.error);
    if (!applied.changed && this.trust !== null) return ok(this.trust);
    const persisted = await this.persistTrust(applied.value);
    if (!persisted.ok) return persisted;
    this.trust = applied.value;
    return ok(applied.value);
  }

  /** Reuse a verified same-boot anchor for business connections, or obtain a new signed sample. */
  ensureBusinessTime(input: { signal?: AbortSignal } = {}): Promise<PlatformAccountResult<"reused" | "synced">> {
    return this.withLifecycle(async () => {
      if (input.signal?.aborted) return fail("cancelled", true);
      if (this.timeFutureSchema) return fail("invalid-response", false, { code: "time-future-schema" });
      const time = this.sampleTrustedTime();
      let keyset = this.trust?.keyset;
      // Pick up rotations and revocations regularly; the document is re-signed hourly.
      if (keyset && checkPlatformTime(time).ok && time.now - keyset.issuedAt >= APP_TRUST_REFRESH_MS) {
        const refreshed = await this.bootstrapTrustKeys(input);
        if (!refreshed.ok) return refreshed;
        if (input.signal?.aborted) return fail("cancelled", true);
        keyset = refreshed.value.keyset;
      }
      if (keyset && checkPlatformWindow(keyset.issuedAt, keyset.expiresAt, this.sampleTrustedTime()).ok) return ok("reused");
      const synced = await this.syncTime(input);
      if (!synced.ok) return synced;
      const sampled = this.sampleTrustedTime();
      keyset = this.trust?.keyset;
      if (!keyset || !checkPlatformWindow(keyset.issuedAt, keyset.expiresAt, sampled).ok) {
        return fail("time-untrusted", true, { code: "auth/time-untrusted" });
      }
      return ok("synced");
    });
  }

  /**
   * Recovers a VERIFIED signed server-time anchor from POST /api/v1/trust/time (no Cookie/Bearer).
   * Uses the shared `verifyPlatformTimeResponse`: the echoed request must equal what we sent, the
   * response must be signed by a `platform-time` key in the trusted keyset, and the round trip must be
   * a bounded same-boot monotonic interval. `trusted:true` is returned only on full success.
   */
  async syncTime(input: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<PlatformAccountResult<PlatformTimeSync>> {
    if (this.timeFutureSchema) return fail("invalid-response", false, { code: "time-future-schema" });
    let trustState = this.trust;
    // Without a trusted clock the local document's age is unknown: refresh it first (no time needed),
    // so a time response signed by a newly rotated leaf key verifies.
    if (trustState === null || this.clock() - trustState.keyset.issuedAt >= APP_TRUST_REFRESH_MS) {
      const boot = await this.bootstrapTrustKeys(input);
      if (!boot.ok) return boot;
      trustState = boot.value;
    }
    const challengeId = "ch_" + b64urlEncode(await this.crypto.randomBytes(16));
    const nonce = b64urlEncode(await this.crypto.randomBytes(32));
    const request: PlatformTimeRequest = {
      schemaVersion: 1,
      challengeId,
      nonce,
      origin: this.origin,
      audience: { kind: "platform", platformId: trustState.keyset.issuer },
    };
    if (parsePlatformTimeRequest(request) === null) {
      // e.g. a non-*.ts.net transport origin (test harness / misconfiguration): fail closed.
      return fail("invalid-response", false, { code: "platform-time-origin" });
    }
    const started = this.clockSample();
    const res = await this.send({
      path: PLATFORM_TRUST_TIME_PATH,
      method: "POST",
      body: platformCanonicalJson(request),
      generation: this.generation,
      signal: input.signal,
      timeoutMs: input.timeoutMs,
    });
    const received = this.clockSample();
    if (!res.ok) return res;
    if (res.value.status !== 200) return statusFailure(res.value.status, res.value.body);

    const signed = parsePlatformSigned(safeJson(res.value.body));
    if (signed === null || signed.purpose !== "platform-time") return fail("invalid-response", false);
    const verified = verifyPlatformTimeResponse(signed, {
      keyset: trustEffectiveKeyset(trustState),
      issuer: trustState.keyset.issuer,
      expected: request,
      consumedChallengeIds: this.consumedTimeChallenges,
      transport: { authenticatedHttps: true, origin: this.origin, redirected: false },
      started,
      received,
      lastTrustedNow: this.lastTrustedNow,
      verify: platformEd25519Verify,
    });
    if (!verified.ok) return fail("invalid-response", false, { code: verified.error });

    const payload = parsePlatformTimeResponse(signed.payload);
    if (payload === null) return fail("invalid-response", false);
    // Durable high-water FIRST, then adopt in memory. A failed persist must NEVER publish a trusted
    // anchor (C-06): roll back the in-memory high-water/consumed set and fail closed.
    const priorLast = this.lastTrustedNow;
    const priorConsumed = this.consumedTimeChallenges;
    this.lastTrustedNow = verified.value.time.lastTrustedNow;
    this.consumedTimeChallenges = [...priorConsumed, verified.value.consumeChallengeId];
    const persistedTrust = await this.persistTrust(trustState);
    if (!persistedTrust.ok) {
      this.lastTrustedNow = priorLast;
      this.consumedTimeChallenges = priorConsumed;
      return persistedTrust;
    }
    try {
      await this.persistTimeState();
    } catch {
      this.lastTrustedNow = priorLast;
      this.consumedTimeChallenges = priorConsumed;
      return fail("storage", true);
    }
    this.trust = trustState;
    this.timeAnchor = verified.value.anchor;
    this.timeNowFloor = verified.value.time.now;
    return ok({ serverTime: verified.value.time.now, issuedAt: payload.issuedAt, expiresAt: payload.expiresAt, trusted: true });
  }

  // ----- login / refresh / logout ----------------------------------------

  /** Android creates its key only on first selection. Never replace one lost after startup. */
  private async loginIdentity(): Promise<DeviceIdentity | null> {
    try {
      if (this.transport.kind !== "android") return await this.crypto.ensureIdentity();
      const identity = await this.crypto.getIdentity();
      return identity && identity.deviceId === this.deviceId &&
        await fingerprintOfPublicKey(identity.publicKeyB64url, this.digest) === this.fingerprint ? identity : null;
    } catch {
      return null;
    }
  }

  login(input: { username: string; password: string; signal?: AbortSignal; timeoutMs?: number }): Promise<PlatformAccountResult<PlatformSessionRecord>> {
    return this.withLifecycle(() => this.loginInner(input));
  }

  private async loginInner(input: { username: string; password: string; signal?: AbortSignal; timeoutMs?: number }): Promise<PlatformAccountResult<PlatformSessionRecord>> {
    if (this.switchingAccess) return fail("stale-generation", false);
    if (this.futureSchemaBlocked || this.passwordChangeNotice === "local-retirement-pending") return fail("storage", false);
    const identity = await this.loginIdentity();
    if (!identity) return fail("storage", true);
    this.deviceId = identity.deviceId;
    const fingerprint = await fingerprintOfPublicKey(identity.publicKeyB64url, this.digest);
    this.fingerprint = fingerprint;

    const res = await this.proven({
      path: PLATFORM_LOGIN_PATH,
      method: "POST",
      body: { clientType: "app", username: input.username, password: input.password },
      identity: { deviceId: identity.deviceId, publicKey: identity.publicKeyB64url, hostId: null, registrationId: null },
      signal: input.signal,
      timeoutMs: input.timeoutMs,
    });
    if (!res.ok) return res;
    if (res.value.status !== 200) return statusFailure(res.value.status, res.value.body);

    const parsed = parsePlatformLoginResult(safeJson(res.value.body));
    if (parsed === null) return fail("invalid-response", false);
    if (parsed.deviceKeyFingerprint !== fingerprint) return fail("invalid-response", false);

    const record = createPlatformSessionRecord({
      platformOrigin: this.origin,
      platformId: this.expectedPlatformId,
      deviceId: identity.deviceId,
      accountId: parsed.accountId,
      loginSessionId: parsed.loginSessionId,
      deviceKeyFingerprint: parsed.deviceKeyFingerprint,
      accessToken: parsed.accessToken,
      refreshToken: parsed.refreshToken,
      rotation: parsed.rotation,
      accessExpiresAt: parsed.accessExpiresAt,
      absoluteExpiresAt: parsed.absoluteExpiresAt,
    });

    return this.withSessionWrites(() => this.commitLogin(record, parsed.profile));
  }

  private async commitLogin(record: PlatformSessionRecord, profile: PlatformAccountProfile | null): Promise<PlatformAccountResult<PlatformSessionRecord>> {
    // Account switch: retire the previous account's scoped state and commit the new session as ONE
    // durable transition. Order: write a typed "switch" marker (old scope + new identities) BEFORE any
    // delete, retire old partitions, persist the new session, THEN clear the marker. A failure at any
    // step leaves the marker so the next boot resumes retirement and never rehydrates the old account.
    const oldScope = await this.readPersistedScope();
    const switching = this.session !== null || oldScope !== null;
    if (switching) {
      this.bumpAll();
      this.fireInvalidation("switch");
      const staged = await this.stageRetirement(oldScope, "switch", record.accountId, record.loginSessionId);
      if (!staged.ok) return staged;
      try { await this.onLoginRetired?.(); } catch { return fail("storage", true); }
      if (oldScope !== null) {
        const retired = await this.runRetirement(oldScope);
        if (!retired.ok) return retired;
      }
    }

    const written = await this.persistSession(record);
    if (!written.ok) return written;

    this.pendingRefresh = null;
    this.businessConnectUnsupported = false;
    this.botsUnsupported = false;
    if (switching) {
      // Switch complete: clear the marker. A failure here is recoverable — recovery re-runs an
      // idempotent retirement and keeps the just-persisted login, so it is safe to surface.
      try {
        await this.store.delete(PLATFORM_RETIREMENT_STORAGE_KEY);
      } catch {
        return fail("storage", true);
      }
    }
    await this.storeAccountProfile(record.deviceId, profile === null ? null : createPlatformAccountProfileRecord(record, profile));
    this.publishSession(record, profile);
    this.onRegistrationChanged?.();
    void this.reportInstalledVersion();
    return ok(record);
  }

  /** Refreshes the access token. Concurrent callers for the same session share one refresh. */
  refresh(): Promise<PlatformAccountResult<PlatformSessionRecord>> {
    if (this.switchingAccess) return Promise.resolve(fail("stale-generation", false));
    const current = this.session;
    if (current === null) return Promise.resolve(fail("not-logged-in", false));
    if (this.refreshInFlight?.session === current) return this.refreshInFlight.promise;
    const promise = this.doRefresh(current);
    this.refreshInFlight = { session: current, promise };
    const clear = () => {
      if (this.refreshInFlight?.promise === promise) this.refreshInFlight = null;
    };
    void promise.then(clear, clear);
    return promise;
  }

  private async doRefresh(current: PlatformSessionRecord): Promise<PlatformAccountResult<PlatformSessionRecord>> {
    const generation = this.generation;
    const loginEpoch = this.loginEpoch;
    const currentLogin = () => this.loginEpoch === loginEpoch && this.getAuthorizedSession() === current;
    const currentRequest = () => currentLogin() && platformGenerationMatches(generation, this.generation);
    const now = this.clock();
    if (now >= current.absoluteExpiresAt) {
      // Login absolute lifetime reached: must reauthenticate; a refresh may never extend it.
      this.pendingRefresh = null;
      this.businessConnectUnsupported = false;
      this.botsUnsupported = false;
      return fail("unauthorized", false);
    }

    let pending = this.pendingRefresh;
    if (pending === null || now >= pending.deadline || pending.token !== current.refreshToken) {
      const requestId = await this.makeRequestId();
      if (!currentRequest()) return fail("stale-generation", true);
      pending = { requestId, deadline: now + PLATFORM_REFRESH_WINDOW_MS, token: current.refreshToken };
      this.pendingRefresh = pending;
    }

    const res = await this.proven({
      path: PLATFORM_REFRESH_PATH,
      method: "POST",
      body: { requestId: pending.requestId },
      identity: { deviceId: this.deviceId ?? current.deviceId, publicKey: null, hostId: null, registrationId: null },
      credential: { scheme: "bearer", token: current.refreshToken },
      beforeDispatch: async () => {
        if (!currentRequest() || this.switchingAccess) return fail("stale-generation", false);
        this.rotationInDoubt = current.loginSessionId;
        return ok(undefined);
      },
    });
    if (!currentRequest()) return fail("stale-generation", true);
    if (!res.ok) {
      if (res.status === 401) this.rejectLogin(current);
      return res;
    }
    if (res.value.status !== 200) {
      if (res.value.status === 401) this.rejectLogin(current);
      if (res.value.status === 401 || res.value.status === 409) this.pendingRefresh = null;
      return statusFailure(res.value.status, res.value.body);
    }

    const parsed = parsePlatformLoginResult(safeJson(res.value.body));
    if (parsed === null) return fail("invalid-response", false);
    if (parsed.accountId !== current.accountId) return fail("invalid-response", false);
    if (parsed.loginSessionId !== current.loginSessionId) return fail("invalid-response", false);
    if (parsed.deviceKeyFingerprint !== current.deviceKeyFingerprint) return fail("invalid-response", false);
    if (parsed.rotation <= current.rotation) return fail("invalid-response", false);
    // A refresh MUST NOT extend the login absolute expiry.
    if (parsed.absoluteExpiresAt !== current.absoluteExpiresAt) return fail("invalid-response", false);
    const next = createPlatformSessionRecord({
      platformOrigin: current.platformOrigin,
      platformId: current.platformId,
      deviceId: current.deviceId,
      accountId: current.accountId,
      loginSessionId: current.loginSessionId,
      deviceKeyFingerprint: current.deviceKeyFingerprint,
      accessToken: parsed.accessToken,
      refreshToken: parsed.refreshToken,
      rotation: parsed.rotation,
      accessExpiresAt: parsed.accessExpiresAt,
      absoluteExpiresAt: current.absoluteExpiresAt,
    });

    return this.withSessionWrites(async () => {
      if (!currentRequest()) return fail("stale-generation", true);
      const written = await this.persistSession(next);
      // Keep the same requestId after a storage failure so the server reply can be recovered.
      if (!written.ok) return written;
      if (!currentLogin()) return fail("stale-generation", true);
      const profile = parsed.profile !== null && !this.profileIsOlder(parsed.profile) ? parsed.profile : null;
      if (profile !== null) {
        await this.storeAccountProfile(next.deviceId, createPlatformAccountProfileRecord(next, profile));
      }
      if (!currentLogin()) return fail("stale-generation", true);
      const requestStillCurrent = currentRequest();
      this.rotationInDoubt = null;
      this.pendingRefresh = null;
    this.businessConnectUnsupported = false;
      // A completed credential rotation and profile belong to the active login across task changes.
      this.publishSession(next, profile ?? this.accountProfile);
      return requestStillCurrent ? ok(next) : fail("stale-generation", true);
    });
  }

  /** Ensures a non-expired access token, refreshing transparently when needed. */
  async ensureAccess(): Promise<PlatformAccountResult<PlatformSessionRecord>> {
    const access = await this.access();
    if (access.ok) void this.reportInstalledVersion();
    return access;
  }

  private async access(): Promise<PlatformAccountResult<PlatformSessionRecord>> {
    const current = this.session;
    if (current === null) return fail("not-logged-in", false);
    if (this.clock() < current.accessExpiresAt) return ok(current);
    return this.refresh();
  }

  /** Best effort after restored/login/registered or active use. Only uses an existing access token. */
  private reportInstalledVersion(): Promise<void> {
    const current = this.session;
    const now = this.clock();
    if (this.futureSchemaBlocked || !this.installedVersion || !current || now >= current.accessExpiresAt || now >= current.absoluteExpiresAt) {
      return Promise.resolve();
    }
    const prior = this.versionReport;
    if (prior && prior.loginSessionId === current.loginSessionId && platformGenerationMatches(prior.generation, this.generation)) {
      if (prior.inFlight) return prior.inFlight;
      if (now < prior.retryAt) return Promise.resolve();
    }
    const attempt: NonNullable<PlatformAccountClient["versionReport"]> = {
      loginSessionId: current.loginSessionId, generation: this.generation, retryAt: now + 60_000, inFlight: null,
    };
    this.versionReport = attempt;
    attempt.inFlight = this.proven({
      path: PLATFORM_APP_VERSION_REPORT_PATH,
      method: "POST",
      body: this.installedVersion,
      identity: { deviceId: current.deviceId, publicKey: null, hostId: null, registrationId: null },
      credential: { scheme: "bearer", token: current.accessToken },
      timeoutMs: 5_000,
    }).then(result => {
      if (result.ok && result.value.status === 200) attempt.retryAt = this.clock() + 60 * 60_000;
    }).catch(() => undefined).finally(() => { attempt.inFlight = null; });
    return attempt.inFlight;
  }

  /**
   * Logs out. Fences in-flight work first, then durably retires local state. Only a confirmed 200
   * from the gateway sets `serverRevoked:true`; a storage failure aborts with a recoverable error
   * and never clears memory as if logout succeeded.
   */
  logout(options: { offline?: boolean; signal?: AbortSignal; timeoutMs?: number; expectedLoginSessionId?: string } = {}): Promise<PlatformAccountResult<PlatformLogoutOutcome>> {
    return this.withLifecycle(() => {
      if (options.expectedLoginSessionId !== undefined && this.getAuthorizedSession()?.loginSessionId !== options.expectedLoginSessionId) {
        return Promise.resolve(fail("stale-generation", false));
      }
      return this.logoutInner(options);
    });
  }

  private async logoutInner(options: { offline?: boolean; signal?: AbortSignal; timeoutMs?: number }): Promise<PlatformAccountResult<PlatformLogoutOutcome>> {
    if (this.switchingAccess) return fail("stale-generation", false);
    const current = this.session;
    this.bumpAll();
    // Synchronous invalidation first: the business layer fences its connections/bindings before we
    // attempt any network or durable step. Durable per-partition retirement happens in retireLocal.
    this.fireInvalidation("logout");

    let serverRevoked = false;
    if (current !== null && options.offline !== true) {
      const access = await this.access();
      if (access.ok) {
        const res = await this.proven({
          path: PLATFORM_LOGOUT_PATH,
          method: "POST",
          body: { clientType: "app" },
          identity: { deviceId: this.deviceId ?? current.deviceId, publicKey: null, hostId: null, registrationId: null },
          credential: { scheme: "bearer", token: access.value.accessToken },
          signal: options.signal,
          timeoutMs: options.timeoutMs,
        });
        if (res.ok && res.value.status === 200) serverRevoked = true;
        // Any failure stays unconfirmed: the caller must NOT display this as center-revoked.
      }
    }

    const retired = await this.withSessionWrites(() => this.retireLocal());
    if (!retired.ok) return retired;
    return ok({ serverRevoked, localRetired: true });
  }

  // ----- own account profile ---------------------------------------------

  getProfile(options: ProfileRequestOptions = {}): Promise<PlatformAccountResult<PlatformAccountProfile>> {
    return this.requestProfile(PLATFORM_APP_PROFILE_PATH, undefined, options);
  }

  updateDisplayName(displayName: string, options: ProfileRequestOptions = {}): Promise<PlatformAccountResult<PlatformAccountProfile>> {
    const body = parsePlatformProfileNameRequest({ displayName });
    return body === null ? Promise.resolve(fail("invalid-input", false))
      : this.requestProfile(PLATFORM_APP_PROFILE_NAME_PATH, body, options);
  }

  private async requestProfile(path: string, body: { displayName: string } | undefined,
    options: ProfileRequestOptions): Promise<PlatformAccountResult<PlatformAccountProfile>> {
    const session = this.getAuthorizedSession();
    if (!session) return fail("not-logged-in", false);
    const generation = this.generation;
    const loginEpoch = this.loginEpoch;
    const current = () => this.loginEpoch === loginEpoch && this.getAuthorizedSession()?.loginSessionId === session.loginSessionId
      && platformGenerationMatches(generation, this.generation);
    if (options.expectedLoginSessionId !== undefined && options.expectedLoginSessionId !== session.loginSessionId) {
      return fail("stale-generation", false);
    }
    const access = await this.access();
    if (!access.ok) return access;
    if (!current()) return fail("stale-generation", true);
    const res = await this.proven({
      path, method: body === undefined ? "GET" : "POST", body,
      identity: { deviceId: session.deviceId, publicKey: null, hostId: null, registrationId: null },
      credential: { scheme: "bearer", token: access.value.accessToken },
      signal: options.signal, timeoutMs: options.timeoutMs, expectedProfileLogin: session.loginSessionId,
    });
    if (!res.ok) return res;
    if (!current()) return fail("stale-generation", true);
    const profile = parsePlatformProfile(safeJson(res.value.body));
    if (res.value.status !== 200 || profile?.accountId !== session.accountId || profile.status !== "active"
      || (body !== undefined && profile.displayName !== body.displayName)) return fail("invalid-response", false);
    return this.withSessionWrites(async () => {
      if (!current()) return fail("stale-generation", true);
      if (this.profileIsOlder(profile)) return ok(this.accountProfile!);
      await this.storeAccountProfile(session.deviceId, createPlatformAccountProfileRecord(session, profile));
      if (!current()) return fail("stale-generation", true);
      this.publishProfile(profile);
      return ok(profile);
    });
  }

  // ----- account avatars ---------------------------------------------------

  readonly subscribeAvatars = (listener: () => void): (() => void) => {
    this.avatarListeners.add(listener);
    return () => { this.avatarListeners.delete(listener); };
  };

  /** Returns the cached avatar view; `undefined` means it has not been read for this login yet. */
  readonly getAccountAvatar = (accountId: string): PlatformAvatarView | undefined =>
    this.getAuthorizedSession() === null ? undefined : this.avatars.get(accountId)?.view;

  private publishAvatars(next: Map<string, { view: PlatformAvatarView; fetchedAt: number }>): void {
    this.avatars = next;
    for (const listener of this.avatarListeners) {
      try { listener(); } catch { /* An avatar observer cannot interrupt account operations. */ }
    }
  }

  private storeAvatar(view: PlatformAvatarView): void {
    const next = new Map(this.avatars);
    next.set(view.accountId, { view, fetchedAt: this.clock() });
    this.publishAvatars(next);
  }

  /**
   * Reads an avatar once per `maxAgeMs`. Other accounts are only readable while both accounts share an active
   * group; a `resource/not-found` answer is cached as "no avatar" so the chat falls back to the name initial.
   */
  ensureAccountAvatar(accountId: string, maxAgeMs = 5 * 60_000): Promise<PlatformAccountResult<PlatformAvatarView>> {
    const cached = this.avatars.get(accountId);
    if (cached && this.clock() - cached.fetchedAt < maxAgeMs) return Promise.resolve(ok(cached.view));
    const running = this.avatarReads.get(accountId);
    if (running) return running;
    const read = this.requestAvatar(PLATFORM_APP_ACCOUNT_AVATAR_PATH, { accountId }, accountId, {}).then(result => {
      if (this.avatarReads.get(accountId) === read) this.avatarReads.delete(accountId);
      if (!result.ok && result.status === 404 && this.getAuthorizedSession()?.loginSessionId === this.avatarLogin) {
        this.storeAvatar({ schemaVersion: 1, accountId, avatar: null, updatedAt: null });
      }
      return result;
    });
    this.avatarReads.set(accountId, read);
    return read;
  }

  updateAvatar(avatar: PlatformAvatar | null, options: ProfileRequestOptions = {}): Promise<PlatformAccountResult<PlatformAvatarView>> {
    const body = parsePlatformAvatarRequest({ avatar });
    const session = this.getAuthorizedSession();
    if (!session) return Promise.resolve(fail("not-logged-in", false));
    return body === null ? Promise.resolve(fail("invalid-input", false))
      : this.requestAvatar(PLATFORM_APP_PROFILE_AVATAR_PATH, body, session.accountId, options);
  }

  private async requestAvatar(path: string, body: object, accountId: string,
    options: ProfileRequestOptions): Promise<PlatformAccountResult<PlatformAvatarView>> {
    const session = this.getAuthorizedSession();
    if (!session) return fail("not-logged-in", false);
    if (options.expectedLoginSessionId !== undefined && options.expectedLoginSessionId !== session.loginSessionId) {
      return fail("stale-generation", false);
    }
    const generation = this.generation;
    const loginEpoch = this.loginEpoch;
    const current = () => this.loginEpoch === loginEpoch && this.getAuthorizedSession()?.loginSessionId === session.loginSessionId
      && platformGenerationMatches(generation, this.generation);
    const access = await this.access();
    if (!access.ok) return access;
    if (!current()) return fail("stale-generation", true);
    const res = await this.proven({
      path, method: "POST", body,
      identity: { deviceId: session.deviceId, publicKey: null, hostId: null, registrationId: null },
      credential: { scheme: "bearer", token: access.value.accessToken },
      signal: options.signal, timeoutMs: options.timeoutMs, expectedProfileLogin: session.loginSessionId,
    });
    if (!res.ok) return res;
    if (!current()) return fail("stale-generation", true);
    const view = parsePlatformAvatarView(safeJson(res.value.body));
    if (res.value.status !== 200 || view?.accountId !== accountId) return fail("invalid-response", false);
    this.storeAvatar(view);
    return ok(view);
  }

  changePassword(input: PlatformProfilePasswordRequest & { confirmation: string } & ProfileRequestOptions): Promise<PlatformAccountResult<void>> {
    const { currentPassword, newPassword, confirmation, signal, timeoutMs } = input;
    if (!isPlatformPassword(currentPassword) || !isPlatformPassword(newPassword) || confirmation !== newPassword) {
      return Promise.resolve(fail("invalid-input", false));
    }
    const loginId = input.expectedLoginSessionId ?? this.getAuthorizedSession()?.loginSessionId;
    if (loginId === undefined) return Promise.resolve(fail("not-logged-in", false));
    return this.withLifecycle(async () => {
      if (signal?.aborted) return fail("cancelled", false);
      if (this.getAuthorizedSession()?.loginSessionId !== loginId) return fail("stale-generation", false);
      const access = await this.access();
      if (!access.ok) return access;
      const session = access.value;
      if (this.getAuthorizedSession()?.loginSessionId !== loginId || session.loginSessionId !== loginId) {
        return fail("stale-generation", false);
      }
      // If the process exits after dispatch, finish retiring the old credentials on next boot.
      let staged: { scope: PlatformScope | null } | undefined;
      const res = await this.proven({
        path: PLATFORM_APP_PROFILE_PASSWORD_PATH, method: "POST", body: { currentPassword, newPassword },
        identity: { deviceId: session.deviceId, publicKey: null, hostId: null, registrationId: null },
        credential: { scheme: "bearer", token: session.accessToken },
        signal, timeoutMs, expectedProfileLogin: loginId,
        beforeDispatch: () => this.withSessionWrites(async () => {
          if (this.getAuthorizedSession()?.loginSessionId !== loginId) return fail("stale-generation", false);
          const scope = await this.readPersistedScope();
          const result = await this.stageRetirement(scope, "logout");
          if (result.ok) staged = { scope };
          return result;
        }),
      });
      if (!staged) return res.ok ? fail("invalid-response", false) : res;
      // A replay after a committed change can lose authorization. Treat that 401 as uncertain.
      const rejected = !res.ok && res.status !== undefined && res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 408;
      if (rejected) {
        try {
          await this.store.delete(PLATFORM_RETIREMENT_STORAGE_KEY);
          return res;
        } catch {
          // Keep the durable retirement intent and complete it below.
        }
      }
      const confirmed = res.ok && res.value.status === 200 && platformExact(safeJson(res.value.body), { changed: v => v === true });
      this.bumpAll();
      this.fireInvalidation("logout");
      const retired = await this.withSessionWrites(() => this.retireLocal(staged));
      this.passwordChangeNotice = !retired.ok ? "local-retirement-pending"
        : confirmed ? "changed" : rejected ? "rejected" : "outcome-unknown";
      for (const listener of this.sessionListeners) listener();
      if (!retired.ok) return retired;
      if (!confirmed) return res.ok ? fail("invalid-response", false) : res;
      return ok(undefined);
    });
  }

  // ----- registration / discovery / lease --------------------------------

  async registerPhone(input: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<PlatformAccountResult<PhoneRegistration>> {
    const generation = this.generation;
    const access = await this.access();
    if (!access.ok) return access;
    const identity = await this.loginIdentity();
    if (!identity) return fail("storage", true);
    if (!platformGenerationMatches(generation, this.generation)) return fail("stale-generation", true);
    const res = await this.proven({
      path: PLATFORM_REGISTER_PHONE_PATH,
      method: "POST",
      body: { deviceId: identity.deviceId, publicKey: identity.publicKeyB64url },
      identity: { deviceId: identity.deviceId, publicKey: null, hostId: null, registrationId: null },
      credential: { scheme: "bearer", token: access.value.accessToken },
      signal: input.signal,
      timeoutMs: input.timeoutMs,
    });
    if (!res.ok) return res;
    if (res.value.status !== 200 && res.value.status !== 202) return statusFailure(res.value.status, res.value.body);
    const registration = parsePhoneRegistration(safeJson(res.value.body));
    if (!registration || registration.accountId !== access.value.accountId || registration.deviceId !== access.value.deviceId
      || registration.deviceKeyFingerprint !== access.value.deviceKeyFingerprint) return fail("invalid-response", false);
    this.onRegistrationChanged?.();
    void this.reportInstalledVersion();
    return ok(registration);
  }

  async listInstances(input: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<PlatformAccountResult<readonly PlatformInstance[]>> {
    const res = await this.requestInstances(input, false);
    if (!res.ok) return res;
    const list = parsePlatformInstanceList(safeJson(res.value.body));
    return list === null ? fail("invalid-response", false) : ok(list);
  }

  async listComputerDirectory(input: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<PlatformAccountResult<{
    rows: readonly PlatformInstance[];
    /** null indicates that only the legacy row array was available. Omitted entries have unknown presence. */
    presence: readonly PlatformInstancePresence[] | null;
  }>> {
    const generation = this.generation;
    const res = await this.requestInstances(input, true);
    if (!res.ok) {
      if (res.code !== "response-too-large") return res;
      if (!platformGenerationMatches(generation, this.generation)) return fail("stale-generation", true);
      // Presence adds bytes to a previously valid directory near the existing transport response cap.
      const legacy = await this.listInstances(input);
      return legacy.ok ? ok({ rows: legacy.value, presence: null }) : legacy;
    }
    const response = safeJson(res.value.body);
    if (Array.isArray(response)) {
      const rows = parsePlatformInstanceList(response);
      return rows === null ? fail("invalid-response", false) : ok({ rows, presence: null });
    }
    const directory = parsePlatformComputerDirectory(response);
    return directory === null ? fail("invalid-response", false) : ok({ rows: directory.rows, presence: directory.presence });
  }

  private async requestInstances(input: { signal?: AbortSignal; timeoutMs?: number }, withPresence: boolean) {
    const generation = this.generation;
    const access = await this.ensureAccess();
    if (!access.ok) return access;
    if (!platformGenerationMatches(generation, this.generation)) return fail("stale-generation", true);
    const res = await this.proven({
      path: PLATFORM_INSTANCES_PATH,
      method: "GET",
      headers: withPresence ? { [PLATFORM_INSTANCE_PRESENCE_HEADER]: PLATFORM_INSTANCE_PRESENCE_VERSION } : undefined,
      identity: { deviceId: access.value.deviceId, publicKey: null, hostId: null, registrationId: null },
      credential: { scheme: "bearer", token: access.value.accessToken },
      signal: input.signal,
      timeoutMs: input.timeoutMs,
    });
    if (!res.ok || res.value.status === 200) return res;
    return statusFailure(res.value.status, res.value.body);
  }

  async listRegistrations(input: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<PlatformAccountResult<readonly PlatformPhoneView[]>> {
    const generation = this.generation;
    const access = await this.ensureAccess();
    if (!access.ok) return access;
    if (!platformGenerationMatches(generation, this.generation)) return fail("stale-generation", true);
    const res = await this.proven({
      path: PLATFORM_REGISTRATIONS_PATH,
      method: "GET",
      identity: { deviceId: this.deviceId ?? access.value.deviceId, publicKey: null, hostId: null, registrationId: null },
      credential: { scheme: "bearer", token: access.value.accessToken },
      signal: input.signal,
      timeoutMs: input.timeoutMs,
    });
    if (!res.ok) return res;
    if (res.value.status !== 200) return statusFailure(res.value.status, res.value.body);
    const list = parsePlatformRegistrationList(res.value.body);
    if (list === null) return fail("invalid-response", false);
    return ok(list);
  }

  async enrollOverlay(registrationId: string, signal?: AbortSignal) {
    const body = parseOverlayEnrollRequest({ registrationId, deviceId: this.deviceId });
    if (!body) return fail("invalid-response", false);
    return this.postOverlay(PLATFORM_OVERLAY_ENROLL_PATH, body, parseOverlayEnrollResponse, signal);
  }

  async reportOverlay(registrationId: string, tailscaleDeviceId: string, hostname: string, signal?: AbortSignal) {
    const body = parseOverlayNodeRequest({ registrationId, deviceId: this.deviceId, tailscaleDeviceId, hostname });
    if (!body) return fail("invalid-response", false);
    return this.postOverlay(PLATFORM_OVERLAY_NODES_PATH, body, parseOverlayNodeResponse, signal);
  }

  private async postOverlay<T>(path: string, body: { registrationId: string; deviceId: string },
    parse: (value: unknown) => T | null, signal?: AbortSignal): Promise<PlatformAccountResult<T>> {
    const generation = this.generation;
    const access = await this.ensureAccess();
    if (!access.ok) return access;
    if (generation !== this.generation || signal?.aborted) return fail("stale-generation", true);
    const res = await this.proven({ path, method: "POST", body, signal,
      identity: { deviceId: body.deviceId, registrationId: body.registrationId, publicKey: null, hostId: null },
      credential: { scheme: "bearer", token: access.value.accessToken },
    });
    if (!res.ok) return res;
    const value = res.value.status === 200 && res.value.origin === this.origin ? parse(safeJson(res.value.body)) : null;
    return value === null ? fail("invalid-response", false) : ok(value);
  }

  async getPushCapabilities(signal?: AbortSignal) {
    const response = await this.send({
      path: PLATFORM_PUSH_CAPABILITIES_PATH,
      method: "GET",
      headers: { [PLATFORM_PUSH_CAPABILITIES_VERSION_HEADER]: PLATFORM_PUSH_CAPABILITIES_VERSION },
      generation: this.generation,
      signal,
    });
    if (!response.ok) return response;
    if (response.value.status !== 200) return statusFailure(response.value.status, response.value.body);
    const value = parsePushCapabilities(safeJson(response.value.body));
    return value ? ok(value) : fail("invalid-response", false);
  }

  /**
   * Probe whether the configured Gateway supports the unified `app-events/v1` stream.
   * Legacy Gateways ignore the header or reply 404/405/501 and downgrade silently to `ok(false)`.
   */
  async getAppEventsCapabilities(signal?: AbortSignal): Promise<PlatformAccountResult<boolean>> {
    this.privateApprovalGeneration = undefined;
    const generation = this.generation;
    const response = await this.send({
      path: PLATFORM_PUSH_CAPABILITIES_PATH,
      method: "GET",
      headers: { [APP_EVENTS_CAPABILITY_HEADER]: APP_EVENTS_CAPABILITY, ...(PRIVATE_CHAT_V2 && { [PRIVATE_APPROVAL_HEADER]: "1" }) },
      generation: this.generation,
      signal,
    });
    if (!response.ok) return response;
    if (response.value.status === 404 || response.value.status === 405 || response.value.status === 501) {
      return ok(false);
    }
    if (response.value.status !== 200) return statusFailure(response.value.status, response.value.body);
    const value = parsePushCapabilities(safeJson(response.value.body));
    if (PRIVATE_CHAT_V2 && value?.privateApproval && !signal?.aborted) this.privateApprovalGeneration = generation;
    return ok(value?.appEvents?.includes(APP_EVENTS_CAPABILITY) === true);
  }

  /**
   * Build and Ed25519-sign a first-frame `event/auth` payload bound to a single-use
   * platform challenge for `/api/v1/app/events` (no URL query tokens).
   */
  async createAppEventAuthFrame(input: {
    registrationId: string;
    afterSeq?: number;
    clientState?: AppEventClientState;
    signal?: AbortSignal;
  }): Promise<PlatformAccountResult<{ generation: PlatformTransportGeneration; frame: AppEventAuthFrame }>> {
    const generation = this.generation;
    const access = await this.ensureAccess();
    if (!access.ok) return access;
    const session = access.value;
    if (
      input.signal?.aborted ||
      !platformGenerationMatches(generation, this.generation) ||
      this.getAuthorizedSession()?.loginSessionId !== session.loginSessionId
    ) {
      return fail("stale-generation", true);
    }
    const bodyDigest = toHex(await this.digest(utf8(platformCanonicalJson(APP_EVENT_STREAM_HELLO))));
    const challengeRes = await this.send({
      path: PLATFORM_CHALLENGE_PATH,
      method: "POST",
      body: platformCanonicalJson({
        path: APP_EVENT_STREAM_PATH,
        bodyDigest,
        deviceId: session.deviceId,
        publicKey: null,
        hostId: null,
        registrationId: input.registrationId,
      }),
      credential: { scheme: "bearer", token: session.accessToken },
      generation,
      signal: input.signal,
    });
    if (!challengeRes.ok) return challengeRes;
    if (challengeRes.value.status < 200 || challengeRes.value.status >= 300) {
      return statusFailure(challengeRes.value.status, challengeRes.value.body);
    }
    const challenge = parsePlatformChallenge(safeJson(challengeRes.value.body));
    if (
      challenge === null ||
      challenge.loginSessionId !== session.loginSessionId ||
      challenge.purpose !== "app-register" ||
      challenge.origin !== this.origin ||
      challenge.issuer !== session.deviceId ||
      challenge.path !== APP_EVENT_STREAM_PATH ||
      challenge.method !== "GET" ||
      challenge.bodyDigest !== bodyDigest ||
      (this.expectedPlatformId !== null && (challenge.audience.kind !== "platform" || challenge.audience.platformId !== this.expectedPlatformId))
    ) {
      return fail("invalid-response", false);
    }
    const fingerprint = this.fingerprint ?? session.deviceKeyFingerprint;
    const unsigned = {
      schemaVersion: 1 as const,
      purpose: "app-proof" as const,
      issuer: session.deviceId,
      audience: challenge.audience,
      kid: fingerprint,
      payload: { schemaVersion: 1 as const, challenge, keyFingerprint: fingerprint },
    };
    let signature: string;
    try {
      signature = await this.crypto.signText(fromUtf8(platformSigningBytes(unsigned)));
    } catch {
      return fail("storage", true);
    }
    if (
      input.signal?.aborted ||
      !platformGenerationMatches(generation, this.generation) ||
      this.getAuthorizedSession()?.loginSessionId !== session.loginSessionId
    ) {
      return fail("stale-generation", true);
    }
    const frame: AppEventAuthFrame = {
      t: "event/auth",
      ...(this.privateApprovalGeneration && platformGenerationMatches(this.privateApprovalGeneration, generation) && { privateApproval: true }),
      schemaVersion: 1,
      deviceId: session.deviceId,
      registrationId: input.registrationId,
      loginToken: session.accessToken,
      proof: { ...unsigned, signature },
      ...(input.afterSeq !== undefined ? { afterSeq: input.afterSeq } : {}),
      ...(input.clientState !== undefined ? { clientState: input.clientState } : {}),
    };
    return ok({ generation, frame });
  }

  async listPushWebhooks(signal?: AbortSignal): Promise<PlatformAccountResult<WebhookListResponse>> {
    const generation = this.generation;
    const access = await this.ensureAccess();
    if (!access.ok) return access;
    const session = access.value;
    if (signal?.aborted || !platformGenerationMatches(generation, this.generation) || this.getAuthorizedSession()?.loginSessionId !== session.loginSessionId) {
      return fail("stale-generation", true);
    }
    const response = await this.proven({
      path: PLATFORM_APP_PUSH_WEBHOOKS_PATH,
      method: "GET",
      body: null,
      signal,
      identity: { deviceId: session.deviceId, publicKey: null, hostId: null, registrationId: null },
      credential: { scheme: "bearer", token: session.accessToken },
    });
    if (!response.ok) return response;
    const value = response.value.origin === this.origin ? parseWebhookListResponse(safeJson(response.value.body)) : null;
    return value ? ok(value) : fail("invalid-response", false);
  }

  savePushWebhook(input: Omit<WebhookSaveRequest, "schemaVersion">, signal?: AbortSignal): Promise<PlatformAccountResult<WebhookSaveResponse>> {
    return this.webhookMutation(PLATFORM_APP_PUSH_WEBHOOK_SAVE_PATH, { ...input, schemaVersion: 1 }, parseWebhookSaveRequest, parseWebhookSaveResponse, signal);
  }

  deletePushWebhook(webhookId: string, signal?: AbortSignal): Promise<PlatformAccountResult<WebhookDeleteResponse>> {
    return this.webhookMutation(PLATFORM_APP_PUSH_WEBHOOK_DELETE_PATH, { schemaVersion: 1, webhookId }, parseWebhookDeleteRequest, parseWebhookDeleteResponse, signal);
  }

  testPushWebhook(webhookId: string, signal?: AbortSignal): Promise<PlatformAccountResult<WebhookTestResponse>> {
    return this.webhookMutation(PLATFORM_APP_PUSH_WEBHOOK_TEST_PATH, { schemaVersion: 1, webhookId }, parseWebhookTestRequest, parseWebhookTestResponse, signal);
  }

  private async webhookMutation<T>(
    path: string,
    rawInput: unknown,
    parseRequest: (value: unknown) => object | null,
    parseResponse: (value: unknown) => T | null,
    signal?: AbortSignal,
  ): Promise<PlatformAccountResult<T>> {
    const generation = this.generation;
    const access = await this.ensureAccess();
    if (!access.ok) return access;
    const session = access.value;
    const body = parseRequest(rawInput);
    if (!body) return fail("invalid-input", false);
    if (signal?.aborted || !platformGenerationMatches(generation, this.generation) || this.getAuthorizedSession()?.loginSessionId !== session.loginSessionId) {
      return fail("stale-generation", true);
    }
    const response = await this.proven({
      path,
      method: "POST",
      body,
      signal,
      identity: { deviceId: session.deviceId, publicKey: null, hostId: null, registrationId: null },
      credential: { scheme: "bearer", token: session.accessToken },
    });
    if (!response.ok) return response;
    const value = response.value.origin === this.origin ? parseResponse(safeJson(response.value.body)) : null;
    return value ? ok(value) : fail("invalid-response", false);
  }

  updatePushChannel(input: Omit<Extract<PushChannelRequest, { action: "bind" }>, "schemaVersion" | "requestId"> |
    Omit<Extract<PushChannelRequest, { action: "retire" }>, "schemaVersion" | "requestId">, signal?: AbortSignal) {
    return this.pushRequest(PLATFORM_APP_PUSH_CHANNEL_PATH, input, parsePushChannelRequest, parsePushChannelResponse, signal);
  }

  updatePushPreferences(input: Omit<PushPreferencesRequest, "schemaVersion" | "requestId">, signal?: AbortSignal) {
    return this.pushRequest(PLATFORM_APP_PUSH_PREFERENCES_PATH, input, parsePushPreferencesRequest, parsePushPreferencesResponse, signal);
  }

  getHostPushStatus(registrationId: string, hostId: string, signal?: AbortSignal) {
    return this.pushRequest(PLATFORM_APP_PUSH_STATUS_PATH, { registrationId, hostId }, parsePushStatusRequest, parsePushStatusResponse, signal);
  }

  resolvePushDelivery(registrationId: string, deliveryId: string, signal?: AbortSignal) {
    return this.pushRequest(PLATFORM_APP_PUSH_RESOLVE_PATH, { registrationId, deliveryId }, parsePushResolveRequest, parsePushResolveResponse, signal);
  }

  getBotPushStatus(
    registrationId: string,
    nodeId: string,
    botId: string,
    signal?: AbortSignal,
    taskPush?: true,
  ): Promise<PlatformAccountResult<BotPushStatusResponse>> {
    return this.pushRequest(
      PLATFORM_APP_BOT_PUSH_STATUS_PATH,
      { registrationId, nodeId, botId, ...(taskPush && { taskPush }) },
      parseBotPushStatusRequest,
      parseBotPushStatusResponse,
      signal,
    );
  }

  setBotPushPreferences(
    input: Omit<BotPushPreferencesRequest, "schemaVersion" | "requestId">,
    signal?: AbortSignal,
  ): Promise<PlatformAccountResult<BotPushPreferencesResponse>> {
    return this.pushRequest(
      PLATFORM_APP_BOT_PUSH_PREFERENCES_PATH,
      input,
      parseBotPushPreferencesRequest,
      parseBotPushPreferencesResponse,
      signal,
    );
  }

  resolveBotPush(
    registrationId: string,
    deliveryId: string,
    signal?: AbortSignal,
  ): Promise<PlatformAccountResult<BotPushResolveResponse>> {
    return this.pushRequest(
      PLATFORM_APP_BOT_PUSH_RESOLVE_PATH,
      { registrationId, deliveryId },
      parseBotPushResolveRequest,
      parseBotPushResolveResponse,
      signal,
    );
  }

  getBotGroupPushStatus(
    registrationId: string,
    nodeId: string,
    groupId: string,
    shared: boolean,
    signal?: AbortSignal,
  ): Promise<PlatformAccountResult<BotGroupPushStatusResponse>> {
    return this.pushRequest(
      PLATFORM_APP_BOT_GROUP_PUSH_STATUS_PATH,
      { registrationId, nodeId, groupId, shared },
      parseBotGroupPushStatusRequest,
      parseBotGroupPushStatusResponse,
      signal,
    );
  }

  setBotGroupPushPreferences(
    input: Omit<BotGroupPushPreferencesRequest, "schemaVersion" | "requestId">,
    signal?: AbortSignal,
  ): Promise<PlatformAccountResult<BotGroupPushPreferencesResponse>> {
    return this.pushRequest(
      PLATFORM_APP_BOT_GROUP_PUSH_PREFERENCES_PATH,
      input,
      parseBotGroupPushPreferencesRequest,
      parseBotGroupPushPreferencesResponse,
      signal,
    );
  }

  private async pushRequest<T, I extends { registrationId: string }>(path: string, input: I,
    parseRequest: (value: unknown) => object | null, parseResponse: (value: unknown) => T | null,
    signal?: AbortSignal): Promise<PlatformAccountResult<T>> {
    const generation = this.generation;
    const access = await this.ensureAccess();
    if (!access.ok) return access;
    const session = access.value;
    const omitRequestId =
      path === PLATFORM_APP_PUSH_RESOLVE_PATH ||
      path === PLATFORM_APP_PUSH_STATUS_PATH ||
      path === PLATFORM_APP_BOT_PUSH_RESOLVE_PATH ||
      path === PLATFORM_APP_BOT_PUSH_STATUS_PATH ||
      path === PLATFORM_APP_BOT_GROUP_PUSH_STATUS_PATH;
    const body = parseRequest({ ...input, schemaVersion: 1,
      ...(omitRequestId ? {} : { requestId: await this.makeRequestId() }) });
    if (!body) return fail("invalid-response", false);
    if (signal?.aborted || !platformGenerationMatches(generation, this.generation) || this.getAuthorizedSession()?.loginSessionId !== session.loginSessionId) {
      return fail("stale-generation", true);
    }
    const response = await this.proven({ path, method: "POST", body, signal,
      identity: { deviceId: session.deviceId, publicKey: null, hostId: null, registrationId: input.registrationId },
      credential: { scheme: "bearer", token: session.accessToken } });
    if (!response.ok) return response;
    const value = parseResponse(safeJson(response.value.body));
    return response.value.origin === this.origin && value ? ok(value) : fail("invalid-response", false);
  }

  /**
   * Lists authorized remote Bots for the current account via `GET /api/v1/app/bots`
   * using standard `app-register` device PoP. Gracefully degrades on older Gateways
   * (`404 / 405 / 501` or challenge `400 request/invalid`, cached for this login).
   */
  async listBots(
    input: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<PlatformAccountResult<AppBotsDirectoryResult>> {
    if (this.botsUnsupported) {
      return ok({ supported: false, bots: [], reason: "gateway-unsupported" });
    }
    const generation = this.generation;
    const access = await this.ensureAccess();
    if (!access.ok) return access;
    const session = access.value;
    if (
      input.signal?.aborted ||
      !platformGenerationMatches(generation, this.generation) ||
      this.getAuthorizedSession()?.loginSessionId !== session.loginSessionId
    ) {
      return fail("stale-generation", true);
    }
    const res = await this.proven({
      path: PLATFORM_APP_BOTS_PATH,
      method: "GET",
      identity: { deviceId: this.deviceId ?? session.deviceId, publicKey: null, hostId: null, registrationId: null },
      credential: { scheme: "bearer", token: session.accessToken },
      signal: input.signal,
      timeoutMs: input.timeoutMs,
    });
    if (
      !platformGenerationMatches(generation, this.generation) ||
      this.getAuthorizedSession()?.loginSessionId !== session.loginSessionId
    ) {
      return fail("stale-generation", true);
    }
    if (!res.ok) {
      const unsupported =
        res.status === 404 ||
        res.status === 405 ||
        res.status === 501 ||
        (res.status === 400 && res.code === "request/invalid");
      if (unsupported) {
        this.botsUnsupported = true;
        return ok({ supported: false, bots: [], reason: "gateway-unsupported" });
      }
      return res;
    }
    if (res.value.origin !== this.origin) {
      return fail("invalid-response", false);
    }
    if (res.value.status !== 200) {
      if (res.value.status === 404 || res.value.status === 405 || res.value.status === 501) {
        this.botsUnsupported = true;
        return ok({ supported: false, bots: [], reason: "gateway-unsupported" });
      }
      return statusFailure(res.value.status, res.value.body);
    }
    const parsed = parseAppBotsResponse(safeJson(res.value.body));
    if (parsed === null) return fail("invalid-response", false);
    return ok({ supported: true, bots: parsed.bots });
  }

  async listPersonalBots(registrationId: string, signal?: AbortSignal): Promise<PlatformAccountResult<BotPersonalAppDirectory | null>> {
    const result = await this.registeredAppRequest(PLATFORM_APP_PERSONAL_BOTS_PATH, registrationId, parseBotPersonalAppDirectory, signal);
    if (!result.ok && (result.status === 404 || result.status === 405 || result.status === 501 ||
      (result.status === 400 && result.code === "request/invalid"))) return ok(null);
    return result;
  }

  mutatePersonalBot(registrationId: string, input: BotPersonalMutation, signal?: AbortSignal): Promise<PlatformAccountResult<BotPersonalItem>> {
    const body = parseBotPersonalMutation(input);
    if (!body) return Promise.resolve(fail("invalid-input", false));
    return this.registeredAppRequest(PLATFORM_APP_PERSONAL_BOT_OPERATIONS_PATH, registrationId, parseBotPersonalItem, signal, body);
  }

  async listSharedBotGroups(registrationId: string, signal?: AbortSignal): Promise<PlatformAccountResult<AppBotGroupsResponse | null>> {
    const result = await this.registeredAppRequest(PLATFORM_APP_BOT_GROUPS_PATH, registrationId, parseAppBotGroupsResponse, signal);
    if (!result.ok && ([403, 404, 405, 501].includes(result.status ?? 0)
      || (result.status === 400 && result.code === "request/invalid"))) return ok(null);
    return result;
  }

  saveSharedBotGroup(registrationId: string, input: SharedBotGroupWrite, signal?: AbortSignal): Promise<PlatformAccountResult<BotSharedGroupView>> {
    const { action, ...fields } = input;
    const path = action === "create" ? PLATFORM_APP_BOT_GROUPS_PATH : `${PLATFORM_APP_BOT_GROUPS_PATH}/${action}`;
    return this.registeredAppRequest(path, registrationId, raw => parseBotSharedGroupResult(raw)?.group ?? null,
      signal, { ...fields, registrationId });
  }

  retireSharedBotGroup(registrationId: string, action: "leave" | "dissolve", input: SharedBotGroupVersion,
    signal?: AbortSignal): Promise<PlatformAccountResult<{ readonly groupId: string; readonly retired: true }>> {
    return this.registeredAppRequest(`${PLATFORM_APP_BOT_GROUPS_PATH}/${action}`, registrationId, parseBotSharedGroupRetired,
      signal, { ...input, registrationId });
  }

  sharedBotGroupInvites(registrationId: string, input: SharedBotGroupInviteAction,
    signal?: AbortSignal): Promise<PlatformAccountResult<BotSharedGroupInvitesResponse>> {
    return this.registeredAppRequest(`${PLATFORM_APP_BOT_GROUPS_PATH}/invites`, registrationId, parseBotSharedGroupInvitesResponse,
      signal, { ...input, registrationId });
  }

  listBotDshHosts(registrationId: string, signal?: AbortSignal): Promise<PlatformAccountResult<BotDshHostsDirectory>> {
    return this.registeredAppRequest(PLATFORM_APP_BOT_DSH_HOSTS_PATH, registrationId, parseBotDshHostsDirectory, signal);
  }

  setBotDshHostGrant(input: BotDshGrantRequest, signal?: AbortSignal): Promise<PlatformAccountResult<BotDshHostGrantView>> {
    const body = parseBotDshGrantRequest(input);
    if (!body) return Promise.resolve(fail("invalid-input", false));
    return this.registeredAppRequest(PLATFORM_APP_BOT_DSH_GRANTS_PATH, body.registrationId, raw => {
      const grant = parseBotDshHostGrantView(raw);
      return grant?.hostId === body.hostId && (grant.status === "enabled") === body.enabled
        && grant.revision >= body.expectedRevision ? grant : null;
    }, signal, body);
  }

  /**
   * P7 space policy of one Bot on one node (`POST /api/v1/app/bot-spaces/list`), registered-App proof. The request
   * and response are checked with the shared parsers; every returned grant must name the requested Bot. A Gateway
   * without the route (404/405/501, or a challenge `400 request/invalid`) yields `ok(null)` so the entry stays hidden.
   */
  async listBotSpacePolicies(input: PlatformBotSpaceListRequest & { readonly registrationId: string },
    signal?: AbortSignal): Promise<PlatformAccountResult<PlatformBotSpaceListResponse | null>> {
    const body = parsePlatformBotSpaceListRequest(input);
    if (!body || body.registrationId !== input.registrationId) return fail("invalid-input", false);
    const result = await this.registeredAppRequest(PLATFORM_APP_BOT_SPACES_LIST_PATH, input.registrationId, raw => {
      const parsed = parsePlatformBotSpaceListResponse(raw);
      return parsed && parsed.items.every(item => item.botId === body.botId)
        && new Set(parsed.items.map(item => item.spaceId)).size === parsed.items.length ? parsed : null;
    }, signal, body);
    if (!result.ok && ([404, 405, 501].includes(result.status ?? 0)
      || (result.status === 400 && result.code === "request/invalid"))) return ok(null);
    return result;
  }

  /**
   * Compare-and-set write of one space's upper bound (`expectedRevision` 0 creates it). The App only submits the
   * owner's own choice; Gateway and the node decide the effective grant. The response must name the same space
   * and carry a revision newer than the expected one.
   */
  setBotSpacePolicy(input: PlatformBotSpacePolicyRequest & { readonly registrationId: string },
    signal?: AbortSignal): Promise<PlatformAccountResult<PlatformBotSpacePolicyResponse>> {
    const body = parsePlatformBotSpacePolicyRequest(input);
    if (!body || body.registrationId !== input.registrationId) return Promise.resolve(fail("invalid-input", false));
    return this.registeredAppRequest(PLATFORM_APP_BOT_SPACES_POLICY_PATH, input.registrationId, raw => {
      const parsed = parsePlatformBotSpacePolicyResponse(raw);
      return parsed && parsed.spaceId === body.spaceId && parsed.revision > body.expectedRevision ? parsed : null;
    }, signal, body);
  }

  /**
   * One Gateway Skill resource request on the App channel with `app-register` proof. The challenge and
   * the request both carry `x-cetus-resources`; a 2xx without the echo (when the transport exposes
   * headers), 404/405/501 or a challenge `400 request/invalid` means this Gateway lacks the route.
   * The Android transport does not expose headers, so on device strict result validation also applies.
   */
  async skillResource<M extends AppSkillMethod>(method: M, registrationId: string, input: SkillRequestMap[M],
    options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<PlatformAccountResult<SkillResourceReply<SkillResponseMap[M]>>> {
    const body = parseSkillRequest("app", method, input);
    if (!body) return fail("invalid-input", false);
    const generation = this.generation;
    const access = await this.ensureAccess();
    if (!access.ok) return access;
    const session = access.value;
    const current = () => !options.signal?.aborted && platformGenerationMatches(generation, this.generation)
      && this.getAuthorizedSession()?.loginSessionId === session.loginSessionId;
    if (!current()) return fail("stale-generation", true);
    const result = await this.proven({
      path: `${APP_SKILL_RESOURCES_PATH}${method}`, method: "POST", body, signal: options.signal, timeoutMs: options.timeoutMs,
      headers: SKILL_REQUEST_HEADERS, challengeHeaders: SKILL_RESOURCES_HEADERS, echoHeaders: SKILL_RESOURCES_HEADERS,
      identity: { deviceId: session.deviceId, publicKey: null, hostId: null, registrationId },
      credential: { scheme: "bearer", token: session.accessToken },
      expectedProfileLogin: session.loginSessionId,
    });
    if (!current()) return fail("stale-generation", true);
    if (!result.ok) {
      const unsupported = result.code === PLATFORM_ECHO_MISSING || result.status === 404 || result.status === 405 || result.status === 501
        || (result.status === 400 && result.code === "request/invalid");
      return unsupported ? ok({ supported: false }) : result;
    }
    const value = result.value.origin === this.origin ? parseSkillResult(method, body, safeJson(result.value.body)) : null;
    return value === null ? fail("invalid-response", false) : ok({ supported: true, value });
  }

  private async registeredAppRequest<T>(path: string, registrationId: string, parseResponse: (input: unknown) => T | null,
    signal?: AbortSignal, body?: object): Promise<PlatformAccountResult<T>> {
    const generation = this.generation;
    const access = await this.ensureAccess();
    if (!access.ok) return access;
    const session = access.value;
    const current = () => !signal?.aborted && platformGenerationMatches(generation, this.generation)
      && this.getAuthorizedSession()?.loginSessionId === session.loginSessionId;
    if (!current()) return fail("stale-generation", true);
    const result = await this.proven({
      path, method: body ? "POST" : "GET", body, signal,
      identity: { deviceId: session.deviceId, publicKey: null, hostId: null, registrationId },
      credential: { scheme: "bearer", token: session.accessToken },
      expectedProfileLogin: session.loginSessionId,
    });
    if (!current()) return fail("stale-generation", true);
    if (!result.ok) return result;
    const value = result.value.origin === this.origin ? parseResponse(safeJson(result.value.body)) : null;
    return value ? ok(value) : fail("invalid-response", false);
  }

  /**
   * Requests a Gateway-issued `BotBinding + BotLease` via `POST /api/v1/bot-connect`
   * using the `lease-request` PoP path (`hostId: null`, `registrationId` bound,
   * `bodyDigest` bound to `{ nodeId, botId, registrationId }`), and locally verifies
   * every scope/fingerprint/bindingId/expiry invariant before returning.
   */
  connectBot(input: {
    nodeId: string;
    botId: string;
    registrationId: string;
    signal?: AbortSignal;
    timeoutMs?: number;
  }): Promise<PlatformAccountResult<BotConnectResponse>> {
    const body = parseBotConnectRequest({
      nodeId: input.nodeId,
      botId: input.botId,
      registrationId: input.registrationId,
    });
    if (!body || body.botId === BOT_SHARED_GROUP_ANCHOR) return Promise.resolve(fail("invalid-input", false));
    return this.requestBotConnection(PLATFORM_BOT_CONNECT_PATH, body, input);
  }

  connectSharedBotGroup(input: BotConnectionRequest & { nodeId: string; groupScope: BotSharedGroupScope }): Promise<PlatformAccountResult<BotConnectResponse>> {
    const body = parseBotSharedGroupConnectRequest({ groupId: input.groupScope.groupId, registrationId: input.registrationId });
    if (!body || !checkBotSharedGroupScope(input.groupScope)) return Promise.resolve(fail("invalid-input", false));
    return this.requestBotConnection(PLATFORM_BOT_GROUP_CONNECT_PATH, body, { ...input, botId: BOT_SHARED_GROUP_ANCHOR });
  }

  private async requestBotConnection(path: string, body: object, input: BotConnectionRequest & {
    nodeId: string; botId: string; groupScope?: BotSharedGroupScope;
  }): Promise<PlatformAccountResult<BotConnectResponse>> {
    const generation = this.generation;
    const access = await this.ensureAccess();
    if (!access.ok) return access;
    const session = access.value;
    const expectedDeviceId = this.deviceId ?? session.deviceId;
    if (
      input.signal?.aborted ||
      !platformGenerationMatches(generation, this.generation) ||
      this.getAuthorizedSession()?.loginSessionId !== session.loginSessionId
    ) {
      return fail("stale-generation", true);
    }
    const requestTailnet = this.isBotTailnetReady?.(input.registrationId) === true;
    const res = await this.proven({
      path,
      method: "POST",
      body,
      headers: requestTailnet ? { [BOT_TAILNET_HEADER]: BOT_TAILNET_VERSION } : undefined,
      identity: { deviceId: expectedDeviceId, publicKey: null, hostId: null, registrationId: input.registrationId },
      credential: { scheme: "bearer", token: session.accessToken },
      ...(input.groupScope || requestTailnet ? { expectedProfileLogin: session.loginSessionId, expectedProofPurpose: "lease-request" as const } : {}),
      signal: input.signal,
      timeoutMs: input.timeoutMs,
    });
    if (!res.ok) return res;
    if (res.value.origin !== this.origin) {
      return fail("invalid-response", false);
    }
    if (res.value.status !== 200) {
      return statusFailure(res.value.status, res.value.body);
    }
    const parsed = parseBotConnectResponse(safeJson(res.value.body));
    if (parsed === null || (parsed.tailnetRoute && !requestTailnet)) return fail("invalid-response", false);

    const { binding, lease, presence } = parsed;
    if (
      binding.platformOrigin !== this.origin ||
      (this.expectedPlatformId !== null && binding.platformId !== this.expectedPlatformId) ||
      (this.trust !== null && binding.platformId !== this.trust.keyset.issuer) ||
      binding.nodeId !== input.nodeId ||
      binding.botId !== input.botId ||
      !sameBotSharedGroupScope(binding.groupScope, input.groupScope) ||
      binding.accountId !== session.accountId ||
      binding.registrationId !== input.registrationId ||
      binding.deviceId !== expectedDeviceId ||
      binding.deviceKeyFingerprint !== session.deviceKeyFingerprint ||
      presence.nodeId !== input.nodeId
    ) {
      return fail("invalid-response", false);
    }

    const expectedBindingId = botBindingIdFromDigest(
      toHex(
        await this.digest(
          utf8(
            botBindingIdInput({
              platformId: binding.platformId,
              platformOrigin: this.origin,
              nodeId: input.nodeId,
              botId: input.botId,
              ...(input.groupScope ? { groupScope: input.groupScope } : {}),
              accountId: session.accountId,
              registrationId: input.registrationId,
              deviceId: expectedDeviceId,
              deviceKeyFingerprint: session.deviceKeyFingerprint,
            }),
          ),
        ),
      ),
    );
    if (binding.bindingId !== expectedBindingId) return fail("invalid-response", false);

    const expectedNodeFingerprint = toHex(await this.digest(b64urlDecode(binding.nodePublicKey)));
    if (binding.nodeKeyFingerprint !== expectedNodeFingerprint) return fail("invalid-response", false);

    if (
      lease.purpose !== "bot-lease" ||
      lease.issuer !== binding.platformId ||
      lease.audience.kind !== "bot-node" ||
      lease.audience.nodeId !== input.nodeId
    ) {
      return fail("lease-invalid", false);
    }
    const lp = lease.payload;
    if (
      lp.nodeId !== input.nodeId ||
      lp.botId !== input.botId ||
      !sameBotSharedGroupScope(lp.groupScope, input.groupScope) ||
      lp.accountId !== session.accountId ||
      lp.loginSessionId !== session.loginSessionId ||
      lp.registrationId !== input.registrationId ||
      lp.deviceId !== expectedDeviceId ||
      lp.deviceKeyFingerprint !== session.deviceKeyFingerprint ||
      lp.leaseId !== binding.leaseId ||
      lp.expiresAt !== binding.expiresAt ||
      lp.authEpoch.botGrant !== binding.grantEpoch ||
      lp.loginAbsoluteExpiresAt !== session.absoluteExpiresAt ||
      lp.expiresAt > session.absoluteExpiresAt ||
      this.clock() >= lp.expiresAt
    ) {
      return fail("lease-invalid", false);
    }

    if (input.groupScope || parsed.tailnetRoute) {
      let keyset = this.getEffectiveKeyset();
      if (!keyset?.keys.some(key => key.kid === lease.kid)) {
        const refreshed = await this.bootstrapTrustKeys(input);
        if (!refreshed.ok) return refreshed;
        keyset = trustEffectiveKeyset(refreshed.value);
      }
      const verified = verifyBotSigned(lease, {
        purpose: "bot-lease", issuer: binding.platformId, audience: { kind: "bot-node", nodeId: input.nodeId },
        keyset, time: this.sampleTrustedTime(), verify: platformEd25519Verify,
      });
      if (!verified.ok) return fail("lease-invalid", false, { code: verified.error });
    }

    if (
      input.signal?.aborted ||
      !platformGenerationMatches(generation, this.generation) ||
      this.getAuthorizedSession()?.loginSessionId !== session.loginSessionId
    ) {
      return fail("stale-generation", true);
    }
    if (parsed.tailnetRoute && !this.isBotTailnetReady?.(input.registrationId)) {
      return ok({ schemaVersion: 1, binding, lease, presence });
    }
    return ok(parsed);
  }

  /** Read the host's authenticated enrollment through the same proof-gated Serve transport as the lease. */
  async getBusinessBinding(input: { hostId: string; registrationId: string; signal?: AbortSignal }): Promise<PlatformAccountResult<PlatformBusinessBinding>> {
    const access = await this.ensureAccess();
    if (!access.ok) return access;
    const session = access.value;
    const res = await this.proven({
      path: PLATFORM_BUSINESS_BINDINGS_PATH,
      method: "POST",
      body: { hostId: input.hostId, registrationId: input.registrationId },
      identity: { deviceId: session.deviceId, publicKey: null, hostId: input.hostId, registrationId: input.registrationId },
      credential: { scheme: "bearer", token: session.accessToken },
      signal: input.signal,
    });
    if (!res.ok) return res;
    if (res.value.status !== 200 || res.value.origin !== this.origin) return fail("invalid-response", false);
    const envelope = safeJson(res.value.body);
    return this.verifyBindingPayload(
      envelope && typeof envelope === "object" && "binding" in envelope ? envelope.binding : null,
      session,
      input,
    );
  }

  private async verifyBindingPayload(
    rawBinding: unknown,
    session: PlatformSessionRecord,
    input: { hostId: string; registrationId: string },
  ): Promise<PlatformAccountResult<PlatformBusinessBinding>> {
    const binding = parsePlatformBusinessBinding(rawBinding);
    const trust = this.trust;
    if (!binding || trust === null || binding.platformId !== trust.keyset.issuer || binding.platformOrigin !== this.origin
      || binding.accountId !== session.accountId || binding.hostId !== input.hostId || binding.registrationId !== input.registrationId
      || binding.deviceId !== session.deviceId || binding.deviceKeyFingerprint !== session.deviceKeyFingerprint) return fail("invalid-response", false);
    // The id must be derived from this exact subject tuple; the center cannot re-label an enrollment.
    const expectedBindingId = platformBindingIdFromDigest(toHex(await this.digest(utf8(platformBindingIdInput({
      platformId: trust.keyset.issuer, platformOrigin: this.origin, accountId: session.accountId,
      hostId: input.hostId, registrationId: input.registrationId, deviceId: session.deviceId,
      deviceKeyFingerprint: session.deviceKeyFingerprint,
    })))));
    if (binding.bindingId !== expectedBindingId) return fail("invalid-response", false);
    return ok(binding);
  }

  /**
   * Batched pre-connect preflight (POST /api/v1/business-connect) that fetches binding, signed lease,
   * and optional presence in a single proof-gated request. Seamlessly falls back to the legacy
   * parallel `getBusinessBinding + activate` flow against older Gateways.
   */
  prepareBusinessConnect(input: {
    hostId: string;
    registrationId: string;
    signal?: AbortSignal;
    timeoutMs?: number;
  }): Promise<PlatformAccountResult<PlatformBusinessConnectBundle>> {
    return this.withLifecycle(() => this.prepareBusinessConnectInner(input));
  }

  private async prepareBusinessConnectInner(input: {
    hostId: string;
    registrationId: string;
    signal?: AbortSignal;
    timeoutMs?: number;
  }): Promise<PlatformAccountResult<PlatformBusinessConnectBundle>> {
    const fallback = async (): Promise<PlatformAccountResult<PlatformBusinessConnectBundle>> => {
      const [binding, activation] = await Promise.all([
        this.getBusinessBinding({ hostId: input.hostId, registrationId: input.registrationId, signal: input.signal }),
        this.activateInner(input),
      ]);
      if (!binding.ok) return binding;
      if (!activation.ok) return { ...activation, stage: "activate" };
      return ok({ binding: binding.value, activation: activation.value, presence: null });
    };
    if (this.businessConnectUnsupported) return fallback();

    const access = await this.ensureAccess();
    if (!access.ok) return access;
    const session = access.value;
    const res = await this.proven({
      path: PLATFORM_BUSINESS_CONNECT_PATH,
      method: "POST",
      body: { hostId: input.hostId, registrationId: input.registrationId },
      identity: { deviceId: this.deviceId ?? session.deviceId, publicKey: null, hostId: input.hostId, registrationId: input.registrationId },
      credential: { scheme: "bearer", token: session.accessToken },
      signal: input.signal,
      timeoutMs: input.timeoutMs,
    });
    if (!res.ok) {
      const unsupported = res.status === 404 || res.status === 405 || res.status === 501
        || (res.status === 400 && res.code === "request/invalid");
      if (unsupported) {
        this.businessConnectUnsupported = true;
        return fallback();
      }
      return res;
    }
    if (res.value.status !== 200 || res.value.origin !== this.origin) return fail("invalid-response", false);
    const parsed = parsePlatformBusinessConnectResponse(safeJson(res.value.body));
    if (parsed === null) return fail("invalid-response", false);

    // Verify lease first (also bootstraps/rotates trust keys if needed before binding verification).
    const activation = await this.verifySignedLeasePayload(parsed.lease, session, input, res.value.generation);
    if (!activation.ok) return activation;
    const binding = await this.verifyBindingPayload(parsed.binding, session, input);
    if (!binding.ok) return binding;
    if (input.signal?.aborted) return fail("cancelled", true);
    if (!platformGenerationMatches(res.value.generation, this.generation)
      || this.session?.loginSessionId !== session.loginSessionId) return fail("stale-generation", true);
    return ok({ binding: binding.value, activation: activation.value, presence: parsed.presence });
  }

  /** Register this phone's persistent iroh EndpointId with Gateway so domestic `cetus-iroh-relay` admits it. */
  registerIrohEndpoint(input: { registrationId: string; endpointId: string; relayUrl?: string; signal?: AbortSignal; timeoutMs?: number }): Promise<PlatformAccountResult<{ status: "registered"; endpointId: string; relayUrl?: string }>> {
    return this.withLifecycle(async () => {
      const access = await this.ensureAccess();
      if (!access.ok) return access;
      const session = access.value;
      const res = await this.proven({
        path: PLATFORM_IROH_ENDPOINTS_PATH,
        method: "POST",
        body: {
          registrationId: input.registrationId,
          endpointId: input.endpointId,
          ...(input.relayUrl && { relayUrl: input.relayUrl }),
        },
        identity: { deviceId: this.deviceId ?? session.deviceId, publicKey: null, hostId: null, registrationId: input.registrationId },
        credential: { scheme: "bearer", token: session.accessToken },
        signal: input.signal,
        timeoutMs: input.timeoutMs,
      });
      if (!res.ok) return res;
      if (res.value.status !== 200) return statusFailure(res.value.status, res.value.body);
      const parsed = safeJson(res.value.body) as { status?: string; endpointId?: string; relayUrl?: string } | null;
      if (!parsed || parsed.status !== "registered" || typeof parsed.endpointId !== "string") return fail("invalid-response", false);
      return ok({ status: "registered", endpointId: parsed.endpointId, ...(typeof parsed.relayUrl === "string" && { relayUrl: parsed.relayUrl }) });
    });
  }

  /**
   * Requests a center-signed lease and verifies its subject and lifetime. The lease is input to
   * the independent pinned handshake. This operation does not establish a host binding.
   */
  activate(input: { hostId: string; registrationId: string; signal?: AbortSignal; timeoutMs?: number }): Promise<PlatformAccountResult<PlatformActivation>> {
    return this.withLifecycle(() => this.activateInner(input));
  }

  private async activateInner(input: { hostId: string; registrationId: string; signal?: AbortSignal; timeoutMs?: number }): Promise<PlatformAccountResult<PlatformActivation>> {
    const access = await this.ensureAccess();
    if (!access.ok) return access;
    const session = access.value;
    const res = await this.proven({
      path: PLATFORM_BUSINESS_LEASES_PATH,
      method: "POST",
      body: { hostId: input.hostId, registrationId: input.registrationId },
      identity: { deviceId: this.deviceId ?? session.deviceId, publicKey: null, hostId: input.hostId, registrationId: input.registrationId },
      credential: { scheme: "bearer", token: session.accessToken },
      signal: input.signal,
      timeoutMs: input.timeoutMs,
    });
    if (!res.ok) return res;
    if (res.value.status !== 200) return statusFailure(res.value.status, res.value.body);
    return this.verifySignedLeasePayload(safeJson(res.value.body), session, input, res.value.generation);
  }

  private async verifySignedLeasePayload(
    rawSigned: unknown,
    session: PlatformSessionRecord,
    input: { hostId: string; registrationId: string; signal?: AbortSignal; timeoutMs?: number },
    generation: PlatformTransportGeneration,
  ): Promise<PlatformAccountResult<PlatformActivation>> {
    const signed = parsePlatformSigned(rawSigned);
    if (signed === null || signed.purpose !== "business-lease") return fail("invalid-response", false);
    const lease = parseBusinessLease(signed.payload);
    if (lease === null) return fail("invalid-response", false);

    // Verify the center signature with the trusted keyset (real Ed25519) before trusting any claim.
    let trustState = this.trust;
    if (trustState === null) {
      const boot = await this.bootstrapTrustKeys({ signal: input.signal, timeoutMs: input.timeoutMs });
      if (!boot.ok) return boot;
      trustState = boot.value;
    }
    // The lease is a bounded authorization, not a clock: verifying it needs served trusted time, so
    // without a verified anchor we refuse to publish an active business scope on a bare lease.
    const time = this.sampleTrustedTime();
    if (!checkPlatformTime(time).ok) return fail("time-untrusted", true, { code: "time-required" });
    const verifyLease = (keyset: TrustKeyset, sample: PlatformTime) => verifyPlatformSigned(signed, {
      purpose: "business-lease",
      issuer: keyset.issuer,
      audience: { kind: "host", hostId: lease.hostId },
      keyset,
      time: sample,
      verify: platformEd25519Verify,
    });
    let verified = verifyLease(trustEffectiveKeyset(trustState), time);
    if (!verified.ok && (verified.error === "auth/unknown-kid" || verified.error === "auth/expired" || verified.error === "trust/stale")) {
      const priorVersion = trustState.keyset.version;
      const refreshed = await this.bootstrapTrustKeys({ signal: input.signal, timeoutMs: input.timeoutMs });
      if (!refreshed.ok) return refreshed;
      if (input.signal?.aborted) return fail("cancelled", true);
      if (!platformGenerationMatches(generation, this.generation)
        || this.session?.loginSessionId !== session.loginSessionId) return fail("stale-generation", true);
      if (refreshed.value.keyset.version > priorVersion) {
        trustState = refreshed.value;
        verified = verifyLease(trustEffectiveKeyset(trustState), this.sampleTrustedTime());
      }
    }
    if (!verified.ok) return fail("lease-invalid", false, { code: verified.error });
    // A cryptographically valid lease still cannot be used after its expiry.
    if (this.clock() >= lease.expiresAt) return fail("lease-invalid", false, { code: "lease-expired" });

    const leaseCheck = this.validateLease(lease, input, session);
    if (leaseCheck !== null) return leaseCheck;

    if (input.signal?.aborted) return fail("cancelled", true);
    if (!platformGenerationMatches(generation, this.generation)
      || this.session?.loginSessionId !== session.loginSessionId) return fail("stale-generation", true);
    return ok({ lease, signedLease: signed });
  }

  /**
   * Persists an already-verified binding scope (produced by the independent pinned handshake) as the
   * account's single active scope, atomically with its `binding-host-index`. Exact evidence is
   * re-checked against the LIVE session (account/host/registration/loginSessionId/device/fingerprint)
   * and the captured generation is verified before AND after every durable write, so a login/switch/
   * logout that raced the handshake can never accept a binding for the wrong principal.
   */
  acceptScope(scope: PlatformScope, input: PlatformScopeAcceptInput): Promise<PlatformAccountResult<PlatformScope>> {
    return this.withLifecycle(() => this.acceptScopeInner(scope, input));
  }

  private async acceptScopeInner(scope: PlatformScope, input: PlatformScopeAcceptInput): Promise<PlatformAccountResult<PlatformScope>> {
    if (this.switchingAccess) return fail("stale-generation", false);
    const session = this.session;
    if (session === null) return fail("not-logged-in", false);
    const lease = input.lease;
    // Exact principal evidence: the scope and its backing lease must both describe the live session.
    if (scope.accountId !== session.accountId || lease.accountId !== session.accountId) {
      return fail("invalid-response", false, { code: "scope-account-mismatch" });
    }
    if (lease.loginSessionId !== session.loginSessionId) return fail("invalid-response", false, { code: "scope-session-mismatch" });
    if (lease.deviceKeyFingerprint !== session.deviceKeyFingerprint) return fail("invalid-response", false, { code: "scope-device-mismatch" });
    if (lease.deviceId !== (this.deviceId ?? session.deviceId)) return fail("invalid-response", false, { code: "scope-device-mismatch" });
    if (lease.hostId !== scope.hostId || lease.registrationId !== scope.registrationId) {
      return fail("invalid-response", false, { code: "scope-host-mismatch" });
    }
    if (this.clock() >= lease.expiresAt) return fail("lease-invalid", false, { code: "lease-expired" });
    const leaseCheck = this.validateLease(lease, { hostId: scope.hostId, registrationId: scope.registrationId }, session);
    if (leaseCheck !== null) return leaseCheck;
    // Fence BEFORE any durable write.
    if (input.signal?.aborted) return fail("cancelled", true);
    if (!platformGenerationMatches(input.generation, this.generation) || this.session?.loginSessionId !== session.loginSessionId) {
      return fail("stale-generation", true);
    }
    return this.commitScope(scope, session, input);
  }

  private async commitScope(
    scope: PlatformScope,
    session: PlatformSessionRecord,
    input: PlatformScopeAcceptInput,
  ): Promise<PlatformAccountResult<PlatformScope>> {
    const previous = await this.readPersistedScope();
    if (input.signal?.aborted) return fail("cancelled", true);
    const retain = input.retainOtherHost && previous?.accountId === scope.accountId
      && previous.registrationId === scope.registrationId && previous.hostId !== scope.hostId;
    if (previous !== null && !platformScopeMatches(previous, scope) && !retain) {
      // New binding for a DIFFERENT scope (e.g. same host, different account): retire the previous
      // scope first so its partitions can never be read under the new account.
      this.fireInvalidation("switch", true);
      const retired = await this.retireScopedState(previous, "switch");
      if (!retired.ok) return retired;
    }
    // Durable commit: the binding-host-index + the scope record are written together, before the scope
    // is exposed. The index is written ONLY on an accepted binding; it is never a readiness source.
    const scopeJson = platformCanonicalJson(scope);
    try {
      await this.store.set(platformScopedStorageKey(scope, "binding-host-index"), scopeJson);
      await this.store.set(PLATFORM_SCOPE_RECORD_KEY, platformCanonicalJson({ ...scope, platformOrigin: this.origin, platformId: this.expectedPlatformId }));
    } catch (error) {
      return fail("storage", true, { code: platformExceptionCode(error) });
    }
    // Fence AFTER the durable write: a concurrent login/switch/logout during the awaits must not leave
    // a committed scope for a superseded principal.
    if (!platformGenerationMatches(input.generation, this.generation)
      || this.session === null
      || this.session.loginSessionId !== session.loginSessionId
      || this.session.accountId !== session.accountId) {
      try {
        await this.store.delete(PLATFORM_SCOPE_RECORD_KEY);
      } catch {
        // recoverable: the generation fence already prevents exposing it, and boot retires stale scopes
      }
      return fail("stale-generation", true);
    }
    this.scope = scope;
    return ok(scope);
  }

  /** Only for a verified local lease after a pre-offer rejection. offer() verifies the signature again. */
  canRetryBusinessLease(lease: BusinessLease, input: { hostId: string; registrationId: string }): boolean {
    const session = this.getAuthorizedSession();
    return !!session && this.clock() < lease.expiresAt && this.validateLease(lease, input, session) === null;
  }

  private validateLease(
    lease: BusinessLease,
    input: { hostId: string; registrationId: string },
    session: PlatformSessionRecord,
  ): PlatformAccountFailure | null {
    if (lease.accountId !== session.accountId || lease.loginSessionId !== session.loginSessionId) {
      return fail("lease-invalid", false);
    }
    if (lease.deviceId !== (this.deviceId ?? session.deviceId)) return fail("lease-invalid", false);
    if (lease.deviceKeyFingerprint !== session.deviceKeyFingerprint) return fail("lease-invalid", false);
    if (lease.hostId !== input.hostId) return fail("lease-invalid", false);
    if (lease.registrationId !== input.registrationId) return fail("lease-invalid", false);
    if (lease.loginAbsoluteExpiresAt !== session.absoluteExpiresAt) return fail("lease-invalid", false);
    // A lease can never outlive the login absolute expiry, and its lifetime must be the frozen math.
    if (lease.expiresAt > session.absoluteExpiresAt) return fail("lease-invalid", false);
    let expected: number;
    try {
      expected = platformLeaseExpiresAt(lease.issuedAt, lease.loginAbsoluteExpiresAt);
    } catch {
      return fail("lease-invalid", false);
    }
    if (lease.expiresAt !== expected) return fail("lease-invalid", false);
    return null;
  }

  // ----- status helper ----------------------------------------------------

  /** Fills the self-known facts (session/now/account) and delegates to the pure classifier. */
  describeStatus(facts: Omit<PlatformAccountStatusInput, "now" | "hasSession" | "sessionExpired" | "accountId">): PlatformAccountStatus {
    const now = this.clock();
    const session = this.session;
    return decidePlatformAccountStatus({
      ...facts,
      now,
      hasSession: session !== null,
      accountId: session?.accountId ?? null,
      sessionExpired: session !== null ? now >= session.absoluteExpiresAt : false,
    });
  }

  // ----- internals --------------------------------------------------------

  private async makeRequestId(): Promise<string> {
    const bytes = await this.crypto.randomBytes(16);
    return b64urlEncode(bytes);
  }

  private async persistSession(record: PlatformSessionRecord): Promise<PlatformAccountResult<void>> {
    try {
      await this.store.set(platformLoginStorageKey(record.deviceId), platformCanonicalJson(record));
      return ok(undefined);
    } catch {
      return fail("storage", true);
    }
  }

  private async loadAccountProfile(session: PlatformSessionRecord): Promise<PlatformAccountProfile | null> {
    try {
      const raw = await this.store.get(platformAccountProfileStorageKey(session.deviceId));
      return raw === null ? null : parsePlatformAccountProfileRecord(safeJson(raw), session);
    } catch {
      return null;
    }
  }

  private async storeAccountProfile(deviceId: string, record: ReturnType<typeof createPlatformAccountProfileRecord> | null): Promise<void> {
    try {
      const key = platformAccountProfileStorageKey(deviceId);
      if (record === null) await this.store.delete(key);
      else await this.store.set(key, platformCanonicalJson(record));
    } catch {
      // Display data is optional; a cache failure cannot invalidate usable credentials.
    }
  }

  /**
   * Deletes the durable scoped storage for one scope (every retired category + the scope record).
   * Idempotent, so recovery may safely re-run it. It does NOT touch the pending-retirement marker or
   * the login record — those are owned by the caller's transition (see stageRetirement/retireLocal).
   */
  private async clearScopedStorage(scope: PlatformScope): Promise<PlatformAccountResult<void>> {
    const manifest = platformRetirementManifest(scope);
    try {
      for (const category of manifest.categories as readonly PlatformRetirementCategory[]) {
        await this.store.delete(platformScopedStorageKey(scope, category));
      }
      await this.store.delete(PLATFORM_SCOPE_RECORD_KEY);
    } catch {
      return fail("storage", true);
    }
    return ok(undefined);
  }

  /**
   * Persists a typed pending-retirement marker. `schemaVersion:2` records the reason and (for a
   * switch) the newly committed account/login so recovery can distinguish "delete my login" (logout)
   * from "keep the freshly committed account" (switch). Durable write is the atomic boundary of a
   * lifecycle transition: the caller only mutates memory after this succeeds.
   */
  private async stageRetirement(
    scope: PlatformScope | null,
    reason: "logout" | "switch",
    nextAccountId: string | null = null,
    nextLoginSessionId: string | null = null,
  ): Promise<PlatformAccountResult<void>> {
    const marker = {
      schemaVersion: 2,
      reason,
      scope: scope === null ? null : { ...scope },
      nextAccountId,
      nextLoginSessionId,
    };
    try {
      await this.store.set(PLATFORM_RETIREMENT_STORAGE_KEY, platformCanonicalJson(marker));
      return ok(undefined);
    } catch {
      return fail("storage", true);
    }
  }

  /** Runs the external + local partition retirement for a scope (no marker / login handling). */
  private async runRetirement(scope: PlatformScope): Promise<PlatformAccountResult<void>> {
    if (this.onScopeRetired !== null) {
      try {
        await this.onScopeRetired(scope);
      } catch {
        // NOT swallowed: keep the marker (caller hasn't cleared it) and surface a recoverable failure.
        return fail("storage", true);
      }
    }
    return this.clearScopedStorage(scope);
  }

  /**
   * Durably retires every scoped partition for a scope: stage a "logout"-style marker, run external
   * durable retirement (notifications) fail-closed, purge local storage, then clear the marker. Does
   * NOT delete the login session (see retireLocal for a full logout / login switch for account swap).
   */
  private async retireScopedState(target?: PlatformScope, reason: "logout" | "switch" = "logout"): Promise<PlatformAccountResult<void>> {
    const scope = target ?? this.scope;
    if (scope === null) {
      this.scope = null;
      return ok(undefined);
    }
    const staged = await this.stageRetirement(scope, reason);
    if (!staged.ok) return staged;
    const retired = await this.runRetirement(scope);
    if (!retired.ok) return retired;
    try {
      await this.store.delete(PLATFORM_RETIREMENT_STORAGE_KEY);
    } catch {
      return fail("storage", true);
    }
    this.scope = null;
    return ok(undefined);
  }

  /**
   * Fences + durably retires scope AND the login session record. Preserves the device key.
   * Ordering guarantees an interruption can never re-hydrate live credentials: the typed
   * pending-retirement marker is persisted first, external durable retirement runs before any
   * deletion, then the login record is deleted, then scoped storage is purged. Any failure is a
   * recoverable error, never a fake safe logout.
   */
  private async retireLocal(staged?: { scope: PlatformScope | null }): Promise<PlatformAccountResult<void>> {
    const deviceId = this.deviceId ?? this.session?.deviceId ?? null;
    const scope = staged ? staged.scope : this.scope ?? (await this.readPersistedScope());
    if (!staged) {
      const result = await this.stageRetirement(scope, "logout");
      if (!result.ok) return result;
    }
    // Fence in-memory credentials the moment the durable retirement intent exists
    // (C-08): from here on the account may never publish business or hand out a
    // token, even when a later durable delete fails. A failure is a recoverable
    // error finished from the persisted marker on the next boot — never a live
    // session resurrected in memory.
    this.publishSession(null);
    this.pendingRefresh = null;
    this.businessConnectUnsupported = false;
    this.botsUnsupported = false;
    this.scope = null;
    try { await this.onLoginRetired?.(); } catch { return fail("storage", true); }
    if (scope !== null) {
      const retired = await this.runRetirement(scope);
      if (!retired.ok) return retired;
    }
    if (deviceId !== null) {
      try {
        await this.store.delete(platformLoginStorageKey(deviceId));
      } catch {
        return fail("storage", true);
      }
      await this.storeAccountProfile(deviceId, null);
    }
    try {
      await this.store.delete(PLATFORM_RETIREMENT_STORAGE_KEY);
    } catch {
      return fail("storage", true);
    }
    return ok(undefined);
  }

  private async readPersistedScope(): Promise<PlatformScope | null> {
    if (this.scope !== null) return this.scope;
    try {
      const raw = await this.store.get(PLATFORM_SCOPE_RECORD_KEY);
      if (raw === null) return null;
      const parsed = parsePlatformScope(safeJson(raw));
      return parsed.ok ? parsed.scope : null;
    } catch {
      return null;
    }
  }

  private async send(request: PlatformApiRequest): Promise<PlatformAccountResult<PlatformApiResponse>> {
    if (this.switchingAccess || !platformGenerationMatches(request.generation, this.generation)) return fail("stale-generation", true);
    const started = this.monotonic();
    const record = (status?: number, code?: string) => {
      if (!platformGenerationMatches(request.generation, this.generation)) return;
      const path = diagnosticPaths.has(request.path) ? request.path : "[unknown]";
      const durationMs = Math.max(0, Math.round(this.monotonic() - started));
      const recent = this.timeline.filter(row => row.connection === undefined).slice(-4);
      this.publishTimeline([
        ...this.timeline.filter(row => row.connection !== undefined || recent.includes(row)),
        { at: this.clock(), path, durationMs, status, code },
      ]);
    };
    try {
      const response = await this.transport.request(request);
      if (this.switchingAccess || !platformGenerationMatches(response.generation, this.generation)) return fail("stale-generation", true);
      record(response.status, response.status >= 400 ? errorCodeFrom(response.body) : undefined);
      return ok(response);
    } catch (error) {
      const failure = transportFailure(error);
      record(undefined, failure.code ?? failure.error);
      return failure;
    }
  }

  /**
   * Full proof-gated round trip: create a challenge, sign an app-proof with the device key, then send
   * the target request carrying `x-platform-identity` + `x-platform-proof`. A 3xx or non-2xx at any
   * step is surfaced as a failure and never followed.
   */
  private async proven(target: ProvenTarget): Promise<PlatformAccountResult<PlatformApiResponse>> {
    const generation = this.generation;
    const bodyText = target.body === undefined ? "" : platformCanonicalJson(target.body);

    // 1) challenge
    const challengeBody = {
      path: target.path,
      bodyDigest: toHex(await this.digest(utf8(bodyText))),
      deviceId: target.identity.deviceId,
      publicKey: target.identity.publicKey,
      hostId: target.identity.hostId,
      registrationId: target.identity.registrationId,
    };
    const challengeRes = await this.send({
      path: PLATFORM_CHALLENGE_PATH,
      method: "POST",
      body: platformCanonicalJson(challengeBody),
      headers: target.challengeHeaders,
      credential: target.credential,
      generation,
      signal: target.signal,
      timeoutMs: target.timeoutMs,
    });
    if (!challengeRes.ok) return challengeRes;
    if (challengeRes.value.status < 200 || challengeRes.value.status >= 300) {
      return statusFailure(challengeRes.value.status, challengeRes.value.body);
    }
    if (missingEcho(challengeRes.value, target.echoHeaders)) return fail("invalid-response", false, { code: PLATFORM_ECHO_MISSING });
    const challenge = parsePlatformChallenge(safeJson(challengeRes.value.body));
    if (challenge === null) return fail("invalid-response", false);
    if (target.expectedProfileLogin !== undefined && (challenge.loginSessionId !== target.expectedProfileLogin
      || challenge.purpose !== (target.expectedProofPurpose ?? "app-register") || challenge.origin !== this.origin || challenge.issuer !== target.identity.deviceId
      || challenge.path !== target.path || challenge.method !== target.method || challenge.bodyDigest !== challengeBody.bodyDigest
      || (this.expectedPlatformId !== null && (challenge.audience.kind !== "platform" || challenge.audience.platformId !== this.expectedPlatformId)))) {
      return fail("invalid-response", false);
    }

    // 2) sign app-proof
    const fingerprint = this.fingerprint ?? (target.identity.publicKey !== null ? await fingerprintOfPublicKey(target.identity.publicKey, this.digest) : null);
    if (fingerprint === null) return fail("invalid-response", false);
    const unsigned = {
      schemaVersion: 1 as const,
      purpose: "app-proof" as const,
      issuer: target.identity.deviceId,
      audience: challenge.audience,
      kid: fingerprint,
      payload: { schemaVersion: 1 as const, challenge, keyFingerprint: fingerprint },
    };
    let signature: string;
    try {
      signature = await this.crypto.signText(fromUtf8(platformSigningBytes(unsigned)));
    } catch {
      return fail("storage", true);
    }
    const proofEnvelope = { ...unsigned, signature };

    // 3) target request
    const identityHeader = canonicalHeaderValue({
      deviceId: target.identity.deviceId,
      publicKey: target.identity.publicKey,
      hostId: target.identity.hostId,
      registrationId: target.identity.registrationId,
    });
    const proofHeader = canonicalHeaderValue(proofEnvelope);
    if (target.beforeDispatch) {
      if (target.signal?.aborted) return fail("cancelled", false);
      if (!platformGenerationMatches(generation, this.generation)) return fail("stale-generation", true);
      const prepared = await target.beforeDispatch();
      if (!prepared.ok) return prepared;
    }
    const targetRes = await this.send({
      path: target.path,
      method: target.method,
      body: target.body === undefined ? undefined : bodyText,
      headers: { ...target.headers, "x-platform-identity": identityHeader, "x-platform-proof": proofHeader },
      credential: target.credential,
      generation,
      signal: target.signal,
      timeoutMs: target.timeoutMs,
    });
    if (!targetRes.ok) return targetRes;
    if (targetRes.value.status < 200 || targetRes.value.status >= 300) {
      return statusFailure(targetRes.value.status, targetRes.value.body);
    }
    if (missingEcho(targetRes.value, target.echoHeaders)) return fail("invalid-response", false, { code: PLATFORM_ECHO_MISSING });
    return ok(targetRes.value);
  }
}

export function createPlatformAccountClient(options: PlatformAccountClientOptions): PlatformAccountClient {
  return new PlatformAccountClient(options);
}

export type {
  PlatformAccountStatus,
  PlatformGrantFact,
  PlatformInstanceFact,
  PlatformLeaseFact,
  PlatformMembershipFact,
  PlatformPolicyFact,
  PlatformRegistrationFact,
};
