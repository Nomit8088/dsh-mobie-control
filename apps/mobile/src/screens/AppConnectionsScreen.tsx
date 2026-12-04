import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { Keyboard, Modal, ScrollView, Text } from "react-native";
import type { ConnectorId, OfficeCliConnector } from "@dsh-mobile/protocol";

import type { PlatformAccountClient } from "../agent/platform-account.ts";
import type { PlatformSessionRecord } from "../contracts/platform-session.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import { SearchField } from "../ui/codex/SearchField.tsx";
import { ChatBubbleIcon, CodeBracketsIcon, GlobeIcon, SearchIcon } from "../ui/codex/icons.tsx";
import { ManagementGroup, ManagementHero, ManagementPage, ManagementRow, ManagementTile } from "../ui/codex/ManagementPage.tsx";
import { ActionButton, Card, Hint, Pill, text } from "../ui/codex/Primitives.tsx";
import { SheetRow } from "../ui/codex/Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { AppConnectionManagement } from "./AppConnectionManagement.tsx";
import { BotGoogleConnectionScreen } from "./BotGoogleConnectionScreen.tsx";
import { BotOfficeCliConnectionScreen } from "./BotOfficeCliConnectionScreen.tsx";
import { connectionBotResources, sameConnectionBot, type ConnectionBotTarget } from "./app-connections-model.ts";
import { useAppConnections } from "./useAppConnections.ts";

interface CatalogApp {
  readonly title: string;
  readonly subtitle: string;
  readonly icon: typeof GlobeIcon;
  readonly authorization?: string;
  readonly connectorId?: ConnectorId;
  readonly office?: OfficeCliConnector;
}

const google = { title: "Google", subtitle: "只读访问 Gmail、Calendar 和 Drive", icon: GlobeIcon };
const feishu = { title: "飞书", subtitle: "只读日历和云文档", icon: GlobeIcon, office: "feishu" as const };
const wecom = { title: "企业微信", subtitle: "只读搜索文档", icon: ChatBubbleIcon, office: "wecom" as const };
const catalog: ReadonlyArray<{ title: string; apps: readonly CatalogApp[] }> = [
  { title: "开发", apps: [
    { title: "GitHub", subtitle: "检索选定仓库的 Issue 和 PR", icon: CodeBracketsIcon, connectorId: "github", authorization: "GitHub 账号授权" },
    { title: "Hacker News", subtitle: "检索公开帖子和评论", icon: GlobeIcon },
  ] },
  { title: "通信", apps: [
    { title: "Telegram", subtitle: "检索选定的聊天记录", icon: ChatBubbleIcon, authorization: "配对连接并选择聊天" },
    { title: "Discord", subtitle: "检索选定服务器的频道消息", icon: ChatBubbleIcon, authorization: "安装 Discord App 并选择频道" },
  ] },
  { title: "社区", apps: [
    { title: "X", subtitle: "通过自己的连接检索帖子", icon: SearchIcon, authorization: "使用自己的账号或数据服务凭据" },
    { title: "Reddit", subtitle: "检索公开帖子和讨论", icon: GlobeIcon },
  ] },
];

const botCatalog: typeof catalog = [{ title: "效率", apps: [google, feishu, wecom] }, ...catalog];
const implementedConnectors = catalog.flatMap(group => group.apps.filter(app => app.connectorId !== undefined));
const noSubscription = () => () => {};
const noRegistration = () => null;

function sessionScope(session: PlatformSessionRecord | null) {
  return session ? JSON.stringify([session.platformOrigin, session.platformId, session.accountId, session.loginSessionId,
    session.deviceId, session.deviceKeyFingerprint]) : null;
}

export interface BotConnectorRoute {
  readonly initialConnectorId?: ConnectorId | "google" | OfficeCliConnector;
}

export function BotConnectorSettingsRows({ onOpen }: { onOpen: (route: BotConnectorRoute) => void }) {
  return <>
    <SheetRow title={google.title} note={google.subtitle} onPress={() => onOpen({ initialConnectorId: "google" })} />
    <SheetRow title={feishu.title} note={feishu.subtitle} onPress={() => onOpen({ initialConnectorId: "feishu" })} />
    <SheetRow title={wecom.title} note={wecom.subtitle} onPress={() => onOpen({ initialConnectorId: "wecom" })} />
    {implementedConnectors.map(app => (
      <SheetRow key={app.connectorId} title={app.title} note={app.subtitle}
        onPress={() => onOpen({ initialConnectorId: app.connectorId })} />
    ))}
    <SheetRow title="更多连接器" onPress={() => onOpen({})} />
  </>;
}

export function AppConnectionsModal({ client, target, initialConnectorId, onClose }: BotConnectorRoute & {
  client: PlatformAccountClient;
  target?: ConnectionBotTarget;
  onClose: () => void;
}) {
  const overlay = useAppStore(state => state.deps.platformOverlay);
  const botStore = useAppStore(state => state.deps.botStore);
  const getRegistration = overlay?.getApprovedRegistration ?? noRegistration;
  const session = useSyncExternalStore(client.subscribeSession, client.getAuthorizedSession);
  const profile = useSyncExternalStore(client.subscribeAccountProfile, client.getAccountProfile);
  const registration = useSyncExternalStore(overlay?.subscribeApprovedRegistration ?? noSubscription, getRegistration);
  const scope = sessionScope(session);
  const [openedScope] = useState(scope);
  const [catalogGoogleOpen, setCatalogGoogleOpen] = useState(false);
  const [catalogOffice, setCatalogOffice] = useState<OfficeCliConnector | null>(null);
  const officeConnector = initialConnectorId === "feishu" || initialConnectorId === "wecom" ? initialConnectorId : catalogOffice;
  const isCurrent = useCallback(() => openedScope !== null && sessionScope(client.getAuthorizedSession()) === openedScope
    && registration === getRegistration(), [client, getRegistration, openedScope, registration]);
  useEffect(() => {
    if (!scope || scope !== openedScope) onClose();
  }, [onClose, openedScope, scope]);
  if (!session || scope !== openedScope) return null;
  const pageKey = JSON.stringify([registration?.registrationId, registration?.epoch, target?.nodeId, target?.botId, initialConnectorId]);
  if (target && officeConnector) {
    return <BotOfficeCliConnectionScreen key={pageKey} store={botStore ?? null} target={target} connector={officeConnector}
      isCurrent={isCurrent} onClose={initialConnectorId === officeConnector ? onClose : () => setCatalogOffice(null)} />;
  }
  if (target && (initialConnectorId === "google" || catalogGoogleOpen)) {
    return <BotGoogleConnectionScreen key={pageKey} store={botStore ?? null} target={target} isCurrent={isCurrent}
      onClose={initialConnectorId === "google" ? onClose : () => setCatalogGoogleOpen(false)} />;
  }
  return <AppConnectionsScreen key={pageKey}
    client={client} loginSessionId={session.loginSessionId} registrationId={registration?.registrationId ?? null} isCurrent={isCurrent}
    accountName={profile?.accountId === session.accountId ? profile.displayName : "当前账号"}
    target={target} initialConnectorId={initialConnectorId} onClose={onClose} onOpenGoogle={() => setCatalogGoogleOpen(true)}
    onOpenOffice={setCatalogOffice} />;
}

function AppConnectionsScreen({ client, loginSessionId, registrationId, isCurrent, accountName, target, initialConnectorId, onClose, onOpenGoogle, onOpenOffice }: BotConnectorRoute & {
  client: PlatformAccountClient;
  loginSessionId: string;
  registrationId: string | null;
  isCurrent: () => boolean;
  accountName: string;
  target?: ConnectionBotTarget;
  onClose: () => void;
  onOpenGoogle: () => void;
  onOpenOffice: (connector: OfficeCliConnector) => void;
}) {
  const view = useAppConnections({ client, loginSessionId, registrationId, isCurrent });
  const data = view.directory.state === "ready" ? view.directory.data : null;
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [connectedOpen, setConnectedOpen] = useState(false);
  const [selected, setSelected] = useState<CatalogApp | null>(() =>
    implementedConnectors.find(app => app.connectorId === initialConnectorId) ?? null);
  const [category, setCategory] = useState("全部");
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const entries = target ? botCatalog : catalog;
  const categories = ["全部", ...entries.map(group => group.title)];
  const groups = entries.filter(group => category === "全部" || group.title === category)
    .map(group => ({ ...group, apps: group.apps.filter(app =>
      `${app.title} ${app.subtitle} ${group.title}`.toLowerCase().includes(needle)) }))
    .filter(group => group.apps.length > 0);

  const goBack = () => {
    Keyboard.dismiss();
    if (selected && !initialConnectorId) setSelected(null);
    else if (connectedOpen) setConnectedOpen(false);
    else onClose();
  };

  const icon = (app: CatalogApp) => <ManagementTile><app.icon size={18} color={colors.textSecondary} /></ManagementTile>;

  const catalogOpen = !selected && !connectedOpen;
  const title = selected?.title ?? (connectedOpen ? "已连接" : target ? "连接器" : "连接应用");
  const connectionCount = data?.connections.length;
  const connectedLabel = connectionCount === undefined ? "已连接" : `已连接 ${connectionCount} 个`;
  const enabled = selected?.connectorId !== undefined && data?.enabledConnectors.includes(selected.connectorId) === true;
  const connection = data?.connections.find(item => item.connectorId === selected?.connectorId);
  const bot = target && data?.bots.find(item => sameConnectionBot(item, target));
  const attemptStatus = view.attemptId ? <ManagementGroup>
    <ManagementRow label="正在等待 GitHub 授权" subtitle="在浏览器完成后返回 Cetus 检查结果。" />
    <ManagementRow label="检查授权结果" disabled={view.busy} onPress={view.checkStatus} />
    <ManagementRow label="结束本次检查" disabled={view.busy} onPress={view.abandonCheck} />
  </ManagementGroup> : null;
  const unavailable = !registrationId ? "手机登记尚未确认。" : "当前平台版本暂不支持管理应用连接。";
  const directoryStatus = view.directory.state === "loading" ? "正在读取连接状态…"
    : view.directory.state === "unavailable" ? unavailable
    : view.directory.state === "error" ? view.directory.message : null;
  const statusHint = directoryStatus && <Hint accessibilityLiveRegion="polite">{directoryStatus}</Hint>;
  const openConnected = () => {
    Keyboard.dismiss();
    setConnectedOpen(true);
  };

  return <Modal visible animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={goBack}>
    <KeyboardViewport>
      <ManagementPage key={title} title={title} onBack={goBack} close={!target && catalogOpen} columns={false}
        trailing={!target && catalogOpen ? <Pill accessibilityLabel={connectedLabel} onPress={openConnected}>
          <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>{connectedLabel}</Text>
        </Pill> : registrationId ? <ActionButton label="刷新" size="sm" disabled={view.busy} onPress={view.refresh} /> : null}
        footer={catalogOpen ? <SearchField label="搜索应用" value={query} onChangeText={setQuery} /> : null}>
        {view.notice ? <Hint accessibilityLiveRegion="polite">{view.notice}</Hint> : null}
        {selected ? <>
          <ManagementHero title={selected.title} subtitle={selected.subtitle} leading={icon(selected)} />
          <ManagementGroup title="访问方式">
            {selected.authorization ? <ManagementRow label="授权方式" value={selected.authorization} /> : null}
            <ManagementRow label="使用范围" value={selected.authorization ? (target ? "为此 Bot 授权的资源" : "当前账号授权的资源") : "公开内容"} />
            <ManagementRow label="当前账号" value={accountName} />
            {target ? <ManagementRow label="当前 Bot" value={target.displayName} /> : null}
          </ManagementGroup>
          {selected.connectorId === "github" ? <>
            {statusHint}
            {attemptStatus}
            {connection ? <AppConnectionManagement key={connection.connectionId} connection={connection}
              target={target} bot={bot} enabled={enabled} view={view} />
              : <ActionButton label="连接 GitHub" variant="primary" onPress={view.start}
                disabled={!enabled || view.busy || view.attemptId !== null} />}
            {data && !enabled ? <Hint>此平台尚未启用 GitHub 连接器。请联系平台管理员开通后刷新。</Hint> : null}
          </> : <Hint>此连接器尚未接入。</Hint>}
        </> : connectedOpen ? <>
          <ManagementGroup>
            <ManagementRow label="当前账号" value={accountName} />
          </ManagementGroup>
          {attemptStatus}
          {statusHint || (data?.connections.length ? <ManagementGroup title="应用">
            {data.connections.map(item => {
              const app = implementedConnectors.find(entry => entry.connectorId === item.connectorId);
              return app ? <ManagementRow key={item.connectionId} label={app.title} subtitle={item.label}
                value={item.state === "connected" ? "已连接" : "需重新授权"} leading={icon(app)} onPress={() => setSelected(app)} /> : null;
            })}
          </ManagementGroup> : <Card><Hint>当前账号还没有连接应用。</Hint></Card>)}
        </> : <>
          {target ? <ManagementGroup><ManagementRow label="当前 Bot" value={target.displayName} /></ManagementGroup> : null}
          {target ? statusHint : null}
          {attemptStatus}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ gap: metrics.space.sm }}>
            {categories.map(label => (
              <Pill key={label} tone={category === label ? "active" : "idle"} accessibilityLabel={`应用分类 ${label}`}
                onPress={() => setCategory(label)}>
                <Text style={text(fonts.small, { color: category === label ? colors.text : colors.textSecondary })}>{label}</Text>
              </Pill>
            ))}
          </ScrollView>
          {groups.length ? groups.map(group => <ManagementGroup title={group.title} key={group.title}>
            {group.apps.map(app => {
              if (app === google) return <ManagementRow key={app.title} label={app.title} subtitle={app.subtitle} leading={icon(app)}
                onPress={() => { Keyboard.dismiss(); onOpenGoogle(); }} />;
              if (app.office) return <ManagementRow key={app.title} label={app.title} subtitle={app.subtitle} leading={icon(app)}
                onPress={() => { Keyboard.dismiss(); onOpenOffice(app.office!); }} />;
              const linked = data?.connections.find(item => item.connectorId === app.connectorId);
              let state: string | undefined;
              if (!app.connectorId) state = "待接入";
              else if (data && !data.enabledConnectors.includes(app.connectorId)) state = "平台未启用";
              else if (linked?.state === "reauthorize") state = "需重新授权";
              else if (linked && !target) state = "已连接";
              else if (linked && target) {
                const count = connectionBotResources(linked, target).length;
                state = count > 0 ? `已授权 ${count} 个仓库` : "未授权此 Bot";
              } else if (data) state = "可连接";
              return <ManagementRow key={app.title} label={app.title} subtitle={app.subtitle} leading={icon(app)}
                value={state} onPress={() => {
                  Keyboard.dismiss();
                  setSelected(app);
                }} />;
            })}
          </ManagementGroup>) : <Card><Hint>没有匹配的应用。</Hint></Card>}
        </>}
      </ManagementPage>
    </KeyboardViewport>
  </Modal>;
}
