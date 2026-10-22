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
import type { KeyValueStore } from "./contracts/storage.ts";
import type { ApkUpdateBridge } from "./contracts/update.ts";
import type { AppDependencies, RunSelfTestRow } from "./store/deps.ts";
import { createChatReducer } from "./chat/index.ts";
import { createAppClient, pairWithQr, createPairingApi } from "./protocol/index.ts";
import { readAttachmentBytes } from "./attachments/picker.ts";
import { createHostStore } from "./store/host-store.ts";
import { createSecureStore } from "./storage/secure-store.ts";
import { createNativeTransport, createNativeCrypto, createNativeUpdateBridge, createNativeUpdateVerifier } from "./native/index.ts";
import { runAcceptance, type AcceptanceOptions } from "./selftest.ts";
import { resolveAppVersion } from "./version.ts";

export const APP_PLATFORM = "android";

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
