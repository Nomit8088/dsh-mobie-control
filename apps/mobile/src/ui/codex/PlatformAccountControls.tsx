import { useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { FONT_SCALE_FACTORS } from "../../theme/neumorphism.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import type { PlatformOverlay, PlatformOverlayState } from "../../agent/platform-overlay.ts";
import { ActionButton, text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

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

export function PlatformSignOutSheet({ onClose, onConfirm }: { onClose: () => void; onConfirm: () => void }) {
  const colors = useCodexColors();
  const fontScale = FONT_SCALE_FACTORS[useTheme().settings.fontScale];
  return <CodexSheet visible title="退出登录？" bottomInset={12} onClose={onClose}>
    <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
      <Text style={text(metrics.font.small * fontScale, { color: colors.textSecondary })}>退出后，本机的电脑连接和提醒将停止。</Text>
      <View style={{ flexDirection: "row", justifyContent: "flex-end", flexWrap: "wrap", gap: metrics.space.sm }}>
        <ActionButton label="取消" onPress={onClose} style={{ backgroundColor: "transparent" }} />
        <ActionButton label="退出登录" variant="danger" onPress={onConfirm} />
      </View>
    </View>
  </CodexSheet>;
}
