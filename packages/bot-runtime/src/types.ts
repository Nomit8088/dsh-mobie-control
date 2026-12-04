/** Core version and runtime scope types for @dsh-mobile/bot-runtime. */
import {
  botAgentId,
  botMainThreadId,
  botResourceId,
  type BotAccountPermissions,
  type BotAccountQuotas,
  type BotCapabilityPack,
  type BotReasoningEffort,
} from "@dsh-mobile/protocol";
import packageMetadata from "../package.json" with { type: "json" };

export const BOT_RUNTIME_VERSION = packageMetadata.version;

export { botAgentId, botMainThreadId, botResourceId, type BotAccountPermissions, type BotAccountQuotas, type BotCapabilityPack };

export type BotActorQuotas = BotAccountQuotas;

export interface BotActorScope {
  readonly nodeId: string;
  readonly botId: string;
  readonly accountId: string;
  /** Deterministic single main thread key in V1: `main:${botId}:${accountId}`. */
  readonly threadId: string;
  readonly botGrantEpoch: number;
  readonly personalDefinitionRevision?: number;
  readonly accountPolicyRevision?: number;
  readonly permissions: BotAccountPermissions;
  readonly defaultModel?: string | null;
  readonly allowedModels: readonly string[];
  /** Per-model reasoning efforts from the node model catalog; absent when none are configured. */
  readonly modelReasoningEfforts?: Readonly<Record<string, readonly BotReasoningEffort[]>>;
  readonly capabilityPacks: readonly BotCapabilityPack[];
  readonly quotas: BotAccountQuotas;
}
