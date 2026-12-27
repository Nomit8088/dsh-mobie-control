import { useEffect, useRef, useState } from "react";
import { Keyboard, Pressable, Text, TextInput, View } from "react-native";
import { BusyIndicator } from "./Motion.tsx";
import type { ScheduleCatalogEntry, ScheduleHistoryValue, ScheduleTimingChange } from "@dsh-mobile/protocol";

import { ActionButton, Badge, Card, text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import {
  SCHEDULE_STATUS_LABELS,
  buildScheduleUpdatePatch,
  canEditScheduleTiming,
  createScheduleEditDraft,
  formatScheduleRule,
  scheduleFailureLabel,
  type ScheduleEditDraft,
} from "./schedule-format.ts";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export interface ScheduleDetailSheetProps {
  visible: boolean;
  entry: ScheduleCatalogEntry | undefined;
  sessionTitle?: string | undefined;
  computerTitle?: string | undefined;
  canUpdate: boolean;
  canHistory: boolean;
  canPause: boolean;
  canResume: boolean;
  canRun: boolean;
  canDelete: boolean;
  canOpenSession?: boolean | undefined;
  busy: boolean;
  bottomInset: number;
  onClose: () => void;
  onBack: () => void;
  onRefresh: (entry: ScheduleCatalogEntry) => Promise<ScheduleCatalogEntry>;
  onUpdate: (
    entry: ScheduleCatalogEntry,
    patch: { title?: string; prompt?: string; change?: ScheduleTimingChange },
  ) => Promise<ScheduleCatalogEntry>;
  onLoadHistory: (
    entry: ScheduleCatalogEntry,
    options?: { limit?: number; before?: string },
  ) => Promise<ScheduleHistoryValue>;
  onPause: (entry: ScheduleCatalogEntry) => Promise<void>;
  onResume: (entry: ScheduleCatalogEntry) => Promise<void>;
  onRun: (entry: ScheduleCatalogEntry) => Promise<"accepted" | "unknown">;
  onDelete: (entry: ScheduleCatalogEntry) => Promise<void>;
  onOpenSession?: ((sessionId: string) => void) | undefined;
}

const dateFormatter = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

function formatInstant(value: string): string {
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? dateFormatter.format(parsed) : value;
}

export function ScheduleDetailSheet(props: ScheduleDetailSheetProps) {
  return props.visible && props.entry ? <ScheduleDetailContent {...props} entry={props.entry} /> : null;
}

function ScheduleDetailContent({
  visible,
  entry,
  sessionTitle,
  computerTitle,
  canUpdate,
  canHistory,
  canPause,
  canResume,
  canRun,
  canDelete,
  canOpenSession = false,
  busy,
  bottomInset,
  onClose,
  onBack,
  onRefresh,
  onUpdate,
  onLoadHistory,
  onPause,
  onResume,
  onRun,
  onDelete,
  onOpenSession,
}: Omit<ScheduleDetailSheetProps, "entry"> & { entry: ScheduleCatalogEntry }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const mounted = useRef(true);
  const currentKey = useRef(`${entry.sessionId}:${entry.id}`);
  const [tab, setTab] = useState<"detail" | "history">("detail");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<ScheduleEditDraft>(() => createScheduleEditDraft(entry));
  const [dirty, setDirty] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [errorNotice, setErrorNotice] = useState("");
  const [history, setHistory] = useState<ScheduleHistoryValue | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const key = `${entry.sessionId}:${entry.id}`;
    if (currentKey.current !== key) {
      currentKey.current = key;
      setTab("detail");
      setEditing(false);
      setDirty(false);
      setConfirmDelete(false);
      setNotice("");
      setErrorNotice("");
      setHistory(null);
      setHistoryError("");
      setDraft(createScheduleEditDraft(entry));
      return;
    }
    if (!dirty && !editing) {
      setDraft(createScheduleEditDraft(entry));
    }
  }, [entry, dirty, editing]);

  const scheduleKey = `${entry.sessionId}:${entry.id}`;
  const runHistoryLoad = async (append: boolean) => {
    if (!canHistory || historyLoading) return;
    if (append && !history?.nextBefore) return;
    const requestedKey = scheduleKey;
    setHistoryLoading(true);
    setHistoryError("");
    try {
      const page = await onLoadHistory(entry, {
        limit: 20,
        ...(append && history?.nextBefore ? { before: history.nextBefore } : {}),
      });
      if (!mounted.current || currentKey.current !== requestedKey) return;
      setHistory((previous) => append && previous ? {
        ...page,
        records: [...previous.records, ...page.records],
      } : page);
    } catch (error) {
      if (!mounted.current || currentKey.current !== requestedKey) return;
      setHistoryError(scheduleFailureLabel(error, "未能读取投递历史"));
    } finally {
      if (mounted.current && currentKey.current === requestedKey) setHistoryLoading(false);
    }
  };

  useEffect(() => {
    if (tab === "history" && canHistory && history === null && !historyLoading && !historyError) {
      void runHistoryLoad(false);
    }
  }, [tab, canHistory, entry.id, entry.sessionId]);

  const working = busy || saving;
  const muted = text(fonts.small, { color: colors.textSecondary, lineHeight: Math.round(fonts.small * 1.45) });
  const inputStyle = [text(fonts.body, { color: colors.text }), {
    minHeight: 44,
    paddingHorizontal: metrics.space.md,
    paddingVertical: metrics.space.sm,
    borderRadius: metrics.radius.chip,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.bgRow,
  }];

  const updateDraft = (patch: Partial<ScheduleEditDraft>) => {
    setDirty(true);
    setErrorNotice("");
    setDraft((previous) => ({ ...previous, ...patch }));
  };

  const executeAction = async (work: () => Promise<string | void>, fallback: string) => {
    if (working) return;
    const requestedKey = scheduleKey;
    setSaving(true);
    setNotice("");
    setErrorNotice("");
    try {
      const message = await work();
      if (!mounted.current || currentKey.current !== requestedKey) return;
      if (message) setNotice(message);
    } catch (error) {
      if (!mounted.current || currentKey.current !== requestedKey) return;
      setErrorNotice(scheduleFailureLabel(error, fallback));
      if (typeof error === "object" && error !== null && "code" in error && error.code === "schedule/conflict") {
        void onRefresh(entry).catch(() => undefined);
      }
    } finally {
      if (mounted.current && currentKey.current === requestedKey) setSaving(false);
    }
  };

  const saveEdit = () => {
    const built = buildScheduleUpdatePatch(entry, draft);
    if (!built.ok) {
      setErrorNotice(built.error);
      return;
    }
    Keyboard.dismiss();
    void executeAction(async () => {
      const updated = await onUpdate(entry, built.patch);
      if (!mounted.current || currentKey.current !== scheduleKey) return;
      setDraft(createScheduleEditDraft(updated));
      setDirty(false);
      setEditing(false);
      return "计划已更新";
    }, "未能保存计划修改");
  };

  const statusTone = entry.status === "active" ? "running" : entry.status === "paused" ? "warn" : "muted";
  const subtitle = [computerTitle, sessionTitle || entry.sessionId].filter(Boolean).join(" · ");

  return (
    <CodexSheet
      visible={visible}
      title={entry.title}
      subtitle={subtitle}
      onBack={onBack}
      onClose={onClose}
      bottomInset={bottomInset}
      avoidKeyboard
    >
      <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
        {canHistory ? (
          <View style={{ flexDirection: "row", gap: metrics.space.sm }}>
            <Pressable
              accessibilityRole="tab"
              accessibilityState={{ selected: tab === "detail" }}
              onPress={() => setTab("detail")}
              style={({ pressed }) => ({
                flex: 1,
                minHeight: 40,
                borderRadius: metrics.radius.chip,
                borderWidth: 1,
                borderColor: tab === "detail" ? colors.borderStrong : colors.border,
                backgroundColor: tab === "detail" || pressed ? colors.bgPill : colors.bgPillIdle,
                alignItems: "center",
                justifyContent: "center",
              })}
            >
              <Text style={text(fonts.small, { color: colors.text, weight: tab === "detail" ? "600" : "400" })}>详情与编辑</Text>
            </Pressable>
            <Pressable
              accessibilityRole="tab"
              accessibilityState={{ selected: tab === "history" }}
              onPress={() => setTab("history")}
              style={({ pressed }) => ({
                flex: 1,
                minHeight: 40,
                borderRadius: metrics.radius.chip,
                borderWidth: 1,
                borderColor: tab === "history" ? colors.borderStrong : colors.border,
                backgroundColor: tab === "history" || pressed ? colors.bgPill : colors.bgPillIdle,
                alignItems: "center",
                justifyContent: "center",
              })}
            >
              <Text style={text(fonts.small, { color: colors.text, weight: tab === "history" ? "600" : "400" })}>执行历史</Text>
            </Pressable>
          </View>
        ) : null}

        {tab === "detail" ? (
          <>
            <Card>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: metrics.space.sm }}>
                <Badge label={SCHEDULE_STATUS_LABELS[entry.status]} tone={statusTone} />
                <ActionButton
                  label="刷新"
                  size="sm"
                  disabled={working}
                  onPress={() => void executeAction(async () => {
                    await onRefresh(entry);
                    return "已刷新计划状态";
                  }, "无法刷新计划详情")}
                />
              </View>
              <Text style={text(fonts.small, { color: colors.text, weight: "500" })}>{formatScheduleRule(entry)}</Text>
              <Text style={muted}>{`下次目标 · ${formatInstant(entry.scheduledAt)}`}</Text>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: metrics.space.sm }}>
                <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textTertiary, flex: 1 })}>
                  {`所属会话 · ${sessionTitle || entry.sessionId}`}
                </Text>
                {canOpenSession && onOpenSession ? (
                  <ActionButton label="打开会话" size="sm" disabled={working} onPress={() => onOpenSession(entry.sessionId)} />
                ) : null}
              </View>
              {entry.lastDelivery ? (
                <View style={{ paddingTop: metrics.space.xs, borderTopWidth: 1, borderTopColor: colors.hairline, gap: 2 }}>
                  <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>最近投递回执（仅表示已进入收件箱）</Text>
                  <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{`投递时间 · ${formatInstant(entry.lastDelivery.deliveredAt)}`}</Text>
                  <Text selectable style={text(fonts.tiny, { color: colors.textTertiary })}>{`消息 ID · ${entry.lastDelivery.messageId}`}</Text>
                </View>
              ) : null}
            </Card>

            <Card>
              <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>触发提示词</Text>
              <Text selectable style={text(fonts.body, { color: colors.text, lineHeight: Math.round(fonts.body * 1.45) })}>{entry.prompt}</Text>
            </Card>

            {confirmDelete ? (
              <Card accent>
                <Text style={text(fonts.body, { color: colors.danger, weight: "600" })}>确认删除此定时计划？</Text>
                <Text style={muted}>删除会同时移除计划及其投递历史，已进入会话队列的消息不会撤回。</Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
                  <ActionButton
                    label="确认删除"
                    size="sm"
                    variant="danger"
                    disabled={working}
                    onPress={() => void executeAction(async () => {
                      await onDelete(entry);
                      if (mounted.current) onBack();
                    }, "未能删除定时计划")}
                  />
                  <ActionButton label="取消" size="sm" disabled={working} onPress={() => setConfirmDelete(false)} />
                </View>
              </Card>
            ) : (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
                {entry.status === "active" && canPause ? (
                  <ActionButton label="暂停" size="sm" disabled={working} onPress={() => void executeAction(() => onPause(entry).then(() => "已暂停"), "未能暂停计划")} />
                ) : null}
                {entry.status === "paused" && canResume ? (
                  <ActionButton label="恢复" size="sm" disabled={working} onPress={() => void executeAction(() => onResume(entry).then(() => "已恢复"), "未能恢复计划")} />
                ) : null}
                {canRun && entry.status !== "inactive" ? (
                  <ActionButton
                    label="立即运行一次"
                    size="sm"
                    disabled={working}
                    onPress={() => void executeAction(async () => {
                      const outcome = await onRun(entry);
                      return outcome === "unknown"
                        ? "运行结果未知。请先刷新并核对计划和会话消息，切勿重复提交"
                        : "已请求运行一次（已投递至会话收件箱）";
                    }, "未能运行计划")}
                  />
                ) : null}
                {canUpdate && entry.status !== "inactive" ? (
                  <ActionButton
                    label={editing ? "收起编辑" : "编辑计划"}
                    size="sm"
                    variant={editing ? "secondary" : "primary"}
                    disabled={working}
                    onPress={() => setEditing((value) => !value)}
                  />
                ) : null}
                {canDelete ? (
                  <ActionButton label="删除" size="sm" variant="danger" disabled={working} onPress={() => setConfirmDelete(true)} />
                ) : null}
              </View>
            )}

            {editing && canUpdate && entry.status !== "inactive" ? (
              <Card>
                <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>编辑计划</Text>
                <Text style={text(fonts.tiny, { color: colors.textSecondary })}>标题</Text>
                <TextInput
                  accessibilityLabel="计划标题"
                  placeholder="输入标题"
                  placeholderTextColor={colors.textTertiary}
                  editable={!working}
                  maxLength={120}
                  value={draft.title}
                  onChangeText={(value) => updateDraft({ title: value })}
                  style={inputStyle}
                />
                <Text style={text(fonts.tiny, { color: colors.textSecondary })}>提示词</Text>
                <TextInput
                  accessibilityLabel="计划提示词"
                  placeholder="输入触发后发送给助手的提示词"
                  placeholderTextColor={colors.textTertiary}
                  editable={!working}
                  multiline
                  value={draft.prompt}
                  onChangeText={(value) => updateDraft({ prompt: value })}
                  style={[...inputStyle, { minHeight: 88, textAlignVertical: "top" }]}
                />
                <Text style={text(fonts.tiny, { color: colors.textSecondary })}>触发时间</Text>
                {canEditScheduleTiming(entry) ? (
                  <View style={{ gap: metrics.space.sm }}>
                    {entry.kind === "after" ? (
                      <Text style={text(fonts.tiny, { color: colors.textSecondary, lineHeight: Math.round(fonts.tiny * 1.45) })}>
                        修改执行时间后将转为固定时刻单次计划
                      </Text>
                    ) : null}
                    <Text style={text(fonts.tiny, { color: colors.textSecondary })}>日期（YYYY-MM-DD）</Text>
                    <TextInput
                      accessibilityLabel="单次执行日期"
                      placeholder="2026-12-01"
                      placeholderTextColor={colors.textTertiary}
                      editable={!working}
                      autoCapitalize="none"
                      value={draft.atDate}
                      onChangeText={(value) => updateDraft({ atDate: value })}
                      style={inputStyle}
                    />
                    <Text style={text(fonts.tiny, { color: colors.textSecondary })}>时间（HH:MM 或 HH:MM:SS）</Text>
                    <TextInput
                      accessibilityLabel="单次执行时间"
                      placeholder="09:00"
                      placeholderTextColor={colors.textTertiary}
                      editable={!working}
                      autoCapitalize="none"
                      value={draft.atTime}
                      onChangeText={(value) => updateDraft({ atTime: value })}
                      style={inputStyle}
                    />
                    <Text style={text(fonts.tiny, { color: colors.textSecondary })}>UTC 偏移（如 +08:00 或 Z）</Text>
                    <TextInput
                      accessibilityLabel="执行时间 UTC 偏移"
                      placeholder="+08:00"
                      placeholderTextColor={colors.textTertiary}
                      editable={!working}
                      autoCapitalize="none"
                      autoCorrect={false}
                      value={draft.atOffset}
                      onChangeText={(value) => updateDraft({ atOffset: value })}
                      style={inputStyle}
                    />
                  </View>
                ) : (
                  <View style={{ gap: metrics.space.xs, padding: metrics.space.md, borderRadius: metrics.radius.chip, backgroundColor: colors.bgRow, borderWidth: 1, borderColor: colors.border }}>
                    <Text style={text(fonts.small, { color: colors.text, weight: "500" })}>{formatScheduleRule(entry)}</Text>
                    <Text style={text(fonts.tiny, { color: colors.textSecondary, lineHeight: Math.round(fonts.tiny * 1.45) })}>
                      当前连接协议暂不支持在手机端修改周期/时区规则；保存标题或提示词时会保留原有触发规则。
                    </Text>
                  </View>
                )}

                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
                  <ActionButton label={saving ? "保存中…" : "保存修改"} size="sm" variant="primary" disabled={working} onPress={saveEdit} />
                  <ActionButton
                    label="还原草稿"
                    size="sm"
                    disabled={working || !dirty}
                    onPress={() => {
                      setDraft(createScheduleEditDraft(entry));
                      setDirty(false);
                      setErrorNotice("");
                    }}
                  />
                </View>
              </Card>
            ) : null}
          </>
        ) : (
          <>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: metrics.space.sm }}>
              <Text style={text(fonts.tiny, { color: colors.textSecondary, flex: 1 })}>
                {history ? `保留策略 · 最近 ${history.retention.days} 天 / 最多 ${history.retention.records} 条` : "投递记录仅表示已进入收件箱"}
              </Text>
              <ActionButton label="刷新历史" size="sm" disabled={historyLoading} onPress={() => void runHistoryLoad(false)} />
            </View>
            {history?.earlierRecordsUnavailable ? (
              <Text style={text(fonts.tiny, { color: colors.warn })}>更早的历史投递记录不可用</Text>
            ) : null}
            {history?.earlierRecordsPruned ? (
              <Text style={text(fonts.tiny, { color: colors.warn })}>部分更早的历史投递记录已按保留策略清理</Text>
            ) : null}
            {historyError ? (
              <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>{historyError}</Text>
            ) : null}
            {historyLoading && history === null ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, paddingVertical: metrics.space.md }}>
                <BusyIndicator size="small" color={colors.textSecondary} />
                <Text style={muted}>正在读取投递历史…</Text>
              </View>
            ) : history && history.records.length === 0 ? (
              <Text style={muted}>暂无投递历史记录</Text>
            ) : (
              history?.records.map((record) => (
                <Card key={record.messageId}>
                  <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>{`已投递 · ${formatInstant(record.deliveredAt)}`}</Text>
                  <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{`计划时刻 · ${formatInstant(record.scheduledAt)}`}</Text>
                  <Text selectable style={text(fonts.tiny, { color: colors.textTertiary })}>{`消息 ID · ${record.messageId}`}</Text>
                  {record.prompt ? (
                    <Text selectable style={text(fonts.small, { color: colors.textSecondary, lineHeight: Math.round(fonts.small * 1.45) })}>
                      {record.prompt}
                    </Text>
                  ) : null}
                </Card>
              ))
            )}
            {history?.nextBefore ? (
              <ActionButton
                label={historyLoading ? "加载中…" : "加载更早历史"}
                size="sm"
                disabled={historyLoading}
                onPress={() => void runHistoryLoad(true)}
              />
            ) : null}
          </>
        )}

        {errorNotice ? <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>{errorNotice}</Text> : null}
        {notice ? <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.textSecondary })}>{notice}</Text> : null}
      </View>
    </CodexSheet>
  );
}
