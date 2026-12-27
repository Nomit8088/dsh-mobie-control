import { useEffect, useState } from "react";
import { Alert, Image, Pressable, Text, View } from "react-native";
import type { BotKnowledgeCatalogItem, BotKnowledgeLibraryView, BotKnowledgeStatusResponse, BotKnowledgeWriteMode } from "@dsh-mobile/protocol";
import type { BotStore } from "../store/bot-store.ts";
import { canPullKnowledge, describeKnowledgeLibrary, knowledgeProviderLabel } from "../ui/codex/bot-knowledge-view.ts";
import { formatLocalDateTime } from "../ui/codex/bot-ui-helpers.ts";
import { CheckIcon, LaptopIcon, RefreshIcon, SlidersIcon } from "../ui/codex/icons.tsx";
import { ManagementGroup, ManagementHero, ManagementRow } from "../ui/codex/ManagementPage.tsx";
import { ActionButton, Badge, Hint, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { KnowledgeBrand, KnowledgeHeading } from "./BotKnowledgeArt.tsx";

type Props = {
  store: BotStore; view: BotKnowledgeLibraryView; item: BotKnowledgeCatalogItem; disabled: boolean; current: () => boolean;
  onToast: (message: string, tone?: "info" | "success" | "warn" | "error") => void;
};

const MODES = { read: "只读", bot: "由 Bot 写入", dsh: "由 DSH 电脑写入" };
const HOST_STATUS = { current: "已同步", behind: "版本不同", dirty: "有本地改动", offline: "离线", unknown: "待核实", conflict: "版本冲突" };
const PULL_STATUS = { pulled: "电脑已拉取", failed: "电脑拉取失败", conflict: "无法安全快进，请在电脑上检查改动", unknown: "拉取结果未知，请刷新状态核对" };
const EVENTS: Record<string, string> = {
  updated: "Bot 已更新检索副本", unchanged: "已核对远端版本", indexed: "Bot 已完成索引", pushed: "已推送到 Git 远端",
  written: "已写入笔记", pulled: "电脑已拉取", offline: "无法连接 Git 远端", conflict: "版本冲突", unknown: "结果待核实", failed: "操作失败",
};

function saveSettings({ store, view, item, onToast, current }: Props, changes: Partial<Pick<BotKnowledgeCatalogItem, "mode" | "autoSync" | "suggest">>) {
  if (!current()) return;
  void store.knowledge.settings(view.spaceId, item.libraryId, {
    mode: item.mode, autoSync: item.autoSync, suggest: item.suggest, expectedRevision: item.revision, ...changes,
  }).then(result => {
    onToast(result.ok ? "已保存知识库设置" : result.message, result.ok ? "success" : "error");
    if (!result.ok && result.code !== "turn/cancelled") void store.knowledge.catalog();
  });
}

export function KnowledgeSettings(props: Props & { onAccess: () => void; onDisconnect: () => void }) {
  const { store, item, view, disabled, onAccess, onToast, onDisconnect } = props;
  const colors = useCodexColors();
  const git = view.provider === "obsidian";
  const manage = view.actions.includes("manage");
  const write = view.actions.includes("write") && (!git || view.actions.includes("sync"));
  const modes: BotKnowledgeWriteMode[] = ["read"];
  if (!item.managed) modes.push("bot");
  if (git) modes.push("dsh");
  return <>
    <ManagementHero leading={<KnowledgeBrand provider={item.provider} size={44} />} title={knowledgeProviderLabel(view.provider)}
      subtitle={git ? [item.branch, item.notesSubdir || "仓库根目录", item.managed ? "节点预设" : ""].filter(Boolean).join(" · ") : "仅限已授权根页及其子页面"} />
    <ManagementGroup title="写入方式" hint={!manage || !write ? `写入需要当前空间授予${git ? "同步、" : ""}管理和写入权限。` : "同一知识库在各空间共用此设置，写入仍需分别授权。"}>
      {modes.map(mode => <ManagementRow key={mode} label={MODES[mode]} disabled={disabled || !manage || (mode !== "read" && !write)}
        accessibilityLabel={`${MODES[mode]}${mode === item.mode ? "，已选" : ""}`} chevron={false}
        subtitle={mode === "read" ? "仅搜索和阅读" : mode === "dsh" ? "确认后由已授权的电脑提交并推送" : git ? "确认后由节点提交并推送" : "确认后在所选根页下新建子页面"}
        value={mode === item.mode ? <CheckIcon color={colors.replyActionInk} size={19} /> : undefined}
        onPress={() => {
          if (mode === item.mode) return;
          if (mode === "read") { saveSettings(props, { mode }); return; }
          Alert.alert(`改为${MODES[mode]}？`, "已有写入授权的空间可在你逐次确认后保存笔记。", [
            { text: "取消", style: "cancel" }, { text: "确认更改", onPress: () => saveSettings(props, { mode }) },
          ]);
        }} />)}
    </ManagementGroup>
    <ManagementGroup title="对话偏好">
      <ManagementRow label="主动建议保存" subtitle="对话中提示可以保存的内容" checked={item.suggest} disabled={disabled || !manage}
        onPress={() => saveSettings(props, { suggest: !item.suggest })} />
      <ManagementRow label="空间与授权" subtitle="调整哪些空间可以访问这本知识库" onPress={onAccess} />
    </ManagementGroup>
    {!item.managed && manage ? <ActionButton variant="danger" label="断开连接" disabled={disabled} onPress={() => {
      Alert.alert(`断开「${item.label}」？`, git ? "此 Bot 的所有空间将停止访问该仓库。节点会清除连接信息，远端笔记保留。" : "此 Bot 的所有空间将停止使用这份授权。Notion 中的内容保留。", [
        { text: "取消", style: "cancel" }, { text: "断开连接", style: "destructive", onPress: () => {
          if (!props.current()) return;
          void store.knowledge.disconnect(view.spaceId, item.libraryId, { confirmed: true }).then(result => {
            if (result.ok) onDisconnect(); else onToast(result.message, "error");
          });
        } },
      ]);
    }} /> : null}
  </>;
}

export function KnowledgeSync(props: Props & { refresh: number }) {
  const { store, item, view, disabled, onToast, refresh } = props;
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { spaceId, libraryId } = view;
  const [status, setStatus] = useState<BotKnowledgeStatusResponse>();
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const [all, setAll] = useState(false);
  const readable = view.actions.includes("read");
  useEffect(() => {
    if (!readable) return;
    let current = true;
    setStatus(undefined);
    setError("");
    void store.knowledge.status(spaceId, libraryId).then(result => {
      if (!current) return;
      if (result.ok) setStatus(result.value); else setError(result.message);
    });
    return () => { current = false; };
  }, [store, spaceId, libraryId, refresh, tick, readable]);
  const presentation = describeKnowledgeLibrary(view);
  const confirmed = view.state === "ready" && !!status?.botCommit && status.botCommit === status.remoteCommit;
  const at = status?.lastSyncedAt ?? view.lastSyncedAt;
  const inspect = (host?: BotKnowledgeStatusResponse["hosts"][number]) => {
    if (!status) return;
    const commit = host ? host.commit : status.botCommit;
    const canPull = host && !disabled && canPullKnowledge(view, status, host);
    Alert.alert(host?.label ?? "Bot 节点", `${host ? `电脑编号 ${host.hostId}\n` : ""}本地版本 ${commit ?? "未知"}\n最近核验的远端版本 ${status.remoteCommit ?? "未知"}` +
      (canPull ? "\n仅允许干净的工作目录快进到该版本。" : ""), [
      { text: "关闭", style: "cancel" },
      ...(canPull ? [{ text: "检查并拉取", onPress: () => {
        if (!props.current()) return;
        void store.knowledge.pull(spaceId, libraryId, host.hostId, status.botCommit!).then(result => {
          onToast(result.ok ? PULL_STATUS[result.value.state] : result.message,
            result.ok && result.value.state === "pulled" ? "success" : "warn");
          setTick(value => value + 1);
        });
      } }] : []),
    ]);
  };
  const device = (host?: BotKnowledgeStatusResponse["hosts"][number]) => {
    const name = host && status?.hosts.some(other => other.hostId !== host.hostId && host.label === other.label)
      ? `${host.label} · ${host.hostId.slice(-6)}` : host?.label ?? "Bot 节点";
    const label = host ? HOST_STATUS[host.state] : confirmed ? "已同步" : view.state !== "ready" ? presentation.label
      : status?.remoteCommit && status.botCommit ? "版本不同" : "待核实";
    const current = host ? host.state === "current" : confirmed;
    const image = !host ? require("../../assets/knowledge/bot.png") : /\bmac(?:book|os)?\b/i.test(name) ? require("../../assets/knowledge/mac.png")
      : /\bwin(?:dows)?\d*\b/i.test(name) ? require("../../assets/knowledge/win.png") : null;
    return <Pressable key={host?.hostId ?? "bot"} accessibilityRole="button" accessibilityLabel={`${name}，${label}，查看版本`}
      onPress={() => inspect(host)} style={({ pressed }) => ({ width: "33.33%", alignItems: "center", gap: 4, opacity: pressed ? .65 : 1 })}>
      {image ? <Image source={image} resizeMode="contain" style={{ width: 51, height: 44 }} /> : <LaptopIcon size={44} color={colors.replyActionInk} />}
      <Text numberOfLines={2} style={text(fonts.small, { color: colors.text, textAlign: "center", weight: "700" })}>{name}</Text>
      <Text style={text(fonts.tiny, { color: current ? colors.online : colors.warn, textAlign: "center" })}>{label}</Text>
    </Pressable>;
  };
  return <>
    {view.state !== "ready" ? <Hint>{presentation.detail}</Hint> : null}
    {status ? <View style={{ backgroundColor: colors.v2Tint, borderRadius: 22, paddingVertical: 14, alignItems: "center" }}>
      <Image source={require("../../assets/knowledge/cloud.png")} style={{ width: 90, height: 63 }} />
      <Text style={text(fonts.body, { color: colors.text, weight: "700" })}>Git 远端</Text>
      <Text style={text(fonts.tiny, { color: colors.textSecondary, mono: true, textAlign: "center" })}>{[item.branch, status.remoteCommit?.slice(0, 8) ?? "尚未核实"].filter(Boolean).join(" · ")}</Text>
      <View style={{ height: 12, marginTop: 6, borderLeftColor: colors.replyActionInk, borderLeftWidth: 1, borderStyle: "dashed" }} />
      <View style={{ width: status.hosts.length > 1 ? "66.66%" : status.hosts.length ? "33.33%" : 0, marginBottom: 4,
        height: 20, borderRadius: 8, borderBottomLeftRadius: 0, borderBottomRightRadius: 0, borderStyle: "dashed",
        borderColor: colors.replyActionInk, borderTopWidth: 1, borderLeftWidth: 1, borderRightWidth: 1, alignItems: "center" }}>
        {status.hosts.length > 1 ? <View style={{ borderLeftColor: colors.replyActionInk, borderLeftWidth: 1, borderStyle: "dashed", height: 20 }} /> : null}
      </View>
      <View style={{ alignSelf: "stretch", flexDirection: "row", flexWrap: "wrap", rowGap: 16, justifyContent: "center" }}>
        {device()}{status.hosts.map(host => device(host))}
      </View>
    </View> : readable ? <Hint accessibilityLiveRegion="polite">{error || "正在读取副本状态…"}</Hint> : null}
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
      <Text style={text(fonts.small, { color: colors.textSecondary, flexGrow: 1 })}>{at ? `上次同步 ${formatLocalDateTime(at)}` : "暂无同步时间"}</Text>
      <Badge label={view.state === "ready" && view.actions.includes("read") ? "Bot 可检索" : presentation.label} tone={view.state === "ready" ? "online" : "warn"} />
    </View>
    {status?.hosts.some(host => canPullKnowledge(view, status, host)) ? <Hint>点按版本不同的电脑，核对版本后可单独同步。</Hint> : null}
    <ManagementGroup hint="同步 Bot 副本不会提交或推送电脑上的改动。">
      <ManagementRow label="自动检查" subtitle={item.autoSync ? "使用前检查远端版本" : "手动同步 Bot 副本"}
        leading={<SlidersIcon color={colors.textSecondary} />} checked={item.autoSync} disabled={disabled || !view.actions.includes("manage") || !view.actions.includes("sync")}
        onPress={() => saveSettings(props, { autoSync: !item.autoSync })} />
    </ManagementGroup>
    {readable ? <View style={{ gap: metrics.space.xs }}>
      <KnowledgeHeading title="同步记录" link={status && status.events.length > 2 ? (all ? "收起" : "全部") : "刷新"}
        onPress={() => status && status.events.length > 2 ? setAll(!all) : setTick(value => value + 1)} />
      {status?.events.length === 0 ? <Hint>暂无同步记录</Hint> : null}
      {status?.events.slice(0, all ? undefined : 2).map((event, index) => <ManagementRow key={`${event.at}-${index}`}
        label={Object.hasOwn(EVENTS, event.state) ? EVENTS[event.state]! : event.state} subtitle={event.commit?.slice(0, 12)}
        leading={<RefreshIcon color={colors.replyActionInk} />} value={formatLocalDateTime(event.at)} />)}
    </View> : null}
  </>;
}
