/**
 * JS bridge for the local Expo module `DshMobileNative`
 * (`apps/mobile/modules/dsh-mobile-native/android/...`).
 *
 * Local-module convention (Expo SDK 58): the module directory contains
 * `package.json`, `expo-module.config.json` and this entry file; autolinking is handled by
 * `expo-modules-autolinking` from `<app>/modules`. This file only mirrors the native surface
 * with types — the contract adapters live in `apps/mobile/src/native/index.ts`.
 *
 * Requires a development/release build (Expo Go cannot load custom native modules).
 */
import { requireNativeModule } from "expo";
import type { EventEmitter } from "expo";
import type { SpeechNativeEvent } from "../../src/contracts/speech.ts";
import type { TailnetSnapshot } from "../../src/contracts/tailnet.ts";
import type { AccessNative } from "../../src/access/startup.ts";
import type { PersonalNative, PersonalSocketEvent } from "../../src/personal/socket.ts";
import type { AlertNative } from "../../src/personal/alerts.ts";

export interface NativeSystemBarInsets {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
  landscapeFullscreen?: boolean;
  /** System bars without the display cutout. */
  barLeft?: number;
  barRight?: number;
  /** Display-cutout safe inset on that edge. */
  cutoutLeft?: number;
  cutoutRight?: number;
  /** Vertical span of the cutout on that edge, dp from the top of the window. */
  cutoutLeftSpanTop?: number;
  cutoutLeftSpanBottom?: number;
  cutoutRightSpanTop?: number;
  cutoutRightSpanBottom?: number;
}

/** TLS handshake facts of the pinned request (docs/shared/protocol.md §2.1/§3.3.1). */
export interface NativeTlsInfo {
  protocol: string;
  cipher: string;
  /** base64url(sha256(SPKI DER)) of the peer certificate actually observed. */
  peerSpkiB64: string;
}

export interface NativeHttpResponse {
  status: number;
  text: string;
  tls: NativeTlsInfo;
}

/** Events emitted by the native WebSocket listener; `socketId` is allocated by JS. */
export interface NativeSocketEvent {
  socketId: number;
  event: "open" | "text" | "close" | "error";
  /** Text frame payload for `event === "text"`. */
  text?: string;
  /** WebSocket close code for `event === "close"` (1006 = abnormal/failure). */
  code?: number;
  /** Close/error description. */
  reason?: string;
  /** Human-readable failure detail for `event === "error"`. */
  message?: string;
  /** Stable native error code for `event === "error"` (e.g. `ERR_TLS_PIN_MISMATCH`). */
  errorCode?: string;
  httpStatus?: number;
  retryAfterMs?: number;
  authorityRefreshing?: boolean;
  expectedSpkiB64?: string;
  actualSpkiB64?: string;
}

/** Events emitted by the native public-WSS client (`/bot/v1`). */
export interface NativePublicWssEvent {
  socketId: number;
  event: "open" | "text" | "close" | "error";
  text?: string;
  code?: number;
  reason?: string;
  message?: string;
  errorCode?: string;
  httpStatus?: number;
}

export interface NativeDeviceIdentity {
  /** "d_" + sha256(raw public key)[0:32] (docs/shared/protocol.md §3.1). */
  deviceId: string;
  /** Raw 32-byte Ed25519 public key, base64url without padding. */
  publicKeyB64url: string;
  /** "android-keystore-ed25519" | "software-ed25519-keystore-wrapped" (diagnostics only). */
  storageMode: string;
}

export interface NativeAppBuildInfo {
  packageName: string;
  /** Android versionCode — the ONLY value the update decision compares. */
  versionCode: number;
  /** Display-only semver string. */
  versionName: string;
}

export interface NativeDownloadedApk {
  /** Absolute path inside the app cache; already SHA-256/size verified natively. */
  path: string;
  sizeBytes: number;
  sha256: string;
}

/** Persisted native task state; the event payload has this same shape. */
export interface NativeUpdateDownloadState {
  origin: string;
  fileUrl: string;
  expectedSha256: string;
  expectedSizeBytes: number;
  status: "downloading" | "verifying" | "ready" | "failed";
  receivedBytes: number;
  totalBytes: number;
  bytesPerSecond: number;
  path?: string;
  sha256?: string;
  sizeBytes?: number;
  message?: string;
  taskId?: string;
  eventSequence?: number;
  updatedAt?: number;
  attempt?: number;
  errorCode?: string;
  versionName?: string;
  versionCode?: number;
}

/**
 * Result of the SAF folder picker.
 *
 * `flags` is the **real** grant bitmask from the picker's result Intent
 * (`Intent.getFlags()`), not an assumed READ|WRITE pair — DocumentsUI may grant
 * either bit, and the persist call must be clipped to what was actually handed out.
 * Compare against the `Intent.FLAG_GRANT_*_URI_PERMISSION` constants (0x1 / 0x2).
 */
export interface NativeSafTree {
  /** `content://` tree URI of the picked folder. */
  uri: string;
  /** Real persisted-grant bitmask observed on the result Intent. */
  flags: number;
}

/** Native control credentials come from the trusted policy adapter, never model arguments. */
export interface NativeControlContext {
  sourceId: string; taskId: string; generation: number; policyEpoch: number;
  sourceKind?: "local" | "host"; settingsRevision: number; connectionId?: string; leaseFence?: number;
}
export interface NativeControlResource {
  resourceId: string; kind: "app" | "file" | "directory" | "media" | "calendar"; actions: string[];
  locator?: { uri?: string; path?: string; provider?: string; documentId?: string; parentUri?: string };
  packageName?: string;
  /** Real Android user serial, e.g. serial:0. Never inferred from a package name. */
  userId?: string;
}
export interface NativeControlInstallContext extends NativeControlContext {
  ownerId: string; ownerEpoch: number; deadlineAt: string | number; leaseExpiresAt?: string | number;
  confirmFinalSubmission: boolean; resources: NativeControlResource[];
  allowedApps?: Array<{ packageName: string; userId: string }>;
}
export interface NativeControlOutcome {
  phase?: string; effect: "executed" | "not_started" | "unknown";
  verification?: "passed" | "failed" | "not_checked"; result?: Record<string, unknown>;
  error?: { code: string; message?: string; retryable?: boolean };
}
export interface NativeControlCapabilities {
  apiLevel: number; accessibilityEnabled: boolean; screenshotSupported: boolean;
  windowScreenshotSupported: boolean; profileSupported: boolean; userId: string | null;
  workspacePath: string; submissionAdapters: string[]; mediaProjectionRequired: false;
}
export interface NativeControlDocument {
  uri: string; flags: number; provider: string; documentId: string; displayName: string; mimeType: string;
  userId: string; selection: "existing" | "create"; systemActions: string[];
}

export interface NativeDeviceSystemPermission {
  id: "media" | "calendar";
  status: "granted" | "partial" | "denied" | "unknown";
  /** True only when at least one missing runtime permission may be requested. */
  canAskAgain: boolean;
}

export interface NativeNotificationPermission {
  granted: boolean; canAskAgain: boolean; notificationsEnabled: boolean;
  /** Actual Android channel IDs mapped to their current enabled state. */
  channels: Record<string, boolean>;
  backgroundRestricted: boolean; batteryOptimizationIgnored: boolean; backgroundRunning: boolean;
}
export interface NativeNotification {
  id: string; title: string; body: string; hostId: string; bindingId: string;
  sessionId?: string; kind: string; pendingId?: string; expiresAt?: number; revision?: string;
  actions?: Array<{ id: string; label: string }>;
  accessRevision?: number;
  pushEventId?: string;
  scope?: NativePlatformScopeRecord;
  fence?: NativePlatformFenceRecord;
  conceal?: boolean;
}
export interface NativeEventNotification {
  id: string;
  loginKey: string;
  domain: "dsh" | "bot" | "bot-group" | "aggregate";
  kind: string;
  title: string;
  body: string;
  conceal?: boolean;
  targetKey?: string;
  eventId?: string;
  skipDedup?: boolean;
  silent?: boolean;
  expiresAt?: number;
  destination:
    | { kind: "dsh-session"; hostId: string; sessionId: string }
    | { kind: "dsh-pending"; hostId: string; sessionId: string; pendingId: string; pendingKind: "approval" | "question" }
    | { kind: "bot-chat"; nodeId: string; botId: string; threadId?: string }
    | { kind: "bot-confirm"; nodeId: string; botId: string; confirmId: string; threadId?: string }
    | { kind: "bot-group"; nodeId: string; groupId: string; shared: boolean; confirmId?: string };
}
export interface NativeApprovalHint {
  actionId: "open-hint";
  id: string;
  eventId: string;
  expiresAt: number;
  eventDestination: Extract<NativeEventNotification["destination"], { kind: "bot-confirm" }> & { threadId: string };
}
export interface NativeNotificationAction {
  eventId: string; id: string; hostId: string; bindingId: string; sessionId?: string;
  kind: string; pendingId?: string; actionId: string; createdAt: number; revision?: string;
  taskId?: string; sourceId?: string;
  domain?: string;
  eventDestination?: NativeEventNotification["destination"];
  scope?: NativePlatformScopeRecord & { schemaVersion: 1 };
  fence?: NativePlatformFenceRecord;
  bootSignature?: string;
  expiresAt?: number;
  accessRevision?: number;
}

// ---- platform transport / secure store / notification scope (phase C, items 16-19) --------

/**
 * Boot/connection/task fencing triple mirrored from `contracts/platform-transport.ts`.
 * The native transport rejects a request whose generation no longer matches the live gate, so a
 * late response after a tailnet restart / network switch / account switch can never commit.
 */
export interface NativePlatformGeneration {
  bootId: string;
  connectionGeneration: number;
  taskGeneration: number;
}

/** Reply shape of a platform API request handled outside the bridge-pinned business transport. */
export interface NativePlatformResponse {
  /** Normalised single configured origin the request was sent to. */
  origin: string;
  status: number;
  body: string;
  connectionGeneration: number;
  /** Not returned by current APKs. A later build may return allow-listed lower-case headers, see `PLATFORM_EXPOSED_RESPONSE_HEADERS`. */
  headers?: Record<string, string>;
}

/** Persistent single-account scope identity (mirrors `store/platform-scope.ts`). */
export interface NativePlatformScopeRecord {
  accountId: string;
  hostId: string;
  registrationId: string;
  bindingId: string;
}

/** Runtime fence for a scope-bound notification/action (mirrors `PlatformRuntimeFence`). */
export interface NativePlatformFenceRecord {
  bootId: string;
  connectionGeneration: number;
  taskGeneration: number;
}

/** Result of retiring one platform scope's durable notification/action state. */
export interface NativePlatformRetirementOutcome {
  scopeKey: string;
  completed: boolean;
  failedStep: string | null;
  /** Categories that were durably retired before the operation returned. */
  retired: string[];
}

/** Headless fence decision for a background/cold-start delivery attempt. */
export interface NativePlatformHeadlessDecision {
  outcome: "PROCEED" | "FENCE";
  reason: string | null;
  fenced: boolean;
}

/** One durable notification-inbox record bound to a platform scope. */
export interface NativePlatformInboxRecord {
  recordId: string;
  scopeKey: string;
  kind: string;
  notificationId?: string;
  sessionId?: string;
  createdAt: number;
  actionIds: string[];
  scope: NativePlatformScopeRecord;
  fence: NativePlatformFenceRecord;
  expiresAt?: number;
}

export interface NativeBackgroundState {
  enabled: boolean;
  running: boolean;
  status: "off" | "starting" | "running" | "stopping" | "stopped" | "restricted";
  reason?: "notForeground" | "backgroundRestricted" | "platformFence" | "userStopped" | "startDenied" | "startFailed";
  userStopped: boolean;
  backgroundRestricted?: boolean;
}

/** Native module surface of `DshMobileNative` (Android only). */
export interface DshMobileNativeApi extends AccessNative, Omit<PersonalNative, "addListener" | "verifyText" | "randomBytes">, AlertNative {
  /** Only the current, explicitly enabled runtime; does not restart after process reclamation. */
  syncBackgroundState(state: { enabled: boolean; hostNames?: string[]; configuredCount?: number; connectedCount?: number;
    mode?: "dsh" | "events" | "both"; eventsEnabled?: boolean; eventsConnected?: boolean;
    userInitiated?: boolean; appForeground?: boolean; loginKey?: string; platformScopeJson?: string; platformFenceJson?: string }): Promise<NativeBackgroundState>;
  getBackgroundState?(): Promise<NativeBackgroundState>;
  showTestNotification?(): Promise<"posted" | "blocked" | "notForeground" | "failed">;
  notificationPermission(): Promise<NativeNotificationPermission>;
  requestNotificationPermission(): Promise<NativeNotificationPermission>;
  openNotificationSettings(): Promise<void>;
  openBackgroundSettings(): Promise<void>;
  /** Optional in older installed APKs; metadata never asserts vendor switches are enabled. */
  getBackgroundGuide?(): Promise<{ manufacturer: string; brand: string }>;
  openBackgroundGuideStep?(step: "autostart" | "battery" | "app_details"): Promise<void>;
  /** Optional on older APKs. User-initiated system dictation; no tool or host access. */
  setPluginCopyOwner?(token: string): void;
  copyPluginText?(text: string, tapExpiresAt: number, ownerToken: string): Promise<void>;
  shareOutcome?(token: string, name: string, mime: string, tapExpiresAt: number): Promise<void>;
  speechCapabilities?(): Promise<{ available: boolean }>;
  /** Legacy entry retained for older JS bundles. */
  speechRequestPermission?(): Promise<"granted" | "denied" | "blocked">;
  /** Request-owned permission wait, cancelled by an actual Activity stop or speechCancel. */
  speechPrepare?(requestId: string): Promise<"granted" | "denied" | "blocked" | "cancelled">;
  speechStart?(requestId: string): Promise<void>;
  speechStop?(requestId: string): Promise<void>;
  speechCancel?(requestId: string): Promise<void>;
  getDefaultNetworkStatus?(): { networkAvailable?: boolean; networkBlocked?: boolean };
  /** Phone UI only: bounded local diagnostics, never exposed as model tools. */
  diagnosticsPrepare?(): Promise<unknown>;
  diagnosticsGetSystemFacts?(): Promise<unknown>;
  diagnosticsExport?(json: string): Promise<unknown>;
  showNotification(notification: NativeNotification): Promise<void>;
  showEventNotification?(notification: NativeEventNotification): Promise<"posted" | "deduped" | "blocked" | "refused">;
  cancelEventNotification?(request: { loginKey: string; eventId: string; targetKey: string }): Promise<boolean>;
  cancelNotification(id: string): Promise<void>;
  /** Returns unacknowledged actions without deleting them; event delivery is a wakeup hint. */
  drainNotificationActions(): Promise<(NativeNotificationAction | NativeApprovalHint)[]>;
  ackNotificationActions(eventIds: string[]): Promise<void>;
  /** Trusted transport passes its real native socket handle after protocol authentication. */
  deviceControlBindConnection(socketId: number, connectionId: string, sourceId: string): Promise<void>;
  deviceControlInstallContext(context: NativeControlInstallContext): Promise<void>;
  deviceControlCheckContext(context: NativeControlContext): Promise<void>;
  deviceControlInvalidateTask(taskId: string): Promise<void>;
  deviceControlRevokeTask(taskId: string): Promise<void>;
  deviceControlRevokeSource(sourceId: string): Promise<void>;
  deviceControlPause(paused: boolean): Promise<void>;
  deviceControlExecute(request: { context: NativeControlContext; operationId: string; operation: string; input: Record<string, unknown> }): Promise<NativeControlOutcome>;
  deviceControlReadArtifact(context: NativeControlContext, artifactId: string, offset: number, maxBytes: number): Promise<{ artifactId: string; mediaType: "image/jpeg"; data: string; offset: number; bytes: number; length: number; totalBytes: number; eof: boolean; sha256: string }>;
  /** Metadata only; caller authentication is enforced by the trusted adapter. */
  deviceControlOperationGet(sourceId: string, taskId: string, operationId: string): Promise<Record<string, unknown> | null>;
  deviceControlCapabilities(): Promise<NativeControlCapabilities>;
  deviceControlListApps(): Promise<Array<{ packageName: string; userId: string; displayName: string }>>;
  deviceControlOpenAccessibilitySettings(): Promise<void>;
  /** Trusted phone UI only. Does not approve a grant. Late callbacks are fenced. */
  deviceControlSelectDocument(options: { selection: "existing" | "create"; mimeTypes?: string[]; displayNameHint?: string }): Promise<NativeControlDocument | null>;
  safPersistDocument(uri: string, flags: number): Promise<boolean>;
  deviceControlPickDocument(context: NativeControlContext, options: { selection: "existing" | "create"; mimeTypes?: string[]; displayNameHint?: string }): Promise<NativeControlDocument | null>;

  /**
   * Persist the original app preference for native startup and Android 12+ system splash.
   * Call after settings hydration and whenever the preference changes. Resolves after
   * the durable native cache and platform mode update; repeated modes are no-ops.
   */
  syncSplashTheme(mode: "light" | "dark" | "system"): Promise<void>;
  setScreenOrientation?(mode: "portrait" | "landscape" | "unspecified"): Promise<boolean>;
  /** System bars, display cutout, and the cutout's vertical span, in density-independent pixels. */
  getSystemBarInsets?(): Promise<NativeSystemBarInsets>;

  // ---- Tailnet dev-server WebView loopback proxy + screenshot capture -----------------
  devPreviewStart?(
    targetOrigin: string,
    expectedSpkiB64: string,
    previewId: string,
    previewToken: string,
    initialPath: string,
  ): Promise<{ localSessionId: string; localOrigin: string; bootstrapUrl: string; port: number }>;
  devPreviewStop?(localSessionId: string): Promise<boolean>;
  devPreviewStopAll?(): Promise<boolean>;
  captureDevPreviewScreenshot?(): Promise<{
    uri: string;
    width: number;
    height: number;
    byteLength: number;
    mediaType: "image/jpeg";
  }>;

  // ---- Tailnet Mac computer stream loopback proxy (bot/v1/computer; optional on older APKs)
  botComputerStreamStart?(
    tailnetUrl: string,
    expectedSpkiB64: string,
    sessionId: string,
    ticket: string,
    generation: NativePlatformGeneration | null,
    viewerHtml: string | null,
  ): Promise<{ localSessionId: string; localOrigin: string; bootstrapUrl: string; port: number }>;
  botComputerSnapshotStart?(
    tailnetUrl: string,
    expectedSpkiB64: string,
    sessionId: string,
    ticket: string,
    generation: NativePlatformGeneration | null,
  ): Promise<{ localSessionId: string }>;
  botComputerSnapshotPoll?(
    localSessionId: string,
    afterSeq: number,
  ): Promise<{
    status: "connecting" | "ready" | "closed";
    seq: number;
    width?: number;
    height?: number;
    timestampMs?: number;
    unchanged?: boolean;
    jpegBase64?: string;
    closeCode?: number;
    closeReason?: string;
  }>;
  botComputerStreamStop?(localSessionId: string): Promise<boolean>;
  botComputerStreamStopAll?(): Promise<boolean>;

  bindKeyboardMotion?(tag: number, enabled: boolean): Promise<void>;
  performHaptic?(kind: "selection" | "light" | "success" | "error"): Promise<boolean>;
  setBackPreview?(enabled: boolean): Promise<void>;

  // ---- pinned transport (contracts/transport.ts) -------------------------------------
  /** HTTPS GET/POST over a TLS connection whose peer SPKI must equal `expectedSpkiB64`. */
  request(
    url: string,
    expectedSpkiB64: string,
    method: string,
    headers: Record<string, string>,
    body: string | null,
    requestId: number
  ): Promise<NativeHttpResponse>;
  cancelRequest(requestId: number): Promise<void>;
  /** Starts a pinned WSS connection; lifecycle arrives via `onSocketEvent` using `socketId`. */
  openSocket(url: string, expectedSpkiB64: string, socketId: number): Promise<null>;
  sendSocket(socketId: number, text: string): Promise<null>;
  closeSocket(socketId: number, code: number, reason: string): Promise<null>;

  // ---- app-local userspace network node (independent of bridge bindings) ------------
  tailnetStatus(): Promise<TailnetSnapshot>;
  tailnetProbePath?(socketId: number): Promise<{ path: string; latencyMs: number } | null>;
  tailnetStart(): Promise<TailnetSnapshot>;
  tailnetRestart?(): Promise<TailnetSnapshot>;
  tailnetStartWithAuthKey(authKey: string, hostname: string): Promise<TailnetSnapshot>;
  tailnetLogin(): Promise<TailnetSnapshot>;
  tailnetStop(): Promise<TailnetSnapshot>;
  tailnetLogout(): Promise<TailnetSnapshot>;

  // ---- browser account authorization (loopback callback, no token in native events) ---
  startAccountLogin(state: string): Promise<{ redirectUri: string }>;
  waitForAccountLogin(): Promise<string>;
  cancelAccountLogin(): Promise<void>;

  // ---- device identity (contracts/crypto.ts) -----------------------------------------
  ensureIdentity(): Promise<NativeDeviceIdentity>;
  getIdentity(): Promise<NativeDeviceIdentity | null>;
  deleteIdentity(): Promise<null>;
  /** base64url(raw 64-byte Ed25519 signature) over the UTF-8 signing-context text. */
  signText(context: string): Promise<string>;
  verifyText(
    publicKeyB64url: string,
    context: string,
    signatureB64url: string
  ): Promise<boolean>;
  /** base64url-encoded random bytes (JS adapter decodes to Uint8Array). */
  randomBytes(length: number): Promise<string>;

  // ---- app build info + APK update (contracts/update.ts, protocol §15) ----------------
  getAppBuildInfo(): Promise<NativeAppBuildInfo>;
  requestUpdateManifest(): Promise<{ status: number; body: string }>;
  /** Streams from the configured Gateway, verifies sha256+size, returns the cached path. */
  downloadUpdateApk(
    fileUrl: string,
    expectedSha256: string,
    expectedSizeBytes: number
  ): Promise<NativeDownloadedApk>;
  getUpdateDownloadState(): Promise<NativeUpdateDownloadState | null>;
  /** Rechecks SHA-256/size; permission settings may open with ERR_UPDATE_INSTALL_PERMISSION. */
  installUpdateApk(path: string): Promise<null>;
  clearUpdateFiles(): Promise<null>;

  // ---- device tool kernel (protocol §5.12, src/device/executor.ts) --------------------
  /** Per-tool platform states (fs roots, media/calendar permission). */
  devicePermissionStates(): Promise<Array<{ id: string; v: number; state: string; granted?: string[] }>>;
  /** Expo getPermissions metadata; does not request or grant any source access. */
  deviceSystemPermissionStates(): Promise<NativeDeviceSystemPermission[]>;
  /** Best-effort permission page with this App's details page as fallback. */
  deviceControlOpenPermissionSettings(capabilityId: "media" | "calendar"): Promise<void>;
  /** Requests missing runtime permission when re-askable; JS re-reads states on resume. */
  ensureDevicePermission(permission: string): Promise<boolean>;
  /** Entries include a canonical logical path, reusable by deviceFsRead/deviceFsWrite. */
  deviceFsList(root: string, max: number): Promise<Array<{ name: string; path?: string; kind: string; bytes?: number }>>;
  deviceFsRead(path: string, offset: number, maxBytes: number): Promise<{ data: string; bytes: number; eof: boolean }>;
  deviceFsWrite(path: string, dataBase64: string, append: boolean): Promise<{ bytes: number }>;
  /** Recent MediaStore metadata (protocol §5.12.5 photos **and** video clips). */
  deviceMediaRecent(limit: number, days?: number): Promise<Array<Record<string, unknown>>>;
  deviceCalendarUpcoming(days: number, max: number): Promise<Array<Record<string, unknown>>>;
  // ---- SAF tree grants (D2, docs/shared/protocol.md §5.12 / android research §1.2) ------------
  /** Opens ACTION_OPEN_DOCUMENT_TREE; resolves `{ uri, flags }`, or null on cancel. */
  safPickTree(): Promise<NativeSafTree | null>;
  /**
   * Persists the picked grant using the flags the picker actually returned; only the
   * READ/WRITE bits are persisted, so a read-only pick never keeps WRITE (读写分离).
   */
  safPersistTree(treeUri: string, flags: number): Promise<boolean>;
  /** Drops one persisted tree grant. */
  safReleaseTree(treeUri: string): Promise<boolean>;
  // ---- T0 deterministic skills (D3, src/agent/skills.ts) — zero-permission Intents ----
  openCalendarDraft(title: string, beginMs?: number, endMs?: number, note?: string): Promise<boolean>;
  openSmsDraft(phoneNumber: string, body: string): Promise<boolean>;
  openDeepLink(url: string): Promise<boolean>;

  // ---- platform API transport (contracts/platform-transport.ts, phase C item 16) ------
  /**
   * Build/replace the ONE independent system-network HTTPS client for
   * `origin` (a single public FQDN). Business bridge pinning is never reused. Resolves the
   * initial zeroed generation; call again only to reconfigure the origin/boot.
   */
  platformTransportConfigure(origin: string, bootId: string): Promise<NativePlatformGeneration>;
  platformTransportGeneration(): Promise<NativePlatformGeneration>;
  platformTransportBumpConnection(): Promise<NativePlatformGeneration>;
  platformTransportBumpTask(): Promise<NativePlatformGeneration>;
  platformTransportBumpAll(): Promise<NativePlatformGeneration>;
  /** Adopt a JS-owned generation into the native fence (monotonic; never lowers). */
  platformTransportSetGeneration(generation: NativePlatformGeneration): Promise<NativePlatformGeneration>;
  platformTransportCancelAll(): Promise<void>;
  platformTransportCancel(requestId: number): Promise<void>;
  platformTransportDispose(): Promise<void>;
  /**
   * Send one platform-API request. `credentialToken` is the bearer for `/api/v1/auth/*`; the two
   * trust paths must pass null. Proof/keyset headers ride in `headers`. Any 3xx is an error, never
   * followed; a stale generation aborts before the body is read.
   */
  platformRequest(
    path: string,
    method: string,
    body: string | null,
    credentialToken: string | null,
    headers: Record<string, string> | null,
    options: NativePlatformFenceRecord & { requestId: number; timeoutMs: number }
  ): Promise<NativePlatformResponse>;

  // ---- public WSS transport for `/bot/v1` (ADR-1 / ADR-6; optional on older APKs) -----
  publicWssOpen?(
    url: string,
    socketId: number,
    generation: NativePlatformGeneration,
    headers: Record<string, string> | null
  ): Promise<null>;
  publicWssSend?(socketId: number, text: string): Promise<null>;
  publicWssClose?(socketId: number, code: number, reason: string): Promise<null>;
  publicWssCloseAll?(): Promise<null>;

  // ---- platform secure store (contracts/storage.ts KeyValueStore, phase C item 16) -----
  /** Android Keystore AES-GCM + AtomicFile store; durable on resolve, failures always reject. */
  platformSecureGet(key: string): Promise<string | null>;
  commitDispatchLocks(oldRaw: string | null, oldGuard: string | null, raw: string, digest: string): Promise<void>;
  platformSecureSet(key: string, value: string): Promise<void>;
  platformSecureDelete(key: string): Promise<void>;
  platformSecureKeys(prefix: string): Promise<string[]>;

  // ---- platform notification scope lifecycle + inbox (phase C item 19) -----------------
  platformNotificationsSetLogin?(loginKey: string | null): boolean;
  platformNotificationsRebindScopeForLogin?(scope: NativePlatformScopeRecord, fence: NativePlatformFenceRecord, loginKey: string): Promise<boolean>;
  platformNotificationsBindScopeForLogin?(scope: NativePlatformScopeRecord, fence: NativePlatformFenceRecord, loginKey: string): Promise<boolean>;
  platformNotificationsCancel?(scope: NativePlatformScopeRecord, fence: NativePlatformFenceRecord, id: string): Promise<boolean>;
  platformNotificationsBindScope(scope: NativePlatformScopeRecord, fence: NativePlatformFenceRecord): Promise<boolean>;
  platformNotificationsClearScope(): Promise<boolean>;
  platformNotificationsActiveScope(): Promise<NativePlatformScopeRecord | null>;
  platformNotificationsRetireScope(scope: NativePlatformScopeRecord, categories: string[]): Promise<NativePlatformRetirementOutcome>;
  platformNotificationsUnbindScope(scope: NativePlatformScopeRecord, fence: NativePlatformFenceRecord): Promise<boolean>;
  platformNotificationsRetireSession(scope: NativePlatformScopeRecord, fence: NativePlatformFenceRecord, sessionId: string): Promise<boolean>;
  platformNotificationsHeadlessDecision(
    origin: "FRESH_START" | "COLD_START" | "HEADLESS_TASK" | "NOTIFICATION_ACTION" | "BOOT_RECOVERY",
    scope: NativePlatformScopeRecord | null,
    fence: NativePlatformFenceRecord | null,
    bootId: string,
    credentialsAvailable: boolean,
    deviceLocked: boolean,
    actionRequiresUserPresence: boolean
  ): Promise<NativePlatformHeadlessDecision>;
  platformNotificationsInbox(scope: NativePlatformScopeRecord): Promise<NativePlatformInboxRecord[]>;
  platformNotificationsRecord(
    scope: NativePlatformScopeRecord,
    fence: NativePlatformFenceRecord,
    record: { recordId: string; kind: string; sessionId?: string; actionIds?: string[]; createdAt?: number; expiresAt?: number }
  ): Promise<boolean>;
  platformNotificationsMarkRetired(scope: NativePlatformScopeRecord, categories: string[]): Promise<boolean>;
  platformNotificationsClearRecords(scope: NativePlatformScopeRecord): Promise<boolean>;
}

export type DshMobileNativeEvents = {
  onDefaultNetworkChanged: () => void;
  onSpeechEvent: (event: SpeechNativeEvent) => void;
  onNotificationAction: (action: NativeNotificationAction | NativeApprovalHint) => void;
  onBackgroundState: (snapshot: NativeBackgroundState) => void;
  onSocketEvent: (event: NativeSocketEvent) => void;
  onPersonalSocketEvent: (event: PersonalSocketEvent) => void;
  onPublicWssEvent: (event: NativePublicWssEvent) => void;
  onUpdateDownloadEvent: (snapshot: NativeUpdateDownloadState) => void;
};

/**
 * A native module instance is an event emitter (Expo runtime) plus the module functions.
 * `NativeModule` from `expo` is a constructor type, so the instance surface is typed through
 * `EventEmitter<TEventsMap>` instead.
 */
export type DshMobileNativeModule = EventEmitter<DshMobileNativeEvents> & DshMobileNativeApi;

let cachedModule: DshMobileNativeModule | null = null;

/**
 * Returns the linked native module, or throws a diagnostic error when the app was built
 * without the local module (e.g. Expo Go / a plain prebuild that skipped autolinking).
 */
export function getNativeModule(): DshMobileNativeModule {
  if (cachedModule !== null) return cachedModule;
  try {
    cachedModule = requireNativeModule<DshMobileNativeModule>("DshMobileNative");
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      "DshMobileNative native module is not linked into this build (" +
        detail +
        "). Build the app with `npx expo prebuild --platform android` + Gradle so " +
        "expo-modules-autolinking picks up apps/mobile/modules/dsh-mobile-native; " +
        "Expo Go cannot load local native modules."
    );
  }
  return cachedModule;
}

/** True when the current build contains the Android native module. */
export function isNativeModuleLinked(): boolean {
  try {
    getNativeModule();
    return true;
  } catch (error) {
    return false;
  }
}
