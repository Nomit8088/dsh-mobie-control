/**
 * P6/P7 owner management for one connected personal Bot: spaces (aliases), memory by level (global, per space,
 * unclassified legacy) with batch classification and undo, and knowledge libraries per space. All logic lives in
 * `BotStore.spaces` / `BotStore.knowledge`; this screen only renders their snapshots and forwards explicit taps.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { Alert, Linking, Modal, Pressable, Text, TextInput, View } from "react-native";
import { BOT_KNOWLEDGE_TEMPLATES, type BotKnowledgeLibraryView, type BotKnowledgeTemplate, type BotSpaceMemoryListLevel } from "@dsh-mobile/protocol";
import type { BotStore } from "../store/bot-store.ts";
import {
  KNOWLEDGE_ACTION_LABELS,
  KNOWLEDGE_TEMPLATE_LABELS,
  NOTION_MCP_NOT_DEDICATED_TEXT,
  describeKnowledgeLibrary,
  type KnowledgeNoteRef,
} from "../ui/codex/bot-knowledge-view.ts";
import {
  SPACE_MEMORY_LEVEL_HINTS,
  SPACE_MEMORY_LEVEL_TITLES,
  batchView,
  classifyPreviewView,
  spaceDisplayName,
  spaceKindLabel,
  spaceMemoryRow,
} from "../ui/codex/bot-space-view.ts";
import type { BotTaskTone } from "../ui/codex/bot-task-view.ts";
import { CodexSegmented } from "../ui/codex/Controls.tsx";
import { ManagementGroup, ManagementPage, ManagementRow } from "../ui/codex/ManagementPage.tsx";
import { ActionButton, Badge, Card, Hint, text, type BadgeTone } from "../ui/codex/Primitives.tsx";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { BotKnowledgeScreen } from "./BotKnowledgeScreen.tsx";

type Tab = "spaces" | "memory" | "knowledge";

export function badgeTone(tone: BotTaskTone): BadgeTone {
  return tone === "neutral" ? "idle" : tone;
}

export function BotSpacesScreen({ visible, store, botName, initialTab = "spaces", initialSpaceId, initialNote, canMutate, onClose, onToast, fromConnections, onNewTopicCitation }: {
  visible: boolean;
  store: BotStore;
  botName: string;
  initialTab?: Tab;
  initialSpaceId?: string;
  initialNote?: KnowledgeNoteRef;
  onNewTopicCitation?: (note: KnowledgeNoteRef & { title: string }) => void;
  fromConnections?: boolean;
  canMutate: boolean;
  onClose: () => void;
  onToast: (message: string, tone?: "info" | "success" | "warn" | "error") => void;
}) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const { reduceMotion } = useTheme();
  useEffect(() => { if (visible) setTab(initialTab); }, [initialTab, visible]);
  const spaces = useSyncExternalStore(store.spaces.subscribe, store.spaces.getSnapshot);
  const knowledge = useSyncExternalStore(store.knowledge.subscribe, store.knowledge.getSnapshot);
  if (visible && tab === "knowledge" && knowledge.hub && knowledge.supported && spaces.supported) {
    return <BotKnowledgeScreen key={JSON.stringify([knowledge.connKey, knowledge.threadId])} store={store} botName={botName}
      initialSpaceId={initialSpaceId} initialNote={initialNote} onNewTopicCitation={onNewTopicCitation} fromConnections={fromConnections} canMutate={canMutate}
      onClose={onClose} onBack={initialTab === "knowledge" ? onClose : () => setTab("spaces")} onToast={onToast}
      libraryPanel={(view, writable) => <LibraryCard key={`${view.spaceId}:${view.libraryId}`} store={store} spaceId={view.spaceId}
        view={view} canMutate={canMutate} onToast={onToast} hub={writable === undefined ? undefined : { writable }} />} />;
  }
  const tabs = [
    { value: "spaces" as const, label: "空间" },
    { value: "memory" as const, label: "记忆" },
    ...(spaces.knowledge ? [{ value: "knowledge" as const, label: "知识库" }] : []),
  ];
  return (
    <Modal visible={visible} animationType={reduceMotion ? "none" : "slide"} onRequestClose={onClose}>
      <ManagementPage title={`${botName} · 空间`} onBack={onClose} close columns={false}>
        {!spaces.supported ? <Hint>当前节点未启用空间，聊天按原方式进行。</Hint> : <>
          <CodexSegmented options={tabs} value={tab} onChange={setTab} accessibilityLabel="空间管理分栏" />
          {spaces.error ? <Hint accessibilityLiveRegion="polite">{spaces.error}</Hint> : null}
          {tab === "spaces" ? <SpacesTab store={store} canMutate={canMutate} onToast={onToast} /> : null}
          {tab === "memory" ? <MemoryTab store={store} canMutate={canMutate} onToast={onToast} /> : null}
          {visible && tab === "knowledge" && knowledge.supported && !knowledge.hub ? <KnowledgeTab store={store} canMutate={canMutate} onToast={onToast} /> : null}
        </>}
      </ManagementPage>
    </Modal>
  );
}

type TabProps = { store: BotStore; canMutate: boolean; onToast: (message: string, tone?: "info" | "success" | "warn" | "error") => void };

function SpacesTab({ store, canMutate, onToast }: TabProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const spaces = useSyncExternalStore(store.spaces.subscribe, store.spaces.getSnapshot);
  const [editing, setEditing] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  return <>
    <ManagementGroup title="本 Bot 可用的空间" hint="空间由账号授权决定；这里只能修改你自己看到的别名。关联资源在「Bot 设置 · 空间与资源」中调整。">
      {spaces.items.length === 0 ? <ManagementRow label={spaces.loading ? "正在读取…" : "暂无可用空间"} /> : null}
      {spaces.items.map(item => (
        <ManagementRow key={item.spaceId} label={spaceDisplayName(item)}
          subtitle={`${spaceKindLabel(item.kind)} · ${item.egress ? "允许确认后外发" : "禁止外发"}`}
          onPress={canMutate ? () => { setEditing(item.spaceId); setLabel(item.label ?? ""); } : undefined} />
      ))}
    </ManagementGroup>
    {editing ? (
      <Card style={{ gap: metrics.space.sm }}>
        <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>空间别名</Text>
        <TextInput accessibilityLabel="空间别名" value={label} onChangeText={setLabel} maxLength={80}
          style={text(fonts.body, { color: colors.text, borderWidth: 1, borderColor: colors.border, borderRadius: metrics.radius.card, padding: metrics.space.sm })} />
        <View style={{ flexDirection: "row", gap: metrics.space.sm }}>
          <ActionButton label="保存" variant="primary" disabled={spaces.labelBusy !== null} onPress={() => {
            const spaceId = editing;
            void store.spaces.configureLabel(spaceId, label).then(res => {
              onToast(res.ok ? "已保存别名" : res.message, res.ok ? "success" : "error");
              if (res.ok) setEditing(null);
            });
          }} />
          <ActionButton label="取消" onPress={() => setEditing(null)} />
        </View>
      </Card>
    ) : null}
    <ActionButton label={spaces.loading ? "正在刷新…" : "刷新"} disabled={spaces.loading} onPress={() => void store.spaces.list()} />
  </>;
}

function MemoryTab({ store, canMutate, onToast }: TabProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const spaces = useSyncExternalStore(store.spaces.subscribe, store.spaces.getSnapshot);
  const [level, setLevel] = useState<BotSpaceMemoryListLevel>("unclassified");
  const [spaceId, setSpaceId] = useState<string | undefined>(undefined);
  const activeSpace = level === "space" ? (spaceId ?? spaces.items[0]?.spaceId) : undefined;
  const list = store.spaces.memoryList(level, activeSpace);
  const memory = spaces.memory;
  useEffect(() => {
    if (level === "space" && !activeSpace) return;
    void store.spaces.loadMemory(level, activeSpace);
  }, [activeSpace, level, store, spaces.connKey, spaces.threadId]);
  const preview = memory.preview ? classifyPreviewView(memory.preview, spaces.items) : null;
  const report = (res: { ok: boolean; message?: string }, done: string) => onToast(res.ok ? done : (res.message ?? "操作失败"), res.ok ? "success" : "error");
  return <>
    <CodexSegmented accessibilityLabel="记忆层级" value={level} onChange={setLevel} options={[
      { value: "unclassified", label: SPACE_MEMORY_LEVEL_TITLES.unclassified },
      { value: "space", label: SPACE_MEMORY_LEVEL_TITLES.space },
      { value: "global", label: SPACE_MEMORY_LEVEL_TITLES.global },
    ]} />
    <Hint>{SPACE_MEMORY_LEVEL_HINTS[level]}</Hint>
    {level === "space" ? (
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.xs }}>
        {spaces.items.map(item => (
          <ActionButton key={item.spaceId} size="sm" label={spaceDisplayName(item)}
            variant={item.spaceId === activeSpace ? "primary" : "secondary"} onPress={() => setSpaceId(item.spaceId)} />
        ))}
      </View>
    ) : null}
    <ManagementGroup title={list ? `共 ${list.total} 条` : undefined}>
      {!list || (!list.loaded && list.loading) ? <ManagementRow label="正在读取…" /> : null}
      {list?.error ? <ManagementRow label={list.error} /> : null}
      {list?.loaded && list.items.length === 0 ? <ManagementRow label="暂无记忆" /> : null}
      {(list?.items ?? []).map(entry => {
        const row = spaceMemoryRow(entry);
        const selected = memory.selected.includes(entry.memoryId);
        return level === "unclassified" ? (
          <ManagementRow key={entry.memoryId} label={row.title} subtitle={row.meta} chevron={false}
            accessibilityLabel={`${selected ? "取消选择" : "选择"}：${row.title}`}
            value={<Badge label={selected ? "已选" : "选择"} tone={selected ? "online" : "idle"} />}
            onPress={canMutate ? () => store.spaces.toggleMemory(entry.memoryId) : undefined} />
        ) : (
          <ManagementRow key={entry.memoryId} label={row.title} subtitle={row.meta} chevron={false}
            value={canMutate ? <ActionButton size="sm" variant="danger" label="删除" onPress={() => {
              Alert.alert("删除这条记忆？", row.title, [
                { text: "取消", style: "cancel" },
                { text: "删除", style: "destructive", onPress: () => void store.spaces.deleteMemory(entry, { confirmed: true }).then(res => report(res, "已删除")) },
              ]);
            }} /> : undefined} />
        );
      })}
    </ManagementGroup>
    {list?.loaded && list.items.length < list.total ? (
      <ActionButton label="加载更多" disabled={list.loading} onPress={() => void store.spaces.loadMemory(level, activeSpace, { more: true })} />
    ) : null}

    {level === "unclassified" && canMutate ? (
      <Card style={{ gap: metrics.space.sm }}>
        <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>{`已选 ${memory.selected.length} 条`}</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.xs }}>
          <ActionButton size="sm" label="全选本页" onPress={() => store.spaces.selectMemories((list?.items ?? []).map(entry => entry.memoryId))} />
          <ActionButton size="sm" label="清空选择" onPress={() => store.spaces.selectMemories([])} />
        </View>
        <Text style={text(fonts.micro, { color: colors.textSecondary })}>归类到：</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.xs }}>
          {spaces.items.map(item => (
            <ActionButton key={item.spaceId} size="sm" label={spaceDisplayName(item)} disabled={memory.selected.length === 0}
              onPress={() => void store.spaces.previewClassify({ level: "space", spaceId: item.spaceId }).then(res => { if (!res.ok) onToast(res.message, "warn"); })} />
          ))}
          <ActionButton size="sm" label="提升为全局…" disabled={memory.selected.length === 0}
            onPress={() => void store.spaces.previewClassify({ level: "global" }).then(res => { if (!res.ok) onToast(res.message, "warn"); })} />
        </View>
      </Card>
    ) : null}

    {preview && memory.preview ? (
      <Card style={{ gap: metrics.space.sm, borderColor: colors.warn }}>
        <Text accessibilityRole="header" style={text(fonts.body, { color: colors.text, weight: "600" })}>{preview.title}</Text>
        {preview.lines.map((line, index) => (
          <Text key={memory.preview!.entries[index]!.memoryId} style={text(fonts.small, { color: colors.textSecondary })}>{`· ${line}`}</Text>
        ))}
        {preview.warning ? <Text style={text(fonts.small, { color: colors.warn })}>{preview.warning}</Text> : null}
        <View style={{ flexDirection: "row", gap: metrics.space.sm }}>
          <ActionButton label={preview.confirmLabel} variant="primary" disabled={memory.busy !== null}
            onPress={() => void store.spaces.confirmClassify(memory.preview!.batchId, { confirmed: true }).then(res => report(res, "已归类"))} />
          {!memory.preview.unknown ? <ActionButton label="取消" onPress={() => store.spaces.cancelClassify()} /> : null}
        </View>
      </Card>
    ) : null}

    {memory.batches.length > 0 ? (
      <ManagementGroup title="最近的归类">
        {memory.batches.map(batch => {
          const view = batchView(batch, spaces.items);
          return <ManagementRow key={batch.batchId} label={view.text} chevron={false}
            value={view.canUndo && canMutate ? <ActionButton size="sm" label="撤回" disabled={memory.busy !== null}
              onPress={() => void store.spaces.undoBatch(batch.batchId).then(res => report(res, "已撤回"))} /> : undefined} />;
        })}
      </ManagementGroup>
    ) : null}
    {memory.error ? <Hint accessibilityLiveRegion="polite">{memory.error}</Hint> : null}
  </>;
}

function KnowledgeTab({ store, canMutate, onToast }: TabProps) {
  const spaces = useSyncExternalStore(store.spaces.subscribe, store.spaces.getSnapshot);
  const knowledge = useSyncExternalStore(store.knowledge.subscribe, store.knowledge.getSnapshot);
  const [spaceId, setSpaceId] = useState<string | undefined>(undefined);
  const active = spaces.items.find(item => item.spaceId === spaceId) ?? spaces.items[0];
  const libraries = active ? store.knowledge.libraries(active.spaceId) : null;
  useEffect(() => {
    if (active) void store.knowledge.list(active.spaceId);
  }, [active?.spaceId, active?.revision, store, spaces.connKey, spaces.threadId]);
  return <>
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.xs }}>
      {spaces.items.map(item => (
        <ActionButton key={item.spaceId} size="sm" label={spaceDisplayName(item)}
          variant={item.spaceId === active?.spaceId ? "primary" : "secondary"} onPress={() => setSpaceId(item.spaceId)} />
      ))}
    </View>
    {active?.kind === "personal" ? <Hint>{NOTION_MCP_NOT_DEDICATED_TEXT}</Hint> : null}
    {knowledge.notice ? <Hint accessibilityLiveRegion="polite">{knowledge.notice}</Hint> : null}
    {knowledge.error ? <Hint accessibilityLiveRegion="polite">{knowledge.error}</Hint> : null}
    {libraries?.error ? <Hint>{libraries.error}</Hint> : null}
    {libraries?.loaded && libraries.items.length === 0 ? <Hint>此空间未绑定知识库。</Hint> : null}
    {active ? (libraries?.items ?? []).map(view => (
      <LibraryCard key={view.libraryId} store={store} spaceId={active.spaceId} view={view} canMutate={canMutate} onToast={onToast} />
    )) : null}
  </>;
}

function LibraryCard({ store, spaceId, view, canMutate, onToast, hub }: TabProps & {
  spaceId: string; view: BotKnowledgeLibraryView; hub?: { writable: boolean };
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const knowledge = useSyncExternalStore(store.knowledge.subscribe, store.knowledge.getSnapshot);
  const [queryText, setQueryText] = useState("");
  const [showQuery, setShowQuery] = useState(false);
  const [templateParent, setTemplateParent] = useState<string | null>(null);
  const presentation = describeKnowledgeLibrary(view);
  const busy = knowledge.busy !== null;
  const roots = knowledge.roots?.spaceId === spaceId && knowledge.roots.libraryId === view.libraryId ? knowledge.roots : null;
  const query = knowledge.query?.spaceId === spaceId && knowledge.query.libraryId === view.libraryId ? knowledge.query : null;
  const template = knowledge.template?.spaceId === spaceId && knowledge.template.libraryId === view.libraryId ? knowledge.template : null;
  const manage = view.actions.includes("manage");
  const actions = !hub ? presentation.actions : presentation.actions.filter(action => manage && action !== "disconnect" && action !== "query"
    && (action !== "template" || hub.writable));
  const fail = (res: { ok: boolean; message?: string }) => { if (!res.ok && res.message) onToast(res.message, "error"); };

  const run = (action: (typeof presentation.actions)[number]) => {
    switch (action) {
      case "connect":
        void store.knowledge.connect(spaceId, view.libraryId).then(res => {
          if (res.ok) void Linking.openURL(res.value.authUrl).catch(() => onToast("无法打开浏览器", "error"));
          else fail(res);
        });
        return;
      case "roots":
        void store.knowledge.loadRoots(spaceId, view.libraryId).then(fail);
        return;
      case "disconnect":
        Alert.alert("断开此知识库？", "断开后 Bot 不再读取或写入此库。", [
          { text: "取消", style: "cancel" },
          { text: "断开", style: "destructive", onPress: () => {
            if (store.knowledge.library(spaceId, view.libraryId) !== view) return;
            void store.knowledge.disconnect(spaceId, view.libraryId, { confirmed: true }).then(fail);
          } },
        ]);
        return;
      case "sync":
        void store.knowledge.sync(spaceId, view.libraryId).then(fail);
        return;
      case "query":
        setShowQuery(value => !value);
        return;
      case "template":
        setTemplateParent(view.roots?.[0]?.rootId ?? null);
        return;
    }
  };

  return (
    <Card style={{ gap: metrics.space.sm }} >
      <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
        <Text accessibilityLabel={hub ? undefined : presentation.accessibilityLabel} style={text(fonts.body, { color: colors.text, weight: "600", flex: 1 })}>{hub ? `Notion · 已选择 ${view.roots?.length ?? 0} 个根页面` : presentation.title}</Text>
        <Badge label={presentation.label} tone={badgeTone(presentation.tone)} />
      </View>
      {presentation.detail ? <Text style={text(fonts.small, { color: colors.textSecondary })}>{presentation.detail}</Text> : null}
      {hub ? <>
        {(view.roots ?? []).map(root => <ManagementRow key={root.rootId} label={root.title || root.rootId} subtitle={root.rootId} />)}
        <Hint>授权此库的空间共用所选根页面及其子页面。每次打开笔记都会重新核对访问权限。</Hint>
        {!manage ? <Hint>管理根页需要当前空间授予管理权限。</Hint> : null}
      </> : presentation.roots ? <Text style={text(fonts.small, { color: colors.textSecondary })}>{presentation.roots}</Text> : null}
      {canMutate ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.xs }}>
          {actions.map(action => (
            <ActionButton key={action} size="sm" label={KNOWLEDGE_ACTION_LABELS[action]} disabled={busy}
              variant={action === "disconnect" ? "danger" : "secondary"} onPress={() => run(action)} />
          ))}
        </View>
      ) : null}

      {roots && canMutate && (!hub || manage) ? (
        <View style={{ gap: metrics.space.xs }}>
          <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>{`选择允许访问的根页 · 已选 ${roots.selected.length} 项`}</Text>
          {roots.loading ? <Hint>正在读取可选页面…</Hint> : !roots.items.length && !roots.error ? <Hint>还没有可选页面，请检查 Notion 共享范围。</Hint> : null}
          {roots.items.map(root => {
            const selected = roots.selected.includes(root.rootId);
            return (
              <Pressable key={root.rootId} accessibilityRole="checkbox" accessibilityState={{ checked: selected }}
                disabled={busy || roots.loading} onPress={() => store.knowledge.toggleRoot(root.rootId)}
                style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, minHeight: 44 }}>
                <Badge label={selected ? "已选" : "未选"} tone={selected ? "online" : "idle"} />
                <Text style={text(fonts.small, { color: colors.text, flex: 1 })}>{root.title ? `${root.title} · ${root.rootId}` : root.rootId}</Text>
              </Pressable>
            );
          })}
          {roots.error ? <Hint>{roots.error}</Hint> : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.xs }}>
            {roots.nextCursor ? <ActionButton size="sm" label="加载更多" disabled={roots.loading}
              onPress={() => void store.knowledge.loadRoots(spaceId, view.libraryId, { more: true }).then(fail)} /> : null}
            <ActionButton size="sm" variant="primary" label="保存根页" disabled={busy || roots.loading || roots.selected.length === 0}
              onPress={() => void store.knowledge.selectRoots(spaceId, view.libraryId).then(fail)} />
          </View>
        </View>
      ) : null}

      {showQuery ? (
        <View style={{ gap: metrics.space.xs }}>
          <TextInput accessibilityLabel="查询知识库" value={queryText} onChangeText={setQueryText} placeholder="输入关键词"
            placeholderTextColor={colors.textTertiary} maxLength={512}
            style={text(fonts.body, { color: colors.text, borderWidth: 1, borderColor: colors.border, borderRadius: metrics.radius.card, padding: metrics.space.sm })} />
          <ActionButton size="sm" label={query?.loading ? "正在查询…" : "查询"} disabled={!queryText.trim() || query?.loading === true}
            onPress={() => void store.knowledge.query(spaceId, view.libraryId, { query: queryText }).then(fail)} />
          {query?.result ? <>
            <Hint>{query.result.freshness === "stale" ? "以下为上次同步的内容，可能已过期。" : "以下为最新内容。"}</Hint>
            {query.result.items.map(item => (
              <View key={item.ref} style={{ gap: 2 }}>
                <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>{item.title || item.ref}</Text>
                {item.snippet ? <Text style={text(fonts.micro, { color: colors.textSecondary })}>{item.snippet}</Text> : null}
              </View>
            ))}
            {query.result.items.length === 0 ? <Hint>没有找到匹配的内容。</Hint> : null}
          </> : null}
          {query?.error ? <Hint>{query.error}</Hint> : null}
        </View>
      ) : null}

      {canMutate && actions.includes("template") && (templateParent !== null || template) ? (
        <TemplatePanel store={store} spaceId={spaceId} view={view} parentId={templateParent} onDone={() => setTemplateParent(null)} onToast={onToast} />
      ) : null}
    </Card>
  );
}

function TemplatePanel({ store, spaceId, view, parentId, onDone, onToast }: {
  store: BotStore; spaceId: string; view: BotKnowledgeLibraryView; parentId: string | null; onDone: () => void;
  onToast: TabProps["onToast"];
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const knowledge = useSyncExternalStore(store.knowledge.subscribe, store.knowledge.getSnapshot);
  const [parent, setParent] = useState(parentId ?? view.roots?.[0]?.rootId ?? "");
  const template = knowledge.template?.spaceId === spaceId && knowledge.template.libraryId === view.libraryId ? knowledge.template : null;
  if (!template) {
    return (
      <View style={{ gap: metrics.space.xs }}>
        <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>在哪个根页下创建模板</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.xs }}>
          {(view.roots ?? []).map(root => (
            <ActionButton key={root.rootId} size="sm" label={root.title ? `${root.title} · ${root.rootId}` : root.rootId}
              variant={root.rootId === parent ? "primary" : "secondary"} onPress={() => setParent(root.rootId)} />
          ))}
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.xs }}>
          {BOT_KNOWLEDGE_TEMPLATES.map((kind: BotKnowledgeTemplate) => (
            <ActionButton key={kind} size="sm" label={`预览「${KNOWLEDGE_TEMPLATE_LABELS[kind]}」`} disabled={!view.roots?.some(root => root.rootId === parent)}
              onPress={() => void store.knowledge.previewTemplate(spaceId, view.libraryId, parent, kind).then(res => {
                if (!res.ok) onToast(res.message, "error");
              })} />
          ))}
          <ActionButton size="sm" label="关闭" onPress={onDone} />
        </View>
      </View>
    );
  }
  const decided = template.state !== "pending";
  return (
    <View style={{ gap: metrics.space.xs }}>
      <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>将创建以下页面（确认前不会写入）</Text>
      <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>{template.preview.title}</Text>
      <Text selectable style={text(fonts.small, { color: colors.textSecondary })}>{template.preview.text}</Text>
      {template.error ? <Hint>{template.error}</Hint> : null}
      {decided ? (
        <>
          <Hint>{template.state === "written" ? "已创建。" : template.state === "cancelled" ? "已取消，未创建任何页面。" : "结果未知，同一预览不会再次提交。"}</Hint>
          <ActionButton size="sm" label="完成" onPress={() => { store.knowledge.clearTemplate(); onDone(); }} />
        </>
      ) : (
        <View style={{ flexDirection: "row", gap: metrics.space.sm }}>
          <ActionButton size="sm" variant="primary" label="确认创建" disabled={template.busy}
            onPress={() => void store.knowledge.confirmTemplate(template.preview.previewId, "approve", { confirmed: true })} />
          <ActionButton size="sm" label="取消" disabled={template.busy}
            onPress={() => void store.knowledge.confirmTemplate(template.preview.previewId, "cancel")} />
        </View>
      )}
    </View>
  );
}
