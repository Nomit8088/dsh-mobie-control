/**
 * Android implementations of the platform contracts, backed by the local Expo module
 * `DshMobileNative` (apps/mobile/modules/dsh-mobile-native).
 *
 * The rest of the app depends only on the read-only contracts
 * (`apps/mobile/src/contracts/{transport,crypto}.ts`), so this file is the single place that
 * knows about the native bridge. Security requirements (docs/shared/protocol.md §2.1, §3.1,
 * §3.3.4; docs/archive/design/security-v1-draft.md §5.1, §11) are enforced in native code:
 *  - TLS peer SPKI pin mismatch aborts before any frame/identity byte is written;
 *  - the Ed25519 private key never crosses into JS; only signatures/public keys do.
 */
import { assertBusinessRoute } from "./business-route.ts";
import { PermissionsAndroid, Platform } from "react-native";
import type { DeviceCrypto, DeviceIdentity } from "../contracts/crypto.ts";
import type { ApkUpdateBridge, UpdateVerifier } from "../contracts/update.ts";
import type { TailnetRuntime } from "../contracts/tailnet.ts";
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
  TlsInfo,
} from "../contracts/transport.ts";
import {
  getNativeModule,
  isNativeModuleLinked,
  type DshMobileNativeModule,
  type NativeDeviceIdentity,
  type NativeSocketEvent,
} from "../../modules/dsh-mobile-native/index.ts";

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
        state.handlers.onOpen?.();
        break;
      case "text":
        state.handlers.onText(event.text ?? "");
        break;
      case "error":
        state.handlers.onError(describeSocketFailure(event));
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
      assertBusinessRoute(url, "request");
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
        if (!current.closeRequested) current.handlers.onError(toTransportError(error, expectedSpkiB64).message);
        current.handlers.onClose(current.closeRequested ? 1000 : 1006, current.closeRequested ? "closed" : "open-failed");
      });

      return {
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
            active.handlers.onError(toTransportError(error, expectedSpkiB64).message);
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
            active.handlers.onError(toTransportError(error, expectedSpkiB64).message);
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
    login: () => nativeModule.tailnetLogin(),
    stop: () => nativeModule.tailnetStop(),
    logout: () => nativeModule.tailnetLogout(),
  };
}

// ---------------------------------------------------------------------------------------
// APK update bridge (contracts/update.ts, docs/shared/protocol.md §15)
// ---------------------------------------------------------------------------------------

/**
 * Android `ApkUpdateBridge`.
 *
 * Trust split, deliberately:
 *  - this layer transports bytes (small manifest JSON over the pinned request path,
 *    the big APK streamed natively to disk) and reports facts;
 *  - the DECISION (verify signature, compare versionCode) stays in the pure app
 *    layer, so it is unit-testable and cannot be bypassed by native code.
 */
export function createNativeUpdateBridge(): ApkUpdateBridge {
  const nativeModule = getNativeModule();

  return {
    async getBuildInfo() {
      const info = await nativeModule.getAppBuildInfo();
      return {
        packageName: info.packageName,
        versionCode: info.versionCode,
        versionName: info.versionName,
      };
    },

    async requestManifest(url: string, expectedSpkiB64: string) {
      try {
        const response = await nativeModule.request(url, expectedSpkiB64, "GET", { accept: "application/json" }, null, nextRequestId++);
        const result: PinnedHttpResponse = {
          status: response.status,
          text: response.text,
          tls: {
            protocol: response.tls.protocol,
            cipher: response.tls.cipher,
            peerSpkiB64: response.tls.peerSpkiB64,
          },
        };
        const json = tryParseJson(response.text);
        if (json !== undefined) result.json = json;
        return result;
      } catch (error) {
        throw toTransportError(error, expectedSpkiB64);
      }
    },

    async downloadApk(input) {
      if (Platform.OS === "android" && Number(Platform.Version) >= 33) {
        // Permission belongs to the user's download action; denial does not block the service.
        await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS).catch(() => undefined);
      }
      const value = await nativeModule.downloadUpdateApk(
        input.url,
        input.expectedSpkiB64,
        input.expectedSha256,
        input.expectedSizeBytes,
        input.fileName,
      );
      return { path: value.path, sizeBytes: value.sizeBytes, sha256: value.sha256 };
    },

    async getDownloadState() {
      return nativeModule.getUpdateDownloadState();
    },

    subscribeDownloadState(listener) {
      const subscription = nativeModule.addListener("onUpdateDownloadEvent", listener);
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
 * Keystore-backed native storage; signing happens in Kotlin (docs/archive/design/security-v1-draft.md §5.1/§11).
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
// Diagnostics (not part of the contracts; used by bootstrap/dev screens)
// ---------------------------------------------------------------------------------------

export { isNativeModuleLinked };

/** Native identity storage mode when an identity exists, e.g. for a dev/status screen. */
export async function getNativeIdentityStorageMode(): Promise<string | null> {
  const identity = await getNativeModule().getIdentity();
  return identity === null ? null : identity.storageMode;
}
