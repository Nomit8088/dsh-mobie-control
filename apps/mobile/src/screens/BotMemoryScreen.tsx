import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { BusyIndicator } from "../ui/codex/Motion.tsx";
import {
  BOT_MEMORY_CATEGORIES,
  BOT_MEMORY_MAX_CONTENT,
  BOT_MEMORY_MAX_KEY,
  BOT_MEMORY_MAX_LIST_LIMIT,
  BOT_MEMORY_MAX_QUERY,
  BOT_MEMORY_MAX_SEARCH_LIMIT,
  BOT_MEMORY_MAX_TAGS,
  BotError,
  type BotGroupRpcArgsMap,
  type BotGroupRpcMethod,
  type BotMemoryCategory,
  type BotMemoryClearArgs,
  type BotMemoryDeleteArgs,
  type BotMemoryItem,
  type BotMemoryListArgs,
  type BotMemoryScope,
  type BotMemorySearchArgs,
  type BotMemoryUpsertArgs,
} from "@dsh-mobile/protocol";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { groupErrorMessage, type ActiveBotGroup, type BotGroupStore, type BotGroupTarget } from "../store/bot-group-store.ts";
import { formatBotMemoryCategory, formatLocalDateTime } from "../ui/codex/bot-ui-helpers.ts";
import { CodexSwitch } from "../ui/codex/Controls.tsx";
import { ManagementPage } from "../ui/codex/ManagementPage.tsx";
import { ActionButton, Badge, Card, Hint, Pill, text } from "../ui/codex/Primitives.tsx";
import { SearchField } from "../ui/codex/SearchField.tsx";
import { CodexSheet } from "../ui/codex/Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import { useScreenInsets } from "../ui/hooks/useScreenInsets.ts";

type MemoryItem = Omit<BotMemoryItem, "scope" | "botId"> & { readonly scope?: BotMemoryScope };

/** Request surface shared by `BotStore`, group memory and the per-node account library. */
export interface BotMemoryRequests {
  listMemories(args: BotMemoryListArgs, signal: AbortSignal): Promise<{ items: readonly MemoryItem[]; total: number; limit: number }>;
  searchMemories(args: BotMemorySearchArgs, signal: AbortSignal): Promise<{ items: readonly MemoryItem[] }>;
  upsertMemory(args: BotMemoryUpsertArgs, signal: AbortSignal): Promise<unknown>;
  deleteMemory(args: BotMemoryDeleteArgs, signal: AbortSignal): Promise<unknown>;
  clearMemories(args: BotMemoryClearArgs, signal: AbortSignal): Promise<{ deletedCount: number }>;
}

const SOURCE_LABELS: Readonly<Record<BotMemoryItem["source"], string>> = {
  explicit: "手动",
  tool: "对话记录",
  auto: "自动提炼",
};

export interface BotMemoryScreenProps {
  readonly visible: boolean;
  /** `BotStore` satisfies this structurally; other callers pass a scoped adapter. */
  readonly store: BotMemoryRequests;
  readonly botName: string;
  readonly initialScope?: BotMemoryScope;
  /** Only L1 account memory: hides the L2 switch and pins every request to `scope: "account"`. */
  readonly accountOnly?: boolean;
  readonly title?: string;
  readonly subtitle?: string;
  readonly maxPerScope?: number;
  readonly canMutate: boolean;
  readonly onClose: () => void;
  readonly onToast: (message: string, tone?: "info" | "success" | "warn" | "error") => void;
}

export function BotMemoryScreen(props: BotMemoryScreenProps) {
  const { reduceMotion } = useTheme();
  return (
    <Modal visible={props.visible} animationType={reduceMotion ? "none" : "slide"} onRequestClose={props.onClose}>
      <MemoryManager {...props} />
    </Modal>
  );
}

type GroupMemoryMethod = Extract<BotGroupRpcMethod, `bot/group/memory/${string}`>;

function groupMemoryRequests(store: BotGroupStore, target: BotGroupTarget, scope: number, contentGeneration: number): BotMemoryRequests {
  function assertCurrent(signal: AbortSignal) {
    const snapshot = store.getSnapshot();
    const active = snapshot.active;
    if (signal.aborted || snapshot.scope !== scope || active?.contentGeneration !== contentGeneration
      || active.nodeId !== target.nodeId || active.groupId !== target.groupId) {
      throw new BotError("authority/unavailable");
    }
  }

  async function request<M extends GroupMemoryMethod>(method: M, args: Omit<BotGroupRpcArgsMap[M], "groupId">, signal: AbortSignal) {
    assertCurrent(signal);
    const result = await store.memory(target, method, args, signal);
    assertCurrent(signal);
    return result;
  }
  return {
    listMemories: ({ scope: _scope, ...args }, signal) => request("bot/group/memory/list", args, signal),
    searchMemories: ({ scope: _scope, ...args }, signal) => request("bot/group/memory/search", args, signal),
    upsertMemory: ({ scope: _scope, ...args }, signal) => request("bot/group/memory/upsert", args, signal),
    deleteMemory: ({ scope: _scope, ...args }, signal) => request("bot/group/memory/delete", args, signal),
    clearMemories: ({ scope: _scope, ...args }, signal) => request("bot/group/memory/clear", args, signal),
  };
}

export function BotGroupMemoryScreen({ groupController, onClose }: { groupController: BotGroupStore; onClose: () => void }) {
  const { active, scope } = useSyncExternalStore(groupController.subscribe, groupController.getSnapshot);
  const showToast = useAppStore(state => state.showToast);
  const nodeId = active?.nodeId;
  const groupId = active?.groupId;
  const contentGeneration = active?.contentGeneration;
  const sharedGroup = active?.shared;
  const requests = useMemo(() => nodeId && groupId && scope !== null && contentGeneration !== undefined
    ? groupMemoryRequests(groupController, { nodeId, groupId, ...(sharedGroup ? { shared: true } : {}) }, scope, contentGeneration) : null,
  [groupController, nodeId, groupId, scope, contentGeneration, sharedGroup]);
  if (!active || !requests || active.state === "unavailable") {
    return <ManagementPage title={sharedGroup ? "群共享记忆" : "群聊记忆"} onBack={onClose}>
      <Hint>{active?.error ?? "当前无法读取群聊记忆。"}</Hint>
    </ManagementPage>;
  }
  return (
    <KeyboardViewport>
      <MemoryManager key={JSON.stringify([scope, nodeId, groupId, contentGeneration])} visible store={requests} botName={active.sharedView?.title ?? active.summary?.group.title ?? ""}
        group={{ state: active.state, error: active.error, reconnect: () => groupController.reconnect(),
          multiUser: Boolean(sharedGroup), canManageLocked: !sharedGroup || active.sharedRole === "owner" }}
        canMutate={active.state === "online"} onClose={onClose} onToast={showToast} />
    </KeyboardViewport>
  );
}

interface MemoryManagerProps extends Omit<BotMemoryScreenProps, "store"> {
  readonly store: BotMemoryRequests;
  readonly group?: Pick<ActiveBotGroup, "state" | "error"> & { reconnect: () => void; multiUser: boolean; canManageLocked: boolean };
}

function memoryError(error: unknown, fallback: string, group: boolean): string {
  if (!group) return error instanceof Error ? error.message : fallback;
  if (error instanceof BotError && error.code === "group/conflict") return "这个唯一键已用于其他群聊记忆。";
  return groupErrorMessage(error);
}

function MemoryManager({
  visible,
  store,
  botName,
  initialScope: requestedScope = "account",
  accountOnly = false,
  title,
  subtitle,
  maxPerScope = 500,
  canMutate,
  onClose,
  onToast,
  group,
}: MemoryManagerProps) {
  const initialScope: BotMemoryScope = accountOnly ? "account" : requestedScope;
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();

  const [scope, setScope] = useState<BotMemoryScope>(initialScope);
  const [categoryFilter, setCategoryFilter] = useState<BotMemoryCategory | "all">("all");
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<readonly MemoryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [limit, setLimit] = useState(maxPerScope);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Create / edit sheet state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<MemoryItem | null>(null);
  const [draftContent, setDraftContent] = useState("");
  const [draftCategory, setDraftCategory] = useState<BotMemoryCategory>("fact");
  const [draftKey, setDraftKey] = useState("");
  const [draftTags, setDraftTags] = useState("");
  const [draftPinned, setDraftPinned] = useState(false);
  const [draftLocked, setDraftLocked] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);

  // Clear-all sheet state
  const [clearSheetOpen, setClearSheetOpen] = useState(false);
  const [clearIncludeLocked, setClearIncludeLocked] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const mutationRef = useRef<AbortController | null>(null);
  const shared = group !== undefined;
  const canManageLocked = group?.canManageLocked ?? true;
  const canEditItem = (item: MemoryItem) => canMutate && (canManageLocked || !item.locked);
  const readable = !group || group.state === "online";
  const trimmed = query.trim();
  const listKey = JSON.stringify([scope, trimmed, categoryFilter]);
  const visibleItems = readable && loadedKey === listKey ? items : [];
  const mutating = busyId !== null || savingDraft || clearing;

  useEffect(() => {
    if (!visible) return;
    setScope(initialScope);
    setCategoryFilter("all");
    setQuery("");
    setConfirmDeleteId(null);
    setError(null);
  }, [initialScope, visible]);

  useLayoutEffect(() => () => {
    abortRef.current?.abort();
    mutationRef.current?.abort();
  }, [store]);

  const loadMemories = useCallback(async (offset = 0) => {
    if (!readable) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError(null);
    const filter = categoryFilter === "all" ? {} : { category: categoryFilter };
    try {
      if (trimmed) {
        const res = await store.searchMemories({ scope, query: trimmed, ...filter, limit: BOT_MEMORY_MAX_SEARCH_LIMIT }, controller.signal);
        if (controller.signal.aborted) return;
        setItems(res.items);
      } else {
        const res = await store.listMemories({ scope, ...filter, limit: BOT_MEMORY_MAX_LIST_LIMIT, ...(offset ? { offset } : {}) }, controller.signal);
        if (controller.signal.aborted) return;
        setItems(previous => offset ? [...previous, ...res.items.filter(item => !previous.some(row => row.memoryId === item.memoryId))] : res.items);
        setTotal(res.total);
        setLimit(res.limit);
        const loaded = offset + res.items.length;
        setNextOffset(res.items.length > 0 && loaded < res.total ? loaded : null);
      }
      setLoadedKey(listKey);
    } catch (err) {
      if (!controller.signal.aborted) setError(memoryError(err, "读取记忆失败，请重试", shared));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [categoryFilter, listKey, readable, scope, shared, store, trimmed]);

  useEffect(() => {
    if (!visible || !readable) return;
    const timer = setTimeout(() => void loadMemories(), trimmed ? 220 : 0);
    return () => {
      clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, [loadMemories, readable, refresh, trimmed, visible]);

  function beginMutation() {
    if (!canMutate || mutationRef.current) return null;
    const controller = new AbortController();
    mutationRef.current = controller;
    return controller;
  }

  function endMutation(controller: AbortController) {
    if (mutationRef.current === controller) mutationRef.current = null;
  }

  const openNewEditor = () => {
    setEditingItem(null);
    setDraftContent("");
    setDraftCategory(!shared && scope === "account" ? "profile" : "project");
    setDraftKey("");
    setDraftTags("");
    setDraftPinned(false);
    setDraftLocked(false);
    setDraftError(null);
    setEditorOpen(true);
  };

  const openEditEditor = (item: MemoryItem) => {
    if (!canEditItem(item)) return;
    setEditingItem(item);
    setDraftContent(item.content);
    setDraftCategory(item.category);
    setDraftKey(item.key ?? "");
    setDraftTags(item.tags.join(", "));
    setDraftPinned(item.pinned);
    setDraftLocked(item.locked);
    setDraftError(null);
    setEditorOpen(true);
  };

  const handleSaveDraft = async () => {
    if (editingItem && !canEditItem(editingItem)) return;
    const content = draftContent.trim();
    if (!content) {
      setDraftError("请输入记忆内容");
      return;
    }
    const controller = beginMutation();
    if (!controller) return;
    const keyTrimmed = draftKey.trim().toLowerCase();
    const tags = draftTags.split(/[,，、\s]+/).filter(Boolean);
    const uniqueTags = [...new Set(tags)].slice(0, BOT_MEMORY_MAX_TAGS);

    setSavingDraft(true);
    setDraftError(null);
    try {
      await store.upsertMemory({
        scope: editingItem?.scope ?? scope,
        ...(editingItem ? { memoryId: editingItem.memoryId } : {}),
        category: draftCategory,
        ...(keyTrimmed ? { key: keyTrimmed } : editingItem?.key ? { key: null } : {}),
        content,
        tags: uniqueTags,
        pinned: draftPinned,
        ...(canManageLocked ? { locked: draftLocked } : {}),
      }, controller.signal);
      if (controller.signal.aborted) return;
      setEditorOpen(false);
      onToast(editingItem ? "已更新记忆" : "已新增记忆", "success");
      setRefresh(previous => previous + 1);
    } catch (err) {
      if (!controller.signal.aborted) setDraftError(memoryError(err, "保存记忆失败，请检查内容后重试", shared));
    } finally {
      endMutation(controller);
      if (!controller.signal.aborted) setSavingDraft(false);
    }
  };

  const handleToggleFlag = async (item: MemoryItem, patch: { pinned?: boolean; locked?: boolean }) => {
    if (!canEditItem(item) || (!canManageLocked && patch.locked !== undefined)) return;
    const controller = beginMutation();
    if (!controller) return;
    setBusyId(item.memoryId);
    try {
      await store.upsertMemory({
        scope: item.scope ?? scope,
        memoryId: item.memoryId,
        category: item.category,
        ...(item.key ? { key: item.key } : {}),
        content: item.content,
        tags: item.tags,
        pinned: patch.pinned ?? item.pinned,
        ...(canManageLocked ? { locked: patch.locked ?? item.locked } : {}),
      }, controller.signal);
      if (!controller.signal.aborted) setRefresh(previous => previous + 1);
    } catch (err) {
      if (!controller.signal.aborted) onToast(memoryError(err, "更新失败", shared), "error");
    } finally {
      endMutation(controller);
      if (!controller.signal.aborted) setBusyId(null);
    }
  };

  const handleDelete = async (item: MemoryItem) => {
    if (!canEditItem(item) || mutationRef.current) return;
    if (confirmDeleteId !== item.memoryId) {
      setConfirmDeleteId(item.memoryId);
      return;
    }
    const controller = beginMutation();
    if (!controller) return;
    setBusyId(item.memoryId);
    try {
      await store.deleteMemory({ scope: item.scope ?? scope, memoryId: item.memoryId }, controller.signal);
      if (controller.signal.aborted) return;
      setConfirmDeleteId(null);
      onToast("已删除记忆", "success");
      setRefresh(previous => previous + 1);
    } catch (err) {
      if (!controller.signal.aborted) onToast(memoryError(err, "删除记忆失败", shared), "error");
    } finally {
      endMutation(controller);
      if (!controller.signal.aborted) setBusyId(null);
    }
  };

  const handleClearScope = async () => {
    if (!canManageLocked) return;
    const controller = beginMutation();
    if (!controller) return;
    setClearing(true);
    setClearError(null);
    try {
      const res = await store.clearMemories({ scope, includeLocked: clearIncludeLocked }, controller.signal);
      if (controller.signal.aborted) return;
      setClearSheetOpen(false);
      setClearIncludeLocked(false);
      onToast(`已清理 ${res.deletedCount} 条记忆`, "success");
      setRefresh(previous => previous + 1);
    } catch (err) {
      if (!controller.signal.aborted) setClearError(memoryError(err, "清空记忆失败", shared));
    } finally {
      endMutation(controller);
      if (!controller.signal.aborted) setClearing(false);
    }
  };

  return (
    <>
      <ManagementPage
        title={title ?? (group?.multiUser ? "群共享记忆" : shared ? "群聊记忆" : "记忆管理")}
        close={!shared}
        columns={false}
        onBack={onClose}
        trailing={canMutate ? <ActionButton label="新建" variant="primary" size="sm" disabled={mutating} onPress={openNewEditor} /> : undefined}
      >
        {group && !readable ? (
          <Card>
            <Hint accessibilityLiveRegion="polite">
              {group.error ?? (group.state === "connecting" ? "正在连接群聊…" : "连接群聊后可查看和管理记忆。")}
            </Hint>
            {group.state === "offline" ? <ActionButton label="重新连接" size="sm" onPress={group.reconnect} /> : null}
          </Card>
        ) : null}
        {subtitle ? <Hint>{subtitle}</Hint> : null}
        {shared || accountOnly ? null : <View style={styles.tabRow}>
          <Pressable
            accessibilityRole="tab"
            accessibilityState={{ selected: scope === "account" }}
            onPress={() => {
              setScope("account");
              setConfirmDeleteId(null);
            }}
            style={[
              styles.tabBtn,
              {
                backgroundColor: scope === "account" ? colors.bgPill : colors.bgElevated,
                borderColor: scope === "account" ? colors.borderStrong : colors.border,
              },
            ]}
          >
            <Text style={text(fonts.small, { color: colors.text, weight: scope === "account" ? "700" : "500" })}>
              我的记忆（L1）
            </Text>
            <Text style={text(fonts.micro, { color: colors.textSecondary })}>跨 Bot 共享偏好与画像</Text>
          </Pressable>
          <Pressable
            accessibilityRole="tab"
            accessibilityState={{ selected: scope === "bot" }}
            onPress={() => {
              setScope("bot");
              setConfirmDeleteId(null);
            }}
            style={[
              styles.tabBtn,
              {
                backgroundColor: scope === "bot" ? colors.bgPill : colors.bgElevated,
                borderColor: scope === "bot" ? colors.borderStrong : colors.border,
              },
            ]}
          >
            <Text style={text(fonts.small, { color: colors.text, weight: scope === "bot" ? "700" : "500" })}>
              本 Bot 记忆（L2）
            </Text>
            <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textSecondary })}>
              仅「{botName}」使用
            </Text>
          </Pressable>
        </View>}

        <SearchField
          label={shared ? "搜索群聊记忆…" : scope === "account" ? "搜索我的长期记忆…" : "搜索本 Bot 记忆…"}
          value={query}
          onChangeText={value => { setQuery(value.slice(0, BOT_MEMORY_MAX_QUERY)); setConfirmDeleteId(null); }}
        />

        {/* Category Filter Pills */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: metrics.space.xs }}>
          <Pill
            tone={categoryFilter === "all" ? "active" : "idle"}
            onPress={() => setCategoryFilter("all")}
            style={{ minHeight: 34, paddingVertical: 5, paddingHorizontal: 12 }}
          >
            <Text style={text(fonts.tiny, { color: colors.text, weight: categoryFilter === "all" ? "700" : "500" })}>
              全部
            </Text>
          </Pill>
          {BOT_MEMORY_CATEGORIES.map(cat => {
            const active = categoryFilter === cat;
            return (
              <Pill
                key={cat}
                tone={active ? "active" : "idle"}
                onPress={() => setCategoryFilter(cat)}
                style={{ minHeight: 34, paddingVertical: 5, paddingHorizontal: 12 }}
              >
                <Text style={text(fonts.tiny, { color: colors.text, weight: active ? "700" : "500" })}>
                  {formatBotMemoryCategory(cat)}
                </Text>
              </Pill>
            );
          })}
        </ScrollView>

        <View style={styles.summaryRow}>
          {readable && loadedKey === listKey ? <Text style={text(fonts.tiny, { color: colors.textSecondary, flex: 1 })}>
            {trimmed ? `检索命中 ${visibleItems.length} 条`
              : shared ? `共 ${total} 条记忆`
                : `已存 ${total} / ${limit} 条 · 置顶与锁定条目会优先常驻注入`}
          </Text> : null}
          {canMutate && canManageLocked && (shared || visibleItems.length > 0) ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: mutating }}
              disabled={mutating}
              onPress={() => {
                setClearIncludeLocked(false);
                setClearError(null);
                setClearSheetOpen(true);
              }}
              style={{ minHeight: 44, justifyContent: "center" }}
            >
              <Text style={text(fonts.tiny, { color: colors.danger, weight: "600" })}>{shared ? "清空群聊记忆" : "一键清空"}</Text>
            </Pressable>
          ) : null}
        </View>

        {error && readable ? (
          <Card>
            <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>{error}</Text>
            <ActionButton label="重试" size="sm" onPress={() => void loadMemories()} />
          </Card>
        ) : null}

        {readable && !error && (loading || loadedKey !== listKey) && visibleItems.length === 0 ? (
          <View style={{ paddingVertical: metrics.space.xxl, alignItems: "center" }}>
            <BusyIndicator color={colors.textSecondary} />
          </View>
        ) : visibleItems.length === 0 ? (readable && !error && loadedKey === listKey ? (
          <Card>
            <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>
              {trimmed ? "没有匹配的记忆" : shared ? "还没有群聊记忆" : scope === "account" ? "还没有账号级长期记忆" : "本 Bot 还没有工作记忆"}
            </Text>
            {trimmed ? null : <Hint>
              {shared ? "可在这里记录群成员共用的项目背景、规则和偏好。"
                : scope === "account" ? "你可以手动记录称呼、沟通偏好和长期背景，或在对话中让 Bot 记住；所有敏感密码/密钥都会被自动拦截。"
                  : "本 Bot 的项目背景、特定规则与工作记忆会保存在这里，不会泄露给其他账号。"}
            </Hint>}
            {canMutate ? <ActionButton label="新建一条记忆" variant="primary" size="sm" disabled={mutating} onPress={openNewEditor} /> : null}
          </Card>
        ) : null) : (
          <View style={{ gap: metrics.space.sm }}>
            {visibleItems.map(item => {
              const confirmingDelete = confirmDeleteId === item.memoryId;
              return (
                <Card key={item.memoryId} accent={item.pinned} style={{ padding: metrics.space.md, gap: metrics.space.sm }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.xs, flexWrap: "wrap" }}>
                    <Badge label={formatBotMemoryCategory(item.category)} tone="idle" />
                    {item.pinned ? <Badge label="常驻置顶" tone="online" /> : null}
                    {item.locked ? <Badge label="已锁定" tone="warn" /> : null}
                    <Badge label={SOURCE_LABELS[item.source]} tone="muted" />
                    <Text style={text(fonts.micro, { color: colors.textTertiary, marginLeft: "auto" })}>
                      {formatLocalDateTime(item.updatedAt)}
                    </Text>
                  </View>

                  <Text selectable style={text(fonts.body, { color: colors.text, lineHeight: Math.round(fonts.body * 1.48) })}>
                    {item.content}
                  </Text>

                  {item.key || item.tags.length > 0 ? (
                    <Text style={text(fonts.micro, { color: colors.textTertiary })}>
                      {[
                        item.key ? `槽位 ${item.key}` : "",
                        item.tags.length > 0 ? item.tags.map(t => `#${t}`).join(" ") : "",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </Text>
                  ) : null}

                  {canEditItem(item) ? (
                    <View style={styles.itemActions}>
                      <Pressable
                        accessibilityRole="button"
                        disabled={mutating}
                        onPress={() => void handleToggleFlag(item, { pinned: !item.pinned })}
                        hitSlop={6}
                      >
                        <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>
                          {item.pinned ? "取消置顶" : "置顶"}
                        </Text>
                      </Pressable>
                      {canManageLocked ? <Pressable
                        accessibilityRole="button"
                        disabled={mutating}
                        onPress={() => void handleToggleFlag(item, { locked: !item.locked })}
                        hitSlop={6}
                      >
                        <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>
                          {item.locked ? "解锁" : "锁定"}
                        </Text>
                      </Pressable> : null}
                      <Pressable
                        accessibilityRole="button"
                        disabled={mutating}
                        onPress={() => openEditEditor(item)}
                        hitSlop={6}
                      >
                        <Text style={text(fonts.tiny, { color: colors.text, weight: "600" })}>编辑</Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        disabled={mutating}
                        onPress={() => void handleDelete(item)}
                        hitSlop={6}
                      >
                        <Text style={text(fonts.tiny, { color: colors.danger, weight: "600" })}>
                          {confirmingDelete ? "确认删除" : "删除"}
                        </Text>
                      </Pressable>
                    </View>
                  ) : null}
                </Card>
              );
            })}
            {shared && readable && !trimmed && nextOffset !== null ? (
              <ActionButton label={loading ? "正在加载…" : "加载更多"} disabled={loading || mutating}
                onPress={() => void loadMemories(nextOffset)} />
            ) : null}
          </View>
        )}
      </ManagementPage>

      {/* Create / Edit Memory Sheet */}
      <CodexSheet
        visible={editorOpen}
        title={editingItem ? "编辑记忆" : shared ? "新建群聊记忆" : scope === "account" ? "新建我的记忆（L1）" : "新建本 Bot 记忆（L2）"}
        bottomInset={insets.bottom}
        avoidKeyboard
        onClose={() => {
          if (!savingDraft) setEditorOpen(false);
        }}
      >
        <ScrollView
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
          style={{ maxHeight: 460 }}
          contentContainerStyle={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md, paddingBottom: metrics.space.md }}
        >
          <View style={{ gap: 4 }}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
              <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>记忆内容</Text>
              <Text style={text(fonts.micro, { color: colors.textTertiary })}>
                {`${draftContent.length} / ${BOT_MEMORY_MAX_CONTENT}`}
              </Text>
            </View>
            <TextInput
              accessibilityLabel="记忆内容"
              value={draftContent}
              onChangeText={setDraftContent}
              multiline
              maxLength={BOT_MEMORY_MAX_CONTENT}
              placeholder="例如：请默认用简洁中文回复，先给结论再给细节"
              placeholderTextColor={colors.textTertiary}
              editable={canMutate && !savingDraft}
              style={text(fonts.body, {
                color: colors.text,
                backgroundColor: colors.bgElevated,
                borderRadius: metrics.radius.card,
                borderWidth: 1,
                borderColor: colors.border,
                minHeight: 100,
                padding: metrics.space.md,
                textAlignVertical: "top",
              })}
            />
          </View>

          <View style={{ gap: metrics.space.xs }}>
            <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>分类</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.xs }}>
              {BOT_MEMORY_CATEGORIES.map(cat => {
                const selected = draftCategory === cat;
                return (
                  <Pill
                    key={cat}
                    tone={selected ? "active" : "idle"}
                    onPress={canMutate && !savingDraft ? () => setDraftCategory(cat) : undefined}
                    style={{ minHeight: 34, paddingVertical: 5, paddingHorizontal: 10 }}
                  >
                    <Text style={text(fonts.tiny, { color: colors.text, weight: selected ? "700" : "500" })}>
                      {formatBotMemoryCategory(cat)}
                    </Text>
                  </Pill>
                );
              })}
            </View>
          </View>

          <View style={{ gap: 4 }}>
            <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>唯一键（可选，用于同名覆盖去重）</Text>
            <TextInput
              accessibilityLabel="记忆槽位键"
              value={draftKey}
              onChangeText={setDraftKey}
              maxLength={BOT_MEMORY_MAX_KEY}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="例如：reply_style 或 timezone"
              placeholderTextColor={colors.textTertiary}
              editable={canMutate && !savingDraft}
              style={text(fonts.small, {
                color: colors.text,
                backgroundColor: colors.bgElevated,
                borderRadius: metrics.radius.card,
                borderWidth: 1,
                borderColor: colors.border,
                paddingHorizontal: metrics.space.md,
                paddingVertical: metrics.space.sm,
              })}
            />
          </View>

          <View style={{ gap: 4 }}>
            <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>标签（可选，逗号分隔）</Text>
            <TextInput
              accessibilityLabel="记忆标签"
              value={draftTags}
              onChangeText={setDraftTags}
              placeholder="例如：写作, 偏好"
              placeholderTextColor={colors.textTertiary}
              editable={canMutate && !savingDraft}
              style={text(fonts.small, {
                color: colors.text,
                backgroundColor: colors.bgElevated,
                borderRadius: metrics.radius.card,
                borderWidth: 1,
                borderColor: colors.border,
                paddingHorizontal: metrics.space.md,
                paddingVertical: metrics.space.sm,
              })}
            />
          </View>

          <View style={styles.switchRow}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>置顶常驻</Text>
              <Text style={text(fonts.micro, { color: colors.textSecondary })}>
                {shared ? "群成员回复时优先参考这条记忆" : "优先常驻注入每轮系统提示词"}
              </Text>
            </View>
            <CodexSwitch accessibilityLabel="置顶常驻" value={draftPinned} disabled={!canMutate || savingDraft} onValueChange={setDraftPinned} />
          </View>

          {canManageLocked ? <View style={styles.switchRow}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>锁定保护</Text>
              <Text style={text(fonts.micro, { color: colors.textSecondary })}>{group?.multiUser ? "锁定后仅群主可修改或删除此条目。" : "禁止 AI 在对话中自动修改或删除此条目"}</Text>
            </View>
            <CodexSwitch accessibilityLabel="锁定保护" value={draftLocked} disabled={!canMutate || savingDraft} onValueChange={setDraftLocked} />
          </View> : null}

          {draftError ? (
            <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>
              {draftError}
            </Text>
          ) : null}

          <ActionButton
            label={savingDraft ? "正在保存…" : "保存记忆"}
            variant="primary"
            disabled={!canMutate || savingDraft || !draftContent.trim()}
            onPress={() => void handleSaveDraft()}
          />
        </ScrollView>
      </CodexSheet>

      {/* Clear Scope Confirmation Sheet */}
      <CodexSheet
        visible={clearSheetOpen}
        title={shared ? "清空群聊记忆" : scope === "account" ? "清空我的记忆（L1）" : "清空本 Bot 记忆（L2）"}
        bottomInset={insets.bottom}
        onClose={() => {
          if (!clearing) setClearSheetOpen(false);
        }}
      >
        <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
          <Hint>
            {shared ? (botName ? `将永久清除「${botName}」的共享记忆。` : "将永久清除此群聊的共享记忆。")
              : accountOnly ? "将清除此节点保存的当前账号 L1 长期记忆，其他节点的账号记忆不受影响。操作不可恢复。"
                : scope === "account" ? "将清除当前账号下所有跨 Bot 共享的 L1 长期记忆。操作不可恢复。"
                : `将清除「${botName}」的所有 L2 工作记忆，不影响 L1 账号记忆。操作不可恢复。`}
          </Hint>
          <View style={styles.switchRow}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>同时清除已锁定条目</Text>
              <Text style={text(fonts.micro, { color: colors.textSecondary })}>默认关闭以保留手动锁定的重要记忆</Text>
            </View>
            <CodexSwitch
              accessibilityLabel="同时清除已锁定条目"
              value={clearIncludeLocked}
              disabled={!canMutate || clearing}
              onValueChange={setClearIncludeLocked}
            />
          </View>
          {clearError ? <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>{clearError}</Text> : null}
          <ActionButton
            label={clearing ? "正在清空…" : "确认清空"}
            variant="danger"
            disabled={!canMutate || clearing}
            onPress={() => void handleClearScope()}
          />
          <ActionButton label="取消" disabled={clearing} onPress={() => setClearSheetOpen(false)} />
        </View>
      </CodexSheet>
    </>
  );
}

const styles = StyleSheet.create({
  tabRow: {
    flexDirection: "row",
    gap: metrics.space.sm,
  },
  tabBtn: {
    flex: 1,
    padding: metrics.space.md,
    borderRadius: metrics.radius.card,
    borderWidth: 1,
    gap: 2,
  },
  summaryRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: metrics.space.sm,
  },
  itemActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.md,
    paddingTop: 4,
    flexWrap: "wrap",
  },
  switchRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.md,
  },
});
