/**
 * App bootstrap (Lead-owned integration point).
 *
 * Wires the real platform pieces into the UI store dependency container
 * (`src/store/deps.ts`):
 *   native module → pinned TLS transport + Ed25519 device crypto (private key
 *                   never leaves Android secure storage)
 *   expo-secure-store → host bindings + settings
 *   protocol client → AppClient facade (`src/protocol`)
 *   chat reducer → per-session S29 reducer (`src/chat`)
 *
 * The ClientEvents object handed to the protocol client fans out to every
 * subscriber (UI store, acceptance self-test, diagnostics). Screens never talk
 * to transports, frame types or the native module directly.
 */
import type { AppClient, ClientEvents } from "./contracts/client.ts";
import { Alert, Linking, Platform } from "react-native";
import { createNotificationRuntime } from "./native/notification-runtime.ts";
import { createAppDiagnostics, observeDiagnosticClient } from "./native/diagnostics-integration.ts";
import type { DiagnosticsRuntime } from "./contracts/diagnostics.ts";
import * as ExpoCrypto from "expo-crypto";
import type { KeyValueStore } from "./contracts/storage.ts";
import type { ApkUpdateBridge } from "./contracts/update.ts";
import type { AppDependencies, RunSelfTestRow } from "./store/deps.ts";
import { createChatReducer } from "./chat/index.ts";
import { createAppClient, pairWithQr, createPairingApi } from "./protocol/index.ts";
import { readAttachmentBytes } from "./attachments/picker.ts";
import { DeliverableCache } from "./preview/cache.ts";
import { createExpoCacheOps, deliverableCacheKey } from "./preview/expo-cache.ts";
import { DeviceExecutor, type WriteGate } from "./device/executor.ts";
import { authorizeDeviceKernel, createDeviceToolsApi, DeviceAuthorization } from "./device/authorization.ts";
import { createNativeDeviceKernel } from "./device/native-kernel.ts";
import { createControlService } from "./device/control-service.ts";
import { createNativeControlAdapter } from "./device/control-native.ts";
import { createControlAdministration, hostControlSourceId } from "./native/control-integration.ts";
import { invalidateLegacyControlAuthority } from "./native/control-migration.ts";
import type { DeviceControlRuntime } from "./contracts/control-runtime.ts";
import { LocalTaskOwnerController, type LocalResumeContext } from "./agent/task-owner.ts";
import { FilePolicyEngine, createFilePolicyStore, type FileGrant } from "./device/file-policy.ts";
import { availableSkills, matchSkillOffline, validateSkillArgs } from "./agent/skills.ts";
import { type AgentEvent, type AgentResult, type ModelTurnRequest } from "./agent/loop.ts";
import { createConversationStore, applyAssistantEvent, boundHistory, summarizeSkillResult } from "./agent/conversation.ts";
import { createCompatibleModel, createModelSettings, modelCapabilities, supportsModelImages } from "./agent/models.ts";
import { createDeepSeekAccount } from "./agent/account.ts";
import { createNativeSkillContext } from "./agent/context.ts";
import { createHostStore } from "./store/host-store.ts";
import { migrateToTailnet } from "./storage/tailnet-migration.ts";
import { createSecureStore } from "./storage/secure-store.ts";
import { createChatDraftStore } from "./store/chat-drafts.ts";
import { createAppConversationExport } from "./native/conversation-export.ts";
import { createNativeSpeechInput } from "./speech/native.ts";
import { createPluginClipboard } from "./plugins/clipboard.ts";
import { createNativeTransport, createNativeCrypto, createNativeUpdateBridge, createNativeUpdateVerifier, createNativeTailnet, createNativePlatformTransport, createNativePlatformStore, createNativePlatformNotificationBridge } from "./native/index.ts";
import { getNativeModule } from "../modules/dsh-mobile-native/index.ts";
import { createPlatformAccountClient, type PlatformAccountClient } from "./agent/platform-account.ts";
import { platformSha256 } from "./agent/platform-verify.ts";
import { createPlatformNotificationRuntime, type PlatformNotificationRuntime } from "./native/platform-notification-runtime.ts";
import { resolvePlatformOrigin } from "./contracts/platform-transport.ts";
import { PlatformBusinessStore, type VerifiedPlatformBindingSource } from "./store/platform-business.ts";
import { runAcceptance, type AcceptanceOptions } from "./selftest.ts";
import { resolveAppVersion } from "./version.ts";

export const APP_PLATFORM = "android";

// Expo/Metro inlines EXPO_PUBLIC_* ONLY on direct dotted member references (`process.env.NAME`);
// a dynamic `globalThis.process.env[name]` lookup is left untouched and would leave configured
// builds unwired. Declare the minimal `process` shape the bundler-provided shim exposes.
declare const process: { env: Record<string, string | undefined> };

/**
 * Single configured platform Serve origin (`*.ts.net` FQDN, e.g.
 * `https://gateway.tailnet.ts.net`) — the normal build/ops configuration entry for the App-owned
 * platform account (phase C items 16-18). It is intentionally empty by default: with no configured
 * origin the platform account is left unwired and never falls back to an IP, a proxy, or the
 * bridge's pinned business route (contract §8 forbids public/IP/second-origin fallback).
 * Operators set both `EXPO_PUBLIC_PLATFORM_ORIGIN` (single `*.ts.net` Serve FQDN) and
 * `EXPO_PUBLIC_PLATFORM_ID` (platform authority id pinned against the keyset issuer) at build
 * configuration time; there is no runtime override.
 */
const PLATFORM_SERVE_ORIGIN = (process.env.EXPO_PUBLIC_PLATFORM_ORIGIN ?? "").trim();
const PLATFORM_AUTHORITY_ID = (process.env.EXPO_PUBLIC_PLATFORM_ID ?? "").trim();

/**
 * Android `Intent` grant flags, mirrored here because the flag mask travels across the
 * native bridge as a plain number. Source: `android.content.Intent`
 * (`FLAG_GRANT_READ_URI_PERMISSION` = 0x1, `FLAG_GRANT_WRITE_URI_PERMISSION` = 0x2).
 *
 * `safPickTree` reports the mask the picker *actually* granted; these are used to
 * decide the real ro/rw mode and to clip what gets persisted.
 */
const FLAG_GRANT_READ_URI_PERMISSION = 0x1;
const FLAG_GRANT_WRITE_URI_PERMISSION = 0x2;

type EventListener = Partial<ClientEvents>;

/** Fan-out used by the protocol client so several consumers observe one stream. */
function createEventHub(): { events: ClientEvents; subscribe(handlers: EventListener): () => void } {
  const listeners = new Set<EventListener>();
  const dispatch = (invoke: (handlers: EventListener) => void): void => {
    for (const handlers of [...listeners]) {
      try {
        invoke(handlers);
      } catch {
        // A broken UI listener must never break connectivity or the self test.
      }
    }
  };
  const events: ClientEvents = {
    onConnectionDiagnostic: (value) => dispatch((h) => h.onConnectionDiagnostic?.(value)),
    onRpcDiagnostic: (value) => dispatch((h) => h.onRpcDiagnostic?.(value)),
    onNotification: (frame) => dispatch((h) => h.onNotification?.(frame)),
    onPendingReconciled: (list) => dispatch((h) => h.onPendingReconciled?.(list)),
    onSessionsReconciled: (items) => dispatch((h) => h.onSessionsReconciled?.(items)),
    onPhase: (phase) => dispatch((h) => h.onPhase?.(phase)),
    onEvent: (frame) => dispatch((h) => h.onEvent?.(frame)),
    onAssistant: (frame) => dispatch((h) => h.onAssistant?.(frame)),
    onSubEnd: (frame) => dispatch((h) => h.onSubEnd?.(frame)),
    onApproval: (frame) => dispatch((h) => h.onApproval?.(frame)),
    onQuestion: (frame) => dispatch((h) => h.onQuestion?.(frame)),
    onInteractionClosed: (frame) => dispatch((h) => h.onInteractionClosed?.(frame)),
    onBindingRevoked: (frame) => dispatch((h) => h.onBindingRevoked?.(frame)),
    onBye: (frame) => dispatch((h) => h.onBye?.(frame)),
    onResyncRequired: (sessionId, reason) => dispatch((h) => h.onResyncRequired?.(sessionId, reason)),
    onAssistantRebaseline: (sessionId, attemptId, reason) =>
      dispatch((h) => h.onAssistantRebaseline?.(sessionId, attemptId, reason)),
  };
  return {
    events,
    subscribe(handlers: EventListener): () => void {
      listeners.add(handlers);
      return () => {
        listeners.delete(handlers);
      };
    },
  };
}

/**
 * The version this build reports, read from the platform.
 *
 * Deliberately not a literal: 关于, the drawer footer and the handshake must agree
 * with the installed APK, which is what the update check compares (`version.ts`).
 * A build that cannot ask the platform still gets the pinned fallback — this must
 * never be the reason bootstrap fails.
 */
async function readInstalledAppVersion(update: ApkUpdateBridge): Promise<string> {
  try {
    return resolveAppVersion((await update.getBuildInfo()).versionName);
  } catch {
    return resolveAppVersion(undefined);
  }
}

/**
 * Build the runtime dependency container. Async because the device identity is
 * created/loaded from Android secure storage on first launch.
 */
export async function createAppDependencies(options: {
  verifiedPlatformBindingSource?: VerifiedPlatformBindingSource;
} = {}): Promise<AppDependencies> {
  const transport = createNativeTransport();
  const crypto = createNativeCrypto();
  // Ensure the device identity exists before the first pairing flow so the UI
  // can show the device id/fingerprint and pairing never blocks on keygen.
  const deviceIdentity = await crypto.ensureIdentity();

  // Created once: the update bridge is both the version source below and the
  // store's APK self-update seam (docs/shared/protocol.md §15).
  const update = createNativeUpdateBridge();
  const appVersion = await readInstalledAppVersion(update);

  const settingsStore: KeyValueStore = createSecureStore("dsh-mobile/settings/v1/");
  const nativeModule = getNativeModule();
  const controlStorage = createSecureStore("dsh-mobile/control-authority/v2/");
  const cacheOps = createExpoCacheOps();
  await migrateToTailnet({
    settings: createSecureStore("dsh-mobile/settings/v1/", { strict: true }),
    legacyHosts: createSecureStore("dsh-mobile/hosts/v1/", { strict: true }),
    legacyPartitions: [createSecureStore("dsh-mobile/chat-drafts/v1/", { strict: true }), createSecureStore("dsh-mobile/chat-reading/v1/", { strict: true })],
    control: createSecureStore("dsh-mobile/control-authority/v2/", { strict: true }),
    revokeTask: (taskId) => nativeModule.deviceControlRevokeTask(taskId),
    clearCache: () => { if (!cacheOps.clearAll) throw new Error("缓存清理不可用"); return cacheOps.clearAll(); },
  });
  const hostStore = createHostStore(createSecureStore("dsh-mobile/tailnet/v2/hosts/"));
  const hub = createEventHub();

  let client: AppClient | null = null;
  const logger = (line: string): void => {
    // Never log frames, tokens, pairing codes or key material.
    console.log("[app] " + line);
  };
  client = createAppClient({
    transport,
    crypto,
    store: settingsStore,
    events: hub.events,
    appVersion,
    platform: APP_PLATFORM,
    logger,
  });

  // App-owned platform account (phase C items 16-18): a SEPARATE account from the DeepSeek
  // assistant OAuth below. Wired only when a single Serve origin is configured; it gets its own
  // independent system-CA transport (never the bridge pin) and Keystore-backed store, and a fresh
  // per-launch boot fence so a response from a previous boot can never commit to this session.
  let platformAccount: PlatformAccountClient | undefined;
  let platformNotifications: PlatformNotificationRuntime | undefined;
  let platformBusiness: PlatformBusinessStore | undefined;
  if (PLATFORM_SERVE_ORIGIN !== "" && PLATFORM_AUTHORITY_ID !== "") {
    try {
      const platformOrigin = resolvePlatformOrigin(PLATFORM_SERVE_ORIGIN, false).origin;
      const platformBootId = ExpoCrypto.randomUUID();
      // Platform-scoped native notifications (item 19). The durable retirement hook runs on
      // logout/switch BEFORE the account client deletes local scope state (fail closed).
      const notifications = createPlatformNotificationRuntime({ bridge: createNativePlatformNotificationBridge() });
      await notifications.init();
      const platformClient = createPlatformAccountClient({
        transport: await createNativePlatformTransport({ origin: platformOrigin, bootId: platformBootId }),
        crypto,
        store: createNativePlatformStore(),
        origin: platformOrigin,
        platformId: PLATFORM_AUTHORITY_ID,
        bootId: platformBootId,
        // Hermes has no `crypto.subtle` (device-verified on app-release.apk): the protocol default
        // would throw while computing the device-key fingerprint, silently unwiring platform.
        sha256: platformSha256,
        onInvalidated: () => platformBusiness?.disconnect(),
        onScopeRetired: async (scope) => {
          const retired = await notifications.retire(scope);
          if (!retired.completed) throw new Error("Platform notification retirement did not complete");
        },
      });
      // Local-only hydration of the persisted session/scope/trust/time; never a network call.
      const initialized = await platformClient.init();
      if (!initialized.ok) {
        // Report the failing phase instead of a generic message so device logs are actionable.
        throw new Error("Platform account state could not be recovered: " + initialized.error);
      }
      platformBusiness = new PlatformBusinessStore({
        account: platformClient,
        platformId: PLATFORM_AUTHORITY_ID,
        platformOrigin,
        crypto,
        transport,
        ...(options.verifiedPlatformBindingSource ? { resolveBinding: options.verifiedPlatformBindingSource } : {}),
      });
      platformAccount = platformClient;
      platformNotifications = notifications;
    } catch {
      // Invalid origin config: leave the platform account unwired rather than silently falling
      // back. The UI reports it as unavailable; no ad-hoc proxy or public origin is introduced.
      platformAccount = undefined;
      platformNotifications = undefined;
    }
  }

  // Device tool channel (protocol §5.12): the executor runs bridge-dispatched
  // calls against the native kernel and reports outcomes over the same socket.
  // L2 file policy (需求① 读写分离): SAF/appdir grants + write tickets.
  const legacyFileStore = createFilePolicyStore(settingsStore);
  const filePolicy = new FilePolicyEngine(legacyFileStore);
  const writeGate: WriteGate = {
    confirmWrite: (path, bytes, options) =>
      new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (allowed: boolean) => {
          if (settled) return;
          settled = true;
          options?.signal?.removeEventListener("abort", cancel);
          resolve(allowed);
        };
        const cancel = () => finish(false);
        if (options?.signal?.aborted) { finish(false); return; }
        options?.signal?.addEventListener("abort", cancel, { once: true });
        const mode = options?.append ? "追加到文件末尾" : "写入文件（已有文件将被覆盖）";
        Alert.alert("确认写入手机文件", `${mode}\n${path}\n${bytes} 字节${options?.preview ? "\n内容预览：\n" + options.preview : ""}`, [
          { text: "拒绝", style: "cancel", onPress: () => finish(false) },
          { text: "允许", style: "destructive", onPress: () => finish(true) },
        ], { cancelable: true, onDismiss: cancel });
      }),
    resolveWrite: (path, bytes) => filePolicy.resolveWrite(path, bytes),
    approveWrite: (grantId, targetPrefix) => filePolicy.approveWrite(grantId, targetPrefix),
    consumeTicket: (ticketId, target) => filePolicy.consumeTicket(ticketId, target),
  };
  const deviceAuthorization = new DeviceAuthorization(settingsStore);
  await invalidateLegacyControlAuthority(deviceAuthorization, legacyFileStore);
  const platformKernel = createNativeDeviceKernel(nativeModule);
  const controlService = await createControlService({
    storage: controlStorage,
    native: createNativeControlAdapter(nativeModule, { platformKernel }),
    id: () => ExpoCrypto.randomUUID(),
  });
  const control = await createControlAdministration({
    service: controlService, native: nativeModule, hostStore, client, platform: platformKernel,
    migrationPending: async () => (await filePolicy.listGrants()).length > 0,
    migrationDirectories: async () => {
      const [grants, states] = await Promise.all([filePolicy.listGrants(), platformKernel.toolStates()]);
      const roots = states.filter((row) => row.id === "fs.read" && (row.state === "granted" || row.state === "partial")).flatMap((row) => row.granted ?? []);
      return grants.map((grant) => ({ displayName: grant.displayName, mode: grant.mode, available: roots.includes(grant.treeUri ?? grant.absPath ?? "") }));
    },
  });
  (client as AppClient & { deviceControlRuntime: DeviceControlRuntime }).deviceControlRuntime = control.runtime;
  // Removing a paired source takes effect on this phone, even while that host is offline.
  const removeHost = hostStore.remove.bind(hostStore);
  hostStore.remove = async (hostId) => {
    const host = await hostStore.get(hostId);
    if (host) {
      await controlService.registerSource({ sourceId: hostControlSourceId(host), kind: "host", displayName: host.hostName });
      await controlService.setSourceEnabled(hostControlSourceId(host), false);
    }
    await removeHost(hostId);
  };
  const deviceKernel = authorizeDeviceKernel(platformKernel, deviceAuthorization);
  const deviceExecutor = new DeviceExecutor(
    deviceKernel,
    { sendDeviceResult: (input) => client!.sendDeviceResult?.(input) },
    (line) => console.log("[device] " + line),
    writeGate,
    // Read side of L2 (读写分离): every fs/media read re-checks the policy so a
    // revoked grant stops reads too, not just writes. `resolveRead` never returns
    // `needs-confirm`, so any non-allow decision is a denial.
    {
      resolveRead: async (target: string) => {
        const decision = await filePolicy.resolveRead(target);
        if (decision.kind === "allow") return { kind: "allow" as const };
        return { kind: "deny" as const, reason: decision.kind === "deny" ? decision.reason : "read-not-granted" };
      },
    },
  );
  (client as unknown as { deviceExecutor: unknown }).deviceExecutor = deviceExecutor;
  const deviceTools = createDeviceToolsApi({
    client,
    platform: platformKernel,
    kernel: deviceKernel,
    authorization: deviceAuthorization,
    ensurePermission: (permission) => nativeModule.ensureDevicePermission(permission),
    // App-owned files need an L2 grant as well as an independent list/read switch.
    onGrant: async (toolId, scope) => {
      if ((toolId !== "fs.list" && toolId !== "fs.read") || scope !== toolId + ":*") return;
      const roots = (await platformKernel.toolStates()).find((row) => row.id === toolId)?.granted ?? [];
      for (const absPath of roots.filter((root) => !root.startsWith("content://"))) {
        await filePolicy.addGrant({ displayName: "应用目录", absPath, mode: "ro", source: "appdir", expiresAt: null });
      }
    },
  });
  deviceTools.saf = {
      pick: async (writable: boolean) => {
        const picked = await nativeModule.safPickTree();
        // Cancel and "no persistable grant" both land here; nothing to record.
        if (picked === null) return null;
        const canWrite = writable && (picked.flags & FLAG_GRANT_WRITE_URI_PERMISSION) !== 0;
        // Persist exactly the READ/WRITE bits that are actually held; drop WRITE when
        // the caller asked for read-only or the picker never granted it.
        const persistFlags =
          (picked.flags & FLAG_GRANT_READ_URI_PERMISSION) |
          (canWrite ? FLAG_GRANT_WRITE_URI_PERMISSION : 0);
        await nativeModule.safPersistTree(picked.uri, persistFlags);
        const treeUri = picked.uri;
        const mode = canWrite ? "rw" : "ro";
        const label = decodeURIComponent(treeUri.split(":").pop() ?? "文件夹");
        const grant = await filePolicy.addGrant({
          // Label follows the real mode, not the requested one.
          displayName: label + (canWrite ? "（可写）" : "（只读）"),
          treeUri,
          mode,
          source: "saf",
          expiresAt: null,
        });
        return grant;
      },
      release: async (grantId: string) => {
        const grants = await filePolicy.listGrants();
        const grant = grants.find((row) => row.grantId === grantId);
        await filePolicy.revokeGrant(grantId);
        if (grant?.treeUri !== undefined) await nativeModule.safReleaseTree(grant.treeUri);
        await deviceTools.refresh();
      },
      grants: () => filePolicy.listGrants().then((rows) => rows.filter((row) => row.source === "saf")),
  };

  const pairing = (() => {
    const base = createPairingApi();
    return {
      parse: base.parse,
      manualTarget: base.manualTarget,
      // Bind platform transport/crypto here: screens only pass the target.
      claim: (target: import("./contracts/client.ts").PairingTarget) =>
        pairWithQr({ uri: target.uri, transport, crypto, platform: APP_PLATFORM, appVersion, logger }),
    };
  })();

  let diagnostics: DiagnosticsRuntime | undefined;
  const notifications = typeof nativeModule.syncBackgroundState === "function" && typeof nativeModule.showNotification === "function"
    ? createNotificationRuntime({
      primary: client, subscribePrimary: hub.subscribe, hostStore, storage: settingsStore, control: control.api,
      createClient(events) {
        const observer = createAppClient({ transport, crypto, store: settingsStore, events: diagnostics ? observeDiagnosticClient(events, diagnostics) : events, appVersion, platform: APP_PLATFORM, logger });
        (observer as AppClient & { deviceControlRuntime: DeviceControlRuntime }).deviceControlRuntime = control.runtime;
        return observer;
      },
      presenter: {
        syncBackgroundState: (value) => nativeModule.syncBackgroundState(value),
        notificationPermission: () => nativeModule.notificationPermission(),
        requestNotificationPermission: () => nativeModule.requestNotificationPermission(),
        openNotificationSettings: () => nativeModule.openNotificationSettings(),
        openBackgroundSettings: () => nativeModule.openBackgroundSettings(),
        ...(typeof nativeModule.getBackgroundGuide === "function" ? { getBackgroundGuide: () => nativeModule.getBackgroundGuide!() } : {}),
        ...(typeof nativeModule.openBackgroundGuideStep === "function" ? { openBackgroundGuideStep: (step: "autostart" | "battery" | "app_details") => nativeModule.openBackgroundGuideStep!(step) } : {}),
        showNotification: (value) => nativeModule.showNotification(value),
        cancelNotification: (id) => nativeModule.cancelNotification(id),
        drainNotificationActions: () => nativeModule.drainNotificationActions(),
        ackNotificationActions: (ids) => nativeModule.ackNotificationActions(ids),
        subscribeActions(listener) { const subscription = nativeModule.addListener("onNotificationAction", listener); return () => subscription.remove(); },
      },
    }) : undefined;

  diagnostics = createAppDiagnostics({ client, hostStore, appVersion, control: controlService,
    native: nativeModule, notifications, subscribePrimary: hub.subscribe });
  let dependencies: AppDependencies;
  const runSelfTest = (options?: AcceptanceOptions): Promise<RunSelfTestRow[]> =>
    runAcceptance(dependencies, options ?? {});
  dependencies = {
    client,
    hostStore,
    pairing,
    crypto,
    createChatReducer,
    settingsStore,
    chatDrafts: createChatDraftStore(createSecureStore("dsh-mobile/tailnet/v2/chat-drafts/")),
    chatReadingStore: createSecureStore("dsh-mobile/tailnet/v2/chat-reading/"),
    conversationExport: createAppConversationExport(nativeModule),
    speech: createNativeSpeechInput(nativeModule),
    pluginClipboard: createPluginClipboard(nativeModule),
    subscribeClientEvents: hub.subscribe,
    runSelfTest,
    // Only platform seam for attachments: the store stays React/Expo-free.
    readAttachmentBytes,
    // Deliverable preview (protocol §5.11): platform seam for the byte cache.
    deliverablePreview: {
      cache: new DeliverableCache(cacheOps),
      cacheKey: deliverableCacheKey,
    },
    deviceTools,
    deviceControl: control.api,
    ...(notifications ? { notifications } : {}),
    ...(platformAccount ? { platformAccount } : {}),
    ...(platformNotifications ? { platformNotifications } : {}),
    ...(platformBusiness ? { platformBusiness } : {}),
    diagnostics,
    // On-device assistant (需求③): T0 offline + T2 cloud over one skill table.
    localAssistant: (() => {
      const skillContext = createNativeSkillContext(nativeModule, deviceKernel, deviceExecutor);
      const models = createModelSettings(settingsStore);
      const account = createDeepSeekAccount({
        store: settingsStore,
        callback: {
          start: (state) => nativeModule.startAccountLogin(state),
          waitForCallback: () => nativeModule.waitForAccountLogin(),
          cancel: () => nativeModule.cancelAccountLogin(),
        },
        randomToken: () => nativeModule.randomBytes(32),
        sha256Base64url: async (value) => (await ExpoCrypto.digestStringAsync(
          ExpoCrypto.CryptoDigestAlgorithm.SHA256, value, { encoding: ExpoCrypto.CryptoEncoding.BASE64 },
        )).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
        deviceId: async () => {
          const key = "dsh-mobile/agent/account-device-id";
          const existing = await settingsStore.get(key);
          if (existing !== null) return existing;
          const id = ExpoCrypto.randomUUID();
          await settingsStore.set(key, id);
          return id;
        },
        openBrowser: (url) => Linking.openURL(url),
        appVersion, osVersion: String(Platform.Version),
      });
      const conversation = createConversationStore(settingsStore);
      const resumeListeners = new Set<(context: LocalResumeContext) => void>();
      let lastCloud: { input: string; confirm: (skillId: string, summary: string, signal?: AbortSignal) => Promise<boolean>; options: { signal?: AbortSignal; history?: ModelTurnRequest["messages"]; onEvent?: (event: AgentEvent) => void } } | undefined;
      let lastOffline: { skillId: string; args: Record<string, unknown> } | undefined;
      let persistence: Promise<void> = Promise.resolve();
      let ownerEpoch = 0;
      const persist = (change: (value: Awaited<ReturnType<typeof conversation.load>>) => Awaited<ReturnType<typeof conversation.load>>) => {
        const next = persistence.then(async () => { await conversation.save(change(await conversation.load())); });
        persistence = next.catch(() => logger("assistant history persistence failed"));
        return next;
      };
      const notifyResume = (context: LocalResumeContext) => { for (const listener of resumeListeners) { try { listener(context); } catch { /* UI cannot alter ownership. */ } } };
      const controller = new LocalTaskOwnerController({
        service: controlService, deviceId: deviceIdentity.deviceId, createId: () => ExpoCrypto.randomUUID(),
        onError: (error) => { logger("local continuation failed"); void persist((value) => ({ ...value, entries: [...value.entries, { id: ExpoCrypto.randomUUID(), role: "error", text: error instanceof Error ? error.message : "手机任务续接失败" }] })); },
        onResume: async (context) => {
          const resumeEpoch = ownerEpoch;
          if (!controller.isCurrent(context.taskId)) return;
          if (lastOffline && context.reason === "user_resume") {
            // A resumed task must not replay an old offline action automatically.
            await persist((value) => ownerEpoch !== resumeEpoch ? value : ({ ...value, entries: [...value.entries, { id: ExpoCrypto.randomUUID(), role: "assistant", text: "任务已恢复。暂停前的操作未重放，请核对当前状态后明确发起下一步。" }] }));
          } else if (lastOffline) {
            const skill = skillsById.get(lastOffline.skillId);
            if (skill) {
              const result = await controller.executeSkill(skill, lastOffline.args, skillContext);
              const summary = summarizeSkillResult(skill.id, result);
              await persist((value) => ownerEpoch !== resumeEpoch ? value : ({ ...value, entries: [...value.entries, { id: ExpoCrypto.randomUUID(), role: "action", name: skill.id, text: skill.title, status: summary.status, detail: summary.text }] }));
              await controller.finishIfIdle();
            }
          } else if (lastCloud) await runCloudOwned(lastCloud.input, lastCloud.confirm, { ...lastCloud.options, signal: undefined }, context.taskId);
          if (resumeEpoch === ownerEpoch) notifyResume(context);
        },
      });
      const skills = availableSkills(controller.context(skillContext));
      const skillsById = new Map(skills.map((skill) => [skill.id, skill]));
      const runCloudOwned = async (input: string, confirm: (skillId: string, summary: string, signal?: AbortSignal) => Promise<boolean>, options: {
        signal?: AbortSignal; history?: ModelTurnRequest["messages"]; onEvent?: (event: AgentEvent) => void;
      } = {}, resumeTaskId?: string): Promise<AgentResult> => {
        const epoch = resumeTaskId ? ownerEpoch : ++ownerEpoch;
        const turnId = "runtime:" + ExpoCrypto.randomUUID();
        let expectedTaskId = resumeTaskId;
        if (!resumeTaskId) {
          lastOffline = undefined; lastCloud = { input, confirm, options };
          expectedTaskId = (await controller.startGoal({ originInputId: ExpoCrypto.randomUUID(), input })).taskId;
          await persist((value) => ownerEpoch !== epoch || value.entries.at(-1)?.role === "user" && value.entries.at(-1)?.text === input ? value : ({ ...value, entries: [...value.entries, { id: turnId + ":user", role: "user", text: input }] }));
        }
        if (ownerEpoch !== epoch || !expectedTaskId || !controller.isCurrent(expectedTaskId)) throw new Error("device/cancelled");
        const config = await models.get();
        const credential = config.source === "account" ? await account.getToken() : await models.key(config);
        if (ownerEpoch !== epoch || !controller.isCurrent(expectedTaskId)) throw new Error("device/cancelled");
        if (!credential?.trim()) { await controller.cancel("missing_model_credentials"); throw new Error(config.source === "account" ? "请先登录 DeepSeek" : "请先配置模型服务的 API Key"); }
        controller.setImageSupport(supportsModelImages(config, modelCapabilities(config)));
        const callModel = createCompatibleModel({ config, credential, capabilities: modelCapabilities(config), resolveArtifact: controller.artifactResolver(),
          ...(config.source === "account" ? { onUnauthorized: () => account.rejectToken(credential) } : {}),
        });
        try {
          const result = await controller.run({ skills, context: skillContext, callModel, signal: options.signal, history: options.history, expectedTaskId,
            onHistory: (history) => { void persist((value) => ownerEpoch !== epoch ? value : ({ ...value, history: boundHistory(history) })); },
            onEvent: (event) => { void persist((value) => ownerEpoch !== epoch ? value : ({ ...value, entries: applyAssistantEvent(value.entries, event, turnId) })).then(() => { if (ownerEpoch === epoch) options.onEvent?.(event); }); },
            confirm: async (skill, args, signal) => confirm(skill.id, skill.summarize(args), signal ?? options.signal),
          });
          await persist((value) => ownerEpoch !== epoch ? value : ({ entries: [...value.entries, { id: turnId + ":result", role: "assistant", text: result.text || (result.pending ? "任务正在等待手机授权或操作结算。" : "本轮处理结束，请核对操作结果。") }], history: result.history }));
          return result;
        } catch (error) {
          await persist((value) => ownerEpoch !== epoch ? value : ({ ...value, entries: [...value.entries, { id: turnId + ":error", role: "error", text: error instanceof Error ? error.message : "手机助手执行失败" }] }));
          throw error;
        }
      };
      return {
        conversation,
        cancel: (reason?: string) => { ownerEpoch++; lastCloud = undefined; lastOffline = undefined; return controller.cancel(reason); },
        hasPending: () => controller.hasPending,
        subscribeResume: (listener: (context: LocalResumeContext) => void) => { resumeListeners.add(listener); return () => resumeListeners.delete(listener); },
        matchOffline(input: string) {
          const now = Date.now();
          const match = matchSkillOffline(input, now);
          if (match === null) return null;
          const mapped = match.skill.id === "photos.recent" ? { skillId: "device_media_search", args: { ...match.args, resourceId: "resource:media" } }
            : match.skill.id === "calendar.upcoming" ? { skillId: "device_calendar_read", args: { resourceId: "resource:calendar", days: match.args.days, limit: match.args.max } }
            : match.skill.id === "files.roots" ? { skillId: "device_task_status", args: {} } : null;
          if (!mapped) return null;
          const skill = skillsById.get(mapped.skillId)!;
          return { skillId: skill.id, title: skill.title, summary: skill.summarize(mapped.args), risk: skill.risk, args: mapped.args, policyManaged: true };
        },
        async runSkill(skillId: string, args: Record<string, unknown>, signal?: AbortSignal) {
          const skill = skillsById.get(skillId);
          if (skill === undefined) throw new Error("未知技能 " + skillId);
          const validation = validateSkillArgs(skill, args);
          if (!validation.ok) throw new Error(validation.error);
          signal?.throwIfAborted();
          ownerEpoch++;
          lastCloud = undefined; lastOffline = { skillId, args };
          await controller.startGoal({ originInputId: ExpoCrypto.randomUUID(), input: skill.summarize(args) });
          const result = await controller.executeSkill(skill, args, skillContext, signal);
          await controller.finishIfIdle();
          return result;
        },
        async getModelSettings() {
          return { ...(await models.get()), signedIn: await account.hasSession() };
        },
        saveModelSettings: async (...args: Parameters<typeof models.save>) => { ownerEpoch++; await controller.cancel("model_route_changed"); await models.save(...args); },
        signIn: account.signIn,
        cancelSignIn: account.cancelSignIn,
        signOut: async () => { ownerEpoch++; await controller.cancel("signed_out"); await account.signOut(); },
        clearApiKey: async () => { ownerEpoch++; await controller.cancel("credentials_removed"); await models.clearKey(); },
        async runCloud(input: string, confirm: (skillId: string, summary: string, signal?: AbortSignal) => Promise<boolean>, options: {
          signal?: AbortSignal; history?: ModelTurnRequest["messages"]; onEvent?: (event: AgentEvent) => void;
        } = {}) {
          return runCloudOwned(input, confirm, options);
        },
      };
    })(),
    // APK self-update (docs/shared/protocol.md §15): the store depends on the contract
    // only; a build without the native module reports "unsupported" instead of
    // offering a dead button.
    update,
    verifyUpdateSignature: createNativeUpdateVerifier(),
    tailnet: createNativeTailnet(),
    appVersion,
    platform: APP_PLATFORM,
  };
  return dependencies;
}
