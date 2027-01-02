/**
 * App bootstrap (Lead-owned integration point).
 *
 * Wires the real platform pieces into the UI store dependency container
 * (`src/store/deps.ts`). Workbench traffic uses the Gateway-managed tailnet node.
 * Bot sessions can use a public route without enrolling the phone.
 *
 *   native module → Ed25519 device crypto + update bridge
 *   expo-secure-store → settings/grants + platform store
 *   platform client → login gate, phone registration, overlay node, business
 *   local assistant → on-device skills over the policy-enforcing executor
 */
import { Alert, Linking, Platform } from "react-native";
import * as ExpoCrypto from "expo-crypto";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { isPushEventId, utf8 } from "@dsh-mobile/protocol";

import type { KeyValueStore } from "./contracts/storage.ts";
import type { TailnetProbe } from "./contracts/tailnet.ts";
import type { AppBuildInfo } from "./contracts/update.ts";
import type { AppDependencies, OfflineAssistantTurn } from "./store/deps.ts";
import { mobileConnectSnapshot } from "./diagnostics/mobile-connect.ts";
import { createAppDiagnostics } from "./native/diagnostics-integration.ts";
import { createNativeIrohAdapter } from "./native/iroh.ts";
import { DeviceExecutor, type WriteGate } from "./device/executor.ts";
import { authorizeDeviceKernel, DeviceAuthorization } from "./device/authorization.ts";
import { createNativeDeviceKernel } from "./device/native-kernel.ts";
import { createControlService } from "./device/control-service.ts";
import { createNativeControlAdapter } from "./device/control-native.ts";
import { createControlAdministration } from "./native/control-integration.ts";
import { invalidateLegacyControlAuthority } from "./native/control-migration.ts";
import { LocalTaskOwnerController, type LocalResumeContext } from "./agent/task-owner.ts";
import { FilePolicyEngine, createFilePolicyStore } from "./device/file-policy.ts";
import { availableSkills, matchSkillOffline, validateSkillArgs } from "./agent/skills.ts";
import { type AgentEvent, type AgentResult, type ModelTurnRequest } from "./agent/loop.ts";
import { createConversationStore, applyAssistantEvent, boundHistory, summarizeSkillResult } from "./agent/conversation.ts";
import { isControlOperationInFlight } from "./agent/tool-outcome.ts";
import { describeError } from "./store/logic.ts";
import { createCompatibleModel, createModelSettings, modelCapabilities, supportsModelImages } from "./agent/models.ts";
import { createDeepSeekAccount } from "./agent/account.ts";
import { createNativeSkillContext } from "./agent/context.ts";
import { createSecureStore } from "./storage/secure-store.ts";
import { initPrivateChatSettings } from "./chat/private-chat-variant.ts";
import { createPluginClipboard } from "./plugins/clipboard.ts";
import { createTempDownloadSink, deleteTempFile } from "./preview/save-to-phone.ts";
import {
  createNativeBotTailnetTransport,
  createNativeCrypto,
  createNativePlatformNotificationBridge,
  createNativePlatformStore,
  createNativePlatformTransport,
  createNativePublicWssTransport,
  createNativeTailnet,
  createNativeTransport,
  createNativeUpdateBridge,
  createNativeUpdateVerifier,
} from "./native/index.ts";
import { getNativeModule } from "../modules/dsh-mobile-native/index.ts";
import { getNativePlatformPush } from "../modules/dsh-mobile-native/push.ts";
import { createPlatformAccountClient } from "./agent/platform-account.ts";
import { PlatformOverlay } from "./agent/platform-overlay.ts";
import { platformSha256 } from "./agent/platform-verify.ts";
import { createPlatformNotificationRuntime } from "./native/platform-notification-runtime.ts";
import { commitAccess, DEVICE_UNAVAILABLE, prepareAccess, readAccess, stageProfile, type ManagedSelection } from "./access/startup.ts";
import { initializeManaged, moveActive, recoverActive } from "./access/active.ts";
import { checkPersonalTarget, createAccessManager, pauseManaged, type AccessLaunch } from "./access/manager.ts";
import { PlatformBusinessStore } from "./store/platform-business.ts";
import { PendingNotificationDeduplicator } from "./store/pending-correlation.ts";
import { PlatformRecentSessions } from "./store/platform-recent.ts";
import { stopAllNativeDevPreviews } from "./dev-preview/native.ts";
import { stopAllNativeBotComputerStreams } from "./computer/native.ts";
import { PlatformOfflineOutbox } from "./store/platform-outbox.ts";
import { PendingOperations } from "./store/pending-operations.ts";
import { WorkspaceOperations } from "./store/workspace-management.ts";
import { allowsCachedHost, computerPresence, computerPresentation, PlatformComputers } from "./store/platform-computers.ts";
import { PlatformBackground } from "./store/platform-background.ts";
import { PlatformPush } from "./store/platform-push.ts";
import {
  botTargetKey,
  createNotificationPrefsStore,
  evaluateDndDecision,
  groupTargetKey,
  hostTargetKey,
} from "./store/notification-prefs.ts";
import {
  createNotificationCenter,
  formatDesensitizedNotification,
} from "./store/notification-center.ts";
import { BotCache } from "./store/bot-cache.ts";
import { BotTaskSnapshotCache } from "./store/bot-task-cache.ts";
import { TaskFileByteCache } from "./store/bot-task-files.ts";
import { createExpoCacheOps } from "./preview/expo-cache.ts";
import { BotStore } from "./store/bot-store.ts";
import { BotAccountLibraryStore } from "./store/bot-account-library.ts";
import type { PlatformHostPreferences } from "./store/platform-host-preferences.ts";
import { createPlatformHostPreferences } from "./store/platform-host-preferences.ts";
import { createWorkbenchAvailability } from "./store/workbench-availability.ts";
import { createPlatformNotificationTaps } from "./native/platform-notification-taps.ts";
import { createPlatformBackgroundService } from "./native/platform-background-service.ts";
import { observeDefaultNetwork } from "./native/default-network.ts";
import { createNotificationSettings } from "./native/notification-settings.ts";
import { AppEventStream } from "./transport/app-event-stream.ts";
import { resolveAppVersion } from "./version.ts";

export const APP_PLATFORM = "android";

/** Shared zero-content pending notification deduplicator across workbench and Bot task channels. */
export const pendingNotificationDedup = new PendingNotificationDeduplicator();

async function readInstalledAppBuild(): Promise<AppBuildInfo | undefined> {
  try {
    return await getNativeModule().getAppBuildInfo();
  } catch {
    return undefined;
  }
}

/** A fresh install stops here without configuring a transport, creating keys, or starting a service. */
export async function createAppDependencies(selection?: ManagedSelection): Promise<AppDependencies | AccessLaunch> {
  let nativeModule: ReturnType<typeof getNativeModule>;
  try {
    nativeModule = getNativeModule();
  } catch {
    throw new Error(DEVICE_UNAVAILABLE);
  }
  const plan = await readAccess(nativeModule, selection);
  if (plan.kind === "recover") {
    try { await recoverActive(nativeModule, plan.active); }
    catch { return { kind: "reload", failed: true }; }
    return { kind: "reload" };
  }
  if (plan.kind === "choose") return {
    kind: "choose", hasPreset: plan.hasPreset, hasManaged: !!plan.hasManaged,
    access: createAccessManager(nativeModule, plan.active ?? null, !!plan.hasManaged),
  };
  if (plan.kind === "personal") {
    const access = createAccessManager(nativeModule, plan.active, plan.hasManaged);
    const unavailable = await checkPersonalTarget(nativeModule, plan.keyRef, plan.personalKind).then(() => false, () => true);
    return { kind: "personal", personalKind: plan.personalKind, keyRef: plan.keyRef, access, unavailable };
  }
  const { origin: platformOrigin, issuer: platformId } = plan.source;
  const platformStorage = createNativePlatformStore();
  if (plan.active?.activeId === null) {
    // A parked runtime may stage a verified source, but only the next runtime can open it.
    try {
      await stageProfile(plan, platformStorage);
      await moveActive(nativeModule, plan.active, "managed", () => {});
    } catch { return { kind: "reload", failed: true }; }
    return { kind: "reload" };
  }
  pendingNotificationDedup.clearAll();
  const crypto = createNativeCrypto();
  let paused = false;
  const deviceIdentity = await prepareAccess(plan, crypto, platformStorage).catch(() => {
    throw new Error(DEVICE_UNAVAILABLE);
  });
  const transport = createNativeTransport();

  const installedBuild = await readInstalledAppBuild();
  const appVersion = resolveAppVersion(installedBuild?.versionName);

  const settingsStore: KeyValueStore = createSecureStore("dsh-mobile/settings/v1/");
  await initPrivateChatSettings(createSecureStore("dsh-mobile/private-chat/v1/", { strict: true }));
  const controlStorage = createSecureStore("dsh-mobile/control-authority/v2/");
  const logger = (line: string): void => {
    // Never log tokens, frames or key material.
    console.log("[app] " + line);
  };

  // Account callbacks can run during recovery. Keep only their forward references mutable,
  // and publish the managed dependencies together after successful initialization.
  async function initializeManagedPlatform() {
    let platformOverlay: PlatformOverlay | undefined;
    let platformBusiness: PlatformBusinessStore | undefined;
    let platformBackground: PlatformBackground | undefined;
    let platformPush: PlatformPush | undefined;
    let nativeLoginKey: string | null = null;
    let appEventStream: AppEventStream | undefined;
    let botStore: BotStore | undefined;
    let botAccountLibrary: BotAccountLibraryStore | undefined;
    try {
      const tailnet = createNativeTailnet();
      const platformBootId = ExpoCrypto.randomUUID();
      // Platform-scoped native notifications. The durable retirement hook runs on
      // logout/switch BEFORE the account client deletes local scope state (fail closed).
      const notifications = createPlatformNotificationRuntime({ bridge: createNativePlatformNotificationBridge() });
      await notifications.init();
      const platformTransport = await createNativePlatformTransport({ origin: platformOrigin, bootId: platformBootId });
      const update = createNativeUpdateBridge(platformOrigin);
      const localNotificationPrefs = createNotificationPrefsStore(platformStorage);
      const canAlertInBackground = () => {
        if (paused) return false;
        const prefs = localNotificationPrefs.getSnapshot();
        return prefs.loaded && prefs.backgroundEventsEnabled && platformBackground?.getSnapshot().service?.running === true;
      };
      const posting = new Map<string, Promise<unknown>>();
      const localNotificationCenter = createNotificationCenter({
        prefs: localNotificationPrefs,
        claimEventId: (eventId, targetKey) => {
          if (!targetKey || !platformPush) return true;
          // Native CetusPushPolicy validates DSH host targets as bare `h_<hex>`, not `host:h_<hex>`.
          const nativeTargetKey = targetKey.startsWith("host:") ? targetKey.slice(5) : targetKey;
          return platformPush.claimOnlineEvent(nativeTargetKey, eventId);
        },
        cancelBackgroundAlert: async (eventId, targetKey) => {
          const loginKey = nativeLoginKey;
          if (!loginKey || !nativeModule.cancelEventNotification) return false;
          // A close may race an outstanding bridge call for the same card.
          const pending = posting.get(`${loginKey}:${eventId}`);
          if (pending) await pending;
          const cancelled = await nativeModule.cancelEventNotification({ loginKey, eventId, targetKey });
          return cancelled && loginKey === nativeLoginKey;
        },
        onBackgroundAlert: (presentation, signal, meta) => {
          if (!canAlertInBackground()) return;
          if (signal.source !== "app-events" && !(signal.source === "bot-ws" && signal.privateApproval
            && signal.kind === "bot/confirm-request" && signal.destination.kind === "bot-confirm")) return;
          if (!nativeLoginKey || typeof nativeModule.showEventNotification !== "function") return;
          const isAggregate = meta?.aggregated === true;
          const key = `${nativeLoginKey}:${signal.eventId}`;
          const pending = nativeModule.showEventNotification({
            id: isAggregate ? `agg:${signal.eventId}` : signal.eventId,
            loginKey: nativeLoginKey,
            domain: isAggregate ? "aggregate" : signal.domain,
            kind: isAggregate ? "aggregate" : signal.kind,
            title: presentation.title,
            body: presentation.body,
            conceal: presentation.conceal,
            targetKey: signal.targetKey,
            eventId: signal.eventId,
            skipDedup: isAggregate || Boolean(platformPush),
            ...(meta?.silent ? { silent: true } : {}),
            ...(signal.expiresAt !== undefined ? { expiresAt: signal.expiresAt } : {}),
            destination: signal.destination,
          }).catch(() => undefined).finally(() => posting.delete(key));
          posting.set(key, pending);
        },
      });
      const recent = new PlatformRecentSessions(platformStorage);
      const outbox = new PlatformOfflineOutbox(platformStorage);
      const pendingOperations = new PendingOperations(platformStorage);
      const workspaceOperations = new WorkspaceOperations(platformStorage);
      const localBotCache = new BotCache(platformStorage);
      const localBotTaskCache = new BotTaskSnapshotCache(platformStorage);
      const publicWssTransport = createNativePublicWssTransport();
      const botTailnetTransport = createNativeBotTailnetTransport();
      const platformClient = createPlatformAccountClient({
        transport: platformTransport,
        isBotTailnetReady: registrationId => platformOverlay?.getReadyRegistrationId() === registrationId,
        crypto,
        store: platformStorage,
        origin: platformOrigin,
        platformId,
        bootId: platformBootId,
        // Hermes has no `crypto.subtle` for computing the device-key fingerprint.
        sha256: platformSha256,
        installedVersion: installedBuild && { versionName: installedBuild.versionName, versionCode: installedBuild.versionCode },
        onInvalidated: event => {
          if (paused) return;
          if (!event.bindingOnly) {
            pendingNotificationDedup.clearAll();
            localNotificationPrefs.clearScope();
            localNotificationCenter.clearAll();
            appEventStream?.invalidate();
            notifications.setLogin(null);
            nativeLoginKey = null;
            platformPush?.invalidate();
            platformBackground?.invalidate();
            platformBusiness?.invalidateConnections();
            void stopAllNativeBotComputerStreams();
            botStore?.invalidate();
            if (!botStore) localBotTaskCache.setSession(null);
            botAccountLibrary?.invalidate();
            recent.setSession(null);
            outbox.setSession(null);
            platformOverlay?.invalidate();
          }
          platformBusiness?.disconnect();
        },
        onLoginRetired: async () => {
          if (paused) throw new Error("inactive platform");
          pendingNotificationDedup.clearAll();
          localNotificationPrefs.clearScope();
          localNotificationCenter.clearAll();
          appEventStream?.invalidate();
          if (platformPush?.invalidate() === false) throw new Error("Local push retirement failed");
          await recent.retireLogin();
          await outbox.retireLogin();
          await Promise.all([workspaceOperations.retireLogin(), pendingOperations.retireLogin()]);
          await (botStore
            ? botStore.retireLogin()
            : Promise.all([localBotCache.retireLogin(), localBotTaskCache.retireLogin()]));
        },
        onRegistrationChanged: () => platformOverlay?.refresh(),
        onScopeRetired: async (scope) => {
          if (paused) throw new Error("inactive platform");
          outbox.retireScope(scope);
          await Promise.all([workspaceOperations.retireScope(scope), pendingOperations.retireScope(scope)]);
          const retired = await notifications.retire(scope);
          if (!retired.completed) throw new Error("Platform notification retirement did not complete");
        },
      });
      const initialized = await platformClient.init(deviceIdentity);
      if (!initialized.ok) throw new Error("Platform account state could not be recovered");
      await recent.init(platformClient.getAuthorizedSession());
      await outbox.init(platformClient.getAuthorizedSession());
      await localBotCache.init(platformClient.getAuthorizedSession());
      await localBotTaskCache.init(platformClient.getAuthorizedSession());
      const syncNotificationScope = () => {
        const session = platformClient.getAuthorizedSession();
        if (!session) {
          localNotificationPrefs.clearScope();
          localNotificationCenter.clearAll();
          return;
        }
        const existing = localNotificationPrefs.getSnapshot().scope;
        if (existing && (existing.platformOrigin !== session.platformOrigin || existing.accountId !== session.accountId)) {
          localNotificationCenter.clearAll();
        }
        void localNotificationPrefs.setScope({
          platformOrigin: session.platformOrigin,
          accountId: session.accountId,
        });
      };
      syncNotificationScope();
      let resolveHostTitle = (_hostId: string) => "电脑";
      let resolveBotTitle = (_nodeId: string, _botId: string) => "Bot";
      let resolveGroupTitle = (_nodeId: string, _groupId: string, _shared: boolean) => "群聊";
      const localBotStore = new BotStore({
        account: platformClient,
        crypto,
        publicTransport: publicWssTransport,
        pinnedTransport: botTailnetTransport,
        cache: localBotCache,
        taskCache: localBotTaskCache,
        taskFileCache: new TaskFileByteCache(createExpoCacheOps("task-files")),
        personalStorage: platformStorage,
        appearanceStorage: settingsStore,
        stopComputerStreams: () => { void stopAllNativeBotComputerStreams(); },
        onConnectionEvent: event => {
          const generation = platformClient.currentGeneration();
          if (event.kind === "connected") platformClient.recordConnectionDiagnostic({ path: "bot/v1 connect",
            durationMs: event.durationMs, route: event.route, fallback: event.fallback }, generation);
          else if (event.kind === "probe") platformClient.recordConnectionDiagnostic({ path: "bot/v1 probe",
            durationMs: event.durationMs, outcome: event.outcome }, generation);
          else if (event.kind === "retry") platformClient.recordConnectionDiagnostic({ path: "bot/v1 retry",
            durationMs: 0, attempt: event.attempt, delayMs: event.delayMs }, generation);
          else if (event.kind === "closed") platformClient.recordConnectionDiagnostic({ path: "bot/v1 close",
            durationMs: 0, reason: event.reason }, generation);
        },
        onNotificationSignal: (event) => {
          const targetKey = botTargetKey(event.nodeId, event.botId);
          if (event.action === "revoke") {
            localNotificationCenter.revoke(event.eventId, targetKey);
            return;
          }
          const destination = event.kind === "bot/confirm-request" && event.confirmId
            ? {
                kind: "bot-confirm" as const,
                nodeId: event.nodeId,
                botId: event.botId,
                confirmId: event.confirmId,
                threadId: event.threadId,
              }
            : {
                kind: "bot-chat" as const,
                nodeId: event.nodeId,
                botId: event.botId,
                threadId: event.threadId,
              };
          localNotificationCenter.ingest({
            eventId: event.eventId,
            domain: "bot",
            kind: event.kind,
            targetKey,
            sourceLabel: resolveBotTitle(event.nodeId, event.botId),
            urgent: event.urgent,
            occurredAt: event.occurredAt,
            source: "bot-ws",
            ...(event.privateApproval ? { privateApproval: true } : {}),
            ...(event.expiresAt !== undefined ? { expiresAt: event.expiresAt } : {}),
            destination,
          });
        },
        onGroupNotificationSignal: (event) => {
          const targetKey = groupTargetKey(event.nodeId, event.groupId, event.shared);
          if (event.action === "revoke") {
            platformPush?.retireGroupEvent(event.nodeId, event.groupId, event.shared, event.eventId);
            localNotificationCenter.revoke(event.eventId, targetKey);
            return;
          }
          localNotificationCenter.ingest({
            eventId: event.eventId,
            domain: "bot-group",
            kind: event.kind,
            targetKey,
            sourceLabel: resolveGroupTitle(event.nodeId, event.groupId, event.shared),
            urgent: event.urgent,
            ...(event.mentioned ? { mentioned: true } : {}),
            occurredAt: event.occurredAt,
            source: "bot-ws",
            ...(event.expiresAt !== undefined ? { expiresAt: event.expiresAt } : {}),
            destination: {
              kind: "bot-group",
              nodeId: event.nodeId,
              groupId: event.groupId,
              shared: event.shared,
              ...(event.confirmId ? { confirmId: event.confirmId } : {}),
            },
          });
        },
      });
      resolveBotTitle = (nodeId, botId) => {
        const snap = localBotStore.getSnapshot();
        const personal = snap.personal.directory?.bots.find(b => b.nodeId === nodeId && b.botId === botId);
        const live = snap.bots.find(b => b.nodeId === nodeId && b.bot.botId === botId);
        const cached = snap.cachedBots.find(b => b.nodeId === nodeId && b.botId === botId);
        return personal?.displayName ?? live?.bot.displayName ?? cached?.displayName ?? "Bot";
      };
      resolveGroupTitle = (nodeId, groupId, shared) => {
        const snap = localBotStore.groups.getSnapshot();
        if (shared) {
          return snap.sharedGroups.find(g => g.nodeId === nodeId && g.groupId === groupId)?.title ?? "协作群";
        }
        return snap.groups.find(g => g.group.nodeId === nodeId && g.group.groupId === groupId)?.group.title ?? "群聊";
      };
      localBotStore.syncSession();
      botStore = localBotStore;
      const accountLibrary = new BotAccountLibraryStore({
        account: platformClient,
        crypto,
        publicTransport: publicWssTransport,
        pinnedTransport: botTailnetTransport,
        bots: localBotStore,
      });
      botAccountLibrary = accountLibrary;
      const computers = new PlatformComputers({ account: platformClient, storage: platformStorage,
        onListVerified: allowed => platformBusiness?.reconcileHosts(allowed) });
      computers.syncSession();
      resolveHostTitle = (hostId) => {
        const title = computerPresentation(computers.getSnapshot(), hostId).title;
        return title === hostId && hostId.startsWith("h_") ? "电脑" : title;
      };
      const pruneRevokedNotificationTargets = () => {
        const session = platformClient.getAuthorizedSession();
        const prefsSnap = localNotificationPrefs.getSnapshot();
        if (!session || !prefsSnap.loaded) return;
        const compSnap = computers.getSnapshot();
        const botSnap = localBotStore.getSnapshot();
        const hostListVerified = compSnap.rows !== null && !compSnap.failure;
        const botListVerified = botSnap.directoryStatus === "ready" && !botSnap.directoryError;
        if (!hostListVerified && !botListVerified) return;
        const allowedHosts = new Set<string>();
        if (hostListVerified && compSnap.rows) {
          for (const row of compSnap.rows) {
            if (allowsCachedHost(row, session.accountId) && !compSnap.denied.has(row.hostId)) {
              allowedHosts.add(hostTargetKey(row.hostId));
            }
          }
        }
        const allowedBots = new Set<string>();
        if (botListVerified) {
          for (const item of botSnap.bots) {
            allowedBots.add(botTargetKey(item.nodeId, item.bot.botId));
          }
          for (const item of botSnap.personal.directory?.bots ?? []) {
            if (item.state !== "deleted") allowedBots.add(botTargetKey(item.nodeId, item.botId));
          }
        }
        const allKeys = new Set<string>([
          ...Object.keys(prefsSnap.mutedTargets),
          ...Object.keys(prefsSnap.unread),
        ]);
        const kept: string[] = [];
        for (const key of allKeys) {
          if (key.startsWith("host:")) {
            if (!hostListVerified || allowedHosts.has(key)) kept.push(key);
          } else if (key.startsWith("bot:")) {
            if (!botListVerified || allowedBots.has(key)) kept.push(key);
          } else {
            // Group directory pruning lands in Stage 2.
            kept.push(key);
          }
        }
        if (kept.length !== allKeys.size) {
          localNotificationPrefs.pruneTargets(kept);
        }
      };
      computers.subscribe(pruneRevokedNotificationTargets);
      localBotStore.subscribe(pruneRevokedNotificationTargets);
      localNotificationPrefs.subscribe(pruneRevokedNotificationTargets);
      const loadRecentDisplay = () => computers.loadPreferences(recent.getSnapshot().hosts.map(row => row.hostId));
      loadRecentDisplay();
      recent.subscribe(loadRecentDisplay);
      // Preserve the implicit result-reminder behavior only for the previously configured account.
      const migrationKey = "dsh-mobile.platform.legacy-notification-account.v1";
      let legacyNotificationAccount = await platformStorage.get(migrationKey).catch(() => "");
      if (legacyNotificationAccount === null) {
        legacyNotificationAccount = platformClient.getScope()?.accountId ?? "";
        await platformStorage.set(migrationKey, legacyNotificationAccount || "none").catch(() => {});
      }
      const syncNativeLogin = () => {
        if (paused) return;
        const session = platformClient.getAuthorizedSession();
        const registration = computers.getRegistration();
        const next = session && registration ? bytesToHex(sha256(utf8(JSON.stringify([
          session.platformId, session.platformOrigin, session.accountId, session.loginSessionId,
          registration.registrationId, registration.epoch, session.deviceKeyFingerprint,
        ])))) : null;
        if (nativeLoginKey !== null && next !== nativeLoginKey) {
          platformPush?.invalidate();
          pendingNotificationDedup.clearAll();
        }
        nativeLoginKey = notifications.setLogin(next) ? next : null;
        platformPush?.schedule();
      };
      platformClient.subscribeSession(() => {
        if (paused) return;
        computers.syncSession();
        localBotStore.syncSession();
        recent.setSession(platformClient.getAuthorizedSession());
        outbox.setSession(platformClient.getAuthorizedSession());
        syncNotificationScope();
        syncNativeLogin();
        platformBackground?.schedule();
        appEventStream?.syncSession();
      });
      const defaultNetwork = observeDefaultNetwork(nativeModule);
      const initialNetwork = defaultNetwork.getSnapshot();
      localBotStore.setNetworkState(initialNetwork);
      platformBusiness = new PlatformBusinessStore({
        defaultNetwork,
        account: platformClient,
        platformId,
        platformOrigin,
        crypto,
        transport,
        iroh: createNativeIrohAdapter(nativeModule),
        notifications,
        settings: settingsStore,
        newSessionSettings: createSecureStore("dsh-mobile/new-session-drafts/v1/", { strict: true }),
        recent,
        outbox,
        pendingOperations,
        workspaceOperations,
        verifiedRegistration: computers.getRegistration,
        allowsReminder: (hostId, kind) => platformBackground?.allowsReminder(hostId, kind) ?? false,
        shouldNotifyPending: (hostId, item, hasInteractionKeyCap) => pendingNotificationDedup.shouldNotify({
          source: "workbench", hostId, sessionId: item.sessionId, kind: item.kind, hasInteractionKeyCap,
          ...(item.interactionKey ? { interactionKey: item.interactionKey } : {}),
        }).notify,
        onPendingReminderClosed: (hostId, reminderId, meta) => {
          if (isPushEventId(reminderId)) platformPush?.retireEvent(hostId, reminderId);
          localNotificationCenter.revoke(reminderId, hostTargetKey(hostId));
          if (meta?.sessionId && meta?.interactionKey) {
            pendingNotificationDedup.markClosed({
              hostId,
              sessionId: meta.sessionId,
              interactionKey: meta.interactionKey,
            });
          }
        },
        resolveNotificationPresentation: (input) => {
          const centerSnap = localNotificationCenter.getSnapshot();
          const prefsSnap = localNotificationPrefs.getSnapshot();
          const targetKey = hostTargetKey(input.hostId);
          const urgent = input.kind === "approval" || input.kind === "question";
          const sameSurface =
            centerSnap.appForeground
            && centerSnap.activeSurface.kind === "dsh"
            && centerSnap.activeSurface.hostId === input.hostId
            && centerSnap.activeSurface.sessionId === input.sessionId;
          const dnd = evaluateDndDecision(prefsSnap, targetKey, { urgent });
          if (centerSnap.appForeground || dnd.muted || sameSurface) {
            return { suppressSystemAlert: true };
          }
          const formatted = formatDesensitizedNotification(
            prefsSnap.privacyMode,
            resolveHostTitle(input.hostId),
            input.kind,
          );
          return {
            suppressSystemAlert: false,
            title: formatted.title,
            body: formatted.body,
            conceal: formatted.conceal,
          };
        },
        onNotificationSignal: (event) => {
          const targetKey = hostTargetKey(event.hostId);
          if (event.action === "revoke") {
            localNotificationCenter.revoke(event.eventId, targetKey);
            return;
          }
          const destination = (event.kind === "approval" || event.kind === "question") && event.pendingId
            ? {
                kind: "dsh-pending" as const,
                hostId: event.hostId,
                sessionId: event.sessionId,
                pendingId: event.pendingId,
                pendingKind: event.kind,
              }
            : {
                kind: "dsh-session" as const,
                hostId: event.hostId,
                sessionId: event.sessionId,
              };
          localNotificationCenter.ingest({
            eventId: event.eventId,
            domain: "dsh",
            kind: event.kind,
            targetKey,
            sourceLabel: resolveHostTitle(event.hostId),
            urgent: event.kind === "approval" || event.kind === "question",
            occurredAt: event.occurredAt,
            source: "dsh-ws",
            ...(event.expiresAt !== undefined ? { expiresAt: event.expiresAt } : {}),
            destination,
          });
        },
        onHostAccessChecked: result => computers.noteHostAccess(result),
        createDownloadSink: createTempDownloadSink,
        deleteDownloadFile: deleteTempFile,
        stopDevPreviews: () => { void stopAllNativeDevPreviews(); },
      });
      const business = platformBusiness;
      const workbench = createWorkbenchAvailability({ account: platformClient, computers, recent, business });
      platformOverlay = new PlatformOverlay(platformClient, tailnet, {
        overlayRequired: workbench.getSnapshot(),
        getTailnetProbes: () => [business.getTailnetProbe(), localBotStore.getTailnetProbe()],
        onTailnetPath: (probe, sample) => {
          const path = business.getTailnetProbe() === probe ? "mobile/v3 path" :
            localBotStore.getTailnetProbe() === probe ? "bot/v1 path" : undefined;
          if (path) platformClient.recordConnectionDiagnostic({ path, route: sample.path,
            durationMs: sample.path === "unknown" ? 0 : sample.latencyMs }, platformClient.currentGeneration());
        },
        onRegistrationChecked: registration => {
          if (paused) return;
          if (!registration) {
            appEventStream?.invalidate();
            platformPush?.invalidate();
            pendingNotificationDedup.clearAll();
          }
          const previous = computers.getRegistration();
          computers.confirmRegistration(registration);
          localBotStore.confirmRegistration(registration);
          accountLibrary.confirmRegistration(registration);
          if (previous && (registration?.registrationId !== previous.registrationId || registration.epoch !== previous.epoch)) {
            appEventStream?.invalidate();
            platformBackground?.invalidate();
            business.invalidateConnections();
            pendingNotificationDedup.clearAll();
          }
          syncNativeLogin();
          recent.confirmRegistration(registration);
          outbox.confirmRegistration(registration);
          platformBackground?.schedule();
          appEventStream?.syncSession();
        },
      });
      const overlay = platformOverlay;
      for (const [subscribe, getProbe] of [[business.subscribe, business.getTailnetProbe],
        [localBotStore.subscribeTailnetProbe, localBotStore.getTailnetProbe]] as const) {
        let last: TailnetProbe | undefined;
        subscribe(() => {
          const probe = getProbe();
          if (probe === last) return;
          last = probe;
          overlay.peerConnected(probe);
        });
      }
      workbench.subscribe(() => overlay.setOverlayRequired(workbench.getSnapshot()));
      platformBackground = new PlatformBackground({
        admission: () => {
          if (paused) return null;
          const session = platformClient.getAuthorizedSession();
          const registration = computers.getRegistration();
          if (!session || !registration) return null;
          const { accountId, loginSessionId } = session;
          const { registrationId, epoch } = registration;
          const directory = computers.getSnapshot();
          return { identity: { platformId, platformOrigin, accountId, registrationId }, loginSessionId, registrationEpoch: epoch,
            overlayReady: overlay.getReadyRegistrationId() === registrationId,
            networkOffline: defaultNetwork.getSnapshot() === "offline",
            eventsEnabled: localNotificationPrefs.getSnapshot().backgroundEventsEnabled,
            eventsConnected: appEventStream?.getSnapshot().status === "connected",
            hosts: (directory.rows ?? []).map(row => ({ hostId: row.hostId, canConnect: allowsCachedHost(row, accountId),
              denied: directory.denied.has(row.hostId), offline: computerPresence(directory, row.hostId) === "offline" })) };
        },
        preferences: createPlatformHostPreferences(platformStorage),
        service: createPlatformBackgroundService(nativeModule, () => nativeLoginKey),
        hold: (hostId, signal, onClosed) => business.holdBackground(hostId, computers.getRegistration()?.registrationId ?? "", signal, onClosed),
        legacyTurnResults: identity => legacyNotificationAccount === identity.accountId,
        onPreferenceSaved: () => platformPush?.applyLocalIntents() ?? Promise.resolve(),
      });
      const background = platformBackground;
      computers.subscribe(() => background.schedule());
      overlay.subscribe(() => background.schedule());
      background.subscribe(() => {
        if (paused) return;
        const snap = background.getSnapshot();
        const retainOverlay = snap.service?.running === true && snap.enabledCount > 0;
        overlay.setBackgroundRetention(retainOverlay);
        computers.setBackgroundRetention(retainOverlay);
        appEventStream?.syncKeepAlive();
      });
      const nativePush = getNativePlatformPush();
      if (nativePush) {
        const push = platformPush = new PlatformPush({ native: nativePush, account: platformClient,
          botContext: () => {
            const active = localBotStore.getSnapshot().active;
            return active?.connectionState === "connected" && !active.offlineReadOnly ? active.context : null;
          },
          admission: () => {
            if (paused) return null;
            const session = platformClient.getAuthorizedSession();
            const registration = computers.getRegistration();
            if (!session || !registration || !nativeLoginKey) return null;
            const { rows, denied } = computers.getSnapshot();
            const known = background.getSnapshot().hosts;
            const hosts = rows === null ? null : new Map<string, PlatformHostPreferences | null | undefined>();
            for (const row of rows ?? []) {
              const host = known.get(row.hostId);
              if (!allowsCachedHost(row, session.accountId) || denied.has(row.hostId) || host?.status === "notAuthorized") {
                hosts?.set(row.hostId, null);
              } else if (host) hosts?.set(row.hostId, host.preferences);
              else hosts?.set(row.hostId, undefined);
            }
            return { scope: { scopeKey: nativeLoginKey, platformId, platformOrigin, deviceId: session.deviceId,
              accountId: session.accountId, loginSessionId: session.loginSessionId, registrationId: registration.registrationId,
              registrationEpoch: registration.epoch, absoluteExpiresAt: session.absoluteExpiresAt },
              hosts, routeReady: overlay.getReadyRegistrationId() === registration.registrationId };
          },
        });
        let botContext = localBotStore.getSnapshot().active?.context;
        let revokedTarget = "";
        localBotStore.subscribe(() => {
          const active = localBotStore.getSnapshot().active;
          const revoked = active?.revokedReason && ["grant_revoked", "grant_disabled", "account_disabled", "registration_revoked",
            "login_revoked", "node_revoked", "epoch_mismatch"].includes(active.revokedReason) ? `${active.nodeId}:${active.botId}` : "";
          if (active && revoked && revoked !== revokedTarget) void push.revokeBot(active.nodeId, active.botId).catch(() => push.schedule());
          revokedTarget = revoked;
          if (active?.context === botContext) return;
          botContext = active?.context;
          push.schedule();
        });
        let previous = "";
        const syncNativeDisplay = () => {
          const session = platformClient.getAuthorizedSession();
          if (!session) return;
          const prefsSnap = localNotificationPrefs.getSnapshot();
          const compSnap = computers.getSnapshot();
          const botSnap = localBotStore.getSnapshot();
          const grpSnap = localBotStore.groups.getSnapshot();
          const labels: Record<string, string> = {};
          for (const row of compSnap.rows ?? []) {
            if (allowsCachedHost(row, session.accountId) && !compSnap.denied.has(row.hostId)) {
              const title = computerPresentation(compSnap, row.hostId).title;
              if (title && title !== row.hostId) labels[hostTargetKey(row.hostId)] = title;
            }
          }
          for (const item of botSnap.bots) {
            if (item.bot.displayName) labels[botTargetKey(item.nodeId, item.bot.botId)] = item.bot.displayName;
          }
          for (const item of botSnap.personal.directory?.bots ?? []) {
            if (item.state !== "deleted" && item.displayName) labels[botTargetKey(item.nodeId, item.botId)] = item.displayName;
          }
          for (const g of grpSnap.groups) {
            if (g.group.title) labels[groupTargetKey(g.group.nodeId, g.group.groupId, false)] = g.group.title;
          }
          for (const g of grpSnap.sharedGroups) {
            if (g.title) labels[groupTargetKey(g.nodeId, g.groupId, true)] = g.title;
          }
          push.syncDisplayPreferences(prefsSnap.privacyMode, labels, prefsSnap);
        };
        push.observeForegroundEvents((evt) => {
          if (paused) return;
          const nowMs = Date.now();
          if (evt.targetKind === "host") {
            const kind = evt.kind === "approval/request" ? "approval"
              : evt.kind === "question/request" ? "question" : "turn-result";
            localNotificationCenter.ingest({
              eventId: evt.eventId,
              domain: "dsh",
              kind,
              targetKey: hostTargetKey(evt.targetId),
              sourceLabel: resolveHostTitle(evt.targetId),
              urgent: kind === "approval" || kind === "question",
              occurredAt: nowMs,
              expiresAt: evt.expiresAt,
              source: "fcm",
              alreadyClaimedByNative: true,
              destination: { kind: "dsh-session", hostId: evt.targetId, sessionId: "" },
            });
            return;
          }
          if (evt.targetKind === "bot") {
            const parts = evt.targetId.split(":");
            if (parts.length !== 3 || parts[0] !== "bot") return;
            const nodeId = parts[1]!;
            const botId = parts[2]!;
            const kind = evt.kind === "bot/confirm-request" ? "bot/confirm-request"
              : evt.kind === "bot/schedule-fired" ? "bot/schedule-fired"
                : evt.kind === "bot/task-milestone" ? "bot/task-milestone"
                  : evt.kind === "bot/task-attention" ? "bot/task-attention"
                    : evt.kind === "bot/task-result" ? "bot/task-result" : "bot/turn-ended";
            localNotificationCenter.ingest({
              eventId: evt.eventId,
              domain: "bot",
              kind,
              targetKey: evt.targetId,
              sourceLabel: resolveBotTitle(nodeId, botId),
              urgent: kind === "bot/confirm-request",
              occurredAt: nowMs,
              expiresAt: evt.expiresAt,
              source: "fcm",
              alreadyClaimedByNative: true,
              destination: { kind: "bot-chat", nodeId, botId },
            });
            return;
          }
          if (evt.targetKind === "group") {
            const parts = evt.targetId.split(":");
            if (parts.length !== 3 || (parts[0] !== "group" && parts[0] !== "shared")) return;
            const shared = parts[0] === "shared";
            const nodeId = parts[1]!;
            const groupId = parts[2]!;
            const kind = evt.kind === "bot/group-mention" ? "bot/group-mention"
              : evt.kind === "bot/group-confirm-request" && !shared ? "bot/group-confirm-request"
                : "bot/group-message";
            localNotificationCenter.ingest({
              eventId: evt.eventId,
              domain: "bot-group",
              kind,
              targetKey: evt.targetId,
              sourceLabel: resolveGroupTitle(nodeId, groupId, shared),
              urgent: kind === "bot/group-mention" || kind === "bot/group-confirm-request",
              ...(kind === "bot/group-mention" ? { mentioned: true } : {}),
              occurredAt: nowMs,
              expiresAt: evt.expiresAt,
              source: "fcm",
              alreadyClaimedByNative: true,
              destination: { kind: "bot-group", nodeId, groupId, shared },
            });
          }
        });
        localNotificationPrefs.subscribe(syncNativeDisplay);
        computers.subscribe(syncNativeDisplay);
        localBotStore.subscribe(syncNativeDisplay);
        localBotStore.groups.subscribe(syncNativeDisplay);
        push.subscribe(syncNativeDisplay);
        background.subscribe(() => {
          const snapshot = background.getSnapshot();
          const current = JSON.stringify([snapshot.identity, [...snapshot.hosts].map(([hostId, host]) =>
            [hostId, host.status === "notAuthorized", host.preferences.pushEnabled, host.preferences.reminders])]);
          if (previous === current) return;
          previous = current;
          void push.applyLocalIntents().catch(() => push.schedule());
        });
        overlay.subscribe(() => push.schedule());
      }
      syncNativeLogin();
      const localAppEventStream = appEventStream = new AppEventStream({
        account: platformClient,
        transport: publicWssTransport,
        notificationCenter: localNotificationCenter,
        getRegistrationId: () => computers.getRegistration()?.registrationId ?? null,
        keepAliveInBackground: canAlertInBackground,
        resolveSourceLabel: {
          host: resolveHostTitle,
          bot: resolveBotTitle,
          group: resolveGroupTitle,
        },
        initialForeground: localNotificationCenter.getSnapshot().appForeground,
        initialNetworkState: initialNetwork,
        storage: platformStorage,
      });
      let prevEventsEnabled = localNotificationPrefs.getSnapshot().backgroundEventsEnabled;
      localNotificationPrefs.subscribe(() => {
        const nextEventsEnabled = localNotificationPrefs.getSnapshot().backgroundEventsEnabled;
        if (nextEventsEnabled !== prevEventsEnabled) {
          prevEventsEnabled = nextEventsEnabled;
          background.schedule();
          localAppEventStream.syncKeepAlive();
        }
      });
      let prevEventsConnected = localAppEventStream.getSnapshot().status === "connected";
      localAppEventStream.subscribe(() => {
        const nextConnected = localAppEventStream.getSnapshot().status === "connected";
        if (nextConnected !== prevEventsConnected) {
          prevEventsConnected = nextConnected;
          background.schedule();
        }
      });
      return {
        platformAccount: platformClient, platformOverlay: overlay, platformBusiness: business,
        platformRecent: recent, platformOutbox: outbox, platformComputers: computers,
        workbenchAvailability: workbench, platformBackground: background, ...(platformPush && { platformPush }),
        notificationPrefs: localNotificationPrefs, notificationCenter: localNotificationCenter,
        appEventStream: localAppEventStream, botCache: localBotCache, botStore: localBotStore,
        botAccountLibrary: accountLibrary,
        observePlatformNotificationTaps: createPlatformNotificationTaps(nativeModule, () => paused ? null : nativeLoginKey),
        freezeNotifications() {
          nativeLoginKey = null;
          notifications.dispose();
          localNotificationCenter.clearAll();
          pendingNotificationDedup.clearAll();
        },
        ...(update === undefined ? {} : { update, verifyUpdateSignature: createNativeUpdateVerifier() }),
        startNetwork() {
          const syncNetwork = () => {
            if (paused) return;
            const network = defaultNetwork.getSnapshot();
            localBotStore.setNetworkState(network);
            if (network !== "unknown") overlay.networkChanged(network === "online");
            if (network === "online") business.networkRestored();
            background.schedule();
            localAppEventStream.setNetworkState(network);
          };
          let unsubscribe: (() => void) | undefined;
          const stop = () => { unsubscribe?.(); localAppEventStream.stop(); };
          try {
            unsubscribe = defaultNetwork.subscribe(syncNetwork);
            if (defaultNetwork.getSnapshot() !== initialNetwork) syncNetwork();
            localAppEventStream.start();
            return stop;
          } catch {
            stop();
            throw new Error("平台网络监听启动失败，请重试");
          }
        },
      };
    } catch {
      // Do not expose raw native errors or continue with a partial account after a failed boot.
      throw new Error("平台服务初始化失败，请检查设备安全存储后重试");
    }
  }
  const { startNetwork, freezeNotifications, ...managed } = await initializeManagedPlatform();

  // Phone-local file policy: survives as the read/write gate of the on-device
  // assistant and as the source for the legacy-grant migration report.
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
    service: controlService, native: nativeModule, platform: platformKernel,
    migrationPending: async () => (await filePolicy.listGrants()).length > 0,
    migrationDirectories: async () => {
      const [grants, states] = await Promise.all([filePolicy.listGrants(), platformKernel.toolStates()]);
      const roots = states.filter((row) => row.id === "fs.read" && (row.state === "granted" || row.state === "partial")).flatMap((row) => row.granted ?? []);
      return grants.map((grant) => ({ displayName: grant.displayName, mode: grant.mode, available: roots.includes(grant.treeUri ?? grant.absPath ?? "") }));
    },
  });
  const deviceKernel = authorizeDeviceKernel(platformKernel, deviceAuthorization);
  // The on-device assistant is the only caller left. There is no bridge socket to
  // report device results to, so the sink stays local.
  const deviceExecutor = new DeviceExecutor(
    deviceKernel,
    { sendDeviceResult: () => undefined },
    (line) => console.log("[device] " + line),
    writeGate,
    {
      resolveRead: async (target: string) => {
        const decision = await filePolicy.resolveRead(target);
        if (decision.kind === "allow") return { kind: "allow" as const };
        return { kind: "deny" as const, reason: decision.kind === "deny" ? decision.reason : "read-not-granted" };
      },
    },
  );

  const dependencies: AppDependencies = {
    crypto,
    settingsStore,
    pluginClipboard: createPluginClipboard(nativeModule),
    deviceControl: control.api,
    ...managed,
    pendingNotificationDedup,
    notificationSettings: createNotificationSettings(nativeModule),
    diagnostics: createAppDiagnostics({
      appVersion,
      ...(installedBuild === undefined ? {} : { appVersionCode: installedBuild.versionCode }),
      control: controlService,
      native: nativeModule,
      connectionFacts: () => mobileConnectSnapshot(managed.platformAccount.getRequestTimeline()),
    }),
    // On-device assistant: T0 offline + T2 cloud over one skill table.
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
      let lastOffline: { skillId: string; args: Record<string, unknown>; initial: Promise<void>; turn?: OfflineAssistantTurn } | undefined;
      let persistence: Promise<void> = Promise.resolve();
      let ownerEpoch = 0;
      const persist = (change: (value: Awaited<ReturnType<typeof conversation.load>>) => Awaited<ReturnType<typeof conversation.load>>) => {
        const next = persistence.then(async () => { await conversation.save(change(await conversation.load())); });
        persistence = next.catch(() => logger("assistant history persistence failed"));
        return next;
      };
      const notifyResume = (context: LocalResumeContext) => { for (const listener of resumeListeners) { try { listener(context); } catch { /* UI cannot alter ownership. */ } } };
      const persistOfflineOutcome = (turn: OfflineAssistantTurn, outcome: ReturnType<typeof summarizeSkillResult>, current: () => boolean) => persist((value) => {
        if (!current() || !value.entries.some((entry) => entry.id === turn.entryId)) return value;
        return {
          entries: value.entries.map((entry) => entry.id === turn.entryId ? { ...entry, status: outcome.status, detail: outcome.text } : entry),
          history: [...turn.history, { role: "user", content: turn.input }, { role: "assistant", content: turn.summary + "\n" + outcome.text }],
        };
      });
      const controller = new LocalTaskOwnerController({
        service: controlService, deviceId: deviceIdentity.deviceId, createId: () => ExpoCrypto.randomUUID(),
        onError: (error) => { logger("local continuation failed"); void persist((value) => ({ ...value, entries: [...value.entries, { id: ExpoCrypto.randomUUID(), role: "error", text: error instanceof Error ? error.message : "手机任务续接失败" }] })); },
        onResume: async (context) => {
          const resumeEpoch = ownerEpoch;
          const current = () => ownerEpoch === resumeEpoch && controller.isCurrent(context.taskId, context.generation);
          if (!current()) return;
          const offline = lastOffline;
          await offline?.initial;
          if (!current()) return;
          if (offline && context.reason === "user_resume") {
            // A resumed task must not replay an old offline action automatically.
            await persist((value) => ownerEpoch !== resumeEpoch ? value : ({ ...value, entries: [...value.entries, { id: ExpoCrypto.randomUUID(), role: "assistant", text: "任务已恢复。暂停前的操作未重放，请核对当前状态后明确发起下一步。" }] }));
          } else if (offline) {
            const skill = skillsById.get(offline.skillId);
            if (skill) {
              const result = context.reason === "operation_settled"
                ? await controller.context(skillContext).control!.operationGet(context.operationId)
                : await controller.executeSkill(skill, offline.args, skillContext);
              if (!current()) return;
              const summary = summarizeSkillResult(skill.id, result);
              if (offline.turn) await persistOfflineOutcome(offline.turn, summary, current);
              if (current() && !isControlOperationInFlight(result)) await controller.finishIfIdle();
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
        async runSkill(skillId: string, args: Record<string, unknown>, signal?: AbortSignal, turn?: OfflineAssistantTurn) {
          const skill = skillsById.get(skillId);
          if (skill === undefined) throw new Error("未知技能 " + skillId);
          const validation = validateSkillArgs(skill, args);
          if (!validation.ok) throw new Error(validation.error);
          signal?.throwIfAborted();
          const epoch = ++ownerEpoch;
          lastCloud = undefined;
          const run = (async () => {
            const goal = await controller.startGoal({ originInputId: ExpoCrypto.randomUUID(), input: skill.summarize(args) });
            const current = () => ownerEpoch === epoch && controller.isCurrent(goal.taskId, goal.generation);
            try {
              const result = await controller.executeSkill(skill, args, skillContext, signal);
              if (turn) await persistOfflineOutcome(turn, summarizeSkillResult(skill.id, result), current);
              if (current() && !isControlOperationInFlight(result)) await controller.finishIfIdle();
              return result;
            } catch (error) {
              if (turn && current()) {
                const message = signal?.aborted ? "device/cancelled" : describeError(error);
                await persistOfflineOutcome(turn, summarizeSkillResult(skill.id, { ok: false, error: message }), current);
              }
              throw error;
            }
          })();
          lastOffline = { skillId, args, initial: run.then(() => {}, () => {}), ...(turn ? { turn } : {}) };
          return run;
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
    ...(installedBuild && { appVersionCode: installedBuild.versionCode }),
    appVersion,
    platform: APP_PLATFORM,
  };
  const stopNetwork = startNetwork();
  try {
    await commitAccess(plan, deviceIdentity, platformStorage);
    const active = plan.active ?? await initializeManaged(nativeModule);
    dependencies.access = createAccessManager(nativeModule, active, true, {
      deps: dependencies,
      async close() {
        paused = true;
        pauseManaged(dependencies, stopNetwork);
        freezeNotifications();
      },
    });
  } catch {
    stopNetwork();
    throw new Error("无法保存接入方式，请解锁设备后重试。");
  }
  return dependencies;
}
