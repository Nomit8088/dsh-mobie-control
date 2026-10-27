/**
 * PendingCardView: one approval/question card, shared by the chat inline list
 * and the cross-session pending centre.
 *
 * Rules from docs/shared/protocol.md §7:
 * - approval has exactly two answer values: allowed-once / rejected;
 * - question answers use option *labels*; multiSelect toggles; custom text is
 *   optional (bridge allowCustom);
 * - open vs continued are explained to the user (different answer paths);
 * - submitted/queued are NOT success: only settled renders an outcome;
 *   closed-unconfirmed is shown as "结果未知", never as allowed/rejected.
 */
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";

import type { AnswerValue, QuestionAnswerItem } from "@dsh-mobile/protocol";
import {
  allQuestionsAnswerable,
  buildQuestionAnswers,
  emptyQuestionDrafts,
  isPendingActionable,
  isPendingRetryable,
  pendingCardTitle,
  pendingStatusLabel,
  pendingStatusTone,
  toggleQuestionOption,
  type PendingCard,
  type QuestionDrafts,
} from "../../store/logic.ts";
import { monoTextStyle, surfaceStyle, textStyle } from "../../theme/neumorphism.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { NeuButton } from "../neu/buttons.tsx";
import { NeuCard, NeuHintText, NeuBadge, NeuDivider } from "../neu/primitives.tsx";
import { NeuInput } from "../neu/NeuInput.tsx";

export interface PendingCardViewProps {
  card: PendingCard;
  onApprove: (value: AnswerValue) => void;
  onAnswer: (answers: QuestionAnswerItem[]) => void;
  onOpenSession?: () => void;
  /** Chat inline variant hides the session reference. */
  compact?: boolean;
}

export function PendingCardView({ card, onApprove, onAnswer, onOpenSession, compact = false }: PendingCardViewProps) {
  const { tokens } = useTheme();
  const questions = card.question?.questions ?? [];
  const [drafts, setDrafts] = useState<QuestionDrafts>(() => emptyQuestionDrafts(questions));
  const [previewOpen, setPreviewOpen] = useState(false);
  useEffect(() => {
    setDrafts(emptyQuestionDrafts(questions));
    // Reset local answers when the underlying pending identity/phase changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card.pendingId, card.question?.phase]);

  // A8: a card whose submit failed transiently (network timeout) is still
  // answerable on the host, so the same buttons double as a retry entry. The
  // store guards against double submits while a retry is in flight.
  const answerable = isPendingActionable(card);
  const retryable = isPendingRetryable(card);
  const respondable = answerable || retryable;
  const questionReady = useMemo(() => allQuestionsAnswerable(questions, drafts), [questions, drafts]);
  const tone = pendingStatusTone(card);
  const phaseHint =
    card.question === undefined
      ? undefined
      : card.question.phase === "continued"
        ? "该问题已转入后续回答路径（answer）：答复会进入电脑端队列，可在之后的新回合中生效。"
        : "该问题处于当前回合（waterfall）：仅在电脑端仍等待本次提问时可回答。";

  return (
    <NeuCard
      spec="raised-md"
      style={{ gap: tokens.space.x3 }}
      accessibilityLabel={`${pendingCardTitle(card)}，状态 ${pendingStatusLabel(card)}`}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: tokens.space.x2 }}>
        <Text style={textStyle(tokens, "base", { fontWeight: tokens.font.weightSemibold, flex: 1 })} numberOfLines={2}>
          {pendingCardTitle(card)}
        </Text>
        <NeuBadge tone={tone} accessibilityLabel={`状态：${pendingStatusLabel(card)}`}>
          {pendingStatusLabel(card)}
        </NeuBadge>
      </View>
      {card.kind === "approval" && card.approval !== undefined ? (
        <View style={{ gap: tokens.space.x2 }}>
          <Text style={textStyle(tokens, "sm", { color: tokens.colors.textMuted })} numberOfLines={2}>
            {(card.approval.displayReason ?? card.approval.reason ?? "").length > 0
              ? (card.approval.displayReason ?? card.approval.reason ?? "")
              : "电脑端请求执行工具，需要你确认。"}
          </Text>
          {card.approval.reason !== undefined && card.approval.reason !== card.approval.displayReason ? (
            <Text numberOfLines={3} style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })}>
              {card.approval.reason}
            </Text>
          ) : null}
          {card.approval.commandText !== undefined || card.approval.diffText !== undefined ? (
            <View style={{ gap: tokens.space.x2 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={previewOpen ? "收起命令预览" : "展开命令预览"}
                onPress={() => setPreviewOpen((open) => !open)}
                style={{ minHeight: 32, justifyContent: "center" }}
              >
                <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted, fontWeight: tokens.font.weightSemibold })}>
                  {previewOpen ? "收起命令 / 差异" : "查看命令 / 差异"}
                </Text>
              </Pressable>
              {previewOpen ? (
                <View
                  style={[
                    { borderRadius: tokens.radius.sm, padding: tokens.space.x2 + 2, gap: tokens.space.x2, backgroundColor: tokens.colors.bgSoft },
                    surfaceStyle(tokens, "inset-sm"),
                  ]}
                >
                  {card.approval.commandText !== undefined ? (
                    <Text selectable style={monoTextStyle(tokens, "xs")}>
                      {card.approval.commandText}
                    </Text>
                  ) : null}
                  {card.approval.diffText !== undefined ? (
                    <Text selectable style={monoTextStyle(tokens, "xs")}>
                      {card.approval.diffText}
                    </Text>
                  ) : null}
                </View>
              ) : (
                <Text numberOfLines={3} selectable style={monoTextStyle(tokens, "xs", { color: tokens.colors.textMuted })}>
                  {card.approval.commandText ?? card.approval.diffText ?? ""}
                </Text>
              )}
            </View>
          ) : null}
          <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })}>
            {card.approval.callId === undefined ? "" : `callId ${card.approval.callId}`}
          </Text>
        </View>
      ) : null}

      {card.question !== undefined ? (
        <View style={{ gap: tokens.space.x3 }}>
          {phaseHint !== undefined ? <NeuHintText>{phaseHint}</NeuHintText> : null}
          {questions.map((question, index) => {
            const draft = drafts[question.id] ?? { selected: [], custom: "" };
            return (
              <View key={question.id} style={{ gap: tokens.space.x2 }}>
                {index > 0 ? <NeuDivider /> : null}
                {question.header !== undefined ? (
                  <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted, fontWeight: tokens.font.weightSemibold })}>
                    {question.header}
                  </Text>
                ) : null}
                <Text style={textStyle(tokens, "sm")}>{question.question}</Text>
                {question.detail !== undefined ? <NeuHintText>{question.detail}</NeuHintText> : null}
                <View style={{ gap: tokens.space.x2 }}>
                  {(question.options ?? []).map((option) => {
                    const selected = draft.selected.includes(option.label);
                    return (
                      <Pressable
                        key={option.label}
                        accessibilityRole={question.multiSelect === true ? "checkbox" : "radio"}
                        accessibilityLabel={option.description === undefined ? option.label : `${option.label}，${option.description}`}
                        accessibilityState={{ selected, disabled: !respondable }}
                        disabled={!respondable}
                        onPress={() =>
                          setDrafts((current) => ({
                            ...current,
                            [question.id]: toggleQuestionOption(question, current[question.id] ?? draft, option.label),
                          }))
                        }
                        style={[
                          {
                            borderRadius: tokens.radius.sm,
                            paddingHorizontal: tokens.space.x3,
                            paddingVertical: tokens.space.x2,
                            minHeight: 44,
                            justifyContent: "center",
                            gap: 2,
                            borderWidth: 1,
                            borderColor: selected ? tokens.colors.text : tokens.colors.border,
                            backgroundColor: selected ? tokens.colors.bgSecondary : "transparent",
                          },
                        ]}
                      >
                        <Text
                          style={textStyle(tokens, "sm", {
                            fontWeight: selected ? tokens.font.weightSemibold : tokens.font.weightRegular,
                            color: tokens.colors.text,
                          })}
                        >
                          {selected ? "✓ " : ""}
                          {option.label}
                        </Text>
                        {option.description !== undefined ? (
                          <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })}>{option.description}</Text>
                        ) : null}
                      </Pressable>
                    );
                  })}
                </View>
                {question.allowCustom === true ? (
                  <NeuInput
                    label="自定义回答（可选）"
                    placeholder={question.multiSelect === true ? "补充说明…" : "若选项不合适，可直接输入"}
                    value={draft.custom}
                    editable={respondable}
                    onChangeText={(text) =>
                      setDrafts((current) => ({
                        ...current,
                        [question.id]: { ...(current[question.id] ?? draft), custom: text },
                      }))
                    }
                    accessibilityLabel={`问题 ${question.id} 的自定义回答`}
                  />
                ) : null}
              </View>
            );
          })}
        </View>
      ) : null}

      {card.statusDetail !== undefined || card.outcomeText !== undefined || card.answeredSummary !== undefined ? (
        <View
          style={[
            { borderRadius: tokens.radius.sm, padding: tokens.space.x2 + 2, gap: 2, backgroundColor: tokens.colors.bgSoft },
            surfaceStyle(tokens, "inset-sm"),
          ]}
        >
          {card.outcomeText !== undefined ? (
            <Text style={textStyle(tokens, "sm", { fontWeight: tokens.font.weightSemibold })}>结果：{card.outcomeText}</Text>
          ) : null}
          {card.answeredSummary !== undefined ? (
            <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })}>你的回答：{card.answeredSummary}</Text>
          ) : null}
          {card.statusDetail !== undefined ? (
            <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })}>{card.statusDetail}</Text>
          ) : null}
          {card.closedReason !== undefined && card.closedReason !== "settled" ? (
            <Text style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })}>
              关闭原因：{card.closedReason}
              {card.external === true ? "（其他端处理）" : ""}
            </Text>
          ) : null}
        </View>
      ) : null}

      {card.kind === "approval" && respondable ? (
        <View style={{ flexDirection: "row", gap: tokens.space.x3 }}>
          <NeuButton
            variant="primary"
            style={{ flex: 1 }}
            onPress={() => onApprove("allowed-once")}
            accessibilityLabel={retryable ? "重试：允许一次，仅本次执行" : "允许一次，仅本次执行"}
            accessibilityHint={
              retryable
                ? "上次提交失败；再次提交同一条审批答复（不会重复执行工具）"
                : "授权电脑执行这次工具调用，只生效一次"
            }
          >
            {retryable ? "重试：允许一次" : "允许一次"}
          </NeuButton>
          <NeuButton
            variant="secondary"
            style={{ flex: 1 }}
            onPress={() => onApprove("rejected")}
            accessibilityLabel={retryable ? "重试：拒绝本次工具调用" : "拒绝本次工具调用"}
          >
            {retryable ? "重试：拒绝" : "拒绝"}
          </NeuButton>
        </View>
      ) : null}
      {card.kind === "approval" && retryable ? (
        <NeuHintText tone="warn">上次提交失败，可以直接重试；不会重复执行工具。</NeuHintText>
      ) : null}
      {card.kind === "approval" && !answerable && !retryable && card.status === "pending" ? (
        <NeuHintText tone="warn">当前不可回答（{card.statusDetail ?? "电脑端状态已变化"}）。</NeuHintText>
      ) : null}

      {card.kind === "question" && respondable ? (
        <NeuButton
          variant="primary"
          disabled={!questionReady}
          onPress={() => onAnswer(buildQuestionAnswers(questions, drafts))}
          accessibilityLabel={retryable ? "重试提交问题的回答" : "提交问题的回答"}
          accessibilityHint={
            questionReady
              ? retryable
                ? "上次提交失败；再次提交同一份回答"
                : undefined
              : "请先为每个问题选择一个选项或填写自定义回答"
          }
        >
          {retryable ? "重试提交回答" : "提交回答"}
        </NeuButton>
      ) : null}
      {card.kind === "question" && retryable ? (
        <NeuHintText tone="warn">上次提交失败，可以直接重试提交同一份回答。</NeuHintText>
      ) : null}
      {card.kind === "question" && !answerable && !retryable && card.status === "pending" ? (
        <NeuHintText tone="warn">当前不可回答（{card.statusDetail ?? "电脑端状态已变化"}）。</NeuHintText>
      ) : null}

      {onOpenSession !== undefined && !compact ? (
        <NeuButton variant="ghost" size="sm" onPress={onOpenSession} accessibilityLabel="打开该会话">
          查看会话
        </NeuButton>
      ) : null}
    </NeuCard>
  );
}