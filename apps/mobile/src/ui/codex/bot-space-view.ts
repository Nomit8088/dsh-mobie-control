/**
 * Pure-TS presentation for P7 spaces: topic subtitle, composer chip, space picker, owner memory rows, classification
 * preview, batch results and the cross-space transfer card. Zero React Native imports so `node --test` verifies
 * every label and button rule directly.
 */
import type { BotSpaceItem, BotSpaceKind, BotSpaceMemoryEntry, BotSpaceMemoryListLevel, BotSpacePolicyGrant } from "@dsh-mobile/protocol";
import type {
  BotSpaceClassifyPreview,
  BotSpaceMemoryBatch,
  BotSpaceRouteRecord,
  BotSpacesSnapshot,
  BotSpaceTransferCard,
} from "../../store/bot-spaces.ts";
import { SPACE_KIND_LABELS } from "../../store/bot-space-policy.ts";
import { formatBotMemoryCategory, formatLocalDateTime } from "./bot-ui-helpers.ts";
import type { BotTaskTone } from "./bot-task-view.ts";

export { SPACES_LEGACY_MEMORY_TEXT } from "../../store/bot-spaces.ts";

type Named = { readonly spaceId: string; readonly kind: BotSpaceKind; readonly label?: string };

export function spaceKindLabel(kind: BotSpaceKind): string {
  return SPACE_KIND_LABELS[kind] ?? "空间";
}

/** Owner alias first, otherwise the kind ("个人空间" / "研发空间"). */
export function spaceDisplayName(item: Named | null | undefined): string {
  if (!item) return "未知空间";
  return item.label ?? spaceKindLabel(item.kind);
}

function find(items: readonly BotSpaceItem[], spaceId: string | undefined): BotSpaceItem | undefined {
  return spaceId ? items.find(item => item.spaceId === spaceId) : undefined;
}

/** Topic subtitle fragment (`个人空间`), only for a topic whose primary space the node reported. */
export function threadSpaceSubtitle(snapshot: BotSpacesSnapshot, threadId: string | null | undefined): string | null {
  if (!snapshot.supported || !threadId) return null;
  const route = snapshot.threadRoutes[threadId];
  if (!route) return null;
  return spaceDisplayName(find(snapshot.items, route.spaceId) ?? { spaceId: route.spaceId, kind: "personal", label: "已绑定空间" });
}

export interface ComposerSpaceChip {
  readonly visible: boolean;
  readonly label: string;
  readonly accessibilityLabel: string;
  readonly tone: BotTaskTone;
}

/** Chip above the composer. Hidden on old nodes and while no space is listed. */
export function composerSpaceChip(snapshot: BotSpacesSnapshot, threadId: string | null | undefined): ComposerSpaceChip {
  const hidden = { visible: false, label: "", accessibilityLabel: "", tone: "muted" as const };
  if (!snapshot.supported || !threadId || snapshot.items.length === 0) return hidden;
  const selection = snapshot.selection?.threadId === threadId ? snapshot.selection : null;
  if (selection) {
    const name = spaceDisplayName(find(snapshot.items, selection.spaceId));
    return selection.mode === "bind"
      ? { visible: true, label: `本话题空间：${name}`, accessibilityLabel: `发送后本话题归入${name}，点按更改`, tone: "online" }
      : { visible: true, label: `仅下一条：${name}`, accessibilityLabel: `下一条消息临时使用${name}，不改变本话题空间，点按更改`, tone: "warn" };
  }
  const primary = snapshot.threadRoutes[threadId];
  if (primary) {
    const name = spaceDisplayName(find(snapshot.items, primary.spaceId));
    return { visible: true, label: `空间：${name}`, accessibilityLabel: `本话题属于${name}，点按为下一条临时选择其他空间`, tone: "neutral" };
  }
  return { visible: true, label: "选择空间", accessibilityLabel: "为本话题选择空间", tone: "muted" };
}

export interface SpacePickerOption {
  readonly spaceId: string;
  readonly title: string;
  readonly note: string;
  readonly selected: boolean;
  readonly primary: boolean;
}

/** Options of the space picker; the note says whether the choice binds the topic or applies to one message. */
export function spacePickerOptions(snapshot: BotSpacesSnapshot, threadId: string, bindable: boolean): readonly SpacePickerOption[] {
  const primaryId = snapshot.threadRoutes[threadId]?.spaceId;
  const selectedId = snapshot.selection?.threadId === threadId ? snapshot.selection.spaceId : primaryId;
  return snapshot.items.map(item => {
    const primary = item.spaceId === primaryId;
    return {
      spaceId: item.spaceId,
      title: spaceDisplayName(item),
      note: primary
        ? "本话题当前空间"
        : bindable
          ? `${spaceKindLabel(item.kind)} · 发送第一条消息后本话题归入此空间`
          : `${spaceKindLabel(item.kind)} · 仅下一条消息使用，不改变本话题空间`,
      selected: item.spaceId === selectedId,
      primary,
    };
  });
}

/** Badge on a message routed to a temporary context (primary routes are shown in the subtitle). */
export function messageSpaceBadge(route: BotSpaceRouteRecord | null, items: readonly BotSpaceItem[]): string | null {
  if (!route || route.mode !== "temporary") return null;
  return `临时 · ${spaceDisplayName(find(items, route.spaceId) ?? { spaceId: route.spaceId, kind: "personal", label: "其他空间" })}`;
}

// ---------------------------------------------------------------------------
// Owner memory
// ---------------------------------------------------------------------------

export const SPACE_MEMORY_LEVEL_TITLES: Readonly<Record<BotSpaceMemoryListLevel, string>> = {
  global: "全局偏好",
  space: "空间记忆",
  unclassified: "未分类旧记忆",
};

export const SPACE_MEMORY_LEVEL_HINTS: Readonly<Record<BotSpaceMemoryListLevel, string>> = {
  global: "所有空间都会参考；只有你明确指定的条目才会出现在这里。",
  space: "只在该空间的对话中使用。",
  unclassified: "启用空间前保存的旧记忆，不会注入对话。可逐项或批量归类到某个空间，或由你明确提升为全局。",
};

export function spaceMemoryRow(entry: BotSpaceMemoryEntry): { readonly title: string; readonly meta: string } {
  const parts = [formatBotMemoryCategory(entry.category)];
  if (entry.legacyLevel) parts.push(entry.legacyLevel === "account" ? "原我的记忆（L1）" : "原本 Bot 记忆（L2）");
  if (entry.evidence) parts.push(entry.evidence === "user_message" ? "来自你的明确要求" : "由你手动归类");
  if (entry.pinned) parts.push("置顶");
  if (entry.locked) parts.push("锁定");
  parts.push(formatLocalDateTime(entry.updatedAt));
  return { title: entry.content, meta: parts.filter(Boolean).join(" · ") };
}

export const SPACE_GLOBAL_PROMOTION_WARNING = "提升为全局后，所有空间的对话都会参考这些条目。请只在你明确需要时操作。";

export function classifyPreviewView(preview: BotSpaceClassifyPreview, items: readonly BotSpaceItem[]): {
  readonly title: string;
  readonly lines: readonly string[];
  readonly warning: string | null;
  readonly confirmLabel: string;
} {
  const target = preview.target.level === "global"
    ? "全局偏好"
    : `「${spaceDisplayName(find(items, preview.target.spaceId) ?? { spaceId: preview.target.spaceId, kind: "personal", label: "目标空间" })}」`;
  return {
    title: `将移动以下 ${preview.entries.length} 条到${target}`,
    lines: preview.entries.map(entry => entry.content),
    warning: preview.target.level === "global" ? SPACE_GLOBAL_PROMOTION_WARNING : null,
    confirmLabel: preview.unknown ? "核对并重试原批次" : preview.target.level === "global" ? "我确认提升为全局" : "确认移动",
  };
}

export function batchView(batch: BotSpaceMemoryBatch, items: readonly BotSpaceItem[]): { readonly text: string; readonly canUndo: boolean } {
  const target = batch.target.level === "global" ? "全局偏好" : spaceDisplayName(find(items, batch.target.spaceId));
  if (batch.undone) return { text: `已撤回：${batch.memoryIds.length} 条回到未分类`, canUndo: false };
  return {
    text: `已移动 ${batch.changed} 条到${target}${batch.undoUnknown ? "（撤回结果未知，可再次撤回核对）" : ""}`,
    canUndo: true,
  };
}

// ---------------------------------------------------------------------------
// Transfer card
// ---------------------------------------------------------------------------

export function formatTransferBytes(bytes: number): string {
  return bytes < 1024 ? `${bytes} 字节` : `${(bytes / 1024).toFixed(1)} KB（${bytes} 字节）`;
}

export interface TransferCardView {
  readonly title: string;
  readonly route: string;
  readonly target: string;
  readonly heading: string;
  readonly text: string;
  readonly size: string;
  readonly expires: string;
  readonly status: string | null;
  readonly canDecide: boolean;
  readonly canPrepareAgain: boolean;
}

const TRANSFER_STATE_TEXT: Readonly<Record<BotSpaceTransferCard["state"], string | null>> = {
  pending: null,
  approved: "已确认，等待写入目标库",
  written: "已写入目标库",
  unknown: "写入结果未知，不会再次提交；请到目标库核对",
  rejected: "已拒绝，未创建任何内容",
  cancelled: "已取消，未创建任何内容",
  expired: "预览已过期，未创建任何内容；如需转移请重新生成预览",
  invalidated: "内容或目标已变化，旧确认已失效；请重新生成预览",
};

export function transferCardView(card: BotSpaceTransferCard, items: readonly BotSpaceItem[], now: number): TransferCardView {
  const from = spaceDisplayName(find(items, card.preview.fromSpaceId) ?? { spaceId: card.preview.fromSpaceId, kind: "technical", label: "来源空间" });
  const to = spaceDisplayName(find(items, card.preview.toSpaceId) ?? { spaceId: card.preview.toSpaceId, kind: "personal", label: "目标空间" });
  const expired = now >= card.expiresAt;
  const pending = card.state === "pending" || card.unknown;
  return {
    title: "跨空间转移确认",
    route: `${from} → ${to}`,
    target: `目标库 ${card.preview.targetRef.libraryId} · 根页 ${card.preview.targetRef.rootRef}`,
    heading: card.preview.title,
    text: card.preview.text,
    size: `将发送 ${formatTransferBytes(card.preview.bytes)}，不含附件和其他内容`,
    expires: expired ? "已过期" : `有效期至 ${formatLocalDateTime(card.expiresAt)}`,
    status: card.error ?? (expired && pending ? TRANSFER_STATE_TEXT.expired : TRANSFER_STATE_TEXT[card.state]),
    canDecide: pending && !expired && !card.busy,
    canPrepareAgain: !card.busy && (expired || card.state === "expired" || card.state === "invalidated"),
  };
}

export interface TransferSourceMessage { readonly messageId: string; readonly role: "user" | "assistant"; readonly text: string }

/** Messages that already carry a node-assigned ID (never a pending `local:` echo). */
export function transferSourceMessages(messages: readonly TransferSourceMessage[], limit = 8): readonly TransferSourceMessage[] {
  const out: TransferSourceMessage[] = [];
  for (let i = messages.length - 1; i >= 0 && out.length < limit; i--) {
    const message = messages[i]!;
    if (!message.messageId.startsWith("local:") && /^[\w.:@+-]{1,256}$/.test(message.messageId) && message.text.trim()) out.push(message);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Gateway space policy rows
// ---------------------------------------------------------------------------

export function spacePolicyRow(grant: BotSpacePolicyGrant): { readonly title: string; readonly note: string } {
  const counts = { library: 0, host: 0, connector: 0 };
  for (const resource of grant.resources) {
    if (resource.resourceType === "knowledge-library") counts.library++;
    else if (resource.resourceType === "dsh-host") counts.host++;
    else counts.connector++;
  }
  const parts = [grant.enabled ? "已启用" : "已停用", grant.egress ? "允许确认后外发" : "禁止外发"];
  if (counts.library) parts.push(`${counts.library} 个知识库`);
  if (counts.host) parts.push(`${counts.host} 台电脑`);
  if (counts.connector) parts.push(`${counts.connector} 个连接器`);
  return { title: `${spaceKindLabel(grant.kind)} · ${grant.spaceId}`, note: parts.join(" · ") };
}
