import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import {
  BOT_MEMORY_CATEGORIES,
  BOT_MEMORY_MAX_CONTENT,
  BOT_MEMORY_MAX_KEY,
  type BotMemoryCategory,
  type BotMemoryItem,
  type BotMemoryScope,
} from "@dsh-mobile/protocol";
import type { BotStore } from "../store/bot-store.ts";
import { formatBotMemoryCategory, formatLocalDateTime } from "../ui/codex/bot-ui-helpers.ts";
import { CodexSwitch } from "../ui/codex/Controls.tsx";
import { ManagementPage } from "../ui/codex/ManagementPage.tsx";
import { ActionButton, Badge, Card, Hint, Pill, text } from "../ui/codex/Primitives.tsx";
import { SearchField } from "../ui/codex/SearchField.tsx";
import { CodexSheet } from "../ui/codex/Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { useScreenInsets } from "../ui/hooks/useScreenInsets.ts";

const SOURCE_LABELS: Readonly<Record<BotMemoryItem["source"], string>> = {
  explicit: "手动",
  tool: "对话记录",
  auto: "自动提炼",
};

export interface BotMemoryScreenProps {
  readonly visible: boolean;
  readonly store: BotStore;
  readonly botName: string;
  readonly initialScope?: BotMemoryScope;
  readonly maxPerScope?: number;
  readonly canMutate: boolean;
  readonly onClose: () => void;
  readonly onToast: (message: string, tone?: "info" | "success" | "warn" | "error") => void;
}

/**
 * Full-screen transparent memory manager for L1 (account-wide) & L2 (per-Bot) memories.
 * Supports listing, FTS5/short-word search, category filters, create/edit, pin/lock toggles,
 * single-item deletion, and one-tap scope clear (preserving locked entries by default).
 */
export function BotMemoryScreen({
  visible,
  store,
  botName,
  initialScope = "account",
  maxPerScope = 500,
  canMutate,
  onClose,
  onToast,
}: BotMemoryScreenProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();

  const [scope, setScope] = useState<BotMemoryScope>(initialScope);
  const [categoryFilter, setCategoryFilter] = useState<BotMemoryCategory | "all">("all");
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<readonly BotMemoryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [limit, setLimit] = useState(maxPerScope);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Create / edit sheet state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<BotMemoryItem | null>(null);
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

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (visible) {
      setScope(initialScope);
      setCategoryFilter("all");
      setQuery("");
      setConfirmDeleteId(null);
      setError(null);
    }
  }, [initialScope, visible]);

  const loadMemories = useCallback(
    async (nextScope: BotMemoryScope, nextQuery: string, nextCategory: BotMemoryCategory | "all") => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setLoading(true);
      setError(null);
      try {
        const trimmed = nextQuery.trim();
        if (trimmed) {
          const res = await store.searchMemories(
            {
              scope: nextScope,
              query: trimmed,
              ...(nextCategory !== "all" ? { category: nextCategory } : {}),
              limit: 50,
            },
            controller.signal,
          );
          if (controller.signal.aborted) return;
          setItems(res.items);
        } else {
          const res = await store.listMemories(
            {
              scope: nextScope,
              ...(nextCategory !== "all" ? { category: nextCategory } : {}),
              limit: 200,
            },
            controller.signal,
          );
          if (controller.signal.aborted) return;
          setItems(res.items);
          setTotal(res.total);
          setLimit(res.limit);
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : "读取记忆失败，请重试");
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [store],
  );

  useEffect(() => {
    if (!visible) return;
    const timer = setTimeout(() => {
      void loadMemories(scope, query, categoryFilter);
    }, query.trim() ? 220 : 0);
    return () => {
      clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, [categoryFilter, loadMemories, query, scope, visible]);

  const openNewEditor = () => {
    setEditingItem(null);
    setDraftContent("");
    setDraftCategory(scope === "account" ? "profile" : "project");
    setDraftKey("");
    setDraftTags("");
    setDraftPinned(false);
    setDraftLocked(false);
    setDraftError(null);
    setEditorOpen(true);
  };

  const openEditEditor = (item: BotMemoryItem) => {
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
    if (savingDraft) return;
    const content = draftContent.trim();
    if (!content) {
      setDraftError("请输入记忆内容");
      return;
    }
    const keyTrimmed = draftKey.trim().toLowerCase();
    const tags = draftTags
      .split(/[,，、\s]+/)
      .map(s => s.trim())
      .filter(Boolean)
      .slice(0, 8);
    const uniqueTags = Array.from(new Set(tags));

    setSavingDraft(true);
    setDraftError(null);
    try {
      await store.upsertMemory({
        scope,
        ...(editingItem ? { memoryId: editingItem.memoryId } : {}),
        category: draftCategory,
        ...(keyTrimmed ? { key: keyTrimmed } : editingItem?.key ? { key: null } : {}),
        content,
        tags: uniqueTags,
        pinned: draftPinned,
        locked: draftLocked,
      });
      setEditorOpen(false);
      onToast(editingItem ? "已更新记忆" : "已新增记忆", "success");
      await loadMemories(scope, query, categoryFilter);
    } catch (err) {
      setDraftError(err instanceof Error ? err.message : "保存记忆失败，请检查内容后重试");
    } finally {
      setSavingDraft(false);
    }
  };

  const handleToggleFlag = async (item: BotMemoryItem, patch: { pinned?: boolean; locked?: boolean }) => {
    if (!canMutate || busyId !== null) return;
    setBusyId(item.memoryId);
    try {
      await store.upsertMemory({
        scope: item.scope,
        memoryId: item.memoryId,
        category: item.category,
        ...(item.key ? { key: item.key } : {}),
        content: item.content,
        tags: item.tags,
        pinned: patch.pinned ?? item.pinned,
        locked: patch.locked ?? item.locked,
      });
      await loadMemories(scope, query, categoryFilter);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "更新失败", "error");
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (item: BotMemoryItem) => {
    if (!canMutate || busyId !== null) return;
    if (confirmDeleteId !== item.memoryId) {
      setConfirmDeleteId(item.memoryId);
      return;
    }
    setBusyId(item.memoryId);
    try {
      await store.deleteMemory({ scope: item.scope, memoryId: item.memoryId });
      setConfirmDeleteId(null);
      onToast("已删除记忆", "success");
      await loadMemories(scope, query, categoryFilter);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "删除记忆失败", "error");
    } finally {
      setBusyId(null);
    }
  };

  const handleClearScope = async () => {
    if (!canMutate || clearing) return;
    setClearing(true);
    try {
      const res = await store.clearMemories({ scope, includeLocked: clearIncludeLocked });
      setClearSheetOpen(false);
      setClearIncludeLocked(false);
      onToast(`已清理 ${res.deletedCount} 条记忆`, "success");
      await loadMemories(scope, query, categoryFilter);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "清空记忆失败", "error");
    } finally {
      setClearing(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <ManagementPage
        title="记忆管理"
        close
        columns={false}
        onBack={onClose}
        trailing={
          canMutate ? (
            <ActionButton label="新建" variant="primary" size="sm" onPress={openNewEditor} />
          ) : undefined
        }
      >
        {/* Segmented L1 / L2 Scope Tabs */}
        <View style={styles.tabRow}>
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
        </View>

        <SearchField
          label={scope === "account" ? "搜索我的长期记忆…" : "搜索本 Bot 记忆…"}
          value={query}
          onChangeText={setQuery}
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

        {/* Quota bar & Clear button */}
        <View style={styles.summaryRow}>
          <Text style={text(fonts.tiny, { color: colors.textSecondary })}>
            {query.trim()
              ? `检索命中 ${items.length} 条`
              : `已存 ${total} / ${limit} 条 · 置顶与锁定条目会优先常驻注入`}
          </Text>
          {canMutate && items.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setClearIncludeLocked(false);
                setClearSheetOpen(true);
              }}
              hitSlop={6}
            >
              <Text style={text(fonts.tiny, { color: colors.danger, weight: "600" })}>一键清空</Text>
            </Pressable>
          ) : null}
        </View>

        {error ? (
          <Card>
            <Text style={text(fonts.small, { color: colors.danger })}>{error}</Text>
            <ActionButton label="重试" size="sm" onPress={() => void loadMemories(scope, query, categoryFilter)} />
          </Card>
        ) : null}

        {loading && items.length === 0 ? (
          <View style={{ paddingVertical: metrics.space.xxl, alignItems: "center" }}>
            <ActivityIndicator color={colors.textSecondary} />
          </View>
        ) : items.length === 0 ? (
          <Card>
            <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>
              {query.trim() ? "没有匹配的记忆" : scope === "account" ? "还没有账号级长期记忆" : "本 Bot 还没有工作记忆"}
            </Text>
            <Hint>
              {scope === "account"
                ? "你可以手动记录称呼、沟通偏好和长期背景，或在对话中让 Bot 记住；所有敏感密码/密钥都会被自动拦截。"
                : "本 Bot 的项目背景、特定规则与工作记忆会保存在这里，不会泄露给其他账号。"}
            </Hint>
            {canMutate ? <ActionButton label="新建一条记忆" variant="primary" size="sm" onPress={openNewEditor} /> : null}
          </Card>
        ) : (
          <View style={{ gap: metrics.space.sm }}>
            {items.map(item => {
              const itemBusy = busyId === item.memoryId;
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

                  {canMutate ? (
                    <View style={styles.itemActions}>
                      <Pressable
                        accessibilityRole="button"
                        disabled={itemBusy}
                        onPress={() => void handleToggleFlag(item, { pinned: !item.pinned })}
                        hitSlop={6}
                      >
                        <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>
                          {item.pinned ? "取消置顶" : "置顶"}
                        </Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        disabled={itemBusy}
                        onPress={() => void handleToggleFlag(item, { locked: !item.locked })}
                        hitSlop={6}
                      >
                        <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>
                          {item.locked ? "解锁" : "锁定"}
                        </Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        disabled={itemBusy}
                        onPress={() => openEditEditor(item)}
                        hitSlop={6}
                      >
                        <Text style={text(fonts.tiny, { color: colors.text, weight: "600" })}>编辑</Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        disabled={itemBusy}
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
          </View>
        )}
      </ManagementPage>

      {/* Create / Edit Memory Sheet */}
      <CodexSheet
        visible={editorOpen}
        title={editingItem ? "编辑记忆" : scope === "account" ? "新建我的记忆（L1）" : "新建本 Bot 记忆（L2）"}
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
              editable={!savingDraft}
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
                    onPress={() => setDraftCategory(cat)}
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
              editable={!savingDraft}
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
              editable={!savingDraft}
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
              <Text style={text(fonts.micro, { color: colors.textSecondary })}>优先常驻注入每轮系统提示词</Text>
            </View>
            <CodexSwitch accessibilityLabel="置顶常驻" value={draftPinned} disabled={savingDraft} onValueChange={setDraftPinned} />
          </View>

          <View style={styles.switchRow}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>锁定保护</Text>
              <Text style={text(fonts.micro, { color: colors.textSecondary })}>禁止 AI 在对话中自动修改或删除此条目</Text>
            </View>
            <CodexSwitch accessibilityLabel="锁定保护" value={draftLocked} disabled={savingDraft} onValueChange={setDraftLocked} />
          </View>

          {draftError ? (
            <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>
              {draftError}
            </Text>
          ) : null}

          <ActionButton
            label={savingDraft ? "正在保存…" : "保存记忆"}
            variant="primary"
            disabled={savingDraft || !draftContent.trim()}
            onPress={() => void handleSaveDraft()}
          />
        </ScrollView>
      </CodexSheet>

      {/* Clear Scope Confirmation Sheet */}
      <CodexSheet
        visible={clearSheetOpen}
        title={scope === "account" ? "清空我的记忆（L1）" : "清空本 Bot 记忆（L2）"}
        bottomInset={insets.bottom}
        onClose={() => {
          if (!clearing) setClearSheetOpen(false);
        }}
      >
        <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
          <Hint>
            {scope === "account"
              ? "将清除当前账号下所有跨 Bot 共享的 L1 长期记忆。操作不可恢复。"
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
              disabled={clearing}
              onValueChange={setClearIncludeLocked}
            />
          </View>
          <ActionButton
            label={clearing ? "正在清空…" : "确认清空"}
            variant="danger"
            disabled={clearing}
            onPress={() => void handleClearScope()}
          />
          <ActionButton label="取消" disabled={clearing} onPress={() => setClearSheetOpen(false)} />
        </View>
      </CodexSheet>
    </Modal>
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
