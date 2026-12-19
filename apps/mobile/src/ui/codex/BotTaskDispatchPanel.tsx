import { Text, View } from "react-native";
import { BOT_CAP_TASK_REFUSAL, type BotTaskTargetView } from "@dsh-mobile/protocol";
import type { BotStore } from "../../store/bot-store.ts";
import { canReconfirm, routeBlock } from "../../store/bot-task-dispatch.ts";
import { ActionButton, Card, Hint, text } from "./Primitives.tsx";
import { useCodexColors, useCodexFonts } from "./tokens.ts";
import { formatTaskActionLabel } from "./bot-task-view.ts";

function targetLabel(t: BotTaskTargetView) {
  return `电脑 ${t.hostId} · 项目 ${t.projectId} · 版本 ${t.versionFamily}\n工作区 ${t.workspaceId}\n${t.sessionId ? `接续 ${t.sessionId}` : "新建会话"} · ${t.title}`;
}

export function BotTaskDispatchPanel({ store }: { store: BotStore }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const context = store.taskDispatchContext();
  const task = store.getSnapshot().active?.tasks.detail?.task;
  const dispatch = store.taskDispatch;
  const state = dispatch.state;
  if (!context) return null;
  if (!state) {
    if (task && (!canReconfirm(task) || !context.negotiatedCaps.includes(BOT_CAP_TASK_REFUSAL))) return null;
    return <View style={{ gap: 8 }}>
      <ActionButton label={task ? "未执行 · 重新核对原任务" : "选择本人消息 · 新建或接续电脑会话"}
        onPress={() => void dispatch.start(context, task)} />
      {!task ? <Hint>接续会话会新建任务。跟进已有任务请打开详情，使用节点暂存。正式问题和审批请在工作台处理。</Hint> : null}
    </View>;
  }
  const { busy, sources, selected, route, routes, evidence, original, preview, authorized } = state;
  const expired = !!route && route.expiresAt <= Date.now();
  const changed = evidence && (evidence.items.length !== selected.length || evidence.items.some((m, i) => m.messageId !== selected[i]?.messageId));
  const body = text(fonts.small, { color: colors.text });
  return <Card>
    <View style={{ gap: 12 }}>
      <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>
        {original ? `重新确认 · ${original.taskId}` : preview ? "核对派发内容" : "只分析 · 选择本人已发原文"}
      </Text>
      {state.notice ? <Hint accessibilityLiveRegion="polite">{state.notice}</Hint> : null}
      {!original && !preview && !state.notice && !sources.length ? <Hint>暂无可选消息，请先在未绑定空间的主话题发送文字并刷新历史。</Hint> : null}
      {!preview && sources.map((m, index) => {
        const order = selected.indexOf(m);
        return <View key={m.messageId}>
          <Text selectable style={body}>{m.text}</Text>
          <ActionButton label={order < 0 ? `选取原文 #${index + 1}` : `已选 #${index + 1} · 顺序 ${order + 1} · 取消`}
            disabled={busy} onPress={() => dispatch.toggle(state, m)} />
        </View>;
      })}
      {!preview && selected.length ? <ActionButton label={route || routes.length ? "重新发现电脑并清除目标" : "发现目标电脑"}
        disabled={busy} onPress={() => void dispatch.run(state, "resolve")} /> : null}
      {!preview && routes.map(r => {
        const block = routeBlock(r, Date.now());
        return <View key={r.routeId}>
          <Text style={body}>#{r.ordinal} · {targetLabel(r.target)}</Text>
          <ActionButton label={block ?? `选择目标 #${r.ordinal}`} disabled={busy || !!block || r === route}
            onPress={() => void dispatch.run(state, "build", r)} />
        </View>;
      })}
      {route && evidence ? <>
        <Text selectable style={body}>{targetLabel(route.target)}</Text>
        <Text style={body}>环境修订 {route.target.environmentRevision} · 动作 {formatTaskActionLabel("inspect")} · 有效至 {new Date(route.expiresAt).toLocaleString()}</Text>
        <Hint>“只分析”仅声明动作，不提供只读沙箱。请先核实电脑环境。{original ? "下方为完整原文，节点只投递未受理的后缀。" : ""}</Hint>
        {expired ? <Hint>目标已过期，请重新核对。</Hint> : null}
        {changed ? <ActionButton label="按新顺序修订并重新读取原文" disabled={busy || expired || !selected.length}
          onPress={() => void dispatch.run(state, "revise")} /> : <>
          {evidence.items.map((m, i) => <View key={m.messageId}>
            <Hint>原文 {i + 1} · {m.source === "human" ? "本人" : m.source} · {m.messageId}</Hint>
            <Text selectable style={body}>{m.text}</Text>
          </View>)}
          {evidence.deniedActions.length ? <Hint>禁止动作 {evidence.deniedActions.map(formatTaskActionLabel).join("、")}</Hint> : null}
          {!preview ? <ActionButton label="生成授权预览" disabled={busy || expired || evidence.deniedActions.includes("inspect")}
            onPress={() => void dispatch.run(state, "prepare")} /> : <>
            <Hint>任务 {preview.taskId} · 共 {evidence.items.length} 条原文 · {expired ? "预览已失效" : authorized ? "已授权，等待本人发送" : "授权后仍需单独发送"}</Hint>
            {authorized ? <ActionButton label="发送到上述电脑" variant="primary" disabled={busy || expired} onPress={() => void dispatch.run(state, "send")} /> : <>
              <ActionButton label="已核对完整原文、目标和有效期，确认授权" disabled={busy || expired} onPress={() => void dispatch.run(state, "allow")} />
              <ActionButton label="拒绝授权，不投递" variant="danger" disabled={busy} onPress={() => void dispatch.run(state, "deny")} />
            </>}
          </>}
        </>}
      </> : null}
      {busy ? <Hint accessibilityLiveRegion="polite">正在核对，请稍候…</Hint> : null}
      <ActionButton label="关闭核对卡（不撤销已提交操作）" onPress={() => { if (dispatch.state === state) dispatch.cancel(); }} />
    </View>
  </Card>;
}
