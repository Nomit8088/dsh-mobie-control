import { useEffect, useRef, useState } from "react";
import { Keyboard, Text, TextInput, View } from "react-native";
import { BOT_PERSONAL_MAX_INSTRUCTIONS, BOT_PERSONAL_MAX_NAME, type BotPersonalItem, type BotPersonalMutation } from "@dsh-mobile/protocol";
import type { BotStore } from "../store/bot-store.ts";
import { BotIdentityFields } from "../ui/codex/BotAvatar.tsx";
import { ActionButton, Hint, text } from "../ui/codex/Primitives.tsx";
import { CodexSheet, SheetRow } from "../ui/codex/Sheet.tsx";
import { personalBotError } from "../ui/codex/personal-bot-view.ts";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { useScreenInsets } from "../ui/hooks/useScreenInsets.ts";

type SettingsPage = "menu" | "identity" | "instructions" | "delete";
type ProfileMutation = Exclude<BotPersonalMutation, { type: "create" }>;

export function PersonalBotSettings({ visible, item, scope, store, instructionsAvailable, onClose }: {
  visible: boolean;
  item: BotPersonalItem;
  scope: number;
  store: BotStore;
  instructionsAvailable: boolean;
  onClose: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const [page, setPage] = useState<SettingsPage>("menu");
  const [name, setName] = useState(item.displayName);
  const [avatar, setAvatar] = useState(item.avatar);
  const [expectedRevision, setExpectedRevision] = useState(item.revision);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [pending, setPending] = useState<ProfileMutation | null>(null);
  const [instructions, setInstructions] = useState("");
  const [instructionsRevision, setInstructionsRevision] = useState<number | null>(null);
  const [savedInstructions, setSavedInstructions] = useState("");
  const [instructionsAttempt, setInstructionsAttempt] = useState(0);
  const settingsAbort = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!visible || page !== "instructions" || !instructionsAvailable) return;
    const controller = new AbortController();
    settingsAbort.current = controller;
    setError(null);
    setInstructionsRevision(null);
    void store.personalSettings(item.nodeId, item.botId, undefined, controller.signal).then(settings => {
      if (controller.signal.aborted) return;
      setSavedInstructions(settings.instructions);
      if (instructionsAttempt === 0) setInstructions(settings.instructions);
      setInstructionsRevision(settings.revision);
    }, () => {
      if (!controller.signal.aborted) setError("暂时无法读取使用说明，请重试。");
    });
    return () => controller.abort();
  }, [instructionsAvailable, instructionsAttempt, item.botId, item.nodeId, page, store, visible]);

  function choose(next: SettingsPage) {
    setError(null);
    setConflict(false);
    if (next === "identity" || next === "delete") setExpectedRevision(pending?.expectedRevision ?? item.revision);
    if (next === "identity") {
      setName(pending?.type === "update" ? pending.displayName : item.displayName);
      setAvatar(pending?.type === "update" ? pending.avatar : item.avatar);
    }
    if (next === "instructions") {
      setInstructionsAttempt(0);
      setInstructionsRevision(null);
    }
    setPage(next);
  }

  function close() {
    if (busyRef.current) return;
    Keyboard.dismiss();
    choose("menu");
    onClose();
  }

  async function mutate(type: ProfileMutation["type"]) {
    if (busyRef.current || conflict || (pending && pending.type !== type)) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    Keyboard.dismiss();
    try {
      const target = { nodeId: item.nodeId, botId: item.botId, expectedRevision };
      const operationId = pending?.operationId ?? await store.newPersonalOperationId();
      const body: ProfileMutation = pending ?? (type === "update"
        ? { type, operationId, ...target, displayName: name.trim(), avatar }
        : { type, operationId, ...target });
      setPending(body);
      const result = await store.mutatePersonalBot(scope, body);
      if (store.getSnapshot().personal.scope !== scope) return;
      if (result.ok) {
        setPending(null);
        choose("menu");
        onClose();
      } else {
        if (result.status !== undefined && result.status < 500) setPending(null);
        setError(personalBotError(result));
        setConflict(result.code === "revision/conflict");
      }
    } catch {
      setError("暂时无法保存设置，请重试。");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function saveInstructions() {
    const controller = settingsAbort.current;
    if (!controller || controller.signal.aborted || busyRef.current || instructionsRevision === null) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    Keyboard.dismiss();
    try {
      const result = await store.personalSettings(item.nodeId, item.botId, { expectedRevision: instructionsRevision, instructions }, controller.signal);
      if (!controller.signal.aborted) {
        setInstructions(result.instructions);
        setSavedInstructions(result.instructions);
        setInstructionsRevision(result.revision);
        choose("menu");
      }
    } catch {
      if (!controller.signal.aborted) {
        setError("无法确认使用说明已保存。请读取最新版本后再提交，当前编辑会保留。");
        setInstructionsRevision(null);
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const validName = name.trim().length > 0 && [...name.trim()].length <= BOT_PERSONAL_MAX_NAME;
  const title = { menu: "Bot 设置", identity: "名称与头像", instructions: "使用说明", delete: "删除个人 Bot" }[page];
  return <CodexSheet visible={visible} title={title} bottomInset={insets.bottom} avoidKeyboard
    onClose={close} onBack={page === "menu" ? undefined : () => { if (!busyRef.current) { Keyboard.dismiss(); choose("menu"); } }}>
    {page === "menu" ? <>
      {item.state === "ready" && <SheetRow title="名称与头像" note={item.displayName} onPress={() => choose("identity")} />}
      {item.state === "ready" && (instructionsAvailable
        ? <SheetRow title="使用说明" note="可选 · 指导 Bot 如何回复" onPress={() => choose("instructions")} />
        : <Hint style={{ marginHorizontal: metrics.space.xl }}>使用说明需在 Bot 在线时编辑。</Hint>)}
      {item.state !== "preparing" && item.state !== "deleting" && <SheetRow title="删除 Bot" danger onPress={() => choose("delete")} />}
      {pending && <Hint style={{ marginHorizontal: metrics.space.xl }}>上次更新尚待确认，请打开原操作继续核对。</Hint>}
    </> : <View style={{ gap: metrics.space.md, paddingHorizontal: metrics.space.xl }}>
      {page === "identity" && <>
        <BotIdentityFields name={name} avatar={avatar} onName={setName} onAvatar={setAvatar}
          disabled={busy || !!pending} onSubmit={validName ? () => void mutate("update") : undefined} />
        <ActionButton label={busy ? "正在保存…" : pending?.type === "update" ? "重试原请求" : "保存"} variant="primary"
          disabled={busy || conflict || !validName || pending?.type === "delete" || (!pending && name.trim() === item.displayName && avatar === item.avatar)}
          onPress={() => void mutate("update")} />
      </>}
      {page === "instructions" && <>
        <Hint>设置后，Bot 会在后续对话中参考这些说明。留空可清除。</Hint>
        <TextInput accessibilityLabel="Bot 使用说明" value={instructions} onChangeText={setInstructions}
          multiline maxLength={BOT_PERSONAL_MAX_INSTRUCTIONS} placeholder="例如：先给简要结论，再说明依据"
          placeholderTextColor={colors.textTertiary} editable={!busy && instructionsAvailable && instructionsRevision !== null}
          style={text(fonts.body, { color: colors.text, backgroundColor: colors.bgElevated, textAlignVertical: "top",
            borderRadius: metrics.radius.card, borderWidth: 1, borderColor: colors.border, minHeight: 120, padding: metrics.space.md })} />
        {instructionsAvailable && instructionsRevision === null && error && <ActionButton label="读取最新说明"
          onPress={() => setInstructionsAttempt(attempt => attempt + 1)} />}
        {!instructionsAvailable && <Hint accessibilityLiveRegion="polite">连接中断，请重新连接后再编辑。</Hint>}
        <ActionButton label={busy ? "正在保存…" : "保存说明"} variant="primary"
          disabled={busy || !instructionsAvailable || instructionsRevision === null || instructions === savedInstructions}
          onPress={() => void saveInstructions()} />
      </>}
      {page === "delete" && <>
        <Text style={text(fonts.body, { color: colors.text })}>删除后将立即失去对「{item.displayName}」的访问权限，其对话历史、附件、交付物与定时任务将清除，无法恢复。</Text>
        <ActionButton label={busy ? "正在提交…" : pending?.type === "delete" ? "重试原请求" : "确认删除"} variant="danger"
          disabled={busy || conflict || pending?.type === "update"} onPress={() => void mutate("delete")} />
      </>}
      {error && <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>{error}</Text>}
      {conflict && <ActionButton label="读取最新设置" disabled={busy} onPress={() => {
        void store.refreshPersonalDirectory().then(() => {
          const latest = store.findPersonalBot(item.nodeId, item.botId);
          if (!latest || store.getSnapshot().personal.error) return;
          setExpectedRevision(latest.revision);
          setConflict(false);
          setError(null);
        });
      }} />}
    </View>}
  </CodexSheet>;
}
