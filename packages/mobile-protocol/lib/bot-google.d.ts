import { type ConnectionAttemptState } from "./bot-fields.ts";
export declare const BOT_CAP_GOOGLE_CONNECTION: "bot/v1/google-connection";
export declare const BOT_GOOGLE_CALLBACK_PATH: "/oauth/google/callback";
export declare const BOT_GOOGLE_SERVICES: readonly ["gmail", "calendar", "drive"];
export type BotGoogleService = (typeof BOT_GOOGLE_SERVICES)[number];
export type BotGoogleAttemptState = ConnectionAttemptState;
export interface BotGoogleConnection {
    readonly email: string;
    readonly revision: number;
    readonly state: "connected" | "reauthorize";
    readonly services: readonly BotGoogleService[];
    readonly grantedServices: readonly BotGoogleService[];
}
export type BotGoogleConnectionRequest = {
    readonly action: "view";
} | {
    readonly action: "start";
    readonly services: readonly BotGoogleService[];
} | {
    readonly action: "status" | "cancel";
    readonly attemptId: string;
} | {
    readonly action: "grant";
    readonly revision: number;
    readonly services: readonly BotGoogleService[];
} | {
    readonly action: "disconnect";
    readonly revision: number;
};
export type BotGoogleConnectionResponse = {
    readonly action: "view" | "grant" | "disconnect";
    readonly connection: BotGoogleConnection | null;
} | {
    readonly action: "start";
    readonly attemptId: string;
    readonly authorizationUrl: string;
    readonly expiresAt: number;
} | {
    readonly action: "status" | "cancel";
    readonly state: BotGoogleAttemptState;
};
export declare function isBotGoogleAuthorizationUrl(value: unknown): value is string;
export declare function isBotGoogleService(value: unknown): value is BotGoogleService;
export declare const isConnectionSearchQuery: (value: unknown) => value is string;
export declare function parseBotGoogleConnectionRequest(value: unknown): BotGoogleConnectionRequest | null;
export declare function parseBotGoogleConnectionResponse(value: unknown): BotGoogleConnectionResponse | null;
