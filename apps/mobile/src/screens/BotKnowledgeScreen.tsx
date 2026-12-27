import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Alert, Modal, Pressable, Text, View } from "react-native";
import type { BotKnowledgeLibraryView, BotKnowledgeProvider } from "@dsh-mobile/protocol";
import type { BotStore } from "../store/bot-store.ts";
import { NOTION_MCP_NOT_DEDICATED_TEXT, describeKnowledgeLibrary, knowledgeCards, knowledgeProviderLabel,
  readableKnowledge, type KnowledgeCard, type KnowledgeNoteRef } from "../ui/codex/bot-knowledge-view.ts";
import { spaceDisplayName } from "../ui/codex/bot-space-view.ts";
import { PlusIcon, RefreshIcon, SlidersIcon } from "../ui/codex/icons.tsx";
import { ManagementGroup, ManagementIconButton, ManagementPage, ManagementRow } from "../ui/codex/ManagementPage.tsx";
import { ActionButton, Hint, text } from "../ui/codex/Primitives.tsx";
import { SearchField } from "../ui/codex/SearchField.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import { KnowledgeAccess, KnowledgeRegistration } from "./BotKnowledgeAccess.tsx";
import { KnowledgeBrand, KnowledgeCover, KnowledgeHeading, KnowledgePrimary } from "./BotKnowledgeArt.tsx";
import {
  FavoriteNotes, KnowledgeDirectory, KnowledgeReader, KnowledgeSearch, RecentNotes, knowledgeViewKey, useKnowledgeNotes,
} from "./BotKnowledgeNotes.tsx";
import { KnowledgeSettings, KnowledgeSync } from "./BotKnowledgeSync.tsx";

type LibraryTab = "notes" | "sync" | "settings";
type Route =
  | { page: "home" | "manage" | "add" | "recent" | "favorites" }
  | { page: "register"; provider: BotKnowledgeProvider }
  | { page: "access"; adding?: string }
  | { page: "library"; libraryId: string; spaceId: string; tab: LibraryTab; prefix?: string }
  | { page: "read"; note: KnowledgeNoteRef };

type Props = {
  store: BotStore; botName: string; canMutate: boolean; fromConnections?: boolean;
  initialSpaceId?: string; initialNote?: KnowledgeNoteRef; onClose: () => void; onBack: () => void;
  onNewTopicCitation?: (note: KnowledgeNoteRef & { title: string }) => void;
  onToast: (message: string, tone?: "info" | "success" | "warn" | "error") => void;
  libraryPanel: (view: BotKnowledgeLibraryView, writable?: boolean) => ReactNode;
};

export function BotKnowledgeScreen({ store, botName, canMutate, initialSpaceId, initialNote, onNewTopicCitation, onClose, onBack, onToast, libraryPanel, fromConnections }: Props) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const spaces = useSyncExternalStore(store.spaces.subscribe, store.spaces.getSnapshot);
  const knowledge = useSyncExternalStore(store.knowledge.subscribe, store.knowledge.getSnapshot);
  const context = store.getSnapshot().active?.context;
  const [stack, setStack] = useState<Route[]>(() => initialNote ? [{ page: "read", note: initialNote }] : [{ page: "home" }]);
  const [scope, setScope] = useState(initialSpaceId);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const [syncTick, setSyncTick] = useState(0);
  const notes = useKnowledgeNotes(store, knowledge.connKey!);
  const route = stack.at(-1)!;
  const go = (page: Route) => setStack(prev => [...prev, page]);
  const replace = (page: Route) => setStack(prev => [...prev.slice(0, -1), page]);
  const back = () => stack.length > 1 ? setStack(prev => prev.slice(0, -1)) : onBack();
  const access = () => go({ page: "access" });
  const add = () => go({ page: "add" });
  const retry = () => { setTick(value => value + 1); void store.spaces.list(); };
  const revisions = JSON.stringify(spaces.items.map(item => [item.spaceId, item.revision]));
  useEffect(() => {
    let current = true;
    setError("");
    void store.knowledge.catalog().then(result => { if (current && !result.ok) setError(result.message); });
    return () => { current = false; };
  }, [store, revisions, tick]);
  useEffect(() => {
    let current = true;
    void (async () => {
      for (const space of spaces.items) {
        if (!current) break;
        const result = await store.knowledge.list(space.spaceId);
        if (!result.ok && result.code === "permission/denied") break;
      }
    })();
    return () => { current = false; };
  }, [store, revisions, tick]);

  if (!context || !knowledge.hub || spaces.connKey !== knowledge.connKey || spaces.threadId !== knowledge.threadId) return null;
  const catalog = knowledge.catalog;
  const lists = spaces.items.map(entry => store.knowledge.libraries(entry.spaceId));
  const views = lists.flatMap(list => list?.loaded && !list.error ? list.items : []);
  const loading = spaces.loading || lists.some(list => !list || list.loading);
  const problem = error || spaces.error || lists.find(list => list?.error)?.error;
  const selected = spaces.selection?.spaceId ?? spaces.threadRoutes[knowledge.threadId!]?.spaceId;
  const all = knowledgeCards(catalog?.items ?? [], views, scope ?? selected);
  const legacy = views.filter(view => !all.some(card => card.views.includes(view)));
  const permitted = scope ? views.filter(v => v.spaceId === scope) : views;
  const cards = scope ? knowledgeCards(catalog?.items ?? [], permitted).filter(card => card.views.length) : all;
  const viewKey = JSON.stringify(permitted.map(knowledgeViewKey));
  const disabled = !canMutate || !!knowledge.busy;
  const spaceName = (spaceId: string) => {
    const name = spaceDisplayName(spaces.items.find(item => item.spaceId === spaceId));
    return spaces.items.filter(item => spaceDisplayName(item) === name).length > 1 ? `${name} · ${spaceId}` : name;
  };
  const open = (note: KnowledgeNoteRef) => go({ page: "read", note });
  const listProps = { store, cards, open };
  const current = (card: KnowledgeCard, view?: BotKnowledgeLibraryView) => {
    const live = store.knowledge.getSnapshot();
    const valid = store.getSnapshot().active?.context === context && live.hub && live.threadId === knowledge.threadId
      && live.connKey === knowledge.connKey && live.catalog?.items.some(row => row === card.item)
      && (!view || store.knowledge.library(view.spaceId, view.libraryId) === view);
    if (!valid) onToast("知识库或授权已变化，请重新核对。", "warn");
    return !!valid;
  };
  const forget = (card: KnowledgeCard) => {
    const { libraryId, revision } = card.item;
    Alert.alert(`移除「${card.title}」的登记？`, "将删除节点上的知识库登记和所存凭据，保留远端笔记。如果还有空间绑定，需先取消授权。", [
      { text: "取消", style: "cancel" }, { text: "移除登记", style: "destructive", onPress: () => {
        if (!current(card)) return;
        void store.knowledge.forget(libraryId, revision, { confirmed: true }).then(result => {
          onToast(result.ok ? "已移除知识库登记" : result.message, result.ok ? "success" : "error");
          if (result.ok || result.code !== "turn/cancelled") retry();
        });
      } },
    ]);
  };
  const openCard = (card: KnowledgeCard, tab?: LibraryTab) => {
    const view = card.views[0];
    if (!view) { go({ page: "access", adding: card.item.libraryId }); return; }
    go({ page: "library", libraryId: view.libraryId, spaceId: view.spaceId, tab: tab ?? (readableKnowledge(view) ? "notes" : "sync") });
  };
  const page = (title: string, body: ReactNode, trailing?: ReactNode, footer?: ReactNode) => (
    <ManagementPage key={JSON.stringify(route)} title={title} onBack={back} close={stack.length === 1}
      columns={false} plain trailing={trailing} footer={footer}>
      {problem ? <><Hint accessibilityLiveRegion="polite">{problem}</Hint><ActionButton label="重新读取" onPress={retry} /></> : null}
      {knowledge.error ? <Hint accessibilityLiveRegion="polite">{knowledge.error}</Hint> : null}
      {knowledge.notice ? <Hint accessibilityLiveRegion="polite">{knowledge.notice}</Hint> : null}
      {body}
    </ManagementPage>
  );
  const plus = <ManagementIconButton label="连接知识库" onPress={add} disabled={disabled}>
    <View style={{ backgroundColor: colors.accent, borderRadius: 19, width: 38, height: 38, justifyContent: "center", alignItems: "center" }}>
      <PlusIcon size={19} color={colors.accentInk} />
    </View>
  </ManagementIconButton>;
  const refresh = <ManagementIconButton label="刷新知识库" onPress={retry} disabled={disabled || spaces.loading}>
    <RefreshIcon size={18} color={colors.text} />
  </ManagementIconButton>;
  const render = () => {
    if (route.page === "access") return page("空间与授权", <KnowledgeAccess store={store} context={context} cards={all} adding={route.adding} disabled={disabled || !catalog}
      onDone={(spaceId, libraryId) => {
        setScope(undefined);
        setStack(libraryId ? [{ page: "home" }, { page: "library", tab: "sync", spaceId, libraryId }] : [{ page: "home" }]);
        onToast("空间授权已生效", "success");
      }} />);
    if (!catalog) return page("知识库", !problem && !knowledge.error ? <Hint>正在读取知识库…</Hint> : null, refresh);
    switch (route.page) {
      case "home": {
        const term = query.trim();
        let variant = 0;
        return page("知识库", <>
          {scope ? <ManagementRow label={spaceName(scope)} subtitle="仅显示当前空间的知识库" value="查看全部" onPress={() => setScope(undefined)} /> : null}
          <SearchField label="搜索笔记和文件夹" value={query} onChangeText={setQuery} />
          {term ? <KnowledgeSearch key={`${viewKey}:${term}`} {...listProps} scope={scope} query={term}
            openFolder={({ spaceId, libraryId, ref }) => go({ page: "library", tab: "notes", spaceId, libraryId, prefix: ref })} /> : <>
            <View style={{ gap: 10 }}>
              <KnowledgeHeading title={`我的知识库  ${cards.length}`} link="管理" onPress={() => go({ page: "manage" })} />
              {cards.map(card => <KnowledgeCover key={card.item.libraryId} card={card} view={card.views[0]} pending={loading}
                variant={card.item.provider === "obsidian" ? variant++ : 0} onPress={() => openCard(card)} />)}
              {!cards.length ? <Hint>{loading ? "正在核对空间授权…" : scope ? "此空间还没有可用的知识库。" : "点按右上角的加号，连接 Obsidian 或 Notion。"}</Hint> : null}
            </View>
            <View>
              <KnowledgeHeading title="最近查阅" link="全部" onPress={() => go({ page: "recent" })} />
              <RecentNotes {...listProps} notes={notes} limit={4} />
            </View>
            <ManagementRow label="我的收藏" onPress={() => go({ page: "favorites" })} />
          </>}
        </>, <>{refresh}{plus}</>);
      }
      case "recent": return page("最近查阅", <RecentNotes {...listProps} notes={notes} />);
      case "favorites": return page("我的收藏", <FavoriteNotes key={viewKey} {...listProps} notes={notes} />);
      case "manage": return page("管理知识库", <>
        <ManagementGroup title={botName}>
          <ManagementRow label="空间与授权" subtitle={catalog.defaultSpaceId ? `默认使用${spaceName(catalog.defaultSpaceId)}` : "设置默认空间和可访问的知识库"} onPress={access} />
          <ManagementRow label="我的收藏" onPress={() => go({ page: "favorites" })} />
        </ManagementGroup>
        {(["obsidian", "notion"] as const).map(provider => <ManagementGroup key={provider} title={knowledgeProviderLabel(provider)}>
          {all.filter(card => card.item.provider === provider).map(card => <View key={card.item.libraryId}>
            <ManagementRow leading={<KnowledgeBrand provider={provider} />} label={card.title} subtitle={[card.item.branch,
              card.views.length ? card.views.map(v => spaceName(v.spaceId)).join("、") : "待授权空间"].filter(Boolean).join(" · ")}
              onPress={() => openCard(card, "settings")} />
            {!card.item.managed && !card.views.length && !problem && spaces.loaded && lists.every(list => list?.loaded && !list.loading) ? (
              <ActionButton label="移除登记" accessibilityLabel={`移除登记 ${card.title}`} variant="danger" disabled={disabled} onPress={() => forget(card)} />
            ) : null}
          </View>)}
          <ManagementRow label={provider === "notion" ? "添加 Notion 连接" : "添加仓库"} disabled={disabled || (provider === "notion" && !catalog.notionAvailable)}
            onPress={() => go({ page: "register", provider })} />
        </ManagementGroup>)}
        {legacy.map(view => <ManagementGroup key={`${view.spaceId}:${view.libraryId}`} title={`已有连接 · ${spaceName(view.spaceId)}`}>
          {libraryPanel(view)}
        </ManagementGroup>)}
      </>, plus);
      case "add": return page("连接知识库", <>
        <ManagementGroup title={botName}>
          <ManagementRow label="Obsidian" leading={<KnowledgeBrand provider="obsidian" size={38} />} subtitle="添加独立的 Git 仓库"
            disabled={disabled} onPress={() => replace({ page: "register", provider: "obsidian" })} />
          <ManagementRow label="Notion" leading={<KnowledgeBrand provider="notion" size={38} />} disabled={disabled || !catalog.notionAvailable}
            subtitle={catalog.notionAvailable ? "选择可以访问的根页面" : "节点暂未配置专属授权"} onPress={() => replace({ page: "register", provider: "notion" })} />
        </ManagementGroup>
        <Hint>{NOTION_MCP_NOT_DEDICATED_TEXT}</Hint>
      </>);
      case "register": return page(`连接 ${knowledgeProviderLabel(route.provider)}`, <KnowledgeRegistration provider={route.provider} store={store}
        disabled={disabled} onRegistered={adding => replace({ page: "access", adding })} />);
      case "read": {
        const { note } = route;
        const card = all.find(entry => entry.item.libraryId === note.libraryId);
        const view = card?.views.find(row => row.spaceId === note.spaceId);
        if (!card || !readableKnowledge(view)) return page("阅读笔记", <Hint>{loading ? "正在核对访问权限…" : "当前无法读取这篇笔记，请检查空间和知识库授权。"}</Hint>, refresh);
        return <KnowledgeReader key={knowledgeViewKey(view) + JSON.stringify(note)} store={store} title={card.title} view={view} note={note} notes={notes} back={back}
          library={() => replace({ page: "library", tab: "notes", libraryId: note.libraryId, spaceId: note.spaceId })}
          cite={fromConnections || !canMutate ? undefined : title => {
            if (onNewTopicCitation && store.knowledgeSpace() !== note.spaceId) {
              Alert.alert("新建话题并引用？", `这篇笔记属于「${spaceName(note.spaceId)}」。将在该空间新建话题并把引用放入草稿，原话题保持不变。`, [
                { text: "取消", style: "cancel" }, { text: "新建话题并引用", onPress: () => {
                  if (current(card, view)) onNewTopicCitation({ ...note, title });
                } },
              ]);
              return;
            }
            const result = store.knowledge.cite(note.spaceId, note.libraryId, note.ref, title);
            if (result.ok) onClose(); else onToast(result.message, "warn");
          }} />;
      }
      case "library": {
        const card = all.find(entry => entry.item.libraryId === route.libraryId);
        const view = card?.views.find(row => row.spaceId === route.spaceId);
        if (!card || !view) return page("知识库", <Hint>{loading ? "正在核对访问权限…" : "库或空间授权已变化，请返回知识库检查。"}</Hint>, refresh);
        const git = view.provider === "obsidian";
        const props = { store, view, item: card.item, onToast, disabled, current: () => current(card, view) };
        const sync = () => void store.knowledge.sync(view.spaceId, view.libraryId).then(result => {
          if (!result.ok) onToast(result.message, "error");
          setSyncTick(value => value + 1);
        });
        const tabs = [["notes", "笔记"], ["sync", git ? "同步" : "授权范围"], ["settings", "设置"]] as const;
        const syncAvailable = route.tab === "sync" && git && view.actions.includes("sync");
        return page(card.title, <>
          <View accessibilityRole="tablist" style={{ flexDirection: "row", borderBottomWidth: 1, borderBottomColor: colors.hairline }}>
            {tabs.map(([tab, label]) => <Pressable key={tab} accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{ selected: tab === route.tab }}
              onPress={() => replace({ ...route, tab, prefix: undefined })} style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12,
                borderBottomWidth: 3, borderBottomColor: tab === route.tab ? colors.replyActionInk : "transparent" }}>
              <Text style={text(fonts.title, { color: tab === route.tab ? colors.replyActionInk : colors.textSecondary, weight: "700" })}>{label}</Text>
            </Pressable>)}
          </View>
          {card.views.length > 1 ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.xs }}>
            {card.views.map(row => <ActionButton key={row.spaceId} label={spaceName(row.spaceId)} variant={view === row ? "primary" : "secondary"}
              onPress={() => replace({ ...route, spaceId: row.spaceId, prefix: undefined })} />)}
          </View> : <Hint>{spaceName(view.spaceId)}</Hint>}
          {route.tab === "notes" ? readableKnowledge(view) ? <KnowledgeDirectory key={`${tick}:${knowledgeViewKey(view)}`} store={store} cards={[card]} view={view}
            open={open} prefix={route.prefix} folder={prefix => go({ ...route, prefix })} favorites={() => go({ page: "favorites" })} />
            : <Hint>{describeKnowledgeLibrary(view).detail}</Hint> : null}
          {route.tab === "sync" ? git ? <KnowledgeSync key={knowledgeViewKey(view)} {...props} refresh={syncTick + tick} />
            : libraryPanel(view, card.item.mode === "bot") : null}
          {route.tab === "settings" ? <KnowledgeSettings {...props} onAccess={access} onDisconnect={() => {
            setStack([{ page: "home" }]); retry();
          }} /> : null}
        </>, <>{refresh}<ManagementIconButton label="空间与授权" onPress={access}><SlidersIcon color={colors.text} size={20} /></ManagementIconButton></>,
        syncAvailable ? <KnowledgePrimary disabled={disabled} onPress={sync} label={knowledge.busy === `sync:${view.libraryId}` ? "正在校验副本…" : "同步 Bot 副本"} /> : null);
      }
    }
  };
  return <Modal visible animationType="slide" statusBarTranslucent navigationBarTranslucent onRequestClose={back}>
    <KeyboardViewport>{render()}</KeyboardViewport>
  </Modal>;
}
