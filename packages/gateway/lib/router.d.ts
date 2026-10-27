import type { WebSocket } from "ws";
import { type LinkRevalidateResFrame } from "@dsh-mobile/protocol";
import { type RelayLink, type UplinkClient } from "./types.ts";
/** Inner mobile/v1 limits remain directional; the uplink envelope is not content. */
export declare const RELAY_PHONE_FRAME_MAX_BYTES: number;
export declare const RELAY_HOST_FRAME_MAX_BYTES: number;
export declare const RELAY_UPLINK_FRAME_MAX_BYTES: number;
export declare const RELAY_BUFFER_MAX_BYTES: number;
export declare class GatewayRouter {
    private readonly uplinks;
    private readonly links;
    registerUplink(uplink: UplinkClient): void;
    getUplink(hostId: string): UplinkClient | undefined;
    removeUplink(hostId: string, ws?: WebSocket): boolean;
    isHostOnline(hostId: string): boolean;
    listUplinks(): UplinkClient[];
    listLinks(): RelayLink[];
    reapStaleUplinks(now?: number, timeoutMs?: number): string[];
    sendRevalidateRound(now?: number): void;
    handleRevalidateRes(res: LinkRevalidateResFrame): void;
    reapStaleRevalidates(now?: number, graceMs?: number): void;
    createLink(input: {
        hostId: string;
        deviceId: string;
        bindingId: string;
        authEpoch: number;
        phoneWs: WebSocket;
        uplink: UplinkClient;
        gatewayId: string;
        gatewayVersion?: string;
    }): RelayLink;
    getLink(linkId: string): RelayLink | undefined;
    forwardToHost(linkId: string, frame: unknown): boolean;
    forwardToPhone(linkId: string, frame: unknown): boolean;
    private relaySocketsOpen;
    /** A link cannot grow a destination queue without bound or escape send failures. */
    private sendRelayed;
    closeLink(linkId: string, code?: number, reason?: string): void;
    closeLinksForHost(hostId: string, code?: number, reason?: string): void;
    closeLinksForBinding(bindingId: string, code?: number, reason?: string): void;
    closeLinksForDevice(deviceId: string, code?: number, reason?: string): void;
    activeLinkCount(): number;
    activeUplinkCount(): number;
}
