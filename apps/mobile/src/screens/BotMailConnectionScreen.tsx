import { useCallback, useEffect, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import {
  BotError,
  isBotMailAddress,
  type BotConnectorTarget,
  type BotContextV1,
  type BotMailConnection,
  type BotMailConnectionRequest,
} from "@dsh-mobile/protocol";
import {
  applyConfirmedPreview,
  ConnectorOpStorageError,
  deletePendingConnectorOp,
  resolveSlotRevision,
} from "../store/bot-connector-access.ts";
import type { BotStore } from "../store/bot-store.ts";
import { ActionButton, Hint, text } from "../ui/codex/Primitives.tsx";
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
  ConnectorInfoCard,
  ConnectorPage,
  ConnectorStatusBadge,
  type ConnectorBadgeTone,
  useConnectorTarget,
} from "./connector-ui.tsx";

type ViewState =
  | { state: "loading" }
  | { state: "ready"; connection: BotMailConnection | null }
  | { state: "error"; message: string };

function mailError(error: unknown, fallback: string): string {
  if (error instanceof ConnectorOpStorageError) return error.message;
  if (error instanceof BotError) {
    if (error.code === "protocol/unknown-method" || error.code === "capability/unavailable") {
      return "当前服务节点尚未启用 QQ 邮箱连接器，或当前账号未开启连接器权限。";
    }
    if (error.code === "mail/connection-conflict") return "QQ 邮箱连接状态已更新，请刷新后重试。";
    if (error.code === "mail/auth-failed") {
      return error.message || "邮箱账号或授权码验证失败，请确认已在 QQ 邮箱设置中开启 IMAP/SMTP 服务并填写 16 位授权码。";
    }
    if (error.code === "mail/connect-failed") {
      return "暂时无法连接到 QQ 邮箱服务器（imap.qq.com），请稍后再试。";
    }
    if (error.code === "protocol/args-invalid") {
      return error.message || "请检查 QQ 邮箱地址与 16 位授权码格式。";
    }
    if (error.message && error.message.length <= 160) return error.message;
  }
  return fallback;
}

export function BotMailConnectionScreen({ store, target, isCurrent, onClose }: {
  store: BotStore | null;
  target: ConnectionBotTarget;
  isCurrent: () => boolean;
  onClose: () => void;
}) {
  const { context, scope } = useConnectorTarget(store, target);

  if (store && context && scope && isCurrent() && context.mailConnection?.providers.includes("qq") && store.isCurrentMailConnection(context)) {
    return (
      <ConnectedMailScreen
        key={scope}
        store={store}
        context={context}
        isCurrent={isCurrent}
        onClose={onClose}
      />
    );
  }

  return (
    <ConnectorPage title="QQ 邮箱" onBack={onClose}>
      <ConnectorDetailHero
        icon="qq-mail"
        title="QQ 邮箱"
        subtitle="搜索、阅读、撰写草稿与收发邮件"
        statusLabel={context ? "节点暂未启用" : "等待同步"}
        statusTone={context ? "muted" : "idle"}
      />
      <ConnectorInfoCard>
        <View style={{ padding: metrics.space.lg, gap: metrics.space.sm }}>
          <Hint>
            {context
              ? "当前服务节点尚未启用 QQ 邮箱连接器，请升级 Bot 节点后重试。"
              : "正在同步账号服务，连上后即可管理 QQ 邮箱连接。"}
          </Hint>
        </View>
      </ConnectorInfoCard>
    </ConnectorPage>
  );
}

function ConnectedMailScreen({ store, context, isCurrent, onClose }: {
  store: BotStore;
  context: BotContextV1;
  isCurrent: () => boolean;
  onClose: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [view, setView] = useState<ViewState>({ state: "loading" });
  const [localNotice, setLocalNotice] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [editing, setEditing] = useState(false);
  const [emailInput, setEmailInput] = useState("");
  const [authCodeInput, setAuthCodeInput] = useState("");
  const [showCode, setShowCode] = useState(false);
  const [pendingAction, setPendingAction] = useState<
    | { readonly kind: "connect"; readonly email: string; readonly authCode: string; readonly preview: ConnectorPreviewBundle }
    | { readonly kind: "disconnect"; readonly preview: ConnectorPreviewBundle }
    | null
  >(null);
  const { busy, notice: actionNotice, run } = usePlatformAction(context);

  const stillCurrent = useCallback(
    () => isCurrent() && store.isCurrentMailConnection(context),
    [context, isCurrent, store],
  );
  const callMail = useCallback(
    (request: BotMailConnectionRequest, signal?: AbortSignal) => store.mailConnection(context, request, signal),
    [context, store],
  );

  useEffect(() => {
    const controller = new AbortController();
    setView({ state: "loading" });
    void callMail({ action: "view", provider: "qq" }, controller.signal).then(res => {
      if (controller.signal.aborted || !stillCurrent()) return;
      if (res.action !== "view") {
        setView({ state: "error", message: "未能核实 QQ 邮箱连接，请重试。" });
        return;
      }
      const conn = res.connection;
      setView({ state: "ready", connection: conn });
      if (conn) setEmailInput(prev => prev || conn.email);
    }, err => {
      if (controller.signal.aborted || !stillCurrent()) return;
      setView({ state: "error", message: mailError(err, "无法读取 QQ 邮箱连接状态。") });
    });
    return () => controller.abort();
  }, [callMail, refreshTick, stillCurrent]);

  const connection = view.state === "ready" ? view.connection : null;
  const showForm = view.state === "ready" && (!connection || editing);
  const displayNotice = localNotice || actionNotice || null;

  const heroStatusLabel = view.state === "loading"
    ? "读取中…"
    : view.state === "error"
      ? "读取失败"
      : !connection
        ? "未连接"
        : connection.state === "connected"
          ? "已连接"
          : "授权码失效 · 请重新验证";

  const heroStatusTone: ConnectorBadgeTone = view.state === "error"
    ? "warn"
    : connection?.state === "connected"
      ? "connected"
      : connection
        ? "warn"
        : "idle";

  const handleConnect = () => {
    const cleanEmail = emailInput.trim().toLowerCase();
    const cleanCode = authCodeInput.replace(/\s+/gu, "");
    if (!isBotMailAddress(cleanEmail)) {
      setLocalNotice("请填写有效的 QQ 邮箱地址（如 123456@qq.com 或 name@foxmail.com）。");
      return;
    }
    if (cleanCode.length < 4) {
      setLocalNotice("请填写 QQ 邮箱 IMAP/SMTP 16 位授权码（非 QQ 登录密码）。");
      return;
    }
    setLocalNotice(null);
    run(async signal => {
      try {
        const target: BotConnectorTarget = { app: "qq", instance: "default" };
        const rev = await resolveSlotRevision(store, context, target, signal);
        const prev = await store.connectorAccess(context, {
          schemaVersion: 1,
          action: "preview",
          target,
          expectedRevision: rev,
          change: {
            kind: "service",
            email: cleanEmail,
            policy: {
              service: "mail",
              actions: ["list_folders", "list", "search", "read"],
              resource: { kind: "account" },
              groupRead: false,
              scheduleRead: false,
            },
          },
        }, signal);
        if (!stillCurrent() || prev.action !== "preview") return;
        setPendingAction({
          kind: "connect",
          email: cleanEmail,
          authCode: cleanCode,
          preview: { response: prev, label: `连接 QQ 邮箱 ${cleanEmail}（默认只读）` },
        });
      } catch (err) {
        return mailError(err, "无法生成 QQ 邮箱连接预览，请刷新重试。");
      }
    });
  };

  const confirmPendingAction = () => {
    if (!pendingAction) return;
    const action = pendingAction;
    setLocalNotice(null);
    run(async signal => {
      const target: BotConnectorTarget = { app: "qq", instance: "default" };
      try {
        const { operationId, applied } = await applyConfirmedPreview(store, context, {
          target,
          preview: action.preview.response,
          label: action.preview.label,
        }, signal);
        if (!stillCurrent()) return;
        setPendingAction(null);
        if (applied.state !== "applied" && !(action.kind === "connect" && applied.state === "needs_auth")) {
          setRefreshTick(t => t + 1);
          return applied.state === "pending" || applied.state === "unknown"
            ? "权限变更结果待核实，请查询原操作。" : "权限变更未生效，请刷新核对。";
        }
        if (action.kind === "disconnect") {
          setView({ state: "ready", connection: null });
          setEditing(false);
          setAuthCodeInput("");
          return "已断开 QQ 邮箱连接并清除保存的授权码。";
        }
        if (applied.state === "applied") {
          setRefreshTick(t => t + 1);
          setAuthCodeInput("");
          setEditing(false);
          return "QQ 邮箱权限已更新。";
        }
        const res = await callMail({
          action: "connect",
          provider: "qq",
          email: action.email,
          authCode: action.authCode,
          changeOperationId: operationId,
        }, signal);
        if (!stillCurrent() || res.action !== "connect") return;
        await deletePendingConnectorOp(store.getConnectorOpStorage?.(), context.accountId, context.nodeId, target, operationId);
        setView({ state: "ready", connection: res.connection });
        setAuthCodeInput("");
        setEditing(false);
        return "QQ 邮箱已验证并连接（默认只读）。";
      } catch (err) {
        setPendingAction(null);
        setRefreshTick(t => t + 1);
        return mailError(err, action.kind === "disconnect" ? "断开 QQ 邮箱失败，如遇网络中断可点核实原操作。" : "验证 QQ 邮箱失败，请检查账号和授权码。");
      }
    });
  };

  const handleTest = () => {
    setLocalNotice(null);
    run(async signal => {
      try {
        const res = await callMail({ action: "test", provider: "qq" }, signal);
        if (!stillCurrent() || res.action !== "test") return;
        setView({ state: "ready", connection: res.connection });
        return res.connection?.state === "connected" ? "QQ 邮箱 IMAP 连接验证正常。" : "当前未连接 QQ 邮箱。";
      } catch (err) {
        return mailError(err, "测试 QQ 邮箱连接失败。");
      }
    });
  };

  const handleDisconnect = () => {
    if (!connection) return;
    setLocalNotice(null);
    run(async signal => {
      try {
        const target: BotConnectorTarget = { app: "qq", instance: "default" };
        const rev = await resolveSlotRevision(store, context, target, signal);
        const prev = await store.connectorAccess(context, {
          schemaVersion: 1,
          action: "preview",
          target,
          expectedRevision: rev,
          change: { kind: "disconnect" },
        }, signal);
        if (!stillCurrent() || prev.action !== "preview") return;
        setPendingAction({
          kind: "disconnect",
          preview: { response: prev, label: `断开 QQ 邮箱 ${connection.email}`, dangerous: true },
        });
      } catch (err) {
        return mailError(err, "无法生成断开预览，请刷新重试。");
      }
    });
  };

  const inputStyle = {
    minHeight: 46,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.bg,
    paddingHorizontal: metrics.space.md,
    paddingVertical: 10,
    color: colors.text,
    fontSize: fonts.body,
  } as const;

  return (
    <ConnectorPage
      title="QQ 邮箱"
      onBack={onClose}
      refreshing={view.state === "loading"}
      onRefresh={() => { setLocalNotice(null); setRefreshTick(t => t + 1); }}
    >
      <ConnectorDetailHero
        icon="qq-mail"
        title="QQ 邮箱"
        subtitle="搜索、阅读、撰写草稿与收发邮件"
        statusLabel={heroStatusLabel}
        statusTone={heroStatusTone}
        sharingContext={context}
      />

      {displayNotice ? (
        <ConnectorInfoCard>
          <View style={{ padding: metrics.space.md }}>
            <Text style={text(fonts.small, { color: colors.text, lineHeight: Math.round(fonts.small * 1.45) })}>
              {displayNotice}
            </Text>
          </View>
        </ConnectorInfoCard>
      ) : null}

      {view.state === "error" ? (
        <ConnectorInfoCard>
          <View style={{ padding: metrics.space.lg, gap: metrics.space.md }}>
            <Text style={text(fonts.small, { color: colors.danger })}>{view.message}</Text>
            <ActionButton
              label="重新读取"
              variant="primary"
              onPress={() => { setLocalNotice(null); setRefreshTick(t => t + 1); }}
            />
          </View>
        </ConnectorInfoCard>
      ) : null}

      {view.state === "ready" && connection ? (
        <ConnectorInfoCard>
          <ConnectorCardRow label="绑定邮箱" value={connection.email} />
          <ConnectorCardRow
            label="连接状态"
            divider
            value={
              <ConnectorStatusBadge
                label={connection.state === "connected" ? "已连接" : "需重新验证"}
                tone={connection.state === "connected" ? "connected" : "warn"}
              />
            }
          />
          <ConnectorCardRow label="服务器" divider value="imap.qq.com / smtp.qq.com" />
        </ConnectorInfoCard>
      ) : null}

      {showForm ? (
        <ConnectorInfoCard>
          <View style={{ padding: metrics.space.lg, gap: metrics.space.md }}>
            <View style={{ gap: 6 }}>
              <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>QQ 邮箱地址</Text>
              <TextInput
                value={emailInput}
                onChangeText={setEmailInput}
                placeholder="例如 123456@qq.com 或 name@foxmail.com"
                placeholderTextColor={colors.textTertiary}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                editable={!busy}
                accessibilityLabel="QQ 邮箱地址"
                style={inputStyle}
              />
            </View>

            <View style={{ gap: 6 }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>IMAP / SMTP 授权码</Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={showCode ? "隐藏授权码" : "显示授权码"}
                  onPress={() => setShowCode(v => !v)}
                  style={{ paddingVertical: 2, paddingHorizontal: 6 }}
                >
                  <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>
                    {showCode ? "隐藏" : "显示"}
                  </Text>
                </Pressable>
              </View>
              <TextInput
                value={authCodeInput}
                onChangeText={setAuthCodeInput}
                placeholder="填写 16 位授权码（非 QQ 登录密码）"
                placeholderTextColor={colors.textTertiary}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry={!showCode}
                editable={!busy}
                accessibilityLabel="IMAP / SMTP 授权码"
                style={inputStyle}
              />
            </View>

            <View style={{ flexDirection: "row", gap: metrics.space.sm }}>
              <View style={{ flex: 1 }}>
                <ActionButton
                  label={busy ? "正在验证…" : connection ? "保存并重新验证" : "验证并连接 QQ 邮箱"}
                  variant="primary"
                  disabled={busy}
                  onPress={handleConnect}
                />
              </View>
              {editing ? (
                <ActionButton
                  label="取消"
                  disabled={busy}
                  onPress={() => { setEditing(false); setAuthCodeInput(""); }}
                />
              ) : null}
            </View>
          </View>
        </ConnectorInfoCard>
      ) : null}

      {pendingAction ? (
        <ConnectorPreviewCard
          context={context}
          preview={pendingAction.preview}
          busy={busy}
          confirmLabel={pendingAction.kind === "disconnect" ? "确认断开 QQ 邮箱" : "确认并验证连接"}
          onConfirm={confirmPendingAction}
          onCancel={() => setPendingAction(null)}
        />
      ) : null}

      {!pendingAction && view.state === "ready" && !connection ? (
        <ConnectorPendingOpBanner
          store={store}
          context={context}
          target={{ app: "qq", instance: "default" }}
          disabled={busy}
          refreshTick={refreshTick}
          onResolved={() => setRefreshTick(t => t + 1)}
          onNotice={msg => setLocalNotice(msg)}
        />
      ) : null}

      {!pendingAction && view.state === "ready" && connection ? (
        <ConnectorAccessManager
          store={store}
          context={context}
          target={{ app: "qq", instance: "default" }}
          disabled={busy}
          refreshTick={refreshTick}
          onApplied={() => setRefreshTick(t => t + 1)}
          onNotice={msg => setLocalNotice(msg)}
        />
      ) : null}

      {!pendingAction && view.state === "ready" && connection && !editing ? (
        <View style={{ gap: metrics.space.sm }}>
          <ActionButton
            label={busy ? "正在验证…" : "测试连接"}
            variant="primary"
            disabled={busy}
            onPress={handleTest}
          />
          <ActionButton
            label="更新邮箱或授权码"
            disabled={busy}
            onPress={() => { setEditing(true); setEmailInput(connection.email); setAuthCodeInput(""); }}
          />
          <ActionButton
            label="断开 QQ 邮箱"
            variant="danger"
            disabled={busy}
            onPress={handleDisconnect}
          />
        </View>
      ) : null}

      <ConnectorInfoCard>
        <View style={{ padding: metrics.space.lg, gap: metrics.space.xs }}>
          <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>如何获取 QQ 邮箱授权码</Text>
          <Hint>1. 在浏览器登录 QQ 邮箱网页版（mail.qq.com），进入右上角「设置」。</Hint>
          <Hint>2. 打开「常规 / 账号与安全」→「第三方服务」，开启「POP3/IMAP/SMTP 服务」。</Hint>
          <Hint>3. 按提示发送短信验证后生成 16 位授权码，粘贴到上方输入框即可。</Hint>
          <Hint>授权码经 AES-256-GCM 加密保存在你的 Bot 节点中，仅当前账号可用。</Hint>
        </View>
      </ConnectorInfoCard>
    </ConnectorPage>
  );
}
