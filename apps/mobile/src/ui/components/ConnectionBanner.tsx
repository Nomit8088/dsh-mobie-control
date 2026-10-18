/**
 * ConnectionBanner: surfaces ConnectionPhase to the user on every screen
 * (docs/native-mobile-remote-design.md §4.9 / UI task #5):
 * - reconnecting with a live countdown + "立即重试";
 * - offline / fatal with an explicit retry;
 * - revoked -> "授权已被电脑吊销，请重新配对" + pair action;
 * - fatal shows the close/message text with credentials redacted.
 */
import { useEffect, useState } from "react";
import { Text, View } from "react-native";

import { deriveConnectionBanner, type BannerTone } from "../../store/logic.ts";
import { useAppStore } from "../../store/AppStoreProvider.tsx";
import { surfaceStyle, textStyle } from "../../theme/neumorphism.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { NeuButton } from "../neu/buttons.tsx";
import { NeuBadge } from "../neu/primitives.tsx";

function toneColor(tokens: ReturnType<typeof useTheme>["tokens"], tone: BannerTone): string {
  switch (tone) {
    case "danger":
      return tokens.colors.danger;
    case "warn":
      return tokens.colors.warn;
    case "success":
      return tokens.colors.success;
    case "info":
    default:
      return tokens.colors.info;
  }
}

export function ConnectionBanner() {
  const { tokens } = useTheme();
  const phase = useAppStore((state) => state.phase);
  const phaseReceivedAt = useAppStore((state) => state.phaseReceivedAt);
  const reconnecting = useAppStore((state) => state.reconnecting);
  const currentHostId = useAppStore((state) => state.currentHostId);
  const retryNow = useAppStore((state) => state.retryNow);
  const startPairingFlow = useAppStore((state) => state.startPairingFlow);
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    if (phase.kind !== "reconnecting") return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [phase.kind, phaseReceivedAt]);

  const model = deriveConnectionBanner(phase, {
    hasHost: currentHostId !== null,
    now,
    receivedAt: phaseReceivedAt,
  });
  if (!model.visible) return null;
  const color = toneColor(tokens, model.tone);
  const showRetry = model.action === "retry" && (phase.kind !== "reconnecting" || !reconnecting);
  return (
    <View
      accessibilityLiveRegion="polite"
      accessibilityLabel={`${model.title}${model.detail === undefined ? "" : `。${model.detail}`}`}
      style={[
        {
          borderRadius: tokens.radius.md,
          padding: tokens.space.x3,
          gap: tokens.space.x2,
          backgroundColor: tokens.colors.bgSoft,
        },
        surfaceStyle(tokens, "inset-sm"),
      ]}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: tokens.space.x2 }}>
        <NeuBadge tone={model.tone === "danger" ? "danger" : model.tone === "warn" ? "warn" : model.tone === "info" ? "info" : "success"}>
          {model.tone === "danger" ? "错误" : model.tone === "warn" ? "提示" : "连接"}
        </NeuBadge>
        <Text style={textStyle(tokens, "sm", { color, fontWeight: tokens.font.weightSemibold, flex: 1 })} numberOfLines={2}>
          {model.title}
        </Text>
      </View>
      {model.detail !== undefined ? (
        <Text style={textStyle(tokens, "sm", { color: tokens.colors.textMuted })} numberOfLines={3}>
          {model.detail}
        </Text>
      ) : null}
      {model.action === "pair" ? (
        <View style={{ flexDirection: "row", gap: tokens.space.x2, marginTop: tokens.space.x1 }}>
          <NeuButton size="sm" variant="primary" onPress={() => startPairingFlow("scan")} accessibilityLabel="重新配对这台电脑">
            重新配对
          </NeuButton>
        </View>
      ) : showRetry ? (
        <View style={{ flexDirection: "row", gap: tokens.space.x2, marginTop: tokens.space.x1 }}>
          <NeuButton size="sm" variant="secondary" onPress={retryNow} accessibilityLabel="立即重试连接">
            立即重试
          </NeuButton>
        </View>
      ) : null}
    </View>
  );
}
