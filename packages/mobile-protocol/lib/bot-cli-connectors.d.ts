import { type ConnectionAttemptState } from "./bot-fields.ts";
export declare const BOT_CAP_CLI_CONNECTORS: "bot/v1/cli-connectors";
export declare const BOT_CLI_CONNECTORS: readonly ["github", "feishu", "wecom"];
export type BotCliConnector = (typeof BOT_CLI_CONNECTORS)[number];
export type BotCliAttemptState = ConnectionAttemptState;
export interface BotCliConnectorsContext {
    readonly github?: true;
    readonly feishu?: true;
    readonly wecom?: true;
}
export interface BotCliConnection {
    readonly connector: BotCliConnector;
    readonly label: string;
    readonly revision: number;
    readonly state: "connected" | "reauthorize";
    readonly enabledForBot: boolean;
}
export type BotCliChallenge = {
    readonly kind: "device_code";
    readonly userCode: string;
    readonly verificationUrl: string;
} | {
    readonly kind: "url";
    readonly url: string;
    readonly qrPngBase64?: string;
} | {
    readonly kind: "qr";
    readonly qrPngBase64: string;
};
export type BotCliConnectionRequest = {
    readonly action: "list";
} | {
    readonly action: "view";
    readonly connector: BotCliConnector;
} | {
    readonly action: "start";
    readonly connector: BotCliConnector;
} | {
    readonly action: "token";
    readonly connector: "github";
    readonly token: string;
} | {
    readonly action: "status" | "cancel";
    readonly attemptId: string;
} | {
    readonly action: "toggle";
    readonly connector: BotCliConnector;
    readonly revision: number;
    readonly enabled: boolean;
} | {
    readonly action: "disconnect";
    readonly connector: BotCliConnector;
    readonly revision: number;
};
export type BotCliConnectionResponse = {
    readonly action: "list";
    readonly connections: readonly BotCliConnection[];
} | {
    readonly action: "view" | "token" | "toggle" | "disconnect";
    readonly connection: BotCliConnection | null;
} | {
    readonly action: "start";
    readonly connector: BotCliConnector;
    readonly attemptId: string;
    readonly expiresAt: number;
    readonly challenge: BotCliChallenge;
} | {
    readonly action: "status" | "cancel";
    readonly state: BotCliAttemptState;
};
export declare function isBotCliConnector(value: unknown): value is BotCliConnector;
export declare function isGitHubDeviceVerificationUrl(value: unknown): value is string;
export declare function isGitHubDeviceUserCode(value: unknown): value is string;
export declare function isFeishuVerificationUrl(value: unknown): value is string;
export declare function isCliQrPng(value: unknown): value is string;
export declare function isBotCliConnectorsContext(value: unknown): value is BotCliConnectorsContext;
export declare function parseBotCliConnectionRequest(value: unknown): BotCliConnectionRequest | null;
export declare function parseBotCliConnectionResponse(value: unknown): BotCliConnectionResponse | null;
