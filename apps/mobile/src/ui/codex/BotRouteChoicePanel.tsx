import { useState } from "react";
import { Keyboard, Text, View } from "react-native";
import type { BotRouteChoice, BotStore } from "../../store/bot-store.ts";
import { ActionButton, Card, Hint, text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export function BotRouteChoicePanel({ store, choice, approvalVisible }: {
  store: BotStore; choice: BotRouteChoice; approvalVisible: boolean;
}) {
  const [open, setOpen] = useState(false);
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  if (choice.expiresAt <= Date.now()) return null;
  const action = choice.selectedOptionId ? "改选" : "选择";
  const waiting = !!choice.selectedOptionId && !(choice.canReselect && approvalVisible);
  const title = `${waiting ? "查看" : action}本条委托的目标`;
  const body = text(fonts.small, { color: colors.text });
  return <>
    <ActionButton label={title} size="sm" variant="primary"
      style={{ marginHorizontal: metrics.space.lg, marginVertical: metrics.space.xs }}
      onPress={() => { Keyboard.dismiss(); setOpen(true); }} />
    <CodexSheet visible={open} onClose={() => setOpen(false)} bottomInset={0} title={title}>
      <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
        <Hint>本次只选目标，下一条消息仍发给 Bot。派发前请在原确认卡核对拟发内容。</Hint>
        <Hint>改选后旧确认失效，请等待新预览。若拒绝、超时或本轮结束仍无新预览，请重新明确委托。</Hint>
        <Card>
          <Hint>本条委托原文</Hint>
          <Text selectable style={body}>{choice.text}</Text>
        </Card>
        {choice.error ? <Hint accessibilityLiveRegion="polite">{choice.error}</Hint> : null}
        {waiting && !choice.error ? <Hint accessibilityLiveRegion="polite">已选目标，收到有效确认卡后才可改选。</Hint> : null}
        {!choice.complete ? <Hint>目标目录尚未核实完整，请加载更多或重新核对。</Hint> : null}
        {choice.options.map((option, index) => {
          const selected = choice.selectedOptionId === option.optionId;
          const label = !option.available ? "暂不可用" : selected ? "已选择" : `${action}目标 #${index + 1}`;
          const mode = option.mode === "new" ? "新建会话" : "接续会话";
          const session = option.mode === "continue" ? option.sessionLabel ?? "会话信息未提供" : undefined;
          return <Card key={option.optionId}>
            <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>{mode}</Text>
            <Text style={body}>电脑 {option.hostLabel}</Text>
            <Text style={body}>工作区 {option.workspaceLabel}</Text>
            {session ? <Text style={body}>{session}</Text> : null}
            <ActionButton label={label} accessibilityLabel={[label, mode, option.hostLabel, option.workspaceLabel, session].filter(Boolean).join("，")}
              disabled={choice.busy || waiting || !choice.complete || !option.available || selected}
              onPress={() => { setOpen(false); void store.selectRoute(choice, option.optionId); }} />
          </Card>;
        })}
        {choice.nextCursor ? <ActionButton label="加载更多目标" disabled={choice.busy} onPress={() => void store.loadMoreRoutes(choice)} /> : null}
        {!choice.options.length && !choice.busy ? <Hint>暂无可选目标，请在对话中补充说明。</Hint> : null}
        {choice.busy ? <Hint accessibilityLiveRegion="polite">正在核对目标…</Hint> : null}
        {!choice.selectedOptionId ? <ActionButton label="重新核对目标" disabled={choice.busy} onPress={() => void store.refreshRoutes()} /> : null}
      </View>
    </CodexSheet>
  </>;
}
