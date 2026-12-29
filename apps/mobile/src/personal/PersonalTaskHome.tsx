import { useEffect, useRef, useState, type ReactNode } from "react";
import { AppState, Pressable, ScrollView, Text, View } from "react-native";
import type { HomeTask, HomeTaskSnapshot } from "../store/home-tasks.ts";
import { GlobalInboxSheet } from "../ui/codex/GlobalInboxSheet.tsx";
import { TaskRow, taskView } from "../ui/codex/HomeTaskSummary.tsx";
import { ChevronRightIcon, MonitorIcon } from "../ui/codex/icons.tsx";
import { ListRow, text } from "../ui/codex/Primitives.tsx";
import { useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import type { OperationRecord } from "./operations.ts";
import type { PersonalWorkbench, Session } from "./workbench.ts";

const empty: HomeTaskSnapshot = { sources: [], items: [] };

/** The original session owns the decision. This page holds only a transient, read-only projection. */
export function PersonalTaskHome({ bench, sessions, operations, visible, run, children }: {
  bench: PersonalWorkbench; sessions: Session[]; operations: OperationRecord[]; visible: boolean;
  run: (job: () => Promise<unknown>) => Promise<void>; children: ReactNode;
}) {
  const colors = useCodexColors(), fonts = useCodexFonts();
  const [center, setCenter] = useState(false);
  const [foreground, setForeground] = useState(AppState.currentState === "active");
  const [request, setRequest] = useState(0);
  const [result, setResult] = useState<{ sessions: Session[]; operations: OperationRecord[]; snapshot: HomeTaskSnapshot }>();
  const [busy, setBusy] = useState(false);
  const active = foreground && visible;
  const refresh = () => setRequest(n => n + 1);
  useEffect(() => {
    const listener = AppState.addEventListener("change", phase => {
      if (phase !== "active") { bench.clearHomeTasks(); setResult(undefined); }
      setForeground(phase === "active");
    });
    return () => listener.remove();
  }, [bench]);
  useEffect(() => {
    setResult(undefined);
    if (!active || !sessions.length) { setBusy(false); return; }
    let current = true;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    setBusy(true);
    void bench.readHomeTasks().then(snapshot => {
      if (!current || AppState.currentState !== "active") return;
      const until = (snapshot.sources[0]?.checkedAt ?? Date.now()) + 90_000;
      function showFresh() {
        const now = Date.now();
        if (!current || AppState.currentState !== "active") return;
        if (until <= now) { bench.clearHomeTasks(); setResult(undefined); return; }
        const items = snapshot.items.filter(row => row.expiresAt === undefined || row.expiresAt > now);
        setResult({ sessions, operations, snapshot: { items, sources: snapshot.sources.map(source => ({ ...source, items })) } });
        const next = items.reduce((limit, row) => Math.min(limit, row.expiresAt ?? Infinity), until);
        timeout = setTimeout(showFresh, next - now);
      }
      showFresh();
    }).catch(() => {}).finally(() => { if (current) setBusy(false); });
    return () => { current = false; clearTimeout(timeout); bench.clearHomeTasks(); };
  }, [bench, sessions, operations, request, active]);

  const snapshot = active && result?.sessions === sessions && result.operations === operations ? result.snapshot : empty;
  const view = taskView(snapshot);
  const opening = useRef(false);
  const open = (item: HomeTask) => {
    if (opening.current || !active || AppState.currentState !== "active" || !snapshot.items.includes(item)) return;
    void run(async () => {
      opening.current = true;
      try { await bench.openHomeTask(item); }
      finally { opening.current = false; refresh(); }
    });
  };
  const running = new Set(view.groups.running.flatMap(row => row.origin.kind === "host" ? [row.origin.sessionId] : []));
  const heading = text(fonts.title, { color: colors.text, weight: "700" });
  const hint = text(fonts.small, { color: colors.textSecondary });
  return <>
    {visible && <ScrollView contentContainerStyle={{ padding: 16, gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text accessibilityRole="header" style={heading}>我的电脑</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="全部任务" onPress={() => { setCenter(true); if (!busy && !result) refresh(); }}
          style={{ flexDirection: "row", minHeight: 44, alignItems: "center", gap: 4 }}>
          <Text style={text(fonts.small, { color: colors.replyActionInk })}>全部任务</Text><ChevronRightIcon color={colors.replyActionInk} />
        </Pressable>
      </View>
      <View style={{ flexDirection: "row", gap: 12, alignItems: "center" }}>
        <MonitorIcon size={22} color={colors.v2Green} />
        <View style={{ flex: 1 }}><Text style={heading}>{bench.client.binding.name}</Text>
          <Text style={hint}>{`个人直连 · 已授权 ${sessions.length} 个会话`}</Text></View>
      </View>
      <Text style={hint}>{busy ? "正在核实任务…" : !result ? "任务暂未核实，可从全部任务刷新。" : "部分可用 · 仅显示获权待办和已知运行状态"}</Text>
      {!!view.groups.todo.length && <Text accessibilityRole="header" style={heading}>需要你处理</Text>}
      {view.groups.todo.slice(0, 2).map(item => <TaskRow key={item.key} item={item} tone={view.tone(item)} openingKey={null} onPress={() => open(item)} />)}
      <Text accessibilityRole="header" style={heading}>授权会话</Text>
      {sessions.map(s => <ListRow key={s.sessionId} onPress={() => void run(() => bench.open(s.sessionId))}>
        <Text style={text(fonts.body, { color: colors.text })}>{s.title}</Text>
        <Text style={hint}>{[running.has(s.sessionId) && "执行中", s.canSend ? "可发送" : "只读", s.sessionId].filter(Boolean).join(" · ")}</Text>
      </ListRow>)}
      {children}
    </ScrollView>}
    <GlobalInboxSheet visible={active && center} bottomInset={0} snapshot={snapshot} busy={busy} botOnly={false} openingKey={null}
      onOpenItem={open} onRefresh={refresh} onClose={() => setCenter(false)} />
  </>;
}
