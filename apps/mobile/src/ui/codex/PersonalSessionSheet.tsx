import { useEffect, useRef, useState } from "react";
import { Alert, AppState, Text, TextInput, View } from "react-native";
import type { BotContextV1, BotDshDispatchReceipt, PersonalState } from "@dsh-mobile/protocol";
import type { BotStore } from "../../store/bot-store.ts";
import { allowsChange, PersonalQueue, type QueueSnapshot } from "../../store/personal-queue.ts";
import { ActionButton, Card, Hint, text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { ManagementGroup, ManagementRow } from "./ManagementPage.tsx";
import { LaptopIcon } from "./icons.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

const states: Record<PersonalState, string> = {
  idle: "空闲", running: "执行中", waiting: "等待本人操作", completed: "本轮完成",
  stopped: "已停止", failed: "执行失败", unknown: "待核实", conflict: "工作区冲突",
};
const items = { waiting: "待发送", sending: "发送中", accepted: "DSH 已受理", unknown: "结果待核实" };
const row = { flexDirection: "row", gap: 8, flexWrap: "wrap" } as const;

type Props = {
  store: BotStore;
  context: BotContextV1;
  targets: readonly BotDshDispatchReceipt[];
  onClose: () => void;
  onOpen: (receipt: BotDshDispatchReceipt) => void;
};

export function PersonalSessionSheet(props: Props) {
  const [selected, select] = useState<BotDshDispatchReceipt | null>(null);
  const target = props.targets.find(t => t.hostId === selected?.hostId && t.sessionId === selected.sessionId
    && t.workspaceName === selected.workspaceName);
  const colors = useCodexColors();
  return <CodexSheet visible bottomInset={0} avoidKeyboard onClose={props.onClose}
    onBack={target ? () => select(null) : undefined} title={target ? "个人会话队列" : "接续会话"}>
    <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
      {target ? <SessionQueue {...props} target={target} /> : <>
        <ManagementGroup title="本话题的关联会话" hint="新建或查看全部会话，请前往工作台。">
          {props.targets.map(t => <ManagementRow key={JSON.stringify([t.hostId, t.sessionId])}
            leading={<LaptopIcon color={colors.textSecondary} size={20} />} label={t.workspaceName}
            subtitle={`${t.hostName} · 会话 ${t.sessionId.slice(-8)}`}
            accessibilityLabel={`接续此会话，${t.workspaceName}，${t.hostName}，尾号 ${t.sessionId.slice(-8)}`}
            onPress={() => select(t)} />)}
        </ManagementGroup>
        <Hint>沿用电脑的 DSH 权限，敏感操作需本人审批。</Hint>
      </>}
    </View>
  </CodexSheet>;
}

function SessionQueue({ store, context, target, onOpen, onClose }: Props & { target: BotDshDispatchReceipt }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const body = text(fonts.body, { color: colors.text });
  const [snapshot, setSnapshot] = useState<QueueSnapshot>({ view: null, busy: false, notice: "正在核对会话…" });
  const [showIds, setShowIds] = useState(false);
  const [draft, setDraft] = useState("");
  const intent = useRef(0);
  const version = intent.current;
  const [edit, setEdit] = useState<{ id: string; revision: number; text: string } | null>(null);
  const queueRef = useRef<PersonalQueue | null>(null);
  const { hostId, sessionId } = target;
  useEffect(() => {
    const queue = new PersonalQueue({ hostId, sessionId }, (request, signal) => {
      if (AppState.currentState !== "active") throw new Error("inactive");
      return store.personalQueue(context, request, signal);
    }, () => store.newPersonalOperationId(), setSnapshot);
    queueRef.current = queue;
    const refresh = () => void queue.run({ action: "list" });
    refresh();
    const interval = setInterval(refresh, 5000);
    return () => { clearInterval(interval); queue.close(); queueRef.current = null; };
  }, [store, context, hostId, sessionId]);
  const { view, notice, busy } = snapshot;
  const input = { ...body, padding: 12, borderWidth: 1, borderRadius: 12, borderColor: colors.border, minHeight: 56 };
  const confirm = (action: "stop" | "clear" | "remove", id?: string) => {
    const queue = queueRef.current;
    if (!view || !queue) return;
    const message = action === "stop" ? "将停止电脑与手机共享会话当前的执行，并暂停后续队列。后台进程可能仍在运行。"
      : action === "clear" ? "清空所有待发送消息？" : "删除这条待发送消息？";
    Alert.alert(`${target.hostName} · ${target.workspaceName}`, `${target.sessionId}\n${message}`, [
      { text: "取消", style: "cancel" }, { text: "确认", style: "destructive", onPress: () => {
        void queue.run(action === "remove" ? { action, id: id! } : { action }, view.revision);
      } },
    ]);
  };
  return <View style={{ gap: 12 }}>
    <ManagementGroup>
      <ManagementRow label={target.workspaceName} subtitle={`${target.hostName} · 会话 ${sessionId.slice(-8)}`}
        leading={<LaptopIcon color={colors.textSecondary} size={20} />} expanded={showIds}
        accessibilityLabel="查看电脑与会话标识" onPress={() => setShowIds(value => !value)} />
      {showIds ? <Text selectable style={text(fonts.small, { color: colors.textSecondary, padding: metrics.space.md })}>
        {`电脑 ID\n${hostId}\n会话 ID\n${sessionId}`}
      </Text> : null}
    </ManagementGroup>
    <View style={row}>
      <ActionButton size="sm" label="刷新" disabled={busy} onPress={() => void queueRef.current?.run({ action: "list" })} />
      <ActionButton size="sm" label="在本人工作台接续" onPress={() => { onClose(); onOpen(target); }} />
    </View>
    <Hint>完整对话、审批、提问和附件请到工作台处理。已提交附件无法撤回。交付文件打开时读取当前版本。</Hint>
    {notice ? <Hint accessibilityLiveRegion="polite">{notice}</Hint> : null}
    {snapshot.uncertain?.map(message => <Card key={message.id}>
      <Hint>待核对原文 · {message.id}</Hint>
      <Text selectable style={body}>{message.text}</Text>
    </Card>)}
    {view && <>
      <Text accessibilityLiveRegion="polite" style={body}>{states[view.state ?? "unknown"]} · {view.paused ? "队列已暂停" : "顺序投递"} · {view.items.length} 条</Text>
      {view.reason ? <Hint>{view.reason}</Hint> : null}
      <View style={row}>
        <ActionButton size="sm" label={view.paused ? "继续队列" : "暂停队列"}
          disabled={busy || !allowsChange(view, { action: view.paused ? "resume" : "pause" })}
          onPress={() => void queueRef.current?.run({ action: view.paused ? "resume" : "pause" }, view.revision)} />
        <ActionButton size="sm" label="清空待发" disabled={busy || !allowsChange(view, { action: "clear" })} onPress={() => confirm("clear")} />
        <ActionButton size="sm" variant="danger" label="停止电脑当前运行" disabled={busy || view.state !== "running"} onPress={() => confirm("stop")} />
      </View>
    </>}
    <Hint>仅排队发送你输入的原文。暂停队列不停止当前运行。手机离线后，节点仍可在电脑正常答完后接续投递。</Hint>
    <TextInput multiline accessibilityLabel="个人会话消息" style={input} value={draft} onChangeText={value => { intent.current++; setDraft(value); }}
      placeholderTextColor={colors.textSecondary} placeholder="输入要发给此会话的文字" />
    {draft.length > 16000 && <Hint>每条最多 16000 字符，请拆分发送。</Hint>}
    <ActionButton label="加入队列" variant="primary" disabled={!view || busy || !allowsChange(view, { action: "enqueue", text: draft })}
      onPress={() => {
        const queue = queueRef.current;
        if (!queue || !view || busy || intent.current !== version) return;
        const submitted = ++intent.current;
        void queue.run({ action: "enqueue", text: draft }).then(ok => {
          if (ok && queueRef.current === queue && intent.current === submitted) setDraft("");
        });
      }} />
    {view?.items.map((item, index) => <Card key={item.id}>
      <Hint>{index + 1} · {items[item.state]}</Hint>
      <Text selectable style={body}>{item.text}</Text>
      {item.state === "waiting" && (edit?.id === item.id ? <>
        <TextInput accessibilityLabel="编辑待发原文" editable={!busy} multiline value={edit.text} style={input} onChangeText={value => setEdit({ ...edit, text: value })} />
        {view.revision !== edit.revision && <Hint>队列已变化，请取消编辑后重新核对。</Hint>}
        <View style={row}>
          <ActionButton size="sm" label="保存" disabled={busy || view.revision !== edit.revision || !allowsChange(view, { action: "edit", ...edit })}
            onPress={() => void queueRef.current?.run({ action: "edit", text: edit.text, id: item.id }, edit.revision).then(ok => { if (ok) setEdit(null); })} />
          <ActionButton size="sm" label="取消编辑" onPress={() => setEdit(null)} />
        </View>
      </> : <View style={row}>
        <ActionButton size="sm" label="编辑" disabled={busy || !!edit && view.items.some(i => i.id === edit.id && i.state === "waiting")}
          onPress={() => setEdit({ id: item.id, text: item.text, revision: view.revision })} />
        <ActionButton size="sm" label="删除" disabled={busy} onPress={() => confirm("remove", item.id)} />
      </View>)}
    </Card>)}
  </View>;
}
