/** Computer-owned schedules. Each controller belongs to this navigation lifetime. */
import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StatusBar, Text, TextInput, View } from "react-native";
import { useAppStore, useAppStoreApi } from "../store/AppStoreProvider.tsx";
import { createSchedulesController, type SchedulesSnapshot } from "../schedules/controller.ts";
import { draftIsStale, sameScheduleRecord, scheduleDraftProblem, scheduleIdentity, scheduleRuleLabel, scheduleStatusLabel,
  type ScheduleAction, type ScheduleDraft } from "../schedules/model.ts";
import { ChevronLeftIcon } from "../ui/codex/icons.tsx";
import { ActionButton, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors } from "../ui/codex/tokens.ts";

type Controller = ReturnType<typeof createSchedulesController>;
const actionLabels: Record<ScheduleAction, string> = { pause: "暂停计划", resume: "恢复计划", run: "立即运行", delete: "删除计划" };
const actionExplanations: Record<ScheduleAction, string> = {
  pause: "暂停后不再产生后续定时投递；已排队的消息不会撤回。",
  resume: "恢复原会话的定时投递。错过的周期按电脑端规则处理，可能很快产生一次投递。",
  run: "将当前提示内容立即投递到原会话，可能触发模型及工具执行。受理仅表示写入收件箱，不代表执行完成。",
  delete: "删除计划及其投递记录，此操作无法撤销。已排队的消息不会撤回。",
};

export function SchedulesScreen() {
  const colors = useCodexColors(), store = useAppStoreApi();
  const back = useAppStore(state => state.back);
  const hostName = useAppStore(state => state.hosts.find(row => row.binding.hostId === state.currentHostId)?.binding.hostName);
  const [controller, setController] = useState<Controller | null>(null);
  const [snapshot, setSnapshot] = useState<SchedulesSnapshot | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "active" | "paused" | "inactive">("all");
  useEffect(() => {
    const owned = createSchedulesController(store);
    const remove = owned.subscribe(() => setSnapshot(owned.getSnapshot()));
    setController(owned); setSnapshot(owned.getSnapshot());
    return () => { remove(); owned.dispose(); };
  }, [store]);
  useEffect(() => { setQuery(""); setFilter("all"); if (controller) void controller.refresh(); }, [controller, snapshot?.epoch]);
  if (!controller || !snapshot) return <View style={{ flex: 1, backgroundColor: colors.bg }}><ActivityIndicator color={colors.textSecondary} accessibilityLabel="正在打开定时计划" /></View>;
  const selected = snapshot.selected;
  const matches = snapshot.schedules?.filter(row => (filter === "all" || row.status === filter) &&
    `${row.title}\n${row.prompt}\n${row.sessionId}\n${scheduleRuleLabel(row)}`.toLowerCase().includes(query.trim().toLowerCase()));
  return <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: StatusBar.currentHeight ?? 24 }}>
    <View style={{ flexDirection: "row", alignItems: "center", borderBottomWidth: 1, borderColor: colors.hairline, paddingHorizontal: metrics.space.lg, gap: 8 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={selected ? "返回计划列表" : "返回"}
        onPress={() => { if (selected) controller.closeDetail(); else back(); }} disabled={snapshot.busy}
        style={{ minHeight: 44, minWidth: 44, justifyContent: "center", opacity: snapshot.busy ? 0.4 : 1 }}>
        <ChevronLeftIcon size={18} color={colors.text} />
      </Pressable>
      <View style={{ flex: 1, paddingVertical: 10 }}>
        <Text style={text(metrics.font.header, { color: colors.text, weight: "600" })}>{selected ? "计划详情" : "定时计划"}</Text>
        <Text style={text(metrics.font.tiny, { color: colors.textSecondary })}>{hostName ?? "未选择电脑"}</Text>
      </View>
    </View>
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: metrics.space.lg, gap: 16, paddingBottom: 40 }}>
      {!snapshot.online ? <Note>连接电脑后查看与管理定时计划。</Note> : !snapshot.capabilities.read ? <Note>当前电脑未提供计划读取能力，请更新 DSH 与 bridge 后重新连接。</Note> : <>
        {snapshot.error ? <Note alert>{snapshot.error}</Note> : null}
        {snapshot.notice ? <Note>{snapshot.notice}</Note> : null}
        {snapshot.busy ? <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}><ActivityIndicator color={colors.textSecondary} /><Note>正在提交，请勿重复操作…</Note></View> : null}
        {selected ? <ScheduleDetail controller={controller} snapshot={snapshot} /> : <>
          <ActionButton label={snapshot.loading ? "正在读取计划…" : "刷新计划"} disabled={snapshot.loading || snapshot.busy} onPress={() => void controller.refresh()} />
          <Field label="搜索计划" value={query} onChange={setQuery} placeholder="标题、提示内容、规则或会话" />
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {([ ["all", "全部"], ["active", "已启用"], ["paused", "已暂停"], ["inactive", "已结束"] ] as const).map(([value, label]) =>
              <ActionButton key={value} label={label} variant={filter === value ? "primary" : "secondary"} onPress={() => setFilter(value)} />)}
          </View>
          {snapshot.schedules === null ? <Note>{snapshot.loading ? "正在读取，计划数量尚未知。" : "计划尚未读取，请刷新。"}</Note> :
            snapshot.schedules.length === 0 ? <Note>当前电脑没有定时计划。</Note> : matches?.length === 0 ? <Note>没有匹配的计划。</Note> :
              matches?.map(entry => <Pressable key={scheduleIdentity(entry)} accessibilityRole="button" accessibilityLabel={`查看计划 ${entry.title}`}
                onPress={() => void controller.select(entry)} disabled={snapshot.busy}
                style={{ minHeight: 64, padding: 14, borderRadius: 14, backgroundColor: colors.bgRow, borderColor: colors.border, borderWidth: 1, gap: 7 }}>
                <Text style={text(metrics.font.body, { color: colors.text, weight: "600" })}>{entry.title}</Text>
                <Note>{scheduleStatusLabel(entry.status)} · {scheduleRuleLabel(entry)}</Note>
                <Note>会话 {entry.sessionId}</Note>
              </Pressable>)}
        </>}
      </>}
    </ScrollView>
  </View>;
}

function ScheduleDetail({ controller, snapshot }: { controller: Controller; snapshot: SchedulesSnapshot }) {
  const entry = snapshot.selected!;
  const { busy, draft, confirmation } = snapshot;
  const staleConfirmation = confirmation !== null && (snapshot.detailUnavailable || confirmation.epoch !== snapshot.epoch ||
    confirmation.entry.status !== entry.status || !sameScheduleRecord(confirmation.entry, entry));
  return <>
    <View style={{ gap: 8 }}>
      <Value label="标题" value={entry.title} />
      <Note>{scheduleStatusLabel(entry.status)} · {scheduleRuleLabel(entry)}</Note>
      <Note>会话 {entry.sessionId}</Note>
      <Note>计划 ID {entry.id}</Note>
      <Note>{entry.status === "active" ? "下一目标时间" : "保存的目标时间"}：{entry.scheduledAt}</Note>
      <ActionButton label={snapshot.detailLoading ? "正在刷新详情…" : "刷新详情"} disabled={busy || snapshot.detailLoading} onPress={() => void controller.refreshDetail()} />
      <Value label="提示内容" value={entry.prompt} />
    </View>
    {draft ? <ScheduleEditor controller={controller} draft={draft} stale={draftIsStale(draft, entry)} unavailable={snapshot.detailUnavailable} busy={busy} /> : confirmation ? <View style={{ gap: 12 }}>
      <Heading>确认{actionLabels[confirmation.action]}</Heading>
      <Note>{actionExplanations[confirmation.action]}</Note>
      <Note>对象：{confirmation.entry.title} · 会话 {confirmation.entry.sessionId}</Note>
      {staleConfirmation ? <Note alert>计划已变化，请取消并重新确认。</Note> : null}
      <ActionButton label="取消操作" disabled={busy} onPress={() => controller.cancelConfirmation()} />
      <ActionButton label={`确认${actionLabels[confirmation.action]}`} variant={confirmation.action === "resume" ? "primary" : "danger"}
        disabled={busy || staleConfirmation}
        onPress={() => void controller.confirm(confirmation)} />
    </View> : <View style={{ gap: 10 }}>
      {entry.status !== "inactive" ? <>
        <ActionButton label="编辑计划" disabled={busy || snapshot.detailLoading || snapshot.detailUnavailable || !snapshot.capabilities.update} onPress={() => controller.beginEdit(entry)} />
        <ActionButton label={entry.status === "paused" ? "恢复计划" : "暂停计划"}
          disabled={busy || snapshot.detailLoading || snapshot.detailUnavailable || !snapshot.capabilities[entry.status === "paused" ? "resume" : "pause"]}
          onPress={() => controller.requestAction(entry.status === "paused" ? "resume" : "pause", entry)} />
        <ActionButton label="立即运行" disabled={busy || snapshot.detailLoading || snapshot.detailUnavailable || !snapshot.capabilities.run} onPress={() => controller.requestAction("run", entry)} />
      </> : <Note>计划已结束，不能恢复或立即运行。</Note>}
      <ActionButton label="删除计划" variant="danger" disabled={busy || snapshot.detailLoading || snapshot.detailUnavailable || !snapshot.capabilities.delete} onPress={() => controller.requestAction("delete", entry)} />
      {(["update", "pause", "resume", "run", "delete"] as const).some(cap => !snapshot.capabilities[cap]) ? <Note>当前电脑仅开放部分管理能力；不可用的操作已禁用。</Note> : null}
    </View>}
    <View style={{ gap: 12 }}>
      <Heading>投递记录</Heading>
      <Note>记录仅证明提示内容已写入会话收件箱，不表示模型或工具已执行完成。</Note>
      {!snapshot.capabilities.history ? <Note>当前电脑未提供投递记录读取能力。</Note> : <>
        <ActionButton label={snapshot.historyLoading ? "正在读取投递记录…" : "刷新投递记录"} disabled={busy || snapshot.historyLoading} onPress={() => void controller.readHistory()} />
        {snapshot.historyError ? <Note alert>{snapshot.historyError}</Note> : null}
        {snapshot.history === null ? <Note>投递记录尚未知。</Note> : <>
          <Note>电脑端保留策略：{snapshot.history.retention.days} 天，最多 {snapshot.history.retention.records} 条。</Note>
          {snapshot.history.earlierRecordsUnavailable ? <Note>更早的投递记录不可用。</Note> : null}
          {snapshot.history.earlierRecordsPruned ? <Note>部分更早记录已按保留策略清理。</Note> : null}
          {snapshot.history.records.length === 0 ? <Note>当前可读取范围内没有投递记录。</Note> : snapshot.history.records.map(record =>
            <View key={`${record.messageId}:${record.scheduledAt}`} style={{ gap: 6, paddingVertical: 10 }}>
              <Note>目标时间：{record.scheduledAt}</Note><Note>收件箱确认：{record.deliveredAt}</Note><Note>消息 ID：{record.messageId}</Note>
              {record.prompt === undefined ? <Note>本次投递内容未保存。</Note> : <Value label="本次投递内容" value={record.prompt} />}
            </View>)}
          {snapshot.history.nextBefore ? <ActionButton label="加载更早投递记录" disabled={busy || snapshot.historyLoading} onPress={() => void controller.readHistory(true)} /> : null}
        </>}
      </>}
    </View>
  </>;
}
function ScheduleEditor({ controller, draft, stale, unavailable, busy }: { controller: Controller; draft: ScheduleDraft; stale: boolean; unavailable: boolean; busy: boolean }) {
  const problem = scheduleDraftProblem(draft);
  const change = (patch: Parameters<Controller["changeDraft"]>[1]) => controller.changeDraft(draft, patch);
  const editing = !busy;
  return <View style={{ gap: 12 }}>
    <Heading>编辑计划</Heading>
    <Field label="计划标题" value={draft.title} onChange={title => change({ title })} editable={editing} />
    <Field label="计划提示内容" value={draft.prompt} onChange={prompt => change({ prompt })} editable={editing} multiline />
    <ActionButton label={draft.changeTiming ? "取消修改时间规则" : "修改时间规则"} disabled={busy} onPress={() => change({ changeTiming: !draft.changeTiming })} />
    {!draft.changeTiming ? <Note>保留原时间规则与时区；修改标题或内容不会重新设置定时锚点。</Note> : <>
      <Note>更改规则可能重设下一次投递时间；请核对时区及秒数。</Note>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {([ ["at", "单次"], ["every", "固定间隔"], ["daily", "每天"], ["weekly", "每周"], ["cron", "Cron"] ] as const).map(([kind, label]) =>
          <ActionButton key={kind} label={label} disabled={busy} variant={draft.kind === kind ? "primary" : "secondary"} onPress={() => change({ kind })} />)}
      </View>
      {draft.kind === "at" ? <Field label="绝对时间（RFC 3339，含 Z 或时区偏移）" value={draft.at} onChange={at => change({ at })} editable={editing} placeholder="2030-01-01T09:00:00+08:00" /> :
        draft.kind === "every" ? <Field label="间隔秒数（至少 60）" value={draft.everySeconds} onChange={everySeconds => change({ everySeconds })} editable={editing} numeric /> : <>
          {draft.kind === "cron" ? <Field label="Cron 表达式（五个字段）" value={draft.expression} onChange={expression => change({ expression })} editable={editing} /> :
            <Field label="本地时间（HH:mm:ss，可含毫秒）" value={draft.time} onChange={time => change({ time })} editable={editing} />}
          <Field label="时区（UTC 或 IANA，如 Asia/Shanghai）" value={draft.timeZone} onChange={timeZone => change({ timeZone })} editable={editing} />
          {draft.kind === "weekly" ? <Field label="星期（1=周一，7=周日，英文逗号分隔）" value={draft.weekdays} onChange={weekdays => change({ weekdays })} editable={editing} /> : null}
        </>}
    </>}
    {unavailable ? <Note alert>无法确认最新计划状态，请先刷新详情。编辑草稿已保留。</Note> : stale ? <Note alert>计划已在其他端更新，编辑草稿已保留。请取消后根据最新状态重新编辑。</Note> : problem ? <Note>{problem}</Note> : null}
    <ActionButton label="取消编辑" disabled={busy} onPress={() => controller.cancelEdit()} />
    <ActionButton label="保存计划" variant="primary" disabled={busy || unavailable || stale || problem !== undefined} onPress={() => void controller.saveDraft(draft)} />
  </View>;
}
function Field({ label, value, onChange, editable = true, multiline = false, numeric = false, placeholder }: {
  label: string; value: string; onChange: (value: string) => void; editable?: boolean; multiline?: boolean; numeric?: boolean; placeholder?: string;
}) {
  const colors = useCodexColors();
  return <View style={{ gap: 7 }}><Note>{label}</Note><TextInput accessibilityLabel={label} value={value} onChangeText={onChange} editable={editable}
    multiline={multiline} textAlignVertical={multiline ? "top" : "center"} keyboardType={numeric ? "number-pad" : "default"} placeholder={placeholder}
    autoCapitalize="none" autoCorrect={false} placeholderTextColor={colors.textTertiary}
    style={text(metrics.font.body, { color: colors.text, minHeight: multiline ? 120 : 46, maxHeight: multiline ? 260 : undefined,
      padding: 12, borderRadius: 12, backgroundColor: colors.bgRow, borderWidth: 1, borderColor: colors.border })} /></View>;
}
function Note({ children, alert = false }: { children: React.ReactNode; alert?: boolean }) {
  const colors = useCodexColors();
  return <Text accessibilityRole={alert ? "alert" : undefined} selectable style={text(metrics.font.small, { color: alert ? colors.danger : colors.textSecondary, lineHeight: 21 })}>{children}</Text>;
}
function Heading({ children }: { children: React.ReactNode }) {
  const colors = useCodexColors();
  return <Text style={text(metrics.font.body, { color: colors.text, weight: "600" })}>{children}</Text>;
}
function Value({ label, value }: { label: string; value: string }) {
  const colors = useCodexColors();
  return <View style={{ gap: 6 }}><Note>{label}</Note><Text selectable style={text(metrics.font.body, { color: colors.text, lineHeight: 23 })}>{value}</Text></View>;
}
