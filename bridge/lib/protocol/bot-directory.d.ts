/** App Bot directory and connection contract. */
import { type BotBinding, type BotDescriptor, type BotGrantRole, type BotSigned } from "./bot-contracts.ts";
export declare const PLATFORM_APP_BOTS_PATH: "/api/v1/app/bots";
export declare const PLATFORM_BOT_CONNECT_PATH: "/api/v1/bot-connect";
export declare const BOT_TAILNET_HEADER: "x-cetus-bot-tailnet";
export declare const BOT_TAILNET_VERSION: "1";
export declare const BOT_MIN_APP_VERSION: "0.7.0";
export declare const BOT_NODE_PRESENCE_MS: 60000;
export declare const BOT_NODE_PRESENCE_STATES: readonly ["online", "offline", "unknown"];
export type BotNodePresenceState = (typeof BOT_NODE_PRESENCE_STATES)[number];
export interface BotNodePresence {
    readonly nodeId: string;
    readonly state: BotNodePresenceState;
    readonly validForMs: number | null;
}
export interface AppBotDirectoryItem {
    readonly nodeId: string;
    readonly nodeDisplayName: string;
    readonly bot: BotDescriptor;
    readonly role: BotGrantRole;
    readonly grantEpoch: number;
    readonly presence: BotNodePresenceState;
    readonly presenceValidForMs: number | null;
}
export interface AppBotsResponse {
    readonly schemaVersion: 1;
    readonly bots: readonly AppBotDirectoryItem[];
}
export interface BotConnectRequest {
    readonly nodeId: string;
    readonly botId: string;
    readonly registrationId: string;
}
/** Gateway-provisioned alternate endpoint for the same node. Never part of the signed offer. */
export interface BotTailnetRoute {
    readonly nodeId: string;
    readonly nodeKeyFingerprint: string;
    readonly socketUrl: string;
    readonly tlsSpkiSha256B64: string;
}
export declare function parseBotTailnetRoute(value: unknown, binding?: BotBinding): BotTailnetRoute | null;
export interface BotConnectResponse {
    readonly schemaVersion: 1;
    readonly binding: BotBinding;
    readonly lease: BotSigned<"bot-lease">;
    readonly presence: BotNodePresence;
    readonly tailnetRoute?: BotTailnetRoute;
}
export declare function parseAppBotsResponse(value: unknown): AppBotsResponse | null;
export declare function parseBotConnectRequest(value: unknown): BotConnectRequest | null;
export declare function parseBotConnectResponse(value: unknown): BotConnectResponse | null;
