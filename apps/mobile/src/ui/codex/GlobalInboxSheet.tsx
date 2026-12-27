import { Pressable, Text, View } from "react-native";
import { BusyIndicator } from "./Motion.tsx";
import type {
  PlatformHostOverview,
  PlatformHostOverviewPendingItem,
  PlatformHostOverviewRunningItem,
} from "../../store/platform-business.ts";
import type { ComputerIconKey } from "../../store/platform-computers.ts";
import { ComputerIcon } from "./ComputerIcon.tsx";
import { ChevronRightIcon } from "./icons.tsx";
import { ActionButton, Badge, Card, Hint, text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export interface GlobalInboxHostEntry {
  readonly hostId: string;
  readonly title: string;
  readonly iconKey: ComputerIconKey;
  readonly presence: "online" | "offline" | "unknown";
  readonly canConnect: boolean;
  readonly denied: boolean;
}

export function GlobalInboxSheet({
  visible,
  bottomInset,
  hosts,
  overviews,
  busy,
  ready,
  openingKey,
  onRefresh,
  onClose,
  onOpenPending,
  onOpenRunning,
}: {
  visible: boolean;
  bottomInset: number;
  hosts: readonly GlobalInboxHostEntry[];
  overviews: ReadonlyMap<string, PlatformHostOverview | "loading" | "unavailable">;
  busy: boolean;
  ready: boolean;
  openingKey: string | null;
  onRefresh: () => void;
  onClose: () => void;
  onOpenPending: (item: PlatformHostOverviewPendingItem) => void;
  onOpenRunning: (item: PlatformHostOverviewRunningItem) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();

  const pendingItems: Array<PlatformHostOverviewPendingItem & { hostTitle: string }> = [];
  const runningItems: Array<PlatformHostOverviewRunningItem & { hostTitle: string }> = [];
  let pendingTotal = 0;
  let runningTotal = 0;
  let pendingKnown = 0;
  let runningKnown = 0;

  for (const host of hosts) {
    const entry = overviews.get(host.hostId);
    if (!host.canConnect || host.denied || !entry || entry === "loading" || entry === "unavailable") continue;
    if (entry.pending !== undefined) { pendingKnown++; pendingTotal += entry.pending; }
    if (entry.running !== undefined) { runningKnown++; runningTotal += entry.running; }
    for (const item of entry.pendingItems ?? []) {
      pendingItems.push({ ...item, hostTitle: host.title });
    }
    for (const item of entry.runningSessions ?? []) {
      runningItems.push({ ...item, hostTitle: host.title });
    }
  }
  pendingItems.sort((a, b) => b.createdAt - a.createdAt);
  runningItems.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  const countLabel = (known: number, total: number) => !known ? "未知" : known < hosts.length ? `${total}（部分）` : total;

  return (
    <CodexSheet visible={visible} title="全局待处理收件箱" bottomInset={bottomInset} onClose={onClose}>
      <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: metrics.space.sm }}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>
              {busy ? "正在查询各电脑状态…" : `待处理 ${countLabel(pendingKnown, pendingTotal)} · 运行中 ${countLabel(runningKnown, runningTotal)}`}
            </Text>
            <Hint>仅在前台按需只读查询，关闭后不留存本机</Hint>
          </View>
          <ActionButton
            label={busy ? "查询中…" : "刷新"}
            size="sm"
            variant="secondary"
            disabled={busy || !ready || openingKey !== null}
            onPress={onRefresh}
          />
        </View>

        {!ready && (
          <Hint>托管网络尚未就绪，暂无法跨电脑查询待处理事项。</Hint>
        )}

        <View style={{ gap: metrics.space.sm }}>
          <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>待处理审批与提问</Text>
          {pendingItems.length === 0 ? (
            <Card>
              <Hint>{busy ? "正在汇总各电脑待处理卡片…" : !pendingKnown ? "暂时无法核实待处理事项，请查看各电脑查询状态。" : "已核实的电脑没有待处理审批或提问"}</Hint>
            </Card>
          ) : (
            pendingItems.map((item) => {
              const key = `${item.hostId}:${item.kind}:${item.pendingId}`;
              const isOpening = openingKey === key;
              const isHighRisk = item.kind === "approval" && item.risk === "high";
              const at = new Date(item.createdAt).toLocaleTimeString();
              return (
                <Pressable
                  key={key}
                  accessibilityRole="button"
                  accessibilityLabel={`${item.hostTitle}，${item.kind === "approval" ? "待审批" : "待回答"}，${item.sessionTitle || item.sessionId}，${item.summary}`}
                  disabled={openingKey !== null}
                  onPress={() => onOpenPending(item)}
                  style={({ pressed }) => ({ opacity: pressed || openingKey !== null ? 0.72 : 1 })}
                >
                  <Card style={{ gap: metrics.space.xs, borderColor: isHighRisk ? colors.danger : colors.border }}>
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: metrics.space.xs }}>
                      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: metrics.space.xs, flex: 1 }}>
                        <Badge
                          label={item.kind === "approval" ? (isHighRisk ? "高风险审批" : "待审批") : "待回答"}
                          tone={isHighRisk ? "danger" : "warn"}
                        />
                        <Badge label={item.hostTitle} tone="idle" />
                      </View>
                      {isOpening ? (
                        <BusyIndicator size="small" color={colors.text} />
                      ) : (
                        <ChevronRightIcon color={colors.textSecondary} />
                      )}
                    </View>
                    <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "600" })}>
                      {item.sessionTitle?.trim() || item.sessionId}
                    </Text>
                    <Text numberOfLines={2} style={text(fonts.tiny, { color: colors.textSecondary })}>
                      {item.summary}
                    </Text>
                    <Text style={text(fonts.micro, { color: colors.textTertiary })}>
                      {[item.toolName ? `工具 ${item.toolName}` : undefined, at].filter(Boolean).join(" · ")}
                    </Text>
                  </Card>
                </Pressable>
              );
            })
          )}
        </View>

        {runningItems.length > 0 && (
          <View style={{ gap: metrics.space.sm }}>
            <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>运行中会话</Text>
            <Card style={{ padding: 0, overflow: "hidden", gap: 0 }}>
              {runningItems.map((item, idx) => {
                const key = `run:${item.hostId}:${item.sessionId}`;
                const isOpening = openingKey === key;
                return (
                  <Pressable
                    key={key}
                    accessibilityRole="button"
                    disabled={openingKey !== null}
                    onPress={() => onOpenRunning(item)}
                    style={({ pressed }) => ({
                      flexDirection: "row",
                      alignItems: "center",
                      gap: metrics.space.sm,
                      paddingHorizontal: metrics.space.md,
                      paddingVertical: metrics.space.md,
                      borderTopWidth: idx === 0 ? 0 : 1,
                      borderTopColor: colors.hairline,
                      backgroundColor: pressed ? colors.bgRow : "transparent",
                    })}
                  >
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "500" })}>
                        {item.sessionTitle?.trim() || item.sessionId}
                      </Text>
                      <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textSecondary })}>
                        {`${item.hostTitle} · 运行中`}
                      </Text>
                    </View>
                    {isOpening ? (
                      <BusyIndicator size="small" color={colors.text} />
                    ) : (
                      <ChevronRightIcon color={colors.textSecondary} />
                    )}
                  </Pressable>
                );
              })}
            </Card>
          </View>
        )}

        <View style={{ gap: metrics.space.sm }}>
          <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>各电脑查询状态</Text>
          {hosts.length === 0 ? (
            <Hint>暂无可查询的电脑</Hint>
          ) : (
            <Card style={{ padding: 0, overflow: "hidden", gap: 0 }}>
              {hosts.map((host, idx) => {
                const summary = host.denied || !host.canConnect ? undefined : overviews.get(host.hostId);
                let statusText: string;
                if (host.denied) {
                  statusText = "平台拒绝访问";
                } else if (!host.canConnect) {
                  statusText = "当前账号不可连接";
                } else if (host.presence === "offline" && summary === undefined) {
                  statusText = "电脑离线 · 未查询";
                } else if (summary === "loading") {
                  statusText = "正在查询…";
                } else if (summary === "unavailable") {
                  statusText = "不可达或状态未知";
                } else if (summary === undefined) {
                  statusText = "尚未查询";
                } else {
                  const at = new Date(summary.checkedAt).toLocaleTimeString();
                  const runStr = summary.running === undefined ? "运行未知" : `运行中 ${summary.running}`;
                  const pendStr = summary.pending === undefined ? "待处理未知" : `待处理 ${summary.pending}`;
                  statusText = `${runStr} · ${pendStr} · ${at} 查询`;
                }
                const iconColor =
                  summary && summary !== "loading" && summary !== "unavailable"
                    ? (summary.pending ?? 0) > 0
                      ? colors.warn
                      : colors.online
                    : colors.textSecondary;
                return (
                  <View
                    key={host.hostId}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: metrics.space.md,
                      paddingHorizontal: metrics.space.md,
                      paddingVertical: metrics.space.sm + 2,
                      borderTopWidth: idx === 0 ? 0 : 1,
                      borderTopColor: colors.hairline,
                    }}
                  >
                    <ComputerIcon iconKey={host.iconKey} size={18} color={iconColor} />
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "500" })}>
                        {host.title}
                      </Text>
                      <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textSecondary })}>
                        {statusText}
                      </Text>
                    </View>
                    {summary === "loading" && <BusyIndicator size="small" color={colors.textSecondary} />}
                  </View>
                );
              })}
            </Card>
          )}
        </View>
      </View>
    </CodexSheet>
  );
}
