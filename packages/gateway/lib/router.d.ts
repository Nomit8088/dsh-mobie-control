import type { WebSocket } from "ws";
import type { RelayLink, UplinkClient } from "./types.ts";
export declare class GatewayRouter {
    private readonly uplinks;
    private readonly links;
    registerUplink(uplink: UplinkClient): void;
    getUplink(hostId: string): UplinkClient | undefined;
    removeUplink(hostId: string, ws?: WebSocket): boolean;
    isHostOnline(hostId: string): boolean;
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
    closeLink(linkId: string, code?: number, reason?: string): void;
    closeLinksForHost(hostId: string, code?: number, reason?: string): void;
    closeLinksForBinding(bindingId: string, code?: number, reason?: string): void;
    closeLinksForDevice(deviceId: string, code?: number, reason?: string): void;
    activeLinkCount(): number;
    activeUplinkCount(): number;
}
