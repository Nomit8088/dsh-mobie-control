import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Switch, Text, TextInput, View } from "react-native";
import {
  BotError,
  listBotConnectorServiceSpecs,
  type BotConnectorAccessResponse,
  type BotConnectorAccessRow,
  type BotConnectorChangeRequest,
  type BotConnectorMemberRow,
  type BotConnectorPolicy,
  type BotConnectorServiceSpec,
  type BotConnectorTarget,
  type BotContextV1,
} from "@dsh-mobile/protocol";
import {
  applyConfirmedPreview,
  deletePendingConnectorOp,
  describePreviewDiff,
  formatActionLabel,
  formatPolicySummary,
  formatServiceLabel,
  isTerminalConnectorOpState,
  listAllAccessRows,
  listAllMemberRows,
  loadPendingConnectorOp,
  ConnectorOpStorageError,
  type PendingConnectorSettingOp,
} from "../store/bot-connector-access.ts";
import type { BotStore } from "../store/bot-store.ts";
import { ActionButton, Hint, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { ConnectorCardRow, ConnectorInfoCard, ConnectorStatusBadge } from "./connector-ui.tsx";

export type ConnectorPreviewBundle = {
  readonly response: Extract<BotConnectorAccessResponse, { action: "preview" }>;
  readonly label: string;
  readonly dangerous?: boolean;
};

/**
 * Shared confirmation card rendered BEFORE every connector permission change, expansion,
 * single-Bot exception, or disconnect. Displays before/after diff, affected/excluded Bots,
 * pending approvals that will be invalidated, schedules, and upstream auth delta.
 */
export function ConnectorPreviewCard({ preview, busy, onConfirm, onCancel, confirmLabel }: {
  preview: ConnectorPreviewBundle;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  confirmLabel?: string;
}) {
  const diff = describePreviewDiff(preview.response);
  const buttonLabel = confirmLabel
    ?? (preview.response.requiresAuth ? "确认并前往授权" : preview.dangerous ? "确认执行" : "确认变更");
  return (
    <>
      <ConnectorInfoCard
        title={preview.label}
        hint="请先核对变更前后差异与影响范围。单笔外部写入在执行前仍须由本人逐次确认。"
      >
        <ConnectorCardRow label="变更前" subtitle={diff.beforeText} />
        <ConnectorCardRow label="变更后" divider subtitle={diff.afterText} />
        <ConnectorCardRow label="影响对象" divider value={diff.impactSummary} />
        <ConnectorCardRow label="第三方授权" divider subtitle={diff.authSummary} />
        {diff.pendingSummary ? (
          <ConnectorCardRow
            label="待确认审批"
            divider
            value={`${preview.response.affected.pendingCards} 笔`}
            subtitle={diff.pendingSummary}
          />
        ) : (
          <ConnectorCardRow label="待确认审批" divider value="0 笔" subtitle="当前没有受此变更影响的待确认写入卡" />
        )}
        {preview.response.affected.knownSchedules > 0 || preview.response.affected.morePossible ? (
          <ConnectorCardRow
            label="定时简报"
            divider
            subtitle={`可能影响 ${preview.response.affected.knownSchedules} 个已知定时任务`}
          />
        ) : null}
      </ConnectorInfoCard>
      <View style={{ gap: metrics.space.sm }}>
        <ActionButton
          label={buttonLabel}
          variant={preview.dangerous ? "danger" : "primary"}
          disabled={busy}
          onPress={onConfirm}
        />
        <ActionButton label="返回修改" variant="secondary" disabled={busy} onPress={onCancel} />
      </View>
    </>
  );
}

/**
 * Recovery banner for a persisted connector settings operationId that survived a network error
 * or App process restart. Allows checking original status or cancelling without losing coordinates.
 */
export function PendingOpRecoveryCard({ pendingOp, busy, onCheckStatus, onCancelOp }: {
  pendingOp: PendingConnectorSettingOp;
  busy: boolean;
  onCheckStatus: () => void;
  onCancelOp: () => void;
}) {
  return (
    <ConnectorInfoCard
      title="有未核实的权限变更"
      hint="网络中断或重启后已保留原操作号，请先核实结果，不要盲目重复提交。"
    >
      <ConnectorCardRow
        label={pendingOp.label || "待核实权限操作"}
        subtitle={`操作号 ${pendingOp.operationId.slice(0, 14)}… · 修订 ${pendingOp.revision}`}
      />
      <ConnectorCardRow label="核实原操作结果" divider disabled={busy} onPress={onCheckStatus} />
      <ConnectorCardRow label="取消未完成变更" divider disabled={busy} onPress={onCancelOp} />
    </ConnectorInfoCard>
  );
}

/** Disabled actions per app/service that remain unselectable for safety reasons. */
function disabledActionNotes(app: BotConnectorTarget["app"], service: string): readonly string[] {
  if (app === "qq" && service === "mail") {
    return ["删除邮件保持禁用：IMAP 缺少安全的单封删除保护，不允许用目录级 EXPUNGE 替代。"];
  }
  if (app === "wecom") {
    return ["企业微信写操作保持禁用：当前仅开放受控 doc search 只读查询。"];
  }
  if (app === "google" && service === "drive") {
    return ["覆盖更新文件（update_file）保持禁用：Google Drive API v3 缺少原子版本锁（If-Match）。"];
  }
  return [];
}

function selectableActions(spec: BotConnectorServiceSpec): {
  readonly read: readonly string[];
  readonly write: readonly string[];
  readonly sensitive: readonly string[];
} {
  if (spec.app === "qq" && spec.service === "mail") {
    return {
      read: spec.readActions,
      write: spec.writeActions,
      sensitive: spec.sensitiveActions.filter(a => a !== "delete"),
    };
  }
  if (spec.app === "wecom") {
    return {
      read: spec.service === "doc" ? ["search", "read"] : [],
      write: [],
      sensitive: [],
    };
  }
  return {
    read: spec.readActions,
    write: spec.writeActions,
    sensitive: spec.sensitiveActions,
  };
}

function defaultPolicyForSpec(spec: BotConnectorServiceSpec): BotConnectorPolicy {
  return {
    service: spec.service,
    actions: [],
    resource: spec.defaultResource === "primary"
      ? { kind: "primary" }
      : { kind: "account" },
    groupRead: false,
    scheduleRead: false,
  };
}

function accessError(error: unknown, fallback: string): string {
  if (error instanceof ConnectorOpStorageError) return error.message;
  if (error instanceof BotError) {
    if (error.code === "connector/conflict") return "权限设置已更新，请刷新后重新预览。";
    if (error.code === "permission/denied") return "当前账号或此 Bot 无权执行此操作。";
    if (error.code === "capability/unavailable") return "当前节点未开启该连接器或权限能力。";
    if (error.code === "auth/expired") return "预览或授权已过期，请重新预览。";
    if (error.code === "protocol/args-invalid") return error.message || "权限参数不完整或无效。";
  }
  return fallback;
}

/**
 * Self-contained recovery banner for screens when ConnectorAccessManager is not mounted
 * (e.g. disconnected state after a network drop during connect/disconnect or App restart).
 */
export function ConnectorPendingOpBanner({ store, context, target, disabled, refreshTick, onResolved, onNotice }: {
  store: BotStore;
  context: BotContextV1;
  target: BotConnectorTarget;
  disabled?: boolean;
  refreshTick?: number;
  onResolved?: () => void;
  onNotice?: (message: string) => void;
}) {
  const stableTarget = useMemo<BotConnectorTarget>(
    () => ({ app: target.app, instance: target.instance }),
    [target.app, target.instance],
  );
  const [pendingOp, setPendingOp] = useState<PendingConnectorSettingOp | null>(null);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const reload = useCallback(async () => {
    const saved = await loadPendingConnectorOp(
      store.getConnectorOpStorage?.(),
      context.accountId,
      context.nodeId,
      stableTarget,
    );
    if (mounted.current) setPendingOp(saved);
  }, [context.accountId, context.nodeId, stableTarget, store]);

  useEffect(() => {
    void reload();
  }, [reload, refreshTick]);

  if (!pendingOp || !store.isCurrentConnectorAccess(context)) return null;

  const handleAction = async (action: "status" | "cancel") => {
    setBusy(true);
    try {
      const res = await store.connectorAccess(context, {
        schemaVersion: 1,
        action,
        operationId: pendingOp.operationId,
      });
      if (!mounted.current || res.action !== action) return;
      if (isTerminalConnectorOpState(res.state)) {
        await deletePendingConnectorOp(
          store.getConnectorOpStorage?.(),
          context.accountId,
          context.nodeId,
          stableTarget,
          pendingOp.operationId,
        );
        if (mounted.current) setPendingOp(null);
        onNotice?.(res.state === "applied" ? "原权限变更已核实生效。" : `原权限变更状态：${res.state}。`);
        onResolved?.();
      } else {
        onNotice?.(res.state === "needs_auth" ? "原操作仍在等待完成第三方授权。" : "原操作尚未结束，请稍后再次核实。");
      }
    } catch (error) {
      onNotice?.(accessError(error, "核实原操作失败，已保留操作号供重试。"));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  return (
    <PendingOpRecoveryCard
      pendingOp={pendingOp}
      busy={Boolean(disabled || busy)}
      onCheckStatus={() => { void handleAction("status"); }}
      onCancelOp={() => { void handleAction("cancel"); }}
    />
  );
}

/**
 * Unified service-policy, two-way Bot member lookup, whole-app & single-service exception manager,
 * and persisted pending-op recovery section for QQ Mail, GitHub, Feishu, WeCom, and MCP screens.
 */
export function ConnectorAccessManager({
  store,
  context,
  target,
  currentBotId,
  disabled,
  refreshTick,
  onNeedsAuth,
  onApplied,
  onNotice,
}: {
  store: BotStore;
  context: BotContextV1;
  target: BotConnectorTarget;
  currentBotId: string;
  disabled?: boolean;
  refreshTick?: number;
  onNeedsAuth?: (operationId: string, policy: BotConnectorPolicy) => void;
  onApplied?: () => void;
  onNotice?: (message: string) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const stableTarget = useMemo<BotConnectorTarget>(
    () => ({ app: target.app, instance: target.instance }),
    [target.app, target.instance],
  );
  const specs = useMemo(() => listBotConnectorServiceSpecs(stableTarget.app), [stableTarget.app]);
  const [activeService, setActiveService] = useState<string>(specs[0]?.service ?? "");
  const [rows, setRows] = useState<readonly BotConnectorAccessRow[]>([]);
  const [members, setMembers] = useState<readonly BotConnectorMemberRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<BotConnectorPolicy | null>(null);
  const [resourceIdsText, setResourceIdsText] = useState("");
  const [preview, setPreview] = useState<ConnectorPreviewBundle | null>(null);
  const [pendingPolicyForAuth, setPendingPolicyForAuth] = useState<BotConnectorPolicy | null>(null);
  const [pendingOp, setPendingOp] = useState<PendingConnectorSettingOp | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const spec = useMemo(
    () => specs.find(s => s.service === activeService) ?? specs[0],
    [activeService, specs],
  );

  const loadData = useCallback(async (signal?: AbortSignal) => {
    if (!store.isCurrentConnectorAccess(context)) return;
    setLoading(true);
    setLocalError(null);
    try {
      const storage = store.getConnectorOpStorage?.();
      const [allRows, savedOp] = await Promise.all([
        listAllAccessRows(store, context, { view: "apps" }, signal),
        loadPendingConnectorOp(storage, context.accountId, context.nodeId, stableTarget),
      ]);
      if (!mounted.current || signal?.aborted) return;
      const targetRows = allRows.filter(r => r.target.app === stableTarget.app && r.target.instance === stableTarget.instance);
      setRows(targetRows);
      setPendingOp(savedOp);
      const svc = spec?.service;
      if (svc) {
        const mem = await listAllMemberRows(store, context, stableTarget, svc, signal).catch(() => []);
        if (!mounted.current || signal?.aborted) return;
        setMembers(mem);
      }
    } catch (error) {
      if (mounted.current && !signal?.aborted) {
        setLocalError(accessError(error, "无法读取连接器权限设置，请刷新重试。"));
      }
    } finally {
      if (mounted.current && !signal?.aborted) setLoading(false);
    }
  }, [context, spec?.service, stableTarget, store]);

  useEffect(() => {
    const controller = new AbortController();
    void loadData(controller.signal);
    return () => controller.abort();
  }, [loadData, refreshTick]);

  useEffect(() => {
    return store.subscribeConnectorChanged(frame => {
      if (frame.target.app === stableTarget.app && frame.target.instance === stableTarget.instance) {
        setPreview(null);
        void loadData();
      }
    });
  }, [loadData, stableTarget.app, stableTarget.instance, store]);

  if (!store.isCurrentConnectorAccess(context) || !spec) return null;

  const activeRow = rows.find(r => r.service === spec.service);
  const slotRevision = activeRow?.revision ?? rows[0]?.revision ?? 1;
  const activePolicy = activeRow?.policy ?? defaultPolicyForSpec(spec);
  const actionsSpec = selectableActions(spec);
  const disabledNotes = disabledActionNotes(target.app, spec.service);
  const effectiveBusy = Boolean(disabled || busy);

  async function requestPreview(change: BotConnectorChangeRequest, label: string, dangerous?: boolean, authPolicy?: BotConnectorPolicy) {
    setBusy(true);
    setLocalError(null);
    try {
      const latestRows = await listAllAccessRows(store, context, { view: "apps" });
      const latestRev = latestRows.find(r => r.target.app === target.app && r.target.instance === target.instance)?.revision ?? slotRevision;
      const res = await store.connectorAccess(context, {
        schemaVersion: 1,
        action: "preview",
        target,
        expectedRevision: latestRev,
        change,
      });
      if (!mounted.current || res.action !== "preview") return;
      setPreview({ response: res, label, dangerous });
      setPendingPolicyForAuth(authPolicy ?? null);
    } catch (error) {
      if (mounted.current) setLocalError(accessError(error, "无法生成权限变更预览，请刷新重试。"));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function confirmPreview() {
    if (!preview) return;
    setBusy(true);
    setLocalError(null);
    try {
      const { operationId, applied } = await applyConfirmedPreview(store, context, {
        target,
        preview: preview.response,
        label: preview.label,
      });
      if (!mounted.current) return;
      setPreview(null);
      setEditing(false);
      setDraft(null);
      if (applied.state === "needs_auth") {
        const saved = await loadPendingConnectorOp(store.getConnectorOpStorage?.(), context.accountId, context.nodeId, target);
        if (mounted.current) setPendingOp(saved);
        if (onNeedsAuth && pendingPolicyForAuth) {
          onNeedsAuth(operationId, pendingPolicyForAuth);
        } else {
          onNotice?.("请完成第三方授权后点击「核实原操作结果」。");
        }
        return;
      }
      setPendingOp(null);
      await loadData();
      onApplied?.();
      onNotice?.(applied.state === "applied" ? "权限设置已生效。" : "权限变更未生效，请核对当前状态。");
    } catch (error) {
      if (mounted.current) {
        setPreview(null);
        const saved = await loadPendingConnectorOp(store.getConnectorOpStorage?.(), context.accountId, context.nodeId, stableTarget);
        setPendingOp(saved);
        setLocalError(saved
          ? "网络或连接异常，原操作号已保留。请点击「核实原操作结果」确认是否已生效。"
          : accessError(error, "应用权限变更失败，请刷新核对。"));
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function settlePendingOp(action: "status" | "cancel") {
    if (!pendingOp) return;
    setBusy(true);
    setLocalError(null);
    try {
      const res = await store.connectorAccess(context, {
        schemaVersion: 1,
        action,
        operationId: pendingOp.operationId,
      });
      if (!mounted.current) return;
      if (res.action === "status" && (res.state === "needs_auth" || res.state === "pending" || res.state === "unknown")) {
        onNotice?.("原权限变更仍在处理或结果未明，操作号继续保留。");
        return;
      }
      if ((res.action === "status" || res.action === "cancel") && isTerminalConnectorOpState(res.state)) {
        await deletePendingConnectorOp(
          store.getConnectorOpStorage?.(),
          context.accountId,
          context.nodeId,
          stableTarget,
          pendingOp.operationId,
        );
        if (!mounted.current) return;
        setPendingOp(null);
        await loadData();
        onApplied?.();
        onNotice?.(res.state === "applied" ? "已核实：原权限变更已生效。" : "原权限变更已结束，设置保持当前状态。");
      }
    } catch (error) {
      if (mounted.current) {
        setLocalError(accessError(error, "暂时无法核实原操作状态，原操作号已保留，请稍后重试。"));
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  function startEditing() {
    setDraft(activePolicy);
    setResourceIdsText(activePolicy.resource.kind === "selected" ? activePolicy.resource.ids.join(", ") : "");
    setEditing(true);
    setPreview(null);
  }

  function buildEditedPolicy(): BotConnectorPolicy | null {
    if (!draft) return null;
    if (draft.resource.kind === "selected") {
      const ids = [...new Set(resourceIdsText.split(/[\s,，]+/u).map(s => s.trim()).filter(Boolean))];
      if (ids.length === 0) {
        setLocalError("选择限定资源范围时请至少填写一项资源 ID（如仓库 owner/repo）。");
        return null;
      }
      return { ...draft, resource: { kind: "selected", ids } };
    }
    return draft;
  }

  return (
    <>
      {localError ? <Hint accessibilityLiveRegion="polite">{localError}</Hint> : null}

      {pendingOp ? (
        <PendingOpRecoveryCard
          pendingOp={pendingOp}
          busy={effectiveBusy}
          onCheckStatus={() => void settlePendingOp("status")}
          onCancelOp={() => void settlePendingOp("cancel")}
        />
      ) : null}

      {preview ? (
        <ConnectorPreviewCard
          preview={preview}
          busy={effectiveBusy}
          onConfirm={() => void confirmPreview()}
          onCancel={() => { setPreview(null); setPendingPolicyForAuth(null); }}
        />
      ) : null}

      {!preview && specs.length > 1 ? (
        <ConnectorInfoCard title="按服务管理权限">
          {specs.map((item, idx) => {
            const row = rows.find(r => r.service === item.service);
            const pol = row?.policy ?? defaultPolicyForSpec(item);
            const active = item.service === spec.service;
            return (
              <ConnectorCardRow
                key={item.service}
                divider={idx > 0}
                label={`${formatServiceLabel(item.service)}${active ? "（当前查看）" : ""}`}
                subtitle={row ? `跟随 ${row.following} 只${row.excluded ? ` · 关闭 ${row.excluded} 只` : ""}` : "未开放"}
                value={<ConnectorStatusBadge label={formatPolicySummary(pol)} tone={pol.actions.length > 0 ? "connected" : "idle"} />}
                disabled={effectiveBusy}
                onPress={() => {
                  setActiveService(item.service);
                  setEditing(false);
                  setDraft(null);
                }}
              />
            );
          })}
        </ConnectorInfoCard>
      ) : null}

      {!preview && editing && draft ? (
        <ConnectorInfoCard
          title={`编辑「${formatServiceLabel(spec.service)}」权限`}
          hint="所有写入动作开启后仍须由本人在私聊审批卡中逐次确认。"
        >
          {actionsSpec.read.length > 0 ? (
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: metrics.space.lg, minHeight: 54 }}>
              <View style={{ flex: 1, paddingRight: metrics.space.md }}>
                <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>只读查询（{actionsSpec.read.map(formatActionLabel).join(" / ")}）</Text>
                <Text style={text(fonts.small, { color: colors.textSecondary })}>默认开放最小只读范围</Text>
              </View>
              <Switch
                accessibilityLabel="只读查询"
                value={actionsSpec.read.some(a => draft.actions.includes(a))}
                onValueChange={v => {
                  const next = new Set(draft.actions);
                  for (const a of actionsSpec.read) {
                    if (v) next.add(a);
                    else next.delete(a);
                  }
                  setDraft({
                    ...draft,
                    actions: [...next],
                    groupRead: v ? draft.groupRead : false,
                    scheduleRead: v ? draft.scheduleRead : false,
                  });
                }}
              />
            </View>
          ) : null}

          {[...actionsSpec.write, ...actionsSpec.sensitive].map(action => {
            const isSensitive = actionsSpec.sensitive.includes(action);
            const checked = draft.actions.includes(action);
            return (
              <View
                key={action}
                style={{
                  flexDirection: "row", alignItems: "center", justifyContent: "space-between",
                  padding: metrics.space.lg, minHeight: 54, borderTopWidth: 1, borderTopColor: colors.border,
                }}
              >
                <View style={{ flex: 1, paddingRight: metrics.space.md }}>
                  <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>{formatActionLabel(action)}</Text>
                  <Text style={text(fonts.small, { color: colors.textSecondary })}>
                    {isSensitive ? "高敏感操作，单独开启且每次执行前须本人确认" : "每次外部写入前均须本人逐次确认"}
                  </Text>
                </View>
                <Switch
                  accessibilityLabel={formatActionLabel(action)}
                  value={checked}
                  onValueChange={v => {
                    const next = new Set(draft.actions);
                    if (v) next.add(action);
                    else next.delete(action);
                    setDraft({ ...draft, actions: [...next] });
                  }}
                />
              </View>
            );
          })}

          {spec.allowedResources.includes("selected") && target.app === "github" ? (
            <View style={{ padding: metrics.space.lg, gap: metrics.space.sm, borderTopWidth: 1, borderTopColor: colors.border }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>仅限定指定仓库</Text>
                <Switch
                  accessibilityLabel="仅限定指定仓库"
                  value={draft.resource.kind === "selected"}
                  onValueChange={v => setDraft({
                    ...draft,
                    resource: v ? { kind: "selected", ids: [] } : { kind: "account" },
                  })}
                />
              </View>
              {draft.resource.kind === "selected" ? (
                <TextInput
                  accessibilityLabel="限定仓库列表"
                  value={resourceIdsText}
                  onChangeText={setResourceIdsText}
                  placeholder="owner/repo1, owner/repo2"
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
          ) : null}

          {spec.allowGroupRead && actionsSpec.read.some(a => draft.actions.includes(a)) ? (
            <View style={{
              flexDirection: "row", alignItems: "center", justifyContent: "space-between",
              padding: metrics.space.lg, minHeight: 54, borderTopWidth: 1, borderTopColor: colors.border,
            }}>
              <View style={{ flex: 1, paddingRight: metrics.space.md }}>
                <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>个人群聊可查看</Text>
                <Text style={text(fonts.small, { color: colors.textSecondary })}>仅限本人单账号群，群内禁止写入</Text>
              </View>
              <Switch accessibilityLabel="个人群聊可查看" value={draft.groupRead} onValueChange={v => setDraft({ ...draft, groupRead: v })} />
            </View>
          ) : null}

          {spec.allowScheduleRead && actionsSpec.read.some(a => draft.actions.includes(a)) ? (
            <View style={{
              flexDirection: "row", alignItems: "center", justifyContent: "space-between",
              padding: metrics.space.lg, minHeight: 54, borderTopWidth: 1, borderTopColor: colors.border,
            }}>
              <View style={{ flex: 1, paddingRight: metrics.space.md }}>
                <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>定时简报可查看</Text>
                <Text style={text(fonts.small, { color: colors.textSecondary })}>仅允许只读查询，禁止写入</Text>
              </View>
              <Switch accessibilityLabel="定时简报可查看" value={draft.scheduleRead} onValueChange={v => setDraft({ ...draft, scheduleRead: v })} />
            </View>
          ) : null}

          {disabledNotes.map(note => (
            <ConnectorCardRow key={note} divider label="受限动作说明" subtitle={note} />
          ))}

          <View style={{ padding: metrics.space.lg, gap: metrics.space.sm, borderTopWidth: 1, borderTopColor: colors.border }}>
            <ActionButton
              label="预览权限变更"
              disabled={effectiveBusy}
              onPress={() => {
                const nextPolicy = buildEditedPolicy();
                if (!nextPolicy) return;
                void requestPreview(
                  { kind: "service", policy: nextPolicy },
                  `更新「${formatServiceLabel(spec.service)}」权限`,
                  nextPolicy.actions.length === 0,
                  nextPolicy,
                );
              }}
            />
            <ActionButton label="取消编辑" variant="secondary" disabled={effectiveBusy} onPress={() => { setEditing(false); setDraft(null); }} />
          </View>
        </ConnectorInfoCard>
      ) : null}

      {!preview && !editing ? (
        <ConnectorInfoCard
          title={`${formatServiceLabel(spec.service)} · 权限与动作范围`}
          hint={disabledNotes[0] || "同账号同节点所有未关闭的 Bot 默认共享已开放范围，写入均须逐次确认。"}
        >
          <ConnectorCardRow
            label="当前开放动作"
            value={<ConnectorStatusBadge label={formatPolicySummary(activePolicy)} tone={activePolicy.actions.length > 0 ? "connected" : "idle"} />}
            subtitle={activePolicy.actions.length > 0
              ? activePolicy.actions.map(formatActionLabel).join(" · ")
              : "未开放任何动作"}
          />
          <ConnectorCardRow
            label="编辑服务权限与写入开关"
            divider
            disabled={effectiveBusy || loading || !!pendingOp}
            onPress={startEditing}
          />
        </ConnectorInfoCard>
      ) : null}

      {!preview ? (
        <ConnectorInfoCard
          title={`${formatServiceLabel(spec.service)} · 获权 Bot 与单 Bot 例外`}
          hint="支持关闭整应用或仅关闭当前服务。单独关闭后，扩权、重连或重启均不会自动恢复。"
        >
          {members.length === 0 ? (
            <ConnectorCardRow label={loading ? "正在加载 Bot 列表…" : "暂无可管理 Bot"} subtitle="新建 Bot 将自动跟随已开放服务。" />
          ) : members.map((member, idx) => {
            const appBlocked = member.blocked && (member.blockedBy === "app" || member.blockedBy === "both");
            const svcBlocked = member.blocked && (member.blockedBy === "service" || member.blockedBy === "both");
            const statusText = appBlocked && svcBlocked
              ? `已整应用关闭，且保留「${formatServiceLabel(spec.service)}」单独关闭`
              : appBlocked
                ? "已整应用单独关闭"
                : svcBlocked
                  ? `已单独关闭「${formatServiceLabel(spec.service)}」`
                  : member.effectiveActions.length > 0
                    ? `跟随账号：${member.effectiveActions.map(formatActionLabel).join("、")}`
                    : "未开放";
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
                      {member.displayName}{member.botId === currentBotId ? "（当前）" : ""}
                    </Text>
                    <Text style={text(fonts.small, { color: colors.textSecondary })}>
                      {statusText}
                    </Text>
                  </View>
                  <ConnectorStatusBadge
                    label={member.blocked ? "已关闭" : member.effectiveActions.length > 0 ? "可用" : "未开放"}
                    tone={member.blocked ? "warn" : member.effectiveActions.length > 0 ? "connected" : "idle"}
                  />
                </View>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${member.displayName} ${appBlocked ? "恢复整应用" : "整应用关闭"}`}
                    disabled={effectiveBusy || !!pendingOp}
                    onPress={() => void requestPreview(
                      { kind: "exception", service: "*", botId: member.botId, blocked: !appBlocked },
                      appBlocked ? `恢复「${member.displayName}」整应用访问` : `整应用关闭「${member.displayName}」`,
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
                    accessibilityLabel={`${member.displayName} ${svcBlocked ? `恢复${formatServiceLabel(spec.service)}` : `关闭${formatServiceLabel(spec.service)}`}`}
                    disabled={effectiveBusy || !!pendingOp}
                    onPress={() => void requestPreview(
                      { kind: "exception", service: spec.service, botId: member.botId, blocked: !svcBlocked },
                      svcBlocked
                        ? `恢复「${member.displayName}」的${formatServiceLabel(spec.service)}访问`
                        : `仅关闭「${member.displayName}」的${formatServiceLabel(spec.service)}`,
                      !svcBlocked,
                    )}
                    style={{
                      paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.xs,
                      borderRadius: 999, borderWidth: 1, borderColor: colors.border,
                    }}
                  >
                    <Text style={text(fonts.small, { color: svcBlocked ? colors.text : colors.textSecondary })}>
                      {svcBlocked ? `恢复${formatServiceLabel(spec.service)}` : `关闭${formatServiceLabel(spec.service)}`}
                    </Text>
                  </Pressable>
                </View>
              </View>
            );
          })}
        </ConnectorInfoCard>
      ) : null}
    </>
  );
}
