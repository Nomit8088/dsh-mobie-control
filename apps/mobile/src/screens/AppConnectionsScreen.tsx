import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AppState, Keyboard, Pressable, ScrollView, Text, View } from "react-native";
import {
  type BotCliConnection,
  type BotCliConnector,
  type BotConnectorAccessRow,
  type BotContextV1,
  type BotCTeamConnection,
  type BotDshHostsDirectory,
  type BotGitLabConnection,
  type BotGoogleConnection,
  type BotGoogleService,
  type BotMailConnection,
  type BotMailProvider,
  type BotMcpServer,
  type BotObsidianConnection,
} from "@dsh-mobile/protocol";
import { formatPolicySummary, formatServiceLabel, listAllAccessRows } from "../store/bot-connector-access.ts";

import type { PlatformAccountClient } from "../agent/platform-account.ts";
import type { PlatformSessionRecord } from "../contracts/platform-session.ts";
import { platformGenerationMatches } from "../contracts/platform-transport.ts";
import { canShowBotDshHosts } from "../store/bot-dsh-view.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import type { BotAppConnector, BotStore, BotStoreSnapshot } from "../store/bot-store.ts";
import { ConnectorIcon, type ConnectorIconKind } from "../ui/codex/ConnectorIcon.tsx";
import { ChevronRightIcon, ConnectorsIcon, RefreshIcon } from "../ui/codex/icons.tsx";
import { ActionButton, Hint, text } from "../ui/codex/Primitives.tsx";
import { SearchField } from "../ui/codex/SearchField.tsx";
import { SheetRow } from "../ui/codex/Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import {
  googleFocusService,
  type BotConnectorRoute,
  type BotConnectorScreenId,
  type ConnectionBotTarget,
  type GoogleAppScreenId,
} from "./bot-connector-types.ts";
import { BotManagedSkills } from "./BotManagedSkills.tsx";
import { BotSpacesScreen } from "./BotSpacesScreen.tsx";
import { BotAppConnectionScreen } from "./BotAppConnectionScreen.tsx";
import { BOT_APP_CONNECTOR_CATALOG, isBotAppConnector, visibleBotAppConnectors } from "./bot-app-connector-catalog.ts";
import { BotCliConnectionScreen } from "./BotCliConnectionScreen.tsx";
import { BOT_DSH_HOSTS_TITLE, BotDshHostsScreen } from "./BotDshHostsScreen.tsx";
import { ComputerIcon } from "../ui/codex/ComputerIcon.tsx";
import { BotGoogleConnectionScreen } from "./BotGoogleConnectionScreen.tsx";
import { BotMailConnectionScreen } from "./BotMailConnectionScreen.tsx";
import { BotMcpConnectionScreen } from "./BotMcpConnectionScreen.tsx";
import { BotMcpPresetScreen } from "./BotMcpPresetScreen.tsx";
import { ConnectorCardRow, ConnectorHeaderPill, ConnectorInfoCard, ConnectorPage, ConnectorStatusBadge } from "./connector-ui.tsx";
import {
  MCP_PRESETS,
  findMcpPresetById,
  findMcpPresetByUrl,
  isMcpPresetScreenId,
  normalizeMcpUrl,
  type McpPresetEntry,
} from "./mcp-presets.ts";

export type { BotConnectorRoute, BotConnectorScreenId, ConnectionBotTarget } from "./bot-connector-types.ts";

type CategoryId = "all" | "connected" | "办公效率" | "开发" | "mcp";

const CATEGORIES: ReadonlyArray<{ readonly id: CategoryId; readonly label: string }> = [
  { id: "all", label: "全部" },
  { id: "connected", label: "已连接" },
  { id: "办公效率", label: "办公效率" },
  { id: "开发", label: "开发" },
  { id: "mcp", label: "自定义 MCP" },
];

type BuiltinAppEntry =
  | {
      readonly id: Exclude<GoogleAppScreenId, "google">;
      readonly kind: "google";
      readonly service: BotGoogleService;
      readonly icon: ConnectorIconKind;
      readonly title: string;
      readonly subtitle: string;
      readonly group: "办公效率";
      readonly keywords: string;
    }
  | {
      readonly id: BotCliConnector;
      readonly kind: "cli";
      readonly connector: BotCliConnector;
      readonly icon: ConnectorIconKind;
      readonly title: string;
      readonly subtitle: string;
      readonly group: "开发" | "办公效率";
      readonly keywords: string;
    }
  | {
      readonly id: "mail";
      readonly kind: "mail";
      readonly provider: BotMailProvider;
      readonly icon: ConnectorIconKind;
      readonly title: string;
      readonly subtitle: string;
      readonly group: "办公效率";
      readonly keywords: string;
    }
  | {
      readonly id: BotAppConnector;
      readonly kind: "app";
      readonly icon: BotAppConnector;
      readonly title: string;
      readonly subtitle: string;
      readonly group: "办公效率" | "开发";
      readonly keywords: string;
    };

const BUILTIN_APPS: readonly BuiltinAppEntry[] = [
  {
    id: "mail",
    kind: "mail",
    provider: "qq",
    icon: "qq-mail",
    title: "QQ 邮箱",
    subtitle: "搜索、阅读、撰写草稿与收发邮件",
    group: "办公效率",
    keywords: "qq mail foxmail 邮箱 邮件 imap smtp",
  },
  {
    id: "gmail",
    kind: "google",
    service: "gmail",
    icon: "gmail",
    title: "Gmail",
    subtitle: "搜索、阅读、撰写与发送邮件",
    group: "办公效率",
    keywords: "gmail google mail 邮件 邮箱",
  },
  {
    id: "google-drive",
    kind: "google",
    service: "drive",
    icon: "google-drive",
    title: "Google Drive",
    subtitle: "搜索、读取与创建云端文件",
    group: "办公效率",
    keywords: "google drive 云盘 云端硬盘 文档 文件",
  },
  {
    id: "google-calendar",
    kind: "google",
    service: "calendar",
    icon: "google-calendar",
    title: "Google Calendar",
    subtitle: "查看、创建与管理日程安排",
    group: "办公效率",
    keywords: "google calendar 日历 日程 会议",
  },
  {
    id: "github",
    kind: "cli",
    connector: "github",
    icon: "github",
    title: "GitHub",
    subtitle: "读写仓库、Issue、PR 与 Actions",
    group: "开发",
    keywords: "github gh git 仓库 代码 issue pr actions",
  },
  {
    id: "feishu",
    kind: "cli",
    connector: "feishu",
    icon: "feishu",
    title: "飞书",
    subtitle: "读写日历、云文档与协同数据",
    group: "办公效率",
    keywords: "feishu lark 飞书 日历 文档 协同",
  },
  {
    id: "wecom",
    kind: "cli",
    connector: "wecom",
    icon: "wecom",
    title: "企业微信",
    subtitle: "受控搜索与查看云文档",
    group: "办公效率",
    keywords: "wecom 企业微信 企微 文档 日程 协同",
  },
];

type ItemStatus = "connecting" | "connected" | "disconnected" | "reauthorize" | "needs_auth" | "error" | "unavailable";
type ReadState = { state: "loading" | "failed" | "ready"; checkedAt?: number };
type ReadKey = keyof HubData;
const STATE_LABELS: Record<ItemStatus, string> = {
  connecting: "待核实", connected: "已连接", disconnected: "未连接", reauthorize: "需要重新授权",
  needs_auth: "等待授权", error: "连接异常", unavailable: "未配置",
};

const noSubscription = () => () => {};
const noRegistration = () => null;

function sessionScope(session: PlatformSessionRecord | null) {
  return session ? JSON.stringify([session.platformOrigin, session.platformId, session.accountId, session.loginSessionId,
    session.deviceId, session.deviceKeyFingerprint]) : null;
}

/**
 * Picks an internal transport channel for account-level connector RPCs without exposing Bot topology in the UI.
 * Prefers an explicitly supplied chat Bot (to reuse its live socket), then the currently active Bot,
 * then the first ready personal or authorized Bot.
 */
function pickTransportTarget(
  snapshot: BotStoreSnapshot | null,
  preferred?: ConnectionBotTarget,
): ConnectionBotTarget | null {
  if (preferred) return preferred;
  if (!snapshot) return null;
  if (snapshot.active) {
    return { nodeId: snapshot.active.nodeId, botId: snapshot.active.botId, displayName: snapshot.active.displayName };
  }
  const readyPersonal = (snapshot.personal.directory?.bots ?? []).find(item => item.state === "ready");
  if (readyPersonal) {
    return { nodeId: readyPersonal.nodeId, botId: readyPersonal.botId, displayName: readyPersonal.displayName };
  }
  const firstDir = snapshot.bots[0];
  if (firstDir) {
    return { nodeId: firstDir.nodeId, botId: firstDir.bot.botId, displayName: firstDir.bot.displayName };
  }
  return null;
}

export function BotConnectorSettingsRows({ onOpen, dshAuthorized = false }: {
  onOpen: (route: BotConnectorRoute) => void;
  dshAuthorized?: boolean;
}) {
  return (
    <>
      <SheetRow icon={<ConnectorsIcon />} title="连接应用" note="管理账号连接和此 Bot 的应用权限" onPress={() => onOpen({})} />
      {dshAuthorized ? (
        <SheetRow icon={<ComputerIcon />} title={BOT_DSH_HOSTS_TITLE} note="管理此 Bot 的派发开关与电脑授权"
          onPress={() => onOpen({ initialConnectorId: "dsh" })} />
      ) : null}
    </>
  );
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

  const resolvedTarget = useMemo(() => pickTransportTarget(botSnapshot, target), [botSnapshot, target]);

  // Silently ensure the account's Bot node channel is open for account-level connector RPCs.
  const autoOpened = useRef<string | null>(null);
  useEffect(() => {
    if (!botStore || !resolvedTarget) return;
    const active = botStore.getSnapshot().active;
    const same = active?.nodeId === resolvedTarget.nodeId && active.botId === resolvedTarget.botId;
    const key = `${resolvedTarget.nodeId}:${resolvedTarget.botId}`;
    if (same && (active.connectionState === "connected" || active.connectionState === "connecting" || active.connectionState === "reconnecting")) {
      return;
    }
    if (autoOpened.current !== key) {
      autoOpened.current = key;
      void botStore.openBot?.(resolvedTarget.nodeId, resolvedTarget.botId);
    }
  }, [botStore, resolvedTarget]);

  const isCurrent = useCallback(() => openedScope !== null && sessionScope(client.getAuthorizedSession()) === openedScope
    && registration === getRegistration(), [client, getRegistration, openedScope, registration]);

  useEffect(() => {
    if (!scope || scope !== openedScope) onClose();
  }, [onClose, openedScope, scope]);

  const active = botSnapshot?.active;
  const context = active && resolvedTarget && active.nodeId === resolvedTarget.nodeId && active.botId === resolvedTarget.botId
    && active.connectionState === "connected" ? active.context : null;
  const dshBotAuthorized = !!context && botStore?.isCurrentDshConnection(context) === true;
  const hasBotTarget = !!target;
  const dshContext = hasBotTarget && dshBotAuthorized ? context : null;
  const activeNodeId = context?.nodeId;
  const [dshAuthorization, setDshAuthorization] = useState<{
    directory: BotDshHostsDirectory; registration: typeof registration; context: BotContextV1 | null;
  } | null>(null);
  const [dshRefresh, setDshRefresh] = useState(0);
  const [foreground, setForeground] = useState(() => AppState.currentState === "active");
  const isCurrentDsh = useCallback(() => isCurrent() && AppState.currentState === "active"
    && (!hasBotTarget || (!!dshContext && botStore?.isCurrentDshConnection(dshContext) === true)), [botStore, dshContext, hasBotTarget, isCurrent]);
  const dshUnavailable = useCallback(() => {
    setDshAuthorization(null);
    setSelectedPage(page => page === "dsh" ? null : page);
  }, []);
  const refreshDsh = useCallback(() => {
    setDshAuthorization(null);
    setDshRefresh(tick => tick + 1);
  }, []);
  useEffect(() => {
    const sub = AppState.addEventListener("change", state => {
      if (state !== "active") setDshAuthorization(null);
      setForeground(state === "active");
    });
    return () => sub.remove();
  }, []);
  useEffect(() => {
    setDshAuthorization(null);
    if (!registration || !foreground || !isCurrentDsh()) return;
    const controller = new AbortController();
    const generation = client.currentGeneration();
    void client.listBotDshHosts(registration.registrationId, controller.signal).then(result => {
      if (controller.signal.aborted || !isCurrentDsh()
        || !platformGenerationMatches(generation, client.currentGeneration())) return;
      if (result.ok && result.value.hosts.length > 0 && (!activeNodeId || result.value.nodeId === activeNodeId)) {
        setDshAuthorization({ directory: result.value, registration, context: dshContext });
      } else {
        dshUnavailable();
      }
    }, () => { if (!controller.signal.aborted && isCurrentDsh()) dshUnavailable(); });
    return () => controller.abort();
  }, [activeNodeId, client, dshContext, dshRefresh, dshUnavailable, foreground, isCurrentDsh, registration]);

  if (!session || scope !== openedScope) return null;

  const dshDirectory = dshAuthorization?.registration === registration && dshAuthorization?.context === dshContext
    ? dshAuthorization.directory : null;
  const visibleDshDirectory = canShowBotDshHosts(dshDirectory, {
    current: foreground && isCurrentDsh(), hasBotTarget, botAuthorized: dshBotAuthorized, activeNodeId,
  }) ? dshDirectory : null;
  const pageKey = JSON.stringify([registration?.registrationId, registration?.epoch, resolvedTarget?.nodeId, resolvedTarget?.botId, selectedPage]);
  const cteamAuthorized = !!context && isCurrent() && botStore?.isCurrentAppConnection("cteam", context) === true;
  const closeSubPage = () => {
    if (initialConnectorId) onClose();
    else setSelectedPage(null);
  };

  if (selectedPage === "dsh" && visibleDshDirectory && registration) {
    return <BotDshHostsScreen key={`${pageKey}:${dshContext?.leaseId ?? "account"}`} client={client}
      initialDirectory={visibleDshDirectory} registrationId={registration.registrationId}
      bot={dshContext && botStore && target ? { context: dshContext, store: botStore, name: target.displayName } : undefined}
      isCurrent={isCurrentDsh} onUnavailable={dshUnavailable} onClose={() => { refreshDsh(); closeSubPage(); }} />;
  }

  if (resolvedTarget && isBotAppConnector(selectedPage) && (selectedPage !== "cteam" || cteamAuthorized)) {
    return (
      <BotAppConnectionScreen key={`${pageKey}:${context?.leaseId ?? "offline"}`} kind={selectedPage}
        store={botStore ?? null} context={isCurrent() ? context : null} isCurrent={isCurrent} botName={target?.displayName} onClose={closeSubPage} />
    );
  }
  if (resolvedTarget && (selectedPage === "github" || selectedPage === "feishu" || selectedPage === "wecom")) {
    return (
      <BotCliConnectionScreen
        key={pageKey}
        store={botStore ?? null}
        target={resolvedTarget}
        botName={target?.displayName}
        connector={selectedPage}
        isCurrent={isCurrent}
        clipboard={clipboard}
        onClose={closeSubPage}
      />
    );
  }
  if (resolvedTarget && (selectedPage === "google" || selectedPage === "gmail" || selectedPage === "google-calendar" || selectedPage === "google-drive")) {
    return (
      <BotGoogleConnectionScreen
        key={pageKey}
        store={botStore ?? null}
        target={resolvedTarget}
        botName={target?.displayName}
        focusService={googleFocusService(selectedPage)}
        isCurrent={isCurrent}
        onClose={closeSubPage}
      />
    );
  }
  if (resolvedTarget && selectedPage === "mail") {
    return (
      <BotMailConnectionScreen
        key={pageKey}
        store={botStore ?? null}
        target={resolvedTarget}
        isCurrent={isCurrent}
        onClose={closeSubPage}
      />
    );
  }
  if (resolvedTarget && selectedPage && isMcpPresetScreenId(selectedPage)) {
    const preset = findMcpPresetById(selectedPage);
    if (preset) {
      return (
        <BotMcpPresetScreen
          key={pageKey}
          store={botStore ?? null}
          target={resolvedTarget}
          preset={preset}
          isCurrent={isCurrent}
          onClose={closeSubPage}
        />
      );
    }
  }
  if (resolvedTarget && selectedPage === "mcp") {
    return (
      <BotMcpConnectionScreen
        key={pageKey}
        store={botStore ?? null}
        target={resolvedTarget}
        isCurrent={isCurrent}
        onClose={closeSubPage}
      />
    );
  }

  return (
    <ConnectorHubScreen
      key={pageKey}
      store={botStore ?? null}
      target={resolvedTarget}
      hasBotTarget={hasBotTarget}
      dshDirectory={visibleDshDirectory}
      onRefreshDsh={refreshDsh}
      onOpenConnector={setSelectedPage}
      isCurrent={isCurrent}
      onClose={onClose}
    />
  );
}

interface HubData {
  readonly access: readonly BotConnectorAccessRow[];
  readonly cli: readonly BotCliConnection[];
  readonly google: BotGoogleConnection | null;
  readonly mail: readonly BotMailConnection[];
  readonly mcp: readonly BotMcpServer[];
  readonly gitlab: readonly BotGitLabConnection[];
  readonly cteam: BotCTeamConnection | null;
  readonly obsidian: BotObsidianConnection | null;
}

interface HubSummary extends HubData {
  readonly reads: Partial<Record<ReadKey, ReadState>>;
  readonly context: BotContextV1 | null;
}

const EMPTY_SUMMARY: HubSummary = {
  reads: {}, context: null, access: [], cli: [], google: null, mail: [], mcp: [], gitlab: [], cteam: null, obsidian: null,
};

function mcpStatus(server: BotMcpServer): ItemStatus {
  return server.state === "ready" ? "connected" : server.state;
}

function hostSummary(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`;
  } catch {
    return rawUrl;
  }
}

function ConnectorHubScreen({ store, target, hasBotTarget, dshDirectory, onRefreshDsh, onOpenConnector, isCurrent, onClose }: {
  store: BotStore | null;
  target: ConnectionBotTarget | null;
  hasBotTarget: boolean;
  dshDirectory: BotDshHostsDirectory | null;
  onRefreshDsh: () => void;
  onOpenConnector: (id: BotConnectorScreenId) => void;
  isCurrent: () => boolean;
  onClose: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<CategoryId>("all");
  const [knowledgeOpen, setKnowledgeOpen] = useState(false);
  const showToast = useAppStore(state => state.showToast);
  const knowledge = useSyncExternalStore(store?.knowledge?.subscribe ?? noSubscription, store?.knowledge?.getSnapshot ?? noRegistration);
  const [loadedSummary, setSummary] = useState(EMPTY_SUMMARY);
  const [refreshTick, setRefreshTick] = useState(0);
  const retries = useRef<Partial<Record<ReadKey, () => void>>>({});

  const getActive = useCallback(() => {
    const active = store?.getSnapshot().active ?? null;
    if (!active || !target) return null;
    return active.nodeId === target.nodeId && active.botId === target.botId ? active : null;
  }, [store, target]);
  const active = useSyncExternalStore(store?.subscribe ?? noSubscription, getActive);
  const context: BotContextV1 | null = active?.connectionState === "connected" ? active.context : null;
  const isConnecting = active?.connectionState === "connecting" || active?.connectionState === "reconnecting";
  const current = !!context && isCurrent();
  const summary = current && loadedSummary.context === context ? loadedSummary : EMPTY_SUMMARY;
  const cteamAuthorized = current && store?.isCurrentAppConnection("cteam", context) === true;

  const targetBotId = target?.botId;
  useEffect(() => {
    if (!store || !context || !isCurrent()) {
      setSummary(EMPTY_SUMMARY);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    setSummary(prev => prev.context === context ? prev : { ...EMPTY_SUMMARY, context });
    const live = () => !signal.aborted && isCurrent() && store.getSnapshot().active?.context === context;
    // One retry per backing RPC. Related entries (e.g. Gmail and Drive) share its result.
    function read<K extends ReadKey>(key: K, fetch: () => Promise<HubData[K] | undefined>) {
      let pending = false;
      const load = async () => {
        if (pending || !live()) return;
        pending = true;
        setSummary(prev => {
          const base = prev.context === context ? prev : EMPTY_SUMMARY;
          return { ...base, context, reads: { ...base.reads, [key]: { ...base.reads[key], state: "loading" } } };
        });
        try {
          const value = await fetch();
          if (value === undefined) throw new Error("连接状态回执不完整");
          if (!live()) return;
          const checkedAt = Date.now();
          setSummary(prev => ({ ...prev, [key]: value, reads: { ...prev.reads, [key]: { state: "ready", checkedAt } } }));
        } catch {
          if (live()) setSummary(prev => ({ ...prev, reads: { ...prev.reads, [key]: { ...prev.reads[key], state: "failed" } } }));
        } finally { pending = false; }
      };
      retries.current[key] = load;
      void load();
    }
    if (store.isCurrentConnectorAccess?.(context)) read("access", async () => {
      return await listAllAccessRows(
        store,
        context,
        hasBotTarget && targetBotId ? { view: "bot", botId: targetBotId } : { view: "apps" },
        signal,
      );
    });
    if (store.isCurrentCliConnection(context)) read("cli", async () => {
      const res = await store.cliConnection(context, { action: "list" }, signal);
      return res.action === "list" ? res.connections : undefined;
    });
    if (store.isCurrentGoogleConnection(context)) read("google", async () => {
      const res = await store.googleConnection(context, { action: "view" }, signal);
      return res.action === "view" ? res.connection : undefined;
    });
    if (store.isCurrentMailConnection(context)) read("mail", async () => {
      const res = await store.mailConnection(context, { action: "list" }, signal);
      return res.action === "list" ? res.connections : undefined;
    });
    if (store.isCurrentMcpConnection(context)) read("mcp", async () => {
      const res = await store.mcpConnection(context, { action: "list" }, signal);
      return res.action === "list" ? res.servers : undefined;
    });
    if (store.isCurrentAppConnection("gitlab", context)) read("gitlab", async () => {
      const res = await store.gitlabConnection(context, { action: "list" }, signal);
      return res.action === "list" ? res.connections : undefined;
    });
    if (store.isCurrentAppConnection("cteam", context)) read("cteam", async () => {
      const res = await store.cteamConnection(context, { action: "view" }, signal);
      return res.action === "view" ? res.connection : undefined;
    });
    if (store.isCurrentAppConnection("obsidian", context)) read("obsidian", async () => {
      const res = await store.obsidianConnection(context, { action: "view" }, signal);
      return res.action === "view" ? res.connection : undefined;
    });
    const unsubChanged = store.isCurrentConnectorAccess?.(context) && store.subscribeConnectorChanged
      ? store.subscribeConnectorChanged(() => { setRefreshTick(t => t + 1); })
      : null;
    return () => { controller.abort(); retries.current = {}; unsubChanged?.(); };
  }, [context, hasBotTarget, isCurrent, refreshTick, store, targetBotId]);

  const reads = Object.values(summary.reads);
  const loading = current && (loadedSummary.context !== context || reads.some(read => read.state === "loading"));
  const failed = reads.some(read => read.state === "failed");

  const mcpSupported = current && store?.isCurrentMcpConnection(context) === true;
  const mcpOAuthEnabled = mcpSupported && context?.mcpConnections?.oauthEnabled === true;

  function appStatus(app: BuiltinAppEntry): ItemStatus {
    if (!context || !current) return "connecting";
    if (app.kind === "app") {
      if (!store?.isCurrentAppConnection(app.id, context)) return "unavailable";
      const states = app.id === "gitlab" ? summary.gitlab : [summary[app.id]];
      if (states.some(item => item?.state === "connected")) return "connected";
      if (states.some(item => item?.state === "reauthorize")) return "reauthorize";
      return "disconnected";
    }
    if (app.kind === "google") {
      if (!store?.isCurrentGoogleConnection(context)) return "unavailable";
      if (store.isCurrentConnectorAccess?.(context) && summary.reads.access?.state === "ready") {
        const row = summary.access.find(item => item.target.app === "google" && item.service === app.service);
        if (row) {
          if (row.connection === "reauthorize") return "reauthorize";
          if (row.connection === "disconnected") return "disconnected";
          return row.policy.actions.length > 0 ? "connected" : "disconnected";
        }
        if (summary.access.length > 0) return "disconnected";
      }
      if (!summary.google) return "disconnected";
      if (summary.google.state !== "connected") return "reauthorize";
      return summary.google.services.includes(app.service) ? "connected" : "disconnected";
    }
    if (app.kind === "mail") {
      if (
        context.mailConnection?.providers.includes(app.provider) !== true
        || !store?.isCurrentMailConnection(context)
      ) {
        return "unavailable";
      }
      const found = summary.mail.find(item => item.provider === app.provider);
      if (!found) return "disconnected";
      return found.state === "connected" ? "connected" : "reauthorize";
    }
    if (context.cliConnectors?.[app.connector] !== true || !store?.isCurrentCliConnection(context)) {
      return "unavailable";
    }
    const found = summary.cli.find(item => item.connector === app.connector);
    if (!found) return "disconnected";
    if (found.state !== "connected") return "reauthorize";
    return "connected";
  }

  function presetStatus(preset: McpPresetEntry, matched: BotMcpServer | undefined): ItemStatus {
    if (!context || !current) return "connecting";
    if (!mcpSupported) return "unavailable";
    if (preset.authMode === "oauth" && !mcpOAuthEnabled && !matched) return "unavailable";
    return matched ? mcpStatus(matched) : "disconnected";
  }

  const mcpByNormalizedUrl = useMemo(() => {
    const map = new Map<string, BotMcpServer>();
    for (const server of summary.mcp) {
      map.set(normalizeMcpUrl(server.url), server);
    }
    return map;
  }, [summary.mcp]);

  const appEntries = visibleBotAppConnectors(cteamAuthorized).map((id): BuiltinAppEntry => ({
    id, kind: "app", icon: id, ...BOT_APP_CONNECTOR_CATALOG[id],
  }));
  const resolvedBuiltins = [...BUILTIN_APPS, ...appEntries].map(app => ({ app, status: appStatus(app), readKey: app.kind === "app" ? app.id : app.kind }));
  const unverified = !current || failed || (!loading && (resolvedBuiltins.some(({ status, readKey }) => status !== "unavailable" && !summary.reads[readKey])
    || mcpSupported && !summary.reads.mcp));
  const resolvedPresets = MCP_PRESETS.map(preset => {
    const server = mcpByNormalizedUrl.get(normalizeMcpUrl(preset.url));
    return { preset, server, status: presetStatus(preset, server) };
  });
  const customOnlyMcpServers = summary.mcp.filter(server => !findMcpPresetByUrl(server.url));

  const connectedBuiltinsCount = resolvedBuiltins.filter(item => item.status === "connected").length;
  const connectedMcpCount = summary.mcp.filter(server => server.state === "ready").length;
  const totalConnected = connectedBuiltinsCount + connectedMcpCount + Number(dshDirectory?.hosts.some(host => host.status === "enabled") === true);

  const needle = query.trim().toLowerCase();
  const matchesSearch = (haystack: string) => !needle || haystack.toLowerCase().includes(needle);
  const dshConnected = dshDirectory?.hosts.some(host => host.status === "enabled") === true;
  const showDsh = dshDirectory !== null
    && (category === "all" || category === "开发" || (category === "connected" && dshConnected))
    && matchesSearch(`${BOT_DSH_HOSTS_TITLE} 工作台 ${dshDirectory.hosts.map(host => `${host.displayName} ${host.displayAlias ?? ""}`).join(" ")}`);
  const canManageKnowledge = hasBotTarget && current && knowledge?.hub === true;
  const showKnowledge = canManageKnowledge && (category === "all" || category === "办公效率" || category === "开发")
    && matchesSearch("知识库 笔记 文件夹 空间 授权 同步 Notion Obsidian Vault Git Markdown");
  const existingVault = canManageKnowledge && summary.obsidian && (category === "all" || category === "办公效率"
    || (category === "connected" && summary.obsidian.state === "connected"))
    && matchesSearch("已有共享 Vault Obsidian Skills 账号管理");
  const advancedNotion = canManageKnowledge && matchesSearch("Notion MCP 独立授权 高级")
    ? resolvedPresets.find(({ preset, status }) => preset.key === "notion" && (category === "mcp"
      || (category === "connected" && status === "connected"))) : undefined;

  const visibleBuiltins = resolvedBuiltins.filter(({ app, status }) => {
    if (canManageKnowledge && app.id === "obsidian") return false;
    const gitlabInstances = app.id === "gitlab" ? summary.gitlab.map(item => `${item.alias ?? ""} ${item.baseUrl}`).join(" ") : "";
    if (!matchesSearch(`${app.title} ${app.subtitle} ${app.group} ${app.keywords} ${gitlabInstances}`)) return false;
    if (category === "mcp") return false;
    if (category === "connected") return status === "connected";
    if (category === "办公效率" || category === "开发") return app.group === category;
    return true;
  });

  const availableBuiltins = visibleBuiltins.filter(item => item.status !== "unavailable");
  const unavailableBuiltins = visibleBuiltins.filter(item => item.status === "unavailable");

  const visiblePresets = resolvedPresets.filter(({ preset, status }) => {
    if (canManageKnowledge && preset.key === "notion") return false;
    if (!matchesSearch(`${preset.name} ${preset.subtitle} ${preset.group} ${preset.keywords} mcp`)) return false;
    if (category === "mcp") return false;
    if (category === "connected") return status === "connected";
    if (category === "办公效率" || category === "开发") return preset.group === category;
    return true;
  });

  const visibleCustomMcpServers = customOnlyMcpServers.filter(server => {
    if (category === "办公效率" || category === "开发") return false;
    if (category === "connected" && server.state !== "ready") return false;
    return matchesSearch(`${server.name} ${server.url} mcp 自定义 远程`);
  });

  const showMcpSection =
    ((category === "all" || category === "mcp")
      && (visibleCustomMcpServers.length > 0 || matchesSearch("自定义 mcp 远程 oauth bearer headers 添加")))
    || (category === "connected" && visibleCustomMcpServers.length > 0);

  const goBack = () => {
    Keyboard.dismiss();
    onClose();
  };

  const openConnector = (id: BotConnectorScreenId) => {
    if (id === "cteam" && (!context || !isCurrent() || !store?.isCurrentAppConnection("cteam", context))) return;
    if (id === "dsh" && (!dshDirectory || !isCurrent())) return;
    Keyboard.dismiss();
    onOpenConnector(id);
  };

  function readProps(key: ReadKey, status: ItemStatus) {
    if (!current || status === "unavailable") return {};
    return { read: summary.reads[key] ?? { state: loading ? "loading" as const : "failed" as const }, onRetry: () => {
      const retry = retries.current[key];
      if (retry) retry();
      else handleRefresh();
    } };
  }

  const handleRefresh = () => {
    onRefreshDsh();
    if (context) {
      setRefreshTick(t => t + 1);
    } else if (target) {
      void store?.openBot?.(target.nodeId, target.botId);
    }
  };

  const headerBadgeLabel = !target
    ? undefined
    : !context
      ? (isConnecting ? "同步中…" : "离线")
      : unverified ? "部分待核实" : loading ? "核实中…" : `已连接 ${totalConnected} 个`;

  const categoryBar = target ? (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      style={{ flexGrow: 0 }}
      contentContainerStyle={{
        paddingHorizontal: metrics.space.lg,
        paddingTop: 2,
        paddingBottom: metrics.space.md,
        gap: metrics.space.sm,
      }}
    >
      {CATEGORIES.map(item => {
        const selected = category === item.id;
        const label = canManageKnowledge && item.id === "mcp" ? "高级 MCP" : item.label;
        return (
          <Pressable
            key={item.id}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ selected }}
            onPress={() => setCategory(item.id)}
            style={({ pressed }) => ({
              minHeight: 44,
              paddingHorizontal: 16,
              borderRadius: 999,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: selected
                ? colors.accent
                : pressed
                  ? colors.bgPill
                  : colors.bgRow,
            })}
          >
            <Text
              style={text(fonts.small, {
                color: selected ? colors.accentInk : colors.textSecondary,
                weight: selected ? "600" : "500",
              })}
            >
              {label}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  ) : null;

  const isEmpty =
    availableBuiltins.length === 0
    && visiblePresets.length === 0
    && unavailableBuiltins.length === 0
    && !showMcpSection && !showDsh && !showKnowledge && !existingVault && !advancedNotion;

  if (knowledgeOpen && canManageKnowledge && store && target) {
    return <BotSpacesScreen visible fromConnections initialTab="knowledge" canMutate store={store} botName={target.displayName}
      onToast={showToast} onClose={() => setKnowledgeOpen(false)} />;
  }

  return (
    <ConnectorPage
      title="连接应用"
      close
      onBack={goBack}
      refreshing={loading && refreshTick > 0}
      onRefresh={target || dshDirectory ? handleRefresh : undefined}
      headerExtension={categoryBar}
      trailing={
        headerBadgeLabel ? (
          <ConnectorHeaderPill
            label={headerBadgeLabel}
            active={category === "connected"}
            accessibilityLabel={context ? `${headerBadgeLabel}，点击筛选已连接应用` : headerBadgeLabel}
            onPress={
              context
                ? () => setCategory(prev => (prev === "connected" ? "all" : "connected"))
                : handleRefresh
            }
          />
        ) : null
      }
      footer={target || dshDirectory ? <SearchField label="搜索应用和 MCP" value={query} onChangeText={setQuery} /> : null}
    >
      {showKnowledge ? <ConnectorAppRow icon="obsidian" title="知识库" subtitle="管理此 Bot 的 Obsidian、Notion 和空间授权"
        status="disconnected" actionOverride="管理" onPress={() => { Keyboard.dismiss(); setKnowledgeOpen(true); }} /> : null}
      {showDsh ? (
        <ConnectorAppRow icon="dsh" title={BOT_DSH_HOSTS_TITLE} subtitle="选择允许 Bot 派发任务的电脑"
          status={dshConnected ? "connected" : "disconnected"} actionOverride="管理" onPress={() => openConnector("dsh")} />
      ) : null}
      {!target ? !dshDirectory ? (
        <ConnectorInfoCard>
          <View style={{ padding: metrics.space.lg, gap: metrics.space.sm }}>
            <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>暂未发现可用服务</Text>
            <Hint>当前账号还没有可用的远程 Bot。创建或获批 Bot 后，即可在此统一管理账号级应用连接，全部 Bot 自动共享。</Hint>
          </View>
        </ConnectorInfoCard>
      ) : !showDsh ? <Hint>没有找到匹配的应用</Hint> : null : (
        <>
          {!context ? (
            <ConnectorInfoCard>
              <View style={{ padding: metrics.space.md, flexDirection: "row", alignItems: "center", gap: metrics.space.md }}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>
                    {isConnecting ? "正在同步连接状态…" : "未能连上账号服务"}
                  </Text>
                  <Text style={text(fonts.tiny, { color: colors.textSecondary })}>
                    {isConnecting ? "正在读取当前账号的已授权应用" : "点右侧按钮重试同步"}
                  </Text>
                </View>
                {!isConnecting ? (
                  <ActionButton
                    label="重试"
                    size="sm"
                    variant="primary"
                    onPress={() => { void store?.openBot?.(target.nodeId, target.botId); }}
                  />
                ) : null}
              </View>
            </ConnectorInfoCard>
          ) : null}

          {failed ? <Hint accessibilityLiveRegion="polite">部分连接状态读取失败。可在应用行重试，或下拉刷新全部。上次核实的状态仅供参考。</Hint> : null}
          {hasBotTarget && target && current && store?.isCurrentConnectorAccess?.(context) ? (
            <>
              <Hint>{`正在查看「${target.displayName}」的可用应用（同一账号同托管节点共享；可进入具体应用单独关闭此 Bot，或在账号级调整权限）。`}</Hint>
              {summary.reads.access?.state === "ready" && summary.access.length > 0 && category === "all" && !query.trim() ? (
                <ConnectorInfoCard
                  title={`「${target.displayName}」当前有效权限`}
                  hint="按此 Bot 视角实时汇总；点按任意条目可进入对应应用调整权限或单独关闭此 Bot。"
                >
                  {summary.access.map((row, idx) => {
                    const screenId: BotConnectorScreenId = row.target.app === "google"
                      ? (row.service === "gmail" ? "gmail" : row.service === "drive" ? "google-drive" : "google-calendar")
                      : row.target.app === "qq" ? "mail"
                        : row.target.app === "mcp" ? "mcp"
                          : row.target.app;
                    const label = row.target.app === "mcp"
                      ? `MCP · ${row.instanceLabel ?? row.target.instance}`
                      : formatServiceLabel(row.service);
                    const blocked = row.blocked === true;
                    const effectiveCount = row.effectiveActions ? row.effectiveActions.length : row.policy.actions.length;
                    const badgeLabel = row.connection === "disconnected"
                      ? "未连接"
                      : row.connection === "reauthorize"
                        ? "需重授权"
                        : blocked
                          ? (row.blockedBy === "app" ? "此 Bot 已关闭整应用" : "此 Bot 已关闭")
                          : formatPolicySummary(row.policy);
                    const tone = row.connection === "connected" && !blocked && effectiveCount > 0
                      ? "connected" as const
                      : row.connection === "reauthorize" ? "warn" as const : "idle" as const;
                    return (
                      <ConnectorCardRow
                        key={`${row.target.app}:${row.target.instance}:${row.service}`}
                        divider={idx > 0}
                        label={label}
                        subtitle={row.accountLabel ?? undefined}
                        value={<ConnectorStatusBadge label={badgeLabel} tone={tone} />}
                        onPress={() => openConnector(screenId)}
                      />
                    );
                  })}
                </ConnectorInfoCard>
              ) : null}
            </>
          ) : null}
          {hasBotTarget && current && store && context.managedSkillSpaceId && category === "all" && !query.trim() ? (
            <BotManagedSkills store={store} context={context} refreshTick={refreshTick} />
          ) : null}

          {availableBuiltins.length > 0 ? (
            <View style={{ gap: 4 }}>
              <SectionHeading title={category === "connected" ? "已连接应用" : "常用应用"} />
              {availableBuiltins.map(({ app, status, readKey }) => (
                <ConnectorAppRow
                  key={app.id}
                  icon={app.icon}
                  title={app.title}
                  subtitle={app.subtitle}
                  status={status}
                  {...readProps(readKey, status)}
                  onPress={() => openConnector(app.id)}
                />
              ))}
            </View>
          ) : null}

          {visiblePresets.length > 0 ? (
            <View style={{ gap: 4 }}>
              <SectionHeading title={category === "connected" ? "已连接精选服务" : "精选服务"} />
              {visiblePresets.map(({ preset, server, status }) => (
                <ConnectorAppRow
                  key={preset.id}
                  icon={preset.icon}
                  title={preset.name}
                  subtitle={
                    server && server.state === "ready" && server.toolCount !== null
                      ? `已同步 ${server.toolCount} 个工具 · ${preset.subtitle}`
                      : preset.subtitle
                  }
                  status={status}
                  {...readProps("mcp", status)}
                  onPress={() => openConnector(preset.id)}
                />
              ))}
            </View>
          ) : null}

          {existingVault ? <View style={{ gap: 4 }}>
            <SectionHeading title="已有账号连接" />
            <ConnectorAppRow icon="obsidian" title="共享 Vault 与 Skills" subtitle="管理已有 Obsidian 仓库和导入的 Skills"
              status={summary.obsidian?.state === "connected" ? "connected" : "reauthorize"} onPress={() => openConnector("obsidian")} />
          </View> : null}

          {advancedNotion ? <View style={{ gap: 4 }}>
            <SectionHeading title="独立授权的 MCP 服务" />
            <ConnectorAppRow icon="notion" title="Notion MCP" subtitle="单独授权给账号，不受知识库根页限制"
              status={advancedNotion.status} onPress={() => openConnector(advancedNotion.preset.id)} />
          </View> : null}

          {showMcpSection ? (
            <View style={{ gap: 4 }}>
              <SectionHeading
                title="自定义 MCP"
                actionLabel={mcpSupported && category !== "connected" ? "添加" : undefined}
                onAction={mcpSupported && category !== "connected" ? () => openConnector("mcp") : undefined}
              />
              {visibleCustomMcpServers.map(server => {
                const mcpRowStatus = mcpStatus(server);
                return (
                  <ConnectorAppRow
                    key={server.serverId}
                    icon="mcp"
                    title={server.name}
                    subtitle={
                      server.toolCount !== null
                        ? `${hostSummary(server.url)} · ${server.toolCount} 个工具`
                        : hostSummary(server.url)
                    }
                    status={mcpRowStatus}
                    {...readProps("mcp", mcpRowStatus)}
                    onPress={() => openConnector("mcp")}
                  />
                );
              })}
              {category !== "connected" ? (
                <ConnectorAppRow
                  icon="mcp"
                  title="管理自定义 MCP"
                  subtitle={
                    summary.mcp.length > 0
                      ? `已配置 ${summary.mcp.length} 个远程 HTTPS MCP 服务`
                      : "添加并授权任意远程 HTTPS MCP 服务"
                  }
                  status={!current ? "connecting" : !mcpSupported ? "unavailable" : "disconnected"}
                  {...readProps("mcp", mcpSupported ? "disconnected" : "unavailable")}
                  actionOverride={!mcpSupported ? "未开启" : summary.mcp.length > 0 ? "管理" : "添加"}
                  onPress={() => openConnector("mcp")}
                />
              ) : null}
            </View>
          ) : null}

          {unavailableBuiltins.length > 0 ? (
            <View style={{ gap: 4 }}>
              <SectionHeading title="节点暂未配置" />
              {unavailableBuiltins.map(({ app, status }) => (
                <ConnectorAppRow
                  key={app.id}
                  icon={app.icon}
                  title={app.title}
                  subtitle={app.subtitle}
                  status={status}
                  onPress={() => openConnector(app.id)}
                />
              ))}
            </View>
          ) : null}

          {isEmpty ? (
            <View style={{ paddingVertical: metrics.space.xxl, alignItems: "center", gap: metrics.space.sm }}>
              <Text style={text(fonts.body, { color: colors.textSecondary, weight: "500" })}>
                {needle ? "没有找到匹配的应用" : unverified ? "连接状态待核实" : loading ? "正在核实连接状态…" : "还没有已连接的应用"}
              </Text>
              {category === "connected" ? (
                <ConnectorHeaderPill label="浏览全部应用" onPress={() => setCategory("all")} />
              ) : null}
            </View>
          ) : null}

          <Text
            style={text(fonts.tiny, {
              color: colors.textTertiary,
              textAlign: "center",
              lineHeight: Math.round(fonts.tiny * 1.5),
              paddingTop: metrics.space.xs,
            })}
          >
            {canManageKnowledge ? "知识库单独授权给此 Bot 的空间。" : ""}
            连接由当前账号在此节点上管理。各 Bot 的实际访问范围还取决于单独授权和服务配置。
          </Text>
        </>
      )}
    </ConnectorPage>
  );
}

function SectionHeading({ title, actionLabel, onAction }: {
  title: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingBottom: 6,
      }}
    >
      <Text accessibilityRole="header" style={text(fonts.title, { color: colors.text, weight: "700" })}>
        {title}
      </Text>
      {actionLabel && onAction ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={actionLabel}
          onPress={onAction}
          style={({ pressed }) => ({
              minHeight: 44,
              justifyContent: "center",
              paddingHorizontal: 12,
            paddingVertical: 5,
            borderRadius: 999,
            backgroundColor: pressed ? colors.bgPill : colors.bgRow,
          })}
        >
          <Text style={text(fonts.tiny, { color: colors.text, weight: "600" })}>{actionLabel}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function ConnectorAppRow({
  icon,
  title,
  subtitle,
  status,
  read,
  onRetry,
  actionOverride,
  onPress,
}: {
  icon: ConnectorIconKind | "dsh";
  title: string;
  subtitle: string;
  status: ItemStatus;
  read?: ReadState;
  onRetry?: () => void;
  actionOverride?: string;
  onPress: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const unavailable = status === "unavailable";
  const loading = read?.state === "loading";
  const failed = read?.state === "failed";
  const disabled = loading || status === "connecting";
  const last = (failed || loading) && read?.checkedAt ? `上次核实 ${new Date(read.checkedAt).toLocaleTimeString()}${actionOverride ? "" : " " + STATE_LABELS[status]}` : "";
  const needsAttention = status === "reauthorize" || status === "error" || status === "needs_auth";
  const detail = failed ? ["读取失败", last].filter(Boolean).join(" · ") : loading ? last || subtitle : needsAttention ? STATE_LABELS[status] : subtitle;
  const pillLabel = failed ? "重试" : loading ? "核实中" : status === "connecting" ? "待核实" : actionOverride ?? (
    status === "disconnected" ? "连接" : status === "reauthorize" ? "重新授权" : status === "needs_auth" ? "授权" : status === "error" ? "查看" : STATE_LABELS[status]
  );
  const connected = !loading && !failed && status === "connected";
  const warn = failed || !loading && needsAttention;
  const pillBg = connected ? colors.onlineSoft : warn ? colors.v2Sand : colors.bgRow;
  const pillInk = connected ? colors.online : warn ? colors.warn : unavailable || disabled ? colors.textTertiary : colors.text;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityValue={{ text: pillLabel }}
      accessibilityHint={warn || loading ? detail : undefined}
      accessibilityState={{ busy: loading, disabled }}
      disabled={disabled}
      onPress={failed ? onRetry : onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        paddingVertical: 11,
        paddingHorizontal: 8,
        marginHorizontal: -8,
        borderRadius: 16,
        gap: 14,
        backgroundColor: pressed ? colors.bgRow : "transparent",
      })}
    >
      {icon === "dsh" ? (
        <View style={{ width: 46, height: 46, borderRadius: 12, backgroundColor: colors.bgRow,
          alignItems: "center", justifyContent: "center" }}>
          <ComputerIcon size={25} color={colors.text} />
        </View>
      ) : <ConnectorIcon kind={icon} size={46} muted={unavailable} />}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text
          numberOfLines={1}
          style={text(fonts.title, { color: unavailable ? colors.textSecondary : colors.text, weight: "600" })}
        >
          {title}
        </Text>
        <Text
          numberOfLines={failed || loading ? undefined : 2}
          style={text(fonts.small, { color: warn ? colors.warn : colors.textSecondary, lineHeight: Math.round(fonts.small * 1.35) })}
        >
          {detail}
        </Text>
      </View>
      <View
        style={{
          minWidth: 64,
          minHeight: 34,
          paddingHorizontal: 10,
          maxWidth: "42%",
          borderRadius: 999,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 5,
          backgroundColor: pillBg,
        }}
      >
        {failed ? <RefreshIcon size={14} color={pillInk} /> : null}
        <Text style={text(fonts.small, { color: pillInk, weight: "600", flexShrink: 1 })}>{pillLabel}</Text>
        {connected ? <ChevronRightIcon size={12} color={pillInk} /> : null}
      </View>
    </Pressable>
  );
}
