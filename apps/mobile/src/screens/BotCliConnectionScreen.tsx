import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Image, Linking, Text, TextInput, View } from "react-native";
import {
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
  type BotConnectorPolicy,
  type BotConnectorTarget,
  type BotContextV1,
} from "@dsh-mobile/protocol";
import { applyConfirmedPreview, ConnectorOpStorageError, deletePendingConnectorOp, resolveSlotRevision } from "../store/bot-connector-access.ts";
import type { PluginClipboard } from "../contracts/plugin-interactions.ts";
import type { BotStore } from "../store/bot-store.ts";
import { ActionButton, Card, Hint, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { usePlatformAction } from "../ui/codex/usePlatformAction.ts";
import type { ConnectionBotTarget } from "./bot-connector-types.ts";
import {
  ConnectorAccessManager,
  ConnectorPendingOpBanner,
  ConnectorPreviewCard,
  type ConnectorPreviewBundle,
} from "./ConnectorAccessPanel.tsx";
import {
  ConnectorCardRow,
  ConnectorDetailHero,
  ConnectorHeaderPill,
  ConnectorInfoCard,
  ConnectorPage,
  ConnectorStatusBadge,
  useConnectorTarget,
} from "./connector-ui.tsx";

const CONNECTOR_META = {
  github: {
    title: "GitHub",
    subtitle: "读写仓库、Issue、PR 与 Actions 工作流",
    accountTitle: "GitHub 账号",
    connect: "连接 GitHub",
    reconnect: "重新授权 GitHub",
    disconnect: "断开 GitHub 连接",
    accountHint: "使用设备码或 Personal Access Token 登录。凭据按当前账号加密保存，全部 Bot 自动共享。",
    unavailableHint: "当前服务节点未启用 GitHub CLI，请联系节点管理员或升级节点版本。",
  },
  feishu: {
    title: "飞书",
    subtitle: "读写日历、云文档、任务与团队协同数据",
    accountTitle: "飞书账号",
    connect: "连接飞书",
    reconnect: "继续 / 重新授权飞书",
    disconnect: "断开飞书连接",
    accountHint: "授权链接与二维码只在此页面展示，不会写入聊天记录。授权完成后账号下全部 Bot 自动可用。",
    unavailableHint: "当前服务节点尚未安装飞书 CLI（lark-cli），请联系节点管理员启用。",
  },
  wecom: {
    title: "企业微信",
    subtitle: "读写在线文档、日程、会议与企业协同数据",
    accountTitle: "企业微信账号",
    connect: "连接企业微信",
    reconnect: "重新扫码登录",
    disconnect: "断开企业微信连接",
    accountHint: "使用企业微信扫描页面二维码即可完成绑定。凭据按账号隔离保存，全部 Bot 自动可用。",
    unavailableHint: "当前服务节点尚未安装企业微信 CLI（wecom-cli），请联系节点管理员启用。",
  },
} as const satisfies Record<BotCliConnector, {
  title: string;
  subtitle: string;
  accountTitle: string;
  connect: string;
  reconnect: string;
  disconnect: string;
  accountHint: string;
  unavailableHint: string;
}>;

const attemptNotices: Record<BotCliAttemptState, string> = {
  pending: "尚未完成授权。请在浏览器或对应客户端确认后返回检查。",
  connected: "授权已完成，当前账号下全部 Bot 已自动生效。",
  failed: "授权未完成，请重新连接。",
  expired: "授权请求已过期，请重新发起连接。",
  cancelled: "已取消本次授权。",
};

type Attempt = { id: string; scope: string; connector: BotCliConnector; challenge: BotCliChallenge; changeOperationId?: string };
type ConnectionView =
  | { state: "loading" }
  | { state: "ready"; connection: BotCliConnection | null }
  | { state: "error"; message: string };

function cliError(error: unknown, fallback: string) {
  if (error instanceof ConnectorOpStorageError) return error.message;
  if (error instanceof BotError) {
    if (error.code === "protocol/unknown-method" || error.code === "capability/unavailable") {
      return "当前服务节点尚未启用此连接器，或当前账号未开启连接器权限。";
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

export function BotCliConnectionScreen({ store, target, botName, connector, isCurrent, clipboard, onClose }: {
  store: BotStore | null;
  target: ConnectionBotTarget;
  botName?: string;
  connector: BotCliConnector;
  isCurrent: () => boolean;
  clipboard?: PluginClipboard;
  onClose: () => void;
}) {
  const { context, scope } = useConnectorTarget(store, target);
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  useEffect(() => {
    if (scope && attempt && attempt.scope !== scope) setAttempt(null);
  }, [attempt, scope]);

  const meta = CONNECTOR_META[connector];

  if (store && context && scope && isCurrent() && context.cliConnectors?.[connector] && store.isCurrentCliConnection(context)) {
    return (
      <CliConnectionPage
        key={`${context.leaseId}:${connector}`}
        store={store}
        context={context}
        botName={botName}
        connector={connector}
        isCurrent={isCurrent}
        clipboard={clipboard}
        attempt={attempt?.scope === scope && attempt.connector === connector ? attempt : null}
        setAttempt={value => setAttempt(value && { ...value, scope })}
        onClose={onClose}
      />
    );
  }

  return (
    <ConnectorPage title={meta.title} onBack={onClose}>
      <ConnectorDetailHero
        icon={connector}
        title={meta.title}
        subtitle={meta.subtitle}
        statusLabel={context ? "节点未配置" : "服务未连接"}
        statusTone="muted"
        muted={!!context}
      />
      <ConnectorInfoCard>
        <View style={{ padding: metrics.space.lg, gap: metrics.space.sm }}>
          <Hint accessibilityLiveRegion="polite">
            {context ? meta.unavailableHint : `正在连接账号服务，请稍候或返回重试管理 ${meta.title}。`}
          </Hint>
        </View>
      </ConnectorInfoCard>
    </ConnectorPage>
  );
}

function CliConnectionPage({ store, context, botName, connector, isCurrent, clipboard, attempt, setAttempt, onClose }: {
  store: BotStore;
  context: BotContextV1;
  botName?: string;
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
  const [localNotice, setLocalNotice] = useState<string | null>(null);
  const [accessRefreshTick, setAccessRefreshTick] = useState(0);
  const [pendingAction, setPendingAction] = useState<
    | { kind: "login"; preview: ConnectorPreviewBundle }
    | { kind: "pat"; token: string; preview: ConnectorPreviewBundle }
    | { kind: "disconnect"; preview: ConnectorPreviewBundle }
    | { kind: "restore"; preview: ConnectorPreviewBundle }
    | null
  >(null);
  const [foregroundPass, setForegroundPass] = useState(0);
  const handledPass = useRef(-1);
  const mounted = useRef(false);
  const accessTarget = useMemo<BotConnectorTarget>(() => ({ app: connector, instance: "default" }), [connector]);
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
    setView(prev => prev.state === "error" ? { state: "loading" } : prev);
    try {
      const result = await request({ action: "view", connector }, signal);
      if (result?.action === "view") {
        setView({ state: "ready", connection: result.connection });
        return result.connection;
      }
      if (current(signal)) setView({ state: "error", message: "未能核实连接状态，请重试。" });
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
        if (attempt.changeOperationId) {
          await deletePendingConnectorOp(
            store.getConnectorOpStorage?.(),
            context.accountId,
            context.nodeId,
            accessTarget,
            attempt.changeOperationId,
          );
        }
        setAttempt(null);
        setAccessRefreshTick(t => t + 1);
        const latest = await readView(signal);
        if (result.state === "connected" && latest?.state === "reauthorize") {
          return "飞书应用已创建，请点击下方按钮继续完成个人账号授权。";
        }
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

  function defaultReadPolicyForCli(): BotConnectorPolicy {
    if (connector === "github") {
      return { service: "github", actions: ["list", "view"], resource: { kind: "account" }, groupRead: false, scheduleRead: false };
    }
    if (connector === "feishu") {
      return { service: "calendar", actions: ["search", "read"], resource: { kind: "primary" }, groupRead: false, scheduleRead: false };
    }
    return { service: "doc", actions: ["search", "read"], resource: { kind: "account" }, groupRead: false, scheduleRead: false };
  }

  function startLogin() {
    if (attempt) return;
    setLocalNotice(null);
    run(async signal => {
      try {
        const rev = await resolveSlotRevision(store, context, accessTarget, signal);
        const prev = await store.connectorAccess(context, {
          schemaVersion: 1,
          action: "preview",
          target: accessTarget,
          expectedRevision: rev,
          change: { kind: "service", policy: defaultReadPolicyForCli() },
        }, signal);
        if (!current(signal) || prev.action !== "preview") return;
        setPendingAction({
          kind: "login",
          preview: { response: prev, label: `${connection ? "重新授权" : "连接"} ${meta.title}（默认只读）` },
        });
      } catch (error) {
        if (current(signal)) return cliError(error, `无法生成 ${meta.title} 授权预览，请重试。`);
      }
    });
  }

  function startChallengeWithOperation(operationId: string) {
    run(async signal => {
      try {
        const result = await request({ action: "start", connector, changeOperationId: operationId }, signal);
        if (result?.action !== "start" || !current(signal)) return;
        const bad = validateChallenge(connector, result.challenge);
        if (bad) return bad;
        setAttempt({ id: result.attemptId, connector, challenge: result.challenge, changeOperationId: operationId });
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
    setLocalNotice(null);
    run(async signal => {
      try {
        const rev = await resolveSlotRevision(store, context, accessTarget, signal);
        const prev = await store.connectorAccess(context, {
          schemaVersion: 1,
          action: "preview",
          target: accessTarget,
          expectedRevision: rev,
          change: { kind: "service", policy: defaultReadPolicyForCli() },
        }, signal);
        if (!current(signal) || prev.action !== "preview") return;
        setPendingAction({
          kind: "pat",
          token,
          preview: { response: prev, label: "使用 Personal Access Token 连接 GitHub（默认只读）" },
        });
      } catch (error) {
        if (current(signal)) return cliError(error, "无法生成 GitHub Token 登录预览，请刷新重试。");
      }
    });
  }

  function requestDisconnectPreview() {
    setLocalNotice(null);
    run(async signal => {
      try {
        const rev = await resolveSlotRevision(store, context, accessTarget, signal);
        const prev = await store.connectorAccess(context, {
          schemaVersion: 1,
          action: "preview",
          target: accessTarget,
          expectedRevision: rev,
          change: { kind: "disconnect" },
        }, signal);
        if (!current(signal) || prev.action !== "preview") return;
        setPendingAction({
          kind: "disconnect",
          preview: { response: prev, label: `断开 ${meta.title} 连接`, dangerous: true },
        });
      } catch (error) {
        if (current(signal)) return cliError(error, `无法生成断开 ${meta.title} 的预览，请刷新重试。`);
      }
    });
  }

  function requestRestoreBotPreview() {
    setLocalNotice(null);
    run(async signal => {
      try {
        const rev = await resolveSlotRevision(store, context, accessTarget, signal);
        const prev = await store.connectorAccess(context, {
          schemaVersion: 1,
          action: "preview",
          target: accessTarget,
          expectedRevision: rev,
          change: { kind: "exception", service: "*", botId: context.botId, blocked: false },
        }, signal);
        if (!current(signal) || prev.action !== "preview") return;
        setPendingAction({
          kind: "restore",
          preview: { response: prev, label: `恢复 ${botName ?? "此 Bot"} 访问 ${meta.title}` },
        });
      } catch (error) {
        if (current(signal)) return cliError(error, "无法生成恢复访问预览，请刷新核对。");
      }
    });
  }

  function confirmPendingAction() {
    if (!pendingAction) return;
    const action = pendingAction;
    setLocalNotice(null);
    run(async signal => {
      try {
        const { operationId, applied } = await applyConfirmedPreview(store, context, {
          target: accessTarget,
          preview: action.preview.response,
          label: action.preview.label,
        }, signal);
        if (!current(signal)) return;
        setPendingAction(null);
        setAccessRefreshTick(t => t + 1);
        if (action.kind === "disconnect") {
          setView({ state: "ready", connection: null });
          return `已断开 ${meta.title} 连接。`;
        }
        if (action.kind === "restore") {
          await readView(signal);
          return `已恢复 ${botName ?? "此 Bot"} 对 ${meta.title} 的访问。`;
        }
        if (action.kind === "pat") {
          const result = await request({ action: "token", connector: "github", token: action.token, changeOperationId: operationId }, signal);
          if (result?.action !== "token" || !current(signal)) return;
          await deletePendingConnectorOp(store.getConnectorOpStorage?.(), context.accountId, context.nodeId, accessTarget, operationId);
          setPatInput("");
          setPatOpen(false);
          setAttempt(null);
          setView({ state: "ready", connection: result.connection });
          setAccessRefreshTick(t => t + 1);
          return "GitHub Token 登录成功（默认只读），未单独关闭的 Bot 均可查看。";
        }
        if (applied.state === "applied") {
          await readView(signal);
          return `${meta.title} 权限已更新。`;
        }
        const result = await request({ action: "start", connector, changeOperationId: operationId }, signal);
        if (result?.action !== "start" || !current(signal)) return;
        const bad = validateChallenge(connector, result.challenge);
        if (bad) return bad;
        setAttempt({ id: result.attemptId, connector, challenge: result.challenge, changeOperationId: operationId });
        if (result.challenge.kind === "url" && AppState.currentState === "active") {
          try {
            await Linking.openURL(result.challenge.url);
          } catch {
            if (current(signal)) return "无法打开授权页面，请手动点击页面中的打开按钮或扫描二维码。";
          }
        }
      } catch (error) {
        setPendingAction(null);
        setAccessRefreshTick(t => t + 1);
        if (current(signal)) return cliError(error, `${action.preview.label} 失败，如遇网络中断可点核实原操作。`);
      }
    });
  }

  const connection = view.state === "ready" ? view.connection : null;
  const connected = connection?.state === "connected";
  const disabledForBot = botName && connected && !connection.enabledForBot;
  const heroStatus = view.state === "loading"
    ? { label: "同步中…", tone: "muted" as const }
    : view.state === "error" ? { label: "读取失败", tone: "warn" as const }
    : !connection
      ? { label: "未连接", tone: "idle" as const }
      : connected
        ? { label: disabledForBot ? "已连接 · 此 Bot 未启用" : "已连接", tone: "connected" as const }
        : { label: "待完成授权", tone: "warn" as const };

  return (
    <ConnectorPage
      title={meta.title}
      onBack={onClose}
      refreshing={busy}
      onRefresh={refresh}
      trailing={<ConnectorHeaderPill label={view.state === "error" ? "重试" : "刷新"} disabled={busy} onPress={refresh} />}
    >
      <ConnectorDetailHero
        icon={connector}
        title={meta.title}
        subtitle={meta.subtitle}
        statusLabel={heroStatus.label}
        statusTone={heroStatus.tone}
      />

      {localNotice || notice ? <Hint accessibilityLiveRegion="polite">{localNotice || notice}</Hint> : null}

      {attempt ? (
        <ConnectorInfoCard title="等待授权完成">
          {attempt.challenge.kind === "device_code" ? (
            <View style={{ padding: metrics.space.lg, gap: metrics.space.md }}>
              <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600", textAlign: "center" })}>
                GitHub 设备验证码
              </Text>
              <Card style={{ alignItems: "center", paddingVertical: metrics.space.md }}>
                <Text selectable style={text(fonts.large, { color: colors.text, weight: "700", mono: true, letterSpacing: 3 })}>
                  {attempt.challenge.userCode}
                </Text>
              </Card>
              <ActionButton
                label={clipboard ? "复制验证码并打开 GitHub" : "打开 GitHub 输入验证码"}
                variant="primary"
                disabled={busy}
                onPress={() => openDeviceCode(
                  attempt.challenge.kind === "device_code" ? attempt.challenge.userCode : "",
                  attempt.challenge.kind === "device_code" ? attempt.challenge.verificationUrl : "",
                )}
              />
            </View>
          ) : null}
          {attempt.challenge.kind === "url" ? (
            <ConnectorCardRow
              label="打开授权页面"
              subtitle="将在浏览器或对应客户端中打开"
              disabled={busy}
              onPress={() => { void Linking.openURL(attempt.challenge.kind === "url" ? attempt.challenge.url : ""); }}
            />
          ) : null}
          {(attempt.challenge.kind === "qr" || (attempt.challenge.kind === "url" && attempt.challenge.qrPngBase64)) ? (
            <View style={{ padding: metrics.space.lg, alignItems: "center" }}>
              <View style={{ padding: 14, borderRadius: 16, backgroundColor: "#FFFFFF" }}>
                <Image
                  accessibilityLabel={`${meta.title} 登录二维码`}
                  source={{ uri: `data:image/png;base64,${attempt.challenge.kind === "qr" ? attempt.challenge.qrPngBase64 : attempt.challenge.qrPngBase64!}` }}
                  style={{ width: 184, height: 184 }}
                />
              </View>
            </View>
          ) : null}
          <ConnectorCardRow label="检查授权结果" divider disabled={busy} onPress={() => settle("status")} />
          <ConnectorCardRow label="取消本次授权" divider disabled={busy} onPress={() => settle("cancel")} />
        </ConnectorInfoCard>
      ) : null}

      {view.state === "loading" && !attempt ? <Hint accessibilityLiveRegion="polite">正在读取连接状态…</Hint> : null}
      {view.state === "error" ? <Hint accessibilityLiveRegion="polite">{view.message}</Hint> : null}

      {view.state === "ready" ? (
        <>
          <ConnectorInfoCard title={meta.accountTitle} hint={disabledForBot ? `启用后，${botName} 可以使用此账号的 ${meta.title} 连接。` : meta.accountHint}>
            <ConnectorCardRow
              label={connection?.label ?? "未连接"}
              subtitle={connection ? (connected ? "账号已连接" : "完成授权后将自动生效") : "连接后即可在全部 Bot 对话中使用"}
              value={
                connection ? (
                  <ConnectorStatusBadge label={connected ? "已连接" : "需授权"} tone={connected ? "connected" : "warn"} />
                ) : undefined
              }
            />
          </ConnectorInfoCard>

          {pendingAction ? (
            <ConnectorPreviewCard
              preview={pendingAction.preview}
              busy={busy}
              confirmLabel={
                pendingAction.kind === "disconnect"
                  ? `确认断开 ${meta.title}`
                  : pendingAction.kind === "restore"
                    ? "确认恢复访问"
                    : "确认并继续授权"
              }
              onConfirm={confirmPendingAction}
              onCancel={() => setPendingAction(null)}
            />
          ) : null}

          {!pendingAction && !connection ? (
            <ConnectorPendingOpBanner
              store={store}
              context={context}
              target={accessTarget}
              disabled={busy || !!attempt}
              refreshTick={accessRefreshTick}
              onResolved={() => { refresh(); setAccessRefreshTick(t => t + 1); }}
              onNotice={msg => setLocalNotice(msg)}
            />
          ) : null}

          {!pendingAction && connection ? (
            <ConnectorAccessManager
              store={store}
              context={context}
              target={accessTarget}
              currentBotId={context.botId}
              disabled={busy || !!attempt}
              refreshTick={accessRefreshTick}
              onNeedsAuth={opId => startChallengeWithOperation(opId)}
              onApplied={() => { refresh(); setAccessRefreshTick(t => t + 1); }}
              onNotice={msg => setLocalNotice(msg)}
            />
          ) : null}

          {!pendingAction && disabledForBot ? (
            <ActionButton
              label={`恢复 ${botName} 访问 ${meta.title}`}
              disabled={busy || !!attempt}
              onPress={requestRestoreBotPreview}
            />
          ) : null}
          {!pendingAction ? (
            <ActionButton
              label={connection ? meta.reconnect : meta.connect}
              variant={connected ? "secondary" : "primary"}
              disabled={busy || !!attempt}
              onPress={startLogin}
            />
          ) : null}

          {!pendingAction && connector === "github" ? (
            <ConnectorInfoCard
              title="使用 Personal Access Token（可选）"
              hint="适合自动化账号或无浏览器环境，Token 会按账号加密保存。"
            >
              <ConnectorCardRow
                label={patOpen ? "收起 Token 登录" : "使用 Personal Access Token 连接"}
                disabled={busy || !!attempt}
                onPress={() => setPatOpen(open => !open)}
              />
              {patOpen ? (
                <View style={{ padding: metrics.space.lg, gap: metrics.space.sm }}>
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
                      backgroundColor: colors.bg,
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
            </ConnectorInfoCard>
          ) : null}

          {!pendingAction && connection ? (
            <ActionButton
              label={meta.disconnect}
              variant="danger"
              disabled={busy || !!attempt}
              onPress={requestDisconnectPreview}
            />
          ) : null}
        </>
      ) : null}
    </ConnectorPage>
  );
}
