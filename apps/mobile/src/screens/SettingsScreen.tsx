/**
 * SettingsScreen: clean, modern application preferences.
 *
 * Computer configuration and connection diagnostics are cleanly decoupled into
 * HostSettingsScreen and HostDetailScreen, keeping the main settings surface
 * lightweight, tidy, and free of noisy developer diagnostic logs.
 */
import { Pressable, ScrollView, StatusBar, Text, View } from "react-native";

import { useAppStore } from "../store/AppStoreProvider.tsx";
import { phaseLabel } from "../store/logic.ts";
import type { FontScaleName, ThemeMode } from "../theme/neumorphism.ts";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { NeuSegmented, NeuSwitch } from "../ui/neu/controls.tsx";
import { ChevronLeftIcon, ChevronRightIcon, DotIcon, LaptopIcon } from "../ui/codex/icons.tsx";
import { AgentPresetSettings } from "../ui/codex/AgentPresetSettings.tsx";
import { Badge, Card, text } from "../ui/codex/Primitives.tsx";
import { DeviceToolsCard } from "../ui/codex/DeviceToolsCard.tsx";
import { metrics, useCodexColors } from "../ui/codex/tokens.ts";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { AppUpdateCard } from "../update/AppUpdateCard.tsx";
import { APP_VERSION_FALLBACK } from "../version.ts";

const TOP_INSET = StatusBar.currentHeight ?? 24;

export function SettingsScreen() {
  const colors = useCodexColors();
  const { settings, setMode, setFontScale, setSimplifiedShadows } = useTheme();

  const back = useAppStore((state) => state.back);
  const navigate = useAppStore((state) => state.navigate);
  const hosts = useAppStore((state) => state.hosts);
  const currentHostId = useAppStore((state) => state.currentHostId);
  const phase = useAppStore((state) => state.phase);
  const appVersion = useAppStore((state) => state.appVersion);
  const updateSupported = useAppStore((state) => state.updateSupported);

  const currentHost = hosts.find((row) => row.binding.hostId === currentHostId);
  const isOnline = phase.kind === "ready";

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: TOP_INSET }}>
      {/* Top Header */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: metrics.space.lg,
          paddingVertical: metrics.space.md,
          borderBottomWidth: 1,
          borderBottomColor: colors.hairline,
          gap: metrics.space.md,
        }}
      >
        <Pressable accessibilityRole="button" accessibilityLabel="返回" onPress={back} hitSlop={10} style={{ padding: metrics.space.xs }}>
          <ChevronLeftIcon size={18} color={colors.text} />
        </Pressable>
        <Text style={text(metrics.font.header, { weight: "600", color: colors.text })}>
          设置
        </Text>
      </View>

      <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={{ padding: metrics.space.lg, gap: metrics.space.lg, paddingBottom: 40 }}>
        {/* Computer Management Section */}
        <View style={{ gap: metrics.space.sm }}>
          <Text style={text(metrics.font.tiny, { color: colors.textTertiary, weight: "600", letterSpacing: 0.6 })}>
            电脑与连接
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="进入电脑设置与管理"
            onPress={() => navigate({ name: "host_settings" })}
            style={({ pressed }) => [
              {
                padding: metrics.space.lg,
                borderRadius: 14,
                backgroundColor: colors.bgRow,
                borderWidth: 1,
                borderColor: colors.border,
                flexDirection: "row",
                alignItems: "center",
                gap: metrics.space.md,
              },
              pressed ? { opacity: 0.75 } : null,
            ]}
          >
            <View
              style={{
                width: 38,
                height: 38,
                borderRadius: 19,
                backgroundColor: colors.bgElevated,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <LaptopIcon size={18} color={isOnline ? colors.online : colors.textSecondary} />
            </View>

            <View style={{ flex: 1, gap: 2 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Text style={text(metrics.font.body, { weight: "600", color: colors.text })}>
                  电脑设置与管理
                </Text>
                {hosts.length > 0 ? (
                  <Badge label={`${String(hosts.length)} 台电脑`} tone={isOnline ? "running" : "idle"} />
                ) : null}
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <DotIcon size={5} color={isOnline ? colors.online : colors.textTertiary} />
                <Text style={text(metrics.font.tiny, { color: colors.textTertiary })} numberOfLines={1}>
                  {currentHost ? `当前：${currentHost.binding.hostName} · ${phaseLabel(phase)}` : "尚未配对电脑"}
                </Text>
              </View>
            </View>

            <ChevronRightIcon size={14} color={colors.textTertiary} />
          </Pressable>
        </View>

        <AgentPresetSettings />

        {/* Appearance Section */}
        <View style={{ gap: metrics.space.sm }}>
          <Text style={text(metrics.font.tiny, { color: colors.textTertiary, weight: "600", letterSpacing: 0.6 })}>
            外观与显示
          </Text>
          <Card style={{ gap: metrics.space.md }}>
            <View style={{ gap: metrics.space.xs }}>
              <Text style={text(metrics.font.small, { color: colors.text, weight: "500" })}>深色模式</Text>
              <NeuSegmented<ThemeMode>
                value={settings.mode}
                onChange={setMode}
                accessibilityLabel="深色模式选择"
                options={[
                  { value: "system", label: "跟随系统" },
                  { value: "light", label: "浅色" },
                  { value: "dark", label: "深色" },
                ]}
              />
            </View>

            <View style={{ gap: metrics.space.xs }}>
              <Text style={text(metrics.font.small, { color: colors.text, weight: "500" })}>字号大小</Text>
              <NeuSegmented<FontScaleName>
                value={settings.fontScale}
                onChange={setFontScale}
                accessibilityLabel="字号选择"
                options={[
                  { value: "small", label: "小" },
                  { value: "standard", label: "标准" },
                  { value: "large", label: "大" },
                ]}
              />
            </View>

            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingTop: metrics.space.xs }}>
              <View style={{ gap: 2, flex: 1, paddingRight: metrics.space.md }}>
                <Text style={text(metrics.font.small, { color: colors.text, weight: "500" })}>简化渲染</Text>
                <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>为低配置设备关闭复合图层效果</Text>
              </View>
              <NeuSwitch
                value={settings.simplifiedShadows}
                onValueChange={setSimplifiedShadows}
                accessibilityLabel="简化渲染"
              />
            </View>
          </Card>

          {/* Device tool grants (protocol §5.12, D1 read-only set). Self-hides
              when the build carries no device-tools seam. */}
          <DeviceToolsCard />

          {/* On-device assistant (需求③, D3): offline skills + optional cloud. */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="打开本机助手"
            onPress={() => navigate({ name: "local_assistant" })}
            style={({ pressed }) => [
              {
                padding: metrics.space.lg,
                borderRadius: 14,
                backgroundColor: colors.bgRow,
                borderWidth: 1,
                borderColor: colors.border,
                gap: metrics.space.xs,
              },
              pressed ? { opacity: 0.75 } : null,
            ]}
          >
            <Text style={text(metrics.font.small, { color: colors.text, weight: "500" })}>本机助手</Text>
            <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>
              不依赖电脑也能用：日程草稿、短信草稿、打开链接、找照片（离线可用，云端可选）
            </Text>
          </Pressable>
        </View>

        {/* About Section */}
        <View style={{ gap: metrics.space.sm }}>
          <Text style={text(metrics.font.tiny, { color: colors.textTertiary, weight: "600", letterSpacing: 0.6 })}>
            关于
          </Text>
          <Card style={{ gap: 4 }}>
            <Text style={text(metrics.font.body, { weight: "600", color: colors.text })}>
              Cetus v{appVersion ?? APP_VERSION_FALLBACK}
            </Text>
            <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>
              DeepSeek Harness 原生移动端控制台
            </Text>
          </Card>

          {/*
            APK update (docs/protocol.md §15). Hidden entirely when the build cannot
            self-update, rather than showing a button that always fails. The status
            line is the single place that explains WHY an update was refused
            (bad signature / expired / already newest), so a failed check never
            looks like a dead button.
          */}
          {updateSupported ? <AppUpdateCard /> : null}
        </View>
      </ScrollView>

      {/*
        Toast host (the settings surface owns its chrome instead of using
        ScreenScaffold). Without this, every `showToast` this screen triggers —
        device-tool authorizations, folder grants, SAF picker cancellations —
        only writes store state and expires unseen, so a pressed button looks
        dead. Absolute-positioned and `pointerEvents="box-none"`, so it never
        intercepts scroll or taps.
      */}
      <ToastHost />
    </View>
  );
}
