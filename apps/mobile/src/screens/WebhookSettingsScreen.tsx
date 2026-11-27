import {
  PUSH_KINDS,
  WEBHOOK_CHANNELS,
  WEBHOOK_MAX_COOLDOWN_SECONDS,
  WEBHOOK_MAX_NAME_LENGTH,
  WEBHOOK_MAX_PER_ACCOUNT,
  type PushKind,
  type WebhookChannel,
  type WebhookErrorCode,
  type WebhookView,
} from "@dsh-mobile/protocol";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Alert, Pressable, Text, TextInput, View } from "react-native";

import { useAppStore } from "../store/AppStoreProvider.tsx";
import { emptyComputers, noComputersSubscription } from "../store/platform-computers.ts";
import { CodexSwitch } from "../ui/codex/Controls.tsx";
import { RefreshIcon } from "../ui/codex/icons.tsx";
import { ManagementGroup, ManagementPage, ManagementRow } from "../ui/codex/ManagementPage.tsx";
import { ActionButton, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";

const CHANNEL_LABELS: Record<WebhookChannel, string> = {
  feishu: "飞书",
  wecom: "企业微信",
  dingtalk: "钉钉",
  bark: "Bark",
  gotify: "Gotify",
  generic: "通用",
};

const KIND_LABELS: Record<PushKind, string> = {
  "approval/request": "待审批",
  "question/request": "待回答",
  "session/turn-ended": "回合完成",
};

const ERROR_LABELS: Record<WebhookErrorCode, string> = {
  ssrf_blocked: "目标地址被安全策略拦截（仅允许公网 HTTPS）",
  redirect_blocked: "目标返回 3xx 重定向（已拒绝）",
  tls_error: "TLS 证书校验失败",
  timeout: "请求超时",
  network_error: "网络连接失败",
  http_4xx: "目标返回 4xx 错误",
  http_5xx: "目标返回 5xx 错误",
  provider_rejected: "平台拒绝推送（请核对密钥或参数）",
  circuit_open: "连续失败已触发熔断",
  invalid_config: "通道配置无效",
};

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

function emptyDraft(): DraftState {
  return {
    webhookId: null,
    name: "",
    channel: "feishu",
    url: "",
    secret: "",
    clearSecret: false,
    enabled: true,
    hostIds: [],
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

export function WebhookSettingsScreen() {
  const back = useAppStore(state => state.back);
  const showToast = useAppStore(state => state.showToast);
  const { platformAccount: account, platformComputers: computers } = useAppStore(state => state.deps);
  const computerState = useSyncExternalStore(
    computers?.subscribe ?? noComputersSubscription,
    computers?.getSnapshot ?? emptyComputers,
  );
  const colors = useCodexColors();
  const fonts = useCodexFonts();

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [serverEnabled, setServerEnabled] = useState(true);
  const [unsupportedMessage, setUnsupportedMessage] = useState<string | null>(null);
  const [webhooks, setWebhooks] = useState<WebhookView[]>([]);
  const [draft, setDraft] = useState<DraftState | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(async () => {
    if (!account) {
      setUnsupportedMessage("当前未配置平台账号客户端");
      setLoading(false);
      return;
    }
    setLoading(true);
    setUnsupportedMessage(null);
    const res = await account.listPushWebhooks();
    if (!mounted.current) return;
    setLoading(false);
    if (!res.ok) {
      if (res.status === 404) setUnsupportedMessage("当前 Gateway 版本暂不支持 Webhook 离线提醒");
      else if (res.code === "authority/unavailable") setUnsupportedMessage("当前 Gateway 已禁用 Webhook 离线提醒");
      else setUnsupportedMessage("加载通知通道失败，请稍后重试");
      return;
    }
    setServerEnabled(res.value.enabled);
    setWebhooks(res.value.webhooks);
  }, [account]);

  useEffect(() => { void load(); }, [load]);

  const hostOptions = (computerState.rows ?? []).map(item => ({
    hostId: item.hostId,
    label: computerState.preferences.get(item.hostId)?.displayNameOverride || item.displayName || item.hostId.slice(0, 10),
  }));
  const hostNameMap = new Map(hostOptions.map(item => [item.hostId, item.label]));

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
      const reason = res.value.errorCode ? ERROR_LABELS[res.value.errorCode] : "发送失败";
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
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: metrics.radius.card,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: colors.text,
    backgroundColor: colors.bgElevated,
    fontSize: fonts.body,
  };

  const chipStyle = (selected: boolean) => ({
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: metrics.radius.chip,
    borderWidth: 1,
    borderColor: selected ? colors.accent : colors.border,
    backgroundColor: selected ? colors.accentSoft : colors.bgElevated,
  });

  const now = Date.now();

  return (
    <ManagementPage
      title="Webhook 离线提醒"
      onBack={draft ? () => setDraft(null) : back}
      trailing={draft ? undefined : (
        <Pressable onPress={() => void load()} accessibilityLabel="刷新通知通道" style={{ padding: 6 }}>
          <RefreshIcon size={18} color={colors.textSecondary} />
        </Pressable>
      )}
    >
      {draft ? (
        <ManagementGroup title={draft.webhookId ? "编辑通道" : "新增通知通道"}>
          <View style={{ padding: 14, gap: 12 }}>
            <Text style={text(fonts.small, { color: colors.textTertiary })}>
              仅发送脱敏提醒（电脑名称、事件类型与时间），不传输任何会话正文或代码 Diff。
            </Text>
            <View style={{ gap: 6 }}>
              <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>通道类型</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {WEBHOOK_CHANNELS.map(ch => {
                  const selected = draft.channel === ch;
                  return (
                    <Pressable key={ch} onPress={() => setDraft({ ...draft, channel: ch })} style={chipStyle(selected)}>
                      <Text style={text(fonts.small, { color: selected ? colors.accent : colors.text, weight: selected ? "600" : "400" })}>
                        {CHANNEL_LABELS[ch]}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
            <View style={{ gap: 6 }}>
              <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>通道名称</Text>
              <TextInput
                value={draft.name}
                onChangeText={value => setDraft({ ...draft, name: value })}
                maxLength={WEBHOOK_MAX_NAME_LENGTH}
                placeholder="例如：个人 Bark / 飞书群机器人"
                placeholderTextColor={colors.textTertiary}
                style={inputStyle}
              />
            </View>
            <View style={{ gap: 6 }}>
              <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>Webhook URL（仅公网 HTTPS）</Text>
              <TextInput
                value={draft.url}
                onChangeText={value => setDraft({ ...draft, url: value })}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder={draft.webhookId ? `当前：${draft.existingUrlMask}（留空保持不变）` : "https://..."}
                placeholderTextColor={colors.textTertiary}
                style={inputStyle}
              />
            </View>
            <View style={{ gap: 6 }}>
              <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>
                {draft.channel === "gotify" ? "App Token（必填）" : "签名密钥 / Token（可选）"}
              </Text>
              <TextInput
                value={draft.secret}
                onChangeText={value => setDraft({ ...draft, secret: value, clearSecret: false })}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                placeholder={draft.hasExistingSecret ? "已配置密钥（留空保持不变）" : "可选"}
                placeholderTextColor={colors.textTertiary}
                style={inputStyle}
              />
              {draft.hasExistingSecret ? (
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingTop: 4 }}>
                  <Text style={text(fonts.small, { color: colors.textSecondary })}>清除已有密钥</Text>
                  <CodexSwitch accessibilityLabel="清除已有密钥" value={draft.clearSecret} onValueChange={v => setDraft({ ...draft, clearSecret: v, secret: v ? "" : draft.secret })} />
                </View>
              ) : null}
            </View>
            <View style={{ gap: 6 }}>
              <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>订阅事件</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {PUSH_KINDS.map(kind => {
                  const selected = draft.kinds.includes(kind);
                  return (
                    <Pressable key={kind} onPress={() => toggleDraftKind(kind)} style={chipStyle(selected)}>
                      <Text style={text(fonts.small, { color: selected ? colors.accent : colors.text, weight: selected ? "600" : "400" })}>
                        {KIND_LABELS[kind]}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
            <View style={{ gap: 6 }}>
              <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>电脑范围（不选则为全部已授权电脑）</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <Pressable onPress={() => setDraft({ ...draft, hostIds: [] })} style={chipStyle(draft.hostIds.length === 0)}>
                  <Text style={text(fonts.small, { color: draft.hostIds.length === 0 ? colors.accent : colors.text, weight: draft.hostIds.length === 0 ? "600" : "400" })}>
                    全部电脑
                  </Text>
                </Pressable>
                {hostOptions.map(host => {
                  const selected = draft.hostIds.includes(host.hostId);
                  return (
                    <Pressable key={host.hostId} onPress={() => toggleDraftHost(host.hostId)} style={chipStyle(selected)}>
                      <Text style={text(fonts.small, { color: selected ? colors.accent : colors.text, weight: selected ? "600" : "400" })}>
                        {host.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Text style={text(fonts.body, { color: colors.text })}>仅在手机离线时发送</Text>
              <CodexSwitch accessibilityLabel="仅在手机离线时发送" value={draft.whenOfflineOnly} onValueChange={v => setDraft({ ...draft, whenOfflineOnly: v })} />
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Text style={text(fonts.body, { color: colors.text })}>启用该通道</Text>
              <CodexSwitch accessibilityLabel="启用该通道" value={draft.enabled} onValueChange={v => setDraft({ ...draft, enabled: v })} />
            </View>
            <View style={{ gap: 6 }}>
              <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>冷却间隔（秒，0 表示无冷却）</Text>
              <TextInput
                value={draft.cooldownSeconds}
                onChangeText={value => setDraft({ ...draft, cooldownSeconds: value.replace(/[^\d]/g, "") })}
                keyboardType="number-pad"
                placeholder="0"
                placeholderTextColor={colors.textTertiary}
                style={inputStyle}
              />
            </View>
            <View style={{ flexDirection: "row", gap: 10, paddingTop: 4 }}>
              <ActionButton label="取消" variant="secondary" onPress={() => setDraft(null)} disabled={busy} />
              <ActionButton label={busy ? "保存中…" : "保存通道"} variant="primary" onPress={() => void submitDraft()} disabled={busy} />
            </View>
          </View>
        </ManagementGroup>
      ) : (
        <>
          <ManagementGroup title="说明">
            <View style={{ padding: 14, gap: 6 }}>
              <Text style={text(fonts.small, { color: colors.textSecondary })}>
                在国内无 GMS / FCM 环境下，可通过飞书、企业微信、钉钉、Bark、Gotify 或通用 Webhook 接收离线待审批、待回答和回合完成提醒。
              </Text>
              <Text style={text(fonts.tiny, { color: colors.textTertiary })}>
                Gateway 仅发送脱敏提示，绝不经公网泄露会话正文、命令或 Diff。
              </Text>
            </View>
          </ManagementGroup>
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
              <ManagementGroup title={`已配置通道（${webhooks.length} / ${WEBHOOK_MAX_PER_ACCOUNT}）`}>
                {!serverEnabled ? (
                  <ManagementRow label="服务端已禁用 Webhook 通知" />
                ) : webhooks.length === 0 ? (
                  <ManagementRow label="尚未添加通知通道" subtitle="点击下方按钮新建一个通道" />
                ) : (
                  webhooks.map(item => {
                    const circuitOpen = item.circuitOpenUntil !== null && item.circuitOpenUntil > now;
                    const scope = item.hostIds.length === 0
                      ? "全部电脑"
                      : item.hostIds.map(id => hostNameMap.get(id) ?? id.slice(0, 10)).join("、");
                    const events = item.kinds.map(k => KIND_LABELS[k]).join(" / ");
                    const statusText = !item.enabled ? "已停用" : circuitOpen ? "已熔断" : "正常";
                    return (
                      <View key={item.webhookId} style={{ padding: 14, gap: 8, borderBottomWidth: 1, borderBottomColor: colors.hairline }}>
                        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                          <View style={{ flex: 1 }}>
                            <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>
                              {item.name} · {CHANNEL_LABELS[item.channel]}
                            </Text>
                            <Text style={text(fonts.tiny, { color: colors.textTertiary })} numberOfLines={1}>
                              {item.urlMask}
                            </Text>
                          </View>
                          <CodexSwitch accessibilityLabel={`启用或停用 ${item.name}`} value={item.enabled} disabled={busy} onValueChange={v => void toggleEnabled(item, v)} />
                        </View>
                        <Text style={text(fonts.small, { color: colors.textSecondary })}>
                          状态：{statusText} · 范围：{scope} · 事件：{events} · {item.whenOfflineOnly ? "仅离线发送" : "始终发送"}
                        </Text>
                        {item.lastErrorCode ? (
                          <Text style={text(fonts.small, { color: colors.danger })}>
                            最近异常：{ERROR_LABELS[item.lastErrorCode]}
                          </Text>
                        ) : null}
                        <View style={{ flexDirection: "row", gap: 8, paddingTop: 2 }}>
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
                <View style={{ paddingHorizontal: 16, paddingBottom: 24 }}>
                  <ActionButton label="添加通知通道" variant="primary" onPress={() => setDraft(emptyDraft())} disabled={busy} />
                </View>
              ) : null}
            </>
          )}
        </>
      )}
    </ManagementPage>
  );
}
