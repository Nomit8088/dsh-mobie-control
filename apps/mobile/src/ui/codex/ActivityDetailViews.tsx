import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, AppState, Pressable, ScrollView, Text, View } from "react-native";
import type { SessionRecord, SessionSubagent } from "@dsh-mobile/protocol";

import { messageRunEdges, transcriptRunRole } from "../../chat/message-runs.ts";
import { ChatRow } from "./ChatRows.tsx";
import { StopIcon } from "./icons.tsx";
import { ActionButton, Badge, Card, Pill, text } from "./Primitives.tsx";
import { ToolCallDetail } from "./ToolCallViews.tsx";
import type { ChatToolItem } from "../../contracts/chat.ts";
import { buildSubagentRows, jobSummaryLabel, oldestRecordSeq, type JobOutputBuffer } from "./activity-helpers.ts";
import { formatByteSize } from "./session-progress.ts";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

const JOB_STATUS_LABELS: Record<JobOutputBuffer["job"]["status"], string> = {
  running: "运行中",
  stopping: "停止中",
  completed: "已完成",
  killed: "已终止",
  failed: "失败",
};

function jobStatusTone(status: JobOutputBuffer["job"]["status"]): "running" | "danger" | "idle" | "warn" {
  switch (status) {
    case "running":
      return "running";
    case "stopping":
      return "warn";
    case "failed":
    case "killed":
      return "danger";
    case "completed":
      return "idle";
  }
}

export function JobStatusBadge({ status }: { status: JobOutputBuffer["job"]["status"] }) {
  return <Badge label={JOB_STATUS_LABELS[status]} tone={jobStatusTone(status)} />;
}

export function JobStopButton({ label, disabled, onStop }: { label: string; disabled: boolean; onStop: () => void }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [armedUntil, setArmedUntil] = useState(0);
  const deadline = useRef(0);
  const disarm = () => { deadline.current = 0; setArmedUntil(0); };
  useEffect(() => {
    if (armedUntil === 0) return;
    const timeout = setTimeout(disarm, Math.max(0, armedUntil - Date.now()));
    const app = AppState.addEventListener("change", (state) => { if (state !== "active") disarm(); });
    return () => { clearTimeout(timeout); app.remove(); };
  }, [armedUntil]);
  useEffect(() => { if (disabled) disarm(); }, [disabled]);
  const armed = armedUntil > 0 && !disabled;
  return <Pressable accessibilityRole="button" accessibilityLabel={`${armed ? "确认停止任务" : "停止任务"}，${label}`}
    accessibilityState={{ disabled }} disabled={disabled} onPress={() => {
      if (deadline.current > Date.now()) {
        disarm();
        onStop();
      } else {
        deadline.current = Date.now() + 3000;
        setArmedUntil(deadline.current);
      }
    }}
    style={({ pressed }) => ({ minWidth: 44, minHeight: 44, paddingHorizontal: armed ? metrics.space.sm : 0,
      alignItems: "center", justifyContent: "center", borderRadius: metrics.radius.chip,
      backgroundColor: armed || pressed ? colors.dangerSoft : "transparent", opacity: disabled ? 0.42 : 1 })}>
    {armed ? <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.danger, weight: "600" })}>确认停止</Text>
      : <StopIcon size={10} color={colors.danger} />}
  </Pressable>;
}

export interface JobOutputViewProps {
  job: JobOutputBuffer["job"];
  buffer: JobOutputBuffer | null;
  loading: boolean;
  error?: string | undefined;
  busy: boolean;
  canKill: boolean;
  autoRefresh: boolean;
  onToggleAutoRefresh: () => void;
  onRefresh: (fromStart?: boolean) => void;
  onKill?: (() => void) | undefined;
  onCopyText?: ((value: string) => void) | undefined;
}

export function JobOutputView({
  job,
  buffer,
  loading,
  error,
  busy,
  canKill,
  autoRefresh,
  onToggleAutoRefresh,
  onRefresh,
  onKill,
  onCopyText,
}: JobOutputViewProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const displayJob = buffer?.job ?? job;
  const muted = text(fonts.small, { color: colors.textSecondary, lineHeight: Math.round(fonts.small * 1.45) });
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);

  useEffect(() => {
    if (!buffer?.segments.length) return;
    scrollRef.current?.scrollToEnd({ animated: false });
  }, [buffer?.next]);

  return (
    <View style={{ gap: metrics.space.md }}>
      <Card>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: metrics.space.sm }}>
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text selectable style={text(fonts.body, { color: colors.text, weight: "600" })}>{displayJob.label}</Text>
            <Text style={text(fonts.tiny, { color: colors.textSecondary })}>
              {`${displayJob.kind} · 总输出 ${formatByteSize(displayJob.output.total)}`}
            </Text>
          </View>
          <JobStatusBadge status={displayJob.status} />
          {canKill && displayJob.status === "running" && onKill ? <JobStopButton label={jobSummaryLabel(displayJob)} disabled={busy} onStop={onKill} /> : null}
        </View>
        {displayJob.progress ? <Text style={muted}>{displayJob.progress}</Text> : null}
        {displayJob.detail ? <Text selectable style={text(fonts.tiny, { color: colors.textTertiary })}>{displayJob.detail}</Text> : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm, alignItems: "center" }}>
          <ActionButton label={loading ? "读取中…" : "刷新输出"} size="sm" variant="primary" disabled={busy || loading} onPress={() => onRefresh(false)} />
          <ActionButton label="从头读取" size="sm" disabled={busy || loading} onPress={() => onRefresh(true)} />
          {displayJob.status === "running" ? (
            <Pill
              tone={autoRefresh ? "active" : "idle"}
              accessibilityLabel={autoRefresh ? "关闭自动刷新" : "开启自动刷新"}
              onPress={onToggleAutoRefresh}
            >
              <Text style={text(fonts.small, { color: colors.text, weight: autoRefresh ? "600" : "400" })}>
                {autoRefresh ? "自动刷新中" : "自动刷新"}
              </Text>
            </Pill>
          ) : null}
          {buffer?.plainText && onCopyText ? (
            <ActionButton label="复制输出" size="sm" disabled={loading} onPress={() => onCopyText(buffer.plainText)} />
          ) : null}
        </View>
      </Card>
      {error ? (
        <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>{error}</Text>
      ) : null}
      {buffer?.lossy || buffer?.truncated || buffer?.displayTrimmed ? (
        <View style={{ gap: metrics.space.xs }}>
          {buffer.lossy ? (
            <Text style={text(fonts.tiny, { color: colors.warn })}>部分早期输出超出宿主缓冲区，展示内容可能不完整</Text>
          ) : null}
          {buffer.truncated ? (
            <Text style={text(fonts.tiny, { color: colors.warn })}>尚有更多输出未拉取，可点「刷新输出」继续读取</Text>
          ) : null}
          {buffer.displayTrimmed ? (
            <Text style={text(fonts.tiny, { color: colors.textTertiary })}>输出过长，页面已裁去最早部分以保持流畅</Text>
          ) : null}
        </View>
      ) : null}
      <Card style={{ backgroundColor: colors.bgSection, padding: metrics.space.md }}>
        {loading && !buffer ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, paddingVertical: metrics.space.lg }}>
            <ActivityIndicator size="small" color={colors.textSecondary} />
            <Text style={muted}>正在读取任务输出…</Text>
          </View>
        ) : buffer && buffer.segments.length > 0 ? (
          <ScrollView ref={scrollRef} nestedScrollEnabled style={{ maxHeight: 320 }}>
            <ScrollView horizontal nestedScrollEnabled>
              <View style={{ minWidth: "100%" }}>
                {buffer.segments.map((segment, index) => (
                  <Text
                    key={index}
                    selectable
                    style={text(fonts.tiny, {
                      mono: true,
                      color: segment.channel === "stderr" ? colors.danger : segment.channel === "gap" ? colors.warn : colors.text,
                      lineHeight: Math.round(fonts.tiny * 1.5),
                    })}
                  >
                    {segment.text}
                  </Text>
                ))}
              </View>
            </ScrollView>
          </ScrollView>
        ) : (
          <Text style={muted}>暂无任务输出</Text>
        )}
      </Card>
    </View>
  );
}

export interface SubagentHistoryViewProps {
  subagent: SessionSubagent;
  records: readonly SessionRecord[];
  cursor: number | null;
  hasMore: boolean;
  truncated: boolean;
  loading: boolean;
  loadingOlder: boolean;
  error?: string | undefined;
  onRefresh: () => void;
  onLoadOlder: () => void;
  onCopyText?: ((value: string) => void) | undefined;
}

export function SubagentHistoryView({
  subagent,
  records,
  cursor,
  hasMore,
  truncated,
  loading,
  loadingOlder,
  error,
  onRefresh,
  onLoadOlder,
  onCopyText,
}: SubagentHistoryViewProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [expandedTools, setExpandedTools] = useState<ReadonlySet<string>>(() => new Set());
  const [detailTool, setDetailTool] = useState<ChatToolItem | null>(null);
  const [detailReasoning, setDetailReasoning] = useState<string | null>(null);
  const muted = text(fonts.small, { color: colors.textSecondary, lineHeight: Math.round(fonts.small * 1.45) });

  const rows = cursor !== null
    ? buildSubagentRows(subagent.id, cursor, records, hasMore)
    : [];
  const runRoles = rows.map(transcriptRunRole);
  const oldest = oldestRecordSeq(records);

  const toggleTools = (items: readonly ChatToolItem[]) => {
    const first = items[0];
    if (!first) return;
    setExpandedTools((previous) => {
      const next = new Set(previous);
      if (items.some((item) => previous.has(item.id))) {
        for (const item of items) next.delete(item.id);
      } else {
        next.add(first.id);
      }
      return next;
    });
  };

  if (detailTool !== null) {
    return (
      <View style={{ gap: metrics.space.md }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="返回子代理消息记录"
          onPress={() => setDetailTool(null)}
          style={({ pressed }) => ({
            minHeight: 44,
            alignSelf: "flex-start",
            justifyContent: "center",
            paddingHorizontal: metrics.space.sm,
            borderRadius: metrics.radius.chip,
            backgroundColor: pressed ? colors.bgRow : "transparent",
          })}
        >
          <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>‹ 返回子代理记录</Text>
        </Pressable>
        <ToolCallDetail item={detailTool} />
      </View>
    );
  }

  if (detailReasoning !== null) {
    return (
      <View style={{ gap: metrics.space.md }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="返回子代理消息记录"
          onPress={() => setDetailReasoning(null)}
          style={({ pressed }) => ({
            minHeight: 44,
            alignSelf: "flex-start",
            justifyContent: "center",
            paddingHorizontal: metrics.space.sm,
            borderRadius: metrics.radius.chip,
            backgroundColor: pressed ? colors.bgRow : "transparent",
          })}
        >
          <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>‹ 返回子代理记录</Text>
        </Pressable>
        <Card>
          <Text selectable style={muted}>{detailReasoning}</Text>
        </Card>
      </View>
    );
  }

  return (
    <View style={{ gap: metrics.space.md }}>
      <Card>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: metrics.space.sm }}>
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text selectable style={text(fonts.body, { color: colors.text, weight: "600" })}>{subagent.label ?? subagent.id}</Text>
            <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{`模式 ${subagent.mode} · 层级 ${subagent.depth}`}</Text>
          </View>
          <Badge label={subagent.activity} tone={subagent.activity === "running" ? "running" : "idle"} />
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
          <ActionButton label={loading ? "读取中…" : "刷新记录"} size="sm" variant="primary" disabled={loading || loadingOlder} onPress={onRefresh} />
          {hasMore && oldest !== undefined ? (
            <ActionButton
              label={loadingOlder ? "加载中…" : "加载更早记录"}
              size="sm"
              disabled={loading || loadingOlder}
              onPress={onLoadOlder}
            />
          ) : null}
        </View>
        {truncated ? (
          <Text style={text(fonts.tiny, { color: colors.warn })}>部分历史消息受帧大小限制已裁剪或截断</Text>
        ) : null}
      </Card>
      {error ? <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>{error}</Text> : null}
      {loading && records.length === 0 ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, paddingVertical: metrics.space.lg }}>
          <ActivityIndicator size="small" color={colors.textSecondary} />
          <Text style={muted}>正在读取子代理记录…</Text>
        </View>
      ) : rows.length === 0 ? (
        <Text style={muted}>暂无可显示的子代理记录</Text>
      ) : (
        <View style={{ gap: metrics.space.md }}>
          {rows.map((row, index) => (
            <ChatRow
              key={row.key}
              row={row}
              runEdges={messageRunEdges(runRoles, index, false)}
              expandedTools={expandedTools}
              onToggleTools={toggleTools}
              onOpenTool={setDetailTool}
              onOpenReasoning={setDetailReasoning}
              onCopyText={onCopyText}
            />
          ))}
        </View>
      )}
    </View>
  );
}
