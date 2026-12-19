import type { SessionActivityValue, SessionJob, SessionSubagent } from "@dsh-mobile/protocol";
import { Pressable, ScrollView, Text, View } from "react-native";

import { JobStatusBadge, JobStopButton } from "./ActivityDetailViews.tsx";
import { jobSummaryLabel } from "./activity-helpers.ts";
import { ChevronRightIcon } from "./icons.tsx";
import { Badge, ListRow, text } from "./Primitives.tsx";
import { SessionActionIcon } from "./SessionActionIcon.tsx";
import { formatByteSize } from "./session-progress.ts";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export type ActivityTab = "agents" | "jobs";
export type ActivitySelection = { kind: "agent"; agent: SessionSubagent } | { kind: "job"; job: SessionJob };

export const AGENT_ACTIVITY_LABELS: Record<SessionSubagent["activity"], string> = {
  running: "运行中", inactive: "未运行", unknown: "状态未知",
};
const AGENT_MODE_LABELS: Record<SessionSubagent["mode"], string> = {
  "one-shot": "单次子代理", continuable: "可接续", external: "外部任务", unknown: "类型未知",
};
const AGENT_DIAGNOSTICS: Record<NonNullable<SessionSubagent["diagnostic"]>, string> = {
  corrupt: "记录损坏", unsupported: "记录格式不受支持", unavailable: "当前无法读取",
};

export function agentDescription(agent: SessionSubagent): string {
  const mode = AGENT_MODE_LABELS[agent.mode];
  return agent.diagnostic ? `${mode} · ${AGENT_DIAGNOSTICS[agent.diagnostic]}` : mode;
}

export function isLiveJob(status: SessionJob["status"]): boolean {
  return status === "running" || status === "stopping";
}

export function SessionActivityList({ activity, tab, onTab, canStop, busy, onSelect, onStop }: {
  activity: SessionActivityValue | null;
  tab: ActivityTab;
  onTab: (tab: ActivityTab) => void;
  canStop: boolean;
  busy: boolean;
  onSelect: (selection: ActivitySelection) => void;
  onStop: (job: SessionJob) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const muted = text(fonts.small, { color: colors.textSecondary });
  const label = text(fonts.body, { color: colors.text, weight: "600" });
  const { subagents = [], jobs = [] } = activity ?? {};
  const orderedAgents = subagents.some((agent) => agent.depth > 1) ? subagents : [...subagents].sort((a, b) =>
    Number(b.activity === "running") - Number(a.activity === "running"));
  const orderedJobs = [...jobs].sort((a, b) => Number(isLiveJob(b.status)) - Number(isLiveJob(a.status)));
  const row = { flexDirection: "row", alignItems: "center", gap: metrics.space.sm, paddingHorizontal: metrics.space.sm } as const;
  const empty = tab === "agents" ? (activity?.support.subagents ? "当前没有子代理" : "此电脑不支持查看子代理")
    : (activity?.support.jobs ? "当前没有后台任务" : "此电脑不支持查看后台任务");
  return <>
    <View accessibilityRole="tablist" style={{ flexDirection: "row", borderBottomWidth: 1, borderBottomColor: colors.hairline }}>
      {(["agents", "jobs"] as const).map((key) => <Pressable key={key} accessibilityRole="tab" accessibilityState={{ selected: tab === key }}
        onPress={() => onTab(key)} style={{ flex: 1, minHeight: 44, alignItems: "center", justifyContent: "center",
          borderBottomWidth: 2, borderBottomColor: tab === key ? colors.text : "transparent" }}>
        <Text style={tab === key ? label : muted}>{key === "agents" ? "子代理" : "后台任务"}{activity ? ` ${key === "agents" ? subagents.length : jobs.length}` : ""}</Text>
      </Pressable>)}
    </View>
    <ScrollView key={tab} style={{ flex: 1 }} contentContainerStyle={{ padding: metrics.space.md }}>
      {!activity ? <Text style={muted}>{busy ? "正在读取活动…" : "暂未读取活动"}</Text>
        : tab === "agents" && subagents.length ? orderedAgents.map((agent) =>
          <ListRow key={agent.id} style={{ ...row, paddingLeft: metrics.space.sm * Math.min(4, Math.max(1, agent.depth)) }}
            onPress={() => onSelect({ kind: "agent", agent })}>
            <SessionActionIcon kind="activity" />
            <View style={{ flex: 1, gap: 3 }}>
              <Text numberOfLines={1} style={label}>{agent.label?.trim() || agent.id}</Text>
              <Text style={muted}>{agentDescription(agent)}</Text>
            </View>
            <Badge label={AGENT_ACTIVITY_LABELS[agent.activity]} tone={agent.activity === "running" ? "running" : "idle"} />
            <ChevronRightIcon color={colors.textSecondary} />
          </ListRow>)
        : tab === "jobs" && jobs.length ? orderedJobs.map((job) => <View key={job.id} style={{ flexDirection: "row", alignItems: "center",
          borderBottomWidth: 1, borderBottomColor: colors.hairline }}>
          <ListRow style={{ ...row, flex: 1 }} divider={false} onPress={() => onSelect({ kind: "job", job })}>
            <SessionActionIcon kind="terminal" />
            <View style={{ flex: 1, gap: 3 }}>
              <Text numberOfLines={1} style={label}>{jobSummaryLabel(job)}</Text>
              <Text numberOfLines={2} style={muted}>{job.progress || job.detail || `${job.kind} · 输出 ${formatByteSize(job.output.total)}`}</Text>
            </View>
            <JobStatusBadge status={job.status} />
            <ChevronRightIcon color={colors.textSecondary} />
          </ListRow>
          {canStop && job.status === "running" && <JobStopButton label={jobSummaryLabel(job)} disabled={busy} onStop={() => onStop(job)} />}
        </View>) : !activity.truncated && <Text style={muted}>{empty}</Text>}
      {activity?.truncated && <Text style={muted}>宿主仅返回了部分活动</Text>}
    </ScrollView>
  </>;
}
