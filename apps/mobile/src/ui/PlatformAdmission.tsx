import { useState, useSyncExternalStore, type ReactNode } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import type { PlatformAccountClient } from "../agent/platform-account.ts";
import type { PlatformOverlay, PlatformOverlayState } from "../agent/platform-overlay.ts";
import type { PlatformRecentSessions } from "../store/platform-recent.ts";
import { PlatformEntryPage } from "./PlatformEntryPage.tsx";
import { ActionButton, Card, text } from "./codex/Primitives.tsx";
import { failureLabel } from "./codex/platform-account-view.ts";
import { metrics, useCodexColors, useCodexFonts } from "./codex/tokens.ts";

const progress: Record<PlatformOverlayState, {
  title: string;
  detail?: string;
  indicator: "progress" | "textSecondary" | "warn" | "danger" | "online";
}> = {
  idle: { title: "正在查询手机登记", indicator: "progress" },
  unregistered: { title: "尚未登记", detail: "登记此手机后，管理员可以为你分配实例。", indicator: "textSecondary" },
  pending: { title: "等待管理员审核", detail: "登记已提交。审核通过后，Cetus 会自动连接托管网络。", indicator: "warn" },
  blocked: { title: "手机暂时无法接入", detail: "请联系管理员核对登记和网络状态。", indicator: "danger" },
  enrolling: { title: "正在连接托管网络", indicator: "progress" },
  reporting: { title: "正在确认网络节点", indicator: "progress" },
  ready: { title: "手机已就绪", indicator: "online" },
  retrying: { title: "正在重试接入", detail: "暂时无法确认接入状态。", indicator: "progress" },
};

export function canResumePlatformHome(phase: PlatformOverlayState, hasPriorConnection: boolean): boolean {
  return phase === "ready" || (hasPriorConnection && (phase === "idle" || phase === "retrying" || phase === "enrolling" || phase === "reporting"));
}

export function platformStartupProgress(phase: PlatformOverlayState, hasPriorConnection: boolean): string | null {
  if (canResumePlatformHome(phase, hasPriorConnection)) return null;
  return phase === "idle" || phase === "enrolling" || phase === "reporting" ? progress[phase].title : null;
}

const noSubscription = () => () => {};

export function PlatformAdmission({ client, overlay, recent, children }: {
  client: PlatformAccountClient; overlay: PlatformOverlay; recent?: PlatformRecentSessions | undefined; children: ReactNode;
}) {
  const phase = useSyncExternalStore(overlay.subscribe, overlay.getSnapshot);
  const cached = useSyncExternalStore(recent?.subscribe ?? noSubscription, () => Boolean(recent?.getSnapshot().hosts.length));
  const [previouslyConnected] = useState(() => client.getScope() !== null);
  const [admitted, setAdmitted] = useState(false);
  const [pendingAction, setPendingAction] = useState<"register" | "logout" | null>(null);
  const [error, setError] = useState("");
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const recovering = phase === "retrying" || phase === "enrolling" || phase === "reporting";
  if (phase === "ready" && !admitted) setAdmitted(true);
  if (admitted && phase !== "ready" && !recovering) setAdmitted(false);
  if (canResumePlatformHome(phase, cached || previouslyConnected) || (recovering && admitted)) {
    return <>{children}</>;
  }

  const busy = pendingAction !== null;
  const action = async (register: boolean) => {
    if (busy) return;
    setPendingAction(register ? "register" : "logout");
    setError("");
    try {
      const result = register ? await client.registerPhone({}) : await client.logout();
      if (!result.ok) setError(failureLabel(result, register ? "手机登记" : "退出登录"));
      overlay.refresh();
    } catch { setError("操作未完成，请重试"); }
    finally { setPendingAction(null); }
  };
  const status = progress[phase];

  return (
    <PlatformEntryPage title="手机接入">
      <View style={{ gap: metrics.space.md }}>
        <Card style={{ padding: metrics.space.xl, gap: metrics.space.sm }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
            <View importantForAccessibility="no-hide-descendants" style={{ width: 20, alignItems: "center" }}>
              {status.indicator === "progress" ? <ActivityIndicator size="small" color={colors.textSecondary} /> : (
                <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors[status.indicator] }} />
              )}
            </View>
            <Text accessibilityLiveRegion="polite" style={text(fonts.title, { color: colors.text, weight: "600", flex: 1 })}>
              {status.title}
            </Text>
          </View>
          {status.detail && <Text style={text(fonts.body, { color: colors.textSecondary })}>{status.detail}</Text>}
        </Card>
        {error ? (
          <Text accessibilityRole="alert" accessibilityLiveRegion="polite"
            style={text(fonts.small, { color: colors.danger, backgroundColor: colors.dangerSoft, borderRadius: 10, padding: metrics.space.md })}>
            {error}
          </Text>
        ) : null}
        {phase === "unregistered" ? (
          <ActionButton label={pendingAction === "register" ? "正在登记…" : "登记此手机"}
            variant="primary" disabled={busy} onPress={() => void action(true)} />
        ) : (
          <ActionButton label="刷新状态" disabled={busy} onPress={() => overlay.refresh()} />
        )}
        <ActionButton label={pendingAction === "logout" ? "正在退出…" : "退出平台账号"}
          disabled={busy} onPress={() => void action(false)} style={{ backgroundColor: "transparent" }} />
      </View>
    </PlatformEntryPage>
  );
}
