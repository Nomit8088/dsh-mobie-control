import { useEffect, useState } from "react";
import { Alert } from "react-native";
import { CONNECTION_GRANT_RESOURCE_LIMIT, type AppConnection } from "@dsh-mobile/protocol";
import { CodexSwitch } from "../ui/codex/Controls.tsx";
import { ManagementGroup, ManagementRow } from "../ui/codex/ManagementPage.tsx";
import { ActionButton, Hint } from "../ui/codex/Primitives.tsx";
import { SearchField } from "../ui/codex/SearchField.tsx";
import {
  connectionBotResources,
  connectionFailure,
  sameConnectionBot,
  type ConnectionBot,
  type ConnectionBotTarget,
  type ConnectionResources,
} from "./app-connections-model.ts";
import type { AppConnectionsView } from "./useAppConnections.ts";

export function AppConnectionManagement({ connection, bots, target, enabled, view }: {
  connection: AppConnection;
  bots: readonly ConnectionBot[];
  target?: ConnectionBotTarget;
  enabled: boolean;
  view: AppConnectionsView;
}) {
  const [selection, setSelection] = useState<ConnectionBot | null>(null);
  const chosen = target ?? selection;
  const bot = chosen ? bots.find(candidate => sameConnectionBot(candidate, chosen)) : undefined;
  const canEdit = enabled && connection.state === "connected";
  const confirmDisconnect = () => Alert.alert("断开 GitHub 连接？", "断开后，所有 Bot 对此连接的仓库访问权限都会撤销。", [
    { text: "取消", style: "cancel" },
    { text: "断开", style: "destructive", onPress: () => view.run(async signal => {
      const result = await view.request({ action: "disconnect", connectionId: connection.connectionId, revision: connection.revision }, signal);
      if (!result) return;
      if (!result.ok) return connectionFailure(result, "断开应用");
      if (!result.value) return "无法确认连接已断开，请刷新。";
      view.removeConnection(result.value.connectionId);
      return "已断开 GitHub 连接。";
    }) },
  ]);

  return <>
    <ManagementGroup title="连接">
      <ManagementRow label={connection.label} value={connection.state === "connected" ? "已连接" : "需重新授权"} />
    </ManagementGroup>
    {connection.state === "reauthorize" && enabled ? (
      <ActionButton label="重新授权" onPress={view.start} disabled={view.busy || view.attemptId !== null} />
    ) : null}
    {target ? null : bots.length ? <ManagementGroup title="选择 Bot">
      {bots.map(candidate => {
        const count = connectionBotResources(connection, candidate).length;
        const status = bot && sameConnectionBot(candidate, bot) ? "已选择" : count ? `${count} 个仓库` : "未授权";
        return <ManagementRow key={`${candidate.nodeId}:${candidate.botId}`} label={candidate.displayName} value={status}
          disabled={view.busy} onPress={() => setSelection(candidate)} />;
      })}
    </ManagementGroup> : <Hint>当前账号暂无可授权的 Bot。</Hint>}
    {target && !bot ? <Hint>此 Bot 当前不可授权，请刷新后检查可用状态。</Hint> : null}
    {bot ? <GrantEditor key={`${bot.nodeId}:${bot.botId}:${connection.revision}`} connection={connection} bot={bot} canEdit={canEdit} view={view} /> : null}
    <ActionButton label="断开连接" variant="danger" disabled={view.busy} onPress={confirmDisconnect} />
  </>;
}

type ResourceState = { state: "loading" }
  | { state: "ready"; version: number; result: ConnectionResources }
  | { state: "error"; message: string };

function GrantEditor({ connection, bot, canEdit, view }: {
  connection: AppConnection;
  bot: ConnectionBot;
  canEdit: boolean;
  view: AppConnectionsView;
}) {
  const saved = connectionBotResources(connection, bot);
  const [draft, setDraft] = useState<readonly string[]>(saved);
  const [resources, setResources] = useState<ResourceState>({ state: "loading" });
  const [retry, setRetry] = useState(0);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const { request, directoryVersion } = view;
  const { connectionId, revision } = connection;
  useEffect(() => {
    if (!canEdit) return;
    const controller = new AbortController();
    setResources({ state: "loading" });
    void request({ action: "resources", connectionId }, controller.signal).then(response => {
      if (!response || controller.signal.aborted) return;
      if (!response.ok) setResources({ state: "error", message: connectionFailure(response, "读取 GitHub 仓库") });
      else if (!response.value || response.value.revision !== revision) {
        setResources({ state: "error", message: "连接或授权已更新，请刷新后重试。" });
      } else setResources({ state: "ready", version: directoryVersion, result: response.value });
    }).catch(() => {
      if (!controller.signal.aborted) setResources({ state: "error", message: "无法读取 GitHub 仓库，请重试。" });
    });
    return () => controller.abort();
  }, [canEdit, connectionId, directoryVersion, request, retry, revision]);

  const ready = resources.state === "ready" && resources.version === directoryVersion;
  const available = resources.state === "ready" && ready ? resources.result.resources : [];
  const displayed = available.filter(repo => repo.label.toLowerCase().includes(needle));
  const selectedResourceIds = available.filter(repo => draft.includes(repo.id)).map(repo => repo.id);
  const changed = saved.length !== selectedResourceIds.length || saved.some(id => !selectedResourceIds.includes(id));
  const save = (resourceIds: readonly string[]) => view.run(async signal => {
    const result = await request({ action: "grant", connectionId, revision, nodeId: bot.nodeId, botId: bot.botId, resourceIds }, signal);
    if (!result) return;
    if (!result.ok) return connectionFailure(result, resourceIds.length ? "保存 Bot 授权" : "撤销 Bot 授权");
    if (!result.value) return "无法确认此 Bot 的权限，请刷新。";
    view.replaceConnection(result.value.connection);
    return resourceIds.length ? "已保存此 Bot 的仓库权限。" : "已撤销此 Bot 的仓库权限。";
  });
  const confirmRevoke = () => Alert.alert("撤销这只 Bot 的访问？", `将移除「${bot.displayName}」对该 GitHub 连接下所有仓库的授权。`, [
    { text: "取消", style: "cancel" },
    { text: "撤销授权", style: "destructive", onPress: () => save([]) },
  ]);

  return <>
    {canEdit && !ready && resources.state !== "error" ? <Hint accessibilityLiveRegion="polite">正在读取 GitHub 仓库…</Hint> : null}
    {canEdit && resources.state === "error" ? <>
      <Hint accessibilityLiveRegion="polite">{resources.message}</Hint>
      <ActionButton label="重试读取仓库" onPress={() => setRetry(value => value + 1)} disabled={view.busy} />
    </> : null}
    {canEdit && ready ? <>
      {available.length > 8 ? <SearchField label="搜索仓库" value={query} onChangeText={setQuery} /> : null}
      {displayed.length ? <ManagementGroup title={`${bot.displayName}可访问的仓库`}
        hint={`仅授权读取和检索选中的仓库。已选 ${selectedResourceIds.length}/${CONNECTION_GRANT_RESOURCE_LIMIT} 个。`}>
        {displayed.map(repo => {
          const checked = draft.includes(repo.id);
          return <ManagementRow key={repo.id} label={repo.label} value={
            <CodexSwitch accessibilityLabel={`授权 ${repo.label}`} value={checked}
              disabled={view.busy || (!checked && selectedResourceIds.length >= CONNECTION_GRANT_RESOURCE_LIMIT)}
              onValueChange={value => setDraft(previous => value ? [...new Set([...previous, repo.id])] : previous.filter(id => id !== repo.id))} />
          } />;
        })}
      </ManagementGroup> : available.length ? <Hint>没有匹配的仓库。</Hint> : <>
        <Hint>GitHub 当前没有可授权的仓库。请在目标账号或组织安装 Cetus 对应的 GitHub App 并选中仓库，或者请组织管理员完成安装，然后返回 Cetus 刷新。</Hint>
        <ActionButton label="打开 GitHub 安装页面" onPress={view.openGitHubInstallations} disabled={view.busy} />
      </>}
      {available.length ? <ActionButton label="保存仓库授权" variant="primary" onPress={() => save(selectedResourceIds)}
        disabled={view.busy || !changed || !selectedResourceIds.length} /> : null}
    </> : null}
    {saved.length ? <ActionButton label="撤销此 Bot 的访问" variant="danger" onPress={confirmRevoke} disabled={view.busy} /> : null}
  </>;
}