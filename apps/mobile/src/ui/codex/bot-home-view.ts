/**
 * Pure layout rules for the pure-Bot home: group rows, the mixed Bot/group pin stage and the
 * section order. Zero React Native imports so `node --test` exercises them directly.
 */
import type { BotGroupBotView, BotGroupSummary, BotSharedGroupView } from "@dsh-mobile/protocol";
import type { BotGroupsSnapshot, BotGroupTarget } from "../../store/bot-group-store.ts";
import { botGroupPinKey } from "../../store/bot-home-prefs.ts";

interface HomeGroupBase {
  /** Pin key from `botGroupPinKey`; also the React key. */
  readonly key: string;
  readonly target: BotGroupTarget;
  readonly title: string;
  readonly members: readonly BotGroupBotView[];
}

export type HomeGroupEntry =
  | (HomeGroupBase & { readonly kind: "personal"; readonly summary: BotGroupSummary })
  | (HomeGroupBase & { readonly kind: "shared"; readonly shared: BotSharedGroupView });

/** Personal groups first (latest activity first, as the store sorts them), then collaboration groups. */
export function homeGroupEntries(snapshot: Pick<BotGroupsSnapshot, "groups" | "sharedGroups">): HomeGroupEntry[] {
  const personal = snapshot.groups.map((summary): HomeGroupEntry => {
    const target = { nodeId: summary.group.nodeId, groupId: summary.group.groupId };
    return { kind: "personal", key: botGroupPinKey(target), target, title: summary.group.title, members: summary.members, summary };
  });
  const shared = snapshot.sharedGroups.map((group): HomeGroupEntry => {
    const target = { nodeId: group.nodeId, groupId: group.groupId, shared: true } as const;
    return { kind: "shared", key: botGroupPinKey(target), target, title: group.title, members: group.bots, shared: group };
  });
  return [...personal, ...shared];
}

export function homeGroupMatches(entry: HomeGroupEntry, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return true;
  const fields = entry.kind === "personal"
    ? [entry.title, entry.summary.latestMessage?.senderName, ...entry.members.map(member => member.displayName)]
    : [entry.title, ...entry.shared.members.map(member => member.displayName), ...entry.members.map(bot => bot.displayName)];
  return fields.some(value => value?.toLocaleLowerCase().includes(needle));
}

export type HomePinnedItem<Row> =
  | { readonly kind: "bot"; readonly key: string; readonly row: Row }
  | { readonly kind: "group"; readonly key: string; readonly entry: HomeGroupEntry };

/**
 * The pin stage in `pinnedKeys` order. Keys whose Bot or group is not currently listed render nothing,
 * so a deleted, revoked or not-yet-loaded target never shows a stale tile.
 */
export function projectHomePins<Row extends { readonly key: string }>(
  pinnedKeys: readonly string[],
  pinnedBots: readonly Row[],
  groups: readonly HomeGroupEntry[],
): HomePinnedItem<Row>[] {
  const bots = new Map(pinnedBots.map(row => [row.key, row]));
  const groupByKey = new Map(groups.map(entry => [entry.key, entry]));
  const seen = new Set<string>();
  const items: HomePinnedItem<Row>[] = [];
  for (const key of pinnedKeys) {
    if (seen.has(key)) continue;
    const row = bots.get(key);
    const entry = row ? undefined : groupByKey.get(key);
    if (!row && !entry) continue;
    seen.add(key);
    items.push(row ? { kind: "bot", key, row } : { kind: "group", key, entry: entry! });
  }
  return items;
}

/** Rows for the 群聊 section: pinned groups live in the stage, except while searching (the stage is hidden). */
export function homeGroupSectionRows(groups: readonly HomeGroupEntry[], pinnedKeys: readonly string[], query: string): HomeGroupEntry[] {
  if (query.trim()) return groups.filter(entry => homeGroupMatches(entry, query));
  const pinned = new Set(pinnedKeys);
  return groups.filter(entry => !pinned.has(entry.key));
}

export type BotHomeBlock =
  | { readonly kind: "pinned" }
  | { readonly kind: "groups" }
  /** Personal Bot notices, loading and directory errors; renders nothing when there is nothing to say. */
  | { readonly kind: "botStatus" }
  | { readonly kind: "search" }
  | { readonly kind: "folder"; readonly index: number }
  | { readonly kind: "ungrouped" }
  | { readonly kind: "bots" };

export interface BotHomeBlockInput {
  readonly searching: boolean;
  readonly pinnedCount: number;
  readonly groupRowCount: number;
  readonly groupError: boolean;
  readonly botCount: number;
  readonly folderMode: boolean;
  readonly folderCount: number;
  readonly ungroupedCount: number;
}

/** Pin stage on top, then 群聊, then the Bot sections (「我的 Bot」, or folders plus 未分组). */
export function botHomeBlocks(input: BotHomeBlockInput): BotHomeBlock[] {
  const blocks: BotHomeBlock[] = [];
  if (!input.searching && input.pinnedCount > 0) blocks.push({ kind: "pinned" });
  if (input.groupRowCount > 0 || input.groupError) blocks.push({ kind: "groups" });
  blocks.push({ kind: "botStatus" });
  if (input.botCount === 0) return blocks;
  if (input.searching) blocks.push({ kind: "search" });
  else if (input.folderMode) {
    for (let index = 0; index < input.folderCount; index++) blocks.push({ kind: "folder", index });
    if (input.ungroupedCount > 0) blocks.push({ kind: "ungrouped" });
  } else if (input.ungroupedCount > 0) blocks.push({ kind: "bots" });
  return blocks;
}
