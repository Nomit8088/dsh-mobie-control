import { useState } from "react";
import { Text, View } from "react-native";
import type { BotCoordCenterSnapshot } from "../../store/bot-coord-topics.ts";
import type { BotStore } from "../../store/bot-store.ts";
import { renderCoordTimeline } from "./BotCoordCard.tsx";
import { ActionButton, Card, Hint, text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export function BotCoordTopics({ store, center, origins, originAction, bottomInset }: {
  store: BotStore; center: BotCoordCenterSnapshot; origins?: ReadonlyMap<string, string>; bottomInset: number;
  originAction?: { reason: string | null; onPress: () => void };
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const title = text(fonts.body, { color: colors.text, weight: "600" });
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState(false);
  const { detail, link, busy, error, answer, goals } = center;
  const origin = (id: string) => {
    const name = origins?.get(id);
    return name ? <Hint>发起话题 · {name}</Hint> : null;
  };
  const current = () => store.coordCenter.getSnapshot() === center;
  const close = () => { if (current()) store.closeCoordCenter(); };
  const restore = async () => {
    if (busy || restoring || !current() || !link?.topicThreadId || !link.archived) return;
    setRestoring(true);
    setRestoreError(false);
    try {
      await store.updateThread({ threadId: link.topicThreadId, archived: false });
    } catch {
      if (current()) setRestoreError(true);
    } finally {
      setRestoring(false);
    }
  };

  return <CodexSheet visible title={detail ? "任务进度" : "跨话题跟进"} bottomInset={bottomInset} onClose={close}>
    <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
      {busy ? <Hint accessibilityLiveRegion="polite">正在核对任务进度…</Hint> : null}
      {error ? <Hint accessibilityLiveRegion="polite">{error}</Hint> : null}
      {answer ? <Text accessibilityLiveRegion="polite" style={title}>{answer}</Text> : null}
      {detail ? <Card>
        <Text style={title}>{detail.goal.title}</Text>
        <Hint>{link?.topicThreadId ? link.archived ? "任务话题 · 已归档 · 只读" : "任务话题 · 只读" : "在发起话题跟进 · 只读"}</Hint>
        {origin(detail.goal.originThreadId)}
        {originAction ? <>
          <ActionButton label="回到发起话题" disabled={busy || restoring || !!originAction.reason} onPress={originAction.onPress} />
          {originAction.reason ? <Hint>{originAction.reason}</Hint> : null}
        </> : null}
        <ActionButton label="刷新进度" disabled={busy || restoring} onPress={() => {
          if (current() && !busy && !restoring) void store.openCoordTopic(detail.goal.originThreadId, detail.goal.goalId);
        }} />
        {link?.topicThreadId && link.archived ? <>
          <Hint>继续跟进会恢复原话题，不会重新派发任务。</Hint>
          <ActionButton label={restoring ? "恢复中…" : "继续跟进"} disabled={busy || restoring} onPress={restore} />
          {restoreError ? <Hint accessibilityLiveRegion="polite">恢复结果待核实，请重新查看话题。</Hint> : null}
        </> : null}
        {renderCoordTimeline(detail, text(fonts.small, { color: colors.text }))}
      </Card> : <>
        {goals.length ? <Hint>选择任务查看原进度。派发、暂存与审批请回原入口处理。</Hint>
          : !busy && !error && !answer ? <Hint>暂无可查看的任务。</Hint> : null}
        {goals.map((goal, index) => <Card key={goal.goalId}>
          <Text style={title}>{index + 1}. {goal.title}</Text>
          {origin(goal.originThreadId)}
          <Hint>最近更新 {new Date(goal.updatedAt).toLocaleString()}</Hint>
          <ActionButton label="查看进度" accessibilityLabel={`查看进度 ${index + 1} ${goal.title}`} disabled={busy}
            onPress={() => { if (!busy && current()) void store.openCoordTopic(goal.originThreadId, goal.goalId); }} />
        </Card>)}
      </>}
    </View>
  </CodexSheet>;
}
