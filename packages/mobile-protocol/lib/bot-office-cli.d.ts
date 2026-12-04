export declare const BOT_CAP_OFFICE_CLI: "bot/v1/office-cli";
export declare const FEISHU_READ_SERVICES: readonly ["calendar", "docs"];
export declare const WECOM_READ_SERVICES: readonly ["doc"];
export type FeishuReadService = (typeof FEISHU_READ_SERVICES)[number];
export type WecomReadService = (typeof WECOM_READ_SERVICES)[number];
export type OfficeCliConnector = "feishu" | "wecom";
export type OfficeCliService = FeishuReadService | WecomReadService;
export type BotOfficeCliAttemptState = "pending" | "connected" | "failed" | "expired" | "cancelled";
export interface BotOfficeCliContext {
    readonly feishu?: true;
    readonly wecom?: true;
}
export interface BotOfficeCliConnection {
    readonly connector: OfficeCliConnector;
    readonly label: string;
    readonly revision: number;
    readonly state: "connected" | "reauthorize";
    readonly services: readonly OfficeCliService[];
    readonly grantedServices: readonly OfficeCliService[];
}
export type BotOfficeCliChallenge = {
    readonly kind: "url";
    readonly url: string;
    readonly qrPngBase64?: string;
} | {
    readonly kind: "qr";
    readonly qrPngBase64: string;
};
export type BotOfficeCliConnectionRequest = {
    readonly action: "view";
    readonly connector: OfficeCliConnector;
} | {
    readonly action: "start";
    readonly connector: "feishu";
    readonly services: readonly FeishuReadService[];
} | {
    readonly action: "start";
    readonly connector: "wecom";
    readonly services: readonly WecomReadService[];
} | {
    readonly action: "status" | "cancel";
    readonly attemptId: string;
} | {
    readonly action: "grant";
    readonly connector: OfficeCliConnector;
    readonly revision: number;
    readonly services: readonly OfficeCliService[];
} | {
    readonly action: "disconnect";
    readonly connector: OfficeCliConnector;
    readonly revision: number;
};
export type BotOfficeCliConnectionResponse = {
    readonly action: "view" | "grant" | "disconnect";
    readonly connection: BotOfficeCliConnection | null;
} | {
    readonly action: "start";
    readonly connector: OfficeCliConnector;
    readonly attemptId: string;
    readonly expiresAt: number;
    readonly challenge: BotOfficeCliChallenge;
} | {
    readonly action: "status" | "cancel";
    readonly state: BotOfficeCliAttemptState;
};
export declare function isFeishuVerificationUrl(value: unknown): value is string;
export declare function isOfficeCliQrPng(value: unknown): value is string;
export declare function isBotOfficeCliContext(value: unknown): value is BotOfficeCliContext;
export declare function officeCliServices(connector: OfficeCliConnector): readonly OfficeCliService[];
export declare function parseBotOfficeCliConnectionRequest(value: unknown): BotOfficeCliConnectionRequest | null;
export declare function parseBotOfficeCliConnectionResponse(value: unknown): BotOfficeCliConnectionResponse | null;
