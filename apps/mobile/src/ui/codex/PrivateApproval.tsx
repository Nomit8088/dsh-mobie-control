import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo, AppState, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { isBotChatModelId, type BotConfirmDecision, type BotPrivateCard, type BotPrivateEdit } from "@dsh-mobile/protocol";
import type { BotConfirmationEntry, BotStore } from "../../store/bot-store.ts";
import { approvalFields, approvalService, approvalOptions, approvalStatus, approvalThread, BOT_REJECTION_LIMIT, currentApproval, latestApprovals,
  pendingApprovalIds, reviewBasis, sameApproval } from "../../chat/private-approval.ts";
import { CardFocus, ChatReveal } from "./ChatEffects.tsx";
import { ConnectorIcon } from "./ConnectorIcon.tsx";
import { AlertCircleIcon, CheckIcon, ChevronRightIcon, ClockIcon, CloseIcon, FitIcon, MonitorIcon, PencilIcon, QuestionCircleIcon, RefreshIcon, ShieldIcon, SparkIcon, SuccessIcon } from "./icons.tsx";
import { ActionButton, text } from "./Primitives.tsx";
import { CodexSheet, SheetRow } from "./Sheet.tsx";
import { formatRemainingTtl } from "./bot-ui-helpers.ts";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

const clockListeners = new Set<() => void>();
let clock: ReturnType<typeof setInterval> | undefined;
let changes: ReturnType<typeof AppState.addEventListener> | undefined;
function tick() { for (const notify of clockListeners) notify(); }
function syncClock() {
  clearInterval(clock);
  if (clockListeners.size && AppState.currentState === "active") {
    tick();
    clock = setInterval(tick, 1000);
  }
}
function subscribeClock(notify: () => void) {
  clockListeners.add(notify);
  if (clockListeners.size === 1) {
    changes = AppState.addEventListener("change", syncClock);
    syncClock();
  }
  return () => {
    clockListeners.delete(notify);
    if (!clockListeners.size) { clearInterval(clock); changes?.remove(); }
  };
}
const noClock = () => () => {};
const second = () => Math.floor(Date.now() / 1000);

/** The title only changes when the set or ordering changes, never on each tick. */
export function usePendingApprovalIds(store: BotStore | undefined, legacy: readonly BotConfirmationEntry[]) {
  const cards = useSyncExternalStore(store?.subscribe ?? noClock, () => store?.getSnapshot().active?.privateCards);
  const checking = useSyncExternalStore(store?.subscribe ?? noClock, () => store?.getSnapshot().active?.privateChecking);
  const thread = useSyncExternalStore(store?.subscribe ?? noClock, () => approvalThread(store?.getSnapshot().active));
  const offset = useSyncExternalStore(store?.subscribe ?? noClock, () => store?.getSnapshot().active?.privateServerOffset);
  const getIds = useMemo(() => {
    let previous: readonly string[] = [];
    return () => {
      const ids = pendingApprovalIds(store?.getSnapshot().active, legacy);
      if (ids.length !== previous.length || ids.some((id, index) => id !== previous[index])) previous = ids;
      return previous;
    };
  }, [store, legacy, cards, checking, thread, offset]);
  return useSyncExternalStore(getIds().length ? subscribeClock : noClock, getIds);
}

type ApprovalProps = { store: BotStore; confirmId: string; onOpenComputer?: () => void };
type EditMode = "edit" | "ask";
type Loaded = NonNullable<Awaited<ReturnType<BotStore["loadPrivateCard"]>>>;

function useApproval({ store, confirmId }: ApprovalProps) {
  const card = useSyncExternalStore(store.subscribe, () => currentApproval(store.getSnapshot().active, confirmId));
  const offset = useSyncExternalStore(store.subscribe, () => store.getSnapshot().active?.privateServerOffset ?? 0);
  const checking = useSyncExternalStore(store.subscribe, () => !!store.getSnapshot().active?.privateChecking?.includes(confirmId));
  useSyncExternalStore(!checking && card?.decision === "pending" && card.expiresAt > Date.now() + offset ? subscribeClock : noClock, second);
  return { card, checking, ttl: formatRemainingTtl(card?.expiresAt ?? 0, Date.now() + offset) };
}

function CheckDecision({ store, confirmId }: ApprovalProps) {
  const [busy, setBusy] = useState(false);
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <>
    <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.v2Amber })}>决定待核实，可能已经送达。请先查询原请求。</Text>
    <ActionButton label={busy ? "正在核实…" : "核实原请求"} icon={<RefreshIcon size={16} color={colors.text} />} disabled={busy} onPress={() => {
      setBusy(true);
      void store.verifyPrivateDecision(confirmId).catch(() => {}).finally(() => setBusy(false));
    }} />
  </>;
}

function Result({ card }: { card: BotPrivateCard }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { decision, execution } = approvalStatus(card);
  const Icon = card.execution === "unknown" ? QuestionCircleIcon : card.execution === "failed" ? AlertCircleIcon
    : card.decision !== "approved" || card.execution === "not_executed" ? CloseIcon
    : card.execution === "succeeded" ? SuccessIcon : ClockIcon;
  const ink = card.execution === "failed" ? colors.danger : card.execution === "unknown" ? colors.v2Amber
    : card.execution === "succeeded" ? colors.v2Green : colors.textSecondary;
  return <ChatReveal signal={card.decision} style={{ gap: 4 }}>
    <View style={styles.row} accessible accessibilityLiveRegion="polite" accessibilityLabel={`${decision}，${card.title}，${execution}`}>
      <Icon size={20} color={ink} />
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={text(fonts.body, { weight: "600", color: colors.text })}>{decision} · {card.title}</Text>
        <Text style={text(fonts.small, { color: ink })}>{execution}</Text>
      </View>
    </View>
  </ChatReveal>;
}

function Heading({ card, store, status }: { card: BotPrivateCard; store: BotStore; status: string }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const active = store.getSnapshot().active;
  const service = approvalService(card, active?.pendingConfirmations.find(c => c.confirmation.confirmId === card.confirmId)?.confirmation.toolName);
  const Icon = service.computer ? MonitorIcon : ShieldIcon;
  return <View style={[styles.row, { flex: 1 }]}>
    {service.icon ? <ConnectorIcon kind={service.icon} size={36} /> : <View style={[styles.mark, { backgroundColor: colors.bg, borderColor: colors.hairline }]}>
      <Icon size={19} color={colors.replyActionInk} />
    </View>}
    <View style={{ flex: 1 }}>
      <Text style={text(fonts.body, { color: colors.text, weight: "600", lineHeight: Math.round(fonts.body * 1.48) })}>{card.title}</Text>
      <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{[service.name, status, card.revision > 1 && card.decision === "pending" && `第 ${card.revision} 版`].filter(Boolean).join(" · ")}</Text>
    </View>
  </View>;
}

function Summary({ card, detail, compact = false, onOpenComputer, edit, botName, tool }: {
  card: BotPrivateCard; detail?: Loaded; compact?: boolean; onOpenComputer?: () => void; edit?: (mode: EditMode) => void; botName?: string;
  tool?: string;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [expanded, setExpanded] = useState(false);
  const rows = approvalFields(detail ?? { schemaVersion: 1, card, complete: false, details: [] }, compact, tool);
  const label = expanded ? "收起" : rows.some(row => row.label === "正文") ? "展开正文" : "展开完整内容";
  const link = text(fonts.small, { color: colors.replyActionInk, weight: "600", flexShrink: 1 });
  return <>
    <View style={{ gap: compact ? 0 : 7 }}>{rows.map(({ label, value, collapsible }, i) => compact && collapsible && !expanded ? null :
      <View key={i} style={compact ? [styles.compact, { borderTopColor: colors.border }] : [styles.field, { backgroundColor: colors.bgRow }]}>
        <Text style={text(fonts.tiny, { color: colors.textSecondary, maxWidth: compact ? "38%" : undefined })}>{label}</Text>
        <Text selectable style={text(compact ? fonts.small : fonts.body, { flex: compact ? 1 : undefined, textAlign: compact ? "right" : "left",
          lineHeight: Math.round((compact ? fonts.small : fonts.body) * 1.55), textDecorationLine: label === "原时间" ? "line-through" : "none",
          color: label === "原时间" ? colors.textSecondary : label === "新时间" ? colors.v2Green : colors.text })}>{value}</Text>
      </View>)}</View>
    {compact && rows.some(row => row.collapsible) && <Pressable accessibilityRole="button" accessibilityState={{ expanded }}
      accessibilityLabel={label} style={[styles.link, { minHeight: 32, marginTop: -7, alignSelf: "flex-start" }]} onPress={() => setExpanded(!expanded)}>
      <Text style={link}>{label}</Text><View style={{ transform: [{ rotate: expanded ? "-90deg" : "90deg" }] }}><ChevronRightIcon size={12} color={colors.replyActionInk} /></View>
    </Pressable>}
    <Text style={text(fonts.tiny, { color: colors.textSecondary, lineHeight: Math.round(fonts.tiny * 1.6) })}>{[!compact && card.impact, card.risk].filter(Boolean).join(" · ")}</Text>
    {card.review && <Text style={text(fonts.small, { color: colors.replyActionInk })}>{reviewBasis(card)}</Text>}
    {edit && !!detail?.editable?.length && <View style={[styles.actions, { gap: 18 }]}>
      <Pressable accessibilityRole="button" style={styles.edit} onPress={() => edit("edit")}><PencilIcon size={15} color={colors.replyActionInk} /><Text style={link}>自己编辑</Text></Pressable>
      <Pressable accessibilityRole="button" style={styles.edit} onPress={() => edit("ask")}><SparkIcon size={15} color={colors.replyActionInk} /><Text style={link}>让{botName ?? "Bot"}修改</Text></Pressable>
    </View>}
    {onOpenComputer && <Pressable accessibilityRole="button" onPress={onOpenComputer} style={[styles.preview, { backgroundColor: colors.v2Tint }]}>
      <MonitorIcon size={16} color={colors.replyActionInk} /><Text style={[link, { flex: 1 }]}>查看电脑画面</Text>
      <FitIcon size={14} color={colors.replyActionInk} />
    </Pressable>}
  </>;
}

export const PrivateApprovalCard = memo(function PrivateApprovalCard(props: ApprovalProps & {
  focusPulse?: number; onDetailChange?: (open: boolean) => void; inline?: boolean;
}) {
  const { store, confirmId, focusPulse, onDetailChange, onOpenComputer } = props;
  const { card, ttl, checking } = useApproval(props);
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const trigger = useRef<React.ComponentRef<typeof Pressable>>(null);
  const [panel, setPanel] = useState<"review" | EditMode | null>(null);
  const [preview, setPreview] = useState<Loaded>();
  const [generation, invalidate] = useState(0);
  const context = useSyncExternalStore(store.subscribe, () => store.getSnapshot().active?.context);
  const tool = useSyncExternalStore(store.subscribe, () => store.getSnapshot().active?.pendingConfirmations.find(c => c.confirmation.confirmId === confirmId)?.confirmation.toolName);
  const inspect = !!card && !checking && !ttl.expired && card.decision === "pending";
  useEffect(() => {
    let disposed = false;
    const clear = () => { disposed = true; setPreview(undefined); invalidate(n => n + 1); };
    const unsubscribe = store.subscribeConnectorChanged?.(clear);
    const app = AppState.addEventListener?.("change", clear);
    if (inspect && AppState.currentState === "active") {
      void store.loadPrivateCard(confirmId).then(result => {
        if (!disposed && result && AppState.currentState === "active" && store.getSnapshot().active?.context === context
          && sameApproval(result.card, card)) setPreview(result);
      }, () => {});
    }
    return () => { disposed = true; app?.remove(); unsubscribe?.(); };
  }, [store, confirmId, card, context, inspect, generation]);
  const openPanel = !!panel && !!card;
  useEffect(() => {
    if (!openPanel || !onDetailChange) return;
    onDetailChange(true);
    return () => onDetailChange(false);
  }, [openPanel, onDetailChange]);
  if (!card) return null;
  const open = () => setPanel("review");
  const close = () => {
    setPanel(null);
    requestAnimationFrame(() => {
      if (trigger.current) AccessibilityInfo.sendAccessibilityEvent(trigger.current, "focus");
    });
  };
  const pending = card.decision === "pending";
  // BotStore binds the reviewed fields to this exact card object in the current session.
  const loaded = inspect && preview?.card === card ? preview : undefined;
  return <View style={[styles.card, { backgroundColor: colors.bgElevated, borderColor: colors.borderStrong }]}>
    {pending ? <>
      <View style={styles.row}>
        <Heading card={card} store={store} status={checking ? "决定待核实" : ttl.expired ? "请求已到期" : "待你确认"} />
        <Pressable ref={trigger} accessibilityRole="button" accessibilityLabel={`核对详情，${card.target}`} onPress={open} style={styles.link}>
          <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>详情</Text><ChevronRightIcon size={14} color={colors.textSecondary} />
        </Pressable>
      </View>
      {checking ? <CheckDecision store={store} confirmId={confirmId} /> : ttl.expired ? <Text style={text(fonts.tiny, { color: colors.warn })}>已到期，等待节点核实</Text> : <>
        <Summary key={`summary:${card.revision}`} compact card={card} detail={loaded} tool={tool} botName={store.getSnapshot().active?.displayName}
          edit={setPanel} onOpenComputer={onOpenComputer} />
        {card.mode !== "dispatch" && <DecisionControls key={card.revision} store={store}
          detail={loaded ?? { schemaVersion: 1, card, complete: false, details: [] }} inline onReview={open} />}
      </>}
    </> : <>
      <Pressable ref={trigger} onPress={open} style={styles.row} accessibilityRole="button"
        accessibilityLabel={`查看审批记录，${card.target}，${approvalStatus(card).decision}，${approvalStatus(card).execution}`}>
        <Heading card={card} store={store} status={approvalStatus(card).decision} />
        <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>详情</Text><ChevronRightIcon color={colors.textSecondary} />
      </Pressable>
      <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: card.execution === "succeeded" ? colors.v2Green
        : card.execution === "failed" || card.execution === "unknown" ? colors.v2Amber : colors.textSecondary })}>{approvalStatus(card).execution}</Text>
    </>}
    {panel && <PrivateApprovalDetails key={confirmId} store={store} confirmId={confirmId} onClose={close}
      initialEdit={panel === "review" ? undefined : { mode: panel, revision: card.revision }} onOpenComputer={onOpenComputer} />}
    <CardFocus pulse={focusPulse ?? 0} />
  </View>;
});

export function PrivateApprovalDetails(props: ApprovalProps & {
  onShown?: () => void; onUnavailable?: () => void; onClose: () => void; initialEdit?: { mode: EditMode; revision: number };
}) {
  const { store, confirmId, onClose, onOpenComputer } = props;
  const [edit, setEdit] = useState(props.initialEdit);
  const { card, ttl, checking } = useApproval(props);
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const context = useSyncExternalStore(store.subscribe, () => store.getSnapshot().active?.context);
  const thread = useSyncExternalStore(store.subscribe, () => approvalThread(store.getSnapshot().active));
  const [origin] = useState({ context, thread, confirmId });
  const [detail, setDetail] = useState<Loaded | null>();
  const [shown, setShown] = useState(false);
  const [laidOut, setLaidOut] = useState<Loaded>();
  const [attempt, setAttempt] = useState(0);
  const callbacks = useRef(props);
  callbacks.current = props;
  const closed = useRef(false);
  const reported = useRef(false);
  const valid = !!thread && context === origin.context && thread === origin.thread && confirmId === origin.confirmId;
  const validCard = valid && detail && sameApproval(detail.card, card) ? detail : undefined;
  useEffect(() => {
    if (!valid || (detail && !card)) {
      callbacks.current.onUnavailable?.();
      callbacks.current.onClose();
      return;
    }
    if (validCard || AppState.currentState !== "active") return;
    let disposed = false;
    void store.loadPrivateCard(confirmId).then(result => {
      if (disposed) return;
      const active = store.getSnapshot().active;
      setDetail(result && active?.context === context && sameApproval(result.card, currentApproval(active, confirmId)) ? result : null);
    }, () => { if (!disposed) setDetail(null); });
    return () => { disposed = true; };
  }, [store, confirmId, context, valid, card?.revision, attempt]);
  useEffect(() => {
    const unsubConnector = store.subscribeConnectorChanged?.(() => {
      setDetail(undefined);
      setAttempt(n => n + 1);
    });
    const appSub = typeof AppState.addEventListener === "function"
      ? AppState.addEventListener("change", next => {
          if (next !== "active") { setDetail(undefined); setEdit(undefined); }
          setAttempt(n => n + 1);
        })
      : undefined;
    return () => {
      unsubConnector?.();
      appSub?.remove();
    };
  }, [store]);
  useEffect(() => {
    if (closed.current || reported.current) return;
    if (detail === null) {
      reported.current = true;
      callbacks.current.onUnavailable?.();
    }
    else if (shown && validCard && laidOut === validCard && AppState.currentState === "active") {
      reported.current = true;
      callbacks.current.onShown?.();
    }
  }, [shown, detail, laidOut, validCard]);
  useEffect(() => {
    closed.current = false;
    return () => { closed.current = true; };
  }, []);
  const close = () => {
    if (closed.current) return;
    closed.current = true;
    onClose();
  };
  const retry = () => { setDetail(undefined); setAttempt(n => n + 1); };
  if (!valid) return null;
  const active = store.getSnapshot().active;
  const topic = active?.threads?.find(item => item.threadId === thread)?.title;
  const botName = active?.displayName ?? "Bot";
  const canEdit = validCard?.editable && card?.decision === "pending" && !ttl.expired && !checking;
  if (canEdit && edit && validCard && edit.revision === card?.revision) return <EditPreview key={`${card.revision}:${edit.mode}`}
    store={store} mode={edit.mode} detail={validCard} botName={botName} onCancel={() => props.initialEdit ? close() : setEdit(undefined)}
    onSaved={updated => { setEdit(undefined); setDetail(updated); }} />;
  return <CodexSheet key={`${confirmId}:${card?.revision}`} visible onClose={close} onShown={() => setShown(true)} bottomInset={0} avoidKeyboard
    title={!card || card.decision === "pending" ? "核对操作" : "审批记录"}>
    <View accessibilityViewIsModal style={styles.panel}>
      {validCard && card ? <>
        <View key={card.revision} style={{ gap: 8 }} onLayout={({ nativeEvent: { layout } }) => {
          if (layout.width > 0 && layout.height > 0) setLaidOut(validCard);
        }}>
          {card.decision === "pending" ? <View style={styles.row}><Heading card={card} store={store} status={checking ? "决定待核实" : ttl.expired ? "已过期" : "待你确认"} /></View>
            : <Result card={card} />}
          <Summary key={card.revision} card={card} detail={validCard} botName={botName}
            edit={canEdit ? mode => setEdit({ mode, revision: card.revision }) : undefined}
            onOpenComputer={onOpenComputer && (() => { close(); onOpenComputer(); })} />
          {card.review && <>
            {(card.review.hostId || card.review.origin || card.review.project) && <Text selectable style={text(fonts.small, { color: colors.textSecondary })}>
              {[card.review.hostId, card.review.origin, card.review.project].filter(Boolean).join(" · ")}
            </Text>}
            {card.review.tabId && <Text selectable style={text(fonts.tiny, { color: colors.textSecondary })}>专属 Chrome 标签页 · {card.review.tabId}</Text>}
            {card.review.route !== "node" && isBotChatModelId(card.review.reviewModelId) && <Text selectable style={text(fonts.small, { color: colors.textSecondary })}>
              审核模型 · {card.review.reviewModelId}
            </Text>}
          </>}
        </View>
        {!validCard.complete && <Text style={text(fonts.small, { color: colors.warn })}>{card.decision === "pending"
          ? "必要内容不完整或已截断，请重新生成可核对的预览。" : "仅保留审批摘要，部分参数已移除。"}</Text>}
        <Text selectable style={text(fonts.tiny, { color: colors.textSecondary })}>{botName} · {topic ?? thread}　请求 {card.confirmId} · 第 {card.revision} 版</Text>
        {checking ? <CheckDecision store={store} confirmId={confirmId} /> : card.decision === "pending" && !ttl.expired && card.mode !== "dispatch" && <DecisionControls key={`${confirmId}:${card.revision}`}
          store={store} detail={validCard} />}
        {!checking && card.decision !== "revoked" && (ttl.expired && card.decision === "pending" || card.execution === "unknown" || card.execution === "running" || card.execution === "waiting")
          && <ActionButton label={card.execution === "unknown" ? "核实原操作" : "核实原请求"} icon={<RefreshIcon size={16} color={colors.text} />} onPress={retry} />}
      </> : <>
        <Text accessibilityLiveRegion="polite" style={text(fonts.body, { color: colors.textSecondary })}>
          {detail === null ? "无法读取原请求，请检查连接或访问权限。" : "正在核对原请求…"}</Text>
        {detail === null && <ActionButton label="重新读取" onPress={retry} />}
      </>}
    </View>
  </CodexSheet>;
}

const fieldLabel: Record<BotPrivateEdit["key"], string> = { to: "收件人", cc: "抄送", bcc: "密送", subject: "主题", body: "正文",
  summary: "标题", start: "开始时间", end: "结束时间", attendees: "受邀人（邮箱用逗号分隔）", description: "说明", location: "地点", name: "文件名", content: "内容", title: "标题" };

function EditPreview({ store, detail, mode, botName, onSaved, onCancel }: {
  store: BotStore; detail: Loaded; mode: EditMode; botName: string; onSaved: (detail: Loaded) => void; onCancel: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [fields, setFields] = useState(detail.editable ?? []);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const locked = useRef(false);
  const { card } = detail;
  const ask = mode === "ask";
  const calendar = fields.some(field => field.key === "start" || field.key === "end" || field.key === "summary");
  const changes = fields.filter(field => detail.editable?.some(item => item.key === field.key && item.value !== field.value));
  const save = async () => {
    if (locked.current || AppState.currentState !== "active" || !approvalOptions(store.getSnapshot().active, detail).canApprove) return;
    locked.current = true;
    setBusy(true); setError(false);
    try {
      const next = await store.revisePrivateCard(card, ask ? { prompt: prompt.trim() } : { changes });
      if (next) onSaved(next);
      else setError(true);
    } catch { setError(true); }
    finally { locked.current = false; setBusy(false); }
  };
  const input = (label: string, value: string, multiline: boolean, change: (value: string) => void) => <>
    <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{label}</Text>
    <TextInput accessibilityLabel={label} value={value} onChangeText={change} multiline={multiline} editable={!busy}
      placeholder={ask ? "想怎么调整？" : undefined} placeholderTextColor={colors.textTertiary} maxLength={ask ? 240 : 2000}
      style={text(fonts.body, { backgroundColor: colors.bgRow, borderColor: colors.border, color: colors.text, borderRadius: 12,
        padding: 11, borderWidth: 1, textAlignVertical: "top", lineHeight: Math.round(fonts.body * 1.45), minHeight: multiline ? ask ? 90 : 134 : 44 })} />
  </>;
  return <CodexSheet visible title={ask ? `让${botName}修改` : "编辑内容"} bottomInset={0} avoidKeyboard onClose={onCancel}>
    <View accessibilityViewIsModal style={styles.panel}>
      {ask ? <>
        <Text style={text(fonts.small, { color: colors.textSecondary })}>{card.title} · 第 {card.revision} 版</Text>
        {input("修改要求", prompt, true, setPrompt)}
        <View style={styles.actions}>{(calendar ? ["改到明天下午四点", "精简说明"] : ["再简短一点", "语气更正式", "补充横屏检查"]).map(idea =>
          <Pressable key={idea} disabled={busy} accessibilityRole="button" onPress={() => setPrompt(idea)}
            style={{ paddingVertical: 8, paddingHorizontal: 10, borderRadius: 16, backgroundColor: colors.bgPill }}>
            <Text style={text(fonts.small, { color: colors.text })}>{idea}</Text>
          </Pressable>)}</View>
      </> : fields.map(({ key, value }) => <View key={key} style={{ gap: 7 }}>
        {input(key === "body" && card.title.includes("GitLab") ? "评论" : fieldLabel[key], value, ["body", "description", "content"].includes(key),
          next => setFields(previous => previous.map(row => row.key === key ? { key, value: next } : row)))}
      </View>)}
      <Text style={text(fonts.tiny, { color: colors.textSecondary })}>仅更新待核对的内容，不会执行操作。</Text>
      {error && <Text accessibilityRole="alert" style={text(fonts.small, { color: colors.warn })}>未能更新预览，请核对原请求和修改内容。</Text>}
      <ActionButton label={busy ? "正在更新预览…" : ask ? "生成新预览" : "更新预览"} variant="primary"
        disabled={busy || (ask ? !prompt.trim() : changes.length === 0)} onPress={save} />
    </View>
  </CodexSheet>;
}

// Protect neighbouring cards when a decision shrinks the current item under a second tap.
const lastDecision = new WeakMap<BotStore, { threadId: string; at: number }>();
function DecisionControls({ store, detail, inline, onReview }: {
  store: BotStore; detail: Loaded; inline?: boolean; onReview?: () => void;
}) {
  const { card } = detail;
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const locked = useRef(false);
  const live = useSyncExternalStore(store.subscribe, () => store.getSnapshot().active?.pendingConfirmations.find(row => row.confirmation.confirmId === card.confirmId));
  const mode = useSyncExternalStore(store.subscribe, () => store.getSnapshot().active?.computerStateMode);
  const { canReject, canApprove, canGrantTurn } = approvalOptions(store.getSnapshot().active, detail);
  const submit = async (decision: BotConfirmDecision) => {
    if (locked.current || AppState.currentState !== "active" || reason.length > BOT_REJECTION_LIMIT) return;
    const current = approvalOptions(store.getSnapshot().active, detail);
    if (decision.approved ? !current.canApprove || (decision.grantScope === "turn" && !current.canGrantTurn) : !current.canReject) return;
    const previous = lastDecision.get(store);
    if (previous?.threadId === card.source.threadId && performance.now() - previous.at < 650) return;
    lastDecision.set(store, { threadId: card.source.threadId, at: performance.now() });
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      if (!await store.decidePrivateCard(card, decision) && !store.getSnapshot().active?.privateChecking?.includes(card.confirmId)) {
        setError("未能提交决定，请检查连接并重新核对原请求。");
      }
    } catch { setError("决定尚未核实，请重新查看原请求。"); }
    finally { locked.current = false; setBusy(false); }
  };
  if ((live?.confirmation.toolName?.startsWith("bot_computer_") || card.review?.hostId) && mode && ["human_takeover", "yielding", "estop"].includes(mode)) {
    return <Text style={text(fonts.small, { color: colors.v2Amber })}>{mode === "estop" ? "已急停，原操作不会自动继续。" : "你正在控制电脑，交还 Bot 后可以处理审批。"}</Text>;
  }
  const review = inline && card.needsSecondCheck;
  return <>
    {!inline && !detail.complete && card.mode === "live" && <>
      <TextInput value={reason} onChangeText={setReason} multiline maxLength={BOT_REJECTION_LIMIT} editable={!busy}
        accessibilityLabel="拒绝原因，选填，最多 512 字符" placeholder="拒绝原因（选填）" placeholderTextColor={colors.textSecondary}
        style={text(fonts.small, { minHeight: 44, maxHeight: 120, color: colors.text, backgroundColor: colors.bgRow, borderRadius: 12, padding: 12 })} />
      {!detail.complete && card.mode === "live" && canReject && !reason && <ActionButton label="填写重新生成请求" disabled={busy}
        onPress={() => setReason("请重新生成可核对的预览，说明操作对象和变更内容，不要显示敏感信息。")} />}
    </>}
    <View style={styles.actions}>
      <ActionButton label="拒绝" accessibilityLabel={`拒绝，${card.title}，${card.target}`} icon={review ? undefined : <CloseIcon size={15} color={colors.text} />}
        style={styles.decision} disabled={busy || !canReject} onPress={() => submit({ approved: false, ...(reason.trim() ? { reason: reason.trim() } : {}) })} />
      {review ? <ActionButton label="核对操作" accessibilityLabel={`核对操作，${card.title}，${card.target}`} variant="primary"
        icon={<ChevronRightIcon size={14} color={colors.invert} />} style={[styles.decision, { flexDirection: "row-reverse", gap: 5 }]}
        disabled={busy} onPress={() => onReview?.()} /> : <ActionButton label="允许" accessibilityLabel={`允许，${card.title}，${card.target}`}
        icon={<CheckIcon size={15} color={colors.invert} />} variant="primary" style={styles.decision} disabled={busy || !canApprove}
        onPress={() => submit({ approved: true, grantScope: "once" })} />}
    </View>
    {!inline && canGrantTurn && <ActionButton label="本回合免再问" disabled={busy} onPress={() => submit({ approved: true, grantScope: "turn" })} />}
    {busy && <View style={styles.row}><ClockIcon size={16} color={colors.v2Amber} />
      <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.v2Amber })}>正在提交决定，等待回执…</Text></View>}
    {!!error && <Text accessibilityRole="alert" style={text(fonts.small, { color: colors.warn })}>{error}</Text>}
  </>;
}

export function PrivateApprovalList({ store, visible, history, legacy = [], onClose, onSelect }: {
  store: BotStore; visible: boolean; history: boolean; legacy?: readonly BotConfirmationEntry[];
  onClose: () => void; onSelect: (confirmId: string) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const thread = useSyncExternalStore(store.subscribe, () => approvalThread(store.getSnapshot().active));
  const cards = useSyncExternalStore(store.subscribe, () => store.getSnapshot().active?.privateCards);
  const checking = useSyncExternalStore(store.subscribe, () => store.getSnapshot().active?.privateChecking);
  const pending = usePendingApprovalIds(visible ? store : undefined, legacy);
  const records = latestApprovals(cards ?? [], thread ?? null);
  const ids = history ? [...new Set([...pending, ...records.keys()])] : pending;
  return <CodexSheet visible={visible && !!thread} onClose={onClose} bottomInset={0} title={history ? "审批记录" : "待确认"}>
    {!ids.length && <Text style={text(fonts.body, { color: colors.textSecondary, padding: metrics.space.xl })}>当前话题暂无{history ? "审批记录" : "待确认事项"}</Text>}
    {ids.map(id => {
      const card = records.get(id);
      const old = legacy.find(item => item.confirmation.confirmId === id)?.confirmation;
      if (!card && !old) return null;
      const title = `${card?.title ?? old?.title} · ${card?.target ?? old?.summary}`;
      const status = card ? approvalStatus(card) : undefined;
      const state = checking?.includes(id) ? " · 决定待核实" : history && status ? ` · ${status.decision} · ${status.execution}` : "";
      const note = [`${new Date(card?.updatedAt ?? old!.createdAt).toLocaleString()} · ${id.slice(-8)}${state}`, card && reviewBasis(card)].filter(Boolean).join(" · ");
      return <SheetRow key={id} title={title} note={note} accessibilityLabel={`定位${title}，${note}`}
        onPress={() => { onClose(); onSelect(id); }} trailing={<ChevronRightIcon color={colors.textSecondary} />} />;
    })}
  </CodexSheet>;
}

const styles = StyleSheet.create({
  card: { borderRadius: metrics.radius.card, borderWidth: 1, padding: metrics.space.md, gap: 8, marginVertical: 6 },
  mark: { width: 36, height: 36, borderWidth: 1, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  compact: { borderTopWidth: 1, paddingVertical: 7, flexDirection: "row", gap: 8, alignItems: "baseline" },
  edit: { minHeight: 34, flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 1 },
  decision: { flex: 1, paddingHorizontal: 7, paddingVertical: 9, minHeight: 44, borderRadius: 24 },
  preview: { flexDirection: "row", gap: 8, alignItems: "center", padding: 10, borderRadius: 11 },
  row: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: metrics.space.sm },
  link: { minHeight: 44, minWidth: 44, flexDirection: "row", alignItems: "center", gap: 4 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm },
  panel: { paddingHorizontal: metrics.space.lg, paddingBottom: 18, gap: 13 },
  field: { borderRadius: 12, padding: metrics.space.md, gap: metrics.space.xs },
});
