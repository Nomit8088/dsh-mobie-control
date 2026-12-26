/**
 * Android implementations of the platform contracts, backed by the local Expo module
 * `DshMobileNative` (apps/mobile/modules/dsh-mobile-native).
 *
 * The rest of the app depends only on the read-only contracts
 * (`apps/mobile/src/contracts/{transport,crypto}.ts`), so this file is the single place that
 * knows about the native bridge. Security requirements (docs/shared/protocol.md §2.1, §3.1,
 * §3.3.4; docs/shared/security.md) are enforced in native code:
 *  - TLS peer SPKI pin mismatch aborts before any frame/identity byte is written;
 *  - the Ed25519 private key never crosses into JS; only signatures/public keys do.
 */
import {
  assertAppEventsWssRoute,
  assertBotPublicWssRoute,
  assertBotTailnetRoute,
  assertBusinessRoute,
  assertTailnetRequestUrl,
} from "./business-route.ts";
import { PermissionsAndroid, Platform } from "react-native";
import type { DeviceCrypto, DeviceIdentity } from "../contracts/crypto.ts";
import type { KeyValueStore } from "../contracts/storage.ts";
import type { ApkUpdateBridge, UpdateVerifier } from "../contracts/update.ts";
import type { TailnetProbe, TailnetRuntime } from "../contracts/tailnet.ts";
import {
  PLATFORM_DEFAULT_TIMEOUT_MS,
  PlatformTransportError,
  assertPlatformApiRequest,
  createPlatformGeneration,
  pickPlatformResponseHeaders,
  platformGenerationMatches,
  resolvePlatformOrigin,
} from "../contracts/platform-transport.ts";
import type {
  PlatformApiRequest,
  PlatformApiResponse,
  PlatformApiTransport,
  PlatformTransportErrorCode,
  PlatformTransportGeneration,
} from "../contracts/platform-transport.ts";
import {
  TlsPinMismatchError,
  TransportError,
} from "../contracts/transport.ts";
import type {
  PinnedHttpResponse,
  PinnedRequestOptions,
  PinnedSocket,
  PinnedSocketHandlers,
  PinnedTransport,
  PublicWssOpenOptions,
  PublicWssSocket,
  PublicWssSocketHandlers,
  PublicWssTransport,
  TlsInfo,
} from "../contracts/transport.ts";
import {
  getNativeModule,
  isNativeModuleLinked,
  type DshMobileNativeModule,
  type NativeDeviceIdentity,
  type NativePlatformFenceRecord,
  type NativePlatformScopeRecord,
  type NativePublicWssEvent,
  type NativeSocketEvent,
} from "../../modules/dsh-mobile-native/index.ts";
import type {
  PlatformInboxRecord,
  PlatformNotificationNativeBridge,
} from "./platform-notification-runtime.ts";
import type { PlatformRuntimeFence, PlatformScope } from "../store/platform-scope.ts";

// ---------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------

const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const MAX_RANDOM_BYTES = 4096;

/** Decodes base64url (padding optional) without relying on `atob`/`Buffer` availability. */
function decodeBase64Url(text: string): Uint8Array {
  const trimmed = text.endsWith("=") ? text.replace(/=+$/, "") : text;
  if (trimmed.length % 4 === 1) {
    throw new Error("invalid base64url length");
  }
  const output = new Uint8Array(Math.floor((trimmed.length * 3) / 4));
  let buffer = 0;
  let bits = 0;
  let index = 0;
  for (let offset = 0; offset < trimmed.length; offset += 1) {
    const value = BASE64URL_ALPHABET.indexOf(trimmed.charAt(offset));
    if (value < 0) {
      throw new Error("invalid base64url character");
    }
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      output[index] = (buffer >> bits) & 0xff;
      index += 1;
    }
  }
  return output.slice(0, index);
}

interface NativeCodedError extends Error {
  code?: string;
}

function readNativeError(error: unknown): { code: string; message: string } {
  if (error instanceof Error) {
    const code = (error as NativeCodedError).code;
    return {
      code: typeof code === "string" && code.length > 0 ? code : "ERR_NATIVE",
      message: error.message,
    };
  }
  return { code: "ERR_NATIVE", message: String(error) };
}

const NON_RETRYABLE_CODES = new Set([
  "ERR_INVALID_ARGUMENT",
  "ERR_URL_NOT_SECURE",
  "ERR_UNEXPECTED_BINARY_FRAME",
]);

/**
 * Maps a native rejection to the contract error types. A TLS pin mismatch must always surface
 * as `TlsPinMismatchError` and must never be treated as a retryable network blip.
 */
function toTransportError(error: unknown, expectedSpkiB64: string): Error {
  const { code, message } = readNativeError(error);
  if (code === "ERR_TLS_PIN_MISMATCH") {
    const actual = message.trim().length > 0 ? message.trim() : undefined;
    return new TlsPinMismatchError(expectedSpkiB64, actual);
  }
  const transportError = new TransportError(message, !NON_RETRYABLE_CODES.has(code));
  Object.assign(transportError, { nativeCode: code });
  return transportError;
}

function tryParseJson(text: string): unknown | undefined {
  const trimmed = text.trim();
  if (trimmed.length === 0) return undefined;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch (error) {
    return undefined;
  }
}

function toDeviceIdentity(nativeIdentity: NativeDeviceIdentity): DeviceIdentity {
  return {
    deviceId: nativeIdentity.deviceId,
    publicKeyB64url: nativeIdentity.publicKeyB64url,
  };
}

// ---------------------------------------------------------------------------------------
// Pinned transport (contracts/transport.ts)
// ---------------------------------------------------------------------------------------

interface SocketState {
  handlers: PinnedSocketHandlers;
  opened?: boolean;
  /** Only one terminal (`close`/`onClose`) callback may reach JS. */
  closed: boolean;
  /** A `close()` was requested; further `send()` calls are a no-op. */
  closeRequested: boolean;
}

let nextRequestId = 1;
function requestAborted(): Error {
  const error = new Error("请求已取消");
  error.name = "AbortError";
  return error;
}

let nextSocketId = 1;
const socketStates = new Map<number, SocketState>();
let socketEventSubscription: { remove(): void } | null = null;

function socketProbe(native: DshMobileNativeModule, id: number, state: SocketState): TailnetProbe | undefined {
  if (!native.tailnetProbePath) return undefined;
  const current = () => state.opened && !state.closed && !state.closeRequested && socketStates.get(id) === state;
  return async () => {
    if (!current()) return { path: "unknown" };
    try {
      const sample = await native.tailnetProbePath?.(id);
      if (current() && sample && (sample.path === "direct" || sample.path === "derp" || sample.path === "peer-relay")
        && Number.isInteger(sample.latencyMs) && sample.latencyMs > 0 && sample.latencyMs <= 3000) {
        return { path: sample.path, latencyMs: sample.latencyMs };
      }
    } catch { /* Network retirement and unavailable native probes are inconclusive. */ }
    return { path: "unknown" };
  };
}

function describeSocketFailure(event: NativeSocketEvent): string {
  if (event.errorCode === "ERR_TLS_PIN_MISMATCH") {
    const expected = event.expectedSpkiB64 ?? "";
    const actual = event.actualSpkiB64 ?? "";
    return "TLS SPKI pin mismatch: expected " + expected + ", got " + actual;
  }
  return event.message ?? "websocket error";
}

function ensureSocketEventSubscription(nativeModule: DshMobileNativeModule): void {
  if (socketEventSubscription !== null) return;
  socketEventSubscription = nativeModule.addListener("onSocketEvent", (event: NativeSocketEvent) => {
    const state = socketStates.get(event.socketId);
    if (state === undefined) return;
    if (state.closeRequested && event.event !== "close") return;
    switch (event.event) {
      case "open":
        state.opened = true;
        state.handlers.onOpen?.();
        break;
      case "text":
        state.handlers.onText(event.text ?? "");
        break;
      case "error":
        state.opened = false;
        state.handlers.onError(describeSocketFailure(event), event.errorCode, {
          httpStatus: event.httpStatus, retryAfterMs: event.retryAfterMs, authorityRefreshing: event.authorityRefreshing,
        });
        break;
      case "close": {
        if (state.closed) return;
        state.closed = true;
        socketStates.delete(event.socketId);
        state.handlers.onClose(event.code ?? 1006, event.reason ?? "");
        break;
      }
      default:
        break;
    }
  });
}

/**
 * Android `PinnedTransport`: OkHttp HTTPS/WSS behind a native X509TrustManager that compares
 * the peer SPKI to `expectedSpkiB64` (docs/shared/protocol.md §2.1, §14.4).
 */
export function createNativeTransport(): PinnedTransport {
  const nativeModule = getNativeModule();

  return {
    kind: "android",

    async request(
      url: string,
      expectedSpkiB64: string,
      options?: PinnedRequestOptions
    ): Promise<PinnedHttpResponse> {
      assertTailnetRequestUrl(url);
      const signal = options?.signal;
      if (signal?.aborted) throw requestAborted();
      const requestId = nextRequestId++;
      let finished = false;
      let onAbort: (() => void) | undefined;
      try {
        const response = await new Promise<Awaited<ReturnType<DshMobileNativeModule["request"]>>>((resolve, reject) => {
          onAbort = () => {
            if (finished) return;
            finished = true;
            // Native keeps a bounded tombstone if cancellation beats request startup.
            void nativeModule.cancelRequest(requestId).catch(() => undefined);
            reject(requestAborted());
          };
          signal?.addEventListener("abort", onAbort, { once: true });
          if (signal?.aborted) { onAbort(); return; }
          nativeModule.request(url, expectedSpkiB64, options?.method ?? "GET", options?.headers ?? {}, options?.body ?? null, requestId)
            .then((value) => { if (!finished) { finished = true; resolve(value); } }, (error: unknown) => { if (!finished) { finished = true; reject(error); } });
        });
        if (signal?.aborted) throw requestAborted();
        const tls: TlsInfo = {
          protocol: response.tls.protocol,
          cipher: response.tls.cipher,
          peerSpkiB64: response.tls.peerSpkiB64,
        };
        const result: PinnedHttpResponse = {
          status: response.status,
          text: response.text,
          tls,
        };
        const json = tryParseJson(response.text);
        if (json !== undefined) {
          result.json = json;
        }
        return result;
      } catch (error) {
        if (signal?.aborted) throw requestAborted();
        throw toTransportError(error, expectedSpkiB64);
      } finally {
        finished = true;
        if (onAbort) signal?.removeEventListener("abort", onAbort);
      }
    },

    openSocket(
      url: string,
      expectedSpkiB64: string,
      handlers: PinnedSocketHandlers
    ): PinnedSocket {
      assertBusinessRoute(url, "socket");
      const socketId = nextSocketId;
      nextSocketId += 1;
      ensureSocketEventSubscription(nativeModule);

      const state: SocketState = { handlers, closed: false, closeRequested: false };
      socketStates.set(socketId, state);

      nativeModule.openSocket(url, expectedSpkiB64, socketId).catch((error: unknown) => {
        const current = socketStates.get(socketId);
        if (current === undefined || current.closed) return;
        current.closed = true;
        socketStates.delete(socketId);
        if (!current.closeRequested) current.handlers.onError(toTransportError(error, expectedSpkiB64).message, readNativeError(error).code);
        current.handlers.onClose(current.closeRequested ? 1000 : 1006, current.closeRequested ? "closed" : "open-failed");
      });

      return {
        probeTailnetPath: socketProbe(nativeModule, socketId, state),
        async bindControlIdentity(identity) {
          const current = socketStates.get(socketId);
          if (!current || current.closed || current.closeRequested) throw new TransportError("控制连接已结束", false);
          await nativeModule.deviceControlBindConnection(socketId, identity.connectionId, identity.sourceId);
        },
        send(text: string): void {
          const current = socketStates.get(socketId);
          if (current === undefined || current.closeRequested) return;
          nativeModule.sendSocket(socketId, text).catch((error: unknown) => {
            const active = socketStates.get(socketId);
            if (active === undefined) return;
            active.handlers.onError(toTransportError(error, expectedSpkiB64).message, readNativeError(error).code);
          });
        },
        close(code?: number, reason?: string): void {
          const current = socketStates.get(socketId);
          if (current === undefined || current.closeRequested) return;
          current.closeRequested = true;
          nativeModule.closeSocket(socketId, code ?? 1000, reason ?? "").catch((error: unknown) => {
            const active = socketStates.get(socketId);
            if (active === undefined || active.closed) return;
            active.closed = true;
            socketStates.delete(socketId);
            active.handlers.onError(toTransportError(error, expectedSpkiB64).message, readNativeError(error).code);
            active.handlers.onClose(1006, "close-failed");
          });
        },
      };
    },
  };
}

// ---------------------------------------------------------------------------------------
// Public WSS transport (`/bot/v1`, ADR-1 / ADR-6) + Tailnet Bot pinned adapter
// ---------------------------------------------------------------------------------------

interface PublicWssSocketState {
  handlers: PublicWssSocketHandlers;
  closed: boolean;
  closeRequested: boolean;
}

let nextPublicWssSocketId = 1;
const publicWssSocketStates = new Map<number, PublicWssSocketState>();
let publicWssEventSubscription: { remove(): void } | null = null;

function ensurePublicWssEventSubscription(nativeModule: DshMobileNativeModule): void {
  if (publicWssEventSubscription !== null) return;
  publicWssEventSubscription = nativeModule.addListener("onPublicWssEvent", (event: NativePublicWssEvent) => {
    const state = publicWssSocketStates.get(event.socketId);
    if (state === undefined) return;
    if (state.closeRequested && event.event !== "close") return;
    switch (event.event) {
      case "open":
        state.handlers.onOpen?.();
        break;
      case "text":
        state.handlers.onText(event.text ?? "");
        break;
      case "error":
        state.handlers.onError(event.message ?? "public wss error", event.errorCode);
        break;
      case "close": {
        if (state.closed) return;
        state.closed = true;
        publicWssSocketStates.delete(event.socketId);
        state.handlers.onClose(event.code ?? 1006, event.reason ?? "");
        break;
      }
      default:
        break;
    }
  });
}

/**
 * Android `PublicWssTransport`: system-CA OkHttp WebSocket for `/bot/v1`, fenced natively by
 * `PlatformGenerationGate` and completely isolated from Tailscale SOCKS and `DeviceControlRuntime`.
 */
export function createNativePublicWssTransport(): PublicWssTransport {
  const nativeModule = getNativeModule();

  return {
    kind: "android",

    openSocket(
      url: string,
      options: PublicWssOpenOptions,
      handlers: PublicWssSocketHandlers,
    ): PublicWssSocket {
      const canonicalUrl = options.platformOrigin !== undefined
        ? assertAppEventsWssRoute(url, options.platformOrigin)
        : assertBotPublicWssRoute(url);
      if (
        typeof nativeModule.publicWssOpen !== "function" ||
        typeof nativeModule.publicWssSend !== "function" ||
        typeof nativeModule.publicWssClose !== "function"
      ) {
        throw new TransportError("当前安装包版本不支持 Bot 公网通道，请更新 App", false);
      }
      const socketId = nextPublicWssSocketId++;
      ensurePublicWssEventSubscription(nativeModule);

      const state: PublicWssSocketState = { handlers, closed: false, closeRequested: false };
      publicWssSocketStates.set(socketId, state);

      const headers = options.headers ? { ...options.headers } : null;
      nativeModule.publicWssOpen(canonicalUrl, socketId, { ...options.generation }, headers).catch((error: unknown) => {
        const current = publicWssSocketStates.get(socketId);
        if (current === undefined || current.closed) return;
        current.closed = true;
        publicWssSocketStates.delete(socketId);
        const { code, message } = readNativeError(error);
        if (!current.closeRequested) current.handlers.onError(message, code);
        current.handlers.onClose(current.closeRequested ? 1000 : 1006, current.closeRequested ? "closed" : "open-failed");
      });

      return {
        send(text: string): void {
          const current = publicWssSocketStates.get(socketId);
          if (current === undefined || current.closeRequested) return;
          nativeModule.publicWssSend!(socketId, text).catch((error: unknown) => {
            const active = publicWssSocketStates.get(socketId);
            if (active === undefined) return;
            const { code, message } = readNativeError(error);
            active.handlers.onError(message, code);
          });
        },
        close(code?: number, reason?: string): void {
          const current = publicWssSocketStates.get(socketId);
          if (current === undefined || current.closeRequested) return;
          current.closeRequested = true;
          nativeModule.publicWssClose!(socketId, code ?? 1000, reason ?? "").catch((error: unknown) => {
            const active = publicWssSocketStates.get(socketId);
            if (active === undefined || active.closed) return;
            active.closed = true;
            publicWssSocketStates.delete(socketId);
            const { code: nativeCode, message } = readNativeError(error);
            active.handlers.onError(message, nativeCode);
            active.handlers.onClose(1006, "close-failed");
          });
        },
      };
    },

    closeAll(): void {
      if (typeof nativeModule.publicWssCloseAll === "function") {
        void nativeModule.publicWssCloseAll().catch(() => undefined);
      }
    },
  };
}

/**
 * Reuses the native pinned-TLS socket path specifically for `tailnet-wss` `/bot/v1` nodes,
 * enforcing `assertBotTailnetRoute` and never binding `DeviceControlRuntime`.
 */
export function createNativeBotTailnetTransport(): Pick<PinnedTransport, "kind" | "openSocket"> {
  const nativeModule = getNativeModule();
  return {
    kind: "android",
    openSocket(url: string, expectedSpkiB64: string, handlers: PinnedSocketHandlers): PinnedSocket {
      const canonicalUrl = assertBotTailnetRoute(url);
      const socketId = nextSocketId++;
      ensureSocketEventSubscription(nativeModule);
      const state: SocketState = { handlers, closed: false, closeRequested: false };
      socketStates.set(socketId, state);

      nativeModule.openSocket(canonicalUrl, expectedSpkiB64, socketId).catch((error: unknown) => {
        const current = socketStates.get(socketId);
        if (current === undefined || current.closed) return;
        current.closed = true;
        socketStates.delete(socketId);
        if (!current.closeRequested) current.handlers.onError(toTransportError(error, expectedSpkiB64).message, readNativeError(error).code);
        current.handlers.onClose(current.closeRequested ? 1000 : 1006, current.closeRequested ? "closed" : "open-failed");
      });

      return {
        probeTailnetPath: socketProbe(nativeModule, socketId, state),
        send(text: string): void {
          const current = socketStates.get(socketId);
          if (current === undefined || current.closeRequested) return;
          nativeModule.sendSocket(socketId, text).catch((error: unknown) => {
            const active = socketStates.get(socketId);
            if (active === undefined) return;
            active.handlers.onError(toTransportError(error, expectedSpkiB64).message, readNativeError(error).code);
          });
        },
        close(code?: number, reason?: string): void {
          const current = socketStates.get(socketId);
          if (current === undefined || current.closeRequested) return;
          current.closeRequested = true;
          nativeModule.closeSocket(socketId, code ?? 1000, reason ?? "").catch((error: unknown) => {
            const active = socketStates.get(socketId);
            if (active === undefined || active.closed) return;
            active.closed = true;
            socketStates.delete(socketId);
            active.handlers.onError(toTransportError(error, expectedSpkiB64).message, readNativeError(error).code);
            active.handlers.onClose(1006, "close-failed");
          });
        },
      };
    },
  };
}

/** One adapter for the process-wide native node; constructing it never starts or logs in. */
export function createNativeTailnet(): TailnetRuntime {
  const nativeModule = getNativeModule();
  return {
    status: () => nativeModule.tailnetStatus(),
    start: () => nativeModule.tailnetStart(),
    restart: () => nativeModule.tailnetRestart
      ? nativeModule.tailnetRestart()
      : nativeModule.tailnetStop().then(() => nativeModule.tailnetStart()),
    startWithAuthKey: (authKey, hostname) => nativeModule.tailnetStartWithAuthKey(authKey, hostname),
    stop: () => nativeModule.tailnetStop(),
  };
}

// ---------------------------------------------------------------------------------------
// APK update bridge (contracts/update.ts, docs/shared/protocol.md §15)
// ---------------------------------------------------------------------------------------

/**
 * Android `ApkUpdateBridge`.
 *
 * Native transport fetches the public Gateway manifest and streams the APK to disk.
 * The App verifies the manifest and compares it with the installed build.
 */
export function createNativeUpdateBridge(origin: string): ApkUpdateBridge {
  const nativeModule = getNativeModule();

  return {
    getBuildInfo: () => nativeModule.getAppBuildInfo(),

    async requestManifest() {
      const { status, body } = await nativeModule.requestUpdateManifest();
      return { status, json: status === 200 ? tryParseJson(body) : undefined };
    },

    async downloadApk(input) {
      if (Platform.OS === "android" && Number(Platform.Version) >= 33) {
        // Permission belongs to the user's download action; denial does not block the service.
        await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS).catch(() => undefined);
      }
      const value = await nativeModule.downloadUpdateApk(
        input.fileUrl,
        input.expectedSha256,
        input.expectedSizeBytes,
      );
      return { path: value.path, sizeBytes: value.sizeBytes, sha256: value.sha256 };
    },

    async getDownloadState() {
      return nativeModule.getUpdateDownloadState();
    },

    subscribeDownloadState(listener) {
      const subscription = nativeModule.addListener("onUpdateDownloadEvent", (snapshot) => {
        if (snapshot.origin === origin) listener(snapshot);
      });
      return () => subscription.remove();
    },

    async installApk(path: string) {
      await nativeModule.installUpdateApk(path);
    },

    async clearDownloads() {
      await nativeModule.clearUpdateFiles();
    },
  };
}

/** Ed25519 verify for the update manifest, backed by the native module. */
export function createNativeUpdateVerifier(): UpdateVerifier {
  const nativeModule = getNativeModule();
  return (publicKeyB64url, context, signatureB64url) =>
    nativeModule.verifyText(publicKeyB64url, context, signatureB64url);
}

// ---------------------------------------------------------------------------------------
// Device crypto (contracts/crypto.ts)
// ---------------------------------------------------------------------------------------

/**
 * Android `DeviceCrypto`: Ed25519 identity whose private key is sealed inside Android
 * Keystore-backed native storage; signing happens in Kotlin (docs/shared/security.md).
 */
export function createNativeCrypto(): DeviceCrypto {
  const nativeModule = getNativeModule();

  return {
    async ensureIdentity(): Promise<DeviceIdentity> {
      return toDeviceIdentity(await nativeModule.ensureIdentity());
    },

    async getIdentity(): Promise<DeviceIdentity | null> {
      const identity = await nativeModule.getIdentity();
      return identity === null ? null : toDeviceIdentity(identity);
    },

    async deleteIdentity(): Promise<void> {
      await nativeModule.deleteIdentity();
    },

    async signText(context: string): Promise<string> {
      return nativeModule.signText(context);
    },

    async verifyText(
      publicKeyB64url: string,
      context: string,
      signatureB64url: string
    ): Promise<boolean> {
      return nativeModule.verifyText(publicKeyB64url, context, signatureB64url);
    },

    async randomBytes(length: number): Promise<Uint8Array> {
      if (!Number.isInteger(length) || length <= 0 || length > MAX_RANDOM_BYTES) {
        throw new RangeError("randomBytes length must be an integer in 1.." + MAX_RANDOM_BYTES);
      }
      return decodeBase64Url(await nativeModule.randomBytes(length));
    },
  };
}

// ---------------------------------------------------------------------------------------
// Platform API transport + secure store (contracts/platform-transport.ts, phase C items 16-18)
// ---------------------------------------------------------------------------------------

let nextPlatformRequestId = 1;

const PLATFORM_TRANSPORT_ERROR_CODES: ReadonlySet<string> = new Set<PlatformTransportErrorCode>([
  "origin-mismatch",
  "insecure-transport",
  "redirect",
  "credential-leak",
  "invalid-request",
  "timeout",
  "cancelled",
  "network",
  "response-too-large",
  "generation-stale",
]);

function platformAborted(): PlatformTransportError {
  return new PlatformTransportError("cancelled", "请求已取消");
}

/** Map a native rejection to the platform-transport contract error (stable codes, no key material). */
function platformNativeError(error: unknown): Error {
  if (error instanceof PlatformTransportError) return error;
  const { code, message } = readNativeError(error);
  const mapped: PlatformTransportErrorCode = PLATFORM_TRANSPORT_ERROR_CODES.has(code)
    ? (code as PlatformTransportErrorCode)
    : code === "ERR_INVALID_ARGUMENT"
      ? "invalid-request"
      : "network";
  return new PlatformTransportError(mapped, message, undefined, code);
}

export interface NativePlatformTransportOptions {
  /** Single configured public HTTPS origin. */
  origin: string;
  /** Stable per-boot identifier; also the generation boot id. */
  bootId: string;
}

/**
 * Android `PlatformApiTransport`: the App’s independent system-network HTTPS client. The Kotlin layer enforces the single configured
 * origin, "no redirects", header isolation and the boot/connection/task generation fence; this
 * adapter mirrors the JS-owned generation triple into the native gate and maps native rejection
 * codes to the contract error type. Pure policy is proven on a JVM; real Android CA/SNI/DNS is the
 * A-04/device-pending boundary.
 */
export async function createNativePlatformTransport(options: NativePlatformTransportOptions): Promise<PlatformApiTransport> {
  const nativeModule = getNativeModule();
  const origin = resolvePlatformOrigin(options.origin, false).origin;
  let generation: PlatformTransportGeneration = createPlatformGeneration(options.bootId, 0, 0);
  // This also persists the native configured marker. Finish it before hydrating App credentials.
  await nativeModule.platformTransportConfigure(origin, options.bootId);

  return {
    kind: "android",
    origin,
    authenticatedHttps: true,

    setGeneration(next: PlatformTransportGeneration): void {
      generation = next;
      void nativeModule.platformTransportSetGeneration(next).catch(() => undefined);
    },

    currentGeneration(): PlatformTransportGeneration {
      return generation;
    },

    async request(request: PlatformApiRequest): Promise<PlatformApiResponse> {
      // Contract-level validation (single origin, no credential on trust paths, safe headers, body
      // size) runs in JS too so both backends reject the same bad input before a byte is sent.
      assertPlatformApiRequest(request, origin);
      const signal = request.signal;
      if (signal?.aborted) throw platformAborted();
      if (!platformGenerationMatches(request.generation, generation)) {
        throw new PlatformTransportError("generation-stale", "stale platform generation before send");
      }
      const adopted = await nativeModule.platformTransportSetGeneration(request.generation);
      if (!platformGenerationMatches(request.generation, adopted)
        || !platformGenerationMatches(request.generation, generation)) {
        throw new PlatformTransportError("generation-stale", "stale platform generation before native send");
      }
      if (signal?.aborted) throw platformAborted();
      const requestId = nextPlatformRequestId++;

      let onAbort: (() => void) | undefined;
      const aborted = new Promise<never>((_resolve, reject) => {
        onAbort = () => {
          // Bounded native tombstone: cancellation may beat request startup.
          void nativeModule.platformTransportCancel(requestId).catch(() => undefined);
          reject(platformAborted());
        };
        signal?.addEventListener("abort", onAbort, { once: true });
      });

      try {
        if (signal?.aborted) onAbort?.();
        const responsePromise = nativeModule.platformRequest(
          request.path,
          request.method,
          request.body ?? null,
          request.credential === undefined ? null : request.credential.token,
          request.headers ?? null,
          { ...request.generation, requestId, timeoutMs: request.timeoutMs ?? PLATFORM_DEFAULT_TIMEOUT_MS }
        );
        const native = await Promise.race([responsePromise, aborted]);
        if (signal?.aborted) throw platformAborted();
        const generationAtSend = request.generation;
        // A generation bump during the round trip means this response must not be committed.
        if (!platformGenerationMatches(generationAtSend, generation)) {
          throw new PlatformTransportError("generation-stale", "stale platform generation after send");
        }
        const headers = pickPlatformResponseHeaders(native.headers);
        return {
          origin: native.origin,
          status: native.status,
          body: native.body,
          ...(headers ? { headers } : {}),
          generation: {
            bootId: generationAtSend.bootId,
            connectionGeneration: native.connectionGeneration,
            taskGeneration: generationAtSend.taskGeneration,
          },
        };
      } catch (error) {
        if (signal?.aborted) throw platformAborted();
        throw platformNativeError(error);
      } finally {
        if (onAbort) signal?.removeEventListener("abort", onAbort);
      }
    },
  };
}

/**
 * Android `PlatformSecureStore` as a `KeyValueStore`: Android Keystore AES-GCM + AtomicFile with a
 * durable commit. A rejected write/delete surfaces as an error (never silently "succeeds"), which
 * is what lets the account client keep a recoverable state instead of claiming a safe logout.
 */
export function createNativePlatformStore(): KeyValueStore {
  const nativeModule = getNativeModule();
  return {
    commitDispatchLocks: (oldRaw, oldGuard, raw, digest) => nativeModule.commitDispatchLocks(oldRaw, oldGuard, raw, digest),
    get: (key: string): Promise<string | null> => nativeModule.platformSecureGet(key),
    set: async (key: string, value: string): Promise<void> => {
      await nativeModule.platformSecureSet(key, value);
    },
    delete: async (key: string): Promise<void> => {
      await nativeModule.platformSecureDelete(key);
    },
    keys: (prefix?: string): Promise<string[]> => nativeModule.platformSecureKeys(prefix ?? ""),
  };
}

/**
 * Scope-record adapter used by the native notification bridge. `platformScopeKey` is canonical JSON
 * of the scope, so the scopeKey-based runtime bridge round-trips back to the full scope record.
 */
function toNativePlatformScope(scope: PlatformScope): NativePlatformScopeRecord {
  return {
    accountId: scope.accountId,
    hostId: scope.hostId,
    registrationId: scope.registrationId,
    bindingId: scope.bindingId,
  };
}

function scopeFromScopeKey(scopeKey: string): PlatformScope {
  let value: unknown;
  try {
    value = JSON.parse(scopeKey);
  } catch {
    throw new Error("invalid platform scope key");
  }
  if (typeof value !== "object" || value === null) throw new Error("invalid platform scope key");
  const record = value as Record<string, unknown>;
  const { accountId, hostId, registrationId, bindingId } = record;
  if (
    typeof accountId !== "string" ||
    typeof hostId !== "string" ||
    typeof registrationId !== "string" ||
    typeof bindingId !== "string"
  ) {
    throw new Error("invalid platform scope key");
  }
  return { accountId, hostId, registrationId, bindingId } as PlatformScope;
}

function toNativePlatformFence(fence: PlatformRuntimeFence): NativePlatformFenceRecord {
  return {
    bootId: fence.bootId,
    connectionGeneration: fence.connectionGeneration,
    taskGeneration: fence.taskGeneration,
  };
}

/**
 * Adapts the native `DshMobileNative` platform-notification entrypoints to the scopeKey-based bridge
 * that `createPlatformNotificationRuntime` expects. Android performs the ordered retirement in one
 * call while holding the notification service lock. The following runtime steps are already complete
 * once Android reports success.
 */
export function createNativePlatformNotificationBridge(): PlatformNotificationNativeBridge {
  const nativeModule = getNativeModule();
  return {
    async listInbox(scopeKey: string): Promise<readonly PlatformInboxRecord[]> {
      const records = await nativeModule.platformNotificationsInbox(toNativePlatformScope(scopeFromScopeKey(scopeKey)));
      return records.map((record) => ({
        recordId: record.recordId,
        scopeKey: record.scopeKey,
        kind: record.kind,
        ...(record.sessionId === undefined ? {} : { sessionId: record.sessionId }),
        actionIds: record.actionIds,
        createdAt: record.createdAt,
        ...(record.expiresAt === undefined ? {} : { expiresAt: record.expiresAt }),
      }));
    },
    ...(typeof nativeModule.platformNotificationsSetLogin === "function" && {
      setLogin: (key: string | null) => nativeModule.platformNotificationsSetLogin!(key),
    }),
    ...(typeof nativeModule.platformNotificationsRebindScopeForLogin === "function" && {
      rebindScope: (scope: PlatformScope, fence: PlatformRuntimeFence, key: string) => nativeModule.platformNotificationsRebindScopeForLogin!(
        toNativePlatformScope(scope), toNativePlatformFence(fence), key),
    }),
    bindScope(scope, fence, loginKey) {
      if (loginKey && nativeModule.platformNotificationsBindScopeForLogin) {
        return nativeModule.platformNotificationsBindScopeForLogin(toNativePlatformScope(scope), toNativePlatformFence(fence), loginKey);
      }
      return nativeModule.platformNotificationsBindScope(toNativePlatformScope(scope), toNativePlatformFence(fence));
    },
    cancel(scope, fence, id) {
      return nativeModule.platformNotificationsCancel?.(toNativePlatformScope(scope), toNativePlatformFence(fence), id) ?? Promise.resolve(false);
    },
    async unbindScope(scope, fence) {
      await nativeModule.platformNotificationsUnbindScope(toNativePlatformScope(scope), toNativePlatformFence(fence));
    },
    async retireSession(scope, fence, sessionId) {
      const retired = await nativeModule.platformNotificationsRetireSession(toNativePlatformScope(scope), toNativePlatformFence(fence), sessionId);
      if (!retired) throw new Error("Native session notification retirement failed");
    },
    async record(record, scope, fence, alert) {
      const nativeScope = toNativePlatformScope(scope);
      const nativeFence = toNativePlatformFence(fence);
      if (alert && record.sessionId !== undefined) {
        const title = record.title?.trim() || "Cetus";
        const body = record.body?.trim() || "会话有更新，打开应用查看";
        const conceal = record.conceal ?? true;
        const shown = await nativeModule.showNotification({
          id: record.recordId, title, body, conceal,
          kind: record.kind, hostId: scope.hostId, bindingId: scope.bindingId, sessionId: record.sessionId,
          ...(record.pendingId && { pendingId: record.pendingId }), ...(record.pushEventId && { pushEventId: record.pushEventId }),
          scope: nativeScope, fence: nativeFence, ...(record.expiresAt === undefined ? {} : { expiresAt: record.expiresAt }),
          ...(record.accessRevision === undefined ? {} : { accessRevision: record.accessRevision }),
        }).then(() => true, () => false);
        if (shown) return; // Native show already recorded the shell-only action.
      }
      const recorded = await nativeModule.platformNotificationsRecord(nativeScope, nativeFence, {
        recordId: record.recordId,
        kind: record.kind,
        ...(record.sessionId === undefined ? {} : { sessionId: record.sessionId }),
        actionIds: [...record.actionIds],
        createdAt: record.createdAt,
        ...(record.expiresAt === undefined ? {} : { expiresAt: record.expiresAt }),
      });
      if (!recorded) throw new Error("Native notification record refused");
    },
    async markRetired(scopeKey: string, categories: readonly string[]): Promise<void> {
      const result = await nativeModule.platformNotificationsRetireScope(
        toNativePlatformScope(scopeFromScopeKey(scopeKey)),
        [...categories],
      );
      if (!result.completed || !result.retired) throw new Error("Native platform notification retirement failed");
    },
    async cancelVisible(): Promise<void> {},
    async clearRecords(): Promise<void> {},
  };
}

// ---------------------------------------------------------------------------------------
// Diagnostics (not part of the contracts; used by bootstrap/dev screens)
// ---------------------------------------------------------------------------------------export { isNativeModuleLinked };

/** Native identity storage mode when an identity exists, e.g. for a dev/status screen. */
export async function getNativeIdentityStorageMode(): Promise<string | null> {
  const identity = await getNativeModule().getIdentity();
  return identity === null ? null : identity.storageMode;
}
