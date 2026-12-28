import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo, AppState, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { isBotChatModelId, type BotConfirmDecision, type BotConfirmGrantScope, type BotPrivateCard } from "@dsh-mobile/protocol";
import type { BotConfirmationEntry, BotStore } from "../../store/bot-store.ts";
import { approveActionLabel, approvalOptions, approvalStatus, approvalThread, BOT_REJECTION_LIMIT, currentApproval, latestApprovals,
  pendingApprovalIds, reviewBasis, sameApproval } from "../../chat/private-approval.ts";
import { CardFocus, ChatReveal } from "./ChatEffects.tsx";
import { CardIconTile } from "./FileTypeBadge.tsx";
import { AlertCircleIcon, CheckIcon, ChevronRightIcon, ClockIcon, CloseIcon, QuestionCircleIcon, RefreshIcon, ShieldIcon, SuccessIcon } from "./icons.tsx";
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

type ApprovalProps = { store: BotStore; confirmId: string };
type Loaded = NonNullable<Awaited<ReturnType<BotStore["loadPrivateCard"]>>>;

function useApproval({ store, confirmId }: ApprovalProps) {
  const card = useSyncExternalStore(store.subscribe, () => currentApproval(store.getSnapshot().active, confirmId));
  const offset = useSyncExternalStore(store.subscribe, () => store.getSnapshot().active?.privateServerOffset ?? 0);
  const checking = useSyncExternalStore(store.subscribe, () => !!store.getSnapshot().active?.privateChecking?.includes(confirmId));
  useSyncExternalStore(!checking && card?.decision === "pending" && card.expiresAt > Date.now() + offset ? subscribeClock : noClock, second);
  return { card, checking, ttl: formatRemainingTtl(card?.expiresAt ?? 0, Date.now() + offset) };
}

function CheckDecision({ store }: { store: BotStore }) {
  const [busy, setBusy] = useState(false);
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <>
    <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.v2Amber })}>决定待核实，可能已经送达。请先查询原请求。</Text>
    <ActionButton label={busy ? "正在核实…" : "核实原请求"} icon={<RefreshIcon size={16} color={colors.text} />} disabled={busy} onPress={() => {
      setBusy(true);
      void store.refreshPrivateRecords().catch(() => {}).finally(() => setBusy(false));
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

function Summary({ card }: { card: BotPrivateCard }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <>
    <Text style={text(fonts.small, { color: colors.textSecondary, lineHeight: Math.round(fonts.small * 1.55) })}>{card.impact}</Text>
    {[["操作对象", card.target], ["操作风险", card.risk]].map(([label, value]) => <View key={label}
      style={[styles.row, { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, paddingVertical: 6 }]}>
      <Text style={text(fonts.small, { color: colors.textSecondary, maxWidth: "35%" })}>{label}</Text>
      <Text selectable style={text(fonts.small, { flex: 1, textAlign: "right", color: label === "操作风险" ? colors.v2Amber : colors.text, weight: "500" })}>{value}</Text>
    </View>)}
    {card.review && <Text style={text(fonts.small, { color: colors.replyActionInk })}>{reviewBasis(card)}</Text>}
  </>;
}

export const PrivateApprovalCard = memo(function PrivateApprovalCard(props: ApprovalProps & {
  focusPulse?: number; onDetailChange?: (open: boolean) => void; inline?: boolean;
}) {
  const { store, confirmId, focusPulse, onDetailChange, inline } = props;
  const { card, ttl, checking } = useApproval(props);
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const trigger = useRef<React.ComponentRef<typeof Pressable>>(null);
  const [panel, setPanel] = useState<"review" | "reject" | BotPrivateCard | null>(null);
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
  const PendingIcon = checking ? QuestionCircleIcon : ttl.expired ? ClockIcon : ShieldIcon;
  return <View style={inline ? { gap: metrics.space.sm } : [styles.card, { backgroundColor: colors.bgElevated, borderColor: colors.borderStrong }]}>
    {pending ? <>
      <View style={{ gap: metrics.space.sm }}>
        <View style={styles.row}>
          <CardIconTile size={40} tone="amber"><PendingIcon color={colors.v2Amber} size={21} /></CardIconTile>
          <View style={{ flex: 1, gap: 3 }}>
            <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>
              {checking ? "决定待核实" : ttl.expired ? "请求已到期" : "这一项需要你确认"}
            </Text>
            <Text style={text(fonts.small, { color: colors.textSecondary })}>{card.title}</Text>
          </View>
          <Pressable ref={trigger} accessibilityRole="button" accessibilityLabel={`核对详情，${card.target}`} onPress={open} style={styles.link}>
            <Text style={text(fonts.small, { color: colors.textSecondary })}>详情</Text><ChevronRightIcon color={colors.textSecondary} />
          </Pressable>
        </View>
        <Summary card={card} />
        {checking ? <CheckDecision store={store} /> : <Text style={text(fonts.tiny, { color: ttl.urgent ? colors.warn : colors.textSecondary })}>
          {ttl.expired ? "已到期，等待节点核实" : `${ttl.label} · ${card.mode === "live" ? "处理后可发送" : "可继续追问"}`}
        </Text>}
      </View>
      {!ttl.expired && !checking && card.mode !== "dispatch" && <View style={styles.actions}>
        <ActionButton label="拒绝" icon={<CloseIcon size={14} color={colors.text} />} accessibilityLabel={`拒绝，${card.target}`} style={{ flexGrow: 1, borderRadius: 24 }} onPress={() => setPanel("reject")} />
        <ActionButton label={card.needsSecondCheck ? "核对并允许" : "允许一次"} variant="primary" icon={<CheckIcon size={16} color={colors.invert} />} style={{ flexGrow: 1, borderRadius: 24 }}
          accessibilityLabel={`允许一次，先核对${card.target}`} onPress={() => setPanel(card)} />
      </View>}
    </> : <Pressable ref={trigger} onPress={open} style={styles.row} accessibilityRole="button"
      accessibilityLabel={`查看审批记录，${card.target}，${approvalStatus(card).decision}，${approvalStatus(card).execution}`}>
      <View style={{ flex: 1 }}><Result card={card} /></View><ChevronRightIcon color={colors.textSecondary} />
    </Pressable>}
    {panel && <PrivateApprovalDetails key={confirmId} store={store} confirmId={confirmId} onClose={close}
      rejecting={panel === "reject"} initialApproval={typeof panel === "object" ? panel : undefined} />}
    <CardFocus pulse={focusPulse ?? 0} />
  </View>;
});

export function PrivateApprovalDetails(props: ApprovalProps & {
  onShown?: () => void; onUnavailable?: () => void; onClose: () => void; initialApproval?: BotPrivateCard; rejecting?: boolean;
}) {
  const { store, confirmId, onClose, initialApproval } = props;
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
    if (validCard) return;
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
          if (next !== "active") setDetail(undefined);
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
  return <CodexSheet visible onClose={close} onShown={() => setShown(true)} bottomInset={0} avoidKeyboard
    title={!card || card.decision === "pending" ? props.rejecting ? "拒绝这一步" : "核对操作" : "审批记录"}>
    <View accessibilityViewIsModal style={styles.panel}>
      {validCard && card ? <>
        <View key={card.revision} style={{ gap: 8 }} onLayout={({ nativeEvent: { layout } }) => {
          if (layout.width > 0 && layout.height > 0) setLaidOut(validCard);
        }}>
          {card.decision === "pending" ? <Text style={text(fonts.title, { color: colors.text, weight: "600" })}>{card.title} · {ttl.label}</Text>
            : <Result card={card} />}
          <Summary card={card} />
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
        {validCard.details.filter(({ label, value }) => !(label === "对象" && value === card.target
          || label === "影响" && value === card.impact || label === "风险" && value === card.risk))
          .map(({ label, value }, i) => <View key={i} style={[styles.field, { backgroundColor: colors.bgRow }]}>
          <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{label}</Text>
          <Text selectable style={text(fonts.body, { color: colors.text })}>{value}</Text>
        </View>)}
        {!validCard.complete && <Text style={text(fonts.small, { color: colors.warn })}>{card.decision === "pending"
          ? "必要内容不完整或已截断，请重新生成可核对的预览。" : "仅保留审批摘要，部分参数已移除。"}</Text>}
        <Text selectable style={text(fonts.tiny, { color: colors.textSecondary })}>来源 · {card.source.sourceMessageId}　请求 · {card.confirmId}</Text>
        {checking ? <CheckDecision store={store} /> : card.decision === "pending" && !ttl.expired && card.mode !== "dispatch" && <DecisionControls key={`${confirmId}:${card.revision}`}
          store={store} detail={validCard} initialApproval={initialApproval} rejecting={props.rejecting} onClose={close} />}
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

function DecisionControls({ store, detail, initialApproval, rejecting, onClose }: {
  store: BotStore; detail: Loaded; initialApproval?: BotPrivateCard; rejecting?: boolean; onClose: () => void;
}) {
  const { card } = detail;
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [grant, setGrant] = useState<BotConfirmGrantScope | null>(() => sameApproval(card, initialApproval) ? "once" : null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const locked = useRef(false);
  useSyncExternalStore(store.subscribe, () => store.getSnapshot().active?.pendingConfirmations.find(row => row.confirmation.confirmId === card.confirmId));
  const { canReject, canApprove, canGrantTurn } = approvalOptions(store.getSnapshot().active, detail);
  const submit = async (decision: BotConfirmDecision) => {
    if (locked.current || AppState.currentState !== "active" || reason.length > BOT_REJECTION_LIMIT) return;
    const current = approvalOptions(store.getSnapshot().active, detail);
    if (decision.approved ? !current.canApprove || (decision.grantScope === "turn" && !current.canGrantTurn) : !current.canReject) return;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      if (await store.decidePrivateCard(card, decision)) onClose();
      else if (!store.getSnapshot().active?.privateChecking?.includes(card.confirmId)) {
        setError("未能提交决定，请检查连接并重新核对原请求。");
      }
    } catch { setError("决定尚未核实，请重新查看原请求。"); }
    finally { locked.current = false; setGrant(null); setBusy(false); }
  };
  const primaryApprove = approveActionLabel(card, false);
  const confirmApprove = approveActionLabel(card, true);
  return <>
    {!busy && detail.complete && !canApprove && <Text style={text(fonts.small, { color: colors.warn })}>当前无法安全确认，请核对原请求。</Text>}
    {grant && canApprove ? <View style={styles.actions}>
      <ActionButton label="取消" disabled={busy} onPress={() => setGrant(null)} />
      <ActionButton label={grant === "turn" ? "再次确认本回合授权" : confirmApprove.label} variant={confirmApprove.dangerous ? "danger" : "primary"}
        icon={<CheckIcon size={16} color={colors.invert} />}
        disabled={busy || (grant === "turn" && !canGrantTurn)} onPress={() => submit({ approved: true, grantScope: grant })} />
    </View> : <>
      <TextInput value={reason} onChangeText={setReason} multiline maxLength={BOT_REJECTION_LIMIT} editable={!busy}
        accessibilityLabel="拒绝原因，选填，最多 512 字符" placeholder="拒绝原因（选填）" placeholderTextColor={colors.textSecondary}
        style={text(fonts.small, { minHeight: 44, maxHeight: 120, color: colors.text, backgroundColor: colors.bgRow, borderRadius: 12, padding: 12 })} />
      {!detail.complete && card.mode === "live" && canReject && !reason && <ActionButton label="填写重新生成请求" disabled={busy}
        onPress={() => setReason("请重新生成可核对的预览，说明操作对象和变更内容，不要显示敏感信息。")} />}
      <View style={styles.actions}>
        <ActionButton label={rejecting ? "确认拒绝" : "拒绝"} icon={<CloseIcon size={14} color={colors.text} />} style={{ flexGrow: 1 }} disabled={busy || !canReject || reason.length > BOT_REJECTION_LIMIT}
          onPress={() => submit({ approved: false, ...(reason.trim() ? { reason: reason.trim() } : {}) })} />
        {!rejecting && <ActionButton label={primaryApprove.label} icon={<CheckIcon size={16} color={colors.invert} />} variant={primaryApprove.dangerous ? "danger" : "primary"} style={{ flexGrow: 1 }} disabled={busy || !canApprove} onPress={() => setGrant("once")} />}
        {!rejecting && canGrantTurn && <ActionButton label="本回合免再问" disabled={busy} onPress={() => setGrant("turn")} />}
      </View>
    </>}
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
  card: { borderRadius: metrics.radius.card, borderWidth: 1, padding: metrics.space.md, gap: metrics.space.sm },
  row: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: metrics.space.sm },
  link: { minHeight: 44, minWidth: 44, flexDirection: "row", alignItems: "center", gap: 4 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm },
  panel: { paddingHorizontal: metrics.space.lg, gap: metrics.space.md },
  field: { borderRadius: 12, padding: metrics.space.md, gap: metrics.space.xs },
});
