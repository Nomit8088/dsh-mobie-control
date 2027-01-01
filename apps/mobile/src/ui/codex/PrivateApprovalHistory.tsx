import { memo, useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { BotPrivateCard } from "@dsh-mobile/protocol";
import { approvalProgress, approvalStatus, approvalThread, approvalWarning, automaticApproval, reviewBasis } from "../../chat/private-approval.ts";
import type { BotStore } from "../../store/bot-store.ts";
import { AutoReviewSettings } from "./AutoReviewSettings.tsx";
import { PrivateApprovalCard, PrivateApprovalDetails, usePendingApprovalIds } from "./PrivateApproval.tsx";
import { Step, PrivateSteps } from "./PrivateSteps.tsx";
import { AlertCircleIcon, ChevronRightIcon, ClockIcon, CloseIcon, QuestionCircleIcon, SuccessIcon } from "./icons.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

type Props = {
  store: BotStore; turnId: string; cards: readonly BotPrivateCard[];
  splitHosts?: boolean; streaming?: boolean; focusPulse?: number; pendingIds?: readonly string[];
  preview?: ReactNode; onOpenComputer?: (confirmId?: string) => void; onDetailChange?: (open: boolean) => void;
};

const noLegacy = [] as const;

function RecordRow({ card, checking, open }: { card: BotPrivateCard; checking: boolean; open: () => void }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { decision, execution } = approvalStatus(card);
  const status = [checking ? "决定待核实" : decision, execution, reviewBasis(card)].filter(Boolean).join(" · ");
  const tone = card.execution === "failed" ? colors.danger : approvalWarning(card) || checking || card.decision === "pending"
    ? colors.v2Amber : colors.textSecondary;
  return <Pressable accessibilityRole="button" accessibilityLabel={`查看原请求，${card.title}，${card.target}，${status}`}
    style={[styles.row, { borderTopColor: colors.hairline, borderTopWidth: 1, paddingVertical: 8 }]} onPress={open}>
    <View style={{ flex: 1, gap: 4 }}>
      <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>{card.title} · {card.target}</Text>
      <Text style={text(fonts.tiny, { color: tone })}>{status}</Text>
    </View>
    <ChevronRightIcon color={colors.textSecondary} size={14} />
  </Pressable>;
}

export const PrivateApprovalHistory = memo(function PrivateApprovalHistory({ store, turnId, cards, splitHosts,
  streaming, onDetailChange, preview, onOpenComputer, focusPulse, pendingIds }: Props) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const source = store.privateSteps;
  const group = useSyncExternalStore(useCallback(fn => source.subscribe(turnId, fn), [source, turnId]), () => source.get(turnId));
  const thread = useSyncExternalStore(store.subscribe, () => approvalThread(store.getSnapshot().active));
  const checking = useSyncExternalStore(store.subscribe, () => store.getSnapshot().active?.privateChecking);
  const localPending = usePendingApprovalIds(pendingIds ? undefined : store, noLegacy);
  const pending = pendingIds ?? localPending;
  const [folded, fold] = useState(false);
  const [viewing, setViewing] = useState(false);
  const detailChanged = useCallback((visible: boolean) => { setViewing(visible); onDetailChange?.(visible); }, [onDetailChange]);
  const [detail, showDetail] = useState<string>();
  const [expanded, expand] = useState(false);
  useEffect(() => {
    if (!detail || !onDetailChange) return;
    onDetailChange(true);
    return () => onDetailChange(false);
  }, [detail, onDetailChange]);
  const first = cards[0];
  if (!first || !thread || first.source.threadId !== thread) return null;
  const op = group?.operation?.source;
  const sameTurn = !splitHosts && group?.threadId === thread && (!op || (op.requestId === first.source.requestId
    && op.spaceId === first.source.spaceId && op.contextId === first.source.contextId));
  const { calls, total, completed, auto, human, running, uncertain, issue, problem } = approvalProgress(
    cards, sameTurn ? group.steps : [], sameTurn ? group.total : 0, checking);
  const waiting = cards.filter(card => pending.includes(card.confirmId));
  const current = waiting[0] ?? cards.find(c => c.decision === "pending");
  const active = !!(current || running || streaming);
  const summary = !active && total === 1 && !first.review && !issue
    ? `${approvalStatus(first).decision} · ${approvalStatus(first).execution} · ${first.title}`
    : [issue, active ? `${completed} / ${total} 步` : `${total} 步`, auto && `自动批准 ${auto} 次`, human && `人工 ${human} 次`,
        total > calls.length && `仅显示 ${calls.length} 步`].filter(Boolean).join(" · ");
  const latest = current ?? running ?? cards.at(-1)!;
  const tone = issue ? uncertain ? colors.v2Amber : problem?.decision === "declined" ? colors.textSecondary : colors.danger : colors.textSecondary;
  const IssueIcon = uncertain ? QuestionCircleIcon : problem?.decision === "declined" ? CloseIcon : AlertCircleIcon;
  const open = sameTurn && group.steps.length ? !!group.expanded : expanded;
  const toggle = () => sameTurn && group.steps.length ? source.toggle(turnId) : expand(!open);
  if (current || viewing || cards.every(card => !card.review && card.mode !== "dispatch")) {
    const manual = cards.filter(card => !automaticApproval(card));
    const computer = !!onOpenComputer || cards.some(card => !!card.review?.hostId);
    return <View style={{ gap: 8 }}>
      {sameTurn && (computer || group.steps.some(step => !cards.some(card => card.toolCallId === step.toolCallId)))
        && <PrivateSteps store={store} turnId={turnId} computer={computer} host={current?.review?.hostId} />}
      {!splitHosts && streaming && <AutoReviewSettings store={store} turnId={turnId} onDetailChange={onDetailChange} />}
      {manual.length > 1 && <Pressable accessibilityRole="button" accessibilityState={{ expanded: !folded }} style={styles.row}
        accessibilityLabel={`相关操作，共 ${manual.length} 项，${waiting.length} 项待处理`} onPress={() => fold(!folded)}>
        <Text style={text(fonts.small, { color: colors.text, flex: 1, weight: "600" })}>相关操作 · {manual.length} 项</Text>
        <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{waiting.length} 项待处理</Text>
        <View style={{ transform: [{ rotate: folded ? "90deg" : "-90deg" }] }}><ChevronRightIcon size={12} color={colors.textSecondary} /></View>
      </Pressable>}
      {(!folded || manual.length < 2) && <>
        {preview}
        {manual.map(card => <PrivateApprovalCard key={card.confirmId} store={store} confirmId={card.confirmId}
          focusPulse={current?.confirmId === card.confirmId ? focusPulse : 0} onDetailChange={detailChanged}
          onOpenComputer={onOpenComputer && (card.review?.hostId || store.getSnapshot().active?.pendingConfirmations.some(item =>
            item.confirmation.confirmId === card.confirmId && item.confirmation.toolName.startsWith("bot_computer_"))) ? () => onOpenComputer(card.confirmId) : undefined} />)}
      </>}
    </View>;
  }
  return <View style={{ borderColor: colors.hairline, borderTopWidth: 1, borderBottomWidth: 1 }}>
    <Pressable accessibilityRole="button" accessibilityLabel={`操作记录，${summary}`} accessibilityState={{ expanded: open }}
      style={styles.row} onPress={toggle}>
      {issue ? <IssueIcon color={tone} size={16} /> : completed === total && !active ? <SuccessIcon size={16} color={colors.v2Green} />
        : <ClockIcon size={16} color={colors.textSecondary} />}
      <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: tone, flex: 1, weight: "500" })}>{summary}</Text>
      {active && <Text style={text(fonts.small, { color: colors.textSecondary })}>操作记录</Text>}
      <View style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}><ChevronRightIcon size={13} color={tone} /></View>
    </Pressable>
    {open && <View>{calls.flatMap(({ cards, step }) => cards.length
      ? cards.map(card => <RecordRow key={card.confirmId} card={card} checking={!!checking?.includes(card.confirmId)} open={() => showDetail(card.confirmId)} />)
      : [<Step key={`step:${step!.toolCallId}`} step={step!} store={store} turnId={turnId} />])}</View>}
    {!open && running
        ? <RecordRow card={running} checking={!!checking?.includes(running.confirmId)} open={() => showDetail(running.confirmId)} />
        : null}
    {streaming && !open && !current && !running && latest.review && !uncertain
      && <RecordRow card={latest} checking={false} open={() => showDetail(latest.confirmId)} />}
    {uncertain && !current && <Pressable style={styles.row} accessibilityRole="button" onPress={() => showDetail(uncertain.confirmId)}>
      <Text style={text(fonts.small, { color: colors.v2Amber, weight: "600" })}>核实原请求 · {uncertain.target}</Text>
    </Pressable>}
    {active && !current && preview}
    {onOpenComputer && (active || open) && <Pressable accessibilityRole="button" onPress={() => onOpenComputer(latest.confirmId)} style={styles.row}>
      <Text style={text(fonts.small, { color: colors.replyActionInk, weight: "600" })}>查看与接管电脑</Text>
      <Text style={text(fonts.tiny, { color: colors.textSecondary, flexShrink: 1 })}>接管后暂停 Bot 键鼠操作</Text>
    </Pressable>}
    {detail && <PrivateApprovalDetails key={detail} store={store} confirmId={detail} onOpenComputer={onOpenComputer && (() => onOpenComputer(detail))} onClose={() => showDetail(undefined)} />}
  </View>;
});

const styles = StyleSheet.create({
  row: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: metrics.space.sm },
});
