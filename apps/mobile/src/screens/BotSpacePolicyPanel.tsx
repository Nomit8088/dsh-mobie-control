/**
 * 「空间与资源」 page of the personal Bot settings: Gateway space policy for this Bot (create personal or technical
 * spaces, enable, egress, bound knowledge libraries, DSH hosts and connectors). The App submits only the owner's own
 * choice with compare-and-set; Gateway and the node decide the effective grant. Logic: `BotStore.spacePolicies`.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { Text, TextInput, View } from "react-native";
import {
  BOT_KNOWLEDGE_PROVIDER_ACTIONS,
  BOT_SPACE_CONNECTOR_IDS,
  type BotKnowledgeAction,
  type BotKnowledgeProvider,
  type BotSpaceConnectorId,
} from "@dsh-mobile/protocol";
import type { PlatformAccountClient } from "../agent/platform-account.ts";
import {
  SPACE_POLICY_CREATABLE_KINDS,
  connectorResource,
  draftFromGrant,
  dshHostResource,
  knowledgeResource,
  newSpacePolicyDraft,
  withResource,
  withoutResource,
  type SpacePolicyDraft,
} from "../store/bot-space-policy.ts";
import type { BotStore } from "../store/bot-store.ts";
import { knowledgeCards } from "../ui/codex/bot-knowledge-view.ts";
import { spaceKindLabel, spacePolicyRow } from "../ui/codex/bot-space-view.ts";
import { CodexSegmented, CodexSwitch } from "../ui/codex/Controls.tsx";
import { ActionButton, Hint, text } from "../ui/codex/Primitives.tsx";
import { SheetRow } from "../ui/codex/Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { KnowledgeMcpHint, KnowledgePermissions } from "./BotKnowledgeAccess.tsx";

const CONNECTOR_LABELS: Readonly<Record<BotSpaceConnectorId, string>> = {
  google: "Google", mail: "邮箱", cli: "命令行连接", mcp: "MCP", gitlab: "GitLab", cteam: "CTeam",
};
const ACTION_LABELS: Readonly<Record<BotKnowledgeAction, string>> = { read: "读取", sync: "同步", write: "写入", manage: "整理" };

export function BotSpacePolicyPanel({ store, nodeId, botId, client, registrationId }: {
  store: BotStore;
  nodeId: string;
  botId: string;
  client?: Pick<PlatformAccountClient, "listBotDshHosts"> | null;
  registrationId?: string | null;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const policies = useSyncExternalStore(store.spacePolicies.subscribe, store.spacePolicies.getSnapshot);
  const active = useSyncExternalStore(store.subscribe, store.getSnapshot).active;
  const knowledge = useSyncExternalStore(store.knowledge.subscribe, store.knowledge.getSnapshot);
  const current = active?.nodeId === nodeId && active.botId === botId && active.connectionState === "connected";
  const hub = current && knowledge.hub;
  const [draft, setDraft] = useState<SpacePolicyDraft | null>(null);
  const [hosts, setHosts] = useState<readonly { hostId: string; name: string }[]>([]);
  const [libraryId, setLibraryId] = useState("");
  const [provider, setProvider] = useState<BotKnowledgeProvider>("notion");
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    void store.spacePolicies.open({ nodeId, botId });
    return () => store.spacePolicies.close();
  }, [botId, nodeId, store]);

  useEffect(() => {
    if (hub) void store.knowledge.catalog();
  }, [hub, knowledge.connKey, knowledge.threadId, store]);

  useEffect(() => {
    if (!client || !registrationId) return;
    const controller = new AbortController();
    void client.listBotDshHosts(registrationId, controller.signal).then(result => {
      if (controller.signal.aborted || !result.ok || result.value.nodeId !== nodeId) return;
      setHosts(result.value.hosts.filter(host => host.status === "enabled")
        .map(host => ({ hostId: host.hostId, name: host.displayAlias || host.displayName })));
    });
    return () => controller.abort();
  }, [client, nodeId, registrationId]);

  if (policies.status === "unsupported") return <Hint>当前服务端未开放空间设置。</Hint>;
  if (policies.status === "loading" || policies.status === "idle") return <Hint>正在读取空间设置…</Hint>;

  if (!draft) {
    return (
      <View style={{ gap: metrics.space.sm }}>
        <Hint>空间用于隔离不同用途的记忆、知识库和电脑。这里只提交你的选择，实际可用范围以账号授权和节点为准。</Hint>
        {policies.items.map(grant => {
          const row = spacePolicyRow(grant);
          return <SheetRow key={grant.spaceId} title={row.title} note={row.note} onPress={() => { setMessage(null); setDraft(draftFromGrant(grant)); }} />;
        })}
        {policies.items.length === 0 ? <Hint>还没有空间。</Hint> : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.xs }}>
          {SPACE_POLICY_CREATABLE_KINDS.map(kind => (
            <ActionButton key={kind} size="sm" label={`新建${spaceKindLabel(kind)}`} onPress={() => {
              void store.spacePolicies.newSpaceId().then(spaceId => { setMessage(null); setDraft(newSpacePolicyDraft(kind, spaceId)); });
            }} />
          ))}
        </View>
        {policies.error ? <Hint accessibilityLiveRegion="polite">{policies.error}</Hint> : null}
        {policies.notice ? <Hint accessibilityLiveRegion="polite">{policies.notice}</Hint> : null}
      </View>
    );
  }

  const libraries = draft.resources.filter(r => r.resourceType === "knowledge-library");
  const boundHosts = new Set(draft.resources.filter(r => r.resourceType === "dsh-host").map(r => r.resourceId));
  const connectorMode = (id: BotSpaceConnectorId) => {
    const found = draft.resources.find(r => r.resourceType === "connector" && r.resourceId === id);
    return !found ? "off" : found.actions.includes("write" as never) ? "write" : "read";
  };
  const row = (label: string, note: string, value: boolean, onChange: (next: boolean) => void) => (
    <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>{label}</Text>
        <Text style={text(fonts.micro, { color: colors.textSecondary })}>{note}</Text>
      </View>
      <CodexSwitch accessibilityLabel={label} value={value} disabled={policies.busy} onValueChange={onChange} />
    </View>
  );
  return (
    <View style={{ gap: metrics.space.md }}>
      <Text style={text(fonts.body, { color: colors.text, weight: "700" })}>{`${spaceKindLabel(draft.kind)} · ${draft.spaceId}`}</Text>
      {row("启用", "停用后此空间的对话、记忆和资源都不可用", draft.enabled, enabled => setDraft({ ...draft, enabled }))}
      {row("允许外发", "开启后，内容经你逐次确认可转移到其他空间", draft.egress, egress => setDraft({ ...draft, egress }))}

      <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>知识库</Text>
      {hub ? knowledge.catalog ? (
        <KnowledgePermissions cards={knowledgeCards(knowledge.catalog.items, [])} draft={draft} setDraft={setDraft} disabled={policies.busy} />
      ) : <ActionButton label="重新读取知识库目录" onPress={() => void store.knowledge.catalog()} /> : <>
      <KnowledgeMcpHint draft={draft} />
      {libraries.map(resource => resource.resourceType === "knowledge-library" ? (
        <View key={resource.resourceId} style={{ gap: metrics.space.xs }}>
          <Text style={text(fonts.small, { color: colors.text })}>{`${resource.provider === "notion" ? "Notion" : "Obsidian"} · ${resource.resourceId}`}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.xs }}>
            {BOT_KNOWLEDGE_PROVIDER_ACTIONS[resource.provider].filter(action => resource.provider !== "obsidian" || action === "read" || action === "sync").map(action => {
              const on = resource.actions.includes(action);
              return <ActionButton key={action} size="sm" label={`${ACTION_LABELS[action]}${on ? " ✓" : ""}`} variant={on ? "primary" : "secondary"}
                disabled={action === "read"}
                onPress={() => setDraft(withResource(draft, knowledgeResource(resource.resourceId, resource.provider,
                  on ? resource.actions.filter(a => a !== action) : [...resource.actions, action])))} />;
            })}
            <ActionButton size="sm" variant="danger" label="移除" onPress={() => setDraft(withoutResource(draft, "knowledge-library", resource.resourceId))} />
          </View>
        </View>
      ) : null)}
      <View style={{ gap: metrics.space.xs }}>
        <CodexSegmented accessibilityLabel="知识库类型" value={provider} onChange={setProvider}
          options={[{ value: "notion", label: "Notion" }, { value: "obsidian", label: "Obsidian" }]} />
        <TextInput accessibilityLabel="知识库编号" placeholder="知识库编号（由节点提供）" placeholderTextColor={colors.textTertiary}
          value={libraryId} onChangeText={setLibraryId} autoCapitalize="none" maxLength={256}
          style={text(fonts.body, { color: colors.text, borderWidth: 1, borderColor: colors.border, borderRadius: metrics.radius.card, padding: metrics.space.sm })} />
        <ActionButton size="sm" label="添加知识库（只读）" disabled={!libraryId.trim()} onPress={() => {
          setDraft(withResource(draft, knowledgeResource(libraryId, provider, ["read"])));
          setLibraryId("");
        }} />
      </View>
      </>}

      <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>DSH 电脑</Text>
      {[...boundHosts].filter(id => !hosts.some(host => host.hostId === id)).map(id => (
        <SheetRow key={id} title={id} note="已绑定（当前不在可用列表中），点按移除" onPress={() => setDraft(withoutResource(draft, "dsh-host", id))} />
      ))}
      {hosts.length === 0 ? <Hint>没有已授权给此 Bot 的电脑；请先在「连接应用 · DSH 电脑」中授权。</Hint> : null}
      {hosts.map(host => (
        <SheetRow key={host.hostId} title={host.name} selected={boundHosts.has(host.hostId)}
          note={boundHosts.has(host.hostId) ? "已绑定，点按移除" : "点按绑定到此空间"}
          onPress={() => setDraft(boundHosts.has(host.hostId) ? withoutResource(draft, "dsh-host", host.hostId) : withResource(draft, dshHostResource(host.hostId)))} />
      ))}

      <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>连接器</Text>
      {BOT_SPACE_CONNECTOR_IDS.map(id => (
        <View key={id} style={{ gap: 4 }}>
          <Text style={text(fonts.small, { color: colors.text })}>{CONNECTOR_LABELS[id]}</Text>
          <CodexSegmented accessibilityLabel={`${CONNECTOR_LABELS[id]} 权限`} value={connectorMode(id)}
            onChange={mode => setDraft(mode === "off" ? withoutResource(draft, "connector", id) : withResource(draft, connectorResource(id, mode === "write")))}
            options={[{ value: "off", label: "不绑定" }, { value: "read", label: "只读" }, { value: "write", label: "读写" }]} />
        </View>
      ))}

      {message ? <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>{message}</Text> : null}
      {policies.conflict ? <Hint>已读取最新设置：返回列表重新打开此空间后再修改。</Hint> : null}
      <View style={{ flexDirection: "row", gap: metrics.space.sm }}>
        <ActionButton label={policies.busy ? "正在保存…" : "保存"} variant="primary" disabled={policies.busy} onPress={() => {
          void store.spacePolicies.save(draft).then(result => {
            setMessage(result.ok ? null : result.message);
            if (result.ok) setDraft(null);
          });
        }} />
        <ActionButton label="返回" disabled={policies.busy} onPress={() => { setMessage(null); setDraft(null); }} />
      </View>
    </View>
  );
}
