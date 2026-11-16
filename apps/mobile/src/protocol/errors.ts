/**
 * Client-side error model and close-code classification for the mobile/v2 App
 * client.
 *
 * Wire errors keep the frozen envelope of docs/shared/protocol.md §4.3; the codes in
 * this file are *client-local* failures that never travel on the wire:
 *   - `transport/timeout`     an RPC did not receive `res` in time (§2.5/§4.2)
 *   - `transport/closed`      the connection was lost with RPCs in flight
 *   - `transport/queue-full`  the phone-side in-flight queue was torn down
 *   - `transport/error`       the transport reported a socket error
 *   - `protocol/not-ready`    a method was called before hello_ok
 *   - `protocol/handshake-*`  local handshake validation failures
 *   - `protocol/no-subscription` history was requested without an open sub
 *   - `auth/tls-pin-mismatch` the transport refused the peer certificate
 *
 * Close codes follow docs/shared/protocol.md §2.8; `isRetryableCloseCode` encodes the
 * reconnect decision table used by app-client.ts. The mapping is deliberately
 * conservative: anything revoked/version/superseded/client-bug stops the loop.
 */
import type { WireError } from "@dsh-mobile/protocol";

export type CloseSource = "server" | "client" | "transport";

/** Final, one-time description of how a mobile/v2 connection ended. */
export interface CloseInfo {
  /** WebSocket/bye close code (§2.8). 4000+ are app codes. */
  code: number;
  reason: string;
  source: CloseSource;
  /** Last `error` frame seen before the close (handshake or fatal errors, §4.1). */
  wireError?: WireError;
}

export interface ClientProtocolErrorOptions {
  retryable?: boolean;
  wire?: WireError;
  close?: CloseInfo;
}

/**
 * Error raised by the protocol client. `code` is either a frozen wire code
 * (`auth/*`, `protocol/*`, `session/*`, `interaction/*`, `transport/*`) or one
 * of the local codes documented in the file header.
 */
export class ClientProtocolError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly wire: WireError | undefined;
  readonly close: CloseInfo | undefined;

  constructor(code: string, message: string, options: ClientProtocolErrorOptions = {}) {
    super(message);
    this.name = "ClientProtocolError";
    this.code = code;
    this.retryable = options.retryable ?? false;
    this.wire = options.wire;
    this.close = options.close;
  }

  static fromWire(wire: WireError, close?: CloseInfo): ClientProtocolError {
    return new ClientProtocolError(wire.code, wire.message, {
      retryable: wire.retryable,
      wire,
      ...(close === undefined ? {} : { close }),
    });
  }

  toWire(): WireError {
    if (this.wire !== undefined) return this.wire;
    return {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
    };
  }
}

/** Pairing failures (docs/shared/protocol.md §3.2); codes mirror `auth/pairing-*` or are client-local `pairing/*`. */
export class PairingError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly wire: WireError | undefined;
  readonly httpStatus: number | undefined;

  constructor(
    code: string,
    message: string,
    options: { retryable?: boolean; wire?: WireError; httpStatus?: number } = {},
  ) {
    super(message);
    this.name = "PairingError";
    this.code = code;
    this.retryable = options.retryable ?? false;
    this.wire = options.wire;
    this.httpStatus = options.httpStatus;
  }
}

/**
 * True when a close code means "this was transient, reconnect with backoff".
 * Implements the client column of docs/shared/protocol.md §2.8 and §8.6:
 *   4001 revoked        -> never (re-pair)
 *   4002 version        -> never (upgrade)
 *   4003 auth-failed    -> never (bad proof / re-pair)
 *   4005 superseded     -> never (another connection is running)
 *   4007 frame-too-large-> never (client bug)
 *   4013 tls-required   -> never (configuration / pin failure)
 *   4004/4006/4008/4009/4010/4011 and abnormal 1006/1011 -> yes
 *   1000 normal close   -> no
 */
export function isRetryableCloseCode(code: number): boolean {
  switch (code) {
    case 1000:
    case 4001:
    case 4002:
    case 4003:
    case 4005:
    case 4007:
    case 4013:
      return false;
    case 4004:
    case 4006:
    case 4008:
    case 4009:
    case 4010:
    case 4011:
      return true;
    default:
      // Abrupt transport failures (1006) and unexpected 1xxx/4xxx codes are
      // treated as transient; the backoff bounds the retry rate.
      return code !== 1000;
  }
}

/** True when the close means the binding is gone and credentials must be cleared (§8.6). */
export function isRevokedClose(info: CloseInfo): boolean {
  if (info.code === 4001) return true;
  return info.wireError?.code === "auth/binding-revoked";
}

/** Fatal configuration/upgrade conditions that must not loop (§2.8). */
export function isFatalClose(info: CloseInfo): boolean {
  if (info.code === 4002 || info.code === 4005 || info.code === 4007 || info.code === 4013) return true;
  const code = info.wireError?.code;
  if (code === "protocol/version-unsupported" || code === "protocol/unsupported-capability") return true;
  if (code === "auth/tls-pin-mismatch") return true;
  return false;
}

/** True when re-pairing is the only fix (bad signature, unknown binding, expired certificate). */
export function isRepairRequiredClose(info: CloseInfo): boolean {
  const code = info.wireError?.code;
  if (code === undefined) return false;
  return (
    code === "auth/bad-proof" ||
    code === "auth/unknown-binding" ||
    code === "auth/epoch-mismatch" ||
    code === "auth/certificate-expired" ||
    code === "auth/role-forbidden"
  );
}
