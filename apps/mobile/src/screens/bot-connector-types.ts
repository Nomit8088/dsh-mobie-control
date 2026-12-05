import type { BotCliConnector } from "@dsh-mobile/protocol";

export interface ConnectionBotTarget {
  readonly nodeId: string;
  readonly botId: string;
  readonly displayName: string;
}

export type BotConnectorScreenId = BotCliConnector | "google" | "mcp";

export interface BotConnectorRoute {
  readonly initialConnectorId?: BotConnectorScreenId;
}
