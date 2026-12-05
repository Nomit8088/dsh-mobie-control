import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Alert, AppState, Image, Linking, Modal, Text, TextInput, View } from "react-native";
import {
  BOT_CAP_CLI_CONNECTORS,
  BotError,
  isCliQrPng,
  isFeishuVerificationUrl,
  isGitHubDeviceUserCode,
  isGitHubDeviceVerificationUrl,
  type BotCliAttemptState,
  type BotCliChallenge,
  type BotCliConnection,
  type BotCliConnectionRequest,
  type BotCliConnector,
  type BotContextV1,
} from "@dsh-mobile/protocol";
import type { PluginClipboard } from "../contracts/plugin-interactions.ts";
import type { BotStore } from "../store/bot-store.ts";
import { CodexSwitch } from "../ui/codex/Controls.tsx";
import { ChatBubbleIcon, CodeBracketsIcon, GlobeIcon } from "../ui/codex/icons.tsx";
import { ManagementGroup, ManagementHero, ManagementPage, ManagementRow, ManagementTile } from "../ui/codex/ManagementPage.tsx";
import { ActionButton, Card, Hint, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { usePlatformAction } from "../ui/codex/usePlatformAction.ts";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import type { ConnectionBotTarget } from "./bot-connector-types.ts";

const CONNECTOR_META = {
  github: {
    title: "GitHub",
    subtitle: "通过 gh CLI 读写仓库、Issue、PR 与 Actions",
    accountTitle: "GitHub 账号",
    connect: "连接 GitHub",
    reconnect: "重新授权 GitHub",
    disconnect: "断开 GitHub 连接",
    accountHint: "使用 GitHub 设备码或 Personal Access Token 登录。同一账号在此节点上的所有 Bot 共享登录，连接后即用。",
    icon: CodeBracketsIcon,
  },
  feishu: {
    title: "飞书",
    subtitle: "通过飞书 CLI 读写日历、云文档与协同数据",
    accountTitle: "飞书账号",
    connect: "连接飞书",
    reconnect: "重新授权飞书",
    disconnect: "断开飞书连接",
    accountHint: "授权链接与二维码只在此页面展示，不会写入对话记录。同一账号在此节点上的所有 Bot 共享登录，连接后即用。",
    icon: GlobeIcon,
  },
  wecom: {
    title: "企业微信",
    subtitle: "通过企业微信 CLI 读写文档与企业协同数据",
    accountTitle: "企业微信账号",
    connect: "连接企业微信",
    reconnect: "重新扫码登录",
    disconnect: "断开企业微信连接",
    accountHint: "使用企业微信扫描页面二维码完成登录。同一账号在此节点上的所有 Bot 共享登录，连接后即用。",
    icon: ChatBubbleIcon,
  },
} as const satisfies Record<BotCliConnector, {
  title: string;
  subtitle: string;
  accountTitle: string;
  connect: string;
  reconnect: string;
  disconnect: string;
  accountHint: string;
  icon: typeof GlobeIcon;
}>;

const attemptNotices: Record<BotCliAttemptState, string> = {
  pending: "尚未完成授权。请在浏览器或对应客户端确认后返回检查。",
  connected: "授权已完成，已自动对此账号的 Bot 启用。",
  failed: "授权未完成，请重新连接。",
  expired: "授权请求已过期，请重新发起连接。",
  cancelled: "已取消本次授权。",
};

const noSubscription = () => () => {};

type Attempt = { id: string; scope: string; connector: BotCliConnector; challenge: BotCliChallenge };
type ConnectionView =
  | { state: "loading" }
  | { state: "ready"; connection: BotCliConnection | null }
  | { state: "error"; message: string };

function cliError(error: unknown, fallback: string) {
  if (error instanceof BotError) {
    if (error.code === "protocol/unknown-method" || error.code === "capability/unavailable") {
      return "此 Bot 节点尚未安装对应 CLI 工具，或当前账号未开启连接器权限。";
    }
    if (error.code === "cli/connection-conflict") return "连接状态已更新，请刷新后重试。";
    if (error.code === "transport/rate-limited") return "暂时无法发起新的授权，请稍后再试。";
    if (error.code === "auth/invalid") return "凭据校验失败，请检查 Token 权限与有效性后重试。";
  }
  return fallback;
}

function validateChallenge(connector: BotCliConnector, challenge: BotCliChallenge): string | null {
  if (challenge.kind === "device_code") {
    if (!isGitHubDeviceVerificationUrl(challenge.verificationUrl) || !isGitHubDeviceUserCode(challenge.userCode)) {
      return "节点返回的 GitHub 设备授权信息无效。";
    }
    return null;
  }
  if (challenge.kind === "url") {
    if (connector === "feishu" && !isFeishuVerificationUrl(challenge.url)) return "节点返回的飞书授权链接无效。";
    if (challenge.qrPngBase64 && !isCliQrPng(challenge.qrPngBase64)) return "节点返回的二维码无效。";
    return null;
  }
  if (!isCliQrPng(challenge.qrPngBase64)) return "节点返回的二维码无效。";
  return null;
}

export function BotCliConnectionScreen({ store, target, connector, isCurrent, clipboard, onClose }: {
  store: BotStore | null;
  target: ConnectionBotTarget;
  connector: BotCliConnector;
  isCurrent: () => boolean;
  clipboard?: PluginClipboard;
  onClose: () => void;
}) {
  const getContext = useCallback(() => {
    const active = store?.getSnapshot().active;
    return active?.nodeId === target.nodeId && active.botId === target.botId && active.connectionState === "connected"
      ? active.context : null;
  }, [store, target.botId, target.nodeId]);
  const context = useSyncExternalStore(store?.subscribe ?? noSubscription, getContext);
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const scope = context ? JSON.stringify([context.registrationId, context.authEpoch.account, context.authEpoch.node,
    context.authEpoch.registration, context.authEpoch.botGrant]) : null;
  useEffect(() => {
    if (scope && attempt && attempt.scope !== scope) setAttempt(null);
  }, [attempt, scope]);

  const enabled = context?.cliConnectors?.[connector] === true && context.negotiatedCaps.includes(BOT_CAP_CLI_CONNECTORS);
  const meta = CONNECTOR_META[connector];

  if (store && context && scope && enabled) {
    return <CliConnectionPage key={`${context.leaseId}:${connector}`} store={store} context={context} target={target}
      connector={connector} isCurrent={isCurrent} clipboard={clipboard}
      attempt={attempt?.scope === scope && attempt.connector === connector ? attempt : null}
      setAttempt={value => setAttempt(value && { ...value, scope })} onClose={onClose} />;
  }
  return <CliLayout title={meta.title} target={target} onClose={onClose}>
    <Hint accessibilityLiveRegion="polite">
      {context ? `此 Bot 节点尚未配置 ${meta.title} CLI，或需要升级节点版本。` : `请先连接「${target.displayName}」后再管理 ${meta.title}。`}
    </Hint>
  </CliLayout>;
}

function CliLayout({ title, target, trailing, children, onClose }: {
  title: string;
  target: ConnectionBotTarget;
  trailing?: ReactNode;
  children: ReactNode;
  onClose: () => void;
}) {
  return <Modal visible animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
    <KeyboardViewport>
      <ManagementPage title={title} onBack={onClose} trailing={trailing} columns={false}>
        <ManagementGroup>
          <ManagementRow label="当前 Bot" value={target.displayName} />
        </ManagementGroup>
        {children}
      </ManagementPage>
    </KeyboardViewport>
  </Modal>;
}

function CliConnectionPage({ store, context, target, connector, isCurrent, clipboard, attempt, setAttempt, onClose }: {
  store: BotStore;
  context: BotContextV1;
  target: ConnectionBotTarget;
  connector: BotCliConnector;
  isCurrent: () => boolean;
  clipboard?: PluginClipboard;
  attempt: Attempt | null;
  setAttempt: (value: Omit<Attempt, "scope"> | null) => void;
  onClose: () => void;
}) {
  const meta = CONNECTOR_META[connector];
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { busy, notice, run } = usePlatformAction(context);
  const [view, setView] = useState<ConnectionView>({ state: "loading" });
  const [patOpen, setPatOpen] = useState(false);
  const [patInput, setPatInput] = useState("");
  const [foregroundPass, setForegroundPass] = useState(0);
  const handledPass = useRef(-1);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const current = useCallback((signal: AbortSignal) => mounted.current && !signal.aborted
    && isCurrent() && store.isCurrentCliConnection(context), [context, isCurrent, store]);

  const request = useCallback(async (input: BotCliConnectionRequest, signal: AbortSignal) => {
    if (!current(signal)) return;
    const result = await store.cliConnection(context, input, signal);
    if (current(signal)) return result;
  }, [context, current, store]);

  const readView = useCallback(async (signal: AbortSignal) => {
    try {
      const result = await request({ action: "view", connector }, signal);
      if (result?.action === "view") {
        setView({ state: "ready", connection: result.connection });
        return result.connection;
      }
    } catch (error) {
      if (current(signal)) setView({ state: "error", message: cliError(error, `无法读取 ${meta.title} 连接状态，请刷新。`) });
    }
  }, [connector, current, meta.title, request]);

  const settle = useCallback((action: "status" | "cancel") => {
    if (!attempt) return;
    run(async signal => {
      try {
        const result = await request({ action, attemptId: attempt.id }, signal);
        if (!result || !("state" in result)) return;
        if (result.state === "pending") return attemptNotices.pending;
        setAttempt(null);
        await readView(signal);
        return attemptNotices[result.state];
      } catch (error) {
        if (current(signal)) return cliError(error, action === "cancel" ? "无法取消授权，请重试。" : "无法检查授权状态，请重试。");
      }
    });
  }, [attempt, current, readView, request, run, setAttempt]);

  const refresh = useCallback(() => {
    if (attempt) settle("status");
    else run(async signal => { await readView(signal); });
  }, [attempt, readView, run, settle]);

  useEffect(() => {
    let previous = AppState.currentState;
    const subscription = AppState.addEventListener("change", next => {
      if (next === "active" && previous !== "active") setForegroundPass(pass => pass + 1);
      previous = next;
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (!busy && handledPass.current !== foregroundPass) {
      handledPass.current = foregroundPass;
      refresh();
    }
  }, [busy, foregroundPass, refresh]);

  function startLogin() {
    if (attempt) return;
    run(async signal => {
      try {
        const result = await request({ action: "start", connector }, signal);
        if (result?.action !== "start" || !current(signal)) return;
        const bad = validateChallenge(connector, result.challenge);
        if (bad) return bad;
        setAttempt({ id: result.attemptId, connector, challenge: result.challenge });
        if (result.challenge.kind === "url" && AppState.currentState === "active") {
          try {
            await Linking.openURL(result.challenge.url);
          } catch {
            if (current(signal)) return "无法打开授权页面，请手动点击页面中的打开按钮或扫描二维码。";
          }
        }
      } catch (error) {
        if (current(signal)) return cliError(error, `无法发起 ${meta.title} 授权，请重试。`);
      }
    });
  }

  function openDeviceCode(userCode: string, verificationUrl: string) {
    run(async signal => {
      let copied = false;
      if (clipboard) {
        try {
          await clipboard.copy(userCode, Date.now() + 60_000);
          copied = true;
        } catch {
          copied = false;
        }
      }
      if (!current(signal)) return;
      try {
        await Linking.openURL(verificationUrl);
        return copied ? `已复制设备码 ${userCode} 并打开 GitHub，请在网页中粘贴确认。` : `已打开 GitHub，请输入设备码 ${userCode}。`;
      } catch {
        return copied ? `已复制设备码 ${userCode}，请手动打开 ${verificationUrl}。` : `无法打开浏览器，请手动访问 ${verificationUrl}。`;
      }
    });
  }

  function submitPat() {
    const token = patInput.trim();
    if (connector !== "github" || !token) return;
    run(async signal => {
      try {
        const result = await request({ action: "token", connector: "github", token }, signal);
        if (result?.action !== "token" || !current(signal)) return;
        setPatInput("");
        setPatOpen(false);
        setAttempt(null);
        setView({ state: "ready", connection: result.connection });
        return "GitHub Token 登录成功，已自动启用。";
      } catch (error) {
        if (current(signal)) return cliError(error, "Token 登录失败，请确认格式和权限后重试。");
      }
    });
  }

  function toggleForBot(connection: BotCliConnection, enabled: boolean) {
    run(async signal => {
      try {
        const result = await request({ action: "toggle", connector, revision: connection.revision, enabled }, signal);
        if (result?.action !== "toggle" || !current(signal)) return;
        setView({ state: "ready", connection: result.connection });
        return enabled ? `已为「${target.displayName}」启用 ${meta.title}。` : `已为「${target.displayName}」停用 ${meta.title}。`;
      } catch (error) {
        if (current(signal)) return cliError(error, "无法更新启用状态，请刷新后重试。");
      }
    });
  }

  function confirmDisconnect(connection: BotCliConnection) {
    Alert.alert(`断开 ${meta.title}？`, `将删除当前账号在此节点上的 ${meta.title} 登录状态，该节点上你的所有 Bot 都将停止访问 ${meta.title}。`, [
      { text: "取消", style: "cancel" },
      {
        text: "断开",
        style: "destructive",
        onPress: () => {
          run(async signal => {
            try {
              const result = await request({ action: "disconnect", connector, revision: connection.revision }, signal);
              if (result?.action !== "disconnect" || !current(signal)) return;
              setView({ state: "ready", connection: result.connection });
              return `已断开 ${meta.title} 连接。`;
            } catch (error) {
              if (current(signal)) setView({ state: "error", message: cliError(error, `断开 ${meta.title} 失败，请刷新核对。`) });
            }
          });
        },
      },
    ]);
  }

  const connection = view.state === "ready" ? view.connection : null;
  const connected = connection?.state === "connected";
  const Icon = meta.icon;

  return <CliLayout title={meta.title} target={target} onClose={onClose}
    trailing={<ActionButton label="刷新" size="sm" disabled={busy} onPress={refresh} />}>
    <ManagementHero title={meta.title} subtitle={meta.subtitle}
      leading={<ManagementTile><Icon size={18} color={colors.textSecondary} /></ManagementTile>} />
    {notice ? <Hint accessibilityLiveRegion="polite">{notice}</Hint> : null}

    {attempt ? (
      <ManagementGroup title="等待授权完成">
        {attempt.challenge.kind === "device_code" ? (
          <View style={{ padding: metrics.space.md, gap: metrics.space.sm }}>
            <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>GitHub 设备验证码</Text>
            <Card style={{ alignItems: "center", paddingVertical: metrics.space.md }}>
              <Text selectable style={text(fonts.header, { color: colors.text, weight: "700", mono: true, letterSpacing: 2 })}>
                {attempt.challenge.userCode}
              </Text>
            </Card>
            <ActionButton
              label={clipboard ? "复制验证码并打开 GitHub" : "打开 GitHub 输入验证码"}
              variant="primary"
              disabled={busy}
              onPress={() => openDeviceCode(attempt.challenge.kind === "device_code" ? attempt.challenge.userCode : "",
                attempt.challenge.kind === "device_code" ? attempt.challenge.verificationUrl : "")}
            />
          </View>
        ) : null}
        {attempt.challenge.kind === "url" ? (
          <ManagementRow label="打开授权页面" disabled={busy}
            onPress={() => { void Linking.openURL(attempt.challenge.kind === "url" ? attempt.challenge.url : ""); }} />
        ) : null}
        {(attempt.challenge.kind === "qr" || (attempt.challenge.kind === "url" && attempt.challenge.qrPngBase64)) ? (
          <View style={{ padding: metrics.space.md, alignItems: "center" }}>
            <Image
              accessibilityLabel={`${meta.title} 登录二维码`}
              source={{ uri: `data:image/png;base64,${attempt.challenge.kind === "qr" ? attempt.challenge.qrPngBase64 : attempt.challenge.qrPngBase64!}` }}
              style={{ width: 184, height: 184 }}
            />
          </View>
        ) : null}
        <ManagementRow label="检查授权结果" disabled={busy} onPress={() => settle("status")} />
        <ManagementRow label="取消本次授权" disabled={busy} onPress={() => settle("cancel")} />
      </ManagementGroup>
    ) : null}

    {view.state === "loading" && !attempt ? <Hint accessibilityLiveRegion="polite">正在读取连接状态…</Hint> : null}
    {view.state === "error" ? <Hint accessibilityLiveRegion="polite">{view.message}</Hint> : null}

    {view.state === "ready" ? <>
      <ManagementGroup title={meta.accountTitle} hint={meta.accountHint}>
        <ManagementRow
          label={connection?.label ?? "未连接"}
          value={connection ? (connected ? "已连接" : "需重新授权") : undefined}
        />
        {connection ? (
          <ManagementRow
            label="在此 Bot 中启用"
            subtitle={connected ? "开启后此 Bot 可直接读写对应资源" : "重新授权后恢复可用"}
            value={
              <CodexSwitch
                accessibilityLabel={`在此 Bot 中启用 ${meta.title}`}
                value={connection.enabledForBot}
                disabled={busy || !!attempt || !connected}
                onValueChange={value => toggleForBot(connection, value)}
              />
            }
          />
        ) : null}
      </ManagementGroup>

      <ActionButton
        label={connection ? meta.reconnect : meta.connect}
        variant="primary"
        disabled={busy || !!attempt}
        onPress={startLogin}
      />

      {connector === "github" ? (
        <ManagementGroup title="使用 Personal Access Token（可选）"
          hint="适合自动化账号或无浏览器环境，Token 会加密保存在节点目录中。">
          <ManagementRow
            label={patOpen ? "收起 Token 登录" : "使用 Personal Access Token 连接"}
            expanded={patOpen}
            disabled={busy || !!attempt}
            onPress={() => setPatOpen(open => !open)}
          />
          {patOpen ? (
            <View style={{ padding: metrics.space.md, gap: metrics.space.sm }}>
              <TextInput
                accessibilityLabel="GitHub Personal Access Token"
                placeholder="ghp_... 或 github_pat_..."
                placeholderTextColor={colors.textTertiary}
                value={patInput}
                onChangeText={setPatInput}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                editable={!busy && !attempt}
                style={{
                  minHeight: 44,
                  paddingHorizontal: metrics.space.md,
                  borderRadius: metrics.radius.card,
                  borderWidth: 1,
                  borderColor: colors.border,
                  color: colors.text,
                  backgroundColor: colors.bgElevated,
                  fontSize: fonts.body,
                }}
              />
              <ActionButton
                label="使用 Token 登录"
                variant="secondary"
                disabled={busy || !!attempt || patInput.trim().length < 10}
                onPress={submitPat}
              />
            </View>
          ) : null}
        </ManagementGroup>
      ) : null}

      {connection ? (
        <ActionButton
          label={meta.disconnect}
          variant="danger"
          disabled={busy || !!attempt}
          onPress={() => confirmDisconnect(connection)}
        />
      ) : null}
    </> : null}
  </CliLayout>;
}
