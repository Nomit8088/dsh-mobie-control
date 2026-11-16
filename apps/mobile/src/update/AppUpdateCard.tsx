import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, ActivityIndicator, Animated, AppState, Easing, Pressable, Text, TextInput, View } from "react-native";

import { useAppStore } from "../store/AppStoreProvider.tsx";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { ActionButton, Card, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors } from "../ui/codex/tokens.ts";
import { describeUpdateStatus, formatUpdateBytes, updateActionKind, updateActionLabel, updateBusy, updateProgress } from "./logic.ts";

/** Mirrors the settings palette; only the progress and a quiet status dot animate. */
export function AppUpdateCard() {
  const colors = useCodexColors();
  const { settings } = useTheme();
  const source = useAppStore((state) => state.updateSource);
  const saveSource = useAppStore((state) => state.setUpdateSource);
  const [editingSource, setEditingSource] = useState(false);
  const [origin, setOrigin] = useState("");
  const [spki, setSpki] = useState("");
  const status = useAppStore((state) => state.updateStatus);
  const check = useAppStore((state) => state.checkForUpdate);
  const download = useAppStore((state) => state.downloadAndInstallUpdate);
  const install = useAppStore((state) => state.installDownloadedUpdate);
  const progress = useRef(new Animated.Value(0)).current;
  const pulse = useRef(new Animated.Value(1)).current;
  const [reducedMotion, setReducedMotion] = useState(true);
  const [active, setActive] = useState(AppState.currentState === "active");
  const moving = status.kind === "downloading" || status.kind === "verifying";
  const animate = active && !reducedMotion && !settings.simplifiedShadows;
  const fraction = status.kind === "downloading" ? updateProgress(status) : status.kind === "verifying" ? 1 : 0;

  useEffect(() => {
    let mounted = true;
    let motionChanged = false;
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (mounted && !motionChanged) setReducedMotion(value);
    }).catch(() => undefined);
    const motion = AccessibilityInfo.addEventListener("reduceMotionChanged", (value) => {
      motionChanged = true;
      setReducedMotion(value);
    });
    const lifecycle = AppState.addEventListener("change", (value) => setActive(value === "active"));
    return () => { mounted = false; motion.remove(); lifecycle.remove(); };
  }, []);

  useEffect(() => {
    if (!animate) { progress.setValue(fraction); return; }
    const animation = Animated.timing(progress, {
      toValue: fraction, duration: 280, easing: Easing.out(Easing.cubic), useNativeDriver: false, isInteraction: false,
    });
    animation.start();
    return () => animation.stop();
  }, [animate, fraction, progress]);

  useEffect(() => {
    pulse.setValue(1);
    if (!moving || !animate) return;
    const animation = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 0.35, duration: 850, useNativeDriver: true, isInteraction: false }),
      Animated.timing(pulse, { toValue: 1, duration: 850, useNativeDriver: true, isInteraction: false }),
    ]));
    animation.start();
    return () => animation.stop();
  }, [moving, animate, pulse]);

  const busy = updateBusy(status);
  const primary = updateActionKind(status);
  const canRedownload = !busy && (status.kind === "ready-to-install" || (status.kind === "failed" && status.retry === "download"));
  return (
    <Card style={{ gap: metrics.space.md }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
        <Text style={text(metrics.font.body, { weight: "600", color: colors.text, flex: 1 })}>应用更新</Text>
        {moving ? <Animated.View importantForAccessibility="no" style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.accent, opacity: pulse }} /> : null}
        {status.kind === "checking" || status.kind === "verifying" || (status.kind === "ready-to-install" && status.installing)
          ? <ActivityIndicator size="small" color={colors.textSecondary} animating={active} /> : null}
      </View>
      <Text accessibilityLiveRegion="polite" style={text(metrics.font.small, { color: status.kind === "failed" ? colors.danger : colors.textSecondary })}>
        {describeUpdateStatus(status)}
      </Text>
      <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>应用更新源独立于电脑配对。安装包会校验证书指纹、发布签名和文件完整性。</Text>
      <ActionButton label={editingSource ? "取消编辑" : "配置应用更新源"} disabled={busy} onPress={() => {
        if (!editingSource) { setOrigin(source?.origin ?? ""); setSpki(source?.spki ?? ""); }
        setEditingSource(!editingSource);
      }} />
      {editingSource ? <View style={{ gap: metrics.space.sm }}>
        <TextInput accessibilityLabel="应用更新源 HTTPS 地址" placeholder="https://updates.example.com" value={origin} onChangeText={setOrigin} autoCapitalize="none" autoCorrect={false} style={{ color: colors.text, borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: metrics.space.md }} />
        <TextInput accessibilityLabel="更新源证书指纹" placeholder="43 位 SPKI base64url 指纹" value={spki} onChangeText={setSpki} autoCapitalize="none" autoCorrect={false} style={{ color: colors.text, borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: metrics.space.md }} />
        <ActionButton label="保存应用更新源" disabled={busy} onPress={() => { void saveSource({ origin, spki }).then((saved) => { if (saved) setEditingSource(false); }); }} />
      </View> : null}
      {moving ? (
        <View style={{ gap: metrics.space.sm }}>
          <View
            accessibilityRole="progressbar"
            accessibilityLabel="更新包下载进度"
            accessibilityValue={status.kind === "downloading"
              ? { min: 0, max: 100, now: Math.floor(fraction * 100) }
              : { text: "下载完成，正在校验" }}
            style={{ height: 6, overflow: "hidden", borderRadius: 3, backgroundColor: colors.bgPill }}
          >
            <Animated.View style={{ height: 6, borderRadius: 3, backgroundColor: colors.accent, width: progress.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] }) }} />
          </View>
          {status.kind === "downloading" && status.totalBytes > 0 ? (
            <View style={{ flexDirection: "row", justifyContent: "space-between", gap: metrics.space.sm }}>
              <Text style={text(metrics.font.tiny, { color: colors.textTertiary, fontVariant: ["tabular-nums"] })}>
                {formatUpdateBytes(Math.min(status.receivedBytes ?? 0, status.totalBytes))} / {formatUpdateBytes(status.totalBytes)}
              </Text>
              <Text style={text(metrics.font.tiny, { color: colors.textTertiary, fontVariant: ["tabular-nums"] })}>
                {(status.bytesPerSecond ?? 0) > 0 ? `${formatUpdateBytes(status.bytesPerSecond ?? 0)}/s` : "等待网络…"}
              </Text>
            </View>
          ) : null}
          <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>
            {status.kind === "verifying" ? "正在检查文件完整性，完成后即可安装" : "可切到后台继续下载，完成后返回此处安装"}
          </Text>
        </View>
      ) : null}
      {status.kind === "available" && status.notes.length > 0 ? (
        <Text style={text(metrics.font.tiny, { color: colors.textSecondary })}>{status.notes}</Text>
      ) : null}
      {primary !== "none" || canRedownload ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: metrics.space.sm }}>
          {primary !== "none" ? (
            <Pressable accessibilityRole="button" accessibilityLabel={updateActionLabel(status) ?? "检查更新"}
              onPress={() => { if (primary === "install") void install(); else if (primary === "download") void download(); else void check(); }}
              style={({ pressed }) => ({ minHeight: 42, justifyContent: "center", paddingHorizontal: metrics.space.lg, paddingVertical: metrics.space.sm, borderRadius: 10, backgroundColor: colors.accent, opacity: pressed ? 0.7 : 1 })}>
              <Text style={text(metrics.font.small, { weight: "600", color: colors.accentInk })}>{updateActionLabel(status)}</Text>
            </Pressable>
          ) : null}
          {canRedownload ? (
            <Pressable accessibilityRole="button" accessibilityLabel="重新下载安装包" onPress={() => void download({ redownload: true })}
              style={({ pressed }) => ({ minHeight: 42, justifyContent: "center", paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.sm, borderRadius: 10, borderWidth: 1, borderColor: colors.border, opacity: pressed ? 0.7 : 1 })}>
              <Text style={text(metrics.font.small, { color: colors.textSecondary })}>重新下载</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </Card>
  );
}
