import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import type { BotContextV1, BotKnowledgeCatalogItem, BotKnowledgeProvider, BotSpacePolicyGrant } from "@dsh-mobile/protocol";
import type { BotStore } from "../store/bot-store.ts";
import {
  SPACE_POLICY_CREATABLE_KINDS, draftFromGrant, knowledgeResource, newSpacePolicyDraft,
  withResource, withoutResource, type SpacePolicyDraft,
} from "../store/bot-space-policy.ts";
import { knowledgeProviderLabel, NOTION_MCP_NOT_DEDICATED_TEXT, type KnowledgeCard } from "../ui/codex/bot-knowledge-view.ts";
import { spaceDisplayName, spaceKindLabel } from "../ui/codex/bot-space-view.ts";
import { ManagementGroup, ManagementHero, ManagementRow } from "../ui/codex/ManagementPage.tsx";
import { ActionButton, Hint, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { ConnectionInput } from "./BotAppConnectionScreen.tsx";
import { KnowledgeBrand } from "./BotKnowledgeArt.tsx";

export function KnowledgeRegistration({ store, provider, onRegistered, disabled }: {
  store: BotStore; provider: BotKnowledgeProvider; onRegistered: (id: string) => void; disabled: boolean;
}) {
  const [label, setLabel] = useState("");
  const [remoteUrl, setUrl] = useState("");
  const [branch, setBranch] = useState("main");
  const [notesSubdir, setSubdir] = useState("");
  const [token, setToken] = useState("");
  const [intranet, setIntranet] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const git = provider === "obsidian";
  const register = async () => {
    setError("");
    const pending = store.knowledge.register(git ? {
      provider: "obsidian", label: label.trim(), remoteUrl: remoteUrl.trim(), branch: branch.trim(),
      ...(notesSubdir.trim() ? { notesSubdir: notesSubdir.trim() } : {}), ...(token.trim() ? { token: token.trim() } : {}),
      ...(intranet ? { intranet } : {}),
    } : { provider: "notion", label: label.trim() });
    setToken("");
    const result = await pending;
    if (!mounted.current) return;
    if (result.ok) onRegistered(result.value.item.libraryId);
    else setError(result.message);
  };
  return <>
    <ManagementHero leading={<KnowledgeBrand provider={provider} size={46} />} title={git ? "添加 Git 知识库" : "连接 Notion"}
      subtitle={git ? "每个 Vault 使用独立的检索副本" : "授权后选择根页面和可访问的子页面"} />
    <ConnectionInput label="知识库名称" value={label} onChangeText={setLabel} maxLength={256} disabled={disabled} />
    {git ? <>
      <ConnectionInput label="Git 仓库地址（HTTPS）" value={remoteUrl} onChangeText={setUrl} maxLength={2048} disabled={disabled} />
      <ConnectionInput label="分支" value={branch} onChangeText={setBranch} maxLength={200} disabled={disabled} />
      <ConnectionInput label="笔记目录（留空使用仓库根目录）" value={notesSubdir} onChangeText={setSubdir} maxLength={512} disabled={disabled} />
      <ConnectionInput label="访问令牌（可选）" value={token} onChangeText={setToken} maxLength={2048} disabled={disabled} secure />
      <ManagementRow label="内网仓库" subtitle="仅用于节点允许的内网地址" checked={intranet} onPress={() => setIntranet(!intranet)} disabled={disabled} />
    </> : <Hint>{NOTION_MCP_NOT_DEDICATED_TEXT}</Hint>}
    <Hint>下一步会在当前 Bot 登记知识库。选择并保存空间授权后，才能{git ? "拉取副本" : "在浏览器中完成授权"}。</Hint>
    {error ? <Hint accessibilityLiveRegion="polite">{error}</Hint> : null}
    <ActionButton label="登记并选择空间" variant="primary" onPress={() => void register()}
      disabled={disabled || !label.trim() || (git && (!remoteUrl.trim() || !branch.trim()))} />
  </>;
}

function binding(draft: SpacePolicyDraft, item: BotKnowledgeCatalogItem) {
  const found = draft.resources.find(entry => entry.resourceType === "knowledge-library" && entry.resourceId === item.libraryId);
  return found?.resourceType === "knowledge-library" && found.provider === item.provider ? found : undefined;
}

/** Preserve unrelated resources and narrow grants. Adding a library never enables writing. */
function bind(draft: SpacePolicyDraft, item: BotKnowledgeCatalogItem) {
  return withResource(draft, knowledgeResource(item.libraryId, item.provider,
    item.provider === "obsidian" ? ["read", "manage", "sync"] : ["read", "manage"]));
}

export function KnowledgeMcpHint({ draft }: { draft: SpacePolicyDraft }) {
  if (!draft.resources.some(entry => entry.resourceType === "connector" && entry.resourceId === "mcp")
    || !draft.resources.some(entry => entry.resourceType === "knowledge-library")) return null;
  return <Hint accessibilityLiveRegion="polite">此空间已绑定知识库，聊天中将停用通用 MCP，避免越过授权范围。其他空间不受影响。</Hint>;
}

export function KnowledgePermissions({ cards, draft, setDraft, disabled }: {
  cards: KnowledgeCard[]; draft: SpacePolicyDraft; setDraft: (next: SpacePolicyDraft) => void; disabled: boolean;
}) {
  return <>
    <KnowledgeMcpHint draft={draft} />
    {!cards.length ? <Hint>请先在「连接应用 · 知识库」中登记知识库。</Hint> : null}
    {cards.map(({ item, title }) => {
      const grant = binding(draft, item);
      const write = grant?.actions.includes("write") === true;
      const manage = grant?.actions.includes("manage") === true;
      const git = item.provider === "obsidian";
      return <View key={item.libraryId}>
        <ManagementRow label={title} leading={<KnowledgeBrand provider={item.provider} />} checked={!!grant} disabled={disabled}
          subtitle={`${knowledgeProviderLabel(item.provider)} · ${grant ? grant.actions.map(action => ({ read: "读取", manage: "管理", sync: "同步", write: "写入" })[action]).join("、") : git ? "读取、管理和同步" : "读取和管理根页"}`}
          onPress={() => setDraft(grant ? withoutResource(draft, "knowledge-library", item.libraryId) : bind(draft, item))} />
        {grant && (!manage || (git && !grant.actions.includes("sync"))) ? (
          <ActionButton label={git ? "补充管理和同步权限" : "补充管理权限"} disabled={disabled} onPress={() => setDraft(withResource(draft,
            knowledgeResource(item.libraryId, item.provider, [...grant.actions, "read", "manage", ...(git ? ["sync" as const] : [])])))} />
        ) : null}
        {grant ? <ManagementRow label="允许写入" accessibilityLabel={`允许写入${title}`} checked={write} disabled={disabled || (!write && (!manage || (git && !grant.actions.includes("sync"))))}
          subtitle="还需在知识库设置中选择写入方式。每次写入都要确认。"
          onPress={() => setDraft(withResource(draft, knowledgeResource(item.libraryId, item.provider,
            write ? grant.actions.filter(action => action !== "write") : [...grant.actions, "read", "write"])))} /> : null}
      </View>;
    })}
    {draft.resources.map(entry => entry.resourceType === "knowledge-library" && !cards.some(({ item }) => item.libraryId === entry.resourceId)
      ? <ManagementRow key={entry.resourceId} label={entry.resourceId} subtitle="已绑定，当前目录不可用。点按移除。" tone="danger" disabled={disabled}
          onPress={() => setDraft(withoutResource(draft, "knowledge-library", entry.resourceId))} /> : null)}
  </>;
}

export function KnowledgeAccess({ store, cards, context, adding, disabled, onDone }: {
  store: BotStore; cards: KnowledgeCard[]; context: BotContextV1; adding?: string; disabled: boolean;
  onDone: (spaceId: string, libraryId?: string) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const policies = useSyncExternalStore(store.spacePolicies.subscribe, store.spacePolicies.getSnapshot);
  const spaces = useSyncExternalStore(store.spaces.subscribe, store.spaces.getSnapshot);
  const [draft, setDraft] = useState<SpacePolicyDraft>();
  const [message, setMessage] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [saved, setSaved] = useState(false);
  const alive = useRef(true);
  const { nodeId, botId } = context;
  useEffect(() => {
    alive.current = true;
    void store.spacePolicies.open({ nodeId, botId });
    return () => { alive.current = false; store.spacePolicies.close(); };
  }, [nodeId, botId, store]);
  const target = cards.find(({ item }) => item.libraryId === adding);
  const select = (chosen: SpacePolicyDraft) => {
    setMessage("");
    setDraft(target && !binding(chosen, target.item) ? bind(chosen, target.item) : chosen);
  };
  const name = (grant: BotSpacePolicyGrant | SpacePolicyDraft) => spaceDisplayName(spaces.items.find(s => s.spaceId === grant.spaceId) ?? grant);
  if (policies.status === "unsupported") return <Hint>当前平台未开放空间设置。</Hint>;
  if (policies.status === "error") return <><Hint>{policies.error}</Hint><ActionButton label="重试" onPress={() => void store.spacePolicies.refresh()} /></>;
  if (policies.status !== "ready" || policies.target?.botId !== botId || policies.target.nodeId !== nodeId) return <Hint>正在读取空间设置…</Hint>;
  if (!draft) return <>
    <ManagementGroup title={target ? `为「${target.title}」选择空间` : "选择空间"} hint="新授权仅适用于这个空间的私聊，群聊不会继承。">
      {policies.items.map(grant => <ManagementRow key={grant.spaceId} label={name(grant)} disabled={!grant.enabled || disabled}
        subtitle={`${grant.spaceId}${grant.enabled ? "" : " · 已停用"}${target && binding(draftFromGrant(grant), target.item) ? " · 已绑定" : ""}`}
        onPress={() => select(draftFromGrant(grant))} />)}
      {SPACE_POLICY_CREATABLE_KINDS.map(kind => <ManagementRow key={kind} label={`新建${spaceKindLabel(kind)}`} disabled={disabled}
        onPress={() => void store.spacePolicies.newSpaceId().then(id => select(newSpacePolicyDraft(kind, id)))} />)}
    </ManagementGroup>
  </>;
  const { spaceId } = draft;
  const isDefault = store.knowledge.getSnapshot().catalog?.defaultSpaceId === spaceId;
  const busy = disabled || policies.busy || waiting || saved;
  const grant = target && binding(draft, target.item);
  const firstSync = target?.item.provider === "obsidian" && grant?.actions.includes("sync") === true;
  const save = async () => {
    const owner = store.privateDraftOwner();
    const thread = store.knowledge.getSnapshot().threadId;
    const current = () => owner && owner === store.privateDraftOwner() && thread === store.knowledge.getSnapshot().threadId && store.knowledge.getSnapshot().hub;
    if (!current()) { setMessage("当前登录或连接已变化，请重新打开知识库。"); return; }
    setWaiting(true);
    if (!saved) {
      setMessage("正在保存空间授权…");
      const result = await store.spacePolicies.save(draft);
      if (!result.ok) { setWaiting(false); setMessage(result.message); return; }
      setSaved(true);
    }
    setMessage("授权已保存，正在核对节点策略…");
    // A signed policy can replace the connection and remount this modal. Only the original owner and topic may finish setup.
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (!saved) await Promise.race([store.pendingSpacesReconnect(), new Promise(resolve => { timer = setTimeout(resolve, 30_000); })]);
    clearTimeout(timer);
    const fresh = current() && await store.spaces.list();
    const applied = fresh && fresh.ok && fresh.value.some(s => s.spaceId === spaceId && s.revision > draft.expectedRevision);
    let list = applied && current() && await store.knowledge.list(spaceId);
    // The new space list can itself trigger a refresh of the same library views.
    if (list && !list.ok && list.code === "turn/cancelled" && current()) list = await store.knowledge.list(spaceId);
    if (!list || !list.ok || (grant && !list.value.some(row => row.libraryId === grant.resourceId && row.provider === grant.provider
      && (!firstSync || row.actions.includes("sync"))))) {
      setWaiting(false);
      setMessage("授权已保存，节点尚未确认。请稍后刷新核对。");
      return;
    }
    if (current() && firstSync && grant) {
      setMessage("正在拉取首份副本…");
      await store.knowledge.sync(spaceId, grant.resourceId);
    }
    if (alive.current && current()) onDone(spaceId, grant?.resourceId);
  };
  return <>
    <ManagementRow label={name(draft)} subtitle={draft.expectedRevision ? spaceId : "新空间 · 默认禁止外发"}
      value="更换" disabled={busy} onPress={() => { setDraft(undefined); setMessage(""); }} />
    {spaces.items.some(s => s.spaceId === spaceId) ? <ManagementRow label="设为默认空间" subtitle="立即生效，仅用于新建的空白私聊话题。"
      checked={isDefault} disabled={busy} onPress={() => void store.knowledge.setDefault(isDefault ? null : spaceId).then(res => {
        setMessage(res.ok ? "已更新默认空间" : res.message);
      })} /> : null}
    <Text accessibilityRole="header" style={text(fonts.title, { color: colors.text, weight: "700", marginTop: metrics.space.xs })}>可访问的知识库</Text>
    <KnowledgePermissions cards={cards} draft={draft} setDraft={setDraft} disabled={busy} />
    {message ? <Hint accessibilityLiveRegion="polite">{message}</Hint> : null}
    <ActionButton variant="primary" label={saved ? "刷新核对授权" : firstSync ? "保存授权并首次同步" : "保存空间授权"}
      disabled={disabled || waiting || policies.busy || !!(adding && !grant)} onPress={() => void save()} />
  </>;
}
