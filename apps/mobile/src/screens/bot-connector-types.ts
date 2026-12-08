import type { BotCliConnector, BotGoogleService } from "@dsh-mobile/protocol";
import type { BotAppConnector } from "../store/bot-store.ts";
import type { McpPresetScreenId } from "./mcp-presets.ts";

export interface ConnectionBotTarget {
  readonly nodeId: string;
  readonly botId: string;
  readonly displayName: string;
}

export type GoogleAppScreenId = "google" | "gmail" | "google-calendar" | "google-drive";
export type BotConnectorScreenId = BotCliConnector | BotAppConnector | GoogleAppScreenId | "mail" | "mcp" | "dsh" | McpPresetScreenId;

export interface BotConnectorRoute {
  readonly initialConnectorId?: BotConnectorScreenId;
}

export function googleFocusService(id: GoogleAppScreenId): BotGoogleService | undefined {
  if (id === "gmail") return "gmail";
  if (id === "google-calendar") return "calendar";
  if (id === "google-drive") return "drive";
  return undefined;
}
