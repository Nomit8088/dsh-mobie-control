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
import { FilePolicyEngine, createFilePolicyStore, type FileGrant } from "./device/file-policy.ts";
import { availableSkills, matchSkillOffline, validateSkillArgs } from "./agent/skills.ts";
import { runAgentTurn, type AgentEvent, type ModelTurnRequest } from "./agent/loop.ts";
import { createConversationStore } from "./agent/conversation.ts";
import { createCompatibleModel, createModelSettings } from "./agent/models.ts";
import { createDeepSeekAccount } from "./agent/account.ts";
import { createNativeSkillContext } from "./agent/context.ts";
import { createHostStore } from "./store/host-store.ts";
import { createSecureStore } from "./storage/secure-store.ts";
import { createNativeTransport, createNativeCrypto, createNativeUpdateBridge, createNativeUpdateVerifier } from "./native/index.ts";
import { getNativeModule } from "../modules/dsh-mobile-native/index.ts";
import { runAcceptance, type AcceptanceOptions } from "./selftest.ts";
import { resolveAppVersion } from "./version.ts";

export const APP_PLATFORM = "android";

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
export async function createAppDependencies(): Promise<AppDependencies> {
  const transport = createNativeTransport();
  const crypto = createNativeCrypto();
  // Ensure the device identity exists before the first pairing flow so the UI
  // can show the device id/fingerprint and pairing never blocks on keygen.
  await crypto.ensureIdentity();

  // Created once: the update bridge is both the version source below and the
  // store's APK self-update seam (docs/protocol.md §15).
  const update = createNativeUpdateBridge();
  const appVersion = await readInstalledAppVersion(update);

  const settingsStore: KeyValueStore = createSecureStore("dsh-mobile/settings/v1/");
  const hostStore = createHostStore(createSecureStore("dsh-mobile/hosts/v1/"));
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

  // Device tool channel (protocol §5.12): the executor runs bridge-dispatched
  // calls against the native kernel and reports outcomes over the same socket.
  const nativeModule = getNativeModule();
  // L2 file policy (需求① 读写分离): SAF/appdir grants + write tickets.
  const filePolicy = new FilePolicyEngine(createFilePolicyStore(settingsStore));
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
  const platformKernel = createNativeDeviceKernel(nativeModule);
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
    subscribeClientEvents: hub.subscribe,
    runSelfTest,
    // Only platform seam for attachments: the store stays React/Expo-free.
    readAttachmentBytes,
    // Deliverable preview (protocol §5.11): platform seam for the byte cache.
    deliverablePreview: {
      cache: new DeliverableCache(createExpoCacheOps()),
      cacheKey: deliverableCacheKey,
    },
    deviceTools,
    // On-device assistant (需求③): T0 offline + T2 cloud over one skill table.
    localAssistant: (() => {
      const skillContext = createNativeSkillContext(nativeModule, deviceKernel, deviceExecutor);
      const skills = availableSkills(skillContext);
      const skillsById = new Map(skills.map((skill) => [skill.id, skill]));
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
      return {
        conversation: createConversationStore(settingsStore),
        matchOffline(input: string) {
          const now = Date.now();
          const match = matchSkillOffline(input, now);
          if (match === null) return null;
          return {
            skillId: match.skill.id,
            title: match.skill.title,
            summary: match.skill.summarize(match.args),
            risk: match.skill.risk,
            args: match.args,
          };
        },
        async runSkill(skillId: string, args: Record<string, unknown>, signal?: AbortSignal) {
          const skill = skillsById.get(skillId);
          if (skill === undefined) throw new Error("未知技能 " + skillId);
          const validation = validateSkillArgs(skill, args);
          if (!validation.ok) throw new Error(validation.error);
          signal?.throwIfAborted();
          return await skill.execute(args, skillContext, signal);
        },
        async getModelSettings() {
          return { ...(await models.get()), signedIn: await account.hasSession() };
        },
        saveModelSettings: models.save,
        signIn: account.signIn,
        cancelSignIn: account.cancelSignIn,
        signOut: account.signOut,
        clearApiKey: models.clearKey,
        async runCloud(input: string, confirm: (skillId: string, summary: string, signal?: AbortSignal) => Promise<boolean>, options: {
          signal?: AbortSignal; history?: ModelTurnRequest["messages"]; onEvent?: (event: AgentEvent) => void;
        } = {}) {
          const config = await models.get();
          const credential = config.source === "account" ? await account.getToken() : await models.key(config);
          if (!credential?.trim()) throw new Error(config.source === "account" ? "请先登录 DeepSeek" : "请先配置模型服务的 API Key");
          const callModel = createCompatibleModel({
            config, credential,
            ...(config.source === "account" ? { onUnauthorized: () => account.rejectToken(credential) } : {}),
          });
          return await runAgentTurn({
            input,
            skills,
            context: skillContext,
            callModel,
            ...options,
            confirm: async (skill, args, signal) => confirm(skill.id, skill.summarize(args), signal ?? options.signal),
          });
        },
      };
    })(),
    // APK self-update (docs/protocol.md §15): the store depends on the contract
    // only; a build without the native module reports "unsupported" instead of
    // offering a dead button.
    update,
    verifyUpdateSignature: createNativeUpdateVerifier(),
    appVersion,
    platform: APP_PLATFORM,
  };
  return dependencies;
}
