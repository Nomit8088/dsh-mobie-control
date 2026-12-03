import { type BotConnectorHint, type BotTurnSource } from "@dsh-mobile/protocol";
export declare function createBotTurnSourceCollector(attachmentNames?: readonly string[]): {
    addToolResult(toolName: unknown, result: unknown): void;
    snapshot(): {
        sources: BotTurnSource[];
        connectorHints: BotConnectorHint[];
    };
};
