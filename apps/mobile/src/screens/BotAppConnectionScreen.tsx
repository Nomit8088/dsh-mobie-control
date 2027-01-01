import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Alert, Text, TextInput, View } from "react-native";
import {
  BOT_MAX_GITLAB_INSTANCES, BOT_CAP_GITLAB_PROJECT_READ, isBotGitLabProjectScope,
  type BotGitLabProjectScope,
  BotError,
  type BotContextV1,
  type BotCTeamConnection,
  type BotGitLabConnection,
  type BotObsidianConnection,
  type BotObsidianConnectionRequest,
  type BotObsidianWritePolicy,
} from "@dsh-mobile/protocol";
import { humanizeBotRpcError, type BotAppConnector, type BotStore } from "../store/bot-store.ts";
import { ActionButton, Hint, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { usePlatformAction } from "../ui/codex/usePlatformAction.ts";
import { BOT_APP_CONNECTOR_CATALOG } from "./bot-app-connector-catalog.ts";
import { ConnectorCardRow, ConnectorDetailHero, ConnectorHeaderPill, ConnectorInfoCard, ConnectorPage, ConnectorStatusBadge } from "./connector-ui.tsx";

type ConnectedProps = {
  store: BotStore;
  context: BotContextV1;
  isCurrent: () => boolean;
  hasBotTarget: boolean;
  onClose: () => void;
};

type Connection = BotGitLabConnection | BotCTeamConnection | BotObsidianConnection;
type ObsidianSettings = Omit<Extract<BotObsidianConnectionRequest, { action: "connect" }>, "action">;

export function BotAppConnectionScreen({ kind, context, store, ...props }: Omit<ConnectedProps, "store" | "context"> & {
  kind: BotAppConnector;
  context: BotContextV1 | null;
  store: BotStore | null;
}) {
  const service = BOT_APP_CONNECTOR_CATALOG[kind];
  if (!store || !context || !store.isCurrentAppConnection(kind, context)) {
    if (kind === "cteam") return null;
    return (
      <ConnectorPage title={service.title} onBack={props.onClose}>
        <ConnectorDetailHero icon={kind} title={service.title} subtitle={service.subtitle} statusLabel={context ? "暂不可用" : "离线"} />
        <Hint>{context ? "当前节点或账号尚未开放此连接器。" : "请返回连接应用列表并同步账号服务。"}</Hint>
      </ConnectorPage>
    );
  }
  const connected = { ...props, context, store };
  if (kind === "gitlab") return <GitLabScreen {...connected} />;
  return <SingletonConnectionScreen kind={kind} {...connected} />;
}

function useConnectionAction(kind: BotAppConnector, { store, context, isCurrent }: ConnectedProps) {
  const { busy, notice, run } = usePlatformAction(context);
  const current = useCallback(() => isCurrent() && store.isCurrentAppConnection(kind, context), [context, isCurrent, kind, store]);
  const perform = useCallback((failure: string, action: (signal: AbortSignal) => Promise<string | void>) => {
    if (!current()) return;
    run(async signal => {
      try {
        const feedback = await action(signal);
        if (!signal.aborted && current()) return feedback;
      } catch (error) {
        if (!current() || signal.aborted) return;
        if (!(error instanceof BotError)) return failure;
        if (error.code === "protocol/args-invalid") return "请检查必填项、地址和访问令牌的格式。";
        if (error.code === "transport/idle-timeout") return "等待节点响应超时，请刷新后核对操作结果。";
        return humanizeBotRpcError(error.code, failure);
      }
    });
  }, [current, run]);
  return { busy, notice, current, perform };
}

function GitLabScreen(props: ConnectedProps) {
  const { store, context, onClose } = props;
  const { busy, notice, current, perform } = useConnectionAction("gitlab", props);
  const [connections, setConnections] = useState<readonly BotGitLabConnection[] | null>(null);
  const [editing, setEditing] = useState<BotGitLabConnection | "new" | null>(null);
  const [selection, setSelection] = useState<{ instanceId: string; revision: number; scope: BotGitLabProjectScope | null }>();
  const readConnections = useCallback(async (signal: AbortSignal) => {
    try {
      const result = await store.gitlabConnection(context, { action: "list" }, signal);
      if (!signal.aborted && current() && result.action === "list") setConnections(result.connections);
    } catch (error) {
      if (!signal.aborted && current()) setConnections(null);
      throw error;
    }
  }, [context, current, store]);
  const refresh = useCallback(() => {
    setSelection(undefined);
    perform("无法读取 GitLab 实例。", readConnections);
  }, [perform, readConnections]);

  const refreshAfterChange = async (signal: AbortSignal, feedback: string) => {
    // A mutation updates the account-level revision used by every instance.
    try {
      await readConnections(signal);
      return feedback;
    } catch {
      if (!signal.aborted && current()) return `${feedback}列表刷新失败，请重新读取。`;
    }
  };
  useEffect(refresh, [refresh]);

  const save = (baseUrl: string, alias: string, accessToken: string) => {
    perform("GitLab 连接未完成。", async signal => {
      const result = await store.gitlabConnection(context, {
        action: "connect", baseUrl, accessToken, ...(alias ? { alias } : {}),
      }, signal);
      if (signal.aborted || !current() || !("connection" in result)) return;
      if (!result.connection) return "GitLab 连接未完成。";
      setEditing(null);
      return refreshAfterChange(signal, connectionFeedback("connect", result.connection));
    });
  };

  const change = (connection: BotGitLabConnection, action: "test" | "disconnect") => {
    const { instanceId, revision } = connection;
    perform("GitLab 操作未完成，请刷新后查看连接状态。", async signal => {
      const result = await store.gitlabConnection(context, action === "test"
        ? { action, instanceId }
        : { action, instanceId, revision }, signal);
      if (signal.aborted || !current() || !("connection" in result)) return;
      const feedback = connectionFeedback(action, result.connection);
      if (action === "test") return feedback;
      return refreshAfterChange(signal, feedback);
    });
  };

  return (
    <ConnectionPage kind="gitlab" ready={connections !== null} {...{ context, busy, notice, refresh, onClose }}>
      {connections?.map(connection => (
        <ConnectionCard
          key={connection.instanceId}
          title={connection.alias ?? connection.baseUrl}
          subtitle={connection.alias ? connection.baseUrl : undefined}
          connection={connection} busy={busy || editing !== null || !!selection}
          onTest={() => change(connection, "test")}
          onReconnect={() => setEditing(connection)}
          onDisconnect={() => confirmDisconnect("gitlab", () => change(connection, "disconnect"))}
        >
          {connection.state === 'connected' && context.workLookup && context.negotiatedCaps.includes(BOT_CAP_GITLAB_PROJECT_READ) && (
            selection?.instanceId === connection.instanceId && selection.revision === connection.revision
              ? <GitLabProjectForm initial={selection.scope} busy={busy} onCancel={() => setSelection(undefined)} onSave={scope => {
                if (!current()) return;
                perform('未能核实项目，请检查项目 ID、路径和当前授权。', async signal => {
                  const result = await store.gitlabConnection(context, { action: 'set_project_scope',
                    instanceId: selection.instanceId, revision: selection.revision, scope }, signal);
                  if (signal.aborted || !current() || result.action !== 'set_project_scope') return;
                  setSelection(undefined);
                  return refreshAfterChange(signal, scope ? '已核实并限定只读项目。' : '已撤销项目查证范围。');
                });
              }} />
              : <ActionButton label="私聊查证范围" disabled={busy || editing !== null || !!selection} onPress={() => {
                perform('无法读取项目范围。', async signal => {
                  const result = await store.gitlabConnection(context, { action: 'get_project_scope', instanceId: connection.instanceId }, signal);
                  if (signal.aborted || !current() || result.action !== 'get_project_scope') return;
                  if (result.revision !== connection.revision) return refreshAfterChange(signal, '连接已更新，请重新选择。');
                  setSelection(result);
                });
              }} />
          )}
        </ConnectionCard>
      ))}
      {editing ? (
        <GitLabForm connection={editing === "new" ? null : editing} busy={busy} onSubmit={save} onCancel={() => setEditing(null)} />
      ) : connections ? (
        <>
          <ActionButton label="添加 GitLab 实例" variant="primary" disabled={busy || !!selection || connections.length >= BOT_MAX_GITLAB_INSTANCES}
            onPress={() => setEditing("new")} />
          <Hint>{`已配置 ${connections.length} 个实例。`}</Hint>
        </>
      ) : null}
    </ConnectionPage>
  );
}

function GitLabProjectForm({ initial, busy, onSave, onCancel }: {
  initial: BotGitLabProjectScope | null; busy: boolean; onSave: (scope: BotGitLabProjectScope | null) => void; onCancel: () => void;
}) {
  const [id, setId] = useState(String(initial?.projectId ?? ''));
  const [path, setPath] = useState(initial?.path ?? '');
  const [label, setLabel] = useState(initial?.bugLabel ?? '');
  const scope = { projectId: Number(id), path, ...(label && { bugLabel: label }) };
  return <View style={{ gap: metrics.space.md, padding: metrics.space.md }}>
    <Hint>本账号在此节点的托管 Bot 共享这个实例的私聊查证范围。每个实例限一个项目。留空标签时只查项目资料。</Hint>
    <ConnectionInput label="项目 ID（数字）" value={id} onChangeText={setId} disabled={busy} maxLength={16} />
    <ConnectionInput label="完整项目路径（组名/项目名）" value={path} onChangeText={setPath} disabled={busy} maxLength={255} />
    <ConnectionInput label="用于统计未关闭缺陷的标签（可选）" value={label} onChangeText={setLabel} disabled={busy} maxLength={80} />
    <ActionButton label="核对并允许查证" variant="primary" disabled={busy || !/^[1-9]\d*$/.test(id) || !isBotGitLabProjectScope(scope)}
      onPress={() => Alert.alert('允许查证这个项目？', `将向 GitLab 核对 ${path}（ID ${id}）。核实后替换当前范围。${label ? `可统计带有「${label}」标签的未关闭议题。` : ''}`,
        [{ text: '取消', style: 'cancel' }, { text: '核对并允许', onPress: () => onSave(scope) }])} />
    {initial && <ActionButton label="撤销项目范围" variant="danger" disabled={busy} onPress={() => onSave(null)} />}
    <ActionButton label="取消" disabled={busy} onPress={onCancel} />
  </View>;
}

function GitLabForm({ connection, busy, onSubmit, onCancel }: {
  connection: BotGitLabConnection | null;
  busy: boolean;
  onSubmit: (baseUrl: string, alias: string, token: string) => void;
  onCancel: () => void;
}) {
  const [baseUrl, setBaseUrl] = useState(connection?.baseUrl ?? "");
  const [alias, setAlias] = useState(connection?.alias ?? "");
  return (
    <ConnectionForm busy={busy} ready={!!baseUrl.trim()} onCancel={onCancel}
      onSubmit={token => onSubmit(baseUrl.trim(), alias.trim(), token)}>
      <ConnectionInput label="GitLab 实例地址" value={baseUrl} onChangeText={setBaseUrl} disabled={busy || !!connection} maxLength={2048} />
      <ConnectionInput label="实例别名（可选）" value={alias} onChangeText={setAlias} disabled={busy} maxLength={80} />
    </ConnectionForm>
  );
}

function SingletonConnectionScreen({ kind, ...props }: ConnectedProps & { kind: "cteam" | "obsidian" }) {
  const { store, context, hasBotTarget, onClose } = props;
  const { busy, notice, current, perform } = useConnectionAction(kind, props);
  const [connection, setConnection] = useState<BotCTeamConnection | BotObsidianConnection | null>();
  const [editing, setEditing] = useState(false);
  const refresh = useCallback(() => {
    perform("无法读取连接状态。", async signal => {
      const result = kind === "cteam"
        ? await store.cteamConnection(context, { action: "view" }, signal)
        : await store.obsidianConnection(context, { action: "view" }, signal);
      if (!signal.aborted && current()) setConnection(result.connection);
    });
  }, [context, current, kind, perform, store]);
  useEffect(refresh, [refresh]);

  const change = (action: "test" | "disconnect") => {
    if (!connection) return;
    const { revision } = connection;
    const request = action === "test" ? { action } : { action, revision };
    perform("操作未完成，请刷新后查看连接状态。", async signal => {
      const result = kind === "cteam"
        ? await store.cteamConnection(context, request, signal)
        : await store.obsidianConnection(context, request, signal);
      if (signal.aborted || !current()) return;
      setConnection(result.connection);
      setEditing(false);
      return connectionFeedback(action, result.connection);
    });
  };

  const saveCTeam = (userId: string, accessToken: string) => {
    perform("CTeam 连接未完成。", async signal => {
      const result = await store.cteamConnection(context, { action: "connect", userId, accessToken }, signal);
      if (signal.aborted || !current()) return;
      setConnection(result.connection);
      setEditing(false);
      return connectionFeedback("connect", result.connection);
    });
  };

  const saveObsidian = (settings: ObsidianSettings) => {
    perform("Obsidian 连接未完成。", async signal => {
      const result = await store.obsidianConnection(context, { action: "connect", ...settings }, signal);
      if (signal.aborted || !current()) return;
      setConnection(result.connection);
      setEditing(false);
      return connectionFeedback("connect", result.connection);
    });
  };

  const obsidian = connection && "remoteUrl" in connection ? connection : null;
  const existingVaultOnly = kind === "obsidian" && hasBotTarget && store.knowledge?.getSnapshot().hub;
  const cteam = connection && "userId" in connection ? connection : null;
  const showForm = connection === null || editing;
  const sync = () => perform("Obsidian 同步未完成。", async signal => {
    const result = await store.obsidianConnection(context, { action: "sync" }, signal);
    if (signal.aborted || !current() || result.action !== "sync") return;
    setConnection(result.connection);
    if (result.status === "conflict") return "本地和远程存在冲突，请处理后重新同步。";
    return result.status === "unchanged" ? "仓库已是最新。" : "已同步仓库。";
  });
  const updatePolicy = (writePolicy: BotObsidianWritePolicy) => {
    if (!obsidian || writePolicy === obsidian.writePolicy) return;
    perform("写入策略未保存。", async signal => {
      const result = await store.obsidianConnection(context, { action: "update_policy", writePolicy, revision: obsidian.revision }, signal);
      if (signal.aborted || !current()) return;
      setConnection(result.connection);
      return result.connection?.writePolicy === writePolicy ? "已保存写入策略。" : "写入策略未保存，请刷新后查看。";
    });
  };

  return (
    <ConnectionPage kind={kind} ready={connection !== undefined} {...{ context, busy, notice, refresh, onClose }}>
      {existingVaultOnly ? (
        <Hint>这里管理账号共享的 Vault 和 Skills。要为一个 Bot 接入多个仓库，请在该 Bot 的「连接应用」中打开「知识库」。</Hint>
      ) : null}
      {connection ? (
        <ConnectionCard
          title={cteam ? "CTeam 账号" : "Obsidian 仓库"}
          subtitle={cteam?.userId ?? obsidian?.remoteUrl}
          connection={connection} busy={busy || editing}
          onTest={() => change("test")}
          onReconnect={() => setEditing(true)}
          onDisconnect={() => confirmDisconnect(kind, () => change("disconnect"))}
        >
          {obsidian ? (
            <>
              <ConnectorCardRow label="分支" value={obsidian.branch} divider />
              <ConnectorCardRow label="笔记目录" value={obsidian.notesSubdir ?? "仓库根目录"} divider />
              <ConnectorCardRow label="Skills 目录" value={obsidian.skillsSubdir ?? "未配置"} divider />
            </>
          ) : null}
        </ConnectionCard>
      ) : null}
      {showForm && kind === "cteam" ? (
        <CTeamForm connection={cteam} busy={busy} onSubmit={saveCTeam} onCancel={editing ? () => setEditing(false) : undefined} />
      ) : null}
      {showForm && kind === "obsidian" && (!existingVaultOnly || obsidian) ? (
        <ObsidianForm connection={obsidian} busy={busy} onSubmit={saveObsidian} onCancel={editing ? () => setEditing(false) : undefined} />
      ) : null}
      {obsidian && !editing ? (
        <>
          <ConnectorInfoCard title="写入策略" hint="允许自动写笔记时，Skills 目录仍受保护。">
            <View style={{ padding: metrics.space.md }}>
              <WritePolicyOptions value={obsidian.writePolicy} onChange={updatePolicy} disabled={busy || obsidian.state !== "connected"} />
            </View>
          </ConnectorInfoCard>
          <ActionButton label="立即同步" variant="primary" disabled={busy || obsidian.state !== "connected"} onPress={sync} />
        </>
      ) : null}
    </ConnectionPage>
  );
}

function CTeamForm({ connection, busy, onSubmit, onCancel }: {
  connection: BotCTeamConnection | null;
  busy: boolean;
  onSubmit: (userId: string, token: string) => void;
  onCancel?: () => void;
}) {
  const [userId, setUserId] = useState(connection?.userId ?? "");
  return (
    <ConnectionForm busy={busy} ready={!!userId.trim()} onCancel={onCancel} onSubmit={token => onSubmit(userId.trim(), token)}>
      <ConnectionInput label="CTeam 用户 ID" value={userId} onChangeText={setUserId} disabled={busy} maxLength={128} />
    </ConnectionForm>
  );
}

function ObsidianForm({ connection, busy, onSubmit, onCancel }: {
  connection: BotObsidianConnection | null;
  busy: boolean;
  onSubmit: (settings: ObsidianSettings) => void;
  onCancel?: () => void;
}) {
  const [remoteUrl, setRemoteUrl] = useState(connection?.remoteUrl ?? "");
  const [branch, setBranch] = useState(connection?.branch ?? "main");
  const [notesSubdir, setNotesSubdir] = useState(connection?.notesSubdir ?? "");
  const [skillsSubdir, setSkillsSubdir] = useState(connection?.skillsSubdir ?? "");
  const [writePolicy, setWritePolicy] = useState<BotObsidianWritePolicy>(connection?.writePolicy ?? "always_ask");
  return (
    <ConnectionForm busy={busy} ready={!!(remoteUrl.trim() && branch.trim())} onCancel={onCancel}
      onSubmit={accessToken => onSubmit({
        remoteUrl: remoteUrl.trim(), branch: branch.trim(), accessToken, writePolicy,
        ...(notesSubdir.trim() ? { notesSubdir: notesSubdir.trim() } : {}),
        ...(skillsSubdir.trim() ? { skillsSubdir: skillsSubdir.trim() } : {}),
      })}>
      <ConnectionInput label="Git 仓库地址（HTTPS）" value={remoteUrl} onChangeText={setRemoteUrl} disabled={busy || !!connection} maxLength={2048} />
      <ConnectionInput label="分支" value={branch} onChangeText={setBranch} disabled={busy || !!connection} maxLength={255} />
      <ConnectionInput label="笔记目录（可选）" value={notesSubdir} onChangeText={setNotesSubdir} disabled={busy} maxLength={512} />
      <ConnectionInput label="Skills 目录（可选）" value={skillsSubdir} onChangeText={setSkillsSubdir} disabled={busy} maxLength={512} />
      <WritePolicyOptions value={writePolicy} onChange={setWritePolicy} disabled={busy} />
    </ConnectionForm>
  );
}

function WritePolicyOptions({ value, onChange, disabled }: {
  value: BotObsidianWritePolicy;
  onChange: (value: BotObsidianWritePolicy) => void;
  disabled: boolean;
}) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
      <ConnectorHeaderPill label="写入前确认" active={value === "always_ask"} disabled={disabled} onPress={() => onChange("always_ask")} />
      <ConnectorHeaderPill label="允许自动写笔记" active={value === "auto_notes"} disabled={disabled} onPress={() => onChange("auto_notes")} />
    </View>
  );
}

function ConnectionPage({ context, kind, ready, busy, notice, refresh, onClose, children }: {
  context: BotContextV1;
  kind: BotAppConnector;
  ready: boolean;
  busy: boolean;
  notice: string;
  refresh: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const service = BOT_APP_CONNECTOR_CATALOG[kind];
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <ConnectorPage title={service.title} onBack={onClose} onRefresh={refresh} refreshing={busy && !ready}>
      <ConnectorDetailHero icon={kind} title={service.title} subtitle={service.subtitle} sharingContext={context} />
      {notice || busy ? (
        <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.textSecondary })}>
          {busy ? "正在处理…" : notice}
        </Text>
      ) : null}
      {!ready && !busy ? <ActionButton label="重新读取" onPress={refresh} /> : null}
      {children}
    </ConnectorPage>
  );
}

function ConnectionCard({ title, subtitle, connection, busy, onTest, onReconnect, onDisconnect, children }: {
  title: string;
  subtitle?: string;
  connection: Connection;
  busy: boolean;
  onTest: () => void;
  onReconnect: () => void;
  onDisconnect: () => void;
  children?: ReactNode;
}) {
  const connected = connection.state === "connected";
  return (
    <ConnectorInfoCard>
      <ConnectorCardRow label={title} subtitle={subtitle}
        value={<ConnectorStatusBadge label={connected ? "已连接" : "需重新授权"} tone={connected ? "connected" : "warn"} />} />
      {children}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm, padding: metrics.space.md }}>
        <ActionButton label="测试连接" size="sm" disabled={busy} onPress={onTest} />
        <ActionButton label="重新授权" size="sm" disabled={busy} onPress={onReconnect} />
        <ActionButton label="断开连接" variant="danger" size="sm" disabled={busy} onPress={onDisconnect} />
      </View>
    </ConnectorInfoCard>
  );
}

function ConnectionForm({ busy, ready, onSubmit, onCancel, children }: {
  busy: boolean;
  ready: boolean;
  onSubmit: (accessToken: string) => void;
  onCancel?: () => void;
  children: ReactNode;
}) {
  const [token, setToken] = useState("");
  return (
    <ConnectorInfoCard title="连接设置">
      <View style={{ padding: metrics.space.md, gap: metrics.space.md }}>
        {children}
        <ConnectionInput label="访问令牌" value={token} onChangeText={setToken} disabled={busy} maxLength={2048} secure />
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
          <ActionButton label="验证并保存" variant="primary" disabled={busy || !ready || !token.trim()} onPress={() => {
            onSubmit(token.trim());
            setToken("");
          }} />
          {onCancel ? <ActionButton label="取消" disabled={busy} onPress={onCancel} /> : null}
        </View>
      </View>
    </ConnectorInfoCard>
  );
}

export function ConnectionInput({ label, value, onChangeText, maxLength, disabled, secure = false }: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  maxLength: number;
  disabled: boolean;
  secure?: boolean;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <View style={{ gap: 6 }}>
      <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>{label}</Text>
      <TextInput accessibilityLabel={label} {...{ value, onChangeText, maxLength }} editable={!disabled}
        autoCapitalize="none" autoCorrect={false} secureTextEntry={secure} autoComplete="off" importantForAutofill="no"
        style={text(fonts.body, { color: colors.text, minHeight: 46, borderWidth: 1, borderRadius: 12,
          borderColor: colors.borderStrong, backgroundColor: colors.bg, paddingHorizontal: metrics.space.md })} />
    </View>
  );
}

function confirmDisconnect(kind: BotAppConnector, onPress: () => void) {
  const message = kind === "obsidian"
    ? "此节点上本账号的所有 Bot 将失去访问权限。断开后将删除节点上的仓库副本、未同步的笔记修改及从仓库导入的 Skills。"
    : "断开后，当前账号在此节点的所有 Bot 将失去该连接的访问权限。";
  Alert.alert(`断开 ${BOT_APP_CONNECTOR_CATALOG[kind].title}？`, message, [
    { text: "取消", style: "cancel" }, { text: "断开连接", style: "destructive", onPress },
  ]);
}

function connectionFeedback(action: "connect" | "test" | "disconnect", connection: Connection | null): string {
  if (action === "disconnect") return connection ? "断开操作未完成，请刷新后查看。" : "已断开连接。";
  if (!connection) return "当前未连接。";
  if (connection.state === "reauthorize") return "连接需要重新授权。";
  if (action === "test") return "连接测试通过。";
  return "已连接。";
}
