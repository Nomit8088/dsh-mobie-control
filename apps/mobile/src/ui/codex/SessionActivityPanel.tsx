/** Mounted only by ChatScreen; no work is started from home or settings. */
import { useEffect, useState } from "react";
import { AppState, Keyboard } from "react-native";

import { useAppStore } from "../../store/AppStoreProvider.tsx";
import { jobEntry, jobOutputNote, subagentEntry } from "./activity-view-model.ts";
import { SessionActivitySheet, SessionActivityStrip, type ActivityDetailView, type ActivityEntry } from "./SessionActivity.tsx";

export function SessionActivityPanel({ compact = false }: { compact?: boolean }) {
  const phase = useAppStore((s) => s.phase);
  const activity = useAppStore((s) => s.sessionActivity);
  const agentDetail = useAppStore((s) => s.subagentDetail);
  const jobDetail = useAppStore((s) => s.jobDetail);
  const refresh = useAppStore((s) => s.refreshSessionActivity);
  const openAgent = useAppStore((s) => s.openSubagentDetail);
  const refreshAgent = useAppStore((s) => s.refreshSubagentDetail);
  const loadOlder = useAppStore((s) => s.loadOlderSubagentHistory);
  const closeAgent = useAppStore((s) => s.closeSubagentDetail);
  const openJob = useAppStore((s) => s.openJobDetail);
  const refreshOutput = useAppStore((s) => s.refreshJobOutput);
  const closeJob = useAppStore((s) => s.closeJobDetail);
  const cancelJob = useAppStore((s) => s.cancelActivityJob);
  const [visible, setVisible] = useState(false);
  const [tab, setTab] = useState<"subagent" | "job">("subagent");
  const [selected, setSelected] = useState<ActivityEntry | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number>();
  const online = phase.kind === "ready";
  const value = activity.value;
  const agents = value?.subagents.map(subagentEntry) ?? [];
  const jobs = value?.jobs.map(jobEntry) ?? [];
  const supported = activity.status !== "unsupported";

  useEffect(() => {
    if (activity.status === "ready") setUpdatedAt(Date.now());
  }, [activity.value, activity.status]);

  // One foreground loop, no overlapping requests; details are read only while open.
  useEffect(() => {
    if (!online || !supported) return;
    let active = true;
    let busy = false;
    const tick = async () => {
      if (!active || busy || AppState.currentState !== "active") return;
      busy = true;
      try {
        await refresh();
        if (!active || !visible || AppState.currentState !== "active") return;
        if (agentDetail !== null) await refreshAgent();
        else if (jobDetail !== null) await refreshOutput();
      } finally { busy = false; }
    };
    void tick();
    const timer = setInterval(() => { void tick(); }, 5000);
    const subscription = AppState.addEventListener("change", (next) => { if (next === "active") void tick(); });
    return () => { active = false; clearInterval(timer); subscription.remove(); };
  }, [online, supported, visible, agentDetail?.subagentId, jobDetail?.jobId, refresh, refreshAgent, refreshOutput]);

  function backToList() {
    closeAgent();
    closeJob();
    setSelected(null);
  }
  function close() {
    setVisible(false);
    backToList();
  }
  function select(kind: "subagent" | "job", entry: ActivityEntry) {
    setSelected(entry);
    if (kind === "subagent") {
      closeJob();
      void openAgent(entry.id);
    } else {
      closeAgent();
      void openJob(entry.id);
    }
  }
  function refreshVisible() {
    void refresh();
    if (agentDetail !== null) void refreshAgent();
    else if (jobDetail !== null) void refreshOutput();
  }

  let detail: ActivityDetailView | null = null;
  if (agentDetail !== null && selected !== null) {
    const entry = agents.find((item) => item.id === agentDetail.subagentId) ?? selected;
    detail = {
      kind: "subagent", entry,
      loading: agentDetail.status === "loading" || agentDetail.loadingOlder,
      error: agentDetail.error ?? (agentDetail.status === "unsupported" ? "这台电脑暂不支持读取子代理对话。" : undefined),
      items: agentDetail.chat?.items ?? [],
      hasMore: agentDetail.chat?.hasMore ?? false,
      historyNote: agentDetail.truncated ? "部分记录受显示上限限制；如有更早消息，可继续向前加载。" : undefined,
    };
  } else if (jobDetail !== null && selected !== null) {
    const entry = jobDetail.value?.job ? jobEntry(jobDetail.value.job) : jobs.find((item) => item.id === jobDetail.jobId) ?? selected;
    const job = value?.jobs.find((item) => item.id === jobDetail.jobId) ?? jobDetail.value?.job;
    detail = {
      kind: "job", entry,
      loading: jobDetail.status === "loading",
      error: jobDetail.error,
      output: jobDetail.value?.chunks.map((chunk) => `${chunk.gapBefore ? "\n（部分输出未保留）\n" : ""}${chunk.text}`).join("") ?? "",
      outputNote: [jobOutputNote(jobDetail.value, value?.support.jobOutput === true),
        jobDetail.cancelStatus === "requested" && job?.status === "running" ? "停止请求已发送，等待电脑端更新任务状态。" : undefined].filter(Boolean).join(" ") || undefined,
      canStop: value?.support.jobKill === true && job?.status === "running" && jobDetail.cancelStatus !== "requested",
      stopping: jobDetail.cancelling || job?.status === "stopping",
    };
  }

  const error = value?.truncated ? [activity.error, "活动较多，仅显示部分条目。"].filter(Boolean).join(" ") : activity.error;
  return <>
    <SessionActivityStrip compact={compact} agents={agents} jobs={jobs} loading={activity.status === "loading"}
      online={online} supported={supported} error={activity.error} onPress={() => { Keyboard.dismiss(); setVisible(true); }} />
    <SessionActivitySheet visible={visible} onClose={close} tab={tab} onTab={(next) => { backToList(); setTab(next); }}
      agents={agents} jobs={jobs} online={online} supported={supported}
      agentsSupported={value?.support.subagents ?? supported} jobsSupported={value?.support.jobs ?? supported}
      loading={activity.status === "loading"} error={error} detail={detail} updatedAt={updatedAt}
      onSelect={select} onBack={backToList} onRefresh={refreshVisible} onLoadOlder={() => void loadOlder()}
      onStop={() => { if (jobDetail !== null) void cancelJob(jobDetail.jobId); }} />
  </>;
}
