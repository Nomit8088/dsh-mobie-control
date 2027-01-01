import { useEffect, useRef, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import type { DispatchPlan, DispatchWireTask } from "@dsh-mobile/protocol";
import { overnightLeave, overnightScope, overnightTasks } from "../../chat/overnight.ts";
import { currentApproval, pendingApprovalIds } from "../../chat/private-approval.ts";
import { useAppStore } from "../../store/AppStoreProvider.tsx";
import type { ActiveBotSessionSnapshot } from "../../store/bot-store.ts";
import { dispatchTaskStatus } from "../../store/private-dispatch.ts";
import { ShieldIcon, ChevronRightIcon } from "./icons.tsx";
import { ActionButton, text } from "./Primitives.tsx";
import { CodexSheet, SheetRow } from "./Sheet.tsx";
import { useCodexColors, useCodexFonts } from "./tokens.ts";

const marker = (scope: string) => `bot-overnight-v1.${scope}`;

export function OvernightCatchUp({ active, foreground, blocked, tasks, plans, onApproval, onTask, renderPlan }: {
  active: ActiveBotSessionSnapshot | null; foreground: boolean; blocked: boolean;
  tasks: readonly DispatchWireTask[]; plans?: Readonly<Record<string, DispatchPlan>>;
  onApproval(id: string): void; onTask(task: DispatchWireTask): void; renderPlan?(group: DispatchWireTask[], close: () => void): ReactNode;
}) {
  const { botStore, settingsStore } = useAppStore(state => state.deps);
  const colors = useCodexColors(), fonts = useCodexFonts();
  const scope = overnightScope(active);
  const latest = useRef<string | undefined>(undefined);
  const writes = useRef(Promise.resolve());
  const [recap, setRecap] = useState<{ owner: string; since: number }>();
  const close = () => setRecap(undefined);
  useEffect(() => {
    if (foreground && scope) latest.current = scope;
  }, [foreground, scope]);
  useEffect(() => {
    if (foreground || !latest.current) return;
    const owner = latest.current;
    const leftAt = Date.now();
    latest.current = undefined;
    close();
    writes.current = writes.current.then(async () => {
      const key = marker(owner);
      if (!overnightLeave(await settingsStore.get(key), owner, leftAt)) await settingsStore.set(key, `${owner}:${leftAt}`);
    }).catch(() => {});
  }, [foreground, settingsStore]);
  const recovery = active?.privateRecovery;
  useEffect(() => {
    if (!foreground || !scope || !recovery || blocked) return;
    let cancelled = false;
    writes.current = writes.current.then(async () => {
      const raw = await settingsStore.get(marker(scope));
      if (cancelled || !raw) return;
      const since = overnightLeave(raw, scope, Date.now());
      if (since && recovery.syncedAt >= since) setRecap({ owner: scope, since });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [foreground, scope, recovery, blocked, settingsStore]);
  useEffect(() => { if (blocked || scope !== recap?.owner) close(); }, [blocked, scope, recap?.owner]);

  const group = !blocked && foreground && scope && recap?.owner === scope ? overnightTasks(active, tasks, recap.since) : [];
  const turnId = group[0]?.source.turnId;
  const refreshed = useRef<typeof recap>(undefined);
  useEffect(() => {
    if (!botStore || !turnId || !group.length || !recap || refreshed.current === recap) return;
    refreshed.current = recap;
    // Only original coordinates are read. Lost decisions and deliveries never trigger a second submission.
    for (const task of group) {
      if (task.delivery === "accepted" || task.delivery === "queued" || task.delivery === "unknown") {
        void botStore.privateDispatch.inspectTask(task.dispatchId, task.attemptId, { silent: true });
      }
    }
    if (plans?.[turnId]) void botStore.privateDispatch.refreshPlan(turnId);
  }, [group, turnId, recap, plans, botStore]);
  if (!active || !turnId || !scope || !recap || !botStore) return null;
  const pending = pendingApprovalIds(active, []).flatMap(id => currentApproval(active, id) ?? [])
    .filter(card => card.source.spaceId === group[0]?.source.spaceId && card.source.contextId === group[0]?.source.contextId);
  const uncertain = group.every(t => t.freshness !== "current");
  const waiting = group.filter(t => t.freshness === "current" && t.result === "needs_user");
  const current = () => overnightScope(botStore.getSnapshot().active) === scope;
  const consume = () => {
    if (!current()) return;
    writes.current = writes.current.then(async () => {
      const key = marker(scope);
      if (await settingsStore.get(key) === `${scope}:${recap.since}`) await settingsStore.delete(key);
    }).catch(() => {});
  };
  return <CodexSheet title="离开期间" visible onShown={consume} onClose={close} bottomInset={0}>
    <View style={{ padding: 16, gap: 8 }}>
      {pending.length + waiting.length > 0 && <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>
        {pending.length + waiting.length} 项待处理
      </Text>}
      {pending.map(card => <SheetRow key={card.confirmId} title={card.title} note={card.target}
        icon={<ShieldIcon size={19} color={colors.textSecondary} />} trailing={<ChevronRightIcon />} onPress={() => {
          close();
          if (current() && pendingApprovalIds(botStore.getSnapshot().active, []).includes(card.confirmId)) onApproval(card.confirmId);
        }} />)}
      {waiting.map(task => <SheetRow key={task.attemptId} title={task.title} note={task.hostName}
        icon={<ShieldIcon size={19} color={colors.textSecondary} />} trailing={<ChevronRightIcon />}
        onPress={() => { close(); if (current()) onTask(task); }} />)}
      {uncertain ? <Text style={text(fonts.body, { color: colors.textSecondary })}>尚未核实最新状态，请恢复连接与授权。</Text>
        : renderPlan?.(group, close) ?? group.map(task => <SheetRow key={task.attemptId} title={task.title}
          note={`${task.hostName} · ${dispatchTaskStatus(task).liveLabel}`} onPress={() => { close(); if (current()) onTask(task); }} />)}
      <ActionButton label="返回应用" onPress={close} />
    </View>
  </CodexSheet>;
}
