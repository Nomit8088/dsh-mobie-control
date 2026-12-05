import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Keyboard, Modal, ScrollView, Text } from "react-native";
import {
  BOT_CAP_CLI_CONNECTORS,
  BOT_CAP_GOOGLE_CONNECTION,
  BOT_CAP_MCP_CONNECTIONS,
  type BotCliConnection,
  type BotCliConnector,
  type BotContextV1,
  type BotGoogleConnection,
  type BotMcpServer,
} from "@dsh-mobile/protocol";

import type { PlatformAccountClient } from "../agent/platform-account.ts";
import type { PlatformSessionRecord } from "../contracts/platform-session.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import type { BotStore, BotStoreSnapshot } from "../store/bot-store.ts";
import { ChatBubbleIcon, CodeBracketsIcon, ConnectorsIcon, GlobeIcon } from "../ui/codex/icons.tsx";
import { ManagementGroup, ManagementPage, ManagementRow, ManagementTile } from "../ui/codex/ManagementPage.tsx";
import { ActionButton, Card, Hint, Pill, text } from "../ui/codex/Primitives.tsx";
import { SearchField } from "../ui/codex/SearchField.tsx";
import { SheetRow } from "../ui/codex/Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import type { BotConnectorRoute, BotConnectorScreenId, ConnectionBotTarget } from "./bot-connector-types.ts";
import { BotCliConnectionScreen } from "./BotCliConnectionScreen.tsx";
import { BotGoogleConnectionScreen } from "./BotGoogleConnectionScreen.tsx";
import { BotMcpConnectionScreen } from "./BotMcpConnectionScreen.tsx";

export type { BotConnectorRoute, BotConnectorScreenId, ConnectionBotTarget } from "./bot-connector-types.ts";

interface BuiltinEntry {
  readonly id: BotCliConnector | "google";
  readonly title: string;
  readonly subtitle: string;
  readonly group: "开发" | "效率";
  readonly icon: typeof GlobeIcon;
}

const BUILTIN_CONNECTORS: readonly BuiltinEntry[] = [
  { id: "github", title: "GitHub", subtitle: "通过 gh CLI 读写仓库、Issue、PR 与 Actions", group: "开发", icon: CodeBracketsIcon },
  { id: "google", title: "Google", subtitle: "读写 Gmail、Calendar 和 Drive", group: "效率", icon: GlobeIcon },
  { id: "feishu", title: "飞书", subtitle: "读写日历、云文档与协同数据", group: "效率", icon: GlobeIcon },
  { id: "wecom", title: "企业微信", subtitle: "读写文档与企业协同数据", group: "效率", icon: ChatBubbleIcon },
];

const noSubscription = () => () => {};
const noRegistration = () => null;

function sessionScope(session: PlatformSessionRecord | null) {
  return session ? JSON.stringify([session.platformOrigin, session.platformId, session.accountId, session.loginSessionId,
    session.deviceId, session.deviceKeyFingerprint]) : null;
}

function collectAvailableBots(snapshot: BotStoreSnapshot | null): ConnectionBotTarget[] {
  if (!snapshot) return [];
  const seen = new Set<string>();
  const result: ConnectionBotTarget[] = [];
  const add = (nodeId: string, botId: string, displayName: string) => {
    const key = `${nodeId}:${botId}`;
    if (seen.has(key)) return;
    seen.add(key);
    result.push({ nodeId, botId, displayName });
  };
  if (snapshot.active) add(snapshot.active.nodeId, snapshot.active.botId, snapshot.active.displayName);
  for (const item of snapshot.personal.directory?.bots ?? []) {
    if (item.state === "ready") add(item.nodeId, item.botId, item.displayName);
  }
  for (const entry of snapshot.bots) {
    add(entry.nodeId, entry.bot.botId, entry.bot.displayName);
  }
  return result;
}

export function BotConnectorSettingsRows({ onOpen }: { onOpen: (route: BotConnectorRoute) => void }) {
  return <>
    <SheetRow title="GitHub" note="读写仓库、Issue、PR 与 Actions" onPress={() => onOpen({ initialConnectorId: "github" })} />
    <SheetRow title="Google" note="读写 Gmail、Calendar 和 Drive" onPress={() => onOpen({ initialConnectorId: "google" })} />
    <SheetRow title="飞书" note="读写日历、云文档与协同数据" onPress={() => onOpen({ initialConnectorId: "feishu" })} />
    <SheetRow title="企业微信" note="读写文档与企业协同数据" onPress={() => onOpen({ initialConnectorId: "wecom" })} />
    <SheetRow title="自定义 MCP" note="连接远程 HTTPS MCP 服务" onPress={() => onOpen({ initialConnectorId: "mcp" })} />
    <SheetRow title="全部连接器" onPress={() => onOpen({})} />
  </>;
}

export function AppConnectionsModal({ client, target, initialConnectorId, onClose }: BotConnectorRoute & {
  client: PlatformAccountClient;
  target?: ConnectionBotTarget;
  onClose: () => void;
}) {
  const overlay = useAppStore(state => state.deps.platformOverlay);
  const botStore = useAppStore(state => state.deps.botStore);
  const clipboard = useAppStore(state => state.deps.pluginClipboard);
  const getRegistration = overlay?.getApprovedRegistration ?? noRegistration;
  const session = useSyncExternalStore(client.subscribeSession, client.getAuthorizedSession);
  const registration = useSyncExternalStore(overlay?.subscribeApprovedRegistration ?? noSubscription, getRegistration);
  const botSnapshot = useSyncExternalStore(botStore?.subscribe ?? noSubscription, () => botStore?.getSnapshot() ?? null);
  const scope = sessionScope(session);
  const [openedScope] = useState(scope);
  const [selectedPage, setSelectedPage] = useState<BotConnectorScreenId | null>(initialConnectorId ?? null);
  useEffect(() => {
    setSelectedPage(initialConnectorId ?? null);
  }, [initialConnectorId]);

  const availableBots = useMemo(() => collectAvailableBots(botSnapshot), [botSnapshot]);
  const [pickedKey, setPickedKey] = useState<string | null>(() => {
    if (target) return `${target.nodeId}:${target.botId}`;
    const first = availableBots[0];
    return first ? `${first.nodeId}:${first.botId}` : null;
  });

  const resolvedTarget: ConnectionBotTarget | null = useMemo(() => {
    if (target) return target;
    if (pickedKey) {
      const found = availableBots.find(item => `${item.nodeId}:${item.botId}` === pickedKey);
      if (found) return found;
    }
    return availableBots[0] ?? null;
  }, [availableBots, pickedKey, target]);

  // When opened from Home / Account without an already-connected target, connect the selected Bot node automatically.
  const autoOpened = useRef<string | null>(null);
  useEffect(() => {
    if (!botStore || !resolvedTarget) return;
    const active = botStore.getSnapshot().active;
    const same = active?.nodeId === resolvedTarget.nodeId && active.botId === resolvedTarget.botId;
    const key = `${resolvedTarget.nodeId}:${resolvedTarget.botId}`;
    if (same && (active.connectionState === "connected" || active.connectionState === "connecting" || active.connectionState === "reconnecting")) {
      return;
    }
    if (!target && autoOpened.current !== key) {
      autoOpened.current = key;
      void botStore.openBot?.(resolvedTarget.nodeId, resolvedTarget.botId);
    }
  }, [botStore, resolvedTarget, target]);

  const isCurrent = useCallback(() => openedScope !== null && sessionScope(client.getAuthorizedSession()) === openedScope
    && registration === getRegistration(), [client, getRegistration, openedScope, registration]);

  useEffect(() => {
    if (!scope || scope !== openedScope) onClose();
  }, [onClose, openedScope, scope]);

  if (!session || scope !== openedScope) return null;

  const pageKey = JSON.stringify([registration?.registrationId, registration?.epoch, resolvedTarget?.nodeId, resolvedTarget?.botId, selectedPage]);
  const closeSubPage = () => {
    if (initialConnectorId) onClose();
    else setSelectedPage(null);
  };

  if (resolvedTarget && (selectedPage === "github" || selectedPage === "feishu" || selectedPage === "wecom")) {
    return <BotCliConnectionScreen key={pageKey} store={botStore ?? null} target={resolvedTarget} connector={selectedPage}
      isCurrent={isCurrent} clipboard={clipboard} onClose={closeSubPage} />;
  }
  if (resolvedTarget && selectedPage === "google") {
    return <BotGoogleConnectionScreen key={pageKey} store={botStore ?? null} target={resolvedTarget}
      isCurrent={isCurrent} onClose={closeSubPage} />;
  }
  if (resolvedTarget && selectedPage === "mcp") {
    return <BotMcpConnectionScreen key={pageKey} store={botStore ?? null} target={resolvedTarget}
      isCurrent={isCurrent} onClose={closeSubPage} />;
  }

  return <ConnectorHubScreen
    key={pageKey}
    store={botStore ?? null}
    target={resolvedTarget}
    fixedTarget={!!target}
    availableBots={availableBots}
    onSelectBot={bot => {
      const key = `${bot.nodeId}:${bot.botId}`;
      setPickedKey(key);
      autoOpened.current = key;
      void botStore?.openBot?.(bot.nodeId, bot.botId);
    }}
    onOpenConnector={setSelectedPage}
    isCurrent={isCurrent}
    onClose={onClose}
  />;
}

interface HubSummary {
  readonly loading: boolean;
  readonly cli: readonly BotCliConnection[];
  readonly google: BotGoogleConnection | null;
  readonly mcp: readonly BotMcpServer[];
}

function ConnectorHubScreen({ store, target, fixedTarget, availableBots, onSelectBot, onOpenConnector, isCurrent, onClose }: {
  store: BotStore | null;
  target: ConnectionBotTarget | null;
  fixedTarget: boolean;
  availableBots: readonly ConnectionBotTarget[];
  onSelectBot: (bot: ConnectionBotTarget) => void;
  onOpenConnector: (id: BotConnectorScreenId) => void;
  isCurrent: () => boolean;
  onClose: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [query, setQuery] = useState("");
  const [summary, setSummary] = useState<HubSummary>({ loading: false, cli: [], google: null, mcp: [] });
  const [refreshTick, setRefreshTick] = useState(0);

  const getActive = useCallback(() => {
    const active = store?.getSnapshot().active ?? null;
    if (!active || !target) return null;
    return active.nodeId === target.nodeId && active.botId === target.botId ? active : null;
  }, [store, target]);
  const active = useSyncExternalStore(store?.subscribe ?? noSubscription, getActive);
  const context: BotContextV1 | null = active?.connectionState === "connected" ? active.context : null;

  useEffect(() => {
    if (!store || !context) {
      setSummary({ loading: false, cli: [], google: null, mcp: [] });
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    setSummary(prev => ({ ...prev, loading: true }));
    void (async () => {
      const tasks: Array<Promise<void>> = [];
      let cli: readonly BotCliConnection[] = [];
      let google: BotGoogleConnection | null = null;
      let mcp: readonly BotMcpServer[] = [];

      if (store.isCurrentCliConnection(context)) {
        tasks.push(
          store.cliConnection(context, { action: "list" }, signal)
            .then(res => { if (res.action === "list") cli = res.connections; })
            .catch(() => {}),
        );
      }
      if (store.isCurrentGoogleConnection(context)) {
        tasks.push(
          store.googleConnection(context, { action: "view" }, signal)
            .then(res => { if (res.action === "view") google = res.connection; })
            .catch(() => {}),
        );
      }
      if (store.isCurrentMcpConnection(context)) {
        tasks.push(
          store.mcpConnection(context, { action: "list" }, signal)
            .then(res => { if (res.action === "list") mcp = res.servers; })
            .catch(() => {}),
        );
      }
      await Promise.all(tasks);
      if (!signal.aborted && isCurrent()) {
        setSummary({ loading: false, cli, google, mcp });
      }
    })();
    return () => controller.abort();
  }, [context, isCurrent, refreshTick, store]);

  const needle = query.trim().toLowerCase();
  const filteredBuiltins = BUILTIN_CONNECTORS.filter(item =>
    `${item.title} ${item.subtitle} ${item.group}`.toLowerCase().includes(needle));
  const showMcp = !needle || "自定义 mcp 远程 oauth bearer headers".includes(needle)
    || summary.mcp.some(s => `${s.name} ${s.url}`.toLowerCase().includes(needle));

  function builtinStatus(id: BotCliConnector | "google"): string | undefined {
    if (!context) return undefined;
    if (id === "google") {
      if (context.googleConnection !== true || !context.negotiatedCaps.includes(BOT_CAP_GOOGLE_CONNECTION)) return "节点未配置";
      if (!summary.google) return summary.loading ? "加载中…" : "未连接";
      if (summary.google.state !== "connected") return "需重新授权";
      return summary.google.grantedServices.length > 0 ? "已连接" : "已停用";
    }
    if (context.cliConnectors?.[id] !== true || !context.negotiatedCaps.includes(BOT_CAP_CLI_CONNECTORS)) return "节点未配置";
    const found = summary.cli.find(item => item.connector === id);
    if (!found) return summary.loading ? "加载中…" : "未连接";
    if (found.state !== "connected") return "需重新授权";
    return found.enabledForBot ? "已连接" : "已停用";
  }

  const mcpSupported = context?.mcpConnections?.enabled === true && context.negotiatedCaps.includes(BOT_CAP_MCP_CONNECTIONS);
  const mcpStatus = !context ? undefined
    : !mcpSupported ? "节点未开启"
    : summary.loading ? "加载中…"
    : summary.mcp.length > 0 ? `${summary.mcp.length} 个服务` : "可添加";

  const goBack = () => {
    Keyboard.dismiss();
    onClose();
  };

  return <Modal visible animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={goBack}>
    <KeyboardViewport>
      <ManagementPage
        title={fixedTarget ? "连接器" : "应用与 MCP 连接器"}
        onBack={goBack}
        close={!fixedTarget}
        columns={false}
        trailing={context ? <ActionButton label="刷新" size="sm" disabled={summary.loading}
          onPress={() => setRefreshTick(t => t + 1)} /> : null}
        footer={<SearchField label="搜索连接器" value={query} onChangeText={setQuery} />}
      >
        {!target ? (
          <Card>
            <Hint>当前账号还没有可用的远程 Bot。请先创建或等待平台分配 Bot 后，再在 Bot 节点上配置连接器。</Hint>
          </Card>
        ) : <>
          <ManagementGroup title="连接节点" hint="连接器凭证由所选 Bot 节点加密保存，当前账号在该节点上的所有 Bot 共享登录，连接后即用。">
            <ManagementRow
              label={target.displayName}
              value={context ? "已连接" : active?.connectionState === "connecting" || active?.connectionState === "reconnecting" ? "正在连接…" : "未连接"}
            />
          </ManagementGroup>

          {!fixedTarget && availableBots.length > 1 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ gap: metrics.space.sm }}>
              {availableBots.map(bot => {
                const selected = bot.nodeId === target.nodeId && bot.botId === target.botId;
                return (
                  <Pill
                    key={`${bot.nodeId}:${bot.botId}`}
                    tone={selected ? "active" : "idle"}
                    accessibilityLabel={`切换到 Bot ${bot.displayName}`}
                    onPress={() => onSelectBot(bot)}
                  >
                    <Text style={text(fonts.small, { color: selected ? colors.text : colors.textSecondary })}>
                      {bot.displayName}
                    </Text>
                  </Pill>
                );
              })}
            </ScrollView>
          ) : null}

          {!context ? (
            <ActionButton
              label={active?.connectionState === "connecting" || active?.connectionState === "reconnecting" ? "正在连接 Bot 节点…" : "连接此 Bot 节点"}
              variant="primary"
              disabled={active?.connectionState === "connecting" || active?.connectionState === "reconnecting"}
              onPress={() => { void store?.openBot?.(target.nodeId, target.botId); }}
            />
          ) : null}

          {filteredBuiltins.length > 0 ? (
            <ManagementGroup title="内置连接器">
              {filteredBuiltins.map(app => {
                const Icon = app.icon;
                return (
                  <ManagementRow
                    key={app.id}
                    label={app.title}
                    subtitle={app.subtitle}
                    leading={<ManagementTile><Icon size={18} color={colors.textSecondary} /></ManagementTile>}
                    value={builtinStatus(app.id)}
                    onPress={() => {
                      Keyboard.dismiss();
                      onOpenConnector(app.id);
                    }}
                  />
                );
              })}
            </ManagementGroup>
          ) : null}

          {showMcp ? (
            <ManagementGroup title="自定义远程 MCP" hint="支持任意远程 HTTPS MCP 服务（OAuth 2.1 / Bearer Token / 自定义请求头）。">
              <ManagementRow
                label="管理自定义 MCP"
                subtitle="添加、授权与管理你的远程 MCP 服务"
                leading={<ManagementTile><ConnectorsIcon size={18} color={colors.textSecondary} /></ManagementTile>}
                value={mcpStatus}
                onPress={() => {
                  Keyboard.dismiss();
                  onOpenConnector("mcp");
                }}
              />
              {summary.mcp.map(server => (
                <ManagementRow
                  key={server.serverId}
                  label={server.name}
                  subtitle={server.toolCount !== null ? `${server.toolCount} 个工具` : server.url}
                  value={server.state === "ready" ? (server.enabledForBot ? "已启用" : "已停用")
                    : server.state === "needs_auth" ? "待授权"
                    : server.state === "reauthorize" ? "需重新授权" : "异常"}
                  onPress={() => {
                    Keyboard.dismiss();
                    onOpenConnector("mcp");
                  }}
                />
              ))}
            </ManagementGroup>
          ) : null}

          {filteredBuiltins.length === 0 && !showMcp ? (
            <Card><Hint>没有匹配的连接器。</Hint></Card>
          ) : null}
        </>}
      </ManagementPage>
    </KeyboardViewport>
  </Modal>;
}
