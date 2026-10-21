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
import { useEffect, useMemo, useState } from "react";
import { Keyboard, Pressable, RefreshControl, ScrollView, StatusBar, Text, View } from "react-native";

import type { SessionSummary } from "@dsh-mobile/protocol";

import { useAppStore, useAppStoreApi } from "../store/AppStoreProvider.tsx";
import {
  formatRelativeTime,
  isPendingRespondable,
  phaseLabel,
  sessionTitle,
  sortPendingCards,
} from "../store/logic.ts";
import { useNow } from "../ui/hooks/useNow.ts";
import { avatarStateFor } from "../ui/brand/avatar-state.ts";
import { BrandLockup } from "../ui/brand/BrandLockup.tsx";
import { PendingCardView } from "../ui/components/PendingCardView.tsx";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { CodexAppBar, CodexChipRail, CodexSearchBar, type DeviceChip } from "../ui/codex/AppBar.tsx";
import { AttachmentDock, AttachmentTray } from "../ui/codex/AttachmentDock.tsx";
import { sendNewThreadCommand } from "../ui/codex/control-actions.ts";
import { DshSessionConfig, DshWorkspaceBar } from "../ui/codex/DshControlPanel.tsx";
import { CodexComposer } from "../ui/codex/Composer.tsx";
import { useAttachmentDraft } from "../ui/codex/useAttachmentDraft.ts";
import {
  ChevronRightIcon,
  DotIcon,
  GearIcon,
  InfoIcon,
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
  filterSessionsByWorkspace,
  groupSessionsByWorkspace,
  groupStartsCollapsed,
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
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [micOpen, setMicOpen] = useState(false);
  const [command, setCommand] = useState("");
  const [composerHeight, setComposerHeight] = useState(COMPOSER_CLEARANCE);

  const attachmentCapability = useAppStore((state) => state.attachmentCapability);
  const attachmentLimits = useAppStore((state) => state.attachmentLimits);
  const attachmentUploads = useAppStore((state) => state.attachmentUploads);
  const draft = useAttachmentDraft({
    capability: attachmentCapability,
    limits: attachmentLimits,
    maxCount: attachmentLimits.maxCount,
    uploads: attachmentUploads,
    onError: (message) => showToast(message, "warn"),
  });
  // Staged attachment ids are host-scoped (protocol §5.10): switching computers
  // must never carry a draft (and its uploadId) to the new host.
  useEffect(() => {
    draft.clear();
    draft.close();
  }, [currentHostId]);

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
          online: row.online,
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
  const grouped = workspaces !== null && workspaces.items.length > 0;

  function isGroupCollapsed(key: string, memberCount: number): boolean {
    const explicit = collapsedGroups[key];
    if (explicit !== undefined) return explicit;
    return groupStartsCollapsed({ key, title: "", sessions: new Array(memberCount) }, 30);
  }

  function toggleGroup(key: string, memberCount: number): void {
    const current = isGroupCollapsed(key, memberCount);
    setCollapsedGroups((previous) => ({ ...previous, [key]: !current }));
  }

  async function refreshAll(): Promise<void> {
    await Promise.all([refreshHosts(), refreshSessions(), refreshPending()]);
  }

  async function pickScope(next: DeviceChip): Promise<void> {
    setScope(next.scope === "all" ? "all" : next.id);
    if (next.scope === "host") {
      setCommand("");
      if (next.id !== currentHostId) await selectHost(next.id);
      else if (!online) await connectCurrentHost();
    }
  }

  async function runCommand(): Promise<void> {
    const result = await sendNewThreadCommand(command, {
      getState: () => {
        const state = store.getState();
        return { ...state, routeName: state.routes.at(-1)?.name ?? "hosts" };
      },
      createSession,
      sendChatMessage,
    }, draft.effectiveAttachments);
    if (result === "sent") {
      setCommand("");
      draft.clear();
      draft.close();
      showToast("指令已投递到电脑", "success");
    } else if (result === "offline") {
      showToast("电脑未连接，无法发送指令", "warn");
    } else if (result === "open_failed") {
      showToast("新建或打开会话失败，指令未发送", "error");
    } else if (result === "send_failed") {
      // Keep text and drafts on purpose; the user can retry from the session.
      showToast("指令发送失败，请在会话中重试", "error");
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

  /**
   * Live avatar state for the app bar.
   *
   * The home surface has no single active chat, so it summarises the whole
   * phone: offline wins, then anything waiting on the user, then whether any
   * session is still running. It never claims "working" from a stale fetch —
   * `session.running` is a host projection, not an inference from this screen.
   */
  const appBarAvatar = useMemo(() => {
    const kinds = actionable
      .map((card) =>
        card.kind === "approval" ? ("approval" as const) : card.kind === "question" ? ("question" as const) : null,
      )
      .filter((kind): kind is "approval" | "question" => kind !== null);
    return avatarStateFor({
      online: phase.kind === "ready",
      pendingKinds: kinds,
      streaming: sessions.some((session) => session.running === true),
    });
  }, [actionable, phase.kind, sessions]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: TOP_INSET }}>
      <CodexAppBar
        title="DSH"
        avatar={appBarAvatar}
        onMenu={() => setDrawerOpen(true)}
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
      <DshWorkspaceBar />

      <ScrollView
        style={{ flex: 1 }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: composerHeight, paddingTop: metrics.space.md }}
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
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`当前电脑 ${activeHost?.binding.hostName ?? "未知电脑"}，点击管理`}
              onPress={() => navigate({ name: "host_settings" })}
              style={{ paddingHorizontal: metrics.space.xl, paddingVertical: metrics.space.md, flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}
            >
              <DotIcon size={7} color={colors.online} />
              <Text numberOfLines={1} style={text(metrics.font.small, { color: colors.textSecondary, flex: 1 })}>
                {activeHost?.binding.hostName ?? "当前电脑"} · 已连接
              </Text>
              <ChevronRightIcon size={13} color={colors.textTertiary} />
            </Pressable>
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
                  <ActionButton
                    label={creatingSession ? "创建中…" : "+ 新建"}
                    size="sm"
                    onPress={() => void createSession()}
                    disabled={creatingSession}
                  />
                </View>
              }
            />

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

          </>
        ) : null}

        {/* Paired but offline: exactly the reference screenshot's copy */}
        {hosts.length > 0 && !online ? (
          <View style={{ paddingTop: metrics.space.lg }}>
            <View style={{ paddingHorizontal: metrics.space.xl, paddingBottom: metrics.space.lg }}>
              <Hint>连接到你的电脑，以加载最近的对话串。</Hint>
            </View>
            {hosts.filter((row) => scope === "all" || row.binding.hostId === scope).map((row) => {
              const isCurrent = row.binding.hostId === currentHostId;
              return (
                <ListRow
                  key={row.binding.hostId}
                  accessibilityLabel={`${row.online ? "在线" : "无法连接"} · ${row.binding.hostName}，点击连接`}
                  onPress={() => {
                    if (row.revoked) startPairingFlow();
                    else if (!isCurrent) void selectHost(row.binding.hostId);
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
                <Text style={text(14, { color: colors.textSecondary, flex: 1, lineHeight: 22 })}>电脑不在线？确认 DSH 与 bridge 已启动，且手机与电脑在同一网络。</Text>
              </Card>
            </View>
          </View>
        ) : null}
      </ScrollView>

      <CodexComposer
        value={command}
        onChange={setCommand}
        onSend={() => void runCommand()}
        onPlus={() => {
          // Offline and "host lacks attachment support" are different answers.
          if (!online) {
            showToast("电脑未连接，无法添加附件", "warn");
            return;
          }
          draft.toggle();
          if (!draft.open) Keyboard.dismiss();
        }}
        onMic={() => setMicOpen(true)}
        placeholder={composerPlaceholder(phase)}
        accessory={draft.open ? undefined : <DshSessionConfig mode="new" />}
        plusExpanded={draft.open}
        attachmentPanel={<AttachmentDock busy={draft.busy} onPick={(source) => void draft.pick(source)} />}
        attachmentTray={
          <AttachmentTray
            attachments={draft.attachments}
            uploads={attachmentUploads}
            maxCount={attachmentLimits.maxCount}
            onRemove={draft.remove}
          />
        }
        hasAttachments={draft.attachments.length > 0}
        canSend={command.trim().length > 0 || draft.attachments.length > 0}
        attachmentsBusy={draft.busy}
        onHeightChange={setComposerHeight}
        sending={sending || creatingSession}
        disabled={!online || creatingSession || sending}
        bottomInset={BOTTOM_INSET}
      />

      {/* Drawer */}
      <Drawer
        visible={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        brand={<BrandLockup size={17} />}
        title="DSH 控制台"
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
    <ListRow accessibilityLabel={`打开会话 ${sessionTitle(session)}`} onPress={onPress} style={active ? { backgroundColor: colors.bgRow } : undefined}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md }}>
        <View style={{ flex: 1, gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: metrics.space.sm }}>
            <Text style={text(metrics.font.title, { weight: "600", color: colors.text, flexShrink: 1 })} numberOfLines={2}>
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