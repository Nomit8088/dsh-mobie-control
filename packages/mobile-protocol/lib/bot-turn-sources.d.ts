export declare const BOT_CAP_TURN_SOURCES = "bot/v1/turn-sources";
export declare const BOT_TURN_SOURCE_LIMIT = 8;
export declare const BOT_TURN_SOURCE_LABEL_LIMIT = 160;
export declare const BOT_TURN_SOURCE_URL_LIMIT = 1024;
export interface BotTurnSource {
    readonly kind: 'web' | 'attachment' | 'github' | 'google' | 'feishu' | 'wecom' | 'mail' | 'mcp';
    readonly label: string;
    readonly url?: string;
}
export type BotConnectorHint = 'github' | 'google' | 'feishu' | 'wecom' | 'mail';
export declare function isBotTurnSources(value: unknown): value is readonly BotTurnSource[];
export declare function isBotConnectorHints(value: unknown): value is readonly BotConnectorHint[];
