import {
  BOT_GROUP_MAX_BOTS, isBotGroupMessage, isBotId, parseBotGroupRpcResult, utf8,
  type AppBotDirectoryItem, type BotGroupMessage, type BotGroupSummary,
} from "@dsh-mobile/protocol";

export interface CachedBotGroupHistory {
  readonly savedAt: number;
  readonly partial: boolean;
  readonly messages: readonly BotGroupMessage[];
}

export interface CachedBotGroup {
  readonly summary: BotGroupSummary;
  readonly history: CachedBotGroupHistory | null;
}

type MemberGrant = readonly [botId: string, grantEpoch: number];

export interface StoredBotGroup extends CachedBotGroup {
  readonly registrationId: string;
  readonly registrationEpoch: number;
  readonly memberGrants: readonly MemberGrant[];
}

export function groupMemberGrants(summary: BotGroupSummary, directory: readonly AppBotDirectoryItem[]): readonly MemberGrant[] | null {
  const { nodeId } = summary.group;
  const ids = summary.members.filter(member => member.status === "active").map(member => member.botId).sort();
  if (ids.length === 0) return null;
  const grants: MemberGrant[] = [];
  for (const botId of ids) {
    const entry = directory.find(item => item.nodeId === nodeId && item.bot.botId === botId);
    if (!entry) return null;
    grants.push([botId, entry.grantEpoch]);
  }
  return grants;
}

export function sameGroupGrants(previous: readonly MemberGrant[], current: readonly MemberGrant[] | null): boolean {
  return current !== null && previous.length === current.length
    && previous.every(([id, epoch], index) => current[index]?.[0] === id && current[index]?.[1] === epoch);
}

function plainGroupMessage(message: BotGroupMessage, limit: number): BotGroupMessage {
  const { groupId, seq, messageId, senderKind, senderId, senderName, senderAvatar, text, createdAt, mentions } = message;
  const chars = text.slice(0, limit);
  const clipped = /[\uD800-\uDBFF]$/u.test(chars) ? chars.slice(0, -1) : chars;
  return { groupId, seq, messageId, senderKind, senderId, senderName, senderAvatar, text: clipped, createdAt, mentions };
}

export function groupSummaryForCache(summary: BotGroupSummary): BotGroupSummary {
  const { group, members, latestMessage } = summary;
  return { group, members, latestMessage: latestMessage && plainGroupMessage(latestMessage, 400), running: false };
}

export function groupHistoryForCache(
  messages: readonly BotGroupMessage[], savedAt: number, partial: boolean, limits: GroupHistoryCacheLimits,
): CachedBotGroupHistory {
  const kept: BotGroupMessage[] = [];
  let bytes = 2;
  let incomplete = partial || messages.length > limits.maxMessagesPerBot;
  for (const message of messages.slice(-limits.maxMessagesPerBot).reverse()) {
    const plain = plainGroupMessage(message, limits.maxGroupMessageChars);
    bytes += utf8(JSON.stringify(plain)).length + 1;
    if (bytes > limits.maxHistoryBytesPerBot) {
      incomplete = true;
      break;
    }
    incomplete ||= plain.text !== message.text;
    kept.push(plain);
  }
  return { savedAt, partial: incomplete, messages: kept.reverse() };
}

interface GroupHistoryCacheLimits {
  readonly maxMessagesPerBot: number;
  readonly maxGroupMessageChars: number;
  readonly maxHistoryBytesPerBot: number;
}

export function parseCachedGroup(value: unknown, ownerAccountId: string, limits: GroupHistoryCacheLimits): StoredBotGroup | null {
  if (!value || typeof value !== "object") return null;
  const { summary, history, registrationId, registrationEpoch, memberGrants } = value as Record<string, unknown>;
  const groupSummary = parseBotGroupRpcResult("bot/group/list", { items: [summary] })?.items[0];
  if (!groupSummary || groupSummary.group.ownerAccountId !== ownerAccountId || groupSummary.group.status !== "active"
    || groupSummary.group.visibilityMode !== "single_account" || typeof registrationId !== "string" || !Number.isSafeInteger(registrationEpoch) || Number(registrationEpoch) < 1
    || !Array.isArray(memberGrants) || memberGrants.length > BOT_GROUP_MAX_BOTS) return null;
  const activeIds = groupSummary.members.filter(member => member.status === "active").map(member => member.botId).sort();
  if (activeIds.length === 0 || activeIds.length !== memberGrants.length
    || !memberGrants.every((pair, i) => Array.isArray(pair) && pair.length === 2 && isBotId(pair[0]) && pair[0] === activeIds[i]
      && Number.isSafeInteger(pair[1]) && pair[1] >= 1)) return null;
  let parsedHistory: CachedBotGroupHistory | null = null;
  if (history && typeof history === "object") {
    const { messages, savedAt, partial } = history as Record<string, unknown>;
    if (Array.isArray(messages) && Number.isSafeInteger(savedAt) && Number(savedAt) >= 0 && typeof partial === "boolean") {
      const valid = messages.slice(-limits.maxMessagesPerBot).filter((message): message is BotGroupMessage =>
        isBotGroupMessage(message) && message.groupId === groupSummary.group.groupId);
      parsedHistory = groupHistoryForCache(valid, Number(savedAt), partial || valid.length < messages.length, limits);
    }
  }
  return {
    summary: groupSummaryForCache(groupSummary), history: parsedHistory, registrationId,
    registrationEpoch: Number(registrationEpoch), memberGrants: memberGrants as MemberGrant[],
  };
}
