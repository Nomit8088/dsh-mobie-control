/**
 * HostDetailScreen: dedicated computer details and diagnostics view.
 *
 * Encapsulates all technical connection parameters, TLS fingerprint,
 * diagnostics, and connection controls for a specific paired computer,
 * keeping the main settings surface clean and multi-device friendly.
 */
import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StatusBar, Switch, Text, TextInput, View } from "react-native";

import { hostHasGateway } from "../contracts/host.ts";
import { useAppStore, useAppStoreApi } from "../store/AppStoreProvider.tsx";
import {
  closeCodeMeaning,
  displayUrl,
  formatFingerprint,
  formatRelativeTime,
  hostPlatformLabel,
  phaseLabel,
  selfTestStatusLabel,
  selfTestTone,
} from "../store/logic.ts";
import * as BackgroundGuideUi from "../ui/codex/BackgroundGuideCard.tsx";
import { ChevronLeftIcon, DotIcon, LaptopIcon } from "../ui/codex/icons.tsx";
import { ActionButton, Badge, Card, text } from "../ui/codex/Primitives.tsx";
import { CodexSheet } from "../ui/codex/Sheet.tsx";
import { metrics, useCodexColors } from "../ui/codex/tokens.ts";
import { ConfirmSheet } from "../ui/components/ConfirmSheet.tsx";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { useNow } from "../ui/hooks/useNow.ts";

const TOP_INSET = StatusBar.currentHeight ?? 24;

export function HostDetailScreen({ hostId }: { hostId: string }) {
  const colors = useCodexColors();
  const now = useNow(15_000);
  const store = useAppStoreApi();
  const mounted = useRef(false);
  const viewing = useRef(hostId);
  viewing.current = hostId;
  const forgetFlight = useRef<object | null>(null);
  const renameBinding = useRef<string | null>(null);
  const forgetBinding = useRef<string | null>(null);
  const disconnectBinding = useRef<string | null>(null);
  const [forgetting, setForgetting] = useState(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; forgetFlight.current = null; }; }, []);

  const back = useAppStore((state) => state.back);
  const hosts = useAppStore((state) => state.hosts);
  const currentHostId = useAppStore((state) => state.currentHostId);
  const phase = useAppStore((state) => state.phase);
  const reconnecting = useAppStore((state) => state.reconnecting);
  const lastClose = useAppStore((state) => state.lastClose);
  const lastConnectError = useAppStore((state) => state.lastConnectError);
  const selfCheck = useAppStore((state) => state.selfCheck);
  const selectHost = useAppStore((state) => state.selectHost);
  const retryNow = useAppStore((state) => state.retryNow);
  const disconnect = useAppStore((state) => state.disconnect);
  const forgetHost = useAppStore((state) => state.forgetHost);
  const showToast = useAppStore((state) => state.showToast);
  const renameHost = useAppStore((state) => state.renameHost);
  const setPreferredTransport = useAppStore((state) => state.setPreferredTransport);
  const setHostGateway = useAppStore((state) => state.setHostGateway);
  const startPairingFlow = useAppStore((state) => state.startPairingFlow);
  const runSelfCheck = useAppStore((state) => state.runSelfCheck);
  const notifications = useAppStore((state) => state.notifications);
  const notificationSettingsBusy = useAppStore((state) => state.notificationSettingsBusy);
  const setHostNotificationPreferences = useAppStore((state) => state.setHostNotificationPreferences);
  const requestNotificationPermission = useAppStore((state) => state.requestNotificationPermission);
  const openNotificationSettings = useAppStore((state) => state.openNotificationSettings);
  const openBackgroundSettings = useAppStore((state) => state.openBackgroundSettings);

  const [confirmForget, setConfirmForget] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [gatewayUrlDraft, setGatewayUrlDraft] = useState("");
  const [gatewayPinDraft, setGatewayPinDraft] = useState("");

  const hostRow = hosts.find((row) => row.binding.hostId === hostId);
  const isCurrent = hostId === currentHostId;
  const isOnline = !hostRow?.revoked && (isCurrent ? phase.kind === "ready" : hostRow?.online === true);
  useEffect(() => {
    setConfirmForget(false); setConfirmDisconnect(false); setRenameOpen(false);
    renameBinding.current = null; forgetBinding.current = null; disconnectBinding.current = null;
  }, [hostId, hostRow?.binding.bindingId]);
  useEffect(() => {
    if (currentHostId !== hostId) {
      disconnectBinding.current = null;
      setConfirmDisconnect(false);
    }
  }, [currentHostId, hostId]);

  if (hostRow === undefined) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: TOP_INSET, paddingHorizontal: metrics.space.xl }}>
        <View style={{ flexDirection: "row", alignItems: "center", paddingVertical: metrics.space.md }}>
          <Pressable onPress={back} hitSlop={10}>
            <ChevronLeftIcon size={18} color={colors.text} />
          </Pressable>
        </View>
        <Card style={{ marginTop: metrics.space.xl, alignItems: "center", gap: metrics.space.md }}>
          <Text style={text(metrics.font.header, { weight: "600", color: colors.text })}>未找到电脑配对信息</Text>
          <ActionButton label="返回" variant="secondary" onPress={back} />
        </Card>
      </View>
    );
  }

  const { binding, revoked } = hostRow;
  const notificationHost = notifications.hosts.find((row) => row.hostId === hostId && row.bindingId === binding.bindingId);
  const notificationBusy = notificationSettingsBusy.includes(hostId);
  const notificationsAvailable = notifications.supported && !revoked;
  const channelLabels: Record<string, string> = {
    "cetus-session-results": "会话结果",
    "cetus-interactions": "审批、提问与手机授权",
    "cetus-background-connection": "后台连接状态",
    "cetus-phone-control": "手机查看与操作",
  };
  const closedChannels = Object.entries(notifications.channels ?? {}).filter(([, enabled]) => !enabled).map(([id]) => channelLabels[id] ?? "其他通知类别");
  const notificationStatus = !notifications.supported ? "当前安装版本暂不支持系统消息提醒"
    : !notifications.permissionGranted ? "系统通知尚未允许，提醒无法显示"
    : closedChannels.length > 0 ? `系统通知已允许，但以下类别已关闭：${closedChannels.join("、")}。对应提醒无法显示，请在系统通知设置中开启。`
    : "系统通知已允许";
  const backgroundStatus = !notifications.supported ? "当前安装版本不支持后台运行"
    : notificationHost?.background !== true ? "未开启后台连接"
    : notificationHost.suspended ? "已暂停，请点击连接或重试恢复"
    : !notifications.backgroundRunning ? "后台服务尚未运行，请检查通知权限和系统后台设置"
    : notificationHost.connected ? "后台连接已建立"
    : "后台服务运行中，正在连接这台电脑";

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: TOP_INSET }}>
      {/* Header */}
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
        <Pressable accessibilityRole="button" accessibilityLabel="返回电脑管理" onPress={back} hitSlop={10} style={{ padding: metrics.space.xs }}>
          <ChevronLeftIcon size={18} color={colors.text} />
        </Pressable>
        <View style={{ flex: 1, gap: 1 }}>
          <Text style={text(metrics.font.header, { weight: "600", color: colors.text })} numberOfLines={1}>
            {binding.hostName}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <DotIcon size={6} color={revoked ? colors.danger : isOnline ? colors.online : colors.textTertiary} />
            <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>
              {revoked ? "已吊销" : isCurrent ? phaseLabel(phase) : hostRow.online ? "在线（网关）" : "未连接（其他电脑）"}
            </Text>
          </View>
        </View>

        {!isCurrent && !revoked ? (
          <ActionButton
            label="切换并连接"
            size="sm"
            variant="primary"
            onPress={() => void selectHost(hostId)}
          />
        ) : null}
      </View>

      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: metrics.space.lg, gap: metrics.space.lg, paddingBottom: 40 }}>
        <View style={{ gap: metrics.space.sm }}>
          <Text style={text(metrics.font.tiny, { color: colors.textTertiary, weight: "600", letterSpacing: 0.6 })}>消息与后台运行</Text>
          <Card style={{ gap: metrics.space.md }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md }}>
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={text(metrics.font.body, { color: colors.text, weight: "600" })}>接收消息提醒</Text>
                <Text style={text(metrics.font.small, { color: colors.textSecondary })}>主会话结果、审批、提问和手机授权提醒</Text>
              </View>
              <Switch accessibilityLabel="接收这台电脑的消息提醒" value={notificationHost?.messages ?? false} disabled={!notificationsAvailable || notificationBusy}
                onValueChange={(messages) => void setHostNotificationPreferences(hostId, { messages })} />
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md }}>
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={text(metrics.font.body, { color: colors.text, weight: "600" })}>保持后台连接</Text>
                <Text style={text(metrics.font.small, { color: colors.textSecondary })}>离开 App 后继续连接，可为多台电脑分别开启</Text>
              </View>
              <Switch accessibilityLabel="保持这台电脑的后台连接" value={notificationHost?.background ?? false} disabled={!notificationsAvailable || notificationBusy}
                onValueChange={(background) => void setHostNotificationPreferences(hostId, { background })} />
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md }}>
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={text(metrics.font.body, { color: colors.text, weight: "600" })}>隐藏通知内容</Text>
                <Text style={text(metrics.font.small, { color: colors.textSecondary })}>通知栏只显示通用文案，不再提供快捷审批。锁屏始终不显示具体内容。</Text>
              </View>
              <Switch accessibilityLabel="隐藏这台电脑的通知内容" value={notificationHost?.hidePreview === true} disabled={!notificationsAvailable || notificationBusy}
                onValueChange={(hidePreview) => void setHostNotificationPreferences(hostId, { hidePreview })} />
            </View>
            <Text style={text(metrics.font.small, { color: colors.textSecondary })}>{backgroundStatus}</Text>
            <Text style={text(metrics.font.small, { color: notifications.permissionGranted && closedChannels.length === 0 ? colors.textSecondary : colors.danger })}>
              {notificationStatus}
            </Text>
            {notifications.backgroundRestricted === true ? <Text style={text(metrics.font.small, { color: colors.danger })}>系统已限制 Cetus 后台运行，可能无法保持连接。请在后台与省电设置中允许后台运行。</Text> : null}
            {notifications.batteryOptimizationIgnored === false ? <Text style={text(metrics.font.small, { color: colors.textSecondary })}>Cetus 当前受系统电池优化管理，锁屏后连接可能中断。可在后台与省电设置中调整。</Text> : null}
            {notifications.batteryOptimizationIgnored === true ? <Text style={text(metrics.font.small, { color: colors.textSecondary })}>已不受系统电池优化限制，仍需留意手机系统的其他后台限制。</Text> : null}
            {notifications.supported ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
                {!notifications.permissionGranted ? <ActionButton label="允许通知" size="sm" variant="secondary" onPress={() => void requestNotificationPermission()} /> : null}
                <ActionButton label="系统通知设置" size="sm" variant="secondary" onPress={() => void openNotificationSettings()} />
                <ActionButton label="后台与省电设置" size="sm" variant="secondary" onPress={() => void openBackgroundSettings()} />
              </View>
            ) : null}
            {notificationHost?.messages && notificationHost.connected && !notificationHost.completionSupported ? (
              <Text style={text(metrics.font.small, { color: colors.textSecondary })}>这台电脑暂不支持会话完成提醒，请更新电脑端组件。审批与提问提醒仍按实际能力提供。</Text>
            ) : null}
            {notifications.backgroundGuide ? <BackgroundGuideUi.BackgroundGuideCard key={`${hostId}:${binding.bindingId}`} guide={notifications.backgroundGuide} onOpen={async (step) => {
              const runtime = store.getState().deps?.notifications;
              if (runtime?.openBackgroundGuideStep) await runtime.openBackgroundGuideStep(step);
              else await openBackgroundSettings();
            }} /> : null}
            {notifications.error ? <Text style={text(metrics.font.small, { color: colors.danger })}>{notifications.error}</Text> : null}
            <Text style={text(metrics.font.small, { color: colors.textTertiary })}>
              未开启后台连接时，需要保持 App 在前台并连接这台电脑才能接收提醒。后台运行会增加耗电；系统省电限制可能中断连接，App 被系统结束后不保证继续收取。连接本身不会授予查看或操作手机的权限。
            </Text>
          </Card>
        </View>

        {/* Connection Parameters */}
        <View style={{ gap: metrics.space.sm }}>
          <Text style={text(metrics.font.tiny, { color: colors.textTertiary, weight: "600", letterSpacing: 0.6 })}>
            连接信息
          </Text>
          <Card style={{ gap: metrics.space.md }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <View style={{ gap: 2, flex: 1, paddingRight: metrics.space.md }}>
                <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>电脑备注名称</Text>
                <Text style={text(metrics.font.body, { color: colors.text, weight: "600" })}>
                  {binding.hostName}
                </Text>
              </View>
              <ActionButton
                label="修改名称"
                size="sm"
                variant="secondary"
                onPress={() => {
                  setNewName(binding.hostName);
                  renameBinding.current = binding.bindingId;
                  setRenameOpen(true);
                }}
              />
            </View>

            <Text style={text(metrics.font.small, { color: colors.textSecondary })}>备注名称只保存在本手机，不会修改电脑上的主机名称。</Text>
            <View style={{ gap: 2 }}>
              <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>最近成功连接</Text>
              <Text style={text(metrics.font.small, { color: colors.textSecondary })}>{binding.lastSeenAt === undefined ? "尚无成功连接记录" : formatRelativeTime(now, binding.lastSeenAt)}</Text>
            </View>

            <View style={{ gap: 2 }}>
              <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>操作系统与环境</Text>
              <Text style={text(metrics.font.body, { color: colors.text })}>
                {hostPlatformLabel(binding.platform)}
                {binding.dshVersion ? ` · DSH v${binding.dshVersion}` : ""}
                {binding.bridgeVersion ? ` · bridge v${binding.bridgeVersion}` : ""}
              </Text>
            </View>

            <View style={{ gap: 2 }}>
              <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>连接地址 (WebSocket URL)</Text>
              <Text selectable style={text(metrics.font.small, { color: colors.text, mono: true })}>
                {displayUrl(binding.wsUrl)}
              </Text>
            </View>

            <View style={{ gap: 2 }}>
              <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>TLS 证书指纹 (SHA-256)</Text>
              <Text selectable style={text(metrics.font.tiny, { color: colors.textSecondary, mono: true })}>
                {formatFingerprint(binding.tlsFp)}
              </Text>
            </View>

            <View style={{ gap: 2 }}>
              <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>主机标识 (Host ID)</Text>
              <Text selectable style={text(metrics.font.tiny, { color: colors.textTertiary, mono: true })}>
                {binding.hostId}
              </Text>
            </View>

            <View style={{ gap: 2 }}>
              <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>配对时间</Text>
              <Text style={text(metrics.font.small, { color: colors.textSecondary })}>
                {formatRelativeTime(now, binding.addedAt)}
              </Text>
            </View>
          </Card>
        </View>

        <View style={{ gap: metrics.space.sm }}>
          <Text style={text(metrics.font.tiny, { color: colors.textTertiary, weight: "600", letterSpacing: 0.6 })}>
            网关中继
          </Text>
          <Card style={{ gap: metrics.space.md }}>
            {hostHasGateway(binding) ? (
              <>
                <View style={{ gap: 2 }}>
                  <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>网关地址</Text>
                  <Text selectable style={text(metrics.font.small, { color: colors.text, mono: true })}>
                    {displayUrl(binding.gatewayUrl ?? "")}
                  </Text>
                </View>
                <View style={{ gap: 2 }}>
                  <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>网关证书指纹</Text>
                  <Text selectable style={text(metrics.font.tiny, { color: colors.textSecondary, mono: true })}>
                    {formatFingerprint(binding.gatewayPin ?? "")}
                  </Text>
                </View>
                <View style={{ gap: metrics.space.xs }}>
                  <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>优先连接方式</Text>
                  <View style={{ flexDirection: "row", gap: metrics.space.sm }}>
                    <ActionButton
                      label="主机连接"
                      size="sm"
                      variant={(binding.preferredTransport ?? "lan") === "lan" ? "primary" : "secondary"}
                      onPress={() => void setPreferredTransport(hostId, "lan")}
                    />
                    <ActionButton
                      label="网关中继"
                      size="sm"
                      variant={binding.preferredTransport === "relay" ? "primary" : "secondary"}
                      onPress={() => void setPreferredTransport(hostId, "relay")}
                    />
                  </View>
                </View>
              </>
            ) : (
              <Text style={text(metrics.font.small, { color: colors.textTertiary })}>
                未配置网关。配对二维码带有网关信息时会自动写入；也可在下方手动填写。
              </Text>
            )}
            <View style={{ gap: metrics.space.sm, borderTopWidth: 1, borderTopColor: colors.hairline, paddingTop: metrics.space.sm }}>
              <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>手动填写网关端点</Text>
              <View
                style={{
                  borderRadius: 10,
                  backgroundColor: colors.bgRow,
                  borderWidth: 1,
                  borderColor: colors.borderStrong,
                  paddingHorizontal: metrics.space.md,
                  height: 44,
                  justifyContent: "center",
                }}
              >
                <TextInput
                  value={gatewayUrlDraft}
                  onChangeText={setGatewayUrlDraft}
                  placeholder={binding.gatewayUrl ?? "wss://gateway.example:8443"}
                  placeholderTextColor={colors.textTertiary}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={{ color: colors.text, fontSize: metrics.font.small, fontFamily: "monospace" }}
                />
              </View>
              <View
                style={{
                  borderRadius: 10,
                  backgroundColor: colors.bgRow,
                  borderWidth: 1,
                  borderColor: colors.borderStrong,
                  paddingHorizontal: metrics.space.md,
                  height: 44,
                  justifyContent: "center",
                }}
              >
                <TextInput
                  value={gatewayPinDraft}
                  onChangeText={setGatewayPinDraft}
                  placeholder={binding.gatewayPin ?? "网关 SPKI 指纹"}
                  placeholderTextColor={colors.textTertiary}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={{ color: colors.text, fontSize: metrics.font.small, fontFamily: "monospace" }}
                />
              </View>
              <ActionButton
                label="保存网关端点"
                size="sm"
                variant="secondary"
                onPress={() => void setHostGateway(hostId, { url: gatewayUrlDraft, pin: gatewayPinDraft })}
              />
            </View>
          </Card>
        </View>

        {/* Connection Diagnostics (active host) */}
        {isCurrent ? (
          <View style={{ gap: metrics.space.sm }}>
            <Text style={text(metrics.font.tiny, { color: colors.textTertiary, weight: "600", letterSpacing: 0.6 })}>
              连接状态与诊断
            </Text>
            <Card style={{ gap: metrics.space.md }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                <View style={{ gap: 2 }}>
                  <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>当前状态</Text>
                  <Text style={text(metrics.font.body, { color: isOnline ? colors.online : colors.text, weight: "500" })}>
                    {phaseLabel(phase)}
                  </Text>
                </View>
                <Badge
                  label={reconnecting ? "自动重连中" : isOnline ? "稳定在线" : "未重连"}
                  tone={isOnline ? "success" : reconnecting ? "running" : "idle"}
                />
              </View>

              {lastConnectError !== undefined ? (
                <View style={{ padding: metrics.space.sm, borderRadius: 6, backgroundColor: colors.bgElevated }}>
                  <Text style={text(metrics.font.tiny, { color: colors.danger })}>
                    最近错误：{lastConnectError}
                  </Text>
                </View>
              ) : null}

              {lastClose !== undefined ? (
                <View style={{ gap: 2 }}>
                  <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>最近关闭原因</Text>
                  <Text style={text(metrics.font.small, { color: colors.textSecondary })}>
                    {String(lastClose.code)} ({closeCodeMeaning(lastClose.code)})
                    {lastClose.reason ? ` · ${lastClose.reason}` : ""}
                  </Text>
                </View>
              ) : null}

              <View style={{ flexDirection: "row", gap: metrics.space.sm }}>
                <ActionButton label="立即重试" size="sm" variant="primary" onPress={retryNow} />
                {isOnline ? (
                  <ActionButton label="断开连接" size="sm" variant="secondary" onPress={() => { disconnectBinding.current = binding.bindingId; setConfirmDisconnect(true); }} />
                ) : null}
              </View>

              {/* Simple Self-check Trigger */}
              <View style={{ borderTopWidth: 1, borderTopColor: colors.hairline, paddingTop: metrics.space.sm, gap: metrics.space.sm }}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                  <Text style={text(metrics.font.small, { color: colors.text, weight: "500" })}>运行连通性测试</Text>
                  <ActionButton
                    label={selfCheck.running ? "测试中…" : "开始测试"}
                    size="sm"
                    disabled={selfCheck.running}
                    onPress={() => void runSelfCheck({ includeSend: false })}
                  />
                </View>

                {selfCheck.results.length > 0 ? (
                  <View style={{ gap: 4, marginTop: 4 }}>
                    {selfCheck.results.map((step) => (
                      <View key={step.id} style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, paddingVertical: 2 }}>
                        <Badge label={selfTestStatusLabel(step.status)} tone={selfTestTone(step.status)} />
                        <Text style={[text(metrics.font.tiny, { color: colors.textSecondary }), { flex: 1 }]} numberOfLines={1}>
                          {step.label}
                        </Text>
                      </View>
                    ))}
                  </View>
                ) : null}
              </View>
            </Card>
          </View>
        ) : null}

        {/* Danger Zone */}
        <View style={{ gap: metrics.space.sm }}>
          <Text style={text(metrics.font.tiny, { color: colors.textTertiary, weight: "600", letterSpacing: 0.6 })}>
            配对管理
          </Text>
          <Card style={{ gap: metrics.space.sm }}>
            <ActionButton
              label="重新扫码配对"
              variant="secondary"
              onPress={() => startPairingFlow("scan")}
            />
            <ActionButton
              label="忘记此电脑（仅本手机）"
              variant="danger"
              disabled={forgetting}
              onPress={() => { forgetBinding.current = binding.bindingId; setConfirmForget(true); }}
            />
          </Card>
        </View>
      </ScrollView>

      {/* Rename Sheet */}
      <CodexSheet
        visible={renameOpen}
        onClose={() => { renameBinding.current = null; setRenameOpen(false); }}
        title="修改电脑名称"
        subtitle="设置此电脑在本手机上的备注名称"
        bottomInset={20}
        scroll={false}
      >
        <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
          <View
            style={{
              borderRadius: 10,
              backgroundColor: colors.bgRow,
              borderWidth: 1,
              borderColor: colors.borderStrong,
              paddingHorizontal: metrics.space.md,
              height: 48,
              justifyContent: "center",
            }}
          >
            <TextInput
              value={newName}
              onChangeText={setNewName}
              placeholder="请输入电脑备注名称"
              placeholderTextColor={colors.textTertiary}
              maxLength={32}
              style={{
                color: colors.text,
                fontSize: metrics.font.body,
              }}
            />
          </View>
          <View style={{ flexDirection: "row", gap: metrics.space.sm }}>
            <ActionButton
              label="保存"
              variant="primary"
              disabled={newName.trim().length === 0}
              onPress={async () => {
                const expected = renameBinding.current;
                if (expected === null || store.getState().hosts.find(row => row.binding.hostId === hostId)?.binding.bindingId !== expected) return;
                const ok = await renameHost(hostId, newName);
                if (ok && mounted.current && viewing.current === hostId && renameBinding.current === expected) setRenameOpen(false);
              }}
            />
            <ActionButton
              label="取消"
              variant="secondary"
              onPress={() => { renameBinding.current = null; setRenameOpen(false); }}
            />
          </View>
        </View>
      </CodexSheet>

      {/* Confirmation Sheets */}
      <ConfirmSheet
        visible={confirmForget}
        title={`在本手机忘记「${binding.hostName}」？`}
        message={`${isCurrent ? "当前电脑将断开连接。" : ""}将删除本手机保存的配对凭据，之后需重新扫码才能控制。此操作不会吊销电脑端已有授权；如需吊销，请在电脑端设备管理中处理。`}
        confirmLabel={forgetting ? "正在忘记…" : "忘记此电脑"}
        danger
        onConfirm={async () => {
          const expected = forgetBinding.current;
          if (forgetFlight.current !== null || expected === null || store.getState().hosts.find(row => row.binding.hostId === hostId)?.binding.bindingId !== expected) return;
          const token = {};
          forgetFlight.current = token;
          setForgetting(true); setConfirmForget(false);
          try {
            await forgetHost(hostId);
            const state = store.getState();
            const route = state.routes.at(-1);
            if (mounted.current && forgetFlight.current === token && viewing.current === hostId &&
                !state.hosts.some(row => row.binding.hostId === hostId) && route?.name === "host_detail" && route.hostId === hostId) back();
          } catch {
            if (mounted.current && forgetFlight.current === token && viewing.current === hostId &&
                store.getState().hosts.find(row => row.binding.hostId === hostId)?.binding.bindingId === expected) showToast("忘记此电脑失败，本机配对信息尚未确认删除，请重试", "error");
          } finally {
            if (forgetFlight.current === token) {
              forgetFlight.current = null;
              if (mounted.current) setForgetting(false);
            }
          }
        }}
        onClose={() => { forgetBinding.current = null; setConfirmForget(false); }}
      />

      <ConfirmSheet
        visible={confirmDisconnect}
        title="断开当前连接？"
        message="将暂时断开网络连接，停止后台自动重连。"
        confirmLabel="断开"
        onConfirm={() => {
          const expected = disconnectBinding.current;
          const state = store.getState();
          if (expected === null || state.currentHostId !== hostId ||
              state.hosts.find(row => row.binding.hostId === hostId)?.binding.bindingId !== expected) return;
          disconnectBinding.current = null;
          setConfirmDisconnect(false);
          void disconnect();
        }}
        onClose={() => { disconnectBinding.current = null; setConfirmDisconnect(false); }}
      />
      <ToastHost />
    </View>
  );
}
