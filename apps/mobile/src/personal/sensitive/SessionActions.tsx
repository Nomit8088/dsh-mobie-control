import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AppState, Text, View } from "react-native";
import { choosePersonalDestination } from "./android-save.ts";
import { ApprovalRequestCard } from "../../ui/codex/ApprovalRequestCard.tsx";
import { QuestionRequestCard } from "../../ui/codex/QuestionRequestCard.tsx";
import { DeliverablePreviewModal, type PreviewFile } from "../../ui/codex/DeliverablePreview.tsx";
import { FileTypeBadge } from "../../ui/codex/FileTypeBadge.tsx";
import { formatByteSize } from "../../ui/codex/session-progress.ts";
import { ActionButton, ListRow, text } from "../../ui/codex/Primitives.tsx";
import { CodexSheet } from "../../ui/codex/Sheet.tsx";
import { useCodexColors, useCodexFonts } from "../../ui/codex/tokens.ts";
import type { PersonalPendingTarget, PersonalWorkbench, Session } from "../workbench.ts";
import { personalPreviewMode, type PersonalFile } from "./files.ts";
import type { PersonalCard, PersonalDecision } from "./pending.ts";

type PanelProps = { bench: PersonalWorkbench; close: () => void };

function PendingSheet({ bench, close, target }: PanelProps & { target?: PersonalPendingTarget }) {
  const colors = useCodexColors(), fonts = useCodexFonts();
  const [items, setItems] = useState<PersonalCard[]>([]);
  const [notice, setNotice] = useState("正在核对待办…");
  const [confirmation, setConfirmation] = useState<{ card?: PersonalCard }>({});
  const [busy, setBusy] = useState(false);
  const active = useRef<{ confirmation: typeof confirmation; submitting: boolean } | null>(null);
  function dismiss() {
    if (!active.current) return;
    active.current = null;
    bench.dismissCards();
    close();
  }
  useLayoutEffect(() => {
    const page = { confirmation, submitting: false };
    active.current = page;
    if (AppState.currentState !== "active") { dismiss(); return; }
    const listener = AppState.addEventListener("change", s => { if (s !== "active") dismiss(); });
    let timer: ReturnType<typeof setTimeout> | undefined;
    void bench.cards().then(cards => {
      if (active.current !== page) return;
      const matching = target ? cards.filter(card => card.kind === target.kind && card.pendingId === target.pendingId
        && card.interactionKey === target.interactionKey) : cards;
      setItems(matching);
      setNotice(matching.length ? "仅显示当前会话获准处理的事项。" : target ? "原请求已变化或暂时无法核实，请返回查看最新待办。" : "当前没有可在此手机处理的待办。");
      const expires = Math.min(...matching.map(c => c.expiresAt ?? Infinity));
      if (Number.isFinite(expires)) timer = setTimeout(dismiss, Math.min(2_147_483_647, Math.max(0, expires - Date.now())));
    }).catch(() => { if (active.current === page) setNotice("未能核对待办，请关闭后重新查看。"); });
    return () => {
      clearTimeout(timer);
      listener.remove();
      if (active.current === page) { active.current = null; bench.dismissCards(); }
    };
  }, [bench, target]);
  function current() {
    const page = active.current;
    return page && page.confirmation === confirmation && !page.submitting && !busy && AppState.currentState === "active" ? page : null;
  }
  function confirm(card?: PersonalCard) {
    const page = current();
    if (!page) return;
    // Cancelling and then reopening the same card must not revive its previous buttons.
    page.confirmation = card ? { card } : {};
    setConfirmation(page.confirmation);
  }
  async function submit(card: PersonalCard, decision: PersonalDecision) {
    const page = current();
    if (!page) return;
    page.submitting = true;
    page.confirmation = {};
    setConfirmation(page.confirmation);
    setBusy(true);
    try {
      const result = await bench.respond(card, decision);
      if (active.current !== page) return;
      setNotice(result.status === "completed" ? "电脑已确认本次处理结果。" : result.status === "accepted" ? "已提交，结算结果待核实。"
        : result.status === "not_dispatched" ? "未发送。请重新打开待办，核对后再决定是否提交。" : "结果待核实，请查询原操作。");
    } catch { if (active.current === page) setNotice("无法确认本次处理，请核对原操作和电脑上的实际结果。"); }
    finally {
      if (active.current === page) {
        page.submitting = false;
        setBusy(false); setItems(previous => previous.filter(c => c !== card));
      }
    }
  }
  return <CodexSheet visible onClose={dismiss} title="会话待办" bottomInset={0} avoidKeyboard>
    <View style={{ padding: 16, gap: 12 }}>
      <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.textSecondary })}>{notice}</Text>
      {items.map(card => card.kind === "approval" ? <ApprovalRequestCard key={card.interactionKey} toolName={card.toolName}
        displayReason={card.displayReason} reason={card.reason} commandText={card.commandText} diffText={card.diffText}
        busy={busy} answerable={card.answerable} confirming={confirmation.card === card}
        onConfirmChange={yes => confirm(yes ? card : undefined)}
        onRespond={value => void submit(card, { kind: "approval", value })} />
        : <QuestionRequestCard key={card.interactionKey} pendingId={card.pendingId} phase={card.phase} questions={card.questions}
          answerable={card.answerable} busy={busy} onAnswer={answers => void submit(card, { kind: "question", answers })} />)}
    </View>
  </CodexSheet>;
}

function FileSheet({ bench, close }: PanelProps) {
  const colors = useCodexColors(), fonts = useCodexFonts();
  const [files] = useState(() => bench.files());
  const [items, setItems] = useState<PersonalFile[]>([]);
  const [selected, setSelected] = useState<PersonalFile>();
  const [preview, setPreview] = useState<PreviewFile>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("正在读取交付文件…");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const generation = useRef(0);
  const saving = useRef(false);
  function reset() {
    generation.current++;
    files.cancel();
    setSelected(undefined); setPreview(undefined); setNotice(""); setError(""); setBusy(false);
    saving.current = false;
  }
  useEffect(() => {
    const initial = ++generation.current;
    void files.list().then(page => {
      if (initial !== generation.current) return;
      setItems(page.items);
      setMessage(!page.items.length ? "此会话暂无可读取的交付文件。" : page.truncated ? "仅显示最近的交付文件。" : "仅展示本会话工作区内可读取的交付文件。");
    }).catch(() => { if (initial === generation.current) setMessage("文件列表暂不可用，请稍后重新查看。"); });
    return () => { generation.current++; files.cancel(); };
  }, [files]);
  async function open(file: PersonalFile) {
    reset();
    const attempt = generation.current;
    setSelected(file);
    if (!personalPreviewMode(file)) {
      setPreview({ mode: "download", bytes: new Uint8Array(), name: file.name, byteLength: file.bytes });
      return;
    }
    try {
      const result = await files.preview(file);
      if (generation.current === attempt) setPreview(result);
    } catch { if (generation.current === attempt) setError("文件内容或权限可能已变化，请重新打开交付文件列表。"); }
  }
  async function save(file: PersonalFile) {
    if (saving.current) return;
    const attempt = generation.current;
    saving.current = true;
    setBusy(true); setNotice("");
    try {
      await files.save(file, () => choosePersonalDestination(bench.client, file.name));
      if (generation.current === attempt) setNotice("已保存到所选目录。该副本不随电脑撤权删除。");
    } catch (cause) {
      if (generation.current === attempt) {
        setPreview(undefined);
        setError(cause instanceof Error && cause.message === "file/cleanup-unknown"
          ? "保存中断，无法确认是否已移除不完整的副本。请检查所选目录。"
          : "保存已取消或未完成，请检查可用空间和权限，再重新打开文件列表。");
      }
    } finally {
      if (generation.current === attempt) { setBusy(false); saving.current = false; }
    }
  }
  if (selected) return <DeliverablePreviewModal visible title={selected.name} subtitle={formatByteSize(selected.bytes)}
    file={preview} notice={notice || (preview && !error ? "保存后副本由你管理，电脑撤权不会删除。" : "")} error={error ? { message: error } : null} loading={!preview && !error} busy={busy}
    onBack={reset} onClose={close} onSave={preview && !error ? { label: "保存到手机", onPress: () => void save(selected) } : undefined} />;
  return <CodexSheet visible onClose={close} title="交付文件" bottomInset={0}>
    <Text style={text(fonts.small, { color: colors.textSecondary, paddingHorizontal: 16 })}>{message}</Text>
    {items.map(file => <ListRow key={`${file.seq}:${file.index}`} onPress={() => void open(file)} accessibilityLabel={file.name}
      style={{ flexDirection: "row", gap: 12, alignItems: "center" }}>
      <FileTypeBadge name={file.name} /><View style={{ flex: 1, gap: 4 }}>
        <Text style={text(fonts.body, { color: colors.text })}>{file.name}</Text>
        <Text style={text(fonts.small, { color: colors.textSecondary })}>{formatByteSize(file.bytes)} · {personalPreviewMode(file) ? "可预览" : "仅保存"}</Text>
      </View>
    </ListRow>)}
  </CodexSheet>;
}

export function SessionActions({ bench, session, revision, initialPending }: {
  bench: PersonalWorkbench; session: Session; revision: number; initialPending?: PersonalPendingTarget;
}) {
  const [panel, setPanel] = useState<"pending" | "target" | "files" | undefined>(initialPending ? "target" : undefined);
  const close = () => setPanel(undefined);
  if (!session.canAnswer && !session.canApprove && !session.canReadFiles) return null;
  return <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
    {(session.canAnswer || session.canApprove) && <ActionButton size="sm" label="会话待办" onPress={() => setPanel("pending")} />}
    {session.canReadFiles && <ActionButton size="sm" label="交付文件" onPress={() => setPanel("files")} />}
    {(panel === "pending" || panel === "target") && <PendingSheet key={revision} bench={bench} close={close} target={panel === "target" ? initialPending : undefined} />}
    {panel === "files" && <FileSheet bench={bench} close={close} />}
  </View>;
}
