import { memo, useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { BotPrivateCard } from "@dsh-mobile/protocol";
import { approvalProgress, approvalStatus, approvalThread, approvalWarning, reviewBasis } from "../../chat/private-approval.ts";
import type { BotStore } from "../../store/bot-store.ts";
import { AutoReviewSettings } from "./AutoReviewSettings.tsx";
import { PrivateApprovalCard, PrivateApprovalDetails, usePendingApprovalIds } from "./PrivateApproval.tsx";
import { Step } from "./PrivateSteps.tsx";
import { AlertCircleIcon, ChevronRightIcon, ClockIcon, CloseIcon, LaptopIcon, QuestionCircleIcon, SuccessIcon } from "./icons.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

type Props = {
  store: BotStore; turnId: string; cards: readonly BotPrivateCard[];
  splitHosts?: boolean; streaming?: boolean; focusPulse?: number; pendingIds?: readonly string[];
  preview?: ReactNode; onOpenComputer?: () => void; onDetailChange?: (open: boolean) => void;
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
  const [selected, select] = useState<string>();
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
  const index = Math.max(0, waiting.findIndex(card => card.confirmId === selected));
  const current = waiting[index] ?? cards.find(c => c.decision === "pending");
  const active = !!(current || running || streaming);
  const otherIssue = current && problem && problem !== current ? problem : undefined;
  const summary = !active && total === 1 && !first.review && !issue
    ? `${approvalStatus(first).decision} · ${approvalStatus(first).execution} · ${first.title}`
    : [!otherIssue && issue, active ? `${completed} / ${total} 步` : `${total} 步`, auto && `自动批准 ${auto} 次`, human && `人工 ${human} 次`,
        total > calls.length && `仅显示 ${calls.length} 步`].filter(Boolean).join(" · ");
  const latest = current ?? running ?? cards.at(-1)!;
  const host = latest.review?.hostId ?? cards.find(c => c.review?.hostId)?.review?.hostId;
  const device = host && host.length > 20 ? `Mac · …${host.slice(-8)}` : host;
  const tone = issue && !otherIssue ? uncertain ? colors.v2Amber : problem?.decision === "declined" ? colors.textSecondary : colors.danger : colors.textSecondary;
  const IssueIcon = uncertain ? QuestionCircleIcon : problem?.decision === "declined" ? CloseIcon : AlertCircleIcon;
  const open = sameTurn && group.steps.length ? !!group.expanded : expanded;
  const toggle = () => sameTurn && group.steps.length ? source.toggle(turnId) : expand(!open);
  const inProgress = calls.findLast(c => !c.cards.length && (c.step?.state === "running" || c.step?.state === "preparing"))?.step;
  const singlePending = current && cards.length === 1 && total === 1 && !host && !onOpenComputer && !streaming;
  return <View style={active ? [styles.card, { backgroundColor: colors.bg, borderColor: colors.border }]
    : { borderColor: colors.hairline, borderTopWidth: 1, borderBottomWidth: 1 }}>
    {active && !singlePending && <>
      <View style={[styles.row, { flexWrap: "wrap" }]}>
        {(host || onOpenComputer) && <LaptopIcon color={colors.v2Action} size={20} />}
        <View style={{ flexGrow: 1, flexShrink: 1 }}>
          <Text numberOfLines={2} style={text(fonts.body, { color: colors.text, weight: "600" })}>
            {device ?? (onOpenComputer ? "Mac 电脑" : waiting.length ? "等待你的确认" : "操作进度")}
          </Text>
          {latest.review?.project && <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textSecondary })}>
            专属 Chrome · {latest.review.project}
          </Text>}
        </View>
        {!splitHosts && streaming && <AutoReviewSettings store={store} turnId={turnId} onDetailChange={onDetailChange} />}
      </View>
      <View accessible accessibilityRole="progressbar" accessibilityLabel="操作完成进度" accessibilityValue={{ min: 0, max: total, now: completed }}
        style={{ backgroundColor: colors.bgPill, height: 4, borderRadius: 2 }}>
        <View style={{ backgroundColor: colors.v2Green, width: `${100 * completed / total}%`, height: 4, borderRadius: 2 }} />
      </View>
    </>}
    {!singlePending && <Pressable accessibilityRole="button" accessibilityLabel={`操作记录，${summary}`} accessibilityState={{ expanded: open }}
      style={styles.row} onPress={toggle}>
      {issue && !otherIssue ? <IssueIcon color={tone} size={16} /> : completed === total && !active ? <SuccessIcon size={16} color={colors.v2Green} />
        : <ClockIcon size={16} color={colors.textSecondary} />}
      <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: tone, flex: 1, weight: "500" })}>{summary}</Text>
      {active && <Text style={text(fonts.small, { color: colors.textSecondary })}>操作记录</Text>}
      <View style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}><ChevronRightIcon size={13} color={tone} /></View>
    </Pressable>}
    {open && !singlePending && <View>{calls.flatMap(({ cards, step }) => cards.length
      ? cards.map(card => <RecordRow key={card.confirmId} card={card} checking={!!checking?.includes(card.confirmId)} open={() => showDetail(card.confirmId)} />)
      : [<Step key={`step:${step!.toolCallId}`} step={step!} store={store} turnId={turnId} />])}</View>}
    {otherIssue && !open && <Pressable style={styles.row} accessibilityRole="button" onPress={() => showDetail(otherIssue.confirmId)}
      accessibilityLabel={`查看另一项，${otherIssue.target}，${issue}`}>
      <AlertCircleIcon color={colors.danger} size={16} />
      <Text style={text(fonts.small, { color: colors.danger, flex: 1 })}>{issue} · {otherIssue.target}</Text>
      <ChevronRightIcon color={colors.danger} size={14} />
    </Pressable>}
    {waiting.length > 1 && <Pressable style={styles.row} accessibilityRole="button" accessibilityLabel={`切换待确认请求，当前第 ${index + 1} 项，共 ${waiting.length} 项`}
      onPress={() => select(waiting[(index + 1) % waiting.length]!.confirmId)}>
      <Text style={text(fonts.small, { color: colors.v2Amber, flex: 1 })}>待确认 {index + 1} / {waiting.length}</Text>
      <Text style={text(fonts.small, { color: colors.replyActionInk })}>下一项</Text><ChevronRightIcon color={colors.replyActionInk} size={14} />
    </Pressable>}
    {current ? <PrivateApprovalCard key={current.confirmId} inline store={store} confirmId={current.confirmId}
      focusPulse={focusPulse} onDetailChange={onDetailChange} /> : !open && running
        ? <RecordRow card={running} checking={!!checking?.includes(running.confirmId)} open={() => showDetail(running.confirmId)} />
        : !open && streaming && inProgress && <Step store={store} step={inProgress} turnId={turnId} />}
    {streaming && !open && !current && !running && latest.review && !uncertain
      && <RecordRow card={latest} checking={false} open={() => showDetail(latest.confirmId)} />}
    {uncertain && !current && <Pressable style={styles.row} accessibilityRole="button" onPress={() => showDetail(uncertain.confirmId)}>
      <Text style={text(fonts.small, { color: colors.v2Amber, weight: "600" })}>核实原请求 · {uncertain.target}</Text>
    </Pressable>}
    {active && !current && preview}
    {onOpenComputer && (active || open) && <Pressable accessibilityRole="button" onPress={onOpenComputer} style={styles.row}>
      <Text style={text(fonts.small, { color: colors.replyActionInk, weight: "600" })}>查看与接管电脑</Text>
      <Text style={text(fonts.tiny, { color: colors.textSecondary, flexShrink: 1 })}>接管后暂停 Bot 键鼠操作</Text>
    </Pressable>}
    {detail && <PrivateApprovalDetails key={detail} store={store} confirmId={detail} onClose={() => showDetail(undefined)} />}
  </View>;
});

const styles = StyleSheet.create({
  row: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: metrics.space.sm },
  card: { borderWidth: 1, borderRadius: 18, padding: metrics.space.lg, gap: metrics.space.xs },
});
