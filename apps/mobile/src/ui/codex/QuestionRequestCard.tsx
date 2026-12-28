import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import type { QuestionAnswerItem, QuestionItem, QuestionPhase } from "@dsh-mobile/protocol";

import {
  acceptsQuestionText,
  allQuestionsAnswerable,
  buildQuestionAnswers,
  emptyQuestionDrafts,
  toggleQuestionOption,
  type QuestionDrafts,
} from "../../store/logic.ts";
import { CardIconTile } from "./FileTypeBadge.tsx";
import { QuestionCircleIcon } from "./icons.tsx";
import { ActionButton, Badge, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export interface QuestionRequestCardProps {
  pendingId: string;
  phase: QuestionPhase;
  questions: readonly QuestionItem[];
  answerable: boolean;
  busy?: boolean;
  statusLabel?: string | undefined;
  children?: ReactNode;
  onAnswer: (answers: QuestionAnswerItem[]) => void;
}

export function QuestionRequestCard({
  pendingId,
  phase,
  questions,
  answerable,
  busy = false,
  statusLabel,
  children,
  onAnswer,
}: QuestionRequestCardProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [drafts, setDrafts] = useState<QuestionDrafts>(() => emptyQuestionDrafts(questions));

  useLayoutEffect(() => {
    setDrafts(emptyQuestionDrafts(questions));
    // Reset local answers when the underlying pending identity/phase changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingId, phase]);

  const ready = useMemo(() => allQuestionsAnswerable(questions, drafts), [questions, drafts]);
  const respondable = answerable && !busy;
  // An edit invalidates the old submit before React commits. A busy interval retires the old controls too.
  const controls = useMemo(() => ({}), [pendingId, phase, questions, respondable]);
  const displayed = useRef<{ controls: object; drafts: QuestionDrafts | null } | null>(null);
  useLayoutEffect(() => {
    displayed.current = respondable ? { controls, drafts: ready ? drafts : null } : null;
    return () => { displayed.current = null; };
  }, [controls, drafts, respondable, ready]);
  function edit(update: (current: QuestionDrafts) => QuestionDrafts) {
    if (displayed.current?.controls !== controls) return;
    displayed.current.drafts = null;
    setDrafts(update);
  }
  const phaseLabel = phase === "continued" ? "后续回答" : "当前回合";
  const phaseHint = phase === "continued"
    ? "该问题已转入后续回答路径：答复会进入电脑端队列，可在之后的新回合中生效。"
    : "该问题处于当前回合：仅在电脑端仍等待本次提问时可回答。";

  return (
    <View
      accessibilityLabel={`${statusLabel ?? "待回答"}，${questions.length} 个问题，${phaseLabel}`}
      style={{
        backgroundColor: colors.bgElevated,
        borderRadius: metrics.radius.card,
        borderWidth: 1,
        borderColor: colors.borderStrong,
        padding: metrics.space.md,
        gap: metrics.space.md,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
        <CardIconTile size={32} tone="cyan">
          <QuestionCircleIcon size={16} color={colors.text} />
        </CardIconTile>
        <Badge label={statusLabel ?? "待回答"} tone={statusLabel ? "warn" : "idle"} />
        <Text numberOfLines={2} style={text(fonts.body, { weight: "600", color: colors.text, flex: 1 })}>
          {`${questions.length} 个问题（${phaseLabel}）`}
        </Text>
      </View>
      {!statusLabel && <Text style={text(fonts.tiny, { color: colors.textSecondary, lineHeight: Math.round(fonts.tiny * 1.45) })}>
        {phaseHint}
      </Text>}
      {questions.map((question, index) => {
        const draft = drafts[question.id] ?? { selected: [], custom: "" };
        return (
          <View
            key={question.id}
            style={{
              gap: metrics.space.sm,
              ...(index > 0 ? { borderTopWidth: 1, borderTopColor: colors.hairline, paddingTop: metrics.space.md } : {}),
            }}
          >
            {question.header ? (
              <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>{question.header}</Text>
            ) : null}
            <Text style={text(fonts.body, { color: colors.text, weight: "500", lineHeight: Math.round(fonts.body * 1.45) })}>
              {question.question}
            </Text>
            {question.detail ? (
              <Text style={text(fonts.tiny, { color: colors.textSecondary, lineHeight: Math.round(fonts.tiny * 1.45) })}>
                {question.detail}
              </Text>
            ) : null}
            <View style={{ gap: metrics.space.xs }}>
              {(question.options ?? []).map((option) => {
                const selected = draft.selected.includes(option.label);
                return (
                  <Pressable
                    key={option.label}
                    accessibilityRole={question.multiSelect === true ? "checkbox" : "radio"}
                    accessibilityLabel={option.description ? `${option.label}，${option.description}` : option.label}
                    accessibilityState={{ checked: selected, disabled: !respondable }}
                    disabled={!respondable}
                    onPress={() =>
                      edit((current) => ({
                        ...current,
                        [question.id]: toggleQuestionOption(question, current[question.id] ?? draft, option.label),
                      }))
                    }
                    style={({ pressed }) => ({
                      minHeight: 44,
                      borderRadius: 12,
                      paddingHorizontal: metrics.space.md,
                      paddingVertical: metrics.space.sm,
                      justifyContent: "center",
                      gap: 2,
                      borderWidth: 1,
                      borderColor: selected ? colors.borderStrong : colors.border,
                      backgroundColor: selected ? colors.bgPill : pressed ? colors.bgRow : colors.bg,
                      opacity: !respondable ? 0.65 : 1,
                    })}
                  >
                    <Text style={text(fonts.small, { color: colors.text, weight: selected ? "600" : "400" })}>
                      {selected ? "✓ " : ""}
                      {option.label}
                    </Text>
                    {option.description ? (
                      <Text style={text(fonts.tiny, { color: colors.textSecondary, lineHeight: Math.round(fonts.tiny * 1.4) })}>
                        {option.description}
                      </Text>
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
            {acceptsQuestionText(question) ? (
              <View style={{ gap: metrics.space.xs }}>
                <Text style={text(fonts.tiny, { color: colors.textSecondary })}>
                  {question.options?.length ? "自定义回答（可选）" : "回答"}
                </Text>
                <TextInput
                  accessibilityLabel={`问题 ${question.id} 的自定义回答`}
                  placeholder={!question.options?.length ? "输入回答…" : question.multiSelect === true ? "补充说明…" : "若选项不合适，可直接输入"}
                  placeholderTextColor={colors.textTertiary}
                  value={draft.custom}
                  editable={respondable}
                  onChangeText={(value) =>
                    edit((current) => ({
                      ...current,
                      [question.id]: { ...(current[question.id] ?? draft), custom: value },
                    }))
                  }
                  style={text(fonts.small, {
                    color: colors.text,
                    minHeight: 44,
                    paddingHorizontal: metrics.space.md,
                    paddingVertical: metrics.space.sm,
                    borderWidth: 1,
                    borderColor: colors.border,
                    borderRadius: 12,
                    backgroundColor: colors.bgRow,
                  })}
                />
              </View>
            ) : null}
          </View>
        );
      })}
      {answerable ? (
        <ActionButton
          label="提交回答"
          variant="primary"
          disabled={!respondable || !ready}
          onPress={() => {
            if (displayed.current?.controls === controls && displayed.current.drafts === drafts) {
              onAnswer(buildQuestionAnswers(questions, drafts, { preserveWhitespace: true }));
            }
          }}
        />
      ) : !statusLabel && (
        <Text style={text(fonts.tiny, { color: colors.textSecondary })}>当前仅可查看，请在电脑端或由会话所有者回答。</Text>
      )}
      {children}
    </View>
  );
}
