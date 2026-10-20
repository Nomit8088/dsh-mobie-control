import type { WebSocket } from "ws";
import {
  makeUplinkHelloOk,
  type AuthSyncResFrame,
  type LinkCloseFrame,
  type LinkFrameFrame,
  type UplinkHelloFrame,
} from "@dsh-mobile/protocol";
import type { GatewayDb } from "./db.ts";
import type { GatewayRouter } from "./router.ts";
import type { UplinkClient } from "./types.ts";

export class UplinkHandler {
  private readonly db: GatewayDb;
  private readonly router: GatewayRouter;
  private readonly gatewayId: string;

  constructor(
    db: GatewayDb,
    router: GatewayRouter,
    gatewayId: string
  ) {
    this.db = db;
    this.router = router;
    this.gatewayId = gatewayId;
  }

  handleConnection(ws: WebSocket): void {
    let client: UplinkClient | null = null;
    let authTimeout: NodeJS.Timeout | null = setTimeout(() => {
      if (!client) {
        try {
          ws.close(4004, "auth-timeout");
        } catch {
          // ignore
        }
      }
    }, 10000);

    ws.on("message", (raw: Buffer | string) => {
      try {
        const text = typeof raw === "string" ? raw : raw.toString("utf8");
        const frame = JSON.parse(text);

        // Ping/Pong
        if (frame.t === "ping") {
          ws.send(JSON.stringify({ t: "pong", at: Date.now() }));
          if (client) client.lastPingAt = Date.now();
          return;
        }

        // 1. Initial uplink/hello
        if (!client) {
          if (frame.t !== "uplink/hello") {
            ws.close(4003, "expected-uplink-hello");
            return;
          }
          if (authTimeout) {
            clearTimeout(authTimeout);
            authTimeout = null;
          }

          const hello = frame as UplinkHelloFrame;
          if (!hello.hostId || !hello.hostPubKey || !hello.hostName) {
            ws.close(4003, "malformed-hello");
            return;
          }

          // Check revocation
          const existing = this.db.getHost(hello.hostId);
          if (existing && existing.revoked_at !== null) {
            ws.close(4001, "host-revoked");
            return;
          }

          // Register or update host in db
          this.db.registerHost({
            hostId: hello.hostId,
            name: hello.hostName,
            platform: hello.platform ?? "unknown",
            hostPubKey: hello.hostPubKey,
            dshVersion: hello.dshVersion,
            bridgeVersion: hello.bridgeVersion,
          });

          client = {
            ws,
            hostId: hello.hostId,
            hostName: hello.hostName,
            platform: hello.platform ?? "unknown",
            hostPubKey: hello.hostPubKey,
            dshVersion: hello.dshVersion,
            bridgeVersion: hello.bridgeVersion,
            caps: hello.caps ?? [],
            authSynced: false,
            connectedAt: Date.now(),
            lastPingAt: Date.now(),
          };

          this.router.registerUplink(client);

          // Reply uplink/hello_ok
          ws.send(JSON.stringify(makeUplinkHelloOk({
            gateway: { id: this.gatewayId, version: "0.1.0" },
          })));

          // Request auth/sync immediately
          ws.send(JSON.stringify({ t: "auth/sync", op: "req" }));
          return;
        }

        // 2. Handshake complete; handle sync or link frames
        if (frame.t === "auth/sync" && frame.op === "res") {
          const sync = frame as AuthSyncResFrame;
          if (Array.isArray(sync.bindings)) {
            for (const b of sync.bindings) {
              // Ensure device exists
              if (b.deviceId && b.devicePubKey) {
                this.db.registerDevice({
                  deviceId: b.deviceId,
                  name: b.deviceName ?? null,
                  devicePubKey: b.devicePubKey,
                });
              }
              // Upsert binding
              this.db.upsertBinding({
                bindingId: b.bindingId,
                hostId: client.hostId,
                deviceId: b.deviceId,
                role: b.role ?? "operator",
                authEpoch: b.authEpoch ?? 1,
                revokedAt: b.revokedAt,
              });
            }
          }
          if (Array.isArray(sync.revokedBindings)) {
            for (const bId of sync.revokedBindings) {
              this.db.revokeBinding(bId);
            }
          }
          client.authSynced = true;
          return;
        }

        if (frame.t === "link/frame") {
          const linkFrame = frame as LinkFrameFrame;
          this.router.forwardToPhone(linkFrame.linkId, linkFrame.frame);
          return;
        }

        if (frame.t === "link/close") {
          const linkClose = frame as LinkCloseFrame;
          this.router.closeLink(linkClose.linkId, linkClose.code ?? 1000, linkClose.reason ?? "closed-by-host");
          return;
        }
      } catch (err) {
        // malformed frame
        try {
          ws.close(4007, "bad-frame");
        } catch {
          // ignore
        }
      }
    });

    ws.on("close", () => {
      if (authTimeout) {
        clearTimeout(authTimeout);
        authTimeout = null;
      }
      if (client) {
        this.router.removeUplink(client.hostId, ws);
        this.db.updateHostLastSeen(client.hostId);
      }
    });
  }
}
