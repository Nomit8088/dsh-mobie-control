import { randomBytes } from "node:crypto";
import type { WebSocket } from "ws";
import {
  makeLinkClose,
  makeLinkFrame,
  makeLinkOpen,
  makeLinkRevalidateReq,
  makeRelayHelloOk,
  type LinkRevalidateResFrame,
} from "@dsh-mobile/protocol";
import type { RelayLink, UplinkClient } from "./types.ts";

export class GatewayRouter {
  private readonly uplinks = new Map<string, UplinkClient>();
  private readonly links = new Map<string, RelayLink>();

  // --- Uplink Management ---

  registerUplink(uplink: UplinkClient): void {
    // If an existing uplink was registered, close it (superseded)
    const old = this.uplinks.get(uplink.hostId);
    if (old && old.ws !== uplink.ws) {
      try {
        old.ws.close(4005, "superseded");
      } catch {
        // ignore
      }
      this.closeLinksForHost(uplink.hostId, 4012, "host-reconnected");
    }
    this.uplinks.set(uplink.hostId, uplink);
  }

  getUplink(hostId: string): UplinkClient | undefined {
    return this.uplinks.get(hostId);
  }

  removeUplink(hostId: string, ws?: WebSocket): boolean {
    const existing = this.uplinks.get(hostId);
    if (!existing) return false;
    if (ws && existing.ws !== ws) return false;

    this.uplinks.delete(hostId);
    this.closeLinksForHost(hostId, 4012, "host-offline");
    return true;
  }

  isHostOnline(hostId: string): boolean {
    const client = this.uplinks.get(hostId);
    return Boolean(client && client.ws.readyState === 1 && client.authSynced);
  }

  listUplinks(): UplinkClient[] {
    return [...this.uplinks.values()];
  }

  listLinks(): RelayLink[] {
    return [...this.links.values()];
  }

  reapStaleUplinks(now = Date.now(), timeoutMs = 45_000): string[] {
    const closed: string[] = [];
    for (const uplink of [...this.uplinks.values()]) {
      if (now - uplink.lastPingAt > timeoutMs) {
        try {
          uplink.ws.close(4012, "uplink-timeout");
        } catch {
          // ignore
        }
        this.removeUplink(uplink.hostId, uplink.ws);
        closed.push(uplink.hostId);
      }
    }
    return closed;
  }

  sendRevalidateRound(now = Date.now()): void {
    for (const link of this.links.values()) {
      if (link.uplink.ws.readyState !== 1) continue;
      link.revalidateSentAt = now;
      try {
        link.uplink.ws.send(JSON.stringify(makeLinkRevalidateReq({
          linkId: link.linkId,
          bindingId: link.bindingId,
          authEpoch: link.authEpoch,
        })));
      } catch {
        // ignore
      }
    }
  }

  handleRevalidateRes(res: LinkRevalidateResFrame): void {
    const link = this.links.get(res.linkId);
    if (!link) return;
    link.revalidateSentAt = undefined;
    link.lastRevalidateAt = Date.now();
    if (!res.valid) {
      this.closeLink(res.linkId, 4001, res.reason ?? "revalidate-failed");
    }
  }

  reapStaleRevalidates(now = Date.now(), graceMs = 10_000): void {
    for (const link of [...this.links.values()]) {
      if (link.revalidateSentAt !== undefined && now - link.revalidateSentAt > graceMs) {
        this.closeLink(link.linkId, 4001, "revalidate-timeout");
      }
    }
  }

  // --- Relay Link Management ---

  createLink(input: {
    hostId: string;
    deviceId: string;
    bindingId: string;
    authEpoch: number;
    phoneWs: WebSocket;
    uplink: UplinkClient;
    gatewayId: string;
    gatewayVersion?: string;
  }): RelayLink {
    const linkId = "lk_" + randomBytes(8).toString("hex");
    const link: RelayLink = {
      linkId,
      hostId: input.hostId,
      deviceId: input.deviceId,
      bindingId: input.bindingId,
      authEpoch: input.authEpoch,
      phoneWs: input.phoneWs,
      uplink: input.uplink,
      createdAt: Date.now(),
      lastRevalidateAt: Date.now(),
    };
    this.links.set(linkId, link);

    // 1. Tell phone hello_ok
    const helloOk = makeRelayHelloOk({
      route: { hostId: input.hostId, linkId },
      gateway: { id: input.gatewayId, version: input.gatewayVersion ?? "0.1.0" },
    });
    input.phoneWs.send(JSON.stringify(helloOk));

    // 2. Tell host link/open
    const openFrame = makeLinkOpen({
      linkId,
      bindingId: input.bindingId,
      deviceId: input.deviceId,
      authEpoch: input.authEpoch,
      role: "operator",
    });
    input.uplink.ws.send(JSON.stringify(openFrame));

    return link;
  }

  getLink(linkId: string): RelayLink | undefined {
    return this.links.get(linkId);
  }

  forwardToHost(linkId: string, frame: unknown): boolean {
    const link = this.links.get(linkId);
    if (!link || link.uplink.ws.readyState !== 1) return false;
    const msg = makeLinkFrame(linkId, frame);
    link.uplink.ws.send(JSON.stringify(msg));
    return true;
  }

  forwardToPhone(linkId: string, frame: unknown): boolean {
    const link = this.links.get(linkId);
    if (!link || link.phoneWs.readyState !== 1) return false;
    link.phoneWs.send(typeof frame === "string" ? frame : JSON.stringify(frame));
    return true;
  }

  closeLink(linkId: string, code = 1000, reason = "normal"): void {
    const link = this.links.get(linkId);
    if (!link) return;
    this.links.delete(linkId);

    // Notify uplink that link is closed
    if (link.uplink.ws.readyState === 1) {
      try {
        const frame = makeLinkClose({ linkId, code, reason });
        link.uplink.ws.send(JSON.stringify(frame));
      } catch {
        // ignore
      }
    }

    // Close phone ws if not already closed
    if (link.phoneWs.readyState === 1 || link.phoneWs.readyState === 0) {
      try {
        link.phoneWs.close(code, reason);
      } catch {
        // ignore
      }
    }
  }

  closeLinksForHost(hostId: string, code = 4012, reason = "host-offline"): void {
    for (const [linkId, link] of Array.from(this.links.entries())) {
      if (link.hostId === hostId) {
        this.closeLink(linkId, code, reason);
      }
    }
  }

  closeLinksForBinding(bindingId: string, code = 4001, reason = "revoked"): void {
    for (const [linkId, link] of Array.from(this.links.entries())) {
      if (link.bindingId === bindingId) {
        this.closeLink(linkId, code, reason);
      }
    }
  }

  closeLinksForDevice(deviceId: string, code = 4001, reason = "revoked"): void {
    for (const [linkId, link] of Array.from(this.links.entries())) {
      if (link.deviceId === deviceId) {
        this.closeLink(linkId, code, reason);
      }
    }
  }

  activeLinkCount(): number {
    return this.links.size;
  }

  activeUplinkCount(): number {
    return this.uplinks.size;
  }
}
