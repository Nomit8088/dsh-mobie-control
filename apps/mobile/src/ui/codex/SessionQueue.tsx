/** Queue strip and compact, actionable message cards. */
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, TextInput, View } from "react-native";

import type { QueuedMessageView, SessionQueueView } from "../../chat/queue.ts";
import { queueEmptyExplanation, queueStripSummary } from "../../chat/queue.ts";
import { ActionButton, text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { ChevronRightIcon, RefreshIcon } from "./icons.tsx";
import { metrics, SECTION_CARD_GAP, SECTION_CARD_INSET, useCodexColors } from "./tokens.ts";
import { queueRows, queueStripCount, shouldShowQueueStrip, type QueueRowView } from "./queue-view-model.ts";

export interface SessionQueueStripProps {
  view: SessionQueueView | undefined;
  pending: readonly QueuedMessageView[];
  online: boolean;
  supported: boolean;
  error?: string;
  busy: boolean;
  onPress: () => void;
  compact?: boolean;
}

export function SessionQueueStrip({ view, pending, online, supported, error, busy, onPress, compact = false }: SessionQueueStripProps) {
  const colors = useCodexColors();
  if (!compact && !shouldShowQueueStrip(view, online)) return null;
  const resolved: SessionQueueView = view ?? { status: "unknown", reason: "absent" };
  const rows = queueRows(resolved, pending, { canMutate: false, busy, busyItemId: null });
  const pendingCount = rows.filter((row) => row.pending).length;
  const count = queueStripCount(resolved, pendingCount);
  const summary = queueStripSummary(resolved, pendingCount, {
    online, supported, ...(error === undefined ? {} : { error }),
  });
  const active = online && count !== undefined && count > 0;
  if (compact) {
    const label = error !== undefined ? "待发送 · 失败" : !online ? "待发送 · 离线" : !supported ? "待发送 · 不可用"
      : count === undefined ? "待发送 · 未知" : `待发送 · ${count}`;
    return <Pressable accessibilityRole="button" accessibilityLabel={`待发送队列，${summary}，点击查看`} onPress={onPress}
      style={({ pressed }) => ({ flex: 1, minWidth: 0, minHeight: 44, paddingHorizontal: metrics.space.md,
        flexDirection: "row", alignItems: "center", gap: 7, opacity: pressed ? 0.65 : 1 })}>
      <SectionCardMark active={active} />
      <Text numberOfLines={1} style={text(metrics.font.tiny, { color: error ? colors.warn : colors.textSecondary, flex: 1 })}>{label}</Text>
      <ChevronRightIcon size={12} color={colors.textTertiary} />
    </Pressable>;
  }
  return (
    <Pressable
      accessibilityRole="button" accessibilityLabel={`待发送队列，${summary}，点击查看`} onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row", alignItems: "center", gap: 9,
        marginHorizontal: SECTION_CARD_INSET, marginTop: SECTION_CARD_GAP,
        paddingHorizontal: metrics.space.md, minHeight: 44,
        borderRadius: metrics.radius.card - 4, borderWidth: 1,
        borderColor: pressed ? colors.borderStrong : colors.border,
        backgroundColor: pressed ? colors.bgRow : colors.bgSection,
      })}
    >
      <SectionCardMark active={active} />
      <Text style={text(metrics.font.small, { color: colors.textSecondary, weight: "500" })}>待发送队列</Text>
      <Text numberOfLines={1} style={text(metrics.font.tiny, { color: error !== undefined ? colors.warn : colors.textTertiary, flex: 1 })}>{summary}</Text>
      {active && busy ? <Text style={text(metrics.font.micro, { color: colors.textTertiary })}>运行中</Text> : null}
      {count !== undefined && count > 0 ? <Text style={text(metrics.font.micro, { color: colors.textSecondary })}>{count}</Text> : null}
      <ChevronRightIcon size={12} color={colors.textTertiary} />
    </Pressable>
  );
}

export interface SessionQueueSheetProps {
  visible: boolean;
  onClose: () => void;
  view: SessionQueueView | undefined;
  pending: readonly QueuedMessageView[];
  online: boolean;
  supported: boolean;
  error?: string;
  canMutate: boolean;
  busy: boolean;
  busyItemId: string | null;
  action: "edit" | "remove" | "steer" | null;
  loading: boolean;
  onRefresh: () => void;
  onRemove: (itemId: string) => void;
  onSteer: (itemId: string) => void;
  onEdit: (itemId: string, text: string) => Promise<boolean>;
}

export function SessionQueueSheet(props: SessionQueueSheetProps) {
  const colors = useCodexColors();
  const resolved: SessionQueueView = props.view ?? { status: "unknown", reason: "absent" };
  const rows = queueRows(resolved, props.pending, {
    canMutate: props.canMutate && props.online, busy: props.busy, busyItemId: props.busyItemId,
  });
  const count = queueStripCount(resolved, rows.filter((row) => row.pending).length);
  return (
    <CodexSheet visible={props.visible} onClose={props.onClose} title="待发送队列" bottomInset={12} avoidKeyboard>
      <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <Text style={text(metrics.font.small, { color: colors.textSecondary, flex: 1 })}>{count === undefined ? "队列状态未知" : `${String(count)} 条消息`}</Text>
          <Pressable
            accessibilityRole="button" accessibilityLabel="刷新队列"
            accessibilityState={{ disabled: !props.online || props.loading }}
            disabled={!props.online || props.loading} onPress={props.onRefresh}
            style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}
          >
            {props.loading ? <ActivityIndicator size="small" color={colors.textSecondary} /> : <RefreshIcon size={16} color={colors.textSecondary} />}
          </Pressable>
        </View>
        {!props.online ? <QueueNotice message="电脑已断开连接" /> : null}
        {props.online && props.supported && !props.canMutate ? <QueueNotice message="电脑端未开放队列操作，请更新 DSH / bridge 后重新连接。" /> : null}
        {props.error !== undefined ? <QueueNotice message={props.error} error /> : null}
        {rows.length === 0 && !props.loading ? <QueueEmpty view={resolved} online={props.online} supported={props.supported} /> : null}
        {props.visible ? rows.map((row, index) => (
          <QueueRow key={row.id} row={row} index={index + 1} busy={props.busy} busyItemId={props.busyItemId}
            action={props.action} onRemove={props.onRemove} onSteer={props.onSteer} onEdit={props.onEdit} />
        )) : null}
      </View>
    </CodexSheet>
  );
}

function QueueRow({ row, index, busy, busyItemId, action, onRemove, onSteer, onEdit }: {
  row: QueueRowView;
  index: number;
  busy: boolean;
  busyItemId: string | null;
  action: "edit" | "remove" | "steer" | null;
  onRemove: (itemId: string) => void;
  onSteer: (itemId: string) => void;
  onEdit: (itemId: string, text: string) => Promise<boolean>;
}) {
  const colors = useCodexColors();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | undefined>();
  const flight = useRef<object | null>(null);
  useEffect(() => () => { flight.current = null; }, []);
  const working = busyItemId === row.id;
  const status = working ? action === "remove" ? "正在取消…" : action === "edit" ? "正在保存…" : "正在发送…"
    : row.pending ? "等待确认"
    : busyItemId !== null ? "队列操作中"
    : row.target === "next-step" ? "已提交插话"
    : !busy ? "等待自动执行" : "等待发送";
  async function save() {
    if (!row.canEdit || flight.current !== null || draft.trim().length === 0 || draft.length > 32_000) return;
    const token = {};
    flight.current = token;
    setSaving(true);
    setSaveError(undefined);
    try {
      const accepted = await onEdit(row.id, draft);
      if (flight.current === token && accepted) setEditing(false);
    } catch {
      if (flight.current === token) setSaveError("保存失败，请重试");
    } finally {
      if (flight.current === token) { flight.current = null; setSaving(false); }
    }
  }
  return (
    <View style={{ gap: metrics.space.md, padding: metrics.space.lg, borderRadius: metrics.radius.card,
      backgroundColor: colors.bgRow, borderWidth: 1, borderColor: colors.border }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
        <Text style={text(metrics.font.micro, { color: colors.textTertiary, flex: 1 })}>{String(index).padStart(2, "0")}</Text>
        {working || saving ? <ActivityIndicator size="small" color={colors.textSecondary} /> : null}
        <Text accessibilityLiveRegion="polite" style={text(metrics.font.tiny, { color: row.pending ? colors.warn : colors.textSecondary })}>{status}</Text>
        {!editing ? <Pressable accessibilityRole="button" accessibilityLabel={`编辑排队消息：${row.text}`}
          accessibilityState={{ disabled: !row.canEdit }} disabled={!row.canEdit}
          onPress={() => { setSaveError(undefined); setDraft(row.text); setEditing(true); }}
          style={({ pressed }) => ({ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center", opacity: !row.canEdit ? 0.35 : pressed ? 0.6 : 1 })}>
          <View style={{ width: 18, height: 18, alignItems: "center", justifyContent: "center" }}>
            <View style={{ width: 5, height: 15, borderWidth: 1.4, borderColor: colors.textSecondary, borderRadius: 1, transform: [{ rotate: "42deg" }] }} />
          </View>
        </Pressable> : null}
      </View>
      {editing ? <TextInput accessibilityLabel="编辑排队消息内容" value={draft} onChangeText={setDraft} multiline
        editable={!saving && row.canEdit} textAlignVertical="top"
        style={text(metrics.font.body, { color: colors.text, lineHeight: 23, minHeight: 108, maxHeight: 230,
          padding: metrics.space.md, backgroundColor: colors.bgSection, borderRadius: metrics.radius.card - 4,
          borderWidth: 1, borderColor: colors.border })} />
        : <Text selectable style={text(metrics.font.body, { color: colors.text, lineHeight: 23 })}>{row.text}</Text>}
      {saveError !== undefined ? <QueueNotice message={saveError} error /> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
        {editing ? <>
          <ActionButton label="取消编辑" variant="secondary" disabled={saving || busyItemId !== null}
            style={{ flexGrow: 1, flexBasis: 120, minHeight: 44 }} onPress={() => { setSaveError(undefined); setEditing(false); setDraft(""); }} />
          <ActionButton label={saving || working && action === "edit" ? "正在保存…" : "保存"} variant="primary"
            disabled={!row.canEdit || saving || draft.trim().length === 0 || draft.length > 32_000}
            style={{ flexGrow: 1, flexBasis: 120, minHeight: 44 }} onPress={() => void save()} />
        </> : <>
          <ActionButton label={working && action === "remove" ? "正在取消…" : "取消排队"}
            variant="secondary" disabled={!row.canRemove} style={{ flexGrow: 1, flexBasis: 120, minHeight: 44 }}
            accessibilityLabel={`取消排队：${row.text}`} onPress={() => onRemove(row.id)} />
          <ActionButton label={working && action === "steer" ? "正在发送…" : "立即发送"}
            variant="primary" disabled={!row.canSteer} style={{ flexGrow: 1, flexBasis: 120, minHeight: 44 }}
            accessibilityLabel={`立即发送：${row.text}`} onPress={() => onSteer(row.id)} />
        </>}
      </View>
    </View>
  );
}

function QueueEmpty({ view, online, supported }: { view: SessionQueueView; online: boolean; supported: boolean }) {
  const colors = useCodexColors();
  const title = !online ? "未连接" : !supported || view.status === "unsupported" ? "电脑端不支持" : view.status === "unknown" ? "队列状态未知" : "队列为空";
  return (
    <View style={{ paddingVertical: 26, gap: 8, alignItems: "center" }}>
      <SectionCardMark active={false} />
      <Text style={text(metrics.font.body, { color: colors.text, weight: "500", textAlign: "center" })}>{title}</Text>
      {online && supported && view.status === "ready" ? null : (
        <Text style={text(metrics.font.small, { color: colors.textTertiary, lineHeight: 21, textAlign: "center", maxWidth: 300 })}>
          {!online ? "连接电脑后查看队列" : !supported ? "电脑端未提供队列状态" : queueEmptyExplanation(view)}
        </Text>
      )}
    </View>
  );
}

function QueueNotice({ message, error = false }: { message: string; error?: boolean }) {
  const colors = useCodexColors();
  return <Text accessibilityRole={error ? "alert" : undefined} style={text(metrics.font.small, { color: error ? colors.danger : colors.textSecondary, lineHeight: 20 })}>{message}</Text>;
}

function SectionCardMark({ active }: { active: boolean }) {
  const colors = useCodexColors();
  return (
    <View style={{ width: 15, height: 15, flexDirection: "row", alignItems: "center", gap: 2 }}>
      {[6, 13, 9].map((height, i) => <View key={i} style={{ width: 2, height, borderRadius: 1, backgroundColor: active ? colors.online : colors.textTertiary }} />)}
    </View>
  );
}
