import { type BotGroupPushKind, type BotPushKind } from "./bot-push.ts";
import { type PlatformSigned } from "./platform.ts";
import { APP_EVENTS_CAPABILITY, APP_EVENTS_CAPABILITY_HEADER, type PushKind } from "./push.ts";
export { APP_EVENTS_CAPABILITY, APP_EVENTS_CAPABILITY_HEADER };
export declare const APP_EVENT_STREAM_PATH: "/api/v1/app/events";
export declare const APP_EVENT_STREAM_PROTOCOL: "cetus.app-events.v1";
export declare const APP_EVENT_STREAM_HELLO: Readonly<{
    protocol: "cetus.app-events.v1";
}>;
export declare const APP_EVENT_STREAM_MAX_BYTES: 32768;
export declare const APP_EVENT_STREAM_HEARTBEAT_MS: 30000;
export declare const APP_EVENT_STREAM_TIMEOUT_MS: 75000;
export declare const APP_EVENT_STREAM_AUTH_TIMEOUT_MS: 10000;
export declare const APP_EVENT_STREAM_MAX_RETAINED_PER_ACCOUNT: 500;
export declare const APP_EVENT_STREAM_RETENTION_MS: number;
export declare const APP_EVENT_STREAM_MAX_LIFETIME_MS: number;
export declare const APP_EVENT_STREAM_CLOSE_CODES: Readonly<{
    readonly PROTOCOL_ERROR: 4400;
    readonly AUTH_FAILED: 4401;
    readonly REVOKED: 4403;
    readonly TIMEOUT: 4408;
    readonly LIMIT_EXCEEDED: 4429;
}>;
export type AppEventClientState = "foreground" | "background";
export type AppEventDomain = "dsh" | "bot" | "bot-group";
export type AppEventKind = PushKind | BotPushKind | BotGroupPushKind;
export interface AppEventDshTarget {
    readonly hostId: string;
    readonly sessionId: string;
    readonly pendingId?: string;
}
export interface AppEventBotTarget {
    readonly nodeId: string;
    readonly botId: string;
    readonly threadId: string;
    readonly confirmId?: string;
}
export interface AppEventBotGroupTarget {
    readonly nodeId: string;
    readonly groupId: string;
    readonly shared: boolean;
    readonly confirmId?: string;
    readonly mentioned?: boolean;
}
export type AppEventTarget = AppEventDshTarget | AppEventBotTarget | AppEventBotGroupTarget;
export interface AppEventAuthFrame {
    readonly t: "event/auth";
    readonly schemaVersion: 1;
    readonly deviceId: string;
    readonly registrationId: string;
    readonly loginToken: string;
    readonly proof: PlatformSigned<"app-proof">;
    readonly privateApproval?: true;
    readonly afterSeq?: number;
    readonly clientState?: AppEventClientState;
}
export interface AppEventStateFrame {
    readonly t: "event/state";
    readonly clientState: AppEventClientState;
}
export interface AppEventPongFrame {
    readonly t: "event/pong";
    readonly at: number;
}
export type AppEventClientFrame = AppEventAuthFrame | AppEventStateFrame | AppEventPongFrame;
export interface AppEventReadyFrame {
    readonly t: "event/ready";
    readonly serverTime: number;
    readonly latestSeq: number;
    readonly truncated: boolean;
    readonly heartbeatMs: number;
}
export type AppEventSignalFrame = {
    readonly t: "event/signal";
    readonly seq: number;
    readonly eventId: string;
    readonly urgent: boolean;
    readonly occurredAt: number;
    readonly expiresAt: number;
    readonly replay?: boolean;
} & ({
    readonly domain: "dsh";
    readonly kind: PushKind;
    readonly target: AppEventDshTarget;
} | {
    readonly domain: "bot";
    readonly kind: BotPushKind;
    readonly target: AppEventBotTarget;
} | {
    readonly domain: "bot-group";
    readonly kind: BotGroupPushKind;
    readonly target: AppEventBotGroupTarget;
});
export interface AppEventReplayEndFrame {
    readonly t: "event/replay-end";
    readonly latestSeq: number;
    readonly replayedCount: number;
}
export interface AppEventRevokedFrame {
    readonly t: "event/revoked";
    readonly seq: number;
    readonly eventId: string;
    readonly domain: AppEventDomain;
    readonly targetKey: string;
    readonly revokedAt: number;
}
export interface AppEventPingFrame {
    readonly t: "event/ping";
    readonly at: number;
}
export interface AppEventErrorFrame {
    readonly t: "event/error";
    readonly code: string;
}
export type AppEventServerFrame = AppEventReadyFrame | AppEventSignalFrame | AppEventReplayEndFrame | AppEventRevokedFrame | AppEventPingFrame | AppEventErrorFrame;
export declare function isAppEventUrgentKind(kind: AppEventKind): boolean;
export declare function isValidAppEventTargetKey(domain: AppEventDomain, targetKey: unknown): targetKey is string;
export declare function appEventTargetKey(domain: AppEventDomain, target: AppEventTarget): string;
export declare function parseAppEventTarget(domain: AppEventDomain, kind: AppEventKind, value: unknown): AppEventTarget | null;
export declare function parseAppEventClientFrame(value: unknown): AppEventClientFrame | null;
export declare function parseAppEventServerFrame(value: unknown): AppEventServerFrame | null;
