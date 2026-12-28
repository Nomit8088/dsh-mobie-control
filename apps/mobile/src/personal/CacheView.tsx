import { useEffect, useRef, useState } from "react";
import { Alert, AppState, Text, TextInput, View } from "react-native";
import type { ChatViewState } from "../contracts/chat.ts";
import { ChatMessageRow } from "../ui/codex/ChatRows.tsx";
import { ActionButton, ListRow, text } from "../ui/codex/Primitives.tsx";
import { CodexSheet } from "../ui/codex/Sheet.tsx";
import { useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { onOfflineInvalidated, readOffline, saveOfflineDraft, type OfflineSession, type PersonalCache } from "./cache.ts";
import type { PersonalNative } from "./socket.ts";

export function CacheView({ native, keyRef, reason, onEditing }: {
  native: PersonalNative; keyRef: string; reason: string; onEditing?: (editing: boolean) => void;
}) {
  const colors = useCodexColors(), fonts = useCodexFonts();
  const [rows, setRows] = useState<OfflineSession[]>();
  const [selected, setSelected] = useState<OfflineSession>();
  const [draft, setDraft] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);
  const phase = useRef<"inactive" | "ready" | "open">("inactive");
  const available = reason === "ERR_PERSONAL_NETWORK" || reason === "ERR_PERSONAL_STALE";
  const rendered = revision.current;
  const active = () => rendered === revision.current && AppState.currentState === "active";
  function close() {
    if (phase.current !== "open") return;
    phase.current = "ready";
    revision.current++;
    setRows(undefined); setSelected(undefined); setDraft(""); setNotice(""); setBusy(false);
    onEditing?.(false);
  }
  useEffect(() => {
    if (!available) return;
    // Install before the first native read. A background/foreground round trip
    // must invalidate that read even if no rows have been rendered yet.
    phase.current = "ready";
    const unsubscribe = onOfflineInvalidated(keyRef, close);
    const listener = AppState.addEventListener("change", state => { if (state !== "active") close(); });
    return () => { phase.current = "inactive"; revision.current++; listener.remove(); unsubscribe(); };
  }, [keyRef, available]);
  useEffect(() => {
    if (!rows?.length) return;
    const hideExpired = () => {
      const now = Date.now();
      if (rows.some(r => r.verifiedAt > now || r.validUntil !== null && now >= r.validUntil)) close();
    };
    const timer = setInterval(hideExpired, 1000);
    const deadline = rows[0]?.validUntil;
    const expiry = deadline ? setTimeout(hideExpired, Math.min(2_147_483_647, Math.max(0, deadline - Date.now()))) : undefined;
    return () => { clearInterval(timer); clearTimeout(expiry); };
  }, [rows]);
  if (!available) return null;
  const hint = text(fonts.small, { color: colors.textSecondary });
  async function open() {
    if (phase.current !== "ready" || AppState.currentState !== "active") return;
    phase.current = "open";
    const request = ++revision.current;
    onEditing?.(true);
    setBusy(true); setNotice("");
    try {
      const entries = await readOffline(native, keyRef);
      if (request !== revision.current) return;
      if (AppState.currentState !== "active") return close();
      setRows(entries);
    } catch { if (request === revision.current) { close(); setNotice("暂时无法验证本机身份和离线文字。"); } }
    finally { if (request === revision.current) setBusy(false); }
  }
  async function save() {
    if (!selected || busy || !active()) return;
    const request = ++revision.current;
    const current = () => request === revision.current && AppState.currentState === "active";
    setBusy(true);
    try {
      const changed = await saveOfflineDraft(native, keyRef, selected, draft, current);
      if (!current()) return;
      setSelected(changed); setRows(previous => previous?.map(r => r === selected ? changed : r));
      setNotice(draft ? "草稿已保存在本机。重连后可手动载入。" : "离线草稿已清空。");
    } catch {
      if (request !== revision.current) return;
      close(); setNotice("离线内容已变化或不可用，请重新打开核对草稿是否已保存。");
    } finally { if (request === revision.current) setBusy(false); }
  }
  return <>
    <ActionButton label="查看已保存的离线文字" disabled={busy} onPress={() => void open()} />
    {!rows && !!notice && <Text accessibilityLiveRegion="polite" style={hint}>{notice}</Text>}
    {rows && <CodexSheet visible title={selected?.title ?? "离线文字"} subtitle="离线 · 不会自动补发" bottomInset={0} avoidKeyboard
      onClose={close} onBack={selected ? () => { revision.current++; setSelected(undefined); setBusy(false); setDraft(""); setNotice(""); } : undefined}>
      <View style={{ padding: 16, gap: 14 }}>
        {!selected && !rows.length && <Text style={hint}>暂无可用的离线文字。在线时在会话中开启。</Text>}
        {!selected && rows.map(row => <ListRow key={row.scope} onPress={() => {
          if (!active()) return;
          if (row.verifiedAt > Date.now() || row.validUntil !== null && Date.now() >= row.validUntil) return close();
          setSelected(row); setDraft(row.draft);
        }}>
          <Text style={text(fonts.body, { color: colors.text })}>{row.title}</Text>
          <Text style={hint}>上次核验 {new Date(row.verifiedAt).toLocaleString()}</Text>
        </ListRow>)}
        {selected && <>
          <Text style={hint}>上次核验 {new Date(selected.verifiedAt).toLocaleString()} · 当前无法确认电脑上的最新授权。</Text>
          {selected.messages.map(m => <ChatMessageRow key={m.seq} item={{ ...m, id: String(m.seq) }} linksEnabled={false} />)}
          <TextInput multiline accessibilityLabel="离线草稿" value={draft} maxLength={64000} onChangeText={value => { if (active() && !busy) setDraft(value); }} editable={!busy}
            placeholder="仅保存在本机" placeholderTextColor={colors.textSecondary}
            style={text(fonts.body, { color: colors.text, backgroundColor: colors.bgElevated, padding: 12, minHeight: 60, maxHeight: 210 })} />
          <ActionButton label="保存离线草稿" disabled={busy || draft === selected.draft} onPress={() => void save()} />
          {!!notice && <Text accessibilityLiveRegion="polite" style={hint}>{notice}</Text>}
        </>}
      </View>
    </CodexSheet>}
  </>;
}

export function CacheControl({ cache, chat, title, onDraft }: {
  cache: PersonalCache; chat: ChatViewState; title: string; onDraft?: (draft: string) => void;
}) {
  const colors = useCodexColors(), fonts = useCodexFonts();
  const [saved, setSaved] = useState<OfflineSession | null>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  async function update(action: "check" | "enable" | "forget") {
    const current = ++request.current;
    if (action !== "check") setBusy(true);
    try {
      const result = action === "forget" ? await cache.forget(chat.sessionId)
        : await cache.remember(chat, title, action === "enable", () => current === request.current);
      if (current === request.current) { setSaved(result ?? null); setFailed(false); }
    } catch { if (current === request.current) { setSaved(undefined); setFailed(true); } }
    finally { if (current === request.current) setBusy(false); }
  }
  useEffect(() => {
    void update("check");
    return () => { request.current++; };
  }, [cache, chat.sessionId, chat.items, title]);
  function confirm() {
    const current = request.current;
    Alert.alert(saved ? "关闭此会话的离线文字？" : "在手机上保留此会话的文字？", saved
      ? "将清除此会话的离线文字和草稿，保留原操作查证记录。"
      : "仅加密保存最近的消息文字和离线草稿。断网期间无法获知新的撤权，重连后会核对授权。",
      [{ text: "取消", style: "cancel" }, { text: saved ? "关闭并清除" : "开启", onPress: () => {
        if (current === request.current && AppState.currentState === "active") void update(saved ? "forget" : "enable");
      } }]);
  }
  return <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
    {failed ? <Text style={text(fonts.small, { color: colors.warn })}>离线文字暂不可用</Text> :
      <ActionButton size="sm" label={saved ? "离线文字已开启" : "开启离线文字"} disabled={busy || saved === undefined} onPress={confirm} />}
    {saved?.draft && onDraft ? <ActionButton size="sm" label="载入离线草稿" onPress={() => onDraft(saved.draft)} /> : null}
  </View>;
}
