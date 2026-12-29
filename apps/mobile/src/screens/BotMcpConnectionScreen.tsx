import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Linking, ScrollView, Text, TextInput, View } from "react-native";
import {
  BOT_MCP_MAX_HEADERS,
  BotError,
  isBotMcpAuthorizationUrl,
  isBotMcpServerUrl,
  type BotConnectorTarget,
  type BotContextV1,
  type BotMcpAttemptState,
  type BotMcpAuthMode,
  type BotMcpConnectionRequest,
  type BotMcpHeaderEntry,
  type BotMcpServer,
} from "@dsh-mobile/protocol";
import { applyConfirmedPreview, ConnectorOpStorageError, deletePendingConnectorOp, resolveSlotRevision } from "../store/bot-connector-access.ts";
import type { BotStore } from "../store/bot-store.ts";
import { ConnectorIcon } from "../ui/codex/ConnectorIcon.tsx";
import { ActionButton, Card, Hint, Pill, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { usePlatformAction } from "../ui/codex/usePlatformAction.ts";
import type { ConnectionBotTarget } from "./bot-connector-types.ts";
import {
  ConnectorAccessManager,
  ConnectorPreviewCard,
  type ConnectorPreviewBundle,
} from "./ConnectorAccessPanel.tsx";
import { findMcpPresetByUrl } from "./mcp-presets.ts";
import {
  ConnectorCardRow,
  ConnectorDetailHero,
  ConnectorHeaderPill,
  ConnectorInfoCard,
  ConnectorPage,
  ConnectorStatusBadge,
  type ConnectorBadgeTone,
  useConnectorTarget,
} from "./connector-ui.tsx";

const AUTH_MODES: ReadonlyArray<{ id: BotMcpAuthMode; label: string; hint: string }> = [
  { id: "oauth", label: "OAuth 登录", hint: "自动发现远程 MCP 的 OAuth 2.1 配置并跳转到浏览器授权登录" },
  { id: "bearer", label: "Bearer Token", hint: "每次请求自动携带 Authorization: Bearer <token>" },
  { id: "headers", label: "自定义请求头", hint: "配置最多 8 个静态请求头（如 API Key）" },
  { id: "none", label: "无需鉴权", hint: "直接连接公开远程 HTTPS MCP 服务" },
];

const stateLabels: Record<BotMcpServer["state"], string> = {
  ready: "已就绪",
  needs_auth: "待授权登录",
  reauthorize: "需重新授权",
  error: "连接异常",
};

const stateTones: Record<BotMcpServer["state"], ConnectorBadgeTone> = {
  ready: "connected",
  needs_auth: "idle",
  reauthorize: "warn",
  error: "warn",
};

function connectionLabel(server: BotMcpServer) {
  if (server.authMode !== "oauth" && server.state === "needs_auth") return "已登记 · 待开启权限";
  return stateLabels[server.state];
}

const attemptNotices: Record<BotMcpAttemptState, string> = {
  pending: "尚未完成授权。请在浏览器确认后返回检查。",
  connected: "MCP OAuth 授权已完成，已自动同步工具列表并启用。",
  failed: "MCP 授权未完成，请重试。",
  expired: "授权请求已过期，请重新发起授权。",
  cancelled: "已取消本次授权。",
};

type OAuthAttempt = { id: string; serverId: string; scope: string; changeOperationId?: string };
type ListView =
  | { state: "loading" }
  | { state: "ready"; servers: readonly BotMcpServer[] }
  | { state: "error"; message: string };

type Mode =
  | { kind: "list" }
  | { kind: "detail"; serverId: string }
  | { kind: "form"; editing: BotMcpServer | null };

function mcpError(error: unknown, fallback: string) {
  if (error instanceof ConnectorOpStorageError) return error.message;
  if (error instanceof BotError) {
    if (error.code === "protocol/unknown-method" || error.code === "capability/unavailable") {
      return "当前服务节点尚未开启自定义 MCP，或当前账号未开启连接器权限。";
    }
    if (error.code === "mcp/connection-conflict") return "MCP 配置已变更，请刷新后重试。";
    if (error.code === "mcp/oauth-unsupported") return "该远程 MCP 不支持自动 OAuth 发现，或需填写 Client ID。";
    if (error.code === "mcp/limit-exceeded") return "已达到允许添加的自定义 MCP 数量上限。";
    if (error.code === "transport/rate-limited") return "请求过于频繁，请稍后再试。";
    if (error.message && error.message.length <= 160) return error.message;
  }
  return fallback;
}

function hostSummary(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`;
  } catch {
    return rawUrl;
  }
}

export function BotMcpConnectionScreen({ store, target, isCurrent, onClose }: {
  store: BotStore | null;
  target: ConnectionBotTarget;
  isCurrent: () => boolean;
  onClose: () => void;
}) {
  const { context, scope } = useConnectorTarget(store, target);
  const [attempt, setAttempt] = useState<OAuthAttempt | null>(null);
  useEffect(() => {
    if (scope && attempt && attempt.scope !== scope) setAttempt(null);
  }, [attempt, scope]);

  const mcpCaps = context?.mcpConnections;

  if (store && context && scope && mcpCaps && isCurrent() && store.isCurrentMcpConnection(context)) {
    return (
      <McpConnectionPage
        key={context.leaseId}
        store={store}
        context={context}
        oauthEnabled={mcpCaps.oauthEnabled}
        maxServers={mcpCaps.maxServers}
        isCurrent={isCurrent}
        attempt={attempt?.scope === scope ? attempt : null}
        setAttempt={value => setAttempt(value && { ...value, scope })}
        onClose={onClose}
      />
    );
  }

  return (
    <ConnectorPage title="自定义 MCP" onBack={onClose}>
      <ConnectorDetailHero
        icon="mcp"
        title="自定义远程 MCP"
        subtitle="连接任意远程 HTTPS MCP 服务，全部 Bot 自动共享"
        statusLabel={context ? "节点未开启" : "服务未连接"}
        statusTone="muted"
        muted={!!context}
      />
      <ConnectorInfoCard>
        <View style={{ padding: metrics.space.lg }}>
          <Hint accessibilityLiveRegion="polite">
            {context ? "当前服务节点尚未开启自定义远程 MCP 或需要升级。" : "正在连接账号服务，请稍候或返回重试管理自定义 MCP。"}
          </Hint>
        </View>
      </ConnectorInfoCard>
    </ConnectorPage>
  );
}

function McpConnectionPage({ store, context, oauthEnabled, maxServers, isCurrent, attempt, setAttempt, onClose }: {
  store: BotStore;
  context: BotContextV1;
  oauthEnabled: boolean;
  maxServers: number;
  isCurrent: () => boolean;
  attempt: OAuthAttempt | null;
  setAttempt: (value: Omit<OAuthAttempt, "scope"> | null) => void;
  onClose: () => void;
}) {
  const { busy, notice, run } = usePlatformAction(context);
  const [view, setView] = useState<ListView>({ state: "loading" });
  const [mode, setMode] = useState<Mode>({ kind: "list" });
  const [localNotice, setLocalNotice] = useState<string | null>(null);
  const [accessRefreshTick, setAccessRefreshTick] = useState(0);
  const [pendingAction, setPendingAction] = useState<
    | { kind: "oauth"; server: BotMcpServer; preview: ConnectorPreviewBundle }
    | { kind: "enable_read"; server: BotMcpServer; preview: ConnectorPreviewBundle }
    | { kind: "delete"; server: BotMcpServer; preview: ConnectorPreviewBundle }
    | null
  >(null);
  const [foregroundPass, setForegroundPass] = useState(0);
  const handledPass = useRef(-1);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const current = useCallback((signal: AbortSignal) => mounted.current && !signal.aborted
    && isCurrent() && store.isCurrentMcpConnection(context), [context, isCurrent, store]);

  const request = useCallback(async (input: BotMcpConnectionRequest, signal: AbortSignal) => {
    if (!current(signal)) return;
    const result = await store.mcpConnection(context, input, signal);
    if (current(signal)) return result;
  }, [context, current, store]);

  const readList = useCallback(async (signal: AbortSignal) => {
    setView(prev => prev.state === "error" ? { state: "loading" } : prev);
    try {
      const result = await request({ action: "list" }, signal);
      if (result?.action === "list") {
        setView({ state: "ready", servers: result.servers });
        return result.servers;
      }
      if (current(signal)) setView({ state: "error", message: "未能核实 MCP 列表，请重试。" });
    } catch (error) {
      if (current(signal)) setView({ state: "error", message: mcpError(error, "无法读取自定义 MCP 列表，请刷新。") });
    }
  }, [current, request]);

  const upsertLocal = (server: BotMcpServer) => {
    setView(prev => {
      const list = prev.state === "ready" ? prev.servers : [];
      const exists = list.some(item => item.serverId === server.serverId);
      const next = exists ? list.map(item => item.serverId === server.serverId ? server : item) : [...list, server];
      return { state: "ready", servers: next };
    });
  };

  const settleOAuth = useCallback((action: "oauth_status" | "oauth_cancel") => {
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
            { app: "mcp", instance: attempt.serverId },
            attempt.changeOperationId,
          );
        }
        setAttempt(null);
        setAccessRefreshTick(t => t + 1);
        await readList(signal);
        return attemptNotices[result.state];
      } catch (error) {
        if (current(signal)) return mcpError(error, action === "oauth_cancel" ? "无法取消授权，请重试。" : "无法检查授权状态，请重试。");
      }
    });
  }, [attempt, current, readList, request, run, setAttempt]);

  const refresh = useCallback(() => {
    if (attempt) settleOAuth("oauth_status");
    else run(async signal => { await readList(signal); });
  }, [attempt, readList, run, settleOAuth]);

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

  const servers = view.state === "ready" ? view.servers : [];
  const activeServer = mode.kind === "detail" ? servers.find(item => item.serverId === mode.serverId) ?? null : null;

  function goBack() {
    if (pendingAction) {
      setPendingAction(null);
      return;
    }
    if (mode.kind === "form") {
      setMode(mode.editing ? { kind: "detail", serverId: mode.editing.serverId } : { kind: "list" });
      return;
    }
    if (mode.kind === "detail") {
      setMode({ kind: "list" });
      return;
    }
    onClose();
  }

  function startOAuth(server: BotMcpServer) {
    if (attempt) return;
    setLocalNotice(null);
    run(async signal => {
      try {
        const target: BotConnectorTarget = { app: "mcp", instance: server.serverId };
        const expectedRevision = await resolveSlotRevision(store, context, target, signal);
        const prev = await store.connectorAccess(context, {
          schemaVersion: 1,
          action: "preview",
          target,
          expectedRevision,
          change: { kind: "service", policy: { service: "mcp", actions: ["read"], resource: { kind: "account" }, groupRead: false, scheduleRead: false } },
        }, signal);
        if (!current(signal) || prev.action !== "preview") return;
        setPendingAction({
          kind: "oauth",
          server,
          preview: { response: prev, label: `授权远程 MCP「${server.name}」（默认只读）` },
        });
      } catch (error) {
        if (current(signal)) return mcpError(error, "无法生成 MCP OAuth 授权预览，请刷新重试。");
      }
    });
  }

  function startOAuthWithOperation(server: BotMcpServer, operationId: string) {
    if (attempt) return;
    run(async signal => {
      try {
        const result = await request({
          action: "oauth_start",
          serverId: server.serverId,
          revision: server.revision,
          changeOperationId: operationId,
        }, signal);
        if (result?.action !== "oauth_start" || !current(signal)) return;
        if (!isBotMcpAuthorizationUrl(result.authorizationUrl)) return "节点返回的 OAuth 授权链接无效。";
        setAttempt({ id: result.attemptId, serverId: server.serverId, changeOperationId: operationId });
        if (AppState.currentState !== "active") return "请在 Cetus 前台重试授权。";
        try {
          await Linking.openURL(result.authorizationUrl);
        } catch {
          if (current(signal)) return "无法打开浏览器，请取消本次授权后重试。";
        }
      } catch (error) {
        if (current(signal)) return mcpError(error, "无法发起 MCP OAuth 授权，请检查服务地址和配置。");
      }
    });
  }

  function testServer(server: BotMcpServer) {
    run(async signal => {
      try {
        const result = await request({ action: "test", serverId: server.serverId }, signal);
        if (result?.action !== "test" || !current(signal)) return;
        upsertLocal(result.server);
        if (result.server.state === "ready") {
          return `连接成功，已发现 ${result.server.toolCount ?? 0} 个工具。`;
        }
        return result.server.lastError ? `连接失败：${result.server.lastError}` : "连接未就绪，请检查配置或授权。";
      } catch (error) {
        if (current(signal)) return mcpError(error, "连接测试失败，请稍后重试。");
      }
    });
  }

  function confirmDelete(server: BotMcpServer) {
    setLocalNotice(null);
    run(async signal => {
      try {
        const target: BotConnectorTarget = { app: "mcp", instance: server.serverId };
        const expectedRevision = await resolveSlotRevision(store, context, target, signal);
        const prev = await store.connectorAccess(context, {
          schemaVersion: 1,
          action: "preview",
          target,
          expectedRevision,
          change: { kind: "disconnect" },
        }, signal);
        if (!current(signal) || prev.action !== "preview") return;
        setPendingAction({
          kind: "delete",
          server,
          preview: { response: prev, label: `删除远程 MCP「${server.name}」`, dangerous: true },
        });
      } catch (error) {
        if (current(signal)) return mcpError(error, "无法生成删除预览，请刷新核对。");
      }
    });
  }

  function requestEnableReadPreview(server: BotMcpServer) {
    setLocalNotice(null);
    run(async signal => {
      try {
        const target: BotConnectorTarget = { app: "mcp", instance: server.serverId };
        const expectedRevision = await resolveSlotRevision(store, context, target, signal);
        const prev = await store.connectorAccess(context, {
          schemaVersion: 1,
          action: "preview",
          target,
          expectedRevision,
          change: { kind: "service", policy: { service: "mcp", actions: ["read"], resource: { kind: "account" }, groupRead: false, scheduleRead: false } },
        }, signal);
        if (!current(signal) || prev.action !== "preview") return;
        setPendingAction({
          kind: "enable_read",
          server,
          preview: { response: prev, label: `开启远程 MCP「${server.name}」只读权限` },
        });
      } catch (error) {
        if (current(signal)) return mcpError(error, "无法生成 MCP 权限预览，请刷新重试。");
      }
    });
  }

  function confirmPendingAction() {
    if (!pendingAction) return;
    const action = pendingAction;
    const target: BotConnectorTarget = { app: "mcp", instance: action.server.serverId };
    setLocalNotice(null);
    run(async signal => {
      try {
        const { operationId, applied } = await applyConfirmedPreview(store, context, {
          target,
          preview: action.preview.response,
          label: action.preview.label,
        }, signal);
        if (!current(signal)) return;
        setPendingAction(null);
        setAccessRefreshTick(t => t + 1);
        if (applied.state !== "applied" && !(action.kind === "oauth" && applied.state === "needs_auth")) {
          await readList(signal);
          return applied.state === "pending" || applied.state === "unknown"
            ? "请核实原操作结果，暂时不要重新提交。"
            : "权限变更未生效，请检查服务地址和凭据后重新预览。";
        }
        if (action.kind === "delete") {
          setView(prev => prev.state === "ready"
            ? { state: "ready", servers: prev.servers.filter(item => item.serverId !== action.server.serverId) }
            : prev);
          setMode({ kind: "list" });
          return `已删除 ${action.server.name}。`;
        }
        if (action.kind === "enable_read" || applied.state === "applied") {
          await readList(signal);
          return `已为「${action.server.name}」开启只读权限，未单独关闭的 Bot 均可使用。`;
        }
        const result = await request({
          action: "oauth_start",
          serverId: action.server.serverId,
          revision: action.server.revision,
          changeOperationId: operationId,
        }, signal);
        if (result?.action !== "oauth_start" || !current(signal)) return;
        if (!isBotMcpAuthorizationUrl(result.authorizationUrl)) return "节点返回的 OAuth 授权链接无效。";
        setAttempt({ id: result.attemptId, serverId: action.server.serverId, changeOperationId: operationId });
        if (AppState.currentState !== "active") return "请在 Cetus 前台重试授权。";
        try {
          await Linking.openURL(result.authorizationUrl);
        } catch {
          if (current(signal)) return "无法打开浏览器，请取消本次授权后重试。";
        }
      } catch (error) {
        setPendingAction(null);
        setAccessRefreshTick(t => t + 1);
        if (current(signal)) return mcpError(error, `${action.preview.label} 失败，如遇网络中断可点核实原操作。`);
      }
    });
  }

  function submitForm(payload: {
    editing: BotMcpServer | null;
    name: string;
    url: string;
    authMode: BotMcpAuthMode;
    bearerToken?: string;
    headers?: readonly BotMcpHeaderEntry[];
    oauthClientId?: string;
    oauthClientSecret?: string;
    oauthScope?: string;
  }) {
    run(async signal => {
      try {
        const req: BotMcpConnectionRequest = payload.editing
          ? {
              action: "update",
              serverId: payload.editing.serverId,
              revision: payload.editing.revision,
              name: payload.name,
              url: payload.url,
              authMode: payload.authMode,
              ...(payload.bearerToken ? { bearerToken: payload.bearerToken } : {}),
              ...(payload.headers ? { headers: payload.headers } : {}),
              ...(payload.oauthClientId ? { oauthClientId: payload.oauthClientId } : {}),
              ...(payload.oauthClientSecret ? { oauthClientSecret: payload.oauthClientSecret } : {}),
              ...(payload.oauthScope ? { oauthScope: payload.oauthScope } : {}),
            }
          : {
              action: "create",
              name: payload.name,
              url: payload.url,
              authMode: payload.authMode,
              ...(payload.bearerToken ? { bearerToken: payload.bearerToken } : {}),
              ...(payload.headers ? { headers: payload.headers } : {}),
              ...(payload.oauthClientId ? { oauthClientId: payload.oauthClientId } : {}),
              ...(payload.oauthClientSecret ? { oauthClientSecret: payload.oauthClientSecret } : {}),
              ...(payload.oauthScope ? { oauthScope: payload.oauthScope } : {}),
            };
        const result = await request(req, signal);
        if (!result || (result.action !== "create" && result.action !== "update") || !current(signal)) return;
        const saved = result.server;
        upsertLocal(saved);
        setMode({ kind: "detail", serverId: saved.serverId });
        if (saved.authMode === "oauth" && saved.state === "needs_auth" && oauthEnabled) {
          return "已保存服务配置，请点击下方「前往授权登录」完成 OAuth 登录。";
        }
        // P1-03: non-OAuth MCP creation only registers config; require explicit permission preview/apply before Bots can call it.
        if ((!payload.editing || saved.state === "needs_auth") && saved.authMode !== "oauth" && store.isCurrentConnectorAccess(context)) {
          const target: BotConnectorTarget = { app: "mcp", instance: saved.serverId };
          const expectedRevision = await resolveSlotRevision(store, context, target, signal);
          const prev = await store.connectorAccess(context, {
            schemaVersion: 1,
            action: "preview",
            target,
            expectedRevision,
            change: { kind: "service", policy: { service: "mcp", actions: ["read"], resource: { kind: "account" }, groupRead: false, scheduleRead: false } },
          }, signal);
          if (current(signal) && prev.action === "preview") {
            setPendingAction({
              kind: "enable_read",
              server: saved,
              preview: { response: prev, label: `开启远程 MCP「${saved.name}」只读权限` },
            });
            return `已登记「${saved.name}」，请先确认下方权限预览后才会对 Bot 生效。`;
          }
        }
        if (saved.state === "ready") {
          return `已保存「${saved.name}」配置${saved.toolCount !== null ? `（已发现 ${saved.toolCount} 个工具）` : ""}。`;
        }
        return saved.lastError ? `已保存，但连接测试未通过：${saved.lastError}` : "已保存服务配置。";
      } catch (error) {
        if (current(signal)) return mcpError(error, "保存 MCP 配置失败，请检查字段后重试。");
      }
    });
  }

  const pageTitle = mode.kind === "form"
    ? (mode.editing ? `编辑 ${mode.editing.name}` : "添加自定义 MCP")
    : mode.kind === "detail" && activeServer
      ? activeServer.name
      : "自定义 MCP";

  return (
    <ConnectorPage
      title={pageTitle}
      onBack={goBack}
      refreshing={busy}
      onRefresh={mode.kind !== "form" ? refresh : undefined}
      trailing={mode.kind !== "form" ? <ConnectorHeaderPill label={view.state === "error" ? "重试" : "刷新"} disabled={busy} onPress={refresh} /> : null}
    >
      {localNotice || notice ? <Hint accessibilityLiveRegion="polite">{localNotice || notice}</Hint> : null}

      {pendingAction ? (
        <ConnectorPreviewCard
          preview={pendingAction.preview}
          busy={busy}
          confirmLabel={
            pendingAction.kind === "delete"
              ? `确认删除 ${pendingAction.server.name}`
              : pendingAction.kind === "enable_read"
                ? "确认变更"
                : "确认并前往授权"
          }
          onConfirm={confirmPendingAction}
          onCancel={() => setPendingAction(null)}
        />
      ) : null}

      {attempt ? (
        <ConnectorInfoCard title="等待 MCP OAuth 授权">
          <ConnectorCardRow label="正在等待远程服务授权" subtitle="请在浏览器完成登录后返回检查结果。" />
          <ConnectorCardRow label="检查授权结果" divider disabled={busy} onPress={() => settleOAuth("oauth_status")} />
          <ConnectorCardRow label="取消本次授权" divider disabled={busy} onPress={() => settleOAuth("oauth_cancel")} />
        </ConnectorInfoCard>
      ) : null}

      {!pendingAction && mode.kind === "form" ? (
        <McpServerForm
          editing={mode.editing}
          oauthEnabled={oauthEnabled}
          busy={busy || !!attempt}
          onSubmit={submitForm}
        />
      ) : !pendingAction && mode.kind === "detail" ? (
        activeServer ? (
          <McpServerDetail
            store={store}
            context={context}
            server={activeServer}
            oauthEnabled={oauthEnabled}
            busy={busy || !!attempt}
            accessRefreshTick={accessRefreshTick}
            onOAuthStart={() => startOAuth(activeServer)}
            onEnableRead={() => requestEnableReadPreview(activeServer)}
            onNeedsAuth={opId => startOAuthWithOperation(activeServer, opId)}
            onAccessApplied={() => { refresh(); setAccessRefreshTick(t => t + 1); }}
            onNotice={msg => setLocalNotice(msg)}
            onTest={() => testServer(activeServer)}
            onEdit={() => setMode({ kind: "form", editing: activeServer })}
            onDelete={() => confirmDelete(activeServer)}
          />
        ) : (
          <Hint accessibilityLiveRegion="polite">{view.state === "error" ? view.message : view.state === "loading" ? "正在核实 MCP 服务…" : "最新列表中没有该 MCP 服务，请返回列表核对。"}</Hint>
        )
      ) : !pendingAction ? (
        <>
          <ConnectorDetailHero
            icon="mcp"
            title="自定义远程 MCP"
            subtitle="支持任意远程 HTTPS MCP 服务（OAuth 2.1 / Bearer Token / 自定义请求头）"
            statusLabel={view.state === "loading" ? "核实中…" : view.state === "error" ? "读取失败" : `已配置 ${servers.length}/${maxServers}`}
            statusTone={view.state === "error" ? "warn" : servers.some(item => item.state === "ready") ? "connected" : "idle"}
          />

          {view.state === "loading" ? <Hint accessibilityLiveRegion="polite">正在读取自定义 MCP 列表…</Hint> : null}
          {view.state === "error" ? <Hint accessibilityLiveRegion="polite">{view.message}</Hint> : null}

          {view.state === "ready" ? (
            <>
              <ConnectorInfoCard
                title={`已配置服务（${servers.length}/${maxServers}）`}
                hint="账号级共享：添加并授权完成后，当前账号下的所有 Bot 自动可用。"
              >
                {servers.length ? servers.map((server, index) => (
                  <ConnectorCardRow
                    key={server.serverId}
                    divider={index > 0}
                    leading={<ConnectorIcon kind={findMcpPresetByUrl(server.url)?.icon ?? "mcp"} size={36} />}
                    label={server.name}
                    subtitle={`${hostSummary(server.url)}${server.toolCount !== null ? ` · ${server.toolCount} 个工具` : ""}`}
                    value={<ConnectorStatusBadge label={connectionLabel(server)} tone={stateTones[server.state]} />}
                    onPress={() => setMode({ kind: "detail", serverId: server.serverId })}
                  />
                )) : (
                  <ConnectorCardRow
                    label="还没有添加自定义 MCP"
                    subtitle="点击下方按钮添加任意远程 HTTPS MCP 服务"
                  />
                )}
              </ConnectorInfoCard>

              <ActionButton
                label="添加自定义 MCP"
                variant="primary"
                disabled={busy || !!attempt || servers.length >= maxServers}
                onPress={() => setMode({ kind: "form", editing: null })}
              />
            </>
          ) : null}
        </>
      ) : null}
    </ConnectorPage>
  );
}

function McpServerDetail({
  store,
  context,
  server,
  oauthEnabled,
  busy,
  accessRefreshTick,
  onOAuthStart,
  onEnableRead,
  onNeedsAuth,
  onAccessApplied,
  onNotice,
  onTest,
  onEdit,
  onDelete,
}: {
  store: BotStore;
  context: BotContextV1;
  server: BotMcpServer;
  oauthEnabled: boolean;
  busy: boolean;
  accessRefreshTick: number;
  onOAuthStart: () => void;
  onEnableRead: () => void;
  onNeedsAuth: (operationId: string) => void;
  onAccessApplied: () => void;
  onNotice: (message: string) => void;
  onTest: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const authLabel = AUTH_MODES.find(mode => mode.id === server.authMode)?.label ?? server.authMode;
  const iconKind = findMcpPresetByUrl(server.url)?.icon ?? "mcp";
  return (
    <>
      <ConnectorDetailHero
        icon={iconKind}
        title={server.name}
        subtitle={server.url}
        statusLabel={server.state === "ready" ? (server.enabledForBot ? "已就绪 · 当前 Bot 可用" : "已连接 · 当前 Bot 未开启") : connectionLabel(server)}
        statusTone={server.state === "ready" && !server.enabledForBot ? "idle" : stateTones[server.state]}
      />

      <ConnectorInfoCard title="服务状态" hint="账号级共享：开启权限后当前账号下未单独关闭的 Bot 自动可用。">
        <ConnectorCardRow label="名称" value={server.name} />
        <ConnectorCardRow label="鉴权方式" divider value={authLabel} />
        <ConnectorCardRow label="连接状态" divider value={connectionLabel(server)} subtitle={server.lastError ?? undefined} />
      </ConnectorInfoCard>

      {server.authMode !== "oauth" && (server.state === "needs_auth" || server.state === "error" || (server.state === "ready" && !server.enabledForBot)) ? (
        <ActionButton
          label="开启只读权限"
          variant="primary"
          disabled={busy}
          onPress={onEnableRead}
        />
      ) : null}

      <ConnectorAccessManager
        store={store}
        context={context}
        target={{ app: "mcp", instance: server.serverId }}
        currentBotId={context.botId}
        disabled={busy}
        refreshTick={accessRefreshTick}
        onNeedsAuth={opId => onNeedsAuth(opId)}
        onApplied={onAccessApplied}
        onNotice={onNotice}
      />

      {server.authMode === "oauth" ? (
        <ActionButton
          label={server.state === "ready" ? "重新授权登录" : "前往授权登录"}
          variant="primary"
          disabled={busy || !oauthEnabled}
          onPress={onOAuthStart}
        />
      ) : null}

      {server.authMode === "oauth" && !oauthEnabled ? (
        <Hint>当前服务节点尚未配置公网回调域名（BOT_PUBLIC_ORIGIN），暂不支持 OAuth 2.1 回调，可改用 Bearer Token 或自定义请求头。</Hint>
      ) : null}

      <ActionButton
        label="测试连接并刷新工具"
        variant={server.authMode === "oauth" ? "secondary" : "primary"}
        disabled={busy || server.state === "needs_auth"}
        onPress={onTest}
      />

      <ConnectorInfoCard title={`已发现工具${server.toolCount !== null ? `（${server.toolCount}）` : ""}`}>
        {server.toolNames && server.toolNames.length > 0 ? server.toolNames.map((toolName, index) => (
          <ConnectorCardRow key={toolName} divider={index > 0} label={toolName} />
        )) : (
          <ConnectorCardRow label="尚未同步工具列表" subtitle="连接就绪或点击上方「测试连接并刷新工具」后展示" />
        )}
      </ConnectorInfoCard>

      <ActionButton label="编辑配置" variant="secondary" disabled={busy} onPress={onEdit} />
      <ActionButton label="删除 MCP 服务" variant="danger" disabled={busy} onPress={onDelete} />
    </>
  );
}

function McpServerForm({ editing, oauthEnabled, busy, onSubmit }: {
  editing: BotMcpServer | null;
  oauthEnabled: boolean;
  busy: boolean;
  onSubmit: (payload: {
    editing: BotMcpServer | null;
    name: string;
    url: string;
    authMode: BotMcpAuthMode;
    bearerToken?: string;
    headers?: readonly BotMcpHeaderEntry[];
    oauthClientId?: string;
    oauthClientSecret?: string;
    oauthScope?: string;
  }) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [name, setName] = useState(editing?.name ?? "");
  const [url, setUrl] = useState(editing?.url ?? "https://");
  const [authMode, setAuthMode] = useState<BotMcpAuthMode>(editing?.authMode ?? (oauthEnabled ? "oauth" : "bearer"));
  const [bearerToken, setBearerToken] = useState("");
  const [headers, setHeaders] = useState<Array<{ name: string; value: string }>>([{ name: "", value: "" }]);
  const [oauthClientId, setOauthClientId] = useState("");
  const [oauthClientSecret, setOauthClientSecret] = useState("");
  const [oauthScope, setOauthScope] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);

  const inputStyle = {
    minHeight: 44,
    paddingHorizontal: metrics.space.md,
    borderRadius: metrics.radius.card,
    borderWidth: 1,
    borderColor: colors.border,
    color: colors.text,
    backgroundColor: colors.bg,
    fontSize: fonts.body,
  } as const;

  const modeMeta = AUTH_MODES.find(item => item.id === authMode)!;

  function handleSubmit() {
    const trimmedName = name.trim();
    const trimmedUrl = url.trim();
    if (!trimmedName || [...trimmedName].length > 64) {
      setValidationError("请输入 1-64 字的服务名称。");
      return;
    }
    if (!isBotMcpServerUrl(trimmedUrl)) {
      setValidationError("请输入有效的公网 HTTPS MCP 地址（如 https://mcp.example.com/mcp）。");
      return;
    }
    if (authMode === "bearer" && !editing && !bearerToken.trim()) {
      setValidationError("请输入 Bearer Token。");
      return;
    }
    let cleanHeaders: BotMcpHeaderEntry[] | undefined;
    if (authMode === "headers") {
      const filled = headers
        .map(row => ({ name: row.name.trim(), value: row.value.trim() }))
        .filter(row => row.name || row.value);
      if (filled.some(row => !row.name || !row.value)) {
        setValidationError("请完整填写每个自定义请求头的名称与值。");
        return;
      }
      if (!editing && filled.length === 0) {
        setValidationError("请至少添加一个自定义请求头。");
        return;
      }
      if (filled.length > 0) cleanHeaders = filled;
    }
    setValidationError(null);
    onSubmit({
      editing,
      name: trimmedName,
      url: trimmedUrl,
      authMode,
      ...(authMode === "bearer" && bearerToken.trim() ? { bearerToken: bearerToken.trim() } : {}),
      ...(cleanHeaders ? { headers: cleanHeaders } : {}),
      ...(authMode === "oauth" && oauthClientId.trim() ? { oauthClientId: oauthClientId.trim() } : {}),
      ...(authMode === "oauth" && oauthClientSecret.trim() ? { oauthClientSecret: oauthClientSecret.trim() } : {}),
      ...(authMode === "oauth" && oauthScope.trim() ? { oauthScope: oauthScope.trim() } : {}),
    });
  }

  return (
    <>
      <ConnectorInfoCard title="基本信息">
        <View style={{ padding: metrics.space.lg, gap: metrics.space.sm }}>
          <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>服务名称</Text>
          <TextInput
            accessibilityLabel="MCP 服务名称"
            placeholder="例如：Notion / Linear / 公司知识库"
            placeholderTextColor={colors.textTertiary}
            value={name}
            onChangeText={setName}
            editable={!busy}
            style={inputStyle}
          />
          <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600", marginTop: metrics.space.xs })}>
            远程服务地址（HTTPS）
          </Text>
          <TextInput
            accessibilityLabel="MCP 服务地址"
            placeholder="https://mcp.example.com/mcp"
            placeholderTextColor={colors.textTertiary}
            value={url}
            onChangeText={setUrl}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            editable={!busy}
            style={inputStyle}
          />
        </View>
      </ConnectorInfoCard>

      <ConnectorInfoCard title="鉴权方式" hint={modeMeta.hint}>
        <View style={{ padding: metrics.space.lg, gap: metrics.space.md }}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ gap: metrics.space.sm }}
          >
            {AUTH_MODES.map(item => (
              <Pill
                key={item.id}
                tone={authMode === item.id ? "active" : "idle"}
                accessibilityLabel={`鉴权方式 ${item.label}`}
                onPress={() => setAuthMode(item.id)}
              >
                <Text style={text(fonts.small, { color: authMode === item.id ? colors.text : colors.textSecondary })}>
                  {item.label}
                </Text>
              </Pill>
            ))}
          </ScrollView>

          {authMode === "bearer" ? (
            <View style={{ gap: metrics.space.xs }}>
              <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>
                {editing ? "新 Bearer Token（留空保持原凭据）" : "Bearer Token"}
              </Text>
              <TextInput
                accessibilityLabel="MCP Bearer Token"
                placeholder="输入访问令牌"
                placeholderTextColor={colors.textTertiary}
                value={bearerToken}
                onChangeText={setBearerToken}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                editable={!busy}
                style={inputStyle}
              />
            </View>
          ) : null}

          {authMode === "headers" ? (
            <View style={{ gap: metrics.space.sm }}>
              <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>
                {editing ? "自定义请求头（留空保持原配置）" : "自定义请求头"}
              </Text>
              {headers.map((row, index) => (
                <Card key={index} style={{ gap: metrics.space.xs, padding: metrics.space.sm }}>
                  <TextInput
                    accessibilityLabel={`请求头名称 ${index + 1}`}
                    placeholder="Header Name（如 X-API-Key）"
                    placeholderTextColor={colors.textTertiary}
                    value={row.name}
                    onChangeText={val => setHeaders(prev => prev.map((item, i) => i === index ? { ...item, name: val } : item))}
                    autoCapitalize="none"
                    autoCorrect={false}
                    editable={!busy}
                    style={inputStyle}
                  />
                  <TextInput
                    accessibilityLabel={`请求头值 ${index + 1}`}
                    placeholder="Header Value"
                    placeholderTextColor={colors.textTertiary}
                    value={row.value}
                    onChangeText={val => setHeaders(prev => prev.map((item, i) => i === index ? { ...item, value: val } : item))}
                    autoCapitalize="none"
                    autoCorrect={false}
                    secureTextEntry
                    editable={!busy}
                    style={inputStyle}
                  />
                  {headers.length > 1 ? (
                    <ActionButton
                      label="移除此请求头"
                      size="sm"
                      variant="danger"
                      disabled={busy}
                      onPress={() => setHeaders(prev => prev.filter((_, i) => i !== index))}
                    />
                  ) : null}
                </Card>
              ))}
              {headers.length < BOT_MCP_MAX_HEADERS ? (
                <ActionButton
                  label="添加请求头"
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onPress={() => setHeaders(prev => [...prev, { name: "", value: "" }])}
                />
              ) : null}
            </View>
          ) : null}

          {authMode === "oauth" ? (
            <View style={{ gap: metrics.space.xs }}>
              <Hint>
                {oauthEnabled
                  ? "大多数支持 OAuth 2.1 / 动态注册的远程 MCP 留空即可自动发现；仅在服务端要求预注册应用时填写以下可选项。"
                  : "提示：当前节点尚未配置公网 OAuth 回调域名，可先保存或改用 Bearer Token / 自定义请求头。"}
              </Hint>
              <TextInput
                accessibilityLabel="OAuth Client ID（可选）"
                placeholder="Client ID（可选）"
                placeholderTextColor={colors.textTertiary}
                value={oauthClientId}
                onChangeText={setOauthClientId}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!busy}
                style={inputStyle}
              />
              <TextInput
                accessibilityLabel="OAuth Client Secret（可选）"
                placeholder="Client Secret（可选）"
                placeholderTextColor={colors.textTertiary}
                value={oauthClientSecret}
                onChangeText={setOauthClientSecret}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                editable={!busy}
                style={inputStyle}
              />
              <TextInput
                accessibilityLabel="OAuth Scope（可选）"
                placeholder="Scope（可选，空格分隔）"
                placeholderTextColor={colors.textTertiary}
                value={oauthScope}
                onChangeText={setOauthScope}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!busy}
                style={inputStyle}
              />
            </View>
          ) : null}
        </View>
      </ConnectorInfoCard>

      {validationError ? <Hint accessibilityLiveRegion="polite">{validationError}</Hint> : null}

      <ActionButton
        label={editing ? "保存修改" : (authMode === "oauth" ? "保存 MCP 服务" : "保存并连接")}
        variant="primary"
        disabled={busy}
        onPress={handleSubmit}
      />
    </>
  );
}
