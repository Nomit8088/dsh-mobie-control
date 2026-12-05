import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Alert, AppState, Linking, Modal, ScrollView, Text, TextInput, View } from "react-native";
import {
  BOT_CAP_MCP_CONNECTIONS,
  BOT_MCP_MAX_HEADERS,
  BotError,
  isBotMcpAuthorizationUrl,
  isBotMcpServerUrl,
  type BotContextV1,
  type BotMcpAttemptState,
  type BotMcpAuthMode,
  type BotMcpConnectionRequest,
  type BotMcpHeaderEntry,
  type BotMcpServer,
} from "@dsh-mobile/protocol";
import type { BotStore } from "../store/bot-store.ts";
import { CodexSwitch } from "../ui/codex/Controls.tsx";
import { ConnectorsIcon } from "../ui/codex/icons.tsx";
import { ManagementGroup, ManagementHero, ManagementPage, ManagementRow, ManagementTile } from "../ui/codex/ManagementPage.tsx";
import { ActionButton, Card, Hint, Pill, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { usePlatformAction } from "../ui/codex/usePlatformAction.ts";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import type { ConnectionBotTarget } from "./bot-connector-types.ts";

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

const attemptNotices: Record<BotMcpAttemptState, string> = {
  pending: "尚未完成授权。请在浏览器确认后返回检查。",
  connected: "MCP OAuth 授权已完成，已自动同步工具列表。",
  failed: "MCP 授权未完成，请重试。",
  expired: "授权请求已过期，请重新发起授权。",
  cancelled: "已取消本次授权。",
};

const noSubscription = () => () => {};

type OAuthAttempt = { id: string; serverId: string; scope: string };
type ListView =
  | { state: "loading" }
  | { state: "ready"; servers: readonly BotMcpServer[] }
  | { state: "error"; message: string };

type Mode =
  | { kind: "list" }
  | { kind: "detail"; serverId: string }
  | { kind: "form"; editing: BotMcpServer | null };

function mcpError(error: unknown, fallback: string) {
  if (error instanceof BotError) {
    if (error.code === "protocol/unknown-method" || error.code === "capability/unavailable") {
      return "此 Bot 节点尚未开启自定义 MCP，或当前账号未开启连接器权限。";
    }
    if (error.code === "mcp/connection-conflict") return "MCP 配置已变更，请刷新后重试。";
    if (error.code === "mcp/oauth-unsupported") return "该远程 MCP 不支持自动 OAuth 发现，或需填写 Client ID。";
    if (error.code === "mcp/limit-exceeded") return "已达到此节点允许添加的自定义 MCP 数量上限。";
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
  const getContext = useCallback(() => {
    const active = store?.getSnapshot().active;
    return active?.nodeId === target.nodeId && active.botId === target.botId && active.connectionState === "connected"
      ? active.context : null;
  }, [store, target.botId, target.nodeId]);
  const context = useSyncExternalStore(store?.subscribe ?? noSubscription, getContext);
  const [attempt, setAttempt] = useState<OAuthAttempt | null>(null);
  const scope = context ? JSON.stringify([context.registrationId, context.authEpoch.account, context.authEpoch.node,
    context.authEpoch.registration, context.authEpoch.botGrant]) : null;
  useEffect(() => {
    if (scope && attempt && attempt.scope !== scope) setAttempt(null);
  }, [attempt, scope]);

  const mcpCaps = context?.mcpConnections;
  const enabled = mcpCaps?.enabled === true && context?.negotiatedCaps.includes(BOT_CAP_MCP_CONNECTIONS) === true;

  if (store && context && scope && enabled) {
    return <McpConnectionPage key={context.leaseId} store={store} context={context} target={target}
      oauthEnabled={mcpCaps.oauthEnabled} maxServers={mcpCaps.maxServers}
      isCurrent={isCurrent} attempt={attempt?.scope === scope ? attempt : null}
      setAttempt={value => setAttempt(value && { ...value, scope })} onClose={onClose} />;
  }
  return <McpLayout title="自定义 MCP" target={target} onClose={onClose}>
    <Hint accessibilityLiveRegion="polite">
      {context ? "此 Bot 节点尚未开启自定义远程 MCP 或需要升级。" : `请先连接「${target.displayName}」后再管理自定义 MCP。`}
    </Hint>
  </McpLayout>;
}

function McpLayout({ title, target, trailing, children, onClose }: {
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

function McpConnectionPage({ store, context, target, oauthEnabled, maxServers, isCurrent, attempt, setAttempt, onClose }: {
  store: BotStore;
  context: BotContextV1;
  target: ConnectionBotTarget;
  oauthEnabled: boolean;
  maxServers: number;
  isCurrent: () => boolean;
  attempt: OAuthAttempt | null;
  setAttempt: (value: Omit<OAuthAttempt, "scope"> | null) => void;
  onClose: () => void;
}) {
  const colors = useCodexColors();
  const { busy, notice, run } = usePlatformAction(context);
  const [view, setView] = useState<ListView>({ state: "loading" });
  const [mode, setMode] = useState<Mode>({ kind: "list" });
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
    try {
      const result = await request({ action: "list" }, signal);
      if (result?.action === "list") {
        setView({ state: "ready", servers: result.servers });
        return result.servers;
      }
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
        setAttempt(null);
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
    run(async signal => {
      try {
        const result = await request({ action: "oauth_start", serverId: server.serverId, revision: server.revision }, signal);
        if (result?.action !== "oauth_start" || !current(signal)) return;
        if (!isBotMcpAuthorizationUrl(result.authorizationUrl)) return "节点返回的 OAuth 授权链接无效。";
        setAttempt({ id: result.attemptId, serverId: server.serverId });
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

  function toggleServer(server: BotMcpServer, enabled: boolean) {
    run(async signal => {
      try {
        const result = await request({ action: "toggle", serverId: server.serverId, revision: server.revision, enabled }, signal);
        if (result?.action !== "toggle" || !current(signal)) return;
        upsertLocal(result.server);
        return enabled ? `已为「${target.displayName}」启用 ${server.name}。` : `已为「${target.displayName}」停用 ${server.name}。`;
      } catch (error) {
        if (current(signal)) return mcpError(error, "无法更新启用状态，请刷新后重试。");
      }
    });
  }

  function confirmDelete(server: BotMcpServer) {
    Alert.alert(`删除「${server.name}」？`, "删除后该 MCP 服务及其凭据将从当前节点移除，所有 Bot 将不再调用其工具。", [
      { text: "取消", style: "cancel" },
      {
        text: "删除",
        style: "destructive",
        onPress: () => {
          run(async signal => {
            try {
              const result = await request({ action: "delete", serverId: server.serverId, revision: server.revision }, signal);
              if (result?.action !== "delete" || !current(signal)) return;
              setView(prev => prev.state === "ready"
                ? { state: "ready", servers: prev.servers.filter(item => item.serverId !== server.serverId) }
                : prev);
              setMode({ kind: "list" });
              return `已删除 ${server.name}。`;
            } catch (error) {
              if (current(signal)) return mcpError(error, "删除失败，请刷新核对。");
            }
          });
        },
      },
    ]);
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
          return "已保存服务配置，请点击下方「授权登录」完成 OAuth 登录。";
        }
        if (saved.state === "ready") {
          return `已连接「${saved.name}」，发现 ${saved.toolCount ?? 0} 个工具并已自动启用。`;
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

  return <McpLayout title={pageTitle} target={target} onClose={goBack}
    trailing={mode.kind !== "form" ? <ActionButton label="刷新" size="sm" disabled={busy} onPress={refresh} /> : null}>
    {notice ? <Hint accessibilityLiveRegion="polite">{notice}</Hint> : null}

    {attempt ? (
      <ManagementGroup title="等待 MCP OAuth 授权">
        <ManagementRow label="正在等待远程服务授权" subtitle="请在浏览器完成登录后返回检查结果。" />
        <ManagementRow label="检查授权结果" disabled={busy} onPress={() => settleOAuth("oauth_status")} />
        <ManagementRow label="取消本次授权" disabled={busy} onPress={() => settleOAuth("oauth_cancel")} />
      </ManagementGroup>
    ) : null}

    {mode.kind === "form" ? (
      <McpServerForm
        editing={mode.editing}
        oauthEnabled={oauthEnabled}
        busy={busy || !!attempt}
        onSubmit={submitForm}
      />
    ) : mode.kind === "detail" ? (
      activeServer ? (
        <McpServerDetail
          server={activeServer}
          target={target}
          oauthEnabled={oauthEnabled}
          busy={busy || !!attempt}
          onToggle={enabled => toggleServer(activeServer, enabled)}
          onOAuthStart={() => startOAuth(activeServer)}
          onTest={() => testServer(activeServer)}
          onEdit={() => setMode({ kind: "form", editing: activeServer })}
          onDelete={() => confirmDelete(activeServer)}
        />
      ) : (
        <Hint>该 MCP 服务已不存在，请返回列表刷新。</Hint>
      )
    ) : (
      <>
        <ManagementHero title="自定义远程 MCP" subtitle="连接任意 HTTPS MCP 服务（支持 OAuth 2.1、Bearer Token 与自定义请求头）"
          leading={<ManagementTile><ConnectorsIcon size={18} color={colors.textSecondary} /></ManagementTile>} />
        {view.state === "loading" ? <Hint accessibilityLiveRegion="polite">正在读取自定义 MCP 列表…</Hint> : null}
        {view.state === "error" ? <Hint accessibilityLiveRegion="polite">{view.message}</Hint> : null}
        {view.state === "ready" ? <>
          <ManagementGroup title={`已配置服务（${servers.length}/${maxServers}）`}
            hint="同一账号在此节点上的所有 Bot 共享已添加的 MCP 服务，连接后即用，可单独控制每个 Bot 的开关。">
            {servers.length ? servers.map(server => (
              <ManagementRow
                key={server.serverId}
                label={server.name}
                subtitle={`${hostSummary(server.url)}${server.toolCount !== null ? ` · ${server.toolCount} 个工具` : ""}`}
                value={server.state === "ready" ? (server.enabledForBot ? "已启用" : "已停用") : stateLabels[server.state]}
                onPress={() => setMode({ kind: "detail", serverId: server.serverId })}
              />
            )) : <ManagementRow label="还没有添加自定义 MCP" subtitle="点击下方按钮添加任意远程 HTTPS MCP 服务" />}
          </ManagementGroup>
          <ActionButton
            label="添加自定义 MCP"
            variant="primary"
            disabled={busy || !!attempt || servers.length >= maxServers}
            onPress={() => setMode({ kind: "form", editing: null })}
          />
        </> : null}
      </>
    )}
  </McpLayout>;
}

function McpServerDetail({ server, target, oauthEnabled, busy, onToggle, onOAuthStart, onTest, onEdit, onDelete }: {
  server: BotMcpServer;
  target: ConnectionBotTarget;
  oauthEnabled: boolean;
  busy: boolean;
  onToggle: (enabled: boolean) => void;
  onOAuthStart: () => void;
  onTest: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const authLabel = AUTH_MODES.find(mode => mode.id === server.authMode)?.label ?? server.authMode;
  return <>
    <ManagementGroup title="服务状态">
      <ManagementRow label="名称" value={server.name} />
      <ManagementRow label="服务地址" subtitle={server.url} />
      <ManagementRow label="鉴权方式" value={authLabel} />
      <ManagementRow label="连接状态" value={stateLabels[server.state]} subtitle={server.lastError ?? undefined} />
      <ManagementRow
        label="在此 Bot 中启用"
        subtitle={server.state === "ready" ? `开启后「${target.displayName}」可直接调用此 MCP 工具` : "完成连接或授权后即可使用"}
        value={
          <CodexSwitch
            accessibilityLabel={`在此 Bot 中启用 ${server.name}`}
            value={server.enabledForBot}
            disabled={busy}
            onValueChange={onToggle}
          />
        }
      />
    </ManagementGroup>

    {server.authMode === "oauth" ? (
      <ActionButton
        label={server.state === "ready" ? "重新授权登录" : "前往授权登录"}
        variant="primary"
        disabled={busy || !oauthEnabled}
        onPress={onOAuthStart}
      />
    ) : null}

    {server.authMode === "oauth" && !oauthEnabled ? (
      <Hint>此 Bot 节点尚未配置公网回调域名（BOT_PUBLIC_ORIGIN），暂不支持 OAuth 2.1 回调，可改用 Bearer Token 或自定义请求头。</Hint>
    ) : null}

    <ActionButton label="测试连接并刷新工具" variant={server.authMode === "oauth" ? "secondary" : "primary"} disabled={busy} onPress={onTest} />

    <ManagementGroup title={`已发现工具${server.toolCount !== null ? `（${server.toolCount}）` : ""}`}>
      {server.toolNames && server.toolNames.length > 0 ? server.toolNames.map(toolName => (
        <ManagementRow key={toolName} label={toolName} />
      )) : <ManagementRow label="尚未同步工具列表" subtitle="连接就绪或点击上方「测试连接并刷新工具」后展示" />}
    </ManagementGroup>

    <ActionButton label="编辑配置" variant="secondary" disabled={busy} onPress={onEdit} />
    <ActionButton label="删除 MCP 服务" variant="danger" disabled={busy} onPress={onDelete} />
  </>;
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
    backgroundColor: colors.bgElevated,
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

  return <>
    <ManagementGroup title="基本信息">
      <View style={{ padding: metrics.space.md, gap: metrics.space.sm }}>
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
        <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600", marginTop: metrics.space.xs })}>远程服务地址（HTTPS）</Text>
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
    </ManagementGroup>

    <ManagementGroup title="鉴权方式" hint={modeMeta.hint}>
      <View style={{ padding: metrics.space.md, gap: metrics.space.md }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ gap: metrics.space.sm }}>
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
                  <ActionButton label="移除此请求头" size="sm" variant="danger" disabled={busy}
                    onPress={() => setHeaders(prev => prev.filter((_, i) => i !== index))} />
                ) : null}
              </Card>
            ))}
            {headers.length < BOT_MCP_MAX_HEADERS ? (
              <ActionButton label="添加请求头" size="sm" variant="secondary" disabled={busy}
                onPress={() => setHeaders(prev => [...prev, { name: "", value: "" }])} />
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
    </ManagementGroup>

    {validationError ? <Hint accessibilityLiveRegion="polite">{validationError}</Hint> : null}

    <ActionButton
      label={editing ? "保存修改" : (authMode === "oauth" ? "保存 MCP 服务" : "保存并连接")}
      variant="primary"
      disabled={busy}
      onPress={handleSubmit}
    />
  </>;
}
