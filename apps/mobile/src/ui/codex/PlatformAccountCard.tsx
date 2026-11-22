import { useEffect, useState, useSyncExternalStore } from "react";
import { Text } from "react-native";
import type { PlatformAccountClient } from "../../agent/platform-account.ts";
import type { PlatformOverlay, PlatformOverlayState } from "../../agent/platform-overlay.ts";
import type { PluginClipboard } from "../../contracts/plugin-interactions.ts";
import { ActionButton, Card, text } from "./Primitives.tsx";
import { diagnosticLines, failureLabel } from "./platform-account-view.ts";
import { metrics, useCodexColors } from "./tokens.ts";
import { usePlatformAction } from "./usePlatformAction.ts";

export const overlayLabels: Record<PlatformOverlayState, string> = {
  idle: "正在检查手机登记", unregistered: "此手机尚未登记", pending: "手机已登记，等待管理员批准",
  blocked: "此设备的托管网络已受限，请联系管理员", enrolling: "登记已批准，正在加入托管网络",
  reporting: "正在向平台确认网络状态", ready: "手机已登记，托管网络就绪", retrying: "正在重试托管网络连接",
};
const noSubscription = () => () => {};
const unavailable = () => null;

export function useOverlayState(overlay?: PlatformOverlay) {
  return useSyncExternalStore<PlatformOverlayState | null>(overlay?.subscribe ?? noSubscription, overlay?.getSnapshot ?? unavailable);
}

export function PlatformAccountCard({ client, overlay, clipboard }: {
  client: PlatformAccountClient; overlay?: PlatformOverlay | undefined; clipboard?: PluginClipboard | undefined;
}) {
  const colors = useCodexColors();
  const phase = useOverlayState(overlay);
  const session = useSyncExternalStore(client.subscribeSession, client.getAuthorizedSession);
  const { busy, notice, run } = usePlatformAction(client);
  const [diagnostics, setDiagnostics] = useState(false);
  const timeline = useSyncExternalStore(client.subscribeRequestTimeline, client.getRequestTimeline);
  const lines = diagnosticLines(timeline);
  useEffect(() => () => clipboard?.retire(), [clipboard]);
  const title = text(metrics.font.body, { color: colors.text, weight: "600" });
  const muted = text(metrics.font.small, { color: colors.textSecondary });
  return <Card style={{ gap: metrics.space.md }}>
    <Text style={title}>平台账号</Text><Text selectable style={muted}>{session?.accountId}</Text>
    <Text style={title}>托管网络</Text><Text accessibilityLiveRegion="polite" style={muted}>{phase ? overlayLabels[phase] : "托管网络服务不可用"}</Text>
    {phase === "unregistered" && <ActionButton label="登记此手机" variant="primary" disabled={busy} onPress={() => run(async signal => {
      const result = await client.registerPhone({ signal });
      if (!result.ok) return failureLabel(result, "登记手机");
      if (!signal.aborted) overlay?.refresh();
    })} />}
    {overlay && <ActionButton label="刷新托管网络状态" onPress={() => overlay.refresh({ recover: true })} disabled={busy} />}
    <ActionButton size="sm" label={diagnostics ? "收起平台诊断" : "查看平台诊断"} onPress={() => setDiagnostics(!diagnostics)} />
    {diagnostics && <>
      <Text selectable style={muted}>{lines.join("\n") || "暂无平台请求记录"}</Text>
      {clipboard && <ActionButton size="sm" label="复制诊断" disabled={busy || !lines.length} onPress={() => run(async () => {
        await clipboard.copy(lines.join("\n"), Date.now() + 3000);
        return "诊断已复制";
      })} />}
    </>}
    <ActionButton size="sm" variant="danger" label="退出平台账号" disabled={busy} onPress={() => run(async signal => {
      const result = await client.logout({ signal });
      if (!result.ok) return failureLabel(result, "退出账号");
    })} />
    {!!notice && <Text accessibilityLiveRegion="polite" style={muted}>{notice}</Text>}
  </Card>;
}
