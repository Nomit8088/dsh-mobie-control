/**
 * App-side 1-RTT iroh QUIC business client (`cetus/mobile/v4`).
 *
 * Eliminates the 9-11 serial RTT waterfall:
 *  - Opens QUIC BiStream directly to host's `irohEndpointId` (direct UDP / domestic Relay)
 *  - Sends `v4/hello` bound to RFC 5705 `tlsBinding` + optional `bootstrap` hints
 *  - Receives `v4/accepted` (with embedded `hostInfo` & `caps` — zero `host/info` RTT!)
 *  - Receives pipelined `v4/bootstrap` in the same RTT (zero serial list RTTs!)
 *  - Supports in-band `v4/renew` -> `v4/renewed` so leases rotate with ZERO disconnect
 */
import {
  IROH_ALPN_MOBILE_V4,
  PLATFORM_HANDSHAKE_TIMEOUT_MS,
  PLATFORM_REQUIRED_CAPABILITIES,
  b64urlDecode,
  checkPlatformTime,
  utf8,
  irohV4ClientProofInput,
  irohV4HostProofInput,
  irohV4RenewProofInput,
  parseBusinessLease,
  parseIrohV4ControlFrame,
  platformCanonicalJson,
  type AccountContextV2,
  type BusinessLease,
  type IrohEndpointDescriptor,
  type IrohPathInfo,
  type IrohV4BootstrapPayload,
  type IrohV4BootstrapRequest,
  type IrohV4HostInfo,
  type PlatformSigned,
  type PlatformTime,
  type PlatformVerify,
} from "@dsh-mobile/protocol";
import type { PlatformCloseReason } from "../contracts/platform-diagnostics.ts";
import type { PinnedSocket } from "../contracts/transport.ts";

export interface IrohNativeEvent {
  readonly type: "text" | "binary" | "pathChanged" | "closed" | "incoming";
  readonly connId: number;
  readonly text?: string;
  readonly path?: IrohPathInfo;
  readonly code?: number;
  readonly reason?: string;
}

export interface IrohNativeConnection {
  readonly connId: number;
  readonly remoteEndpointId: string;
  readonly alpn: string;
  readonly tlsBinding: string;
  readonly path: IrohPathInfo;
}

export interface IrohTransportAdapter {
  start(relayUrl?: string): Promise<{ readonly endpointId: string; readonly relayUrl?: string | null }>;
  currentEndpointId?(): string | null;
  networkChanged?(): void | Promise<void>;
  connect(
    remoteEndpointId: string,
    alpn: string,
    relayUrl?: string,
    directAddrs?: readonly string[],
  ): Promise<IrohNativeConnection>;
  sendText(connId: number, text: string): void | Promise<void>;
  closeConnection(connId: number, code: number, reason: string): void | Promise<void>;
  probePath(connId: number): Promise<IrohPathInfo>;
  subscribe(listener: (event: IrohNativeEvent) => void): () => void;
}

export interface IrohBusinessConnectOptions {
  readonly adapter: IrohTransportAdapter;
  readonly iroh: IrohEndpointDescriptor;
  readonly lease: PlatformSigned<"business-lease">;
  readonly bindingId: string;
  readonly deviceId: string;
  readonly hostId: string;
  readonly hostPublicKey: string;
  readonly platformId: string;
  readonly origin: string;
  readonly capabilities?: readonly string[];
  readonly bootstrap?: IrohV4BootstrapRequest;
  readonly sign: (message: string) => Promise<string>;
  readonly verify: PlatformVerify;
  readonly time: () => PlatformTime;
  readonly isCurrent: () => boolean;
  readonly signal: AbortSignal;
  readonly onText: (text: string) => void;
  readonly onBootstrap?: (payload: IrohV4BootstrapPayload) => void;
  readonly onPathChanged?: (path: IrohPathInfo) => void;
  readonly onClosed: (reason: PlatformCloseReason) => void;
}

export interface IrohBusinessAccepted {
  readonly context: AccountContextV2;
  readonly lease: BusinessLease;
  readonly hostInfo: IrohV4HostInfo;
  readonly expiresAt: number;
  readonly idleTimeoutMs: number;
  readonly tlsBinding: string;
  readonly initialPath: IrohPathInfo;
  readonly socket: PinnedSocket;
  readonly renewInBand: (freshLease: PlatformSigned<"business-lease">) => Promise<{ context: AccountContextV2; expiresAt: number }>;
  readonly consumeBootstrap: () => IrohV4BootstrapPayload | null;
}

export async function connectIrohBusiness(options: IrohBusinessConnectOptions): Promise<IrohBusinessAccepted> {
  const leasePayload = parseBusinessLease(options.lease.payload);
  if (!leasePayload) throw Object.assign(new Error("auth/invalid"), { code: "auth/invalid" });
  const capabilities = options.capabilities ? [...options.capabilities] : [...PLATFORM_REQUIRED_CAPABILITIES];

  if (options.signal.aborted || !options.isCurrent()) {
    throw Object.assign(new Error("authority/unavailable"), { code: "authority/unavailable" });
  }

  const nativeConn = await options.adapter.connect(
    options.iroh.endpointId,
    IROH_ALPN_MOBILE_V4,
    options.iroh.relayUrl,
    options.iroh.directAddrs,
  );
  if (options.signal.aborted || !options.isCurrent()) {
    void options.adapter.closeConnection(nativeConn.connId, 1000, "released");
    throw Object.assign(new Error("authority/unavailable"), { code: "authority/unavailable" });
  }
  if (nativeConn.remoteEndpointId !== options.iroh.endpointId) {
    void options.adapter.closeConnection(nativeConn.connId, 4002, "endpoint_mismatch");
    throw Object.assign(new Error("auth/invalid"), { code: "auth/invalid" });
  }

  let closed = false;
  let ready = false;
  let validUntil = 0;
  let bufferedBootstrap: IrohV4BootstrapPayload | null = null;
  let pendingRenew:
    | { resolve: (v: { context: AccountContextV2; expiresAt: number }) => void; reject: (e: unknown) => void; timer: ReturnType<typeof setTimeout> }
    | undefined;

  return new Promise<IrohBusinessAccepted>((resolve, reject) => {
    let unsubscribe = () => {};
    const cleanup = (reason: PlatformCloseReason, closePeer: boolean, err?: unknown) => {
      if (closed) return;
      closed = true;
      clearTimeout(hsTimer);
      options.signal.removeEventListener("abort", onAbort);
      unsubscribe();
      if (pendingRenew) {
        clearTimeout(pendingRenew.timer);
        pendingRenew.reject(err ?? new Error("connection_closed"));
        pendingRenew = undefined;
      }
      if (closePeer) {
        void options.adapter.closeConnection(nativeConn.connId, 1000, reason);
      }
      if (ready) options.onClosed(reason);
      else reject(err ?? Object.assign(new Error("authority/unavailable"), { code: "authority/unavailable" }));
    };

    const onAbort = () => cleanup(options.signal.aborted ? "released" : "auth", true);
    options.signal.addEventListener("abort", onAbort, { once: true });

    const hsTimer = setTimeout(() => {
      cleanup("network", true, Object.assign(new Error("auth/expired"), { code: "auth/expired" }));
    }, PLATFORM_HANDSHAKE_TIMEOUT_MS);

    const checkValid = () => {
      if (closed || options.signal.aborted || !options.isCurrent()) {
        throw Object.assign(new Error("authority/unavailable"), { code: "authority/unavailable" });
      }
      const t = options.time();
      if (!checkPlatformTime(t).ok) throw Object.assign(new Error("authority/unavailable"), { code: "authority/unavailable" });
      if (ready && t.now >= validUntil) throw Object.assign(new Error("auth/expired"), { code: "auth/expired" });
    };

    unsubscribe = options.adapter.subscribe((ev) => {
      if (ev.connId !== nativeConn.connId || closed) return;
      if (ev.type === "pathChanged" && ev.path) {
        options.onPathChanged?.(ev.path);
        return;
      }
      if (ev.type === "closed") {
        cleanup(ev.code === 4003 || ev.code === 4002 ? "auth" : "network", false);
        return;
      }
      if (ev.type !== "text" || typeof ev.text !== "string") return;

      let parsed: unknown;
      try {
        parsed = JSON.parse(ev.text);
      } catch {
        cleanup("protocol", true, Object.assign(new Error("protocol/incompatible"), { code: "protocol/incompatible" }));
        return;
      }

      if (!ready) {
        const frame = parseIrohV4ControlFrame(parsed);
        if (!frame) {
          cleanup("protocol", true, Object.assign(new Error("protocol/incompatible"), { code: "protocol/incompatible" }));
          return;
        }
        if (frame.t === "v4/rejected") {
          cleanup("auth", true, Object.assign(new Error(frame.code), { code: frame.code }));
          return;
        }
        if (frame.t !== "v4/accepted") {
          cleanup("protocol", true, Object.assign(new Error("protocol/incompatible"), { code: "protocol/incompatible" }));
          return;
        }

        // Verify host's channel-bound Ed25519 proof before admitting ANY state!
        const expectedHostInput = irohV4HostProofInput({
          platformId: options.platformId,
          origin: options.origin,
          hostId: options.hostId,
          deviceId: options.deviceId,
          bindingId: options.bindingId,
          leaseId: leasePayload.leaseId,
          tlsBinding: nativeConn.tlsBinding,
          policyRevision: frame.context.principal.policyRevision,
        });
        const hostOk = options.verify(
          b64urlDecode(options.hostPublicKey),
          utf8(expectedHostInput),
          b64urlDecode(frame.hostProof),
        );
        if (!hostOk) {
          cleanup("auth", true, Object.assign(new Error("auth/invalid"), { code: "auth/invalid" }));
          return;
        }

        validUntil = Math.min(frame.expiresAt, frame.context.leaseExpiresAt, frame.context.policyExpiresAt);
        ready = true;
        clearTimeout(hsTimer);

        const socket: PinnedSocket = {
          send(message: string) {
            checkValid();
            void options.adapter.sendText(nativeConn.connId, message);
          },
          close(code = 1000, reason = "closed") {
            cleanup(code === 1000 ? "released" : "unknown", true);
            void reason;
          },
          probeTailnetPath: async () => {
            const p = await options.adapter.probePath(nativeConn.connId);
            if (p.path === "direct" && typeof p.rttMs === "number") return { path: "direct", latencyMs: Math.max(1, p.rttMs) };
            if (p.path === "relay" && typeof p.rttMs === "number") return { path: "derp", latencyMs: Math.max(1, p.rttMs) };
            return { path: "unknown" };
          },
        };

        const renewInBand = async (freshLease: PlatformSigned<"business-lease">) => {
          checkValid();
          const freshPayload = parseBusinessLease(freshLease.payload);
          if (!freshPayload) throw Object.assign(new Error("auth/invalid"), { code: "auth/invalid" });
          const renewInput = irohV4RenewProofInput({
            platformId: options.platformId,
            origin: options.origin,
            hostId: options.hostId,
            deviceId: options.deviceId,
            bindingId: options.bindingId,
            leaseId: freshPayload.leaseId,
            tlsBinding: nativeConn.tlsBinding,
          });
          const clientProof = await options.sign(renewInput);
          if (closed) throw Object.assign(new Error("authority/unavailable"), { code: "authority/unavailable" });
          return new Promise<{ context: AccountContextV2; expiresAt: number }>((resRenew, rejRenew) => {
            const timer = setTimeout(() => {
              if (pendingRenew?.resolve === resRenew) pendingRenew = undefined;
              rejRenew(Object.assign(new Error("auth/expired"), { code: "auth/expired" }));
            }, 15_000);
            pendingRenew = { resolve: resRenew, reject: rejRenew, timer };
            void options.adapter.sendText(
              nativeConn.connId,
              platformCanonicalJson({ t: "v4/renew", lease: freshLease, clientProof }),
            );
          });
        };

        resolve({
          context: frame.context,
          lease: leasePayload,
          hostInfo: frame.hostInfo,
          expiresAt: validUntil,
          idleTimeoutMs: frame.idleTimeoutMs,
          tlsBinding: nativeConn.tlsBinding,
          initialPath: nativeConn.path,
          socket,
          renewInBand,
          consumeBootstrap: () => {
            const out = bufferedBootstrap;
            bufferedBootstrap = null;
            return out;
          },
        });
        return;
      }

      // Handle pipelined v4/bootstrap or in-band v4/renewed/v4/rejected
      const ctrlType = parsed && typeof parsed === "object" ? (parsed as { t?: unknown }).t : undefined;
      if (ctrlType === "v4/bootstrap") {
        const frame = parseIrohV4ControlFrame(parsed);
        if (frame && frame.t === "v4/bootstrap") {
          bufferedBootstrap = frame.payload;
          options.onBootstrap?.(frame.payload);
        }
        return;
      }
      if (ctrlType === "v4/renewed") {
        const frame = parseIrohV4ControlFrame(parsed);
        if (frame && frame.t === "v4/renewed") {
          validUntil = Math.min(frame.expiresAt, frame.context.leaseExpiresAt, frame.context.policyExpiresAt);
          if (pendingRenew) {
            clearTimeout(pendingRenew.timer);
            pendingRenew.resolve({ context: frame.context, expiresAt: validUntil });
            pendingRenew = undefined;
          }
        }
        return;
      }
      if (ctrlType === "v4/rejected") {
        const frame = parseIrohV4ControlFrame(parsed);
        const code = frame && frame.t === "v4/rejected" ? frame.code : "auth/invalid";
        cleanup("auth", true, Object.assign(new Error(code), { code }));
        return;
      }

      // Standard RPC / Push frame
      try {
        checkValid();
        options.onText(ev.text);
      } catch (err) {
        cleanup("auth", true, err);
      }
    });

    // Sign channel-bound v4/hello and send immediately (1-RTT!)
    const clientInput = irohV4ClientProofInput({
      platformId: options.platformId,
      origin: options.origin,
      hostId: options.hostId,
      deviceId: options.deviceId,
      bindingId: options.bindingId,
      leaseId: leasePayload.leaseId,
      tlsBinding: nativeConn.tlsBinding,
      capabilities,
    });
    void options
      .sign(clientInput)
      .then((clientProof) => {
        if (closed || options.signal.aborted || !options.isCurrent()) {
          cleanup("released", true);
          return;
        }
        void options.adapter.sendText(
          nativeConn.connId,
          platformCanonicalJson({
            t: "v4/hello",
            authorizationSchemaVersion: 1,
            bindingId: options.bindingId,
            capabilities,
            lease: options.lease,
            clientProof,
            ...(options.bootstrap !== undefined && { bootstrap: options.bootstrap }),
          }),
        );
      })
      .catch((err) => cleanup("auth", true, err));
  });
}
