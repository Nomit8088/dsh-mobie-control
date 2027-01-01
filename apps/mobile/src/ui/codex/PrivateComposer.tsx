import { memo, type ComponentRef, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AppState, Keyboard, ScrollView, type TextInput, useWindowDimensions } from "react-native";
import { File } from "expo-file-system";
import { isBotChatImageMimeType } from "@dsh-mobile/protocol";
import { getNativeModule } from "../../../modules/dsh-mobile-native/index.ts";
import { isPickedAttachmentInCache, pickFromFiles, pickFromLibrary, readPickedAttachmentBytes } from "../../attachments/picker.ts";
import { attachmentLabels, privateAttachmentLimits, type PrivateAttachmentIO } from "../../chat/private-attachments.ts";
import { PrivateDrafts, privateSendState } from "../../chat/private-draft.ts";
import { encodeQuotes } from "../../chat/quote-cards.ts";
import type { SpeechSession, SpeechSnapshot } from "../../contracts/speech.ts";
import { createNativeSpeechInput } from "../../speech/native.ts";
import type { BotStore } from "../../store/bot-store.ts";
import { useKeyboardOpen } from "../hooks/useLayoutFrame.ts";
import { AttachmentDock } from "./AttachmentDock.tsx";
import { botModelName } from "./bot-model-name.ts";
import { BotSpaceComposerChip, BotSpaceTransferCard } from "./BotSpaceChatParts.tsx";
import { ChatReveal } from "./ChatEffects.tsx";
import { CodexComposer } from "./Composer.tsx";
import { DictationBar, dictationErrorMessage } from "./DictationBar.tsx";
import { FileIcon, GalleryIcon } from "./icons.tsx";
import { ActionButton, Hint } from "./Primitives.tsx";
import { QuoteCards } from "./QuoteCards.tsx";
import { modelEffortLabel } from "./SessionModelPicker.tsx";
import { CodexSheet, SheetRow } from "./Sheet.tsx";
import { metrics } from "./tokens.ts";

const picker: PrivateAttachmentIO = {
  pick: (source, input) => source === "library" ? pickFromLibrary(input) : pickFromFiles(input),
  read: readPickedAttachmentBytes,
  release(draft) {
    // Only delete picker-owned cache copies. Never touch the user's original document or photo.
    if (!draft.uri || !isPickedAttachmentInCache(draft)) return;
    try { const file = new File(draft.uri); if (file.exists) file.delete(); } catch { /* Cache eviction is best effort. */ }
  },
};

export function usePrivateDrafts(store: BotStore | null | undefined, owner: string) {
  const drafts = useMemo(() => new PrivateDrafts(store, picker, owner), [store, owner]);
  useLayoutEffect(() => drafts.mount(), [drafts]);
  return drafts;
}

interface Props {
  drafts: PrivateDrafts;
  store: BotStore;
  title: string;
  canEdit: boolean;
  canSend: boolean;
  onStop?: () => void;
  stopDisabled?: boolean;
  onFocusChange: (focused: boolean) => void;
  onListeningChange?: (listening: boolean) => void;
  onSheetChange?: (open: boolean) => void;
  bottomInset: number;
  onModel?: () => void;
  onJumpQuote?: (messageId: string, start?: number) => boolean;
  focusRequest?: number;
  onSpace?: () => void;
  onTransfer?: () => void;
  showToast: (message: string, tone?: "info" | "warn" | "error" | "success") => void;
}

const noSpeech: SpeechSnapshot = { phase: "idle", availability: "unavailable" };
const noSession = () => noSpeech;
const noSubscription = () => () => {};

function useDictation(drafts: PrivateDrafts, scope: string | null, generation: number, enabled: boolean) {
  const [session, setSession] = useState<SpeechSession>();
  useLayoutEffect(() => {
    if (!enabled) { setSession(undefined); return; }
    const next = createNativeSpeechInput(getNativeModule()).createSession({
      foreground: AppState.currentState === "active",
      readDraft: () => drafts.speechTarget(scope, generation),
      applyDraft: text => { if (drafts.live(scope, generation)) drafts.edit(scope, text); },
    });
    const unbind = drafts.bindSpeech(next);
    const subscription = AppState.addEventListener("change", value => next.setForeground(value === "active"));
    setSession(next);
    void next.refresh();
    return () => { subscription.remove(); unbind(); };
  }, [drafts, scope, generation, enabled]);
  const state = useSyncExternalStore(session?.subscribe ?? noSubscription, session?.getSnapshot ?? noSession);
  return { state, session };
}

/** Keep screen progress renders outside the editor. Rebind stop to the displayed turn, never to a later one. */
export function PrivateComposer(props: Props) {
  const { store, drafts, onModel, onSpace, onTransfer, onStop } = props;
  const generation = useSyncExternalStore(drafts.subscribe, drafts.page);
  const active = store.getSnapshot().active;
  const scope = store.privateDraftScope();
  const model = active?.selectedModel ?? active?.context?.chatFeatures?.defaultModel ?? undefined;
  const effort = model && active?.modelEfforts[model]?.length ? modelEffortLabel(active.selectedReasoningEffort ?? undefined) : undefined;
  const imageModel = active?.imageModels.find(id => id === active.context?.chatFeatures?.defaultModel) ?? active?.imageModels[0];
  const handlers = useRef(props);
  useLayoutEffect(() => { handlers.current = props; }, [props]);
  const actions = useMemo(() => ({
    onModel: onModel && (() => { if (drafts.live(scope, generation)) handlers.current.onModel?.(); }),
    onJumpQuote: (id: string, start?: number) => drafts.live(scope, generation) && handlers.current.onJumpQuote?.(id, start) === true,
    onSpace: onSpace && (() => { if (drafts.live(scope, generation)) handlers.current.onSpace?.(); }),
    onTransfer: onTransfer && (() => { if (drafts.live(scope, generation)) handlers.current.onTransfer?.(); }),
    onStop,
  }), [drafts, generation, scope, Boolean(onModel), Boolean(onSpace), Boolean(onTransfer), Boolean(onStop),
    active?.streaming?.turnId, active?.inFlightRequest?.turnId]);
  const unknown = active?.inFlightRequest?.outcome === "unknown";
  const currentTurn = active?.streaming?.turnId ?? active?.inFlightRequest?.turnId;
  const awaiting = currentTurn && (active?.pendingConfirmations.some(item => item.confirmation.turnId === currentTurn)
    || active?.privateCards?.some(card => card.turnId === currentTurn && card.mode === "live" && card.decision === "pending"));
  return <PrivateEditor key={generation} {...props} {...actions} scope={scope} generation={generation}
    threadId={active?.activeThreadId ?? active?.context?.threadId ?? null}
    canEdit={props.canEdit && drafts.live(scope, generation)} model={model} effort={effort}
    imageModel={imageModel} imageAllowed={Boolean(model && active?.imageModels.includes(model))}
    formats={privateAttachmentLimits(active) ? active?.attachmentMimeTypes : undefined}
    note={active?.connectionState === "revoked" ? "访问权限已收回" : active?.connectionState !== "connected" || active.offlineReadOnly
      ? "离线只读，暂不可发送消息" : !active.modelCatalog.length ? "管理员尚未分配可用模型" : !scope ? "正在核对话题权限"
        : unknown ? "上一条消息的发送状态待核实" : !props.canSend && awaiting ? "请先处理当前回合的确认，处理后可发送" : undefined} />;
}

const PrivateEditor = memo(function PrivateEditor({ drafts, store, scope, generation, threadId, canEdit, canSend,
  title, model, effort, imageModel, imageAllowed, formats, note, onModel, onJumpQuote, onSpace, onTransfer, onFocusChange, focusRequest,
  onStop, stopDisabled, bottomInset, showToast, onSheetChange, onListeningChange }: Props & {
    scope: string | null; generation: number; threadId: string | null; note?: string;
    model?: string; effort?: string; imageModel?: string; imageAllowed: boolean; formats?: readonly string[];
  }) {
  const draft = useSyncExternalStore(drafts.subscribe, drafts.current);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const lastFocus = useRef(focusRequest);
  const quoteCount = useRef(draft.quotes.length);
  // Android gives a native Modal its own window. Wait for the chat window to regain
  // focus before asking for the IME, including when two selection dialogs close together.
  const windowFocused = useRef(true);
  const pendingFocus = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => {
    const blur = AppState.addEventListener("blur", () => { windowFocused.current = false; });
    const focus = AppState.addEventListener("focus", () => {
      windowFocused.current = true;
      pendingFocus.current?.();
    });
    const background = AppState.addEventListener("change", state => {
      if (state !== "active") pendingFocus.current = undefined;
    });
    return () => { blur.remove(); focus.remove(); background.remove(); };
  }, []);
  useLayoutEffect(() => {
    const requested = !!focusRequest && lastFocus.current !== focusRequest;
    const added = draft.quotes.length > quoteCount.current;
    quoteCount.current = draft.quotes.length;
    lastFocus.current = focusRequest;
    if (!canEdit || !input.current || !(requested || added)) return;
    let frame: number | undefined;
    const queueFocus = () => {
      if (!windowFocused.current || frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        if (!windowFocused.current || pendingFocus.current !== queueFocus) return;
        pendingFocus.current = undefined;
        const field = input.current;
        if (!field || AppState.currentState !== "active" || !drafts.live(scope, generation)) return;
        if (field.isFocused() && !Keyboard.isVisible()) field.blur();
        field.focus();
      });
    };
    pendingFocus.current = queueFocus;
    queueFocus();
    return () => {
      pendingFocus.current = undefined;
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [draft.quotes.length, canEdit, focusRequest, drafts, scope, generation]);
  const { state: speech, session } = useDictation(drafts, scope, generation, canEdit);
  const speaking = speech.phase !== "idle";
  useEffect(() => {
    if (speech.phase !== "listening") return;
    onListeningChange?.(true);
    return () => onListeningChange?.(false);
  }, [speech.phase, onListeningChange]);
  const [sheet, setSheet] = useState(false);
  const [quoteOpen, setQuoteOpen] = useState(false);
  const covered = sheet || draft.picking || (quoteOpen && draft.quotes.length > 0);
  useLayoutEffect(() => {
    if (!covered) return;
    onSheetChange?.(true);
    return () => onSheetChange?.(false);
  }, [covered, onSheetChange]);
  useLayoutEffect(() => { if (!draft.quotes.length) setQuoteOpen(false); }, [draft.quotes.length]);
  // Set the selection only on re-entry. Let the native IME own it while composing text.
  const [restoreSelection, setRestoreSelection] = useState(Boolean(draft.text));
  const { height } = useWindowDimensions();
  const keyboard = useKeyboardOpen();
  const viewportHeight = keyboard ? Math.min(height, Keyboard.metrics()?.screenY ?? height) : height;
  const quoteLength = useMemo(() => encodeQuotes("", draft.quotes).length, [draft.quotes]);
  const length = quoteLength + (quoteLength && draft.text ? 2 : 0) + draft.text.length;
  const { canAttach, canSend: ready, failed, tooLong, uploading } = privateSendState(draft, length, canEdit, canSend, speaking);
  const needsImage = !imageAllowed && draft.attachments.some(item => item.ref && isBotChatImageMimeType(item.ref.mimeType));
  const extras = Boolean(draft.quotes.length || draft.attachments.length);
  const live = () => canEdit && drafts.live(scope, generation);
  const send = async (override?: string) => {
    if (!live() || !ready || (needsImage && !override)) return;
    const message = await drafts.send(scope, override);
    if (message && live()) showToast(message, "warn");
  };
  const attach = async (source: "library" | "files" | { retry: string }) => {
    setSheet(false);
    if (!live() || !canAttach) return;
    const message = await drafts.attach(scope, source);
    if (message && live()) showToast(message, "warn");
  };
  useEffect(() => {
    if (!speech.error) return;
    showToast(dictationErrorMessage(speech.error), "warn");
  }, [speech.error, showToast]);
  useLayoutEffect(() => () => onFocusChange(false), [onFocusChange]);
  return <>
    <CodexComposer inputRef={input} value={draft.text} maxLength={null} disabled={!canEdit} canSend={ready && !needsImage}
      privateLayout={{ viewportHeight, attachmentDisabled: !canAttach }}
      onChange={value => { setRestoreSelection(false); if (live()) drafts.edit(scope, value); }}
      selection={restoreSelection ? draft.selection : undefined}
      onSelectionChange={value => { setRestoreSelection(false); if (live()) drafts.select(scope, value); }}
      onFocusChange={onFocusChange} onSend={() => void send()} onStop={onStop}
      stopLabel={stopDisabled ? "正在停止 Bot 回复" : "停止 Bot 回复"} stopDisabled={stopDisabled}
      onAttachments={formats?.length && canEdit ? () => { Keyboard.dismiss(); setSheet(true); } : undefined}
      modelControl={onModel && canEdit ? { label: model ? botModelName(model).name : "默认模型", effort, onPress: onModel } : undefined}
      onVoice={session && !speaking && speech.availability !== "unavailable" && canEdit ? () => { if (live()) void session.start(); } : undefined}
      voiceBusy={speaking} voicePhase={speech.phase} voiceDisabled={draft.sending || uploading} voiceLabel="语音听写"
      inputLabel={`发送给 ${title} 的消息`} sendLabel="发送消息" sending={draft.sending}
      placeholder={note ?? (canSend ? "发消息…" : "可以先写下一条消息…")}
      bottomInset={keyboard ? height <= 470 ? 1 : 7 : bottomInset}
      dock={speaking && session ? <DictationBar phase={speech.phase} session={session} /> : undefined}
      accessory={extras || onSpace || tooLong || (canEdit && note) ? <ScrollView keyboardShouldPersistTaps="handled"
        style={{ maxHeight: Math.max(52, Math.min(180, viewportHeight * 0.22)) }}
        contentContainerStyle={{ gap: metrics.space.xs }}>
        {tooLong && <Hint>消息与引用合计不能超过 64000 个字符，请删减后发送。</Hint>}
        {canEdit && note && <Hint>{note}</Hint>}
        {draft.quotes.length > 0 && <QuoteCards compact quotes={draft.quotes} onJump={index => {
          const q = draft.quotes[index];
          return !!q?.messageId && drafts.current().quotes[index] === q && !!onJumpQuote?.(q.messageId, q.start);
        }} onSheetChange={setQuoteOpen} onRemove={canEdit ? index => {
          const quote = draft.quotes[index]; if (quote && live()) drafts.removeQuote(scope, quote);
        } : undefined} />}
        {draft.attachments.length > 0 && <ChatReveal enter><AttachmentDock compact drafts={draft.attachments.map(item => item.draft)}
          uploads={Object.fromEntries(draft.attachments.map(item => [item.draft.localId, item.upload]))}
          disabled={!canEdit} onRemove={id => { if (live()) drafts.removeAttachment(scope, id); }}
          onRetry={formats?.length && canAttach ? item => void attach({ retry: item.localId }) : undefined} /></ChatReveal>}
        {failed && <Hint>请重试上传或移除失败的附件。</Hint>}
        {needsImage && (imageModel ? <ActionButton style={{ minHeight: 44 }} label={`用 ${botModelName(imageModel).name} 发送这条含图片的消息`}
          disabled={!ready} onPress={() => void send(imageModel)} /> : <Hint>当前模型不支持图片，请移除图片后发送。</Hint>)}
        {onSpace && <>
          {onTransfer && <BotSpaceTransferCard store={store} onToast={showToast} onPrepareAgain={onTransfer} />}
          <BotSpaceComposerChip store={store} threadId={threadId} disabled={!canEdit || draft.sending} onPress={onSpace} />
        </>}
      </ScrollView> : undefined} />
    {sheet && formats && canEdit && <CodexSheet visible title="添加附件" bottomInset={bottomInset} onClose={() => setSheet(false)}>
      {formats.includes("image/jpeg") && <SheetRow title="从相册选择图片" icon={<GalleryIcon />} note="转换为 JPEG 上传"
        onPress={() => void attach("library")} />}
      <SheetRow title="选择文件" icon={<FileIcon />} note={formats.map(mime => attachmentLabels[mime] ?? mime).join(" / ")}
        onPress={() => void attach("files")} />
    </CodexSheet>}
  </>;
});
