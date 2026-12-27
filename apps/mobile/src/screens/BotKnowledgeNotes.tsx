import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import type { BotKnowledgeBrowseResponse, BotKnowledgeItem, BotKnowledgeLibraryView } from "@dsh-mobile/protocol";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import type { BotStore } from "../store/bot-store.ts";
import {
  knowledgeFavoritesKey, knowledgeNoteKey, readKnowledgeFavorites, readableKnowledge, type KnowledgeCard, type KnowledgeNoteRef,
} from "../ui/codex/bot-knowledge-view.ts";
import { spaceDisplayName } from "../ui/codex/bot-space-view.ts";
import { formatLocalDateTime } from "../ui/codex/bot-ui-helpers.ts";
import { FileIcon, FolderIcon } from "../ui/codex/icons.tsx";
import { ManagementIconButton, ManagementPage, ManagementRow } from "../ui/codex/ManagementPage.tsx";
import { MarkdownBlock } from "../ui/codex/MarkdownBlock.tsx";
import { ActionButton, Hint, text } from "../ui/codex/Primitives.tsx";
import { SearchField } from "../ui/codex/SearchField.tsx";
import { useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { KnowledgeBrand, KnowledgeHeading, KnowledgePrimary } from "./BotKnowledgeArt.tsx";

interface RecentNote extends KnowledgeNoteRef { title: string; at: number; binding: string }
const history = new WeakMap<BotStore, { scope: string; notes: RecentNote[] }>();

export function knowledgeViewKey(view: BotKnowledgeLibraryView) {
  return JSON.stringify([view.spaceId, view.libraryId, view.revision, view.provider, view.actions, view.state,
    view.roots?.map(page => page.rootId), view.lastSyncedAt]);
}

export function useKnowledgeNotes(store: BotStore, scope: string) {
  const settings = useAppStore(state => state.deps.settingsStore);
  const session = useAppStore(state => state.deps.platformAccount)?.getAuthorizedSession();
  const context = store.getSnapshot().active?.context;
  const key = session && context && context.accountId === session.accountId ? knowledgeFavoritesKey(session, context) : null;
  const [favorites, setFavorites] = useState<KnowledgeNoteRef[]>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let current = true;
    if (key) void settings.get(key).then(readKnowledgeFavorites).then(rows => {
      if (current) setFavorites(rows);
    }).catch(() => { if (current) setError("无法读取本机收藏。请稍后重新打开知识库。"); });
    return () => { current = false; };
  }, [settings, key]);
  const toggle = async (note: KnowledgeNoteRef) => {
    if (!key || busy || !favorites) return;
    const rest = favorites.filter(other => knowledgeNoteKey(other) !== knowledgeNoteKey(note));
    const next = rest.length < favorites.length ? rest : [{ spaceId: note.spaceId, libraryId: note.libraryId, ref: note.ref }, ...rest];
    setBusy(true);
    try {
      await settings.set(key, JSON.stringify(next));
      setFavorites(next);
      setError("");
    } catch { setError("未能保存本机收藏，请重试。"); }
    finally { setBusy(false); }
  };
  const recent = history.get(store);
  const records = recent?.scope === scope ? recent.notes : [];
  const remember = (note: RecentNote) => {
    history.set(store, { scope, notes: [note, ...records.filter(row => knowledgeNoteKey(row) !== knowledgeNoteKey(note))].slice(0, 30) });
  };
  return { favorites, error, toggle, busy, records, remember };
}

type Notes = ReturnType<typeof useKnowledgeNotes>;
type ListProps = { store: BotStore; cards: KnowledgeCard[]; open: (ref: KnowledgeNoteRef) => void };

function NoteRow({ note, cards, open, store, stale, sub }: ListProps & {
  note: KnowledgeNoteRef & { title: string }; stale?: boolean; sub?: string;
}) {
  const colors = useCodexColors();
  const card = cards.find(row => row.item.libraryId === note.libraryId);
  const view = card?.views.find(v => v.spaceId === note.spaceId);
  if (!card || !readableKnowledge(view)) return null;
  const space = store.spaces.getSnapshot().items.find(item => item.spaceId === note.spaceId);
  return <ManagementRow label={note.title || note.ref} subtitle={[card.title, spaceDisplayName(space), note.ref, stale ? "可能过期" : ""].filter(Boolean).join(" · ")}
    value={sub} chevron={false} leading={<View style={{ width: 38, height: 38, alignItems: "center", justifyContent: "center", borderRadius: 12,
      backgroundColor: view.provider === "notion" ? colors.v2Sand : colors.v2Tint }}>
      <FileIcon size={19} color={view.provider === "notion" ? colors.v2Amber : colors.replyActionInk} />
    </View>} onPress={() => open({ spaceId: note.spaceId, libraryId: note.libraryId, ref: note.ref })} />;
}

export function RecentNotes(props: ListProps & { notes: Notes; limit?: number }) {
  const visible = props.notes.records.filter(note => props.cards.some(card => card.item.libraryId === note.libraryId
    && card.views.some(view => readableKnowledge(view) && knowledgeViewKey(view) === note.binding)));
  return <View>{visible.length ? visible.slice(0, props.limit).map(note => <NoteRow key={knowledgeNoteKey(note)} {...props} note={note}
    sub={formatLocalDateTime(note.at)} />) : <Hint>最近打开的笔记会显示在这里。</Hint>}</View>;
}

export function FavoriteNotes(props: ListProps & { notes: Notes }) {
  const [count, setCount] = useState(8);
  const [titles, setTitles] = useState<Record<string, string | null>>({});
  const { favorites, error } = props.notes;
  const visible = (favorites ?? []).filter(note => props.cards.some(card => card.item.libraryId === note.libraryId
    && card.views.some(view => view.spaceId === note.spaceId && readableKnowledge(view))));
  const batch = visible.slice(0, count);
  const next = batch.find(note => titles[knowledgeNoteKey(note)] === undefined);
  // Git replicas serialize reads. Fetch one title at a time and drop the body immediately.
  useEffect(() => {
    if (!next) return;
    let current = true;
    void props.store.knowledge.query(next.spaceId, next.libraryId, { ref: next.ref }).then(result => {
      if (!current) return;
      const title = result.ok ? result.value.items.find(item => item.ref === next.ref)?.title ?? null : null;
      setTitles(prev => ({ ...prev, [knowledgeNoteKey(next)]: title }));
    });
    return () => { current = false; };
  }, [props.store, next]);
  if (!favorites) return <Hint>{error || "正在读取本机收藏…"}</Hint>;
  return <View>
    {error ? <Hint>{error}</Hint> : null}
    {batch.map(note => {
      const key = knowledgeNoteKey(note);
      const title = titles[key];
      if (title === undefined) return null;
      return title === null ? <ManagementRow key={key} label="此收藏暂不可读" value={<ActionButton label="移除收藏" size="sm" disabled={props.notes.busy}
        onPress={() => void props.notes.toggle(note)} />} /> : <NoteRow key={key} {...props} note={{ ...note, title }} />;
    })}
    {!visible.length ? <Hint>暂无可访问的收藏。在阅读页点按星标即可收藏。</Hint> : null}
    {next ? <Hint>正在核对收藏…</Hint> : visible.length > count ? <ActionButton label="加载更多收藏" onPress={() => setCount(count + 8)} /> : null}
  </View>;
}

export function KnowledgeSearch(props: ListProps & { query: string; scope?: string; openFolder?: (ref: KnowledgeNoteRef) => void }) {
  const { store, query, cards, scope } = props;
  const colors = useCodexColors();
  const [results, setResults] = useState<Array<KnowledgeNoteRef & { title: string; stale: boolean }>>();
  const [errors, setErrors] = useState<string[]>([]);
  const views = cards.flatMap(card => card.views.filter(view => (!scope || view.spaceId === scope) && readableKnowledge(view)));
  const key = JSON.stringify(views.map(knowledgeViewKey));
  useEffect(() => {
    let current = true;
    setResults(undefined);
    setErrors([]);
    const timer = setTimeout(async () => {
      const rows: NonNullable<typeof results> = [];
      const failed: string[] = [];
      // Bound fan-out across libraries and never put excerpts into navigation/history state.
      for (let i = 0; current && i < views.length; i += 4) {
        await Promise.all(views.slice(i, i + 4).map(async ({ spaceId, libraryId }) => {
          const result = await store.knowledge.query(spaceId, libraryId, { query });
          if (!result.ok) { failed.push(`${cards.find(card => card.item.libraryId === libraryId)?.title} · ${result.message}`); return; }
          for (const { ref, title } of result.value.items) rows.push({ spaceId, libraryId, ref, title, stale: result.value.freshness === "stale" });
        }));
      }
      if (current) { setResults(rows); setErrors(failed); }
    }, 320);
    return () => { current = false; clearTimeout(timer); };
  }, [key, query, store]);
  const [count, setCount] = useState(30);
  if (!results) return <Hint>正在搜索已授权的笔记…</Hint>;
  const folders = new Map<string, KnowledgeNoteRef & { label: string }>();
  if (props.openFolder) for (const row of results) {
    const card = cards.find(entry => entry.item.libraryId === row.libraryId);
    if (card?.item.provider !== "obsidian") continue;
    const path = row.ref.split("/");
    for (let i = 0; i < path.length - 1; i++) {
      if (!path[i]!.toLowerCase().includes(query.toLowerCase())) continue;
      const ref = path.slice(0, i + 1).join("/");
      if (card.item.notesSubdir && !ref.startsWith(card.item.notesSubdir + "/")) continue;
      const folder = { spaceId: row.spaceId, libraryId: row.libraryId, ref };
      folders.set(knowledgeNoteKey(folder), { ...folder, label: card.title });
    }
  }
  return <View>
    {[...folders].slice(0, count).map(([key, folder]) => <ManagementRow key={key} label={folder.ref}
      leading={<FolderIcon size={22} color={colors.replyActionInk} />} subtitle={`${folder.label} · ${spaceDisplayName(store.spaces.getSnapshot().items.find(item => item.spaceId === folder.spaceId))}`}
      onPress={() => props.openFolder?.(folder)} />)}
    <KnowledgeHeading title={`找到 ${results.length} 篇笔记`} />
    {errors.map((error, index) => <Hint key={index}>{error}</Hint>)}
    {results.slice(0, count).map(note => <NoteRow key={knowledgeNoteKey(note)} {...props} note={note} stale={note.stale} />)}
    {Math.max(folders.size, results.length) > count ? <ActionButton label="显示更多结果" onPress={() => setCount(count + 30)} /> : null}
  </View>;
}

export function KnowledgeDirectory(props: ListProps & {
  view: BotKnowledgeLibraryView; prefix?: string; folder: (prefix: string) => void; favorites: () => void;
}) {
  const { view: { spaceId, libraryId, provider }, prefix, store } = props;
  const colors = useCodexColors();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState<BotKnowledgeBrowseResponse>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [cursor, setCursor] = useState<string>();
  useEffect(() => {
    let current = true;
    setBusy(true);
    void store.knowledge.browse(spaceId, libraryId, { ...(prefix && { prefix }), ...(cursor && { cursor }) }).then(result => {
      if (!current) return;
      setBusy(false);
      if (!result.ok) { setPage(undefined); setError(result.message); return; }
      setPage(previous => cursor && previous ? { ...result.value, items: [...previous.items, ...result.value.items] } : result.value);
    });
    return () => { current = false; };
  }, [store, spaceId, libraryId, prefix, cursor]);
  const term = query.trim();
  const folders = (page?.items ?? []).filter(entry => entry.kind === "folder" && entry.title.toLowerCase().includes(term.toLowerCase()));
  return <>
    <SearchField label="在本库中搜索" value={query} onChangeText={setQuery} />
    {page?.freshness === "stale" ? <Hint>正在阅读上次校验的副本，内容可能过期。</Hint> : null}
    <View>
      <KnowledgeHeading title={prefix || (provider === "notion" ? "授权页面" : "文件夹")} link="我的收藏" onPress={props.favorites} />
      {folders.map(entry => <ManagementRow key={entry.ref} label={entry.title || entry.ref} leading={<FolderIcon size={22} color={colors.replyActionInk} />}
        onPress={() => props.folder(entry.ref)} />)}
    </View>
    {term ? <KnowledgeSearch key={term} {...props} query={term} scope={spaceId} /> : <View>
      {provider === "obsidian" && page?.items.some(entry => entry.kind === "note") ? <KnowledgeHeading title="笔记" /> : null}
      {page?.items.map(entry => entry.kind === "note" ? <NoteRow key={entry.ref} {...props}
        note={{ spaceId, libraryId, ref: entry.ref, title: entry.title }} /> : null)}
      {page?.items.length === 0 ? <Hint>这里还没有可阅读的内容。</Hint> : null}
      {busy || error ? <Hint accessibilityLiveRegion="polite">{error || "正在读取目录…"}</Hint> : null}
      {page?.nextCursor ? <ActionButton label="加载更多" disabled={busy} onPress={() => setCursor(page.nextCursor)} /> : null}
    </View>}
  </>;
}

export function KnowledgeReader({ store, view, title, note, notes, back, library, cite }: {
  store: BotStore; view: BotKnowledgeLibraryView; title: string; note: KnowledgeNoteRef; notes: Notes;
  back: () => void; library: () => void; cite?: (title: string) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [result, setResult] = useState<{ item: BotKnowledgeItem; stale: boolean; at?: number }>();
  const [error, setError] = useState("");
  const { spaceId, libraryId, ref } = note;
  useEffect(() => {
    let current = true;
    void store.knowledge.query(spaceId, libraryId, { ref }).then(response => {
      if (!current) return;
      if (!response.ok) { setError(response.message); return; }
      const item = response.value.items.find(entry => entry.ref === ref);
      if (!item || item.content === undefined) { setError("未取得笔记正文，请检查原笔记和访问范围。"); return; }
      setResult({ item, stale: response.value.freshness === "stale", at: response.value.lastSyncedAt });
      notes.remember({ spaceId, libraryId, ref, title: item.title, at: Date.now(), binding: knowledgeViewKey(view) });
    });
    return () => { current = false; };
  }, [store, spaceId, libraryId, ref]);
  const favorite = notes.favorites?.some(row => knowledgeNoteKey(row) === knowledgeNoteKey(note));
  return <ManagementPage title="阅读笔记" onBack={back} columns={false} plain trailing={<>
    <ManagementIconButton label={favorite ? "取消收藏" : "收藏"} disabled={!result || !notes.favorites || notes.busy} onPress={() => void notes.toggle(note)}>
      <Text style={text(fonts.large + 4, { color: favorite ? colors.replyActionInk : colors.text })}>{favorite ? "★" : "☆"}</Text>
    </ManagementIconButton>
    <ManagementIconButton label="打开知识库" onPress={library}><FolderIcon size={21} color={colors.text} /></ManagementIconButton>
  </>} footer={result && cite ? <KnowledgePrimary label="引用到对话" onPress={() => cite(result.item.title || ref)} /> : null}>
    {result ? <>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <KnowledgeBrand provider={view.provider} size={18} />
        <Text selectable style={text(fonts.small, { color: colors.textSecondary, flex: 1 })}>{`${title} / ${ref}`}</Text>
      </View>
      <Text accessibilityRole="header" selectable style={text(fonts.large + 4, { color: colors.text, weight: "700" })}>{result.item.title || ref}</Text>
      {result.at !== undefined ? <Hint>{`上次同步 ${formatLocalDateTime(result.at)}`}</Hint> : null}
      {result.stale ? <Hint>当前为上次同步的副本，内容可能过期。</Hint> : null}
      {result.item.truncated ? <Hint>正文较长，当前只显示部分内容。</Hint> : null}
      {notes.error ? <Hint>{notes.error}</Hint> : null}
      {result.item.content ? <MarkdownBlock source={result.item.content} linksEnabled={false} /> : <Hint>这篇笔记暂无正文。</Hint>}
    </> : <Hint accessibilityLiveRegion="polite">{error || "正在核对访问权限并读取笔记…"}</Hint>}
  </ManagementPage>;
}
