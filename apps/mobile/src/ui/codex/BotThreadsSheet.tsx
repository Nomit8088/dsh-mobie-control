import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { BusyIndicator } from "./Motion.tsx";
import { BOT_THREAD_MAX_TITLE, isBotCoordTopicId, type BotThreadSummary, type BotThreadUpdateArgs } from "@dsh-mobile/protocol";
import { formatLocalDateTime } from "./bot-ui-helpers.ts";
import { ActionButton, Badge, Card, Hint, text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export interface BotThreadsSheetProps {
  readonly visible: boolean;
  readonly bottomInset: number;
  readonly threads: readonly BotThreadSummary[];
  readonly activeThreadId: string | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly canMutate: boolean;
  readonly onClose: () => void;
  readonly onRefresh: (includeArchived: boolean) => void;
  readonly onSelect: (threadId: string) => Promise<void>;
  readonly onOpenTopic?: (threadId: string) => void;
  readonly onCreate: (title?: string) => Promise<void>;
  readonly onUpdate: (args: BotThreadUpdateArgs) => Promise<void>;
  readonly onClear: (threadId: string) => Promise<void>;
  readonly onDelete: (threadId: string) => Promise<void>;
  readonly onToast: (message: string, tone?: "info" | "success" | "warn" | "error") => void;
}

/**
 * Multi-thread switcher & context reset sheet (`/bot/v1/threads`), opened from the composer topic capsule.
 * Lets users create (one tap, auto-titled by the node, or named)/rename/pin/archive/delete topics and clear current thread L3 context
 * while preserving L1/L2 long-term memories.
 */
export function BotThreadsSheet({
  visible,
  bottomInset,
  threads: summaries,
  activeThreadId,
  loading,
  error,
  canMutate,
  onClose,
  onRefresh,
  onSelect,
  onOpenTopic,
  onCreate,
  onUpdate,
  onClear,
  onDelete,
  onToast,
}: BotThreadsSheetProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [confirmClearId, setConfirmClearId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (isBotCoordTopicId(confirmDeleteId) && (!onOpenTopic || !summaries.some(t => t.threadId === confirmDeleteId))) {
      setConfirmDeleteId(null);
    }
  }, [confirmDeleteId, onOpenTopic, summaries]);

  const resetLocalState = () => {
    setCreating(false);
    setNewTitle("");
    setRenamingId(null);
    setRenameDraft("");
    setConfirmClearId(null);
    setConfirmDeleteId(null);
    setActionError(null);
  };

  const handleClose = () => {
    resetLocalState();
    setShowArchived(false);
    onClose();
  };

  const runAction = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "操作失败，请重试";
      setActionError(msg);
      onToast(msg, "error");
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = (title: string | undefined) =>
    void runAction(async () => {
      await onCreate(title);
      setCreating(false);
      setNewTitle("");
      onToast("已创建新话题", "success");
      handleClose();
    });

  const handleRenameSubmit = (threadId: string) => {
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      setActionError("请输入话题名称");
      return;
    }
    void runAction(async () => {
      await onUpdate({ threadId, title: trimmed });
      setRenamingId(null);
      setRenameDraft("");
      onToast("已重命名话题", "success");
    });
  };

  const threads = onOpenTopic ? summaries : summaries.filter(t => !isBotCoordTopicId(t.threadId));
  const currentThread = threads.find(t => t.threadId === activeThreadId && !isBotCoordTopicId(t.threadId)) ?? threads.find(t => t.isMain) ?? null;

  return (
    <CodexSheet
      visible={visible}
      title="话题与上下文"
      bottomInset={bottomInset}
      avoidKeyboard
      onClose={handleClose}
    >
      <View style={styles.container}>
        {/* Primary quick actions: New Topic & Clear Current Context */}
        <View style={styles.topActions}>
          {/* One tap: the node names the thread from its first message. */}
          <ActionButton
            label="新话题"
            variant="brand"
            size="sm"
            disabled={!canMutate || busy}
            onPress={() => {
              setConfirmClearId(null);
              setConfirmDeleteId(null);
              handleCreate(undefined);
            }}
            style={{ flex: 1 }}
          />
          {currentThread ? (
            <ActionButton
              label={confirmClearId === currentThread.threadId ? "确认清空上下文" : "清空当前上下文"}
              variant={confirmClearId === currentThread.threadId ? "danger" : "secondary"}
              size="sm"
              disabled={!canMutate || busy}
              onPress={() => {
                setActionError(null);
                setConfirmDeleteId(null);
                if (confirmClearId !== currentThread.threadId) {
                  setConfirmClearId(currentThread.threadId);
                  return;
                }
                void runAction(async () => {
                  await onClear(currentThread.threadId);
                  setConfirmClearId(null);
                  onToast("已清空当前话题上下文（L1/L2 记忆已保留）", "success");
                });
              }}
              style={{ flex: 1 }}
            />
          ) : null}
        </View>

        {canMutate && !creating ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="命名并新建话题"
            disabled={busy}
            onPress={() => {
              setActionError(null);
              setConfirmClearId(null);
              setConfirmDeleteId(null);
              setCreating(true);
            }}
            hitSlop={6}
            style={{ alignSelf: "center", minHeight: 32, justifyContent: "center" }}
          >
            <Text style={text(fonts.small, { color: colors.textSecondary })}>命名后新建…</Text>
          </Pressable>
        ) : null}

        {confirmClearId ? (
          <Hint>
            再次点击「确认清空上下文」将重置该话题的近期对话历史与阶段摘要，但你的账号记忆（L1）和本 Bot 记忆（L2）不会受影响。
          </Hint>
        ) : null}

        {creating ? (
          <Card style={{ gap: metrics.space.sm }}>
            <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>新建话题</Text>
            <TextInput
              accessibilityLabel="话题标题"
              placeholder="输入话题名称（留空则按首条消息自动命名）"
              placeholderTextColor={colors.textTertiary}
              value={newTitle}
              onChangeText={setNewTitle}
              maxLength={BOT_THREAD_MAX_TITLE}
              editable={!busy}
              returnKeyType="done"
              onSubmitEditing={() => handleCreate(newTitle.trim() || undefined)}
              style={text(fonts.body, {
                color: colors.text,
                backgroundColor: colors.bg,
                borderRadius: metrics.radius.card,
                borderWidth: 1,
                borderColor: colors.border,
                paddingHorizontal: metrics.space.md,
                paddingVertical: metrics.space.sm,
              })}
            />
            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: metrics.space.sm }}>
              <ActionButton label="取消" size="sm" disabled={busy} onPress={() => setCreating(false)} />
              <ActionButton label={busy ? "创建中…" : "创建并切换"} variant="brand" size="sm" disabled={busy} onPress={() => handleCreate(newTitle.trim() || undefined)} />
            </View>
          </Card>
        ) : null}

        {actionError || error ? (
          <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>
            {actionError || error}
          </Text>
        ) : null}

        <View style={styles.listToolbar}>
          <Text style={text(fonts.tiny, { color: colors.textSecondary })}>
            {threads.length ? "话题列表" : "共 0 个话题"}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                const next = !showArchived;
                setShowArchived(next);
                onRefresh(next);
              }}
              hitSlop={6}
            >
              <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>
                {showArchived ? "隐藏归档" : "显示已归档"}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={loading}
              onPress={() => onRefresh(showArchived)}
              hitSlop={6}
            >
              <Text style={text(fonts.tiny, { color: colors.text, weight: "600" })}>刷新</Text>
            </Pressable>
          </View>
        </View>

        {loading && threads.length === 0 ? (
          <View style={{ paddingVertical: metrics.space.xl, alignItems: "center" }}>
            <BusyIndicator color={colors.textSecondary} />
          </View>
        ) : (
          <ScrollView
            nestedScrollEnabled
            style={{ maxHeight: 360 }}
            contentContainerStyle={{ paddingBottom: metrics.space.sm }}
          >
            {threads.map(thread => {
              const task = isBotCoordTopicId(thread.threadId);
              const isActive = thread.threadId === activeThreadId;
              const isRenaming = renamingId === thread.threadId;
              const isConfirmDelete = confirmDeleteId === thread.threadId;
              const summary = !task && (thread.summary || (thread.lastMessageAt ? `最近 ${formatLocalDateTime(thread.lastMessageAt)}`
                : thread.messageCount === 0 ? "暂无消息" : ""));
              return (
                <View
                  key={thread.threadId}
                  style={{ paddingTop: 12, paddingBottom: 6, gap: 2, borderBottomWidth: 1, borderBottomColor: colors.hairline }}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${task ? "查看任务话题" : "切换到话题"} ${thread.title}`}
                    accessibilityHint={task ? thread.archived ? "只读查看已归档的进度" : "只读查看进度" : undefined}
                    disabled={busy || isRenaming}
                    onPress={() => {
                      if (task) {
                        handleClose();
                        onOpenTopic?.(thread.threadId);
                        return;
                      }
                      void runAction(async () => {
                        await onSelect(thread.threadId);
                        handleClose();
                      });
                    }}
                    style={{ gap: 4, minHeight: 44 }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.xs, flexWrap: "wrap" }}>
                      <Text
                        numberOfLines={1}
                        style={text(fonts.body, { color: colors.text, weight: isActive ? "700" : "600", flexShrink: 1 })}
                      >
                        {thread.title}
                      </Text>
                      {isActive ? <Badge label="当前" tone="online" /> : null}
                      {thread.isMain ? <Badge label="主话题" tone="online" /> : null}
                      {thread.pinned ? <Badge label="置顶" tone="warn" /> : null}
                      {thread.archived ? <Badge label="已归档" tone="muted" /> : null}
                    </View>
                    <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textSecondary })}>
                      {task ? "任务话题 · 只读" : `${thread.messageCount} 条记录${summary ? ` · ${summary}` : ""}`}
                    </Text>
                    {task && thread.summary ? (
                      <Text numberOfLines={2} style={text(fonts.tiny, { color: colors.textSecondary })}>
                        {thread.summary}
                      </Text>
                    ) : null}
                  </Pressable>

                  {isRenaming ? (
                    <View style={{ gap: metrics.space.xs }}>
                      <TextInput
                        accessibilityLabel="重命名话题"
                        value={renameDraft}
                        onChangeText={setRenameDraft}
                        maxLength={BOT_THREAD_MAX_TITLE}
                        editable={!busy}
                        returnKeyType="done"
                        onSubmitEditing={() => handleRenameSubmit(thread.threadId)}
                        style={text(fonts.small, {
                          color: colors.text,
                          backgroundColor: colors.bg,
                          borderRadius: metrics.radius.card,
                          borderWidth: 1,
                          borderColor: colors.border,
                          paddingHorizontal: metrics.space.sm,
                          paddingVertical: 6,
                        })}
                      />
                      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: metrics.space.xs }}>
                        <ActionButton label="取消" size="sm" disabled={busy} onPress={() => setRenamingId(null)} />
                        <ActionButton
                          label="保存"
                          variant="brand"
                          size="sm"
                          disabled={busy}
                          onPress={() => handleRenameSubmit(thread.threadId)}
                        />
                      </View>
                    </View>
                  ) : canMutate ? (
                    <View style={styles.threadActionRow}>
                      {!task ? <Pressable
                        accessibilityRole="button"
                        disabled={busy}
                        onPress={() => {
                          setConfirmDeleteId(null);
                          setRenamingId(thread.threadId);
                          setRenameDraft(thread.title);
                        }}
                        hitSlop={6}
                      >
                        <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>重命名</Text>
                      </Pressable> : null}
                      {task && thread.archived ? null : <Pressable
                        accessibilityRole="button"
                        style={task ? styles.topicAction : undefined}
                        disabled={busy}
                        onPress={() =>
                          void runAction(async () => {
                            setConfirmDeleteId(null);
                            await onUpdate({ threadId: thread.threadId, pinned: !thread.pinned });
                          })
                        }
                        hitSlop={6}
                      >
                        <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>
                          {thread.pinned ? "取消置顶" : "置顶"}
                        </Text>
                      </Pressable>}
                      {!thread.isMain && (task ? thread.archived : !isActive) ? (
                        <Pressable
                          accessibilityRole="button"
                          style={task ? styles.topicAction : undefined}
                          disabled={busy}
                          onPress={() =>
                            void runAction(async () => {
                              setConfirmDeleteId(null);
                              await onUpdate({ threadId: thread.threadId, archived: !thread.archived });
                            })
                          }
                          hitSlop={6}
                        >
                          <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>
                            {task ? "继续跟进" : thread.archived ? "取消归档" : "归档"}
                          </Text>
                        </Pressable>
                      ) : null}
                      {!thread.isMain && (task || !isActive) ? (
                        <Pressable
                          accessibilityRole="button"
                          style={task ? styles.topicAction : undefined}
                          disabled={busy}
                          onPress={() => {
                            setConfirmClearId(null);
                            if (!isConfirmDelete) {
                              setConfirmDeleteId(thread.threadId);
                              return;
                            }
                            void runAction(async () => {
                              setConfirmDeleteId(null);
                              await onDelete(thread.threadId);
                              onToast("已删除话题", "success");
                            });
                          }}
                          hitSlop={6}
                        >
                          <Text style={text(fonts.tiny, { color: colors.danger, weight: "600" })}>
                            {isConfirmDelete ? "确认删除" : "删除"}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                  ) : null}
                  {task && isConfirmDelete ? <Hint>删除后无法恢复此入口。发起话题的记录和待办会保留，删除不会停止电脑上的任务。</Hint> : null}
                </View>
              );
            })}
          </ScrollView>
        )}
      </View>
    </CodexSheet>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: metrics.space.lg,
    gap: metrics.space.sm,
  },
  topActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
  },
  listToolbar: {
    flexDirection: "row",
    flexWrap: "wrap",
    minHeight: 32,
    alignItems: "center",
    justifyContent: "space-between",
  },
  topicAction: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  threadActionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.md,
    paddingTop: 2,
    flexWrap: "wrap",
  },
});
