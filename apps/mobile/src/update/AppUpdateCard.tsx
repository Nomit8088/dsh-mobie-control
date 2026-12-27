import { useEffect, useRef } from "react";
import { Animated, Easing, Pressable, Text, View } from "react-native";

import { useAppStore } from "../store/AppStoreProvider.tsx";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { AlertCircleIcon, DownloadIcon, ShieldIcon, SuccessIcon } from "../ui/codex/icons.tsx";
import { BusyIndicator } from "../ui/codex/Motion.tsx";
import { Card, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { describeUpdateStatus, formatUpdateBytes, updateActionKind, updateActionLabel, updateBusy, updateProgress } from "./logic.ts";

export function AppUpdateCard() {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { motionPaused } = useTheme();
  const status = useAppStore((state) => state.updateStatus);
  const check = useAppStore((state) => state.checkForUpdate);
  const download = useAppStore((state) => state.downloadAndInstallUpdate);
  const install = useAppStore((state) => state.installDownloadedUpdate);
  const showProgress = status.kind === "downloading" && status.totalBytes > 0;
  const fraction = showProgress ? updateProgress(status) : 0;
  const progress = useRef(new Animated.Value(fraction)).current;

  useEffect(() => {
    if (motionPaused || !showProgress) { progress.setValue(fraction); return; }
    const animation = Animated.timing(progress, {
      toValue: fraction, duration: 280, easing: Easing.out(Easing.cubic), useNativeDriver: false, isInteraction: false,
    });
    animation.start();
    return () => animation.stop();
  }, [motionPaused, showProgress, fraction, progress]);

  const busy = updateBusy(status);
  const primary = updateActionKind(status);
  const canRedownload = !busy && (status.kind === "ready-to-install" || (status.kind === "failed" && status.retry === "download"));
  return (
    <Card style={{ gap: metrics.space.md }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
        <Text style={text(fonts.body, { weight: "600", color: colors.text, flex: 1 })}>应用更新</Text>
        {status.kind === "verifying" ? <ShieldIcon color={colors.v2Action} />
          : busy && !showProgress ? <BusyIndicator size="small" color={colors.textSecondary} importantForAccessibility="no-hide-descendants" />
          : status.kind === "ready-to-install" || status.kind === "up-to-date" ? <SuccessIcon color={colors.v2Green} />
          : status.kind === "failed" ? <AlertCircleIcon color={colors.danger} />
          : status.kind === "available" ? <DownloadIcon color={colors.v2Action} /> : null}
      </View>
      <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: status.kind === "failed" ? colors.danger : colors.textSecondary })}>
        {describeUpdateStatus(status)}
      </Text>
      {showProgress ? (
        <View style={{ gap: metrics.space.sm }}>
          <View
            accessibilityRole="progressbar"
            accessibilityLabel="更新包下载进度"
            accessibilityValue={{ min: 0, max: 100, now: Math.floor(fraction * 100) }}
            style={{ height: 6, overflow: "hidden", borderRadius: 3, backgroundColor: colors.bgPill }}
          >
            <Animated.View style={{ height: 6, borderRadius: 3, backgroundColor: colors.accent, width: progress.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] }) }} />
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: metrics.space.sm }}>
            <Text style={text(fonts.tiny, { color: colors.textTertiary, fontVariant: ["tabular-nums"] })}>
              {formatUpdateBytes(Math.min(status.receivedBytes ?? 0, status.totalBytes))} / {formatUpdateBytes(status.totalBytes)}
            </Text>
            <Text style={text(fonts.tiny, { color: colors.textTertiary, fontVariant: ["tabular-nums"] })}>
              {(status.bytesPerSecond ?? 0) > 0 ? `${formatUpdateBytes(status.bytesPerSecond ?? 0)}/s` : "等待网络…"}
            </Text>
          </View>
          <Text style={text(fonts.tiny, { color: colors.textTertiary })}>
            可切到后台继续下载，完成后返回此处安装
          </Text>
        </View>
      ) : null}
      {status.kind === "available" && status.notes.length > 0 ? (
        <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{status.notes}</Text>
      ) : null}
      {primary !== "none" || canRedownload ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: metrics.space.sm }}>
          {primary !== "none" ? (
            <Pressable accessibilityRole="button" accessibilityLabel={updateActionLabel(status) ?? "检查更新"}
              onPress={() => { if (primary === "install") void install(); else if (primary === "download") void download(); else void check(); }}
              style={({ pressed }) => ({ minHeight: 44, justifyContent: "center", paddingHorizontal: metrics.space.lg, paddingVertical: metrics.space.sm, borderRadius: 10, backgroundColor: colors.accent, opacity: pressed ? 0.7 : 1 })}>
              <Text style={text(fonts.small, { weight: "600", color: colors.accentInk })}>{updateActionLabel(status)}</Text>
            </Pressable>
          ) : null}
          {canRedownload ? (
            <Pressable accessibilityRole="button" accessibilityLabel="重新下载安装包" onPress={() => void download({ redownload: true })}
              style={({ pressed }) => ({ minHeight: 44, justifyContent: "center", paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.sm, borderRadius: 10, borderWidth: 1, borderColor: colors.border, opacity: pressed ? 0.7 : 1 })}>
              <Text style={text(fonts.small, { color: colors.textSecondary })}>重新下载</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </Card>
  );
}
