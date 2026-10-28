/** Session-only activity surface: quiet summary, a single sheet, and read-only drill-down. */
import { useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";

import type { ChatItem } from "../../contracts/chat.ts";
import { ActionButton, text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { ChevronLeftIcon, ChevronRightIcon, RefreshIcon } from "./icons.tsx";
import { metrics, SECTION_CARD_GAP, SECTION_CARD_INSET, useCodexColors } from "./tokens.ts";
import { AssistantBubble, CompactionNotice, NoticeBubble, UserBubble } from "./ChatMessageViews.tsx";

export interface ActivityEntry {
  id: string;
  title: string;
  description?: string;
  status: string;
  running: boolean;
  failed?: boolean;
  meta?: string;
  unavailable?: string;
}

export interface ActivityDetailView {
  kind: "subagent" | "job";
  entry: ActivityEntry;
  loading: boolean;
  error?: string;
  items?: ChatItem[];
  hasMore?: boolean;
  historyNote?: string;
  output?: string;
  outputNote?: string;
  canStop?: boolean;
  stopping?: boolean;
}

export interface SessionActivityProps {
  visible: boolean;
  onClose: () => void;
  tab: "subagent" | "job";
  onTab: (tab: "subagent" | "job") => void;
  agents: ActivityEntry[];
  jobs: ActivityEntry[];
  loading: boolean;
  error?: string;
  online: boolean;
  supported: boolean;
  agentsSupported: boolean;
  jobsSupported: boolean;
  updatedAt?: number;
  detail: ActivityDetailView | null;
  onSelect: (kind: "subagent" | "job", entry: ActivityEntry) => void;
  onBack: () => void;
  onRefresh: () => void;
  onLoadOlder: () => void;
  onStop: () => void;
}

/**
 * Always reachable, even for an empty session or an older computer bridge.
 *
 * Styled as an inset card on the session card rail (`colors.bgSection`) rather
 * than a full-bleed row: the chat page keeps three distinct surfaces — title
 * bar / session cards / conversation canvas (docs/app/ui-style.md
 * §2.1), so this entry must not blend into the message list.
 */
export function SessionActivityStrip({ agents, jobs, loading, online, supported, error, onPress, compact = false }: {
  agents: ActivityEntry[]; jobs: ActivityEntry[]; loading: boolean; online: boolean;
  supported: boolean; error?: string; onPress: () => void; compact?: boolean;
}) {
  const colors = useCodexColors();
  const running = [...agents, ...jobs].filter((entry) => entry.running).length;
  const summary = !online ? "连接后查看" : !supported ? "查看支持情况" : error ? "刷新失败 · 重试" : loading && agents.length + jobs.length === 0
    ? "正在同步…" : `子代理 ${agents.length} · 后台任务 ${jobs.length}`;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`会话活动，${summary}，点击查看`}
      onPress={onPress} style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 9,
        marginHorizontal: compact ? 0 : SECTION_CARD_INSET, marginTop: compact ? 0 : SECTION_CARD_GAP, flex: compact ? 1 : undefined, minWidth: 0,
        paddingHorizontal: metrics.space.md, minHeight: 44,
        borderRadius: compact ? 0 : metrics.radius.card - 4, borderWidth: compact ? 0 : 1,
        borderColor: pressed ? colors.borderStrong : colors.border,
        backgroundColor: pressed ? colors.bgRow : compact ? "transparent" : colors.bgSection })}>
      <ActivityMark active={running > 0 && online} />
      <Text numberOfLines={1} style={text(metrics.font.small, { color: colors.textSecondary, weight: "500", flex: compact ? 1 : undefined })}>
        {compact ? `活动 · ${!online ? "离线" : !supported ? "不支持" : error ? "重试" : loading && agents.length + jobs.length === 0 ? "同步中" : running > 0 ? `${running} 运行中` : agents.length + jobs.length}` : "会话活动"}
      </Text>
      {!compact ? <Text numberOfLines={1} style={text(metrics.font.tiny, { color: error ? colors.warn : colors.textTertiary, flex: 1 })}>{summary}</Text> : null}
      {!compact && running > 0 && online ? <Text style={text(metrics.font.micro, { color: colors.textSecondary })}>{running} 项运行中</Text> : null}
      <ChevronRightIcon size={12} color={colors.textTertiary} />
    </Pressable>
  );
}

function ActivityMark({ active }: { active: boolean }) {
  const colors = useCodexColors();
  return <View style={{ width: 15, height: 15, flexDirection: "row", alignItems: "center", gap: 2 }}>
    {[6, 13, 9].map((height, i) => <View key={i} style={{ width: 2, height, borderRadius: 1,
      backgroundColor: active ? colors.online : colors.textTertiary }} />)}
  </View>;
}

function StatusDot({ entry }: { entry: ActivityEntry }) {
  const colors = useCodexColors();
  return <View style={{ width: 7, height: 7, borderRadius: 4,
    backgroundColor: entry.failed ? colors.danger : entry.running ? colors.online : colors.textTertiary }} />;
}

export function SessionActivitySheet(props: SessionActivityProps) {
  const colors = useCodexColors();
  const { detail, tab } = props;
  const entries = tab === "subagent" ? props.agents : props.jobs;
  const kindSupported = tab === "subagent" ? props.agentsSupported : props.jobsSupported;
  return (
    <CodexSheet visible={props.visible} onClose={props.onClose} title={detail ? detail.entry.title : "会话活动"}
      bottomInset={12}>
      <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          {detail ? <Pressable accessibilityRole="button" accessibilityLabel="返回会话活动列表" onPress={props.onBack}
            style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
            <ChevronLeftIcon size={13} color={colors.textSecondary} />
            <Text style={text(metrics.font.small, { color: colors.textSecondary })}>全部活动</Text>
          </Pressable> : <View style={{ flexDirection: "row", padding: 3, backgroundColor: colors.bgRow, borderRadius: 22, flex: 1 }}>
            {(["subagent", "job"] as const).map((kind) => <Pressable key={kind} accessibilityRole="tab"
              accessibilityState={{ selected: tab === kind }} accessibilityLabel={kind === "subagent" ? "子代理" : "后台任务"}
              onPress={() => props.onTab(kind)} style={{ flex: 1, minHeight: 40, borderRadius: 20,
                alignItems: "center", justifyContent: "center", backgroundColor: tab === kind ? colors.bgSheet : "transparent" }}>
              <Text style={text(metrics.font.small, { color: tab === kind ? colors.text : colors.textSecondary,
                weight: tab === kind ? "600" : "400" })}>{kind === "subagent" ? `子代理 ${props.agents.length}` : `后台任务 ${props.jobs.length}`}</Text>
            </Pressable>)}
          </View>}
          <Pressable accessibilityRole="button" accessibilityLabel={detail ? "刷新活动详情" : "刷新会话活动"}
            accessibilityState={{ disabled: !props.online || props.loading || detail?.loading === true }}
            disabled={!props.online || props.loading || detail?.loading === true} onPress={props.onRefresh}
            style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
            {props.loading || detail?.loading ? <ActivityIndicator size="small" color={colors.textSecondary} />
              : <RefreshIcon size={16} color={props.online ? colors.textSecondary : colors.textTertiary} />}
          </Pressable>
        </View>
        {!props.online ? <PanelNotice message="电脑连接已断开，恢复连接后可继续查看。" /> : null}
        {(detail?.error ?? props.error) ? <PanelNotice message={detail?.error ?? props.error ?? "加载失败"} error /> : null}
        {detail ? <ActivityDetail key={`${detail.kind}:${detail.entry.id}`} detail={detail} online={props.online}
          onLoadOlder={props.onLoadOlder} onStop={props.onStop} /> : <>
          {!props.supported || !kindSupported ? <EmptyActivity title="电脑端暂不支持"
            message={`更新电脑端桥接插件后，可在此查看${tab === "subagent" ? "子代理" : "后台任务"}。`} />
            : entries.length === 0 && !props.loading && !props.error ? <EmptyActivity title={tab === "subagent" ? "还没有子代理" : "还没有后台任务"}
              message={tab === "subagent" ? "委派任务后，子代理的进展与对话会显示在这里。" : "后台运行的命令或任务会显示在这里，可查看输出与运行状态。"} /> : null}
          {entries.map((entry) => <Pressable key={entry.id} accessibilityRole="button"
            accessibilityLabel={`${entry.title}，${entry.status}，查看${tab === "subagent" ? "对话" : "输出"}`}
            onPress={() => props.onSelect(tab, entry)} style={({ pressed }) => ({ paddingVertical: 14,
              paddingHorizontal: 2, borderBottomWidth: 1, borderBottomColor: colors.hairline,
              backgroundColor: pressed ? colors.bgRow : "transparent", gap: 6 })}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <StatusDot entry={entry} />
              <Text numberOfLines={2} style={text(metrics.font.body, { color: colors.text, weight: "500", flex: 1 })}>{entry.title}</Text>
              <Text style={text(metrics.font.micro, { color: entry.failed ? colors.danger : colors.textSecondary })}>{entry.status}</Text>
              <ChevronRightIcon size={12} color={colors.textTertiary} />
            </View>
            {entry.description ? <Text numberOfLines={2} style={text(metrics.font.small, { color: colors.textSecondary, lineHeight: 20, paddingLeft: 15 })}>{entry.description}</Text> : null}
            {entry.meta ? <Text numberOfLines={1} style={text(metrics.font.micro, { color: colors.textTertiary, paddingLeft: 15 })}>{entry.meta}</Text> : null}
          </Pressable>)}
          {props.updatedAt ? <Text style={text(metrics.font.micro, { color: colors.textTertiary, paddingVertical: 6 })}>
            最近同步 {new Date(props.updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · 前台自动更新
          </Text> : null}
        </>}
      </View>
    </CodexSheet>
  );
}

function ActivityDetail({ detail, online, onLoadOlder, onStop }: {
  detail: ActivityDetailView; online: boolean; onLoadOlder: () => void; onStop: () => void;
}) {
  const colors = useCodexColors();
  const [confirmStop, setConfirmStop] = useState(false);
  const { entry } = detail;
  return <View style={{ gap: metrics.space.md }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
      <StatusDot entry={entry} />
      <Text style={text(metrics.font.small, { color: colors.textSecondary })}>{entry.status}</Text>
      {detail.stopping ? <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>正在请求停止…</Text> : null}
    </View>
    {entry.description ? <Text selectable style={text(metrics.font.small, { color: colors.textSecondary, lineHeight: 21 })}>{entry.description}</Text> : null}
    {entry.meta ? <Text selectable style={text(metrics.font.micro, { color: colors.textTertiary })}>{entry.meta}</Text> : null}
    {entry.unavailable ? <PanelNotice message={entry.unavailable} /> : null}
    {detail.kind === "subagent" ? <>
      {detail.historyNote ? <PanelNotice message={detail.historyNote} /> : null}
      {detail.hasMore ? <ActionButton label={detail.loading ? "正在加载…" : "加载更早的消息"} disabled={detail.loading || !online} onPress={onLoadOlder} /> : null}
      {(detail.items ?? []).map((item) => <ActivityMessage key={item.id} item={item} />)}
      {!detail.loading && !detail.error && !entry.unavailable && detail.items?.length === 0 ? <EmptyActivity title="暂时没有消息" message="子代理的对话记录将在这里更新。" /> : null}
    </> : <>
      <View style={{ backgroundColor: colors.bgRow, borderRadius: 12, padding: 14, minHeight: 120 }}>
        <Text selectable style={text(metrics.font.small, { color: colors.text, mono: true, lineHeight: 21 })}>
          {detail.output || (detail.loading ? "正在读取输出…" : "暂时没有输出")}
        </Text>
      </View>
      {detail.outputNote ? <PanelNotice message={detail.outputNote} /> : null}
      {detail.canStop ? (confirmStop ? <View style={{ padding: 14, borderRadius: 12, borderWidth: 1, borderColor: colors.border, gap: 10 }}>
        <Text style={text(metrics.font.small, { color: colors.text, lineHeight: 21 })}>停止这个后台任务？已产生的输出会保留。</Text>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <ActionButton label={detail.stopping ? "正在停止…" : "确认停止"} variant="danger" disabled={detail.stopping || !online} onPress={() => { setConfirmStop(false); onStop(); }} />
          <ActionButton label="继续运行" disabled={detail.stopping} onPress={() => setConfirmStop(false)} />
        </View>
      </View> : <ActionButton label={detail.stopping ? "正在停止…" : "停止此任务"} variant="secondary" disabled={!online || detail.stopping} onPress={() => setConfirmStop(true)} />) : null}
    </>}
  </View>;
}

function ActivityMessage({ item }: { item: ChatItem }) {
  const colors = useCodexColors();
  const [expanded, setExpanded] = useState(false);
  if (item.kind === "user") return <UserBubble text={item.text} time={item.time} attachments={item.attachments} truncated={item.truncated} />;
  if (item.kind === "assistant") return <AssistantBubble text={item.text} time={item.time} truncated={item.truncated} />;
  if (item.kind === "notice" && item.compaction !== undefined) return <CompactionNotice content={item.text} stats={item.compaction} truncated={item.truncated} expanded={expanded} onToggle={() => setExpanded((value) => !value)} />;
  if (item.kind === "notice") return <NoticeBubble content={item.text} />;
  if (item.kind !== "tool") return null;
  return <Pressable accessibilityRole="button" accessibilityLabel={`${item.toolName}，点击${expanded ? "收起" : "展开"}工具详情`}
    onPress={() => setExpanded((value) => !value)} style={{ backgroundColor: colors.bgRow, borderRadius: 10, padding: 12, gap: 6 }}>
    <Text style={text(metrics.font.small, { color: colors.textSecondary, mono: true })}>{item.toolName} · {item.status === "running" ? "调用中" : item.status === "error" ? "调用失败" : "调用完成"}</Text>
    {expanded ? <Text selectable style={text(metrics.font.tiny, { color: colors.text, mono: true, lineHeight: 20 })}>
      {`${item.argsText ?? ""}\n\n${item.resultText ?? "暂无输出"}`.slice(0, 12000)}
      {item.truncated || (item.argsText?.length ?? 0) + (item.resultText?.length ?? 0) > 11990 ? "\n（内容较长，部分未显示）" : ""}
    </Text> : null}
  </Pressable>;
}

function PanelNotice({ message, error = false }: { message: string; error?: boolean }) {
  const colors = useCodexColors();
  return <Text accessibilityRole={error ? "alert" : undefined} style={text(metrics.font.small, {
    color: error ? colors.danger : colors.textSecondary, lineHeight: 21,
  })}>{message}</Text>;
}

function EmptyActivity({ title, message }: { title: string; message: string }) {
  const colors = useCodexColors();
  return <View style={{ paddingVertical: 28, gap: 8, alignItems: "center" }}>
    <ActivityMark active={false} />
    <Text style={text(metrics.font.body, { color: colors.text, weight: "500", textAlign: "center" })}>{title}</Text>
    <Text style={text(metrics.font.small, { color: colors.textTertiary, lineHeight: 21, textAlign: "center", maxWidth: 290 })}>{message}</Text>
  </View>;
}
