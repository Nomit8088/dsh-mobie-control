import { useLayoutEffect, useSyncExternalStore } from "react";
import { AppState, Text, View } from "react-native";
import { ActionButton, text } from "../ui/codex/Primitives.tsx";
import { useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import type { PersonalAlerts } from "./alerts.ts";

export function AlertSettings({ alerts }: { alerts: PersonalAlerts }) {
  const colors = useCodexColors(), fonts = useCodexFonts();
  const settings = useSyncExternalStore(alerts.subscribe, alerts.getSettings);
  const current = settings.status;
  useLayoutEffect(() => {
    const listener = AppState.addEventListener("change", state => { if (state !== "active") alerts.leaveSettings(); });
    return () => { listener.remove(); alerts.leaveSettings(); };
  }, [alerts]);
  const enabled = current === "online" || current === "background" || current === "restricted";
  function change(mode: "online" | "background" | "off") {
    if (settings !== alerts.getSettings() || AppState.currentState !== "active") return;
    void alerts.configure(mode);
  }
  return <View style={{ gap: 6, paddingVertical: 8 }}>
    <Text style={text(fonts.body, { color: colors.text })}>本次连接的提醒</Text>
    <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.textSecondary })}>
      {current === "changing" ? "正在设置提醒。完成前离开此页会取消设置并关闭提醒。"
        : current === "stopping" ? "正在关闭提醒和后台保持…"
        : current === "stop-unknown" ? "尚未确认提醒和后台保持已停止。请重试关闭，或断开本次连接。"
        : current === "denied" ? "未获通知权限，请在系统设置中允许 Cetus 通知。"
        : current === "unavailable" ? "本次连接暂时无法发送提醒。"
        : !enabled ? "默认关闭。开启后，离开应用时可收到不含正文的动态提醒。"
        : current === "restricted" ? "系统限制后台运行，仅在连接仍在线时提醒。"
        : current === "background" ? "已开启后台保持。断网、系统回收或切换设备后提醒会停止。"
        : "在线提醒已开启。后台保持会显示常驻通知并增加耗电，断开后自动停止。"}
    </Text>
    <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
      {current === "changing" ? <ActionButton label="取消并关闭提醒" size="sm" onPress={() => change("off")} />
        : current === "stop-unknown" ? <ActionButton label="重试关闭提醒" size="sm" onPress={() => change("off")} />
        : current !== "stopping" && <ActionButton label={enabled ? "关闭提醒" : "开启在线提醒"} size="sm" onPress={() => change(enabled ? "off" : "online")} />}
      {enabled && <ActionButton label={current === "background" ? "停止后台保持" : "后台保持本次连接"} size="sm"
        onPress={() => change(current === "background" ? "online" : "background")} />}
    </View>
  </View>;
}
