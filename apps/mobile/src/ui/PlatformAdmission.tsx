import { useState, useSyncExternalStore, type ReactNode } from "react";
import { Text, View } from "react-native";
import type { PlatformAccountClient } from "../agent/platform-account.ts";
import type { PlatformOverlay, PlatformOverlayState } from "../agent/platform-overlay.ts";
import { ActionButton, text } from "./codex/Primitives.tsx";
import { metrics, useCodexColors } from "./codex/tokens.ts";
import { failureLabel } from "./codex/platform-account-view.ts";

const progress: Record<PlatformOverlayState, string> = {
  idle: "正在查询手机登记", unregistered: "登记此手机后，管理员可以为你分配实例。",
  pending: "登记已提交，等待管理员审核。", blocked: "此手机暂时无法接入，请联系管理员核对登记和网络状态。",
  enrolling: "正在连接托管网络", reporting: "正在确认网络节点", ready: "手机已就绪", retrying: "暂时无法确认接入状态，正在重试。",
};

export function PlatformAdmission({ client, overlay, children }: { client: PlatformAccountClient; overlay: PlatformOverlay; children: ReactNode }) {
  const phase = useSyncExternalStore(overlay.subscribe, overlay.getSnapshot);
  const [admitted, setAdmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const colors = useCodexColors();
  // Preserve an established lease across a transient control-plane outage. A confirmed
  // registration loss immediately unmounts the previous instance and its navigation.
  const allowed = phase === "ready" || (admitted && phase === "retrying");
  if (admitted !== allowed) setAdmitted(allowed);
  if (allowed) return <>{children}</>;
  const action = async (register: boolean) => {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const result = register ? await client.registerPhone({}) : await client.logout();
      if (!result.ok) setError(failureLabel(result, register ? "手机登记" : "退出登录"));
      overlay.refresh();
    } catch { setError("操作未完成，请重试"); }
    finally { setBusy(false); }
  };
  return <View style={{ flex: 1, justifyContent: "center", padding: metrics.space.xl, gap: metrics.space.md, backgroundColor: colors.bg }}>
    <Text style={text(metrics.font.header, { color: colors.text, weight: "600" })}>手机接入</Text>
    <Text accessibilityLiveRegion="polite" style={text(metrics.font.body, { color: colors.textSecondary })}>{progress[phase]}</Text>
    {phase === "unregistered" && <ActionButton label="登记此手机" variant="primary" disabled={busy} onPress={() => void action(true)} />}
    {phase !== "unregistered" && <ActionButton label="刷新状态" disabled={busy} onPress={() => overlay.refresh()} />}
    {error ? <Text accessibilityLiveRegion="polite" style={{ color: colors.text }}>{error}</Text> : null}
    <ActionButton label="退出平台账号" disabled={busy} onPress={() => void action(false)} />
  </View>;
}
