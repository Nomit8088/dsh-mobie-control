export declare const BOT_CAP_MAIL_CONNECTION: "bot/v1/mail-connection";
export declare const BOT_MAIL_PROVIDERS: readonly ["qq"];
export type BotMailProvider = (typeof BOT_MAIL_PROVIDERS)[number];
export interface BotMailConnectionContext {
    readonly providers: readonly BotMailProvider[];
}
export interface BotMailConnection {
    readonly provider: BotMailProvider;
    readonly email: string;
    readonly revision: number;
    readonly state: "connected" | "reauthorize";
}
export type BotMailConnectionRequest = {
    readonly action: "list";
} | {
    readonly action: "view";
    readonly provider: BotMailProvider;
} | {
    readonly action: "connect";
    readonly provider: BotMailProvider;
    readonly email: string;
    readonly authCode: string;
} | {
    readonly action: "test";
    readonly provider: BotMailProvider;
} | {
    readonly action: "disconnect";
    readonly provider: BotMailProvider;
    readonly revision: number;
};
export type BotMailConnectionResponse = {
    readonly action: "list";
    readonly connections: readonly BotMailConnection[];
} | {
    readonly action: "view" | "connect" | "test" | "disconnect";
    readonly connection: BotMailConnection | null;
};
export declare function isBotMailProvider(value: unknown): value is BotMailProvider;
export declare function isBotMailAddress(value: unknown): value is string;
export declare function isBotMailAuthCode(value: unknown): value is string;
export declare function isBotMailConnectionContext(value: unknown): value is BotMailConnectionContext;
export declare function parseBotMailConnectionRequest(value: unknown): BotMailConnectionRequest | null;
export declare function parseBotMailConnectionResponse(value: unknown): BotMailConnectionResponse | null;
