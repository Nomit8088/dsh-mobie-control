/**
 * CodexControlScreen: the home surface of the remote-control app.
 *
 * Layout follows the ChatGPT mobile app (see docs/mobile-ui-chatgpt-style.md):
 * app bar (menu / "Codex" + chevron / search), the horizontal device-chip rail,
 * a plain hairline-separated list, and the floating composer capsule.
 *
 * This is a *control* surface, not a chat surface: it shows connection state,
 * pending approvals/questions, and the sessions that can be controlled.
 */
import { useMemo, useState } from "react";
import { Pressable, RefreshControl, ScrollView, StatusBar, Text, View } from "react-native";

import type { SessionSummary } from "@dsh-mobile/protocol";

import { useAppStore, useAppStoreApi } from "../store/AppStoreProvider.tsx";
import {
  displayUrl,
  formatRelativeTime,
  hostPlatformLabel,
  isPendingRespondable,
  phaseLabel,
  sessionTitle,
  sortPendingCards,
} from "../store/logic.ts";
import { useNow } from "../ui/hooks/useNow.ts";
import { PendingCardView } from "../ui/components/PendingCardView.tsx";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { CodexAppBar, CodexChipRail, CodexSearchBar, type DeviceChip } from "../ui/codex/AppBar.tsx";
import { CodexComposer } from "../ui/codex/Composer.tsx";
import {
  CameraIcon,
  ChevronRightIcon,
  DotIcon,
  GearIcon,
  InfoIcon,
  KeyboardIcon,
  LaptopIcon,
  MailIcon,
  PlusIcon,
  PowerIcon,
  RefreshIcon,
  StopIcon,
} from "../ui/codex/icons.tsx";
import { ActionButton, Badge, Card, Hint, ListRow, SectionHeader, text } from "../ui/codex/Primitives.tsx";
import { CodexSheet, Drawer, DrawerSectionLabel, SheetRow } from "../ui/codex/Sheet.tsx";
import { COMPOSER_CLEARANCE, metrics, useCodexColors } from "../ui/codex/tokens.ts";
import {
  buildDeviceChips,
  composerPlaceholder,
  emptySessionCopy,
  filterSessions,
  runningSummary,
  shortDir,
} from "../ui/codex/view-model.ts";
import {
  createWorkspaceLabel,
  filterSessionsByWorkspace,
  groupSessionsByWorkspace,
  groupStartsCollapsed,
  pendingCreateWorkspace,
  UNGROUPED_KEY,
  workspaceFilterOptions,
} from "../store/workspaces.ts";

const TOP_INSET = StatusBar.currentHeight ?? 24;
const BOTTOM_INSET = 12;

type Scope = "all" | string;

export function CodexControlScreen() {
  const now = useNow(15_000);
  const store = useAppStoreApi();
  const colors = useCodexColors();

  const hosts = useAppStore((state) => state.hosts);
  const currentHostId = useAppStore((state) => state.currentHostId);
  const phase = useAppStore((state) => state.phase);
  const sessions = useAppStore((state) => state.sessions);
  const sessionsLoading = useAppStore((state) => state.sessionsLoading);
  const workspaces = useAppStore((state) => state.workspaces);
  const workspaceFilter = useAppStore((state) => state.workspaceFilter);
  const createWorkspaceId = useAppStore((state) => state.createWorkspaceId);
  const setWorkspaceFilter = useAppStore((state) => state.setWorkspaceFilter);
  const setCreateWorkspace = useAppStore((state) => state.setCreateWorkspace);
  const pendingLoading = useAppStore((state) => state.pendingLoading);
  const pending = useAppStore((state) => state.pending);
  const creatingSession = useAppStore((state) => state.creatingSession);
  const sending = useAppStore((state) => state.sending);
  const appVersion = useAppStore((state) => state.appVersion);

  const selectHost = useAppStore((state) => state.selectHost);
  const refreshSessions = useAppStore((state) => state.refreshSessions);
  const refreshPending = useAppStore((state) => state.refreshPending);
  const refreshHosts = useAppStore((state) => state.refreshHosts);
  const connectCurrentHost = useAppStore((state) => state.connectCurrentHost);
  const createSession = useAppStore((state) => state.createSession);
  const openSession = useAppStore((state) => state.openSession);
  const sendChatMessage = useAppStore((state) => state.sendChatMessage);
  const respondApproval = useAppStore((state) => state.respondApproval);
  const respondQuestion = useAppStore((state) => state.respondQuestion);
  const startPairingFlow = useAppStore((state) => state.startPairingFlow);
  const navigate = useAppStore((state) => state.navigate);
  const showToast = useAppStore((state) => state.showToast);
  const disconnect = useAppStore((state) => state.disconnect);
  const stopCurrentSession = useAppStore((state) => state.stopCurrentSession);
  const activeSessionId = useAppStore((state) => state.activeSessionId);

  const [scope, setScope] = useState<Scope>("all");
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const [workspacePickerOpen, setWorkspacePickerOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [micOpen, setMicOpen] = useState(false);
  const [command, setCommand] = useState("");

  const effectiveHostId = scope === "all" ? currentHostId : scope;
  const activeHost = hosts.find((row) => row.binding.hostId === effectiveHostId);
  const online = phase.kind === "ready";

  const chips: DeviceChip[] = useMemo(
    () =>
      buildDeviceChips(
        hosts.map((row) => ({
          hostId: row.binding.hostId,
          hostName: row.binding.hostName,
          revoked: row.revoked,
        })),
        { scope, currentHostId, phase },
      ),
    [hosts, scope, currentHostId, phase],
  );

  const cards = useMemo(() => sortPendingCards(Object.values(pending)), [pending]);
  const actionable = useMemo(
    () => cards.filter((card) => card.status === "pending" || card.status === "submitting" || isPendingRespondable(card)),
    [cards],
  );

  const searchedSessions = useMemo(() => filterSessions(sessions, query), [sessions, query]);
  const visibleSessions = useMemo(
    () => filterSessionsByWorkspace(searchedSessions, workspaceFilter, workspaces),
    [searchedSessions, workspaceFilter, workspaces],
  );
  const groups = useMemo(() => groupSessionsByWorkspace(visibleSessions, workspaces), [visibleSessions, workspaces]);
  const filterOptions = useMemo(
    () => workspaceFilterOptions(searchedSessions, workspaces).filter((option) => option.sessionCount > 0 || workspaceFilter.includes(option.key)),
    [searchedSessions, workspaces, workspaceFilter],
  );
  const grouped = workspaces !== null && workspaces.items.length > 0;
  const createTargetLabel = createWorkspaceLabel(createWorkspaceId, workspaces);
  const createTarget = pendingCreateWorkspace(createWorkspaceId, workspaces);
  const filterActive = workspaceFilter.length > 0;

  function isGroupCollapsed(key: string, memberCount: number): boolean {
    const explicit = collapsedGroups[key];
    if (explicit !== undefined) return explicit;
    return groupStartsCollapsed({ key, title: "", sessions: new Array(memberCount) }, 30);
  }

  function toggleGroup(key: string, memberCount: number): void {
    const current = isGroupCollapsed(key, memberCount);
    setCollapsedGroups((previous) => ({ ...previous, [key]: !current }));
  }

  function toggleFilterKey(key: string): void {
    const next = workspaceFilter.includes(key)
      ? workspaceFilter.filter((candidate) => candidate !== key)
      : [...workspaceFilter, key];
    setWorkspaceFilter(next.length === 0 ? undefined : next);
  }

  async function refreshAll(): Promise<void> {
    await Promise.all([refreshHosts(), refreshSessions(), refreshPending()]);
  }

  async function pickScope(next: DeviceChip): Promise<void> {
    setScope(next.scope === "all" ? "all" : next.id);
    if (next.scope === "host" && next.id !== currentHostId) {
      await selectHost(next.id);
    }
  }

  async function runCommand(): Promise<void> {
    const trimmed = command.trim();
    if (trimmed.length === 0) return;
    if (phase.kind !== "ready") {
      showToast("电脑未连接，无法发送指令", "warn");
      return;
    }
    // A command needs a target session. When none is open, create one (empty
    // host) or attach to the most recent session, then steer it.
    if (store.getState().activeSessionId === null) {
      if (sessions.length === 0) {
        const created = await createSession();
        if (!created) {
          showToast("新建会话失败，指令未发送", "error");
          return;
        }
      } else {
        const latest = sessions[0];
        if (latest === undefined) {
          showToast("没有可用的会话", "warn");
          return;
        }
        await openSession(latest.sessionId, sessionTitle(latest));
      }
    }
    const sent = await sendChatMessage(trimmed, "steer");
    if (sent) {
      setCommand("");
      showToast("指令已投递到电脑", "success");
    } else {
      showToast("指令发送失败，请重试", "error");
    }
  }

  async function stopTurn(): Promise<void> {
    if (activeSessionId === null) {
      showToast("请先选中一个运行中的会话", "warn");
      return;
    }
    await stopCurrentSession();
  }

  const runningLabel = runningSummary(sessions);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: TOP_INSET }}>
      <CodexAppBar
        title="Codex"
        onMenu={() => setDrawerOpen(true)}
        onTitlePress={() => setSwitcherOpen(true)}
        onSearch={() => setSearchOpen((prev) => !prev)}
      />
      {searchOpen ? (
        <CodexSearchBar
          value={query}
          onChange={setQuery}
          onClose={() => {
            setQuery("");
            setSearchOpen(false);
          }}
        />
      ) : null}
      <CodexChipRail chips={chips} onSelect={(chip) => void pickScope(chip)} onAdd={() => startPairingFlow()} />

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: COMPOSER_CLEARANCE }}
        refreshControl={
          <RefreshControl refreshing={sessionsLoading || pendingLoading} onRefresh={() => void refreshAll()} tintColor={colors.text} colors={[colors.text]} progressBackgroundColor={colors.bgElevated} />
        }
      >
        {phase.kind === "reconnecting" || phase.kind === "connecting" ? (
          <View
            style={{
              marginHorizontal: metrics.space.lg,
              marginTop: metrics.space.md,
              padding: metrics.space.md,
              borderRadius: 12,
              backgroundColor: colors.bgRow,
              borderWidth: 1,
              borderColor: colors.border,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: metrics.space.md,
            }}
          >
            <Text style={text(metrics.font.small, { color: colors.warn, weight: "500" })} numberOfLines={2}>
              正在连接电脑 · {phaseLabel(phase)}
            </Text>
            <ActionButton label="立即重连" size="sm" variant="primary" onPress={() => connectCurrentHost()} />
          </View>
        ) : null}

        {/* No paired computer at all */}
        {hosts.length === 0 ? (
          <View style={{ paddingTop: metrics.space.lg }}>
            <View style={{ paddingHorizontal: metrics.space.xl, paddingBottom: metrics.space.xl }}>
              <Hint>连接到你的电脑，以加载最近的会话并远程控制 Agent。</Hint>
            </View>
            <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
              <Card style={{ alignItems: "center", gap: metrics.space.md }}>
                <LaptopIcon size={34} color={colors.textTertiary} />
                <Text style={text(metrics.font.title, { weight: "600", textAlign: "center", color: colors.text })}>
                  尚未配对电脑
                </Text>
                <Hint style={{ textAlign: "center" }}>在电脑上打开 DSH Mobile bridge，生成二维码后用手机扫描即可配对。</Hint>
                <ActionButton label="扫码添加电脑" variant="primary" onPress={() => startPairingFlow("scan")} />
              </Card>
            </View>
          </View>
        ) : null}

        {/* Connected: remote-control feed */}
        {hosts.length > 0 && online ? (
          <>
            {actionable.length > 0 ? (
              <View style={{ paddingTop: metrics.space.md }}>
                <SectionHeader title={`待处理 · ${String(actionable.length)}`} tone="alert" />
                <View style={{ paddingHorizontal: metrics.space.lg, gap: metrics.space.md }}>
                  {actionable.map((card) => (
                    <PendingCardView
                      key={card.pendingId}
                      card={card}
                      compact
                      onApprove={(value) => void respondApproval(card.pendingId, value)}
                      onAnswer={(answers) => void respondQuestion(card.pendingId, answers)}
                      onOpenSession={() => void openSession(card.sessionId, card.sessionTitle ?? "会话")}
                    />
                  ))}
                </View>
              </View>
            ) : null}

            <SectionHeader
              title={`会话 · ${String(visibleSessions.length)}`}
              trailing={
                <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md }}>
                  {runningLabel === undefined ? null : <Badge label={runningLabel} tone="running" />}
                  {grouped ? (
                    <ActionButton
                      label={filterActive ? `筛选 ${String(workspaceFilter.length)}` : "筛选"}
                      size="sm"
                      variant={filterActive ? "primary" : "secondary"}
                      onPress={() => setFilterOpen(true)}
                    />
                  ) : null}
                  <ActionButton
                    label={creatingSession ? "创建中…" : "+ 新建"}
                    size="sm"
                    onPress={() => void createSession()}
                    disabled={creatingSession}
                  />
                  {grouped ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`新建会话到 ${createTargetLabel}`}
                      onPress={() => setWorkspacePickerOpen(true)}
                      disabled={creatingSession}
                      hitSlop={8}
                      style={{ paddingVertical: 4, paddingHorizontal: 2 }}
                    >
                      <ChevronRightIcon size={14} color={colors.textTertiary} />
                    </Pressable>
                  ) : null}
                </View>
              }
            />

            {grouped ? (
              <View style={{ paddingHorizontal: metrics.space.xl, paddingBottom: metrics.space.sm }}>
                <Hint>新建会话将进入「{createTargetLabel}」</Hint>
              </View>
            ) : null}

            {visibleSessions.length === 0 ? (
              <View style={{ paddingHorizontal: metrics.space.xl, paddingTop: metrics.space.md }}>
                <Hint>{query.trim().length > 0 ? "没有匹配的会话。" : emptySessionCopy(activeHost?.binding.hostName)}</Hint>
              </View>
            ) : grouped ? (
              groups.map((group) =>
                group.sessions.length === 0 ? null : (
                  <View key={group.key}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${group.title}，${String(group.sessions.length)} 个会话，${isGroupCollapsed(group.key, group.sessions.length) ? "已折叠" : "已展开"}`}
                      onPress={() => toggleGroup(group.key, group.sessions.length)}
                      style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, paddingHorizontal: metrics.space.lg, paddingTop: metrics.space.md, paddingBottom: metrics.space.xs }}
                    >
                      <Text style={text(metrics.font.tiny, { color: colors.textTertiary, weight: "600", letterSpacing: 0.6 })}>
                        {isGroupCollapsed(group.key, group.sessions.length) ? "▸" : "▾"} {group.title} · {String(group.sessions.length)}
                      </Text>
                      {group.path === undefined ? null : (
                        <Text style={[text(metrics.font.tiny, { color: colors.textTertiary, mono: true }), { flex: 1 }]} numberOfLines={1}>
                          {shortDir(group.path)}
                        </Text>
                      )}
                    </Pressable>
                    {isGroupCollapsed(group.key, group.sessions.length)
                      ? null
                      : group.sessions.map((session) => (
                          <SessionRow
                            key={session.sessionId}
                            session={session}
                            now={now}
                            active={session.sessionId === activeSessionId}
                            onPress={() => void openSession(session.sessionId, sessionTitle(session))}
                          />
                        ))}
                  </View>
                ),
              )
            ) : (
              visibleSessions.map((session) => (
                <SessionRow
                  key={session.sessionId}
                  session={session}
                  now={now}
                  active={session.sessionId === activeSessionId}
                  onPress={() => void openSession(session.sessionId, sessionTitle(session))}
                />
              ))
            )}

            <View style={{ paddingHorizontal: metrics.space.lg, paddingTop: metrics.space.lg }}>
              <Card style={{ gap: metrics.space.sm }}>
                <Text style={text(metrics.font.tiny, { color: colors.textTertiary, weight: "600", letterSpacing: 0.6 })}>当前电脑</Text>
                <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
                  <DotIcon size={7} color={colors.online} />
                  <Text style={text(metrics.font.body, { weight: "500", color: colors.text })}>
                    {activeHost?.binding.hostName ?? "未知电脑"}
                  </Text>
                  <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>{hostPlatformLabel(activeHost?.binding.platform ?? "")}</Text>
                </View>
                <Text style={text(metrics.font.tiny, { color: colors.textTertiary, mono: true })} numberOfLines={1}>
                  {activeHost === undefined ? "" : displayUrl(activeHost.binding.wsUrl)}
                </Text>
                <View style={{ flexDirection: "row", gap: metrics.space.sm, paddingTop: metrics.space.xs }}>
                  <ActionButton label="刷新" size="sm" onPress={() => void refreshAll()} />
                  <ActionButton label="断开连接" size="sm" variant="danger" onPress={() => void disconnect()} />
                </View>
              </Card>
            </View>
          </>
        ) : null}

        {/* Paired but offline: exactly the reference screenshot's copy */}
        {hosts.length > 0 && !online ? (
          <View style={{ paddingTop: metrics.space.lg }}>
            <View style={{ paddingHorizontal: metrics.space.xl, paddingBottom: metrics.space.lg }}>
              <Hint>连接到你的电脑，以加载最近的对话串。</Hint>
            </View>
            {hosts.map((row) => {
              const isCurrent = row.binding.hostId === currentHostId;
              return (
                <ListRow
                  key={row.binding.hostId}
                  accessibilityLabel={`${row.online ? "在线" : "无法连接"} · ${row.binding.hostName}，点击连接`}
                  onPress={() => {
                    if (!isCurrent) void selectHost(row.binding.hostId);
                    else void connectCurrentHost();
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: metrics.space.md }}>
                    <View style={{ flex: 1, gap: 4 }}>
                      <Text style={text(metrics.font.header, { weight: "500", color: colors.text })} numberOfLines={1}>
                        {row.revoked ? "已吊销 · " : row.online ? "在线 · " : "无法连接 · "}
                        {row.binding.hostName.toUpperCase()}
                      </Text>
                      <Text style={text(metrics.font.small, { color: colors.textTertiary })} numberOfLines={1}>
                        {row.revoked
                          ? (row.revokedReason ?? "需要重新配对")
                          : isCurrent
                            ? phaseLabel(phase)
                            : row.online
                              ? "网关在线，点击连接"
                              : "离线"}
                      </Text>
                    </View>
                    <ActionButton
                      label={row.revoked ? "重新配对" : isCurrent ? "重试" : row.online ? "连接" : "重试"}
                      size="sm"
                      onPress={() => (row.revoked ? startPairingFlow() : isCurrent ? connectCurrentHost() : void selectHost(row.binding.hostId))}
                    />
                  </View>
                </ListRow>
              );
            })}
            <View style={{ paddingHorizontal: metrics.space.lg, paddingTop: metrics.space.lg }}>
              <Card style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md }}>
                <PlusIcon size={16} color={colors.textSecondary} />
                <Text style={text(14, { color: colors.textSecondary })}>电脑不在线？确认 DSH 与 bridge 已启动，且手机与电脑在同一网络。</Text>
              </Card>
            </View>
          </View>
        ) : null}
      </ScrollView>

      <CodexComposer
        value={command}
        onChange={setCommand}
        onSend={() => void runCommand()}
        onPlus={() => setPlusOpen(true)}
        onMic={() => setMicOpen(true)}
        placeholder={composerPlaceholder(phase)}
        sending={sending}
        bottomInset={BOTTOM_INSET}
      />

      {/* Drawer */}
      <Drawer
        visible={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title="Codex 控制台"
        subtitle="DeepSeek Harness 远程控制"
        footer={<Text style={text(metrics.font.micro, { color: colors.textFaint, textAlign: "center" })}>DSH Mobile · v{appVersion ?? "0.2.1"}</Text>}
      >
        <DrawerSectionLabel>已配对电脑</DrawerSectionLabel>
        {hosts.map((row) => {
          const isCurrent = row.binding.hostId === currentHostId;
          return (
            <SheetRow
              key={row.binding.hostId}
              icon={<LaptopIcon size={17} color={colors.textSecondary} />}
              title={row.binding.hostName}
              note={isCurrent && online ? "已连接" : row.revoked ? "授权已吊销" : row.online ? "在线（网关）" : "无法连接"}
              selected={isCurrent}
              onPress={() => {
                setDrawerOpen(false);
                void pickScope({ id: row.binding.hostId, label: row.binding.hostName, scope: "host", selected: true, state: "offline" });
              }}
            />
          );
        })}
        <SheetRow icon={<PlusIcon size={16} color={colors.textSecondary} />} title="扫码配对新电脑" onPress={() => { setDrawerOpen(false); startPairingFlow("scan"); }} />

        <DrawerSectionLabel>控制</DrawerSectionLabel>
        <SheetRow
          icon={<MailIcon size={17} />}
          title="审批与提问中心"
          note={actionable.length > 0 ? `${String(actionable.length)} 个待处理` : undefined}
          onPress={() => { setDrawerOpen(false); navigate({ name: "pending" }); }}
        />
        <SheetRow icon={<GearIcon size={17} />} title="设置" onPress={() => { setDrawerOpen(false); navigate({ name: "settings" }); }} />
        <SheetRow icon={<RefreshIcon size={17} />} title="刷新全部状态" onPress={() => { setDrawerOpen(false); void refreshAll(); }} />
        {online ? (
          <SheetRow icon={<PowerIcon size={17} />} title="断开当前电脑" danger onPress={() => { setDrawerOpen(false); void disconnect(); }} />
        ) : null}
      </Drawer>

      {/* Title switcher */}
      <CodexSheet visible={switcherOpen} onClose={() => setSwitcherOpen(false)} title="选择控制对象" subtitle="切换电脑或查看全部状态" bottomInset={BOTTOM_INSET}>
        <SheetRow
          title="全部电脑"
          note="汇总所有配对电脑的待处理项与会话"
          selected={scope === "all"}
          onPress={() => { setSwitcherOpen(false); setScope("all"); }}
        />
        {hosts.map((row) => (
          <SheetRow
            key={row.binding.hostId}
            icon={<LaptopIcon size={17} color={colors.textSecondary} />}
            title={row.binding.hostName}
            note={row.binding.hostId === currentHostId && online ? "当前已连接" : row.online ? "在线 / 点击连接" : "离线 / 点击连接"}
            selected={scope === row.binding.hostId}
            onPress={() => {
              setSwitcherOpen(false);
              void pickScope({ id: row.binding.hostId, label: row.binding.hostName, scope: "host", selected: true, state: "offline" });
            }}
          />
        ))}
      </CodexSheet>

      {/* Quick actions */}
      <CodexSheet visible={plusOpen} onClose={() => setPlusOpen(false)} title="快速操作" bottomInset={BOTTOM_INSET}>
        <SheetRow icon={<PlusIcon size={16} color={colors.textSecondary} />} title="新建会话" note={`在电脑端创建新的工作会话${grouped ? `（${createTargetLabel}）` : ""}`} onPress={() => { setPlusOpen(false); void createSession(); }} />
        <SheetRow icon={<CameraIcon size={17} />} title="扫码添加电脑" note="扫描桌面端显示的配对二维码" onPress={() => { setPlusOpen(false); startPairingFlow("scan"); }} />
        <SheetRow icon={<KeyboardIcon size={17} />} title="手动输入配对" note="输入配对码与网络参数" onPress={() => { setPlusOpen(false); startPairingFlow("manual"); }} />
        <SheetRow icon={<GearIcon size={17} />} title="电脑设置与管理" note="查看电脑连接信息与诊断" onPress={() => { setPlusOpen(false); navigate({ name: "host_settings" }); }} />
      </CodexSheet>

      {/* Preset commands (mic) */}
      <CodexSheet visible={micOpen} onClose={() => setMicOpen(false)} title="快捷控制" subtitle={online ? "直接对当前会话生效" : "电脑离线时不可用"} bottomInset={BOTTOM_INSET}>
        <SheetRow icon={<StopIcon size={15} />} title="停止当前回合" note="紧急打断 Agent 正在执行的任务" danger onPress={() => { setMicOpen(false); void stopTurn(); }} />
        <SheetRow icon={<PlusIcon size={16} color={colors.textSecondary} />} title="新建会话" onPress={() => { setMicOpen(false); void createSession(); }} />
        <SheetRow icon={<RefreshIcon size={17} />} title="刷新会话与待处理项" onPress={() => { setMicOpen(false); void refreshAll(); }} />
        <SheetRow
          icon={<InfoIcon size={17} />}
          title="查看连接状态"
          note={phaseLabel(phase)}
          onPress={() => {
            setMicOpen(false);
            showToast(`${activeHost?.binding.hostName ?? "未选择电脑"} · ${phaseLabel(phase)}`, "info");
          }}
        />
      </CodexSheet>

      {/* Workspace filter (protocol §5.8.3): multi-select, empty = everything */}
      <CodexSheet
        visible={filterOpen}
        onClose={() => setFilterOpen(false)}
        title="按工作区筛选"
        subtitle={filterActive ? `已选 ${String(workspaceFilter.length)} 项` : "未筛选：显示全部会话"}
        bottomInset={BOTTOM_INSET}
      >
        <SheetRow
          icon={<RefreshIcon size={16} />}
          title="显示全部"
          note="清除筛选"
          selected={!filterActive}
          onPress={() => {
            setWorkspaceFilter(undefined);
            setFilterOpen(false);
          }}
        />
        {filterOptions.map((option) => (
          <SheetRow
            key={option.key}
            title={option.title}
            note={`${String(option.sessionCount)} 个会话`}
            selected={workspaceFilter.includes(option.key)}
            onPress={() => toggleFilterKey(option.key)}
            trailing={
              workspaceFilter.includes(option.key) ? (
                <Text style={text(metrics.font.tiny, { color: colors.text, weight: "600" })}>✓</Text>
              ) : undefined
            }
          />
        ))}
      </CodexSheet>

      {/* New-session target (protocol §5.9.2): choosing here only changes where
          the NEXT session lands; it never moves existing sessions (§L1). */}
      <CodexSheet
        visible={workspacePickerOpen}
        onClose={() => setWorkspacePickerOpen(false)}
        title="新建到哪个工作区"
        subtitle="仅对接下来新建的会话生效；已有会话的归属无法更改"
        bottomInset={BOTTOM_INSET}
      >
        {workspaces?.items.map((workspace) => {
          const isDefault = workspaces.defaultWorkspaceId === workspace.workspaceId;
          const selected = createWorkspaceId === undefined ? isDefault : createWorkspaceId === workspace.workspaceId;
          return (
            <SheetRow
              key={workspace.workspaceId}
              title={workspace.title}
              note={`${shortDir(workspace.path)} · ${String(workspace.sessionCount)} 个会话${isDefault ? " · 电脑默认" : ""}`}
              selected={selected}
              onPress={() => {
                // Picking the host default clears the override instead of
                // pinning today's id, so a later host-side default change wins.
                setCreateWorkspace(isDefault ? undefined : workspace.workspaceId);
                setWorkspacePickerOpen(false);
                void createSession();
              }}
            />
          );
        })}
        <SheetRow
          title="未分组"
          note="不归入任何工作区"
          selected={createWorkspaceId === UNGROUPED_KEY}
          onPress={() => {
            setCreateWorkspace(UNGROUPED_KEY);
            setWorkspacePickerOpen(false);
            void createSession({ allowUngrouped: true });
          }}
        />
        {createTarget === undefined && createWorkspaceId !== UNGROUPED_KEY ? null : (
          <View style={{ paddingHorizontal: metrics.space.xl, paddingTop: metrics.space.md }}>
            <Hint>当前目标：{createTargetLabel}</Hint>
          </View>
        )}
      </CodexSheet>

      <ToastHost />
    </View>
  );
}

function SessionRow({
  session,
  now,
  active,
  onPress,
}: {
  session: SessionSummary;
  now: number;
  active: boolean;
  onPress: () => void;
}) {
  const colors = useCodexColors();
  const meta: string[] = [formatRelativeTime(now, session.updatedAt)];
  if (session.cwd !== undefined && session.cwd.length > 0) meta.push(shortDir(session.cwd));
  return (
    <ListRow accessibilityLabel={`打开会话 ${sessionTitle(session)}`} onPress={onPress}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md }}>
        <View style={{ flex: 1, gap: 5 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
            <Text style={text(metrics.font.header, { weight: "500", color: colors.text })} numberOfLines={1}>
              {sessionTitle(session)}
            </Text>
            {session.running === true ? <Badge label="运行中" tone="running" /> : null}
            {active ? <Badge label="当前" tone="idle" /> : null}
          </View>
          <Text style={text(metrics.font.small, { color: colors.textTertiary })} numberOfLines={1}>
            {meta.join(" · ")}
          </Text>
        </View>
        <ChevronRightIcon size={13} />
      </View>
    </ListRow>
  );
}