/**
 * HostSettingsScreen: list and management of all paired computers.
 *
 * Keeps the settings surface scalable: users can see all their computers at a glance,
 * tap into any computer for details & diagnostics, or add a new pairing.
 */
import { Pressable, ScrollView, StatusBar, Text, View } from "react-native";

import { useAppStore } from "../store/AppStoreProvider.tsx";
import { hostPlatformLabel, phaseLabel } from "../store/logic.ts";
import { ChevronLeftIcon, ChevronRightIcon, DotIcon, LaptopIcon, PlusIcon } from "../ui/codex/icons.tsx";
import { ActionButton, Badge, Card, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors } from "../ui/codex/tokens.ts";

const TOP_INSET = StatusBar.currentHeight ?? 24;

export function HostSettingsScreen() {
  const colors = useCodexColors();

  const back = useAppStore((state) => state.back);
  const navigate = useAppStore((state) => state.navigate);
  const hosts = useAppStore((state) => state.hosts);
  const currentHostId = useAppStore((state) => state.currentHostId);
  const phase = useAppStore((state) => state.phase);
  const startPairingFlow = useAppStore((state) => state.startPairingFlow);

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
        <Pressable accessibilityRole="button" accessibilityLabel="返回设置" onPress={back} hitSlop={10} style={{ padding: metrics.space.xs }}>
          <ChevronLeftIcon size={18} color={colors.text} />
        </Pressable>
        <View style={{ flex: 1, gap: 1 }}>
          <Text style={text(metrics.font.header, { weight: "600", color: colors.text })}>
            已配对电脑
          </Text>
          <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>
            共 {String(hosts.length)} 台电脑
          </Text>
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="添加新电脑"
          onPress={() => startPairingFlow("scan")}
          hitSlop={8}
          style={{ padding: metrics.space.xs }}
        >
          <PlusIcon size={18} color={colors.text} />
        </Pressable>
      </View>

      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: metrics.space.lg, gap: metrics.space.md }}>
        {hosts.length === 0 ? (
          <Card style={{ alignItems: "center", gap: metrics.space.md, paddingVertical: metrics.space.xxl }}>
            <LaptopIcon size={36} color={colors.textTertiary} />
            <Text style={text(metrics.font.header, { weight: "600", color: colors.text })}>
              尚未配对任何电脑
            </Text>
            <Text style={text(metrics.font.small, { color: colors.textTertiary, textAlign: "center" })}>
              在电脑上运行 DSH 并在插件管理中打开 DSH Mobile bridge，扫描二维码即可添加。
            </Text>
            <ActionButton label="扫码添加电脑" variant="primary" onPress={() => startPairingFlow("scan")} />
          </Card>
        ) : (
          hosts.map((row) => {
            const isCurrent = row.binding.hostId === currentHostId;
            const isReady = isCurrent ? phase.kind === "ready" : row.online;

            return (
              <Pressable
                key={row.binding.hostId}
                accessibilityRole="button"
                accessibilityLabel={`查看电脑 ${row.binding.hostName} 详情`}
                onPress={() => navigate({ name: "host_detail", hostId: row.binding.hostId })}
                style={({ pressed }) => [
                  {
                    padding: metrics.space.lg,
                    borderRadius: 14,
                    backgroundColor: colors.bgRow,
                    borderWidth: 1,
                    borderColor: isCurrent ? colors.borderStrong : colors.border,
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
                  <LaptopIcon size={18} color={isReady ? colors.online : colors.textSecondary} />
                </View>

                <View style={{ flex: 1, gap: 3 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <Text style={text(metrics.font.body, { weight: "600", color: colors.text })} numberOfLines={1}>
                      {row.binding.hostName}
                    </Text>
                    {isCurrent ? <Badge label="当前控制" tone={isReady ? "running" : "idle"} /> : null}
                  </View>

                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <DotIcon size={5} color={row.revoked ? colors.danger : isReady ? colors.online : colors.textTertiary} />
                    <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>
                      {row.revoked ? "已吊销" : isCurrent ? phaseLabel(phase) : row.online ? "在线" : "离线"} · {hostPlatformLabel(row.binding.platform)}
                    </Text>
                  </View>
                </View>

                <ChevronRightIcon size={14} color={colors.textTertiary} />
              </Pressable>
            );
          })
        )}

        {hosts.length > 0 ? (
          <View style={{ paddingTop: metrics.space.sm }}>
            <ActionButton
              label="+ 添加新电脑"
              variant="secondary"
              onPress={() => startPairingFlow("scan")}
            />
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}
