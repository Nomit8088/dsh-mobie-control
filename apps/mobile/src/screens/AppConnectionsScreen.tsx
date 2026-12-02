import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { Keyboard, Modal, ScrollView, Text } from "react-native";
import type { ConnectorId } from "@dsh-mobile/protocol";

import type { PlatformAccountClient } from "../agent/platform-account.ts";
import type { PlatformSessionRecord } from "../contracts/platform-session.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import { SearchField } from "../ui/codex/SearchField.tsx";
import { ChatBubbleIcon, ClockIcon, CodeBracketsIcon, FileIcon, GlobeIcon, MailIcon, SearchIcon } from "../ui/codex/icons.tsx";
import { ManagementGroup, ManagementHero, ManagementPage, ManagementRow, ManagementTile } from "../ui/codex/ManagementPage.tsx";
import { ActionButton, Card, Hint, Pill, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { AppConnectionManagement } from "./AppConnectionManagement.tsx";
import type { ConnectionBotTarget } from "./app-connections-model.ts";
import { useAppConnections } from "./useAppConnections.ts";

interface CatalogApp {
  readonly title: string;
  readonly subtitle: string;
  readonly icon: typeof GlobeIcon;
  readonly authorization?: string;
  readonly connectorId?: ConnectorId;
}

const catalog: ReadonlyArray<{ title: string; apps: readonly CatalogApp[] }> = [
  { title: "效率", apps: [
    { title: "Gmail", subtitle: "搜索和读取邮件", icon: MailIcon, authorization: "Google 账号授权" },
    { title: "Google Drive", subtitle: "读取你选定的文件", icon: FileIcon, authorization: "Google 账号授权并选取文件" },
    { title: "Google Calendar", subtitle: "查询选定日历中的日程", icon: ClockIcon, authorization: "Google 账号授权并选择日历" },
  ] },
  { title: "开发", apps: [
    { title: "GitHub", subtitle: "检索选定仓库的 Issue 和 PR", icon: CodeBracketsIcon, connectorId: "github", authorization: "安装 GitHub App 并选择仓库" },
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

const categories = ["全部", ...catalog.map(group => group.title)];
const github = catalog.flatMap(group => group.apps).find(app => app.connectorId === "github")!;
const noSubscription = () => () => {};

function sessionScope(session: PlatformSessionRecord | null) {
  return session ? JSON.stringify([session.platformOrigin, session.platformId, session.accountId, session.loginSessionId,
    session.deviceId, session.deviceKeyFingerprint]) : null;
}

export function AppConnectionsModal({ client, target, onClose }: {
  client: PlatformAccountClient;
  target?: ConnectionBotTarget;
  onClose: () => void;
}) {
  const overlay = useAppStore(state => state.deps.platformOverlay);
  const getRegistrationScope = useCallback(() => {
    const registration = overlay?.getApprovedRegistration();
    return registration ? `${registration.registrationId}:${registration.epoch}` : null;
  }, [overlay]);
  const session = useSyncExternalStore(client.subscribeSession, client.getAuthorizedSession);
  const profile = useSyncExternalStore(client.subscribeAccountProfile, client.getAccountProfile);
  const registrationScope = useSyncExternalStore(overlay?.subscribe ?? noSubscription, getRegistrationScope);
  const scope = sessionScope(session);
  const [openedScope] = useState(scope);
  const isCurrent = useCallback(() => openedScope !== null && sessionScope(client.getAuthorizedSession()) === openedScope
    && registrationScope === getRegistrationScope(), [client, getRegistrationScope, openedScope, registrationScope]);
  useEffect(() => {
    if (!scope || scope !== openedScope) onClose();
  }, [onClose, openedScope, scope]);
  if (!session || scope !== openedScope) return null;
  return <AppConnectionsScreen key={registrationScope ?? "pending-registration"} client={client} loginSessionId={session.loginSessionId}
    registrationId={overlay?.getApprovedRegistration()?.registrationId ?? null} isCurrent={isCurrent}
    accountName={profile?.accountId === session.accountId ? profile.displayName : "当前账号"} target={target} onClose={onClose} />;
}

function AppConnectionsScreen({ client, loginSessionId, registrationId, isCurrent, accountName, target, onClose }: {
  client: PlatformAccountClient;
  loginSessionId: string;
  registrationId: string | null;
  isCurrent: () => boolean;
  accountName: string;
  target?: ConnectionBotTarget;
  onClose: () => void;
}) {
  const view = useAppConnections({ client, loginSessionId, registrationId, isCurrent });
  const data = view.directory.state === "ready" ? view.directory.data : null;
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [connectedOpen, setConnectedOpen] = useState(false);
  const [selected, setSelected] = useState<CatalogApp | null>(null);
  const [category, setCategory] = useState("全部");
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const groups = catalog.filter(group => category === "全部" || group.title === category)
    .map(group => ({ ...group, apps: group.apps.filter(app =>
      `${app.title} ${app.subtitle} ${group.title}`.toLowerCase().includes(needle)) }))
    .filter(group => group.apps.length > 0);

  const goBack = () => {
    Keyboard.dismiss();
    if (selected) setSelected(null);
    else if (connectedOpen) setConnectedOpen(false);
    else onClose();
  };

  const icon = (app: CatalogApp) => <ManagementTile><app.icon size={18} color={colors.textSecondary} /></ManagementTile>;

  const catalogOpen = !selected && !connectedOpen;
  const title = selected?.title ?? (connectedOpen ? "已连接" : "连接应用");
  const connectionCount = data?.connections.length;
  const connectedLabel = connectionCount === undefined ? "已连接" : `已连接 ${connectionCount} 个`;
  const githubEnabled = data?.enabledConnectors.includes("github") === true;
  const connection = data?.connections.find(item => item.connectorId === selected?.connectorId);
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
      <ManagementPage key={title} title={title} onBack={goBack} close={catalogOpen} columns={false}
        trailing={catalogOpen ? <Pill accessibilityLabel={connectedLabel} onPress={openConnected}>
          <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>{connectedLabel}</Text>
        </Pill> : registrationId ? <ActionButton label="刷新" size="sm" disabled={view.busy} onPress={view.refresh} /> : null}
        footer={catalogOpen ? <SearchField label="搜索应用" value={query} onChangeText={setQuery} /> : null}>
        {view.notice ? <Hint accessibilityLiveRegion="polite">{view.notice}</Hint> : null}
        {selected ? <>
          <ManagementHero title={selected.title} subtitle={selected.subtitle} leading={icon(selected)} />
          <ManagementGroup title="访问方式">
            {selected.authorization ? <ManagementRow label="授权方式" value={selected.authorization} /> : null}
            <ManagementRow label="使用范围" value={selected.authorization ? "当前账号授权的资源" : "公开内容"} />
            <ManagementRow label="当前账号" value={accountName} />
            {target ? <ManagementRow label="当前 Bot" value={target.displayName} /> : null}
          </ManagementGroup>
          {selected.connectorId ? <>
            {statusHint}
            {attemptStatus}
            {connection && data ? <AppConnectionManagement key={connection.connectionId} connection={connection}
              bots={data.bots} target={target} enabled={githubEnabled} view={view} />
              : <ActionButton label="连接 GitHub" variant="primary" onPress={view.start}
                disabled={!githubEnabled || view.busy || view.attemptId !== null} />}
            {data && !githubEnabled ? <Hint>当前平台尚未开放 GitHub 授权。</Hint> : null}
          </> : <Hint>{selected.authorization ? "应用授权服务尚未开放。" : "此来源可使用公开查询接口，查询能力待接入。"}</Hint>}
        </> : connectedOpen ? <>
          <ManagementGroup>
            <ManagementRow label="当前账号" value={accountName} />
            {target ? <ManagementRow label="当前 Bot" value={target.displayName} /> : null}
          </ManagementGroup>
          {attemptStatus}
          {statusHint || (data?.connections.length ? <ManagementGroup title="应用">
            {data.connections.map(item => <ManagementRow key={item.connectionId} label="GitHub" subtitle={item.label}
              value={item.state === "connected" ? "已连接" : "需重新授权"} leading={icon(github)} onPress={() => setSelected(github)} />)}
          </ManagementGroup> : <Card><Hint>当前账号还没有连接应用。</Hint></Card>)}
        </> : <>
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
              const linked = data?.connections.find(item => item.connectorId === app.connectorId);
              const state = linked ? (linked.state === "connected" ? "已连接" : "需重新授权")
                : app.connectorId && data?.enabledConnectors.includes(app.connectorId) ? "可连接"
                : app.authorization ? "待接入" : "公开来源";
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
