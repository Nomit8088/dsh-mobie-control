import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState, Linking, Pressable, Switch, Text, TextInput, View } from "react-native";
import {
  BotError,
  isBotGoogleAuthorizationUrl,
  type BotConnectorAccessRow,
  type BotConnectorMemberRow,
  type BotConnectorPolicy,
  type BotConnectorTarget,
  type BotContextV1,
  type BotGoogleService,
} from "@dsh-mobile/protocol";
import {
  applyConfirmedPreview,
  buildCalendarPolicy,
  calendarModeOf,
  clearPendingConnectorOpsForOtherAccounts,
  ConnectorOpStorageError,
  deletePendingConnectorOp,
  formatPolicySummary,
  isTerminalConnectorOpState,
  listAllAccessRows,
  listAllMemberRows,
  loadPendingConnectorOp,
  type CalendarPermissionMode,
  type PendingConnectorSettingOp,
} from "../store/bot-connector-access.ts";
import type { BotStore } from "../store/bot-store.ts";
import { ConnectorIcon, type ConnectorIconKind } from "../ui/codex/ConnectorIcon.tsx";
import { ActionButton, Hint, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { usePlatformAction } from "../ui/codex/usePlatformAction.ts";
import type { ConnectionBotTarget } from "./bot-connector-types.ts";
import {
  ConnectorPreviewCard,
  PendingOpRecoveryCard,
  type ConnectorPreviewBundle,
} from "./ConnectorAccessPanel.tsx";
import {
  ConnectorCardRow,
  ConnectorDetailHero,
  ConnectorHeaderPill,
  ConnectorInfoCard,
  ConnectorPage,
  ConnectorStatusBadge,
  useConnectorTarget,
} from "./connector-ui.tsx";

const GOOGLE_TARGET: BotConnectorTarget = { app: "google", instance: "default" };

const SERVICE_META = {
  calendar: {
    name: "Google Calendar",
    icon: "google-calendar" as ConnectorIconKind,
    description: "仅主日历 · 默认只读，修改与删除分别控制",
  },
  gmail: {
    name: "Gmail",
    icon: "gmail" as ConnectorIconKind,
    description: "读取、撰写草稿与发信独立授权",
  },
  drive: {
    name: "Google Drive",
    icon: "google-drive" as ConnectorIconKind,
    description: "按选择的文件或目录范围查看与创建",
  },
} satisfies Record<BotGoogleService, { name: string; icon: ConnectorIconKind; description: string }>;

const DISPLAY_ORDER: readonly BotGoogleService[] = ["calendar", "gmail", "drive"];

const unavailable = "当前服务节点尚未启用新版应用权限或未配置 Google OAuth 凭据，请联系节点管理员。";

type ActiveAuth = {
  readonly attemptId: string;
  readonly operationId: string;
  readonly scope: string;
};

type PreviewState = ConnectorPreviewBundle;

type AccessSnapshot =
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly rows: readonly BotConnectorAccessRow[]; readonly members: readonly BotConnectorMemberRow[] }
  | { readonly state: "error"; readonly message: string };

function googleError(error: unknown, fallback: string) {
  if (error instanceof ConnectorOpStorageError) return error.message;
  if (error instanceof BotError) {
    if (error.code === "protocol/unknown-method" || error.code === "capability/unavailable") return unavailable;
    if (error.code === "connector/conflict" || error.code === "google/connection-conflict") return "权限设置已更新，请刷新后重试。";
    if (error.code === "permission/denied") return "当前账号或此 Bot 无权执行此操作。";
    if (error.code === "transport/rate-limited") return "此节点目前无法发起新的授权，请稍后重试。";
    if (error.code === "auth/expired") return "本次预览或授权已过期，请重新确认。";
  }
  return fallback;
}

function defaultPolicyFor(service: BotGoogleService): BotConnectorPolicy {
  if (service === "calendar") {
    return { service: "calendar", actions: [], resource: { kind: "primary" }, groupRead: false, scheduleRead: false };
  }
  return { service, actions: [], resource: { kind: "account" }, groupRead: false, scheduleRead: false };
}

function heroMeta(focusService?: BotGoogleService): { title: string; icon: ConnectorIconKind; subtitle: string } {
  if (!focusService) {
    return {
      title: "Google",
      icon: "google",
      subtitle: "按服务选择访问范围，同一账号同节点的现有及新建 Bot 默认共享",
    };
  }
  const item = SERVICE_META[focusService];
  return {
    title: item.name,
    icon: item.icon,
    subtitle: item.description,
  };
}

export function BotGoogleConnectionScreen({ store, target, botName, focusService, isCurrent, onClose }: {
  store: BotStore | null;
  target: ConnectionBotTarget;
  botName?: string;
  focusService?: BotGoogleService;
  isCurrent: () => boolean;
  onClose: () => void;
}) {
  const { context, scope } = useConnectorTarget(store, target);
  const [auth, setAuth] = useState<ActiveAuth | null>(null);
  useEffect(() => {
    if (scope && auth && auth.scope !== scope) setAuth(null);
  }, [auth, scope]);

  const hero = heroMeta(focusService);

  if (store && context && scope && isCurrent() && store.isCurrentGoogleConnection(context) && store.isCurrentConnectorAccess(context)) {
    return (
      <GoogleAccessPage
        key={context.leaseId}
        store={store}
        context={context}
        botId={target.botId}
        botName={botName ?? target.displayName}
        initialService={focusService ?? "calendar"}
        hero={hero}
        isCurrent={isCurrent}
        auth={auth?.scope === scope ? auth : null}
        setAuth={value => setAuth(value && { ...value, scope })}
        onClose={onClose}
      />
    );
  }

  return (
    <ConnectorPage title={hero.title} onBack={onClose}>
      <ConnectorDetailHero
        icon={hero.icon}
        title={hero.title}
        subtitle={hero.subtitle}
        statusLabel={context ? "节点未配置" : "服务未连接"}
        statusTone="muted"
        muted={!!context}
      />
      <ConnectorInfoCard>
        <View style={{ padding: metrics.space.lg, gap: metrics.space.sm }}>
          <Hint accessibilityLiveRegion="polite">
            {context ? unavailable : "正在连接账号服务，请稍候或返回重试管理 Google 权限。"}
          </Hint>
        </View>
      </ConnectorInfoCard>
    </ConnectorPage>
  );
}

function GoogleAccessPage({ store, context, botId, botName, initialService, hero, isCurrent, auth, setAuth, onClose }: {
  store: BotStore;
  context: BotContextV1;
  botId: string;
  botName: string;
  initialService: BotGoogleService;
  hero: { title: string; icon: ConnectorIconKind; subtitle: string };
  isCurrent: () => boolean;
  auth: ActiveAuth | null;
  setAuth: (value: Omit<ActiveAuth, "scope"> | null) => void;
  onClose: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { busy, notice, run } = usePlatformAction(context);
  const [snapshot, setSnapshot] = useState<AccessSnapshot>({ state: "loading" });
  const [selectedService, setSelectedService] = useState<BotGoogleService>(initialService);
  const [editingService, setEditingService] = useState<BotGoogleService | null>(null);
  const [draftPolicy, setDraftPolicy] = useState<BotConnectorPolicy | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [pendingOp, setPendingOp] = useState<PendingConnectorSettingOp | null>(null);
  const [showUpstreamDetail, setShowUpstreamDetail] = useState(false);
  const [foregroundPass, setForegroundPass] = useState(0);
  const handledPass = useRef(-1);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    const storage = store.getConnectorOpStorage?.();
    clearPendingConnectorOpsForOtherAccounts(context.accountId);
    void loadPendingConnectorOp(storage, context.accountId, context.nodeId, GOOGLE_TARGET).then(found => {
      if (mounted.current) setPendingOp(found);
    });
    return () => { mounted.current = false; };
  }, [context.accountId, context.nodeId, store]);

  const current = useCallback((signal: AbortSignal) => mounted.current && !signal.aborted
    && isCurrent() && store.isCurrentGoogleConnection(context) && store.isCurrentConnectorAccess(context), [context, isCurrent, store]);

  const loadSnapshot = useCallback(async (signal: AbortSignal, memberService: BotGoogleService = selectedService) => {
    setSnapshot(prev => prev.state === "error" ? { state: "loading" } : prev);
    try {
      const [rows, members] = await Promise.all([
        listAllAccessRows(store, context, { view: "apps" }, signal),
        listAllMemberRows(store, context, GOOGLE_TARGET, memberService, signal).catch(() => []),
      ]);
      if (!current(signal)) return;
      const googleRows = rows.filter(r => r.target.app === "google");
      setSnapshot({ state: "ready", rows: googleRows, members });
    } catch (error) {
      if (current(signal)) {
        setSnapshot({ state: "error", message: googleError(error, "无法读取 Google 权限，请刷新核实。") });
      }
    }
  }, [context, current, selectedService, store]);

  const settleAuth = useCallback((action: "status" | "cancel") => {
    const storage = store.getConnectorOpStorage?.();
    run(async signal => {
      try {
        const persisted = pendingOp ?? await loadPendingConnectorOp(storage, context.accountId, context.nodeId, GOOGLE_TARGET);
        const pendingOpId = auth?.operationId ?? persisted?.operationId;
        if (!auth && !pendingOpId) return;
        if (auth) {
          const gRes = await store.googleConnection(context, { action, attemptId: auth.attemptId }, signal);
          if (!current(signal)) return;
          if (gRes.action === "status" && gRes.state === "pending") {
            return "Google 尚未完成授权。请在浏览器完成后返回检查。";
          }
        }
        if (pendingOpId) {
          const opRes = await store.connectorAccess(context, {
            schemaVersion: 1,
            action: action === "cancel" ? "cancel" : "status",
            operationId: pendingOpId,
          }, signal);
          if (!current(signal)) return;
          if (opRes.action === "status" && (opRes.state === "needs_auth" || opRes.state === "pending" || opRes.state === "unknown")) {
            return "授权处理中或结果待核实，原操作号已保留，请稍候刷新核对。";
          }
          if ((opRes.action === "status" || opRes.action === "cancel") && isTerminalConnectorOpState(opRes.state)) {
            await deletePendingConnectorOp(storage, context.accountId, context.nodeId, GOOGLE_TARGET, pendingOpId);
            if (!current(signal)) return;
            setPendingOp(null);
            setAuth(null);
            await loadSnapshot(signal);
            if (opRes.state === "applied") return "权限已更新，同一账号下未单独关闭的 Bot 均已跟随。";
            if (opRes.state === "cancelled") return "已取消本次 Google 授权，原设置未改变。";
            if (opRes.state === "expired") return "本次授权已过期，原设置未改变。";
            return "Google 授权未完成，原设置未改变。";
          }
        }
        setAuth(null);
        await loadSnapshot(signal);
      } catch (error) {
        if (current(signal)) return googleError(error, "无法检查 Google 授权状态，原操作号已保留，请稍后重试。");
      }
    });
  }, [auth, context, current, loadSnapshot, pendingOp, run, setAuth, store]);

  const refresh = useCallback(() => {
    setPreview(null);
    if (auth || pendingOp) {
      settleAuth("status");
    } else {
      run(async signal => { await loadSnapshot(signal); });
    }
  }, [auth, loadSnapshot, pendingOp, run, settleAuth]);

  useEffect(() => {
    const unsub = store.subscribeConnectorChanged(frame => {
      if (frame.target.app === "google") {
        setPreview(null);
        run(async signal => { await loadSnapshot(signal); });
      }
    });
    return unsub;
  }, [loadSnapshot, run, store]);

  useEffect(() => {
    let previous = AppState.currentState;
    const sub = AppState.addEventListener("change", next => {
      if (next === "active" && previous !== "active") setForegroundPass(p => p + 1);
      previous = next;
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!busy && handledPass.current !== foregroundPass) {
      handledPass.current = foregroundPass;
      refresh();
    }
  }, [busy, foregroundPass, refresh]);

  const rowsByService = useMemo(() => {
    const map = new Map<BotGoogleService, BotConnectorAccessRow>();
    if (snapshot.state === "ready") {
      for (const row of snapshot.rows) map.set(row.service as BotGoogleService, row);
    }
    return map;
  }, [snapshot]);

  const activeRow = rowsByService.get(selectedService);
  const slotRevision = activeRow?.revision ?? (snapshot.state === "ready" ? (snapshot.rows[0]?.revision ?? 1) : 1);
  const connectionState = activeRow?.connection ?? "disconnected";
  const accountLabel = activeRow?.accountLabel;
  const upstream = activeRow?.upstream ?? { state: "unknown" as const, labels: [] };

  function openServiceEditor(service: BotGoogleService) {
    setSelectedService(service);
    const existing = rowsByService.get(service)?.policy ?? defaultPolicyFor(service);
    setDraftPolicy(existing);
    setEditingService(service);
    setPreview(null);
  }

  function requestPreview(
    change: Parameters<BotStore["connectorAccess"]>[1] extends infer R ? R extends { action: "preview"; change: infer C } ? C : never : never,
    label: string,
    dangerous?: boolean,
  ) {
    run(async signal => {
      try {
        const res = await store.connectorAccess(context, {
          schemaVersion: 1,
          action: "preview",
          target: GOOGLE_TARGET,
          expectedRevision: slotRevision,
          change,
        }, signal);
        if (!current(signal) || res.action !== "preview") return;
        setPreview({ response: res, label, dangerous });
      } catch (error) {
        if (current(signal)) return googleError(error, "无法生成权限变更预览，请刷新重试。");
      }
    });
  }

  function commitPreview() {
    if (!preview) return;
    const targetPreview = preview;
    const storage = store.getConnectorOpStorage?.();
    run(async signal => {
      try {
        const { operationId, applied } = await applyConfirmedPreview(store, context, {
          target: GOOGLE_TARGET,
          preview: targetPreview.response,
          label: targetPreview.label,
        }, signal);
        if (!current(signal)) return;
        setPreview(null);
        setEditingService(null);
        setDraftPolicy(null);
        if (applied.state === "applied") {
          setPendingOp(null);
          await loadSnapshot(signal);
          return "权限设置已生效。";
        }
        if (applied.state === "needs_auth") {
          const saved = await loadPendingConnectorOp(storage, context.accountId, context.nodeId, GOOGLE_TARGET);
          if (current(signal)) setPendingOp(saved);
          const started = await store.googleConnection(context, {
            action: "start",
            changeOperationId: operationId,
          }, signal);
          if (!current(signal) || started.action !== "start") return;
          if (!isBotGoogleAuthorizationUrl(started.authorizationUrl)) {
            return "节点返回的 Google 授权链接无效。";
          }
          setAuth({ attemptId: started.attemptId, operationId });
          if (AppState.currentState !== "active") return "请取消本次授权，然后在 Cetus 前台重试。";
          try {
            await Linking.openURL(started.authorizationUrl);
          } catch {
            if (current(signal)) return "无法打开系统浏览器，请取消本次授权后重试。";
          }
          return "请在浏览器中仅确认所选服务，完成后返回检查。";
        }
        if (isTerminalConnectorOpState(applied.state)) {
          setPendingOp(null);
        }
        await loadSnapshot(signal);
        return "权限变更未生效，请刷新核对当前状态。";
      } catch (error) {
        const saved = await loadPendingConnectorOp(storage, context.accountId, context.nodeId, GOOGLE_TARGET);
        if (current(signal)) {
          setPreview(null);
          setPendingOp(saved);
          return saved
            ? "网络或连接异常，原操作号已保留。请点击「核实原操作结果」确认是否已生效。"
            : googleError(error, "无法应用权限变更，请刷新核对。");
        }
      }
    });
  }

  function quickConnectCalendar() {
    const policy = buildCalendarPolicy({ mode: "read", allowDelete: false, groupRead: false, scheduleRead: false });
    setSelectedService("calendar");
    requestPreview({ kind: "service", policy }, "连接 Google 主日历（仅查看）");
  }

  function toggleBotException(member: BotConnectorMemberRow, service: string) {
    const svcBlocked = member.blocked && (member.blockedBy === "service" || member.blockedBy === "both");
    const nextBlocked = !svcBlocked;
    requestPreview(
      { kind: "exception", service, botId: member.botId, blocked: nextBlocked },
      nextBlocked ? `仅关闭「${member.displayName}」的访问` : `恢复「${member.displayName}」跟随账号`,
      nextBlocked,
    );
  }

  function requestDisconnect() {
    requestPreview({ kind: "disconnect" }, "断开 Google 账号", true);
  }

  const heroStatus = snapshot.state === "loading"
    ? { label: "同步中…", tone: "muted" as const }
    : snapshot.state === "error"
      ? { label: "待核实", tone: "warn" as const }
      : connectionState === "connected"
        ? { label: "已连接", tone: "connected" as const }
        : connectionState === "reauthorize"
          ? { label: "需重新授权", tone: "warn" as const }
          : { label: "未连接", tone: "idle" as const };

  return (
    <ConnectorPage
      title={editingService ? `${SERVICE_META[editingService].name} 权限` : preview ? "确认权限变更" : hero.title}
      onBack={() => {
        if (preview) { setPreview(null); return; }
        if (editingService) { setEditingService(null); setDraftPolicy(null); return; }
        onClose();
      }}
      refreshing={busy}
      onRefresh={refresh}
      trailing={<ConnectorHeaderPill label={snapshot.state === "error" ? "重试" : "刷新"} disabled={busy} onPress={refresh} />}
    >
      <ConnectorDetailHero
        icon={editingService ? SERVICE_META[editingService].icon : hero.icon}
        title={editingService ? SERVICE_META[editingService].name : hero.title}
        subtitle={accountLabel ? `${accountLabel} · 当前 Bot「${botName}」 · 同账号同节点` : hero.subtitle}
        statusLabel={heroStatus.label}
        statusTone={heroStatus.tone}
      />

      {notice ? <Hint accessibilityLiveRegion="polite">{notice}</Hint> : null}

      {auth ? (
        <ConnectorInfoCard title="等待第三方授权">
          <ConnectorCardRow label="正在等待 Google 授权" subtitle="只申请你本次选择的最小范围，完成后返回检查。" />
          <ConnectorCardRow label="检查授权结果" divider disabled={busy} onPress={() => settleAuth("status")} />
          <ConnectorCardRow label="取消本次授权" divider disabled={busy} onPress={() => settleAuth("cancel")} />
        </ConnectorInfoCard>
      ) : null}

      {!auth && pendingOp ? (
        <PendingOpRecoveryCard
          pendingOp={pendingOp}
          busy={busy}
          onCheckStatus={() => settleAuth("status")}
          onCancelOp={() => settleAuth("cancel")}
        />
      ) : null}

      {snapshot.state === "loading" && !auth ? <Hint accessibilityLiveRegion="polite">正在核对当前应用权限…</Hint> : null}
      {snapshot.state === "error" ? <Hint accessibilityLiveRegion="polite">{snapshot.message}</Hint> : null}

      {/* Preview confirmation card */}
      {preview ? (
        <ConnectorPreviewCard
          preview={preview}
          busy={busy}
          confirmLabel={preview.response.requiresAuth ? "继续前往 Google 授权" : preview.dangerous ? "确认执行" : "确认变更"}
          onConfirm={commitPreview}
          onCancel={() => setPreview(null)}
        />
      ) : null}

      {/* Service policy editor (Calendar / Gmail / Drive) */}
      {!preview && editingService && draftPolicy ? (
        <ServicePolicyEditor
          service={editingService}
          policy={draftPolicy}
          currentPolicy={rowsByService.get(editingService)?.policy ?? defaultPolicyFor(editingService)}
          busy={busy}
          colors={colors}
          fonts={fonts}
          onChange={setDraftPolicy}
          onPreview={() => requestPreview({ kind: "service", policy: draftPolicy }, `更新 ${SERVICE_META[editingService].name} 权限`, draftPolicy.actions.length === 0)}
          onCancel={() => { setEditingService(null); setDraftPolicy(null); }}
        />
      ) : null}

      {/* Main overview */}
      {!preview && !editingService && snapshot.state === "ready" ? (
        <>
          <ConnectorInfoCard
            title="服务权限（同一账号下所有未关闭的 Bot 默认共享）"
            hint="首次连接主日历默认仅开放查看，不同时请求 Gmail、Google Drive 或日历写入。"
          >
            {DISPLAY_ORDER.map((svc, idx) => {
              const meta = SERVICE_META[svc];
              const row = rowsByService.get(svc);
              const policy = row?.policy ?? defaultPolicyFor(svc);
              const enabled = row?.connection === "connected" && policy.actions.length > 0;
              return (
                <ConnectorCardRow
                  key={svc}
                  divider={idx > 0}
                  leading={<ConnectorIcon kind={meta.icon} size={34} muted={!enabled} />}
                  label={meta.name}
                  subtitle={enabled
                    ? `${svc === "calendar" ? "仅主日历 · " : ""}${row!.following} 只跟随${row!.excluded ? `，${row!.excluded} 只单独关闭` : ""}`
                    : meta.description}
                  value={<ConnectorStatusBadge label={formatPolicySummary(policy)} tone={enabled ? "connected" : "idle"} />}
                  onPress={() => openServiceEditor(svc)}
                />
              );
            })}
          </ConnectorInfoCard>

          {/* Two-way Bot member lookup & single-Bot exceptions (whole-app `*` AND single-service) */}
          <ConnectorInfoCard
            title={`${SERVICE_META[selectedService].name} · 获权 Bot 与单独关闭`}
            hint="支持关闭整项 Google 或仅关闭当前服务。单独关闭后，后续扩权、重连或重启均不会自动恢复。"
          >
            {snapshot.members.length === 0 ? (
              <ConnectorCardRow label="暂无可管理 Bot" subtitle="新建 Bot 将自动跟随已开放服务。" />
            ) : snapshot.members.map((member, idx) => {
              const appBlocked = member.blocked && (member.blockedBy === "app" || member.blockedBy === "both");
              const svcBlocked = member.blocked && (member.blockedBy === "service" || member.blockedBy === "both");
              const statusText = appBlocked && svcBlocked
                ? `已整应用关闭，且保留 ${SERVICE_META[selectedService].name} 单独关闭`
                : appBlocked
                  ? "已整应用单独关闭（Google 全部服务）"
                  : svcBlocked
                    ? `已单独关闭 ${SERVICE_META[selectedService].name}`
                    : member.effectiveActions.length > 0 ? "跟随账号权限" : "未开放";
              return (
                <View
                  key={member.botId}
                  style={{
                    padding: metrics.space.lg,
                    gap: metrics.space.sm,
                    borderTopWidth: idx > 0 ? 1 : 0,
                    borderTopColor: colors.border,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: metrics.space.sm }}>
                    <View style={{ flex: 1 }}>
                      <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>
                        {member.displayName}{member.botId === botId ? "（当前）" : ""}
                      </Text>
                      <Text style={text(fonts.small, { color: colors.textSecondary })}>
                        {statusText}
                      </Text>
                    </View>
                    <ConnectorStatusBadge
                      label={member.blocked ? "已单独关闭" : member.effectiveActions.length > 0 ? "可用" : "未开放"}
                      tone={member.blocked ? "warn" : member.effectiveActions.length > 0 ? "connected" : "idle"}
                    />
                  </View>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${member.displayName} ${appBlocked ? "恢复整应用" : "整应用关闭"}`}
                      disabled={busy || !!pendingOp}
                      onPress={() => requestPreview(
                        { kind: "exception", service: "*", botId: member.botId, blocked: !appBlocked },
                        appBlocked ? `恢复「${member.displayName}」访问 Google 整应用` : `整应用关闭「${member.displayName}」的 Google 访问`,
                        !appBlocked,
                      )}
                      style={{
                        paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.xs,
                        borderRadius: 999, borderWidth: 1, borderColor: colors.border,
                      }}
                    >
                      <Text style={text(fonts.small, { color: appBlocked ? colors.text : colors.danger })}>
                        {appBlocked ? "恢复整应用" : "整应用关闭"}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${member.displayName} ${svcBlocked ? `恢复 ${SERVICE_META[selectedService].name}` : `仅关闭 ${SERVICE_META[selectedService].name}`}`}
                      disabled={busy || !!pendingOp}
                      onPress={() => toggleBotException(member, selectedService)}
                      style={{
                        paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.xs,
                        borderRadius: 999, borderWidth: 1, borderColor: colors.border,
                      }}
                    >
                      <Text style={text(fonts.small, { color: svcBlocked ? colors.text : colors.textSecondary })}>
                        {svcBlocked ? `恢复 ${SERVICE_META[selectedService].name}` : `仅关闭 ${SERVICE_META[selectedService].name}`}
                      </Text>
                    </Pressable>
                  </View>
                </View>
              );
            })}
          </ConnectorInfoCard>

          {/* Upstream vs local scope disclosure */}
          <ConnectorInfoCard title="第三方实际授权范围">
            <ConnectorCardRow
              label={showUpstreamDetail ? "收起 Google 授予的权限范围" : "查看 Google 授予了哪些权限？"}
              subtitle={upstream.state === "verified"
                ? `已核实 ${upstream.labels.length} 项范围，Cetus 按上方本地设置进一步收窄`
                : "尚未连接或待核实"}
              onPress={() => setShowUpstreamDetail(prev => !prev)}
            />
            {showUpstreamDetail ? (
              <ConnectorCardRow
                divider
                label="上游已授范围"
                subtitle={upstream.labels.length ? upstream.labels.join(" · ") : "无已核实的第三方业务范围"}
              />
            ) : null}
          </ConnectorInfoCard>

          <View style={{ gap: metrics.space.sm }}>
            {connectionState !== "connected" ? (
              <ActionButton label="连接 Google 主日历（仅查看）" disabled={busy} onPress={quickConnectCalendar} />
            ) : (
              <ActionButton
                label="断开 Google 账号"
                variant="danger"
                disabled={busy}
                onPress={() => {
                  Alert.alert(
                    "预览断开 Google 账号",
                    "断开将移除节点凭据并停用所有服务，但保留单 Bot 单独关闭记录。",
                    [
                      { text: "取消", style: "cancel" },
                      { text: "查看影响预览", style: "destructive", onPress: requestDisconnect },
                    ],
                  );
                }}
              />
            )}
          </View>
        </>
      ) : null}
    </ConnectorPage>
  );
}

function ServicePolicyEditor({ service, policy, currentPolicy, busy, colors, fonts, onChange, onPreview, onCancel }: {
  service: BotGoogleService;
  policy: BotConnectorPolicy;
  currentPolicy: BotConnectorPolicy;
  busy: boolean;
  colors: ReturnType<typeof useCodexColors>;
  fonts: ReturnType<typeof useCodexFonts>;
  onChange: (next: BotConnectorPolicy) => void;
  onPreview: () => void;
  onCancel: () => void;
}) {
  const unchanged = JSON.stringify(policy) === JSON.stringify(currentPolicy);
  if (service === "calendar") {
    const cal = calendarModeOf(policy);
    const setMode = (mode: CalendarPermissionMode) => {
      onChange(buildCalendarPolicy({
        mode,
        allowDelete: mode === "write" ? cal.allowDelete : false,
        groupRead: mode === "disabled" ? false : cal.groupRead,
        scheduleRead: mode === "disabled" ? false : cal.scheduleRead,
      }));
    };
    const options: Array<{ mode: CalendarPermissionMode; title: string; desc: string }> = [
      { mode: "disabled", title: "不允许", desc: "停止所有 Bot 使用主日历，保留账号连接与例外" },
      { mode: "read", title: "仅查看", desc: "搜索和查看主日历中的日程（默认）" },
      { mode: "write", title: "修改前询问", desc: "可查看、创建和修改日程，每次写入前须本人确认" },
    ];
    return (
      <>
        <ConnectorInfoCard title="主日历私聊权限（仅 primary 日历）">
          {options.map((opt, idx) => {
            const active = cal.mode === opt.mode;
            return (
              <Pressable
                key={opt.mode}
                accessibilityRole="radio"
                accessibilityState={{ selected: active }}
                onPress={() => setMode(opt.mode)}
                style={{
                  minHeight: 54,
                  paddingHorizontal: metrics.space.lg,
                  paddingVertical: metrics.space.md,
                  borderTopWidth: idx > 0 ? 1 : 0,
                  borderTopColor: colors.border,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: metrics.space.md,
                }}
              >
                <View style={{ flex: 1 }}>
                  <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>{opt.title}</Text>
                  <Text style={text(fonts.small, { color: colors.textSecondary })}>{opt.desc}</Text>
                </View>
                <ConnectorStatusBadge label={active ? "已选" : "选择"} tone={active ? "connected" : "idle"} />
              </Pressable>
            );
          })}
        </ConnectorInfoCard>

        {cal.mode === "write" ? (
          <ConnectorInfoCard title="敏感动作">
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: metrics.space.lg, minHeight: 54 }}>
              <View style={{ flex: 1, paddingRight: metrics.space.md }}>
                <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>允许删除日程</Text>
                <Text style={text(fonts.small, { color: colors.textSecondary })}>默认关闭；开启后每次删除仍须本人单独确认</Text>
              </View>
              <Switch
                value={cal.allowDelete}
                onValueChange={v => onChange(buildCalendarPolicy({ ...cal, allowDelete: v }))}
              />
            </View>
          </ConnectorInfoCard>
        ) : null}

        {cal.mode !== "disabled" ? (
          <ConnectorInfoCard title="其他使用场景（仅只读）" hint="多账号群和个人直连 Bot 始终无权访问。">
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: metrics.space.lg, minHeight: 54 }}>
              <View style={{ flex: 1, paddingRight: metrics.space.md }}>
                <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>个人群聊可查看</Text>
                <Text style={text(fonts.small, { color: colors.textSecondary })}>仅限本人单账号群，群内禁止写入</Text>
              </View>
              <Switch
                value={cal.groupRead}
                onValueChange={v => onChange(buildCalendarPolicy({ ...cal, groupRead: v }))}
              />
            </View>
            <View style={{
              flexDirection: "row", alignItems: "center", justifyContent: "space-between",
              padding: metrics.space.lg, minHeight: 54, borderTopWidth: 1, borderTopColor: colors.border,
            }}>
              <View style={{ flex: 1, paddingRight: metrics.space.md }}>
                <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>定时简报可查看</Text>
                <Text style={text(fonts.small, { color: colors.textSecondary })}>仅允许读取日程，禁止任何写入</Text>
              </View>
              <Switch
                value={cal.scheduleRead}
                onValueChange={v => onChange(buildCalendarPolicy({ ...cal, scheduleRead: v }))}
              />
            </View>
          </ConnectorInfoCard>
        ) : null}

        <View style={{ gap: metrics.space.sm }}>
          <ActionButton label="预览变更" disabled={busy || unchanged} onPress={onPreview} />
          <ActionButton label="取消" variant="secondary" disabled={busy} onPress={onCancel} />
        </View>
      </>
    );
  }

  // Gmail & Drive granular action toggles
  const actionSet = new Set(policy.actions);
  const toggleAction = (action: string, enabled: boolean) => {
    const next = new Set(actionSet);
    if (enabled) next.add(action);
    else next.delete(action);
    const hasRead = next.has("search") || next.has("read");
    onChange({
      ...policy,
      actions: [...next],
      groupRead: hasRead ? policy.groupRead : false,
      scheduleRead: hasRead ? policy.scheduleRead : false,
    });
  };
  const toggleRead = (enabled: boolean) => {
    const next = new Set(actionSet);
    if (enabled) { next.add("search"); next.add("read"); }
    else { next.delete("search"); next.delete("read"); }
    onChange({
      ...policy,
      actions: [...next],
      groupRead: enabled ? policy.groupRead : false,
      scheduleRead: enabled ? policy.scheduleRead : false,
    });
  };
  const hasRead = actionSet.has("search") || actionSet.has("read");

  return (
    <>
      <ConnectorInfoCard title={`${SERVICE_META[service].name} 动作权限`}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: metrics.space.lg, minHeight: 54 }}>
          <View style={{ flex: 1, paddingRight: metrics.space.md }}>
            <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>搜索与查看</Text>
            <Text style={text(fonts.small, { color: colors.textSecondary })}>{service === "gmail" ? "读取邮件（gmail.readonly）" : "搜索和查看文件（drive.readonly）"}</Text>
          </View>
          <Switch value={hasRead} onValueChange={toggleRead} />
        </View>
        {service === "gmail" ? (
          <>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: metrics.space.lg, minHeight: 54, borderTopWidth: 1, borderTopColor: colors.border }}>
              <View style={{ flex: 1, paddingRight: metrics.space.md }}>
                <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>创建草稿（逐次确认）</Text>
                <Text style={text(fonts.small, { color: colors.textSecondary })}>不自动解锁发送邮件</Text>
              </View>
              <Switch value={actionSet.has("create_draft")} onValueChange={v => toggleAction("create_draft", v)} />
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: metrics.space.lg, minHeight: 54, borderTopWidth: 1, borderTopColor: colors.border }}>
              <View style={{ flex: 1, paddingRight: metrics.space.md }}>
                <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>发送邮件（敏感 · 逐次确认）</Text>
                <Text style={text(fonts.small, { color: colors.textSecondary })}>支持仅发不读；发信前展示收件人、主题与完整正文</Text>
              </View>
              <Switch value={actionSet.has("send")} onValueChange={v => toggleAction("send", v)} />
            </View>
          </>
        ) : (
          <>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: metrics.space.lg, minHeight: 54, borderTopWidth: 1, borderTopColor: colors.border }}>
              <View style={{ flex: 1, paddingRight: metrics.space.md }}>
                <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>创建文件（逐次确认）</Text>
                <Text style={text(fonts.small, { color: colors.textSecondary })}>仅在允许的目录或应用创建范围内写入</Text>
              </View>
              <Switch value={actionSet.has("create_file")} onValueChange={v => toggleAction("create_file", v)} />
            </View>
            <ConnectorCardRow
              divider
              label="覆盖更新文件（已禁用）"
              subtitle="Google Drive API v3 缺少原子版本锁（If-Match），无法可靠防止并发覆盖，已保持禁用。"
            />
            <View style={{ padding: metrics.space.lg, gap: metrics.space.sm, borderTopWidth: 1, borderTopColor: colors.border }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>仅限指定文件夹或文件 ID</Text>
                <Switch
                  value={policy.resource.kind === "selected"}
                  onValueChange={v => onChange({
                    ...policy,
                    resource: v ? { kind: "selected", ids: policy.resource.kind === "selected" ? policy.resource.ids : [] } : { kind: "account" },
                  })}
                />
              </View>
              {policy.resource.kind === "selected" ? (
                <TextInput
                  value={policy.resource.ids.join(", ")}
                  onChangeText={raw => {
                    const ids = [...new Set(raw.split(/[\s,，]+/u).map(s => s.trim()).filter(Boolean))];
                    onChange({ ...policy, resource: { kind: "selected", ids } });
                  }}
                  placeholder="填写允许的 Drive 文件夹或文件 ID，逗号分隔"
                  placeholderTextColor={colors.textTertiary}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={{
                    borderWidth: 1, borderColor: colors.border, borderRadius: 10,
                    paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.sm,
                    color: colors.text, fontSize: fonts.small,
                  }}
                />
              ) : null}
            </View>
          </>
        )}
      </ConnectorInfoCard>
      {hasRead ? (
        <ConnectorInfoCard title="其他使用场景（仅只读）" hint="多账号群和个人直连 Bot 始终无权访问。">
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: metrics.space.lg, minHeight: 54 }}>
            <View style={{ flex: 1, paddingRight: metrics.space.md }}>
              <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>个人群聊可查看</Text>
              <Text style={text(fonts.small, { color: colors.textSecondary })}>仅限本人单账号群，群内禁止写入</Text>
            </View>
            <Switch value={policy.groupRead} onValueChange={v => onChange({ ...policy, groupRead: v })} />
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: metrics.space.lg, minHeight: 54, borderTopWidth: 1, borderTopColor: colors.border }}>
            <View style={{ flex: 1, paddingRight: metrics.space.md }}>
              <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>定时简报可查看</Text>
              <Text style={text(fonts.small, { color: colors.textSecondary })}>仅允许只读查询，禁止写入</Text>
            </View>
            <Switch value={policy.scheduleRead} onValueChange={v => onChange({ ...policy, scheduleRead: v })} />
          </View>
        </ConnectorInfoCard>
      ) : null}
      <View style={{ gap: metrics.space.sm }}>
        <ActionButton
          label="预览变更"
          disabled={busy || unchanged || (policy.resource.kind === "selected" && policy.resource.ids.length === 0)}
          onPress={onPreview}
        />
        <ActionButton label="取消" variant="secondary" disabled={busy} onPress={onCancel} />
      </View>
    </>
  );
}
