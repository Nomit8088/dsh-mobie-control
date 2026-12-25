import { useEffect, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import type { BotContextV1, BotManagedSkillSummary, SkillLibraryHostHealth } from "@dsh-mobile/protocol";
import type { BotStore } from "../store/bot-store.ts";
import type { SkillResourcesStore } from "../store/skill-resources.ts";
import { skillConfirmationSummary, skillResourceRow } from "../store/skill-resources-view.ts";
import { CodexSwitch } from "../ui/codex/Controls.tsx";
import { ActionButton, Badge, Card, Hint, text, type BadgeTone } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";

const reasons: Record<NonNullable<BotManagedSkillSummary["unavailableReason"]>, string> = {
  disabled: "此 Bot 已关闭", dependency: "依赖技能不可用", connector: "所需应用未连接或未授权",
  resource: "缺少所需资源", model: "不允许模型调用", space: "当前空间不可用",
  conflict: "同名技能冲突", unavailable: "暂不可用",
};

/** Status lines of a dispatch row: what this Bot still lacks before it could start the skill on a computer. */
function dispatchLines(skill: BotManagedSkillSummary): string[] {
  const lines: string[] = [];
  for (const kind of skill.missing ?? []) {
    if (kind === "connector") lines.push(`缺连接器 ${skill.missingConnectors?.join("、") ?? ""}`);
    else if (kind === "dsh-host") lines.push("未分配 DSH 电脑");
    else if (kind === "not-installed") lines.push(`电脑未安装：${skill.hosts?.map(host => host.name).join("、") ?? ""}`);
    else lines.push("电脑安装状态未知");
  }
  if (skill.hosts?.length) lines.push(`执行电脑 · ${skill.hosts.map(host => `${host.name}（${host.installed ? "已安装" : "未安装"}）`).join("、")}`);
  return lines;
}

const PAUSED_REASON_LABELS: Record<string, string> = {
  "mass-missing": "批量缺失",
  "root-unavailable": "目录不可达",
  "root-changed": "目录已变更",
  "root-overlap": "目录重叠",
  "state-missing": "状态缺失",
  "state-unavailable": "状态不可达",
  "state-unreadable": "状态损坏",
};

function pausedReasonLabel(code: string): string {
  return Object.hasOwn(PAUSED_REASON_LABELS, code) ? (PAUSED_REASON_LABELS[code] ?? code) : code;
}

export function hostNeedsAttention(health: SkillLibraryHostHealth): boolean {
  return !health.enabled
    || health.configState !== "valid"
    || !health.platformControlEnabled
    || !health.takenOver
    || health.revoked
    || !!health.paused
    || !health.toolRegistered
    || !health.approvalHookRegistered
    || health.gateway === "unknown"
    || health.gateway === "unsupported"
    || health.gateway === "offline"
    || (health.skillsCount?.conflict ?? 0) > 0;
}

export function hostHealthStatus(health: SkillLibraryHostHealth): { label: string; tone: BadgeTone } {
  if (health.revoked) return { label: "授权失效", tone: "danger" };
  if (health.paused) return { label: `已暂停（${pausedReasonLabel(health.paused)}）`, tone: "warn" };
  if (health.configState === "invalid") return { label: "配置错误", tone: "danger" };
  if (!health.enabled || health.configState === "disabled") return { label: "未启用", tone: "idle" };
  if (!health.platformControlEnabled) return { label: "控制未启动", tone: "warn" };
  if (!health.takenOver) return { label: "待接管", tone: "warn" };
  if (health.gateway === "unsupported") return { label: "Gateway 不支持", tone: "danger" };
  if (health.gateway === "offline") return { label: "离线", tone: "offline" };
  if (health.gateway === "unknown") return { label: "待核实", tone: "warn" };
  if (!health.toolRegistered) return { label: "工具缺失", tone: "warn" };
  if (!health.approvalHookRegistered) return { label: "审批钩子缺失", tone: "warn" };
  const conflicts = health.skillsCount?.conflict ?? 0;
  if (conflicts > 0) return { label: `有冲突 · ${conflicts} 项`, tone: "warn" };
  return { label: "正常", tone: "online" };
}

function HostLibraryHealthCard({ hostsHealth }: { hostsHealth: readonly SkillLibraryHostHealth[] }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const attention = hostsHealth.filter(hostNeedsAttention);
  const healthy = hostsHealth.filter(host => !hostNeedsAttention(host));
  const ordered = [...attention, ...healthy];
  return (
    <Card style={{ gap: metrics.space.xs }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
        <Text style={text(fonts.body, { flex: 1, color: colors.text, weight: "600" })}>电脑同步健康提醒</Text>
        <Badge
          label={attention.length ? `${attention.length} 台待处理` : `${healthy.length} 台正常`}
          tone={attention.length ? "warn" : "online"}
        />
      </View>
      <Hint>正常 {healthy.length} 台 · 需关注 {attention.length} 台</Hint>
      {ordered.map(health => {
        const status = hostHealthStatus(health);
        return (
          <View key={health.hostId} style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: metrics.space.sm }}>
            <Text style={text(fonts.small, { flex: 1, color: colors.textSecondary })}>电脑 {health.hostId.slice(-6)}</Text>
            <Badge label={status.label} tone={status.tone} />
          </View>
        );
      })}
      <Hint>请在电脑 DSH 执行 /cetus-skill-sync 或前往 Gateway 管理台查看详情与处理冲突。</Hint>
    </Card>
  );
}

export function BotManagedSkills({ store, context, refreshTick }: {
  store: BotStore;
  context: BotContextV1;
  refreshTick?: number;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const active = useSyncExternalStore(store.subscribe, store.getSnapshot).active;
  const current = active?.context === context && store.isCurrentManagedSkillConnection(context);
  useEffect(() => {
    if (current) void store.refreshManagedSkills(context);
  }, [store, context, current, refreshTick]);
  if (!current) return null;
  const state = active.managedSkills;
  const busy = !state || state.busy;
  return (
    <View style={{ gap: metrics.space.sm }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
        <Text style={text(fonts.body, { flex: 1, color: colors.text, weight: "600" })}>受管技能 · {active.displayName}</Text>
        <ActionButton label={busy ? "同步中…" : "刷新"} size="sm" disabled={busy} onPress={() => void store.refreshManagedSkills(context)} />
      </View>
      {state?.message ? <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>{state.message}</Text> : null}
      {!busy && !state.message && !state.items.length ? <Hint>当前空间没有可配置的受管技能。</Hint> : null}
      {state?.items.map(skill => (
        <Card key={skill.skillId} style={{ gap: metrics.space.xs }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
            <Text style={text(fonts.body, { flex: 1, color: colors.text, weight: "600" })}>{skill.name} · v{skill.version}</Text>
            {skill.mode === "dispatch" ? <Badge label="Bot 发起、电脑执行" tone="idle" /> : null}
            <Badge label={skill.available ? "可用" : "不可用"} tone={skill.available ? "online" : "idle"} />
            {skill.mode === "dispatch" ? null : (
              <CodexSwitch accessibilityLabel={`为 ${active.displayName} 启用受管技能 ${skill.name} ${skill.slug}`}
                value={skill.enabled} disabled={busy} onValueChange={enabled => void store.refreshManagedSkills(context, { skill, enabled })} />
            )}
          </View>
          <Hint>{skill.slug} · {skill.skillId}</Hint>
          {skill.description ? <Hint>{skill.description}</Hint> : null}
          {skill.mode === "dispatch" ? dispatchLines(skill).map(line => <Hint key={line}>{line}</Hint>)
            : !skill.available ? <Hint>{reasons[skill.unavailableReason ?? (skill.enabled ? "unavailable" : "disabled")]}</Hint> : null}
          {skill.requiredConnectors.length ? <Hint>需连接应用 · {skill.requiredConnectors.join("、")}</Hint> : null}
          {skill.resources.length ? <Hint>需资源 · {skill.resources.join("、")}</Hint> : null}
          {skill.requiresSkills.length ? <Hint>依赖技能 · {skill.requiresSkills.map(id => state.items.find(s => s.skillId === id)?.name ?? id).join("、")}</Hint> : null}
        </Card>
      ))}
      {store.skillResources ? <GatewaySkillResources store={store.skillResources} viewKey={context} /> : null}
    </View>
  );
}

/** Gateway Skill resources of the current account. Hidden when the Gateway lacks the API. */
export function GatewaySkillResources({ store, viewKey }: { store: SkillResourcesStore; viewKey: object }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  useEffect(() => store.attach(viewKey), [store, viewKey]);
  const accountId = state.accountId;
  if (!accountId || state.status === "idle" || state.status === "unsupported") return null;
  const { busy, confirmation, pendingCheck } = state;
  const locked = busy || !!confirmation || !!pendingCheck;
  // Personal library mode: only personal skills, no copies, upstream, tracking, version switches or per-target actions.
  const library = state.library === true;
  const rows = state.items.map(item => skillResourceRow(item, accountId, state.lifecycle && !pendingCheck, library));
  const summary = confirmation ? skillConfirmationSummary(confirmation.action, confirmation.skillName, confirmation.diff, confirmation.expiresAt) : null;
  return (
    <View style={{ gap: metrics.space.sm }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
        <Text style={text(fonts.body, { flex: 1, color: colors.text, weight: "600" })}>{library ? "个人技能库" : "平台技能"}</Text>
        <ActionButton label={busy ? "处理中…" : library ? "刷新技能库" : "刷新平台技能"} size="sm" disabled={busy} onPress={() => void store.refresh()} />
      </View>
      {state.message ? <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>{state.message}</Text> : null}
      {state.notice ? <Hint accessibilityLiveRegion="polite">{state.notice}</Hint> : null}
      {library && state.hostsHealth && state.hostsHealth.length > 0 ? <HostLibraryHealthCard hostsHealth={state.hostsHealth} /> : null}
      {pendingCheck ? (
        <Card style={{ gap: metrics.space.xs }}>
          <Hint>「{pendingCheck.skillName}」的操作结果未知，核对前不会重新提交。</Hint>
          <ActionButton label="核对原操作" size="sm" disabled={busy} onPress={() => void store.reconcile()} />
        </Card>
      ) : null}
      {confirmation && summary ? (
        <Card accent style={{ gap: metrics.space.xs }}>
          <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>{summary.title}</Text>
          {summary.lines.map(line => <Hint key={line}>{line}</Hint>)}
          <View style={{ flexDirection: "row", gap: metrics.space.sm }}>
            {confirmation.expired
              ? <ActionButton label="重新预览" size="sm" variant="primary" disabled={busy} onPress={() => void store.preview(confirmation.action)} />
              : <ActionButton label="确认" size="sm" variant={confirmation.action.kind === "remove" ? "danger" : "primary"} disabled={busy} onPress={() => void store.confirm()} />}
            <ActionButton label="取消" size="sm" disabled={busy} onPress={() => store.cancelConfirmation()} />
          </View>
        </Card>
      ) : null}
      {state.status === "loading" ? <Hint>正在读取平台技能…</Hint> : null}
      {state.status === "ready" && !rows.length ? <Hint>{library ? "个人技能库还没有技能。" : "当前账号没有平台技能。"}</Hint> : null}
      {rows.map(row => (
        <Card key={row.skillId} style={{ gap: metrics.space.xs }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
            <Text style={text(fonts.body, { flex: 1, color: colors.text, weight: "600" })}>{row.title}</Text>
            {row.retired ? <Badge label="已停用" tone="idle" /> : null}
          </View>
          {row.notices.map(notice => <Hint key={notice}>{notice}</Hint>)}
          {row.targets.map(target => (
            <View key={target.key} style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: metrics.space.sm }}>
              <Text style={text(fonts.small, { flex: 1, color: colors.textSecondary })}>{target.label}</Text>
              <Badge label={target.state} tone={target.tone} />
              {target.remove ? <ActionButton label="本机卸载" accessibilityLabel={`本机卸载 ${row.title} ${target.label}`} size="sm" variant="danger"
                disabled={locked} onPress={() => void store.preview(target.remove!)} /> : null}
              {target.restore ? <ActionButton label="恢复" accessibilityLabel={`恢复 ${row.title} ${target.label}`} size="sm"
                disabled={locked || target.restoreBlocked} onPress={() => void store.preview(target.restore!)} /> : null}
            </View>
          ))}
          {row.targets.some(target => target.restoreBlocked) ? <Hint>技能已停用，暂不能恢复。</Hint> : null}
          {row.versions.length ? <Hint>版本选择</Hint> : null}
          {row.versions.length ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
              {row.versions.map(entry => <ActionButton key={entry.label} label={entry.label} accessibilityLabel={`${row.title} ${entry.label}`}
                size="sm" disabled={locked} onPress={() => void store.preview(entry.action)} />)}
            </View>
          ) : null}
          {row.track.length ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
              {row.track.map(entry => <ActionButton key={entry.label} label={entry.label} accessibilityLabel={`${row.title} ${entry.label}`}
                size="sm" disabled={locked} onPress={() => void store.preview(entry.action)} />)}
            </View>
          ) : null}
        </Card>
      ))}
    </View>
  );
}
