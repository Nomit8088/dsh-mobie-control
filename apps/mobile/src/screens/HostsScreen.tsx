/**
 * HostsScreen (首页): the paired computers, current host card, switch
 * (disconnect old -> connect new), add computer (scan/manual), forget host
 * (with confirmation), and the entry to the cross-session pending centre.
 */
import { useMemo, useState } from "react";
import { Text, View } from "react-native";

import {
  displayUrl,
  formatFingerprint,
  formatRelativeTime,
  hostPlatformLabel,
  phaseLabel,
  shortHostId,
} from "../store/logic.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import type { HostRow } from "../store/store.ts";
import { monoTextStyle, surfaceStyle, textStyle } from "../theme/neumorphism.ts";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { NeuFab, NeuIconButton, NeuButton } from "../ui/neu/buttons.tsx";
import { NeuBadge, NeuCard, NeuDivider, NeuHintText, NeuStatusDot } from "../ui/neu/primitives.tsx";
import { NeuSheet } from "../ui/neu/NeuSheet.tsx";
import { ConfirmSheet } from "../ui/components/ConfirmSheet.tsx";
import { EmptyState, SectionLabel } from "../ui/components/EmptyState.tsx";
import { ScreenScaffold } from "../ui/components/ScreenScaffold.tsx";
import { useNow } from "../ui/hooks/useNow.ts";

export function HostsScreen() {
  const { tokens } = useTheme();
  const now = useNow(15_000);
  const hosts = useAppStore((state) => state.hosts);
  const currentHostId = useAppStore((state) => state.currentHostId);
  const phase = useAppStore((state) => state.phase);
  const pendingBadgeCount = useAppStore((state) => state.pending);
  const navigate = useAppStore((state) => state.navigate);
  const selectHost = useAppStore((state) => state.selectHost);
  const forgetHost = useAppStore((state) => state.forgetHost);
  const startPairingFlow = useAppStore((state) => state.startPairingFlow);
  const refreshHosts = useAppStore((state) => state.refreshHosts);
  const refreshPending = useAppStore((state) => state.refreshPending);
  const connectCurrentHost = useAppStore((state) => state.connectCurrentHost);

  const [switchingHostId, setSwitchingHostId] = useState<string | null>(null);
  const [manageHostId, setManageHostId] = useState<string | null>(null);
  const [forgetHostId, setForgetHostId] = useState<string | null>(null);

  const activePending = useMemo(
    () =>
      Object.values(pendingBadgeCount).filter(
        (card) => card.status === "pending" || card.status === "submitting" || card.status === "submitted",
      ).length,
    [pendingBadgeCount],
  );
  const currentRow = hosts.find((row) => row.binding.hostId === currentHostId);
  const otherRows = hosts.filter((row) => row.binding.hostId !== currentHostId && !row.revoked);
  const revokedRows = hosts.filter((row) => row.revoked);
  const manageHost = manageHostId === null ? undefined : hosts.find((row) => row.binding.hostId === manageHostId);
  const confirmForgetHost = forgetHostId === null ? undefined : hosts.find((row) => row.binding.hostId === forgetHostId);

  async function handleSelect(row: HostRow): Promise<void> {
    setSwitchingHostId(row.binding.hostId);
    try {
      await selectHost(row.binding.hostId);
    } finally {
      setSwitchingHostId(null);
    }
  }

  async function handleForget(): Promise<void> {
    const hostId = forgetHostId;
    setForgetHostId(null);
    setManageHostId(null);
    if (hostId !== null) await forgetHost(hostId);
  }

  return (
    <ScreenScaffold
      title="我的电脑"
      subtitle={
        currentRow === undefined
          ? "先添加一台电脑"
          : `${currentRow.binding.hostName} · ${phaseLabel(phase)}`
      }
      right={
        <>
          <NeuIconButton
            glyph="✉"
            accessibilityLabel={activePending > 0 ? `审批与提问中心，${String(activePending)} 个待处理` : "审批与提问中心"}
            onPress={() => navigate({ name: "pending" })}
          />
          <NeuIconButton
            glyph="⚙"
            accessibilityLabel="设置"
            onPress={() => navigate({ name: "settings" })}
          />
        </>
      }
    >
      <View style={{ flex: 1, gap: tokens.space.x3 }}>
        <View style={{ flexDirection: "row", gap: tokens.space.x2 }}>
          <NeuButton
            variant="secondary"
            size="sm"
            onPress={() => {
              void refreshHosts();
              void refreshPending();
            }}
            accessibilityLabel="刷新电脑列表与待处理项"
          >
            刷新
          </NeuButton>
          {currentRow !== undefined && phase.kind !== "ready" ? (
            <NeuButton
              variant="primary"
              size="sm"
              onPress={() => void connectCurrentHost()}
              accessibilityLabel="重新连接当前电脑"
            >
              重新连接
            </NeuButton>
          ) : null}
        </View>

        {currentRow === undefined ? (
          <EmptyState
            glyph="▣"
            title="还没有配对的电脑"
            description="在电脑上打开 DSH Mobile bridge，生成配对二维码后用手机扫描。手填配对码仅作兜底，无法固定主机身份。"
            actionLabel="添加电脑"
            onAction={() => startPairingFlow("scan")}
          />
        ) : (
          <CurrentHostCard
            row={currentRow}
            now={now}
            phaseKind={phase.kind}
            activePending={activePending}
            onEnter={() => navigate({ name: "sessions" })}
            onManage={() => setManageHostId(currentRow.binding.hostId)}
            onReconnect={() => void connectCurrentHost()}
            onPending={() => navigate({ name: "pending" })}
          />
        )}

        {otherRows.length > 0 ? (
          <View style={{ gap: tokens.space.x2 }}>
            <SectionLabel>其他电脑</SectionLabel>
            {otherRows.map((row) => (
              <HostListCard
                key={row.binding.hostId}
                row={row}
                now={now}
                switching={switchingHostId === row.binding.hostId}
                onSwitch={() => void handleSelect(row)}
                onManage={() => setManageHostId(row.binding.hostId)}
              />
            ))}
          </View>
        ) : null}

        {revokedRows.length > 0 ? (
          <View style={{ gap: tokens.space.x2 }}>
            <SectionLabel>授权已失效</SectionLabel>
            {revokedRows.map((row) => (
              <RevokedHostCard
                key={row.binding.hostId}
                row={row}
                onRepair={() => startPairingFlow("scan")}
                onHandle={() => setForgetHostId(row.binding.hostId)}
              />
            ))}
          </View>
        ) : null}

        <NeuHintText>
          同一时间只连接一台电脑。切换电脑会断开当前连接，并清理该电脑的临时流、待处理卡片与订阅。
        </NeuHintText>
        <View style={{ height: 88 }} />
      </View>

      <View style={{ position: "absolute", right: tokens.space.x2, bottom: tokens.space.x4 }}>
        <NeuFab glyph="+" accessibilityLabel="添加电脑" onPress={() => startPairingFlow("scan")} />
      </View>

      <NeuSheet
        visible={manageHost !== undefined}
        onClose={() => setManageHostId(null)}
        title={manageHost?.binding.hostName ?? "电脑详情"}
        subtitle={manageHost === undefined ? undefined : `${hostPlatformLabel(manageHost.binding.platform)} · ${shortHostId(manageHost.binding.hostId)}`}
      >
        {manageHost !== undefined ? (
          <View style={{ gap: tokens.space.x3 }}>
            <View style={[{ borderRadius: tokens.radius.md, padding: tokens.space.x3, gap: tokens.space.x2 }, surfaceStyle(tokens, "inset-sm")]}>
              <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })}>连接地址</Text>
              <Text style={monoTextStyle(tokens, "xs")}>{displayUrl(manageHost.binding.wsUrl)}</Text>
              <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })}>TLS 证书指纹（SHA-256/SPKI）</Text>
              <Text selectable style={monoTextStyle(tokens, "xs")}>
                {formatFingerprint(manageHost.binding.tlsFp)}
              </Text>
              <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })}>主机 ID / 绑定 ID</Text>
              <Text selectable style={monoTextStyle(tokens, "xs")}>
                {manageHost.binding.hostId}
                {"\n"}
                {manageHost.binding.bindingId}
              </Text>
              <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })}>授权版本 authEpoch</Text>
              <Text style={monoTextStyle(tokens, "xs")}>{String(manageHost.binding.authEpoch)}</Text>
            </View>
            <NeuButton
              variant="primary"
              onPress={() => {
                setManageHostId(null);
                void handleSelect(manageHost);
              }}
              accessibilityLabel={manageHost.binding.hostId === currentHostId ? "进入该电脑的会话列表" : "切换到该电脑"}
            >
              {manageHost.binding.hostId === currentHostId ? "进入会话列表" : "切换到这台电脑"}
            </NeuButton>
            <NeuButton
              variant="secondary"
              onPress={() => {
                setManageHostId(null);
                void connectCurrentHost();
              }}
              accessibilityLabel="重新连接该电脑"
            >
              重新连接
            </NeuButton>
            <NeuDivider />
            <NeuButton
              variant="danger"
              onPress={() => {
                const hostId = manageHost.binding.hostId;
                setManageHostId(null);
                setForgetHostId(hostId);
              }}
              accessibilityLabel="忘记本机上的这台电脑凭据"
            >
              忘记本机凭据…
            </NeuButton>
            <NeuHintText tone="warn">忘记后需要重新扫码配对；电脑端的绑定记录不会自动删除。</NeuHintText>
          </View>
        ) : null}
      </NeuSheet>

      <ConfirmSheet
        visible={confirmForgetHost !== undefined}
        title="忘记这台电脑？"
        message={
          confirmForgetHost === undefined
            ? ""
            : `将从本机删除「${confirmForgetHost.binding.hostName}」的绑定证书与凭据，并断开连接。之后必须重新扫码配对才能使用。`
        }
        confirmLabel="忘记凭据"
        danger
        onConfirm={() => void handleForget()}
        onClose={() => setForgetHostId(null)}
      />
    </ScreenScaffold>
  );
}

function StatusDotForPhase({ phaseKind }: { phaseKind: string }) {
  const { tokens } = useTheme();
  if (phaseKind === "ready") return <NeuStatusDot color={tokens.colors.success} label="在线" />;
  if (phaseKind === "connecting" || phaseKind === "handshaking" || phaseKind === "reconnecting") {
    return <NeuStatusDot color={tokens.colors.warn} label="连接中" />;
  }
  return <NeuStatusDot color={tokens.colors.textMuted} label="离线" />;
}

function CurrentHostCard(props: {
  row: HostRow;
  now: number;
  phaseKind: string;
  activePending: number;
  onEnter: () => void;
  onManage: () => void;
  onReconnect: () => void;
  onPending: () => void;
}) {
  const { tokens } = useTheme();
  const { row, now, phaseKind } = props;
  return (
    <NeuCard style={{ gap: tokens.space.x3 }} accessibilityLabel={`当前电脑 ${row.binding.hostName}`}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: tokens.space.x3 }}>
        <View style={{ flex: 1, gap: tokens.space.x1 }}>
          <Text style={textStyle(tokens, "lg", { fontWeight: tokens.font.weightSemibold })} numberOfLines={1}>
            {row.binding.hostName}
          </Text>
          <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })}>
            {hostPlatformLabel(row.binding.platform)} · {row.binding.dshVersion ?? "DSH 版本未知"} · 最后活跃{" "}
            {formatRelativeTime(now, row.binding.lastUsedAt ?? row.binding.lastSeenAt)}
          </Text>
        </View>
        <NeuBadge tone="accent">当前</NeuBadge>
      </View>
      <StatusDotForPhase phaseKind={phaseKind} />
      <Text numberOfLines={1} style={monoTextStyle(tokens, "xs")}>
        {displayUrl(row.binding.wsUrl)}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: tokens.space.x2 }}>
        {phaseKind === "ready" ? (
          <NeuButton variant="primary" size="sm" onPress={props.onEnter} accessibilityLabel="进入会话列表">
            进入会话
          </NeuButton>
        ) : (
          <NeuButton variant="primary" size="sm" onPress={props.onReconnect} accessibilityLabel="重新连接当前电脑">
            连接
          </NeuButton>
        )}
        <NeuButton variant="secondary" size="sm" onPress={props.onManage} accessibilityLabel="管理这台电脑">
          管理
        </NeuButton>
        {props.activePending > 0 ? (
          <NeuButton
            variant="secondary"
            size="sm"
            onPress={props.onPending}
            accessibilityLabel={`审批与提问中心，${String(props.activePending)} 个待处理`}
          >
            {`待处理 ${String(props.activePending)}`}
          </NeuButton>
        ) : null}
      </View>
    </NeuCard>
  );
}

function HostListCard(props: {
  row: HostRow;
  now: number;
  switching: boolean;
  onSwitch: () => void;
  onManage: () => void;
}) {
  const { tokens } = useTheme();
  const { row, now } = props;
  return (
    <NeuCard style={{ gap: tokens.space.x2 }} accessibilityLabel={`电脑 ${row.binding.hostName}`}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: tokens.space.x2 }}>
        <View style={{ flex: 1 }}>
          <Text style={textStyle(tokens, "base", { fontWeight: tokens.font.weightMedium })} numberOfLines={1}>
            {row.binding.hostName}
          </Text>
          <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })} numberOfLines={1}>
            {hostPlatformLabel(row.binding.platform)} · {formatRelativeTime(now, row.binding.lastUsedAt ?? row.binding.lastSeenAt)}
          </Text>
        </View>
        <NeuBadge tone="muted">未连接</NeuBadge>
      </View>
      <View style={{ flexDirection: "row", gap: tokens.space.x2 }}>
        <NeuButton
          variant="secondary"
          size="sm"
          loading={props.switching}
          onPress={props.onSwitch}
          accessibilityLabel={`切换到 ${row.binding.hostName}`}
        >
          切换
        </NeuButton>
        <NeuButton variant="ghost" size="sm" onPress={props.onManage} accessibilityLabel={`管理 ${row.binding.hostName}`}>
          管理
        </NeuButton>
      </View>
    </NeuCard>
  );
}

function RevokedHostCard(props: { row: HostRow; onRepair: () => void; onHandle: () => void }) {
  const { tokens } = useTheme();
  return (
    <NeuCard spec="inset-sm" style={{ gap: tokens.space.x2 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: tokens.space.x2 }}>
        <View style={{ flex: 1 }}>
          <Text style={textStyle(tokens, "base", { fontWeight: tokens.font.weightMedium })} numberOfLines={1}>
            {props.row.binding.hostName}
          </Text>
          <Text style={textStyle(tokens, "xs", { color: tokens.colors.danger })} numberOfLines={2}>
            已被电脑吊销{props.row.revokedReason === undefined ? "" : `（${props.row.revokedReason}）`}
          </Text>
        </View>
        <NeuBadge tone="danger">已吊销</NeuBadge>
      </View>
      <NeuHintText tone="warn">本机凭据已被清除；重新扫码配对后即可恢复使用。</NeuHintText>
      <View style={{ flexDirection: "row", gap: tokens.space.x2 }}>
        <NeuButton variant="primary" size="sm" onPress={props.onRepair} accessibilityLabel="重新配对这台电脑">
          重新配对
        </NeuButton>
        <NeuButton variant="ghost" size="sm" onPress={props.onHandle} accessibilityLabel="从列表移除">
          移除
        </NeuButton>
      </View>
    </NeuCard>
  );
}
