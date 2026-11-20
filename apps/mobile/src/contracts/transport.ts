/**
 * Transport contracts: every mobile/v2 byte on Android must travel through a
 * pinned-TLS transport. The Node implementation (tests/e2e) and the Android
 * native module implement the same interface, so the protocol client never
 * depends on a platform API directly.
 *
 * Security requirements (docs/shared/protocol.md §2.1, docs/archive/design/security-v1-draft.md §4.1):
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
  onError: (message: string, nativeCode?: string) => void;
}

export interface PinnedSocket {
  /** Trusted protocol runtime binds control authority to this exact native socket. */
  bindControlIdentity?(identity: { connectionId: string; sourceId: string }): Promise<void>;
  send(text: string): void;
  close(code?: number, reason?: string): void;
}

export interface PinnedTransport {
  readonly kind: "node" | "android";
  /** HTTPS request over a connection whose peer certificate SPKI must equal the pin. */
  request(url: string, expectedSpkiB64: string, options?: PinnedRequestOptions): Promise<PinnedHttpResponse>;
  /** WebSocket over a connection whose peer certificate SPKI must equal the pin. */
  openSocket(url: string, expectedSpkiB64: string, handlers: PinnedSocketHandlers): PinnedSocket;
}
