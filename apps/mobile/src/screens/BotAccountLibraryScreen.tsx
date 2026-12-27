import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { AppState, View } from "react-native";
import { BusyIndicator } from "../ui/codex/Motion.tsx";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import type { BotAccountLibraryStore } from "../store/bot-account-library.ts";
import { ManagementGroup, ManagementHero, ManagementPage, ManagementRow } from "../ui/codex/ManagementPage.tsx";
import { LaptopIcon, SparkIcon, ThinkIcon } from "../ui/codex/icons.tsx";
import { ActionButton, Card, Hint } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors } from "../ui/codex/tokens.ts";
import { BotMemoryScreen } from "./BotMemoryScreen.tsx";
import { BotSkillsScreen } from "./BotSkillsScreen.tsx";

export const ACCOUNT_LIBRARY_TITLE = "我的记忆与 Skills";
const PER_NODE_NOTE = "账号记忆和私有 Skills 仅保存在当前节点，不跨节点同步。";

export interface BotAccountLibraryScreenProps {
  readonly library: BotAccountLibraryStore;
  /** Personal Bot directory scope captured by the route; a changed scope pops the route. */
  readonly scope: number;
  readonly onBack: () => void;
}

/**
 * Home-drawer entry for the account's L1 memory and Skills. Both live per Bot node, so the user
 * first picks a node (skipped when only one is available); the page then borrows a ready personal
 * Bot on that node for an authenticated `/bot/v1` connection and closes it on leave.
 */
export function BotAccountLibraryScreen({ library, scope, onBack }: BotAccountLibraryScreenProps) {
  const colors = useCodexColors();
  const showToast = useAppStore(state => state.showToast);
  const { nodes, active } = useSyncExternalStore(library.subscribe, library.getSnapshot);
  const [picked, setPicked] = useState<string | null>(null);
  const [panel, setPanel] = useState<"memory" | "skills" | null>(null);
  const onlyNode = nodes.length === 1 ? nodes[0]!.nodeId : null;
  const nodeId = picked ?? onlyNode;
  const node = nodes.find(item => item.nodeId === nodeId);
  const page = active && active.nodeId === nodeId ? active : null;
  const online = page?.state === "online";
  const generation = page?.generation;

  useEffect(() => {
    if (!picked && onlyNode) setPicked(onlyNode);
  }, [onlyNode, picked]);
  useEffect(() => {
    if (nodeId) library.open(nodeId, scope);
  }, [library, nodeId, scope]);
  useEffect(() => () => library.close(), [library]);
  useEffect(() => {
    library.setForeground(AppState.currentState === "active");
    const subscription = AppState.addEventListener("change", next => library.setForeground(next === "active"));
    return () => subscription.remove();
  }, [library]);
  useEffect(() => {
    if (!online) setPanel(null);
  }, [online]);

  const memory = useMemo(() => online && generation !== undefined ? library.memoryRequests(generation) : null,
    [generation, library, online]);
  const skills = useMemo(() => online && generation !== undefined ? library.skillRequests(generation) : null,
    [generation, library, online]);

  if (!nodeId) {
    return <ManagementPage title={ACCOUNT_LIBRARY_TITLE} columns={false} onBack={onBack}>
      <Hint>{PER_NODE_NOTE}</Hint>
      {nodes.length === 0 ? <Card>
        <Hint accessibilityLiveRegion="polite">暂时没有可连接的 Bot 节点。个人 Bot 就绪并获得授权后，可在这里管理该节点上的账号记忆与 Skills。</Hint>
      </Card> : <ManagementGroup title="选择节点">
        {nodes.map(item => <ManagementRow key={item.nodeId} label={item.label} leading={<LaptopIcon size={20} color={colors.textSecondary} />}
          subtitle={`${item.online ? "在线" : "离线或状态未知"} · ${item.anchors} 只就绪个人 Bot`}
          accessibilityLabel={`${item.label}，管理此节点的账号记忆与 Skills`}
          onPress={() => setPicked(item.nodeId)} />)}
      </ManagementGroup>}
    </ManagementPage>;
  }

  const label = page?.label ?? node?.label ?? nodeId;
  const leaveNode = () => {
    if (nodes.length > 1) {
      setPanel(null);
      library.close();
      setPicked(null);
    } else onBack();
  };
  const canReconnect = Boolean(node && page && page.scope === scope && (page.state === "offline" || page.state === "unavailable"));
  return <>
    <ManagementPage title={ACCOUNT_LIBRARY_TITLE} columns={false} onBack={leaveNode}>
      <ManagementHero title={label} leading={<LaptopIcon size={24} color={colors.text} />}
        subtitle={online ? (page.botName ? `已连接 · ${page.botName}` : "已连接") : "当前节点"} />
      {!page || page.state === "connecting" ? <Card>
        <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
          <BusyIndicator color={colors.textSecondary} />
          <Hint accessibilityLiveRegion="polite" style={{ flex: 1 }}>
            {page?.botName ? `正在通过个人 Bot「${page.botName}」连接此节点…` : "正在连接此节点…"}
          </Hint>
        </View>
      </Card> : !online ? <Card>
        <Hint accessibilityLiveRegion="polite">
          {page.error ?? (page.state === "offline" ? "与此节点的连接已暂停，回到前台或重新连接后可继续管理。" : "此节点当前不可用。")}
        </Hint>
        {canReconnect ? <ActionButton label="重新连接" size="sm" onPress={() => library.reconnect()} /> : null}
      </Card> : <>
        {memory || skills ? <ManagementGroup hint={PER_NODE_NOTE}>
          {memory ? <ManagementRow label="我的记忆（L1）" leading={<ThinkIcon size={20} color={colors.textSecondary} />} subtitle="此节点的个人 Bot 共享"
            onPress={() => setPanel("memory")} /> : null}
          {skills ? <ManagementRow label="我的 Skills" leading={<SparkIcon size={20} color={colors.textSecondary} />} subtitle="私有、Obsidian 同步与公共技能"
            onPress={() => setPanel("skills")} /> : null}
        </ManagementGroup> : null}
        {!memory ? <Hint>此节点未开放记忆管理能力，暂时无法查看账号记忆。</Hint> : null}
        {!skills ? <Hint>此节点未开放 Skills 能力，暂时无法管理 Skills。</Hint> : null}
      </>}
    </ManagementPage>
    {panel === "memory" && memory && page ? <BotMemoryScreen key={`memory:${page.generation}`} visible store={memory}
      botName={page.botName ?? ""} accountOnly title="我的记忆（L1）"
      subtitle={`${label} · 仅在此节点共享`}
      maxPerScope={page.memory?.maxPerScope} canMutate={online}
      onClose={() => setPanel(null)} onToast={showToast} /> : null}
    {panel === "skills" && skills && page ? <BotSkillsScreen key={`skills:${page.generation}`} visible store={skills}
      nodeId={page.nodeId} botId={page.botId ?? ""} botName={page.botName ?? ""} title="我的 Skills"
      subtitle={`${label} · 在各 Bot 的设置中启用或停用技能。`}
      canMutate={online} canToggleForBot={false} onClose={() => setPanel(null)} onToast={showToast} /> : null}
  </>;
}
