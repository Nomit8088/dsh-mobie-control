/**
 * Transport contracts: every mobile/v3 business byte on Android must travel through a
 * pinned-TLS transport. The Node implementation (tests/e2e) and the Android
 * native module implement the same interface, so the protocol client never
 * depends on a platform API directly.
 *
 * Security requirements (docs/shared/security.md):
 * - a certificate whose SPKI SHA-256 does not equal the pinned value MUST abort
 *   the handshake before any frame is written; there is no "ignore TLS" mode.
 * - `expectedSpkiB64` is base64url(sha256(SPKI DER)) without padding.
 */

export class TlsPinMismatchError extends Error {
  readonly expected: string;
  readonly actual: string | undefined;
  constructor(expected: string, actual?: string) {
    super("TLS SPKI pin mismatch: expected " + expected + (actual === undefined ? "" : ", got " + actual));
    this.name = "TlsPinMismatchError";
    this.expected = expected;
    this.actual = actual;
  }
}

export class TransportError extends Error {
  readonly retryable: boolean;
  constructor(message: string, retryable = true) {
    super(message);
    this.name = "TransportError";
    this.retryable = retryable;
  }
}

export interface TlsInfo {
  protocol: string;
  cipher: string;
  /** Actual peer SPKI SHA-256 (base64url) observed at connect time. */
  peerSpkiB64: string;
}

export interface PinnedHttpResponse {
  status: number;
  text: string;
  json?: unknown;
  tls?: TlsInfo;
}

export interface PinnedRequestOptions {
  /** Cancel connection startup or an in-flight request; cancellation never returns success. */
  signal?: AbortSignal;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
}

export interface PinnedSocketHandlers {
  onOpen?: () => void;
  /** Exactly one JSON frame per call (UTF-8 text). */
  onText: (text: string) => void;
  onClose: (code: number, reason: string) => void;
  onError: (message: string, nativeCode?: string, upgrade?: {
    httpStatus?: number; retryAfterMs?: number; authorityRefreshing?: boolean;
  }) => void;
}

import type { TailnetProbe } from "./tailnet.ts";

export interface PinnedSocket {
  /** Bound to this socket. Only an authorized connection may expose it to diagnostics. */
  readonly probeTailnetPath?: TailnetProbe;
  /** Trusted protocol runtime binds control authority to this exact native socket. */
  bindControlIdentity?(identity: { connectionId: string; sourceId: string }): Promise<void>;
  send(text: string): void;
  close(code?: number, reason?: string): void;
}

import type { PlatformTransportGeneration } from "./platform-transport.ts";

export interface PinnedTransport {
  readonly kind: "node" | "android";
  /** HTTPS request over a connection whose peer certificate SPKI must equal the pin. */
  request(url: string, expectedSpkiB64: string, options?: PinnedRequestOptions): Promise<PinnedHttpResponse>;
  /** WebSocket over a connection whose peer certificate SPKI must equal the pin. */
  openSocket(url: string, expectedSpkiB64: string, handlers: PinnedSocketHandlers): PinnedSocket;
}

export interface PublicWssSocketHandlers {
  onOpen?: () => void;
  /** Exactly one JSON text frame per call (UTF-8). */
  onText: (text: string) => void;
  onClose: (code: number, reason: string) => void;
  onError: (message: string, nativeCode?: string) => void;
}

export interface PublicWssSocket {
  send(text: string): void;
  close(code?: number, reason?: string): void;
}

export interface PublicWssOpenOptions {
  /** Platform generation fence; native closes the socket immediately when this generation goes stale. */
  readonly generation: PlatformTransportGeneration;
  readonly headers?: Readonly<Record<string, string>>;
  /** When set, validates the URL strictly as `/api/v1/app/events` locked to this configured platform origin. */
  readonly platformOrigin?: string;
}

/**
 * Public-DNS WSS transport for `/bot/v1` (ADR-1 / ADR-6):
 * - uses system CA + hostname/SNI verification + no 3xx redirects;
 * - bypasses Tailscale SOCKS and never pins ACME leaf SPKI;
 * - enforces the platform generation fence natively on Android.
 */
export interface PublicWssTransport {
  readonly kind: "node" | "android";
  openSocket(url: string, options: PublicWssOpenOptions, handlers: PublicWssSocketHandlers): PublicWssSocket;
  closeAll?(): void;
}
