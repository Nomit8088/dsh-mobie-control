import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Linking, Text, View } from "react-native";
import {
  BotError,
  isBotMcpAuthorizationUrl,
  type BotConnectorTarget,
  type BotContextV1,
  type BotMcpAttemptState,
  type BotMcpConnectionRequest,
  type BotMcpServer,
} from "@dsh-mobile/protocol";
import { applyConfirmedPreview, ConnectorOpStorageError, deletePendingConnectorOp, resolveSlotRevision } from "../store/bot-connector-access.ts";
import type { BotStore } from "../store/bot-store.ts";
import { ActionButton, Hint, Pill, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { usePlatformAction } from "../ui/codex/usePlatformAction.ts";
import type { ConnectionBotTarget } from "./bot-connector-types.ts";
import {
  ConnectorAccessManager,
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
import { normalizeMcpUrl, type McpPresetEntry } from "./mcp-presets.ts";

const attemptNotices: Record<BotMcpAttemptState, string> = {
  pending: "尚未完成授权。请在浏览器确认后返回检查。",
  connected: "授权已完成，已自动同步可用工具并对全部 Bot 生效。",
  failed: "授权未完成，请重试。",
  expired: "授权请求已过期，请重新发起连接。",
  cancelled: "已取消本次授权。",
};

type ListView =
  | { state: "loading" }
  | { state: "ready"; server: BotMcpServer | null }
  | { state: "error"; message: string };

type OAuthAttempt = { id: string; serverId: string; scope: string; changeOperationId?: string };

function presetError(error: unknown, fallback: string): string {
  if (error instanceof ConnectorOpStorageError) return error.message;
  if (error instanceof BotError) {
    if (error.code === "protocol/unknown-method" || error.code === "capability/unavailable") {
      return "当前服务节点尚未开启远程 MCP，或当前账号未开启连接器权限。";
    }
    if (error.code === "mcp/connection-conflict") return "连接配置已更新，请刷新后重试。";
    if (error.code === "mcp/oauth-unsupported") return "该服务暂不支持自动 OAuth 发现，请在「管理自定义 MCP」中手动配置。";
    if (error.code === "mcp/limit-exceeded") return "已达到账号最多 16 个远程 MCP 服务的数量上限，请先清理不用的服务。";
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

export function BotMcpPresetScreen({ store, target, preset, isCurrent, onClose }: {
  store: BotStore | null;
  target: ConnectionBotTarget;
  preset: McpPresetEntry;
  isCurrent: () => boolean;
  onClose: () => void;
}) {
  const { context, scope } = useConnectorTarget(store, target);
  const mcpCaps = context?.mcpConnections;

  if (store && context && scope && mcpCaps && isCurrent() && store.isCurrentMcpConnection(context)) {
    return (
      <ConnectedPresetScreen
        key={`${scope}:${preset.id}`}
        store={store}
        context={context}
        scope={scope}
        oauthEnabled={mcpCaps.oauthEnabled}
        preset={preset}
        isCurrent={isCurrent}
        onClose={onClose}
      />
    );
  }

  return (
    <ConnectorPage title={preset.name} onBack={onClose}>
      <ConnectorDetailHero
        icon={preset.icon}
        title={preset.name}
        subtitle={preset.subtitle}
        statusLabel={context ? "节点未开启 MCP" : "等待同步"}
        statusTone={context ? "muted" : "idle"}
      />
      <ConnectorInfoCard>
        <View style={{ padding: metrics.space.lg }}>
          <Hint>
            {context
              ? "当前服务节点尚未开启自定义远程 MCP，或当前账号未开启连接器权限。"
              : "正在同步账号服务，连上后即可一键连接。"}
          </Hint>
        </View>
      </ConnectorInfoCard>
    </ConnectorPage>
  );
}

function ConnectedPresetScreen({ store, context, scope, oauthEnabled, preset, isCurrent, onClose }: {
  store: BotStore;
  context: BotContextV1;
  scope: string;
  oauthEnabled: boolean;
  preset: McpPresetEntry;
  isCurrent: () => boolean;
  onClose: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [view, setView] = useState<ListView>({ state: "loading" });
  const [attempt, setAttempt] = useState<OAuthAttempt | null>(null);
  const [localNotice, setLocalNotice] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [pendingAction, setPendingAction] = useState<
    | { kind: "oauth"; server: BotMcpServer; preview: ConnectorPreviewBundle }
    | { kind: "enable_read"; server: BotMcpServer; preview: ConnectorPreviewBundle }
    | { kind: "disconnect"; server: BotMcpServer; preview: ConnectorPreviewBundle }
    | null
  >(null);
  const { busy, notice: actionNotice, run } = usePlatformAction(context);
  const presetNormalized = normalizeMcpUrl(preset.url);
  const checkingRef = useRef(false);

  const stillCurrent = useCallback(
    () => isCurrent() && store.isCurrentMcpConnection(context),
    [context, isCurrent, store],
  );
  const callMcp = useCallback(
    (request: BotMcpConnectionRequest, signal?: AbortSignal) => store.mcpConnection(context, request, signal),
    [context, store],
  );

  const loadPresetServer = useCallback(async (signal?: AbortSignal): Promise<BotMcpServer | null> => {
    const res = await callMcp({ action: "list" }, signal);
    if (res.action !== "list") throw new Error("未收到 MCP 列表");
    return res.servers.find(item => normalizeMcpUrl(item.url) === presetNormalized) ?? null;
  }, [callMcp, presetNormalized]);

  useEffect(() => {
    const controller = new AbortController();
    setView({ state: "loading" });
    void loadPresetServer(controller.signal).then(found => {
      if (controller.signal.aborted || !stillCurrent()) return;
      setView({ state: "ready", server: found });
    }, err => {
      if (controller.signal.aborted || !stillCurrent()) return;
      setView({ state: "error", message: presetError(err, `无法读取 ${preset.name} 连接状态。`) });
    });
    return () => controller.abort();
  }, [loadPresetServer, preset.name, refreshTick, stillCurrent]);

  const checkOAuthAttempt = useCallback(async (currentAttempt: OAuthAttempt) => {
    if (checkingRef.current) return;
    checkingRef.current = true;
    try {
      const res = await callMcp({ action: "oauth_status", attemptId: currentAttempt.id });
      if (!stillCurrent() || res.action !== "oauth_status") return;
      if (res.state !== "pending") {
        if (currentAttempt.changeOperationId) {
          await deletePendingConnectorOp(
            store.getConnectorOpStorage?.(),
            context.accountId,
            context.nodeId,
            { app: "mcp", instance: currentAttempt.serverId },
            currentAttempt.changeOperationId,
          );
        }
        setAttempt(null);
        setLocalNotice(attemptNotices[res.state]);
        setRefreshTick(t => t + 1);
      }
    } catch {
      // Keep polling until user cancels or expires.
    } finally {
      checkingRef.current = false;
    }
  }, [callMcp, stillCurrent]);

  useEffect(() => {
    if (!attempt || attempt.scope !== scope) return;
    const sub = AppState.addEventListener("change", nextState => {
      if (nextState === "active") void checkOAuthAttempt(attempt);
    });
    const timer = setInterval(() => {
      void checkOAuthAttempt(attempt);
    }, 2500);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, [attempt, checkOAuthAttempt, scope]);

  const server = view.state === "ready" ? view.server : null;
  const displayNotice = localNotice || actionNotice || null;

  const handleConnect = () => {
    setLocalNotice(null);
    run(async signal => {
      try {
        if (preset.authMode === "none") {
          let targetServer = server;
          if (!targetServer) {
            const res = await callMcp({
              action: "create",
              name: preset.name,
              url: preset.url,
              authMode: "none",
            }, signal);
            if (!stillCurrent() || res.action !== "create") return;
            targetServer = res.server;
            setView({ state: "ready", server: targetServer });
          }
          // P1-03: registration alone must NOT grant Bot access — always preview & confirm `read` policy!
          const target: BotConnectorTarget = { app: "mcp", instance: targetServer.serverId };
          const expectedRevision = await resolveSlotRevision(store, context, target, signal);
          const prev = await store.connectorAccess(context, {
            schemaVersion: 1,
            action: "preview",
            target,
            expectedRevision,
            change: { kind: "service", policy: { service: "mcp", actions: ["read"], resource: { kind: "account" }, groupRead: false, scheduleRead: false } },
          }, signal);
          if (!stillCurrent() || prev.action !== "preview") return;
          setPendingAction({
            kind: "enable_read",
            server: targetServer,
            preview: { response: prev, label: `开启 ${preset.name} 只读权限` },
          });
          return `已登记 ${preset.name}，请核对下方权限预览并确认后才会对 Bot 生效。`;
        }
        if (!oauthEnabled) {
          return "当前 Bot 节点尚未配置公网 HTTPS 回调域名，无法发起 OAuth 登录。";
        }
        let targetServer = server;
        if (!targetServer) {
          const created = await callMcp({
            action: "create",
            name: preset.name,
            url: preset.url,
            authMode: "oauth",
          }, signal);
          if (!stillCurrent() || created.action !== "create") return;
          targetServer = created.server;
          setView({ state: "ready", server: targetServer });
        }
        const target: BotConnectorTarget = { app: "mcp", instance: targetServer.serverId };
        const expectedRevision = await resolveSlotRevision(store, context, target, signal);
        const prev = await store.connectorAccess(context, {
          schemaVersion: 1,
          action: "preview",
          target,
          expectedRevision,
          change: { kind: "service", policy: { service: "mcp", actions: ["read"], resource: { kind: "account" }, groupRead: false, scheduleRead: false } },
        }, signal);
        if (!stillCurrent() || prev.action !== "preview") return;
        setPendingAction({
          kind: "oauth",
          server: targetServer,
          preview: { response: prev, label: `授权 ${preset.name}（默认只读）` },
        });
      } catch (err) {
        return presetError(err, `连接 ${preset.name} 失败，请稍后重试。`);
      }
    });
  };

  const startPresetOAuthWithOperation = (targetServer: BotMcpServer, operationId: string) => {
    setLocalNotice(null);
    run(async signal => {
      try {
        const startRes = await callMcp({
          action: "oauth_start",
          serverId: targetServer.serverId,
          revision: targetServer.revision,
          changeOperationId: operationId,
        }, signal);
        if (!stillCurrent() || startRes.action !== "oauth_start") return;
        if (!isBotMcpAuthorizationUrl(startRes.authorizationUrl)) {
          return "服务端返回的授权地址无效。";
        }
        setAttempt({ id: startRes.attemptId, serverId: targetServer.serverId, scope, changeOperationId: operationId });
        await Linking.openURL(startRes.authorizationUrl);
        return `请在浏览器中完成 ${preset.name} 账号授权，完成后返回此页面将自动同步工具。`;
      } catch (err) {
        return presetError(err, `发起 ${preset.name} 授权失败，请稍后重试。`);
      }
    });
  };

  const confirmPendingAction = () => {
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
        if (!stillCurrent()) return;
        setPendingAction(null);
        if (applied.state !== "applied" && !(action.kind === "oauth" && applied.state === "needs_auth")) {
          setRefreshTick(t => t + 1);
          return applied.state === "pending" || applied.state === "unknown"
            ? "请核实原操作结果，暂时不要重新提交。"
            : "权限变更未生效，请检查服务连接后重新预览。";
        }
        if (action.kind === "disconnect") {
          setAttempt(null);
          setView({ state: "ready", server: null });
          return `已断开 ${preset.name} 连接。`;
        }
        if (action.kind === "enable_read" || applied.state === "applied") {
          setRefreshTick(t => t + 1);
          return `${preset.name} 只读权限已生效，未单独关闭的 Bot 均可使用。`;
        }
        const startRes = await callMcp({
          action: "oauth_start",
          serverId: action.server.serverId,
          revision: action.server.revision,
          changeOperationId: operationId,
        }, signal);
        if (!stillCurrent() || startRes.action !== "oauth_start") return;
        if (!isBotMcpAuthorizationUrl(startRes.authorizationUrl)) {
          return "服务端返回的授权地址无效。";
        }
        setAttempt({ id: startRes.attemptId, serverId: action.server.serverId, scope, changeOperationId: operationId });
        await Linking.openURL(startRes.authorizationUrl);
        return `请在浏览器中完成 ${preset.name} 账号授权，完成后返回此页面将自动同步工具。`;
      } catch (err) {
        setPendingAction(null);
        setRefreshTick(t => t + 1);
        return presetError(err, `${action.preview.label} 失败，如遇网络中断可点核实原操作。`);
      }
    });
  };

  const handleTest = () => {
    if (!server) return;
    setLocalNotice(null);
    run(async signal => {
      try {
        const res = await callMcp({ action: "test", serverId: server.serverId }, signal);
        if (!stillCurrent() || res.action !== "test") return;
        setView({ state: "ready", server: res.server });
        return res.server.state === "ready"
          ? `连接正常${res.server.toolCount !== null ? `，已发现 ${res.server.toolCount} 个可用工具` : ""}。`
          : res.server.lastError || "连接测试未通过，请重新授权或稍后重试。";
      } catch (err) {
        return presetError(err, `测试 ${preset.name} 连接失败。`);
      }
    });
  };

  const handleCancelOAuth = () => {
    if (!attempt) return;
    const current = attempt;
    setLocalNotice(null);
    run(async signal => {
      try {
        await callMcp({ action: "oauth_cancel", attemptId: current.id }, signal);
        if (!stillCurrent()) return;
        if (current.changeOperationId) {
          await deletePendingConnectorOp(
            store.getConnectorOpStorage?.(),
            context.accountId,
            context.nodeId,
            { app: "mcp", instance: current.serverId },
            current.changeOperationId,
          );
        }
        setAttempt(null);
        setRefreshTick(t => t + 1);
        return "已取消本次授权。";
      } catch (err) {
        return presetError(err, "取消授权失败。");
      }
    });
  };

  const handleDisconnect = () => {
    if (!server) return;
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
        if (!stillCurrent() || prev.action !== "preview") return;
        setPendingAction({
          kind: "disconnect",
          server,
          preview: { response: prev, label: `断开 ${preset.name}`, dangerous: true },
        });
      } catch (err) {
        return presetError(err, `无法生成断开 ${preset.name} 的预览，请刷新重试。`);
      }
    });
  };

  const heroStatusLabel = view.state === "loading"
    ? "读取中…"
    : view.state === "error"
      ? "读取失败"
      : attempt
        ? "等待浏览器完成授权…"
        : !server
          ? (preset.authMode === "none" ? "免登录 · 一键即用" : "未连接")
          : server.state === "ready"
            ? (server.enabledForBot ? "已连接 · 当前 Bot 可用" : "已连接 · 当前 Bot 未开启")
            : server.state === "needs_auth"
              ? (preset.authMode === "none" ? "已登记 · 待开启权限" : "待授权登录")
              : server.state === "error" ? "连接异常" : "需重新授权";

  const heroStatusTone: ConnectorBadgeTone = view.state === "error"
    ? "warn"
    : server?.state === "ready"
      ? "connected"
      : server && (server.state === "reauthorize" || server.state === "error")
        ? "warn"
        : "idle";

  const toolNames = server?.toolNames ?? [];
  const needsAuthAction = !server || (preset.authMode === "oauth" && server.state !== "ready");

  return (
    <ConnectorPage
      title={preset.name}
      onBack={onClose}
      refreshing={view.state === "loading"}
      onRefresh={() => { setLocalNotice(null); setRefreshTick(t => t + 1); }}
    >
      <ConnectorDetailHero
        icon={preset.icon}
        title={preset.name}
        subtitle={preset.subtitle}
        statusLabel={heroStatusLabel}
        statusTone={heroStatusTone}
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
            <ActionButton label="重新读取" variant="primary" onPress={() => setRefreshTick(t => t + 1)} />
          </View>
        </ConnectorInfoCard>
      ) : null}

      <ConnectorInfoCard>
        <ConnectorCardRow label="服务地址" value={hostSummary(preset.url)} />
        <ConnectorCardRow
          label="鉴权方式"
          divider
          value={preset.authMode === "oauth" ? "OAuth 2.1（官方登录）" : "公开免登录"}
        />
        {server ? (
          <ConnectorCardRow
            label="服务状态"
            divider
            subtitle={server.toolCount !== null ? `已同步 ${server.toolCount} 个可用工具` : "尚未同步工具"}
            value={
              <ConnectorStatusBadge
                label={server.state === "ready" ? "已就绪" : server.state === "needs_auth" ? "待授权" : server.state === "error" ? "连接异常" : "需重连"}
                tone={server.state === "ready" ? "connected" : server.state === "needs_auth" ? "idle" : "warn"}
              />
            }
          />
        ) : null}
        <ConnectorCardRow label="共享范围" divider value="当前账号全部 Bot" />
      </ConnectorInfoCard>

      {server?.lastError ? (
        <ConnectorInfoCard>
          <View style={{ padding: metrics.space.md }}>
            <Text style={text(fonts.small, { color: colors.danger })}>最近异常：{server.lastError}</Text>
          </View>
        </ConnectorInfoCard>
      ) : null}

      {toolNames.length > 0 ? (
        <ConnectorInfoCard>
          <View style={{ padding: metrics.space.lg, gap: metrics.space.sm }}>
            <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>已同步工具</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.xs }}>
              {toolNames.slice(0, 12).map(name => (
                <Pill key={name}>{name}</Pill>
              ))}
              {toolNames.length > 12 ? (
                <Pill>{`+${toolNames.length - 12}`}</Pill>
              ) : null}
            </View>
          </View>
        </ConnectorInfoCard>
      ) : null}

      {pendingAction ? (
        <ConnectorPreviewCard
          preview={pendingAction.preview}
          busy={busy}
          confirmLabel={
            pendingAction.kind === "disconnect"
              ? `确认断开 ${preset.name}`
              : pendingAction.kind === "enable_read"
                ? "确认变更"
                : "确认并前往授权"
          }
          onConfirm={confirmPendingAction}
          onCancel={() => setPendingAction(null)}
        />
      ) : null}

      {!pendingAction && view.state === "ready" && server ? (
        <ConnectorAccessManager
          store={store}
          context={context}
          target={{ app: "mcp", instance: server.serverId }}
          currentBotId={context.botId}
          disabled={busy || !!attempt}
          refreshTick={refreshTick}
          onNeedsAuth={opId => startPresetOAuthWithOperation(server, opId)}
          onApplied={() => setRefreshTick(t => t + 1)}
          onNotice={msg => setLocalNotice(msg)}
        />
      ) : null}

      {!pendingAction && view.state === "ready" ? (
        <View style={{ gap: metrics.space.sm }}>
          {attempt ? (
            <>
              <ActionButton
                label="检查授权结果"
                variant="primary"
                disabled={busy}
                onPress={() => { void checkOAuthAttempt(attempt); }}
              />
              <ActionButton
                label="取消授权"
                disabled={busy}
                onPress={handleCancelOAuth}
              />
            </>
          ) : null}

          {!attempt && needsAuthAction ? (
            <ActionButton
              label={
                busy
                  ? "正在连接…"
                  : preset.authMode === "none"
                    ? `一键连接 ${preset.name}`
                    : server
                      ? `前往授权 ${preset.name}`
                      : `连接 ${preset.name}`
              }
              variant="primary"
              disabled={busy || (preset.authMode === "oauth" && !oauthEnabled)}
              onPress={handleConnect}
            />
          ) : null}

          {!attempt && server ? (
            <>
              {preset.authMode === "none" && !server.enabledForBot ? (
                <ActionButton
                  label="开启只读权限"
                  variant="primary"
                  disabled={busy}
                  onPress={handleConnect}
                />
              ) : null}
              <ActionButton
                label={busy ? "正在测试…" : "测试并刷新工具"}
                variant={server.state === "ready" ? "primary" : "secondary"}
                disabled={busy || server.state === "needs_auth"}
                onPress={handleTest}
              />
              {preset.authMode === "oauth" && server.state === "ready" && oauthEnabled ? (
                <ActionButton
                  label="重新授权登录"
                  disabled={busy}
                  onPress={handleConnect}
                />
              ) : null}
              <ActionButton
                label={`断开 ${preset.name}`}
                variant="danger"
                disabled={busy}
                onPress={handleDisconnect}
              />
            </>
          ) : null}
        </View>
      ) : null}

      <ConnectorInfoCard>
        <View style={{ padding: metrics.space.lg, gap: metrics.space.xs }}>
          <Hint>{preset.detailHint}</Hint>
          {preset.authMode === "oauth" && !oauthEnabled ? (
            <Hint>当前 Bot 节点尚未配置公网 HTTPS 回调地址，暂无法发起 OAuth 2.1 登录。</Hint>
          ) : null}
        </View>
      </ConnectorInfoCard>
    </ConnectorPage>
  );
}
