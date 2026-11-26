import type { SessionActivityValue, SessionJob, SessionSubagent } from "@dsh-mobile/protocol";
import type { ReactNode } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";

import { JobStatusBadge, JobStopButton } from "./ActivityDetailViews.tsx";
import { jobSummaryLabel, type JobOutputBuffer } from "./activity-helpers.ts";
import { ChevronDownIcon } from "./icons.tsx";
import { ActionButton, Badge, Card, text } from "./Primitives.tsx";
import { SessionActionIcon } from "./SessionActionIcon.tsx";
import { formatByteSize } from "./session-progress.ts";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export type ActivitySelection = { kind: "agent" | "job"; id: string };

const AGENT_ACTIVITY_LABELS: Record<SessionSubagent["activity"], string> = {
  running: "运行中", inactive: "未运行", unknown: "状态未知",
};
const AGENT_MODE_LABELS: Record<SessionSubagent["mode"], string> = {
  "one-shot": "单次子代理", continuable: "可继续的子代理", external: "外部任务", unknown: "类型未知",
};
const AGENT_DIAGNOSTICS: Record<NonNullable<SessionSubagent["diagnostic"]>, string> = {
  corrupt: "记录损坏", unsupported: "记录格式不受支持", unavailable: "当前无法读取",
};

export function isLiveJob(status: SessionJob["status"]): boolean {
  return status === "running" || status === "stopping";
}

export function SessionActivityList({ activity, selection, output, canReadOutput, canReadHistory, canStop, busy,
  onSelect, onOutput, onHistory, onStop }: {
  activity: SessionActivityValue | null;
  selection: ActivitySelection | null;
  output: { buffer: JobOutputBuffer | null; loading: boolean; error?: string | undefined } | null;
  canReadOutput: boolean;
  canReadHistory: boolean;
  canStop: boolean;
  busy: boolean;
  onSelect: (selection: ActivitySelection) => void;
  onOutput: (job: SessionJob) => void;
  onHistory: (agent: SessionSubagent) => void;
  onStop: (job: SessionJob) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const muted = text(fonts.tiny, { color: colors.textSecondary });
  if (activity === null) return <Text style={muted}>{busy ? "正在读取活动…" : "暂未读取活动"}</Text>;
  const { subagents, jobs } = activity;
  if (!subagents.length && !jobs.length && !activity.truncated) return <Text style={muted}>当前没有子代理或后台任务</Text>;
  // Keep nested agents beside their parents. Flat lists can put active agents first.
  const orderedAgents = subagents.some((agent) => agent.depth > 1) ? subagents : [...subagents].sort((left, right) =>
    Number(right.activity === "running") - Number(left.activity === "running"));
  const orderedJobs = [...jobs].sort((left, right) => Number(isLiveJob(right.status)) - Number(isLiveJob(left.status)));
  const card = { padding: 0, gap: 0, overflow: "hidden" } as const;
  const heading = text(fonts.tiny, { color: colors.textSecondary, weight: "600" });
  const code = text(fonts.tiny, { mono: true, color: colors.text });
  return <>
    {subagents.length > 0 && <>
      <Text accessibilityRole="header" style={heading}>{`子代理 ${subagents.length}`}</Text>
      <Card style={card}>
        {orderedAgents.map((agent, index) => {
          const expanded = selection?.kind === "agent" && selection.id === agent.id;
          const mode = AGENT_MODE_LABELS[agent.mode];
          const diagnostic = agent.diagnostic ? AGENT_DIAGNOSTICS[agent.diagnostic] : undefined;
          return <ActivityRow key={agent.id} kind="activity" label={agent.label?.trim() || agent.id} divider={index > 0}
            expanded={expanded} indent={Math.min(3, Math.max(0, agent.depth - 1)) * metrics.space.sm}
            status={<Badge label={AGENT_ACTIVITY_LABELS[agent.activity]} tone={agent.activity === "running" ? "running" : "idle"} />}
            onPress={() => onSelect({ kind: "agent", id: agent.id })}>
            <Text style={muted}>{diagnostic ? `${mode} · ${diagnostic}` : mode}</Text>
            {canReadHistory && agent.historyAvailable && <ActionButton label="查看记录" size="sm" disabled={busy}
              style={{ alignSelf: "flex-end", minHeight: 44 }} onPress={() => onHistory(agent)} />}
          </ActivityRow>;
        })}
      </Card>
    </>}
    {orderedJobs.length > 0 && <>
      <Text accessibilityRole="header" style={heading}>{`后台任务 ${orderedJobs.length}`}</Text>
      <Card style={card}>
        {orderedJobs.map((job, index) => {
          const expanded = selection?.kind === "job" && selection.id === job.id;
          const label = jobSummaryLabel(job);
          const preview = expanded ? output?.buffer?.plainText.slice(-4096) : undefined;
          return <ActivityRow key={job.id} kind="terminal" label={label} divider={index > 0} expanded={expanded}
            status={<JobStatusBadge status={job.status} />} onPress={() => onSelect({ kind: "job", id: job.id })}
            action={canStop && job.status === "running" ? <JobStopButton key={expanded ? "expanded" : "collapsed"}
              label={label} disabled={busy} onStop={() => onStop(job)} /> : undefined}>
            <Text style={muted}>{`${job.kind} · 输出 ${formatByteSize(job.output.total)}`}</Text>
            {job.progress ? <Text style={muted}>{job.progress}</Text> : null}
            {job.detail ? <Text style={muted}>{job.detail}</Text> : null}
            <ScrollView nestedScrollEnabled style={{ maxHeight: 90, backgroundColor: colors.bgRow, borderRadius: metrics.radius.chip }}
              contentContainerStyle={{ padding: metrics.space.sm }}>
              <Text selectable style={code}>{job.label}</Text>
            </ScrollView>
            {canReadOutput && <>
              <ScrollView nestedScrollEnabled style={{ maxHeight: 110, backgroundColor: colors.bgRow, borderRadius: metrics.radius.chip }}
                contentContainerStyle={{ padding: metrics.space.sm }}>
                <Text selectable style={preview ? code : muted}>
                  {preview || (output?.loading ? "正在读取任务输出…" : output?.error ? "暂时无法读取输出" : "暂无任务输出")}
                </Text>
              </ScrollView>
              <ActionButton label="查看完整输出" size="sm" disabled={busy} style={{ alignSelf: "flex-end", minHeight: 44 }} onPress={() => onOutput(job)} />
            </>}
          </ActivityRow>;
        })}
      </Card>
    </>}
    {activity.truncated && <Text style={muted}>宿主仅返回了部分活动</Text>}
  </>;
}

function ActivityRow({ kind, label, expanded, divider, indent = 0, status, action, onPress, children }: {
  kind: "activity" | "terminal";
  label: string;
  expanded: boolean;
  divider: boolean;
  indent?: number;
  status: ReactNode;
  action?: ReactNode;
  onPress: () => void;
  children: ReactNode;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <View style={{ borderTopWidth: divider ? 1 : 0, borderTopColor: colors.hairline }}>
    <View style={{ flexDirection: "row", alignItems: "center" }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={onPress}
        style={({ pressed }) => ({ flex: 1, minWidth: 0, minHeight: 48, flexDirection: "row", alignItems: "center",
          paddingLeft: metrics.space.md + indent, paddingRight: metrics.space.sm, gap: metrics.space.xs,
          backgroundColor: pressed ? colors.bgPill : "transparent" })}>
        <SessionActionIcon kind={kind} />
        <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "600", flex: 1, minWidth: 0 })}>{label}</Text>
        {status}
        <View style={{ transform: [{ rotate: expanded ? "180deg" : "0deg" }] }}>
          <ChevronDownIcon color={colors.textSecondary} />
        </View>
      </Pressable>
      {action}
    </View>
    {expanded && <View style={{ borderTopWidth: 1, borderTopColor: colors.hairline, padding: metrics.space.md, gap: metrics.space.sm }}>
      {children}
    </View>}
  </View>;
}
