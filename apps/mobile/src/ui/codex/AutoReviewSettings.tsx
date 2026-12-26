import { useEffect, useState, useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";
import type { BotAutoReviewSettings, BotReviewTrust } from "@dsh-mobile/protocol";
import { reviewRouteLabels } from "../../chat/private-approval.ts";
import { localReviewNotes, reviewChoice, reviewIssue, type AutoReviewChange, type ReadyReview } from "../../store/bot-auto-review.ts";
import type { BotStore } from "../../store/bot-store.ts";
import { ChevronDownIcon, PermissionReadOnlyIcon } from "./icons.tsx";
import { ActionButton, Hint, text } from "./Primitives.tsx";
import { CodexSheet, SheetRow } from "./Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

type Props = { store: BotStore; turnId?: string; onDetailChange?: (open: boolean) => void };
type Page = { state: ReadyReview; kind: "grant" } | { state: ReadyReview; kind: "models" | "smart"; draft: BotAutoReviewSettings };
const kinds = { paginate: "翻页", filter: "筛选", query: "查询" };

function choiceLabel(choice: BotAutoReviewSettings) {
  return choice.reviewModelId ? `${reviewRouteLabels.selected} · ${choice.reviewModelId}` : reviewRouteLabels[choice.route ?? "current"];
}

function TrustScope({ trust, task, bot, topic }: { trust: BotReviewTrust; task: string; bot: string; topic: string }) {
  const colors = useCodexColors(), fonts = useCodexFonts();
  return <View style={{ padding: metrics.space.md, gap: 5, backgroundColor: colors.bgSection, borderRadius: metrics.radius.card }}>
    <Text selectable style={text(fonts.body, { weight: "600", color: colors.text })}>{kinds[trust.kind]} · {trust.target}</Text>
    <Text selectable style={text(fonts.small, { color: colors.text })}>{trust.origin}/{trust.project}</Text>
    <Text selectable style={text(fonts.small, { color: colors.textSecondary })}>{bot} · {topic}{"\n"}任务 {task} · 电脑 {trust.hostId}{"\n"}专属 Chrome 标签页 {trust.tabId}</Text>
    <Hint>仅限本账号、当前话题和以上范围。最晚于 {new Date(trust.expiresAt).toLocaleString()} 失效。任务结束、接管电脑或更改审批偏好也会终止信任。</Hint>
  </View>;
}

/** The chat menu and the current task share one live, node-authorized view. */
export function AutoReviewSettings({ store, turnId, onDetailChange }: Props) {
  const colors = useCodexColors(), fonts = useCodexFonts();
  const available = useSyncExternalStore(store.subscribe, () => store.autoReviewAvailable(turnId));
  const state = useSyncExternalStore(store.subscribe, () => store.getSnapshot().active?.autoReview);
  const offset = useSyncExternalStore(store.subscribe, () => store.getSnapshot().active?.privateServerOffset ?? 0);
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<Page>();
  const ready = state?.phase === "ready" ? state : undefined;
  const expiry = ready?.trust?.expiresAt;
  const [, tick] = useState(0);
  useEffect(() => {
    if (!expiry) return;
    const remaining = expiry - Date.now() - offset;
    if (remaining <= 0) return;
    const timer = setTimeout(() => tick(n => n + 1), remaining + 1);
    return () => clearTimeout(timer);
  }, [expiry, offset]);
  useEffect(() => {
    if (available && turnId) void store.refreshAutoReview();
    if (!available) setOpen(false);
  }, [available, turnId, store]);
  useEffect(() => {
    if (!open || !available || !onDetailChange) return;
    onDetailChange(true);
    return () => onDetailChange(false);
  }, [open, available, onDetailChange]);
  if (!available) return null;
  const active = store.getSnapshot().active!;
  const shadow = active.context?.autoReview === "shadow";
  const trust = !shadow && ready?.preference.mode === "manual" && ready.trust && ready.trust.expiresAt > Date.now() + offset ? ready.trust : undefined;
  const smart = ready?.preference.mode === "smart";
  const issue = ready && reviewIssue(ready, ready.preference);
  const model = ready?.preference.reviewModelId;
  const availability = model && !ready?.models ? "审核状态待核实" : issue ? "需人工确认" : undefined;
  const label = trust?.active ? "已信任本次任务" : !ready ? "审批设置" : !smart ? "每次确认" : availability ?? (shadow ? "智能建议" : "智能审批");
  const modeNote = shadow ? "当前仅提供建议，仍由你确认。节点开放自动审批后，此设置允许已核实的低风险浏览自动执行。"
    : "允许自动执行已核实的低风险浏览。证据不足或审核失败时仍需你确认。";
  const boundary = "仅影响后续操作。已挂起的请求仍需处理。发布、写入等敏感操作仍需人工确认，禁止项不会放开。";
  const detail = page && page.state === ready ? page : undefined;
  const subpage = detail?.kind;
  const initial = ready && reviewChoice(ready);
  const choice = detail && detail.kind !== "grant" ? detail.draft : initial;
  const unchanged = smart && choice?.route === initial?.route && choice?.reviewModelId === initial?.reviewModelId;
  const warning = ready && choice && reviewIssue(ready, choice);
  const local = ready?.localReviewState;
  const choose = (draft: BotAutoReviewSettings) => { if (ready) setPage({ state: ready, kind: "smart", draft }); };
  const show = () => { setPage(undefined); setOpen(true); void store.refreshAutoReview(); };
  const save = (change: AutoReviewChange) => {
    if (ready) void store.updateAutoReview({ expected: ready, change });
    setPage(undefined);
  };
  const refresh = <ActionButton label="重新读取" onPress={() => void store.refreshAutoReview()} />;
  const back = () => detail?.kind === "models" ? choose(detail.draft) : setPage(undefined);
  const scope = trust && ready?.turnId ? <TrustScope trust={trust} task={ready.turnId} bot={active.displayName}
    topic={active.threads.find(t => t.threadId === ready.threadId)?.title ?? ready.threadId} /> : null;
  return <>
    {turnId ? <Pressable accessibilityRole="button" accessibilityLabel={`电脑操作审批，${label}`} onPress={show}
      style={{ minHeight: 44, flexShrink: 1, justifyContent: "center" }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 10, paddingVertical: 7,
        borderRadius: metrics.radius.chip, backgroundColor: colors.replyActionTint }}>
        <PermissionReadOnlyIcon size={16} color={colors.replyActionInk} />
        <Text style={text(fonts.tiny, { color: colors.replyActionInk, weight: "600", flexShrink: 1 })}>{label}</Text>
        <ChevronDownIcon size={11} color={colors.replyActionInk} />
      </View>
    </Pressable> : <SheetRow icon={<PermissionReadOnlyIcon size={19} />} title="电脑操作审批"
      note={ready ? label : "浏览器审批与审核方式"} onPress={show} />}
    {open && <CodexSheet visible bottomInset={0} onClose={() => setOpen(false)} onBack={subpage ? back : undefined}
      title={subpage === "grant" ? "信任本次任务" : subpage === "smart" ? smart ? "更改审核方式" : "开启智能审批"
        : subpage === "models" ? reviewRouteLabels.selected : "电脑操作审批"}>
      {!ready || !choice ? <View style={{ padding: metrics.space.xl, gap: 12 }}>
        <Hint accessibilityLiveRegion="polite">{state?.phase === "error" ? state.message : state?.phase === "saving" ? "正在保存…" : state ? "正在读取…" : "任务状态已变化，请重新读取。"}</Hint>
        {(!state || state.phase === "error") && refresh}
      </View> : subpage === "models" ? <>
        {ready.models?.map(id => {
          const same = !!local && id === ready.currentModel;
          const note = same ? "与当前模型相同，请选择「复用当前 Bot 模型」。" : undefined;
          return <SheetRow key={id} title={id} selected={choice.reviewModelId === id} disabled={same} note={note}
            accessibilityLabel={note && `${id}，${note}`} onPress={() => choose(reviewChoice(ready, "selected", id))} />;
        })}
        {!ready.models?.length && <View style={{ padding: metrics.space.xl, gap: 12 }}>
          <Hint>{ready.models ? "当前没有可指定的模型。" : "未能核实授权模型，请重新读取。"}</Hint>{refresh}
        </View>}
      </> : subpage === "smart" ? <>
        <View style={{ padding: metrics.space.xl, gap: 8 }}>
          <Text accessibilityLiveRegion="polite" style={text(fonts.body, { weight: "600", color: colors.text })}>审核方式 · {choiceLabel(choice)}</Text>
          <Hint>{modeNote}仅限专属 Chrome 中明确请求的 GitLab.com 项目议题列表翻页、筛选和查询。</Hint>
        </View>
        {local && <SheetRow title={reviewRouteLabels.node} note={localReviewNotes[local]} selected={choice.route === "node"}
          accessibilityLabel={`${reviewRouteLabels.node}，${localReviewNotes[local]}`} disabled={local !== "ready"}
          onPress={() => choose(reviewChoice(ready, "node"))} />}
        <SheetRow title={reviewRouteLabels.current} selected={!choice.reviewModelId && choice.route !== "node"}
          note="使用本轮的对话模型审核，切换模型时一同变化。" onPress={() => choose(reviewChoice(ready, "current"))} />
        <SheetRow title={reviewRouteLabels.selected} selected={!!choice.reviewModelId} note={choice.reviewModelId ?? "从已授权的对话模型中选择"}
          onPress={() => setPage({ state: ready, kind: "models", draft: choice })} />
        <View style={{ padding: metrics.space.xl, gap: 12 }}>
          {warning && <Hint accessibilityLiveRegion="polite">{warning}</Hint>}
          <Hint>{boundary}</Hint>
          <ActionButton variant="primary" label={smart ? "确认更改审核方式" : "确认开启智能审批"} disabled={unchanged || !!warning}
            onPress={() => save(choice)} />
          <ActionButton label="取消" onPress={back} />
        </View>
      </> : subpage === "grant" ? <View style={{ padding: metrics.space.xl, gap: 12 }}>
        {scope}
        <Hint>{trust ? "允许本次任务后续在以上范围内自动执行同类低风险操作。" : "授权范围已过期，请重新读取。"}</Hint>
        <Hint>{boundary}</Hint>
        <ActionButton variant="primary" label="确认信任以上范围" disabled={!trust || trust.active || shadow} onPress={() => save("grant")} />
        <ActionButton label="取消" onPress={back} />
      </View> : <>
        {ready.notice && <View style={{ padding: metrics.space.xl }}><Hint accessibilityLiveRegion="polite">{ready.notice}</Hint></View>}
        {scope && <View style={{ padding: metrics.space.xl, gap: 10 }}>
          {scope}
          {trust?.active ? <ActionButton label="撤销本次任务信任" variant="danger" onPress={() => save("revoke")} />
            : !shadow && <ActionButton label="信任本次任务" onPress={() => setPage({ state: ready, kind: "grant" })} />}
        </View>}
        <SheetRow title="每次确认" note={trust?.active ? "撤销本次任务信任，恢复逐次询问" : "需要审批的操作逐次询问"}
          selected={!smart && !trust?.active} onPress={() => {
            if (smart) save({ mode: "manual", ...(model && ready.models?.includes(model) && { reviewModelId: model }) });
            else if (trust?.active) save("revoke");
          }} />
        <SheetRow title="智能审批" note={smart && availability ? availability : modeNote} selected={smart} onPress={() => choose(choice)} />
        {smart && <SheetRow title="审核方式" note={choiceLabel(choice)} accessibilityLabel={`审核方式，${choiceLabel(choice)}`}
          onPress={() => choose(choice)} />}
        <View style={{ padding: metrics.space.xl, gap: 12 }}>
          {smart && issue && <Hint accessibilityLiveRegion="polite">{issue}{model && !ready.models ? "请重新读取设置核实。" : "保留原选择，相关操作需人工确认，不会改用其他模型。"}</Hint>}
          <Hint>审批偏好用于此 Bot 的新任务。更改审核方式不影响对话模型。{boundary}</Hint>
          {ready.turnId && !shadow && !trust && <Hint>{smart ? "智能审批转交的请求需逐次确认，不能授予任务信任。"
            : ready.trustError ? "未能核实信任范围。" : "当前没有可授权的浏览操作。"}</Hint>}
          {refresh}
        </View>
      </>}
    </CodexSheet>}
  </>;
}
