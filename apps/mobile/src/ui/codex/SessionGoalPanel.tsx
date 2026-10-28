/** Scope-bound goal controls for the active remote session. */
import { useEffect } from "react";
import { AppState } from "react-native";
import { useAppStore } from "../../store/AppStoreProvider.tsx";
import { SessionGoal } from "./SessionGoal.tsx";

export function SessionGoalPanel() {
  const phase = useAppStore((s) => s.phase);
  const host = useAppStore((s) => s.currentHostId);
  const sessionId = useAppStore((s) => s.activeSessionId);
  const goal = useAppStore((s) => s.goalState);
  const canRead = useAppStore((s) => s.goalReadCapability);
  const canManage = useAppStore((s) => s.goalCapability);
  const loading = useAppStore((s) => s.goalLoading);
  const busy = useAppStore((s) => s.goalBusy);
  const action = useAppStore((s) => s.goalAction);
  const error = useAppStore((s) => s.goalError);
  const refresh = useAppStore((s) => s.refreshGoal);
  const mutate = useAppStore((s) => s.mutateGoal);
  const online = phase.kind === "ready";
  const generation = online ? phase.generation : phase.kind;
  useEffect(() => {
    if (!online || !canRead || sessionId === null) return;
    const tick = () => { if (AppState.currentState === "active") void refresh(); };
    tick();
    const timer = setInterval(tick, 5000);
    const foreground = AppState.addEventListener("change", (state) => { if (state === "active") tick(); });
    return () => { clearInterval(timer); foreground.remove(); };
  }, [online, canRead, host, sessionId, generation, refresh]);
  if (!goal) return null;
  return <SessionGoal key={`${host}:${generation}:${sessionId}:${goal.id ?? "legacy"}`} goal={goal}
    online={online} canRead={canRead} canManage={canManage} loading={loading} busy={busy} action={action}
    {...(error === undefined ? {} : { error })} onRefresh={() => void refresh()} onAction={mutate} />;
}
