import { useState, useSyncExternalStore, type ReactNode } from "react";
import { Text, View } from "react-native";
import { BusyIndicator } from "./codex/Motion.tsx";
import type { PlatformAccountClient } from "../agent/platform-account.ts";
import type { PlatformOverlay } from "../agent/platform-overlay.ts";
import {
  PLATFORM_ADMISSION_PROGRESS,
  canResumePlatformHome,
  platformStartupProgress,
} from "../agent/platform-admission-policy.ts";
import type { PlatformRecentSessions } from "../store/platform-recent.ts";
import type { BotCache } from "../store/bot-cache.ts";
import { PlatformEntryPage } from "./PlatformEntryPage.tsx";
import { ActionButton, Card, text } from "./codex/Primitives.tsx";
import { failureLabel } from "./codex/platform-account-view.ts";
import { metrics, useCodexColors, useCodexFonts } from "./codex/tokens.ts";

export { canResumePlatformHome, platformStartupProgress };

const noSubscription = () => () => {};

export function PlatformAdmission({ client, overlay, recent, botCache, openConnections, children }: {
  client: PlatformAccountClient;
  overlay: PlatformOverlay;
  recent?: PlatformRecentSessions | undefined;
  botCache?: BotCache | undefined;
  openConnections?: () => void;
  children: ReactNode;
}) {
  const phase = useSyncExternalStore(overlay.subscribe, overlay.getSnapshot);
  const approvedRegistration = useSyncExternalStore(overlay.subscribe, overlay.getApprovedRegistration);
  const cachedHosts = useSyncExternalStore(recent?.subscribe ?? noSubscription, () => Boolean(recent?.getSnapshot().hosts.length));
  const cachedBots = useSyncExternalStore(botCache?.subscribe ?? noSubscription, () => Boolean(botCache?.getSnapshot().bots.length));
  const [previouslyConnected] = useState(() => client.getScope() !== null);
  const [admitted, setAdmitted] = useState(false);
  const [pendingAction, setPendingAction] = useState<"register" | "logout" | null>(null);
  const [error, setError] = useState("");
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const hasApproved = approvedRegistration !== null;
  const admittedNow = canResumePlatformHome(phase, cachedHosts || cachedBots || previouslyConnected, hasApproved);
  const recovering = phase === "retrying" || phase === "enrolling" || phase === "reporting";
  if ((phase === "approved" || phase === "ready") && !admitted) setAdmitted(true);
  if (admitted && phase !== "approved" && phase !== "ready" && !recovering) setAdmitted(false);
  if (admittedNow || (recovering && admitted)) {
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
  const status = PLATFORM_ADMISSION_PROGRESS[phase];

  return (
    <PlatformEntryPage title="手机接入">
      <View style={{ gap: metrics.space.md }}>
        <Card style={{ padding: metrics.space.xl, gap: metrics.space.sm }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
            <View importantForAccessibility="no-hide-descendants" style={{ width: 20, alignItems: "center" }}>
              {status.indicator === "progress" ? <BusyIndicator size="small" color={colors.textSecondary} /> : (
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
        {openConnections && <ActionButton label="连接与设备" disabled={busy} onPress={openConnections} />}
        <ActionButton label={pendingAction === "logout" ? "正在退出…" : "退出平台账号"}
          disabled={busy} onPress={() => void action(false)} style={{ backgroundColor: "transparent" }} />
      </View>
    </PlatformEntryPage>
  );
}
