import {
  PUSH_KINDS,
  WEBHOOK_CHANNELS,
  WEBHOOK_MAX_COOLDOWN_SECONDS,
  WEBHOOK_MAX_NAME_LENGTH,
  WEBHOOK_MAX_PER_ACCOUNT,
  type PushKind,
  type WebhookChannel,
  type WebhookView,
} from "@dsh-mobile/protocol";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Alert, Pressable, RefreshControl, Text, TextInput, View } from "react-native";

import { useAppStore } from "../store/AppStoreProvider.tsx";
import { computerPresentation, emptyComputers, noComputersSubscription } from "../store/platform-computers.ts";
import {
  WEBHOOK_CHANNEL_LABELS,
  WEBHOOK_ERROR_LABELS,
  WEBHOOK_KIND_LABELS,
  filterWebhooksForHost,
  webhookIsCircuitOpen,
} from "../store/platform-webhooks.ts";
import { CodexSwitch } from "../ui/codex/Controls.tsx";
import { RefreshIcon } from "../ui/codex/icons.tsx";
import { ManagementGroup, ManagementIconButton, ManagementPage, ManagementRow } from "../ui/codex/ManagementPage.tsx";
import { ActionButton, Hint, Pill, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";

interface DraftState {
  webhookId: string | null;
  name: string;
  channel: WebhookChannel;
  url: string;
  secret: string;
  clearSecret: boolean;
  enabled: boolean;
  hostIds: string[];
  kinds: PushKind[];
  whenOfflineOnly: boolean;
  cooldownSeconds: string;
  hasExistingSecret: boolean;
  existingUrlMask: string;
}

function emptyDraft(defaultHostId?: string): DraftState {
  return {
    webhookId: null,
    name: "",
    channel: "feishu",
    url: "",
    secret: "",
    clearSecret: false,
    enabled: true,
    hostIds: defaultHostId ? [defaultHostId] : [],
    kinds: ["approval/request", "question/request"],
    whenOfflineOnly: true,
    cooldownSeconds: "0",
    hasExistingSecret: false,
    existingUrlMask: "",
  };
}

function draftFromView(view: WebhookView): DraftState {
  return {
    webhookId: view.webhookId,
    name: view.name,
    channel: view.channel,
    url: "",
    secret: "",
    clearSecret: false,
    enabled: view.enabled,
    hostIds: [...view.hostIds],
    kinds: [...view.kinds],
    whenOfflineOnly: view.whenOfflineOnly,
    cooldownSeconds: String(view.cooldownSeconds),
    hasExistingSecret: view.hasSecret,
    existingUrlMask: view.urlMask,
  };
}

export function WebhookSettingsScreen({ initialHostId }: { initialHostId?: string }) {
  const back = useAppStore(state => state.back);
  const showToast = useAppStore(state => state.showToast);
  const { platformAccount: account, platformComputers: computers } = useAppStore(state => state.deps);
  const computerState = useSyncExternalStore(
    computers?.subscribe ?? noComputersSubscription,
    computers?.getSnapshot ?? emptyComputers,
  );
  const colors = useCodexColors();
  const fonts = useCodexFonts();

  const currentAccountId = account?.getAuthorizedSession()?.accountId ?? null;
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverEnabled, setServerEnabled] = useState(true);
  const [unsupportedMessage, setUnsupportedMessage] = useState<string | null>(null);
  const [webhooks, setWebhooks] = useState<WebhookView[]>([]);
  const [draft, setDraft] = useState<DraftState | null>(null);
  const [scopeFilter, setScopeFilter] = useState<"host" | "all">(initialHostId ? "host" : "all");
  const mounted = useRef(true);
  const requestSeq = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(async (isRefresh = false) => {
    const seq = ++requestSeq.current;
    if (!account || !currentAccountId) {
      setWebhooks([]);
      setUnsupportedMessage("当前未登录平台账号");
      setLoading(false);
      setRefreshing(false);
      return;
    }
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setUnsupportedMessage(null);
    const res = await account.listPushWebhooks();
    if (!mounted.current || seq !== requestSeq.current) return;
    setLoading(false);
    setRefreshing(false);
    if (!res.ok) {
      if (res.status === 404) setUnsupportedMessage("当前 Gateway 版本暂不支持 Webhook 离线提醒");
      else if (res.code === "authority/unavailable") setUnsupportedMessage("当前 Gateway 已禁用 Webhook 离线提醒");
      else setUnsupportedMessage("加载通知通道失败，请稍后重试");
      return;
    }
    setServerEnabled(res.value.enabled);
    setWebhooks(res.value.webhooks);
  }, [account, currentAccountId]);

  useEffect(() => {
    setWebhooks([]);
    setDraft(null);
    void load(false);
  }, [load]);

  const hostOptions = (computerState.rows ?? []).map(item => ({
    hostId: item.hostId,
    label: computerPresentation(computerState, item.hostId, item.displayName).title,
  }));
  const hostNameMap = new Map(hostOptions.map(item => [item.hostId, item.label]));
  const focusedHostLabel = initialHostId
    ? (hostNameMap.get(initialHostId) ?? initialHostId.slice(0, 10))
    : undefined;

  const visibleWebhooks = initialHostId && scopeFilter === "host"
    ? filterWebhooksForHost(webhooks, initialHostId)
    : webhooks;

  const toggleEnabled = async (item: WebhookView, next: boolean) => {
    if (!account || busy) return;
    setBusy(true);
    const res = await account.savePushWebhook({
      webhookId: item.webhookId,
      name: item.name,
      channel: item.channel,
      url: null,
      secret: null,
      clearSecret: false,
      enabled: next,
      hostIds: item.hostIds,
      kinds: item.kinds,
      whenOfflineOnly: item.whenOfflineOnly,
      cooldownSeconds: item.cooldownSeconds,
    });
    if (!mounted.current) return;
    setBusy(false);
    if (!res.ok) {
      showToast("更新开关失败", "error");
      return;
    }
    setWebhooks(prev => prev.map(row => row.webhookId === item.webhookId ? res.value.webhook : row));
    showToast(next ? "已启用通知通道" : "已停用通知通道");
  };

  const testWebhook = async (item: WebhookView) => {
    if (!account || busy) return;
    setBusy(true);
    const res = await account.testPushWebhook(item.webhookId);
    if (!mounted.current) return;
    setBusy(false);
    if (!res.ok) {
      showToast(res.code === "rate/limited" ? "试发过于频繁，请稍后再试" : "试发请求失败", "error");
      return;
    }
    setWebhooks(prev => prev.map(row => row.webhookId === item.webhookId ? res.value.webhook : row));
    if (res.value.ok) {
      showToast(`测试提醒已送达「${item.name}」`, "success");
    } else {
      const reason = res.value.errorCode ? WEBHOOK_ERROR_LABELS[res.value.errorCode] : "发送失败";
      showToast(`试发未送达：${reason}`, "error");
    }
  };

  const confirmDelete = (item: WebhookView) => {
    if (!account || busy) return;
    Alert.alert("删除通知通道", `确认删除「${item.name}」？删除后将不再接收该通道的离线提醒。`, [
      { text: "取消", style: "cancel" },
      {
        text: "删除",
        style: "destructive",
        onPress: () => {
          void (async () => {
            setBusy(true);
            const res = await account.deletePushWebhook(item.webhookId);
            if (!mounted.current) return;
            setBusy(false);
            if (!res.ok) { showToast("删除失败", "error"); return; }
            setWebhooks(prev => prev.filter(row => row.webhookId !== item.webhookId));
            if (draft?.webhookId === item.webhookId) setDraft(null);
            showToast("已删除通知通道");
          })();
        },
      },
    ]);
  };

  const submitDraft = async () => {
    if (!account || !draft || busy) return;
    const name = draft.name.trim();
    const url = draft.url.trim();
    const secret = draft.secret.trim();
    const cooldown = Number(draft.cooldownSeconds.trim() || "0");
    if (!name) { showToast("请填写通道名称", "error"); return; }
    if (draft.webhookId === null && !url) { showToast("请填写 HTTPS Webhook 地址", "error"); return; }
    if (url && !url.startsWith("https://")) { showToast("仅支持公网 HTTPS 地址", "error"); return; }
    if (draft.kinds.length === 0) { showToast("请至少选择一种提醒事件", "error"); return; }
    if (draft.channel === "gotify" && !secret && (!draft.hasExistingSecret || draft.clearSecret)) {
      showToast("Gotify 通道必须填写 App Token", "error");
      return;
    }
    if (!Number.isInteger(cooldown) || cooldown < 0 || cooldown > WEBHOOK_MAX_COOLDOWN_SECONDS) {
      showToast(`冷却间隔需为 0–${WEBHOOK_MAX_COOLDOWN_SECONDS} 秒`, "error");
      return;
    }
    setBusy(true);
    const res = await account.savePushWebhook({
      webhookId: draft.webhookId,
      name,
      channel: draft.channel,
      url: url || null,
      secret: secret || null,
      clearSecret: draft.clearSecret,
      enabled: draft.enabled,
      hostIds: draft.hostIds,
      kinds: draft.kinds,
      whenOfflineOnly: draft.whenOfflineOnly,
      cooldownSeconds: cooldown,
    });
    if (!mounted.current) return;
    setBusy(false);
    if (!res.ok) {
      showToast(res.code === "rate/limited" ? `最多可配置 ${WEBHOOK_MAX_PER_ACCOUNT} 个通道` : "保存失败，请检查 HTTPS 地址和配置项", "error");
      return;
    }
    setWebhooks(prev => {
      const exists = prev.some(row => row.webhookId === res.value.webhook.webhookId);
      return exists
        ? prev.map(row => row.webhookId === res.value.webhook.webhookId ? res.value.webhook : row)
        : [...prev, res.value.webhook];
    });
    setDraft(null);
    showToast("通知通道已保存", "success");
  };

  const toggleDraftKind = (kind: PushKind) => {
    if (!draft) return;
    const has = draft.kinds.includes(kind);
    const next = has ? draft.kinds.filter(k => k !== kind) : [...draft.kinds, kind];
    setDraft({ ...draft, kinds: next });
  };

  const toggleDraftHost = (hostId: string) => {
    if (!draft) return;
    const has = draft.hostIds.includes(hostId);
    const next = has ? draft.hostIds.filter(id => id !== hostId) : [...draft.hostIds, hostId];
    setDraft({ ...draft, hostIds: next });
  };

  const inputStyle = {
    minHeight: 44,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingHorizontal: metrics.space.md,
    paddingVertical: metrics.space.sm,
    color: colors.text,
    backgroundColor: colors.bgRow,
    fontSize: fonts.body,
  };

  const now = Date.now();
  const pageTitle = draft
    ? (draft.webhookId ? "编辑通知通道" : "新增通知通道")
    : "Webhook 离线提醒";

  return (
    <ManagementPage
      title={pageTitle}
      onBack={draft ? () => setDraft(null) : back}
      trailing={draft ? undefined : (
        <ManagementIconButton label="刷新通知通道" onPress={() => void load(true)} disabled={loading || refreshing || busy}>
          <RefreshIcon size={18} color={colors.text} />
        </ManagementIconButton>
      )}
      scrollProps={draft ? undefined : {
        refreshControl: <RefreshControl refreshing={refreshing} onRefresh={() => void load(true)} tintColor={colors.text} colors={[colors.text]} />,
      }}
    >
      {draft ? (
        <>
          <Hint>仅发送脱敏提醒（电脑名称、事件类型与时间），不传输任何会话正文、命令或代码 Diff。</Hint>
          <ManagementGroup title="基础配置">
            <View style={{ padding: metrics.space.md, gap: metrics.space.md }}>
              <View style={{ gap: metrics.space.xs }}>
                <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>通道类型</Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
                  {WEBHOOK_CHANNELS.map(ch => {
                    const selected = draft.channel === ch;
                    return (
                      <Pill
                        key={ch}
                        tone={selected ? "active" : "idle"}
                        accessibilityLabel={`通道类型 ${WEBHOOK_CHANNEL_LABELS[ch]}`}
                        onPress={() => setDraft({ ...draft, channel: ch })}
                      >
                        <Text style={text(fonts.small, { color: selected ? colors.text : colors.textSecondary, weight: selected ? "600" : "400" })}>
                          {WEBHOOK_CHANNEL_LABELS[ch]}
                        </Text>
                      </Pill>
                    );
                  })}
                </View>
              </View>
              <View style={{ gap: metrics.space.xs }}>
                <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>通道名称</Text>
                <TextInput
                  accessibilityLabel="通道名称"
                  value={draft.name}
                  onChangeText={value => setDraft({ ...draft, name: value })}
                  maxLength={WEBHOOK_MAX_NAME_LENGTH}
                  placeholder="例如：个人 Bark / 飞书群机器人"
                  placeholderTextColor={colors.textTertiary}
                  style={inputStyle}
                />
              </View>
              <View style={{ gap: metrics.space.xs }}>
                <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>Webhook URL（仅公网 HTTPS）</Text>
                <TextInput
                  accessibilityLabel="Webhook URL"
                  value={draft.url}
                  onChangeText={value => setDraft({ ...draft, url: value })}
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder={draft.webhookId ? `当前：${draft.existingUrlMask}（留空保持不变）` : "https://..."}
                  placeholderTextColor={colors.textTertiary}
                  style={inputStyle}
                />
              </View>
              <View style={{ gap: metrics.space.xs }}>
                <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>
                  {draft.channel === "gotify" ? "App Token（必填）" : "签名密钥 / Token（可选）"}
                </Text>
                <TextInput
                  accessibilityLabel={draft.channel === "gotify" ? "Gotify App Token" : "签名密钥或 Token"}
                  value={draft.secret}
                  onChangeText={value => setDraft({ ...draft, secret: value, clearSecret: false })}
                  autoCapitalize="none"
                  autoCorrect={false}
                  secureTextEntry
                  placeholder={draft.hasExistingSecret ? "已配置密钥（留空保持不变）" : "可选"}
                  placeholderTextColor={colors.textTertiary}
                  style={inputStyle}
                />
              </View>
            </View>
            {draft.hasExistingSecret ? (
              <ManagementRow
                label="清除已有密钥"
                subtitle="开启后保存将移除当前保存的密钥或 Token"
                value={
                  <CodexSwitch
                    accessibilityLabel="清除已有密钥"
                    value={draft.clearSecret}
                    onValueChange={v => setDraft({ ...draft, clearSecret: v, secret: v ? "" : draft.secret })}
                  />
                }
              />
            ) : null}
          </ManagementGroup>

          <ManagementGroup title="范围与事件" hint="电脑范围不选时，默认覆盖当前账号下全部已授权电脑。">
            <View style={{ padding: metrics.space.md, gap: metrics.space.md }}>
              <View style={{ gap: metrics.space.xs }}>
                <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>订阅事件</Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
                  {PUSH_KINDS.map(kind => {
                    const selected = draft.kinds.includes(kind);
                    return (
                      <Pill
                        key={kind}
                        tone={selected ? "active" : "idle"}
                        accessibilityLabel={`订阅事件 ${WEBHOOK_KIND_LABELS[kind]}`}
                        onPress={() => toggleDraftKind(kind)}
                      >
                        <Text style={text(fonts.small, { color: selected ? colors.text : colors.textSecondary, weight: selected ? "600" : "400" })}>
                          {WEBHOOK_KIND_LABELS[kind]}
                        </Text>
                      </Pill>
                    );
                  })}
                </View>
              </View>
              <View style={{ gap: metrics.space.xs }}>
                <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>电脑范围</Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
                  <Pill
                    tone={draft.hostIds.length === 0 ? "active" : "idle"}
                    accessibilityLabel="电脑范围 全部电脑"
                    onPress={() => setDraft({ ...draft, hostIds: [] })}
                  >
                    <Text style={text(fonts.small, { color: draft.hostIds.length === 0 ? colors.text : colors.textSecondary, weight: draft.hostIds.length === 0 ? "600" : "400" })}>
                      全部电脑
                    </Text>
                  </Pill>
                  {hostOptions.map(host => {
                    const selected = draft.hostIds.includes(host.hostId);
                    return (
                      <Pill
                        key={host.hostId}
                        tone={selected ? "active" : "idle"}
                        accessibilityLabel={`电脑 ${host.label}`}
                        onPress={() => toggleDraftHost(host.hostId)}
                      >
                        <Text style={text(fonts.small, { color: selected ? colors.text : colors.textSecondary, weight: selected ? "600" : "400" })}>
                          {host.label}
                        </Text>
                      </Pill>
                    );
                  })}
                </View>
              </View>
            </View>
          </ManagementGroup>

          <ManagementGroup title="触发策略">
            <ManagementRow
              label="仅在手机离线时发送"
              subtitle="当该账号的手机已连线该电脑时，避免重复推送"
              value={
                <CodexSwitch
                  accessibilityLabel="仅在手机离线时发送"
                  value={draft.whenOfflineOnly}
                  onValueChange={v => setDraft({ ...draft, whenOfflineOnly: v })}
                />
              }
            />
            <ManagementRow
              label="启用该通道"
              value={
                <CodexSwitch
                  accessibilityLabel="启用该通道"
                  value={draft.enabled}
                  onValueChange={v => setDraft({ ...draft, enabled: v })}
                />
              }
            />
            <View style={{ padding: metrics.space.md, gap: metrics.space.xs }}>
              <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>冷却间隔（秒，0 表示无冷却）</Text>
              <TextInput
                accessibilityLabel="冷却间隔秒数"
                value={draft.cooldownSeconds}
                onChangeText={value => setDraft({ ...draft, cooldownSeconds: value.replace(/[^\d]/g, "") })}
                keyboardType="number-pad"
                placeholder="0"
                placeholderTextColor={colors.textTertiary}
                style={inputStyle}
              />
            </View>
          </ManagementGroup>

          <View style={{ flexDirection: "row", gap: metrics.space.sm }}>
            <ActionButton label="取消" variant="secondary" style={{ flex: 1 }} onPress={() => setDraft(null)} disabled={busy} />
            <ActionButton label={busy ? "保存中…" : "保存通道"} variant="primary" style={{ flex: 1 }} onPress={() => void submitDraft()} disabled={busy} />
          </View>
        </>
      ) : (
        <>
          <Hint>
            在国内无 GMS / FCM 环境下，可通过飞书、企业微信、钉钉、Bark、Gotify 或通用 Webhook 接收离线待审批、待回答和回合完成提醒。Gateway 仅发送脱敏提示，绝不泄露会话正文、命令或 Diff。
          </Hint>

          {initialHostId && focusedHostLabel ? (
            <View
              accessibilityRole="radiogroup"
              accessibilityLabel="通道筛选范围"
              style={{
                flexDirection: "row",
                padding: 3,
                gap: 3,
                borderWidth: 1,
                borderColor: colors.border,
                borderRadius: 12,
                backgroundColor: colors.bgRow,
              }}
            >
              {([
                { value: "host", label: `覆盖「${focusedHostLabel}」` },
                { value: "all", label: `全部通道（${webhooks.length}）` },
              ] as const).map(option => {
                const selected = scopeFilter === option.value;
                return (
                  <Pressable
                    key={option.value}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                    onPress={() => setScopeFilter(option.value)}
                    style={({ pressed }) => ({
                      flex: 1,
                      minHeight: 40,
                      borderRadius: 9,
                      alignItems: "center",
                      justifyContent: "center",
                      paddingHorizontal: metrics.space.sm,
                      backgroundColor: selected ? colors.bg : pressed ? colors.bgPill : "transparent",
                    })}
                  >
                    <Text numberOfLines={1} style={text(fonts.small, { color: selected ? colors.text : colors.textSecondary, weight: selected ? "600" : "400" })}>
                      {option.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}

          {loading ? (
            <ManagementGroup title="已配置通道">
              <ManagementRow label="正在加载…" />
            </ManagementGroup>
          ) : unsupportedMessage ? (
            <ManagementGroup title="状态">
              <ManagementRow label={unsupportedMessage} />
            </ManagementGroup>
          ) : (
            <>
              <ManagementGroup
                title={
                  initialHostId && scopeFilter === "host" && focusedHostLabel
                    ? `覆盖「${focusedHostLabel}」的通道（${visibleWebhooks.length}）`
                    : `已配置通道（${webhooks.length} / ${WEBHOOK_MAX_PER_ACCOUNT}）`
                }
                hint={
                  initialHostId && scopeFilter === "host"
                    ? "包含范围设为「全部电脑」的全局通道，以及显式关联此电脑的通道。"
                    : undefined
                }
              >
                {!serverEnabled ? (
                  <ManagementRow label="服务端已禁用 Webhook 通知" />
                ) : visibleWebhooks.length === 0 ? (
                  <ManagementRow
                    label={initialHostId && scopeFilter === "host" ? "当前电脑尚未关联通知通道" : "尚未添加通知通道"}
                    subtitle={
                      initialHostId && scopeFilter === "host" && focusedHostLabel
                        ? `点击下方按钮为「${focusedHostLabel}」新建一个通道`
                        : "点击下方按钮新建一个通道"
                    }
                  />
                ) : (
                  visibleWebhooks.map(item => {
                    const circuitOpen = webhookIsCircuitOpen(item, now);
                    const scope = item.hostIds.length === 0
                      ? "全部电脑"
                      : item.hostIds.map(id => hostNameMap.get(id) ?? id.slice(0, 10)).join("、");
                    const events = item.kinds.map(k => WEBHOOK_KIND_LABELS[k]).join(" / ");
                    const statusTone = !item.enabled ? "idle" : circuitOpen ? "danger" : "success";
                    const statusText = !item.enabled ? "已停用" : circuitOpen ? "已熔断" : "正常";
                    const statusColor = !item.enabled ? colors.textTertiary : circuitOpen ? colors.danger : colors.online;
                    return (
                      <View key={item.webhookId} style={{ padding: metrics.space.md, gap: metrics.space.sm }}>
                        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: metrics.space.sm }}>
                          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.xs, flexWrap: "wrap" }}>
                              <Text style={text(fonts.body, { color: colors.text, weight: "600" })} numberOfLines={1}>
                                {item.name}
                              </Text>
                              <Pill
                                tone={statusTone}
                                style={{ minHeight: 22, paddingVertical: 2, paddingHorizontal: 8, borderRadius: 11 }}
                              >
                                <Text style={text(fonts.micro, { color: statusColor, weight: "600" })}>{statusText}</Text>
                              </Pill>
                            </View>
                            <Text style={text(fonts.tiny, { color: colors.textTertiary })} numberOfLines={1}>
                              {WEBHOOK_CHANNEL_LABELS[item.channel]} · {item.urlMask}
                            </Text>
                          </View>
                          <CodexSwitch
                            accessibilityLabel={`启用或停用 ${item.name}`}
                            value={item.enabled}
                            disabled={busy}
                            onValueChange={v => void toggleEnabled(item, v)}
                          />
                        </View>
                        <Text style={text(fonts.small, { color: colors.textSecondary })}>
                          范围：{scope} · 事件：{events} · {item.whenOfflineOnly ? "仅离线发送" : "始终发送"}
                        </Text>
                        {item.lastErrorCode ? (
                          <Text style={text(fonts.small, { color: colors.danger })}>
                            最近异常：{WEBHOOK_ERROR_LABELS[item.lastErrorCode]}
                          </Text>
                        ) : null}
                        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm, paddingTop: 2 }}>
                          <ActionButton label="试发测试" variant="secondary" size="sm" disabled={busy} onPress={() => void testWebhook(item)} />
                          <ActionButton label="编辑" variant="secondary" size="sm" disabled={busy} onPress={() => setDraft(draftFromView(item))} />
                          <ActionButton label="删除" variant="danger" size="sm" disabled={busy} onPress={() => confirmDelete(item)} />
                        </View>
                      </View>
                    );
                  })
                )}
              </ManagementGroup>
              {serverEnabled && webhooks.length < WEBHOOK_MAX_PER_ACCOUNT ? (
                <ActionButton
                  label={
                    initialHostId && scopeFilter === "host" && focusedHostLabel
                      ? `为「${focusedHostLabel}」添加通知通道`
                      : "添加通知通道"
                  }
                  variant="primary"
                  onPress={() => setDraft(emptyDraft(initialHostId && scopeFilter === "host" ? initialHostId : undefined))}
                  disabled={busy}
                />
              ) : null}
            </>
          )}
        </>
      )}
    </ManagementPage>
  );
}
