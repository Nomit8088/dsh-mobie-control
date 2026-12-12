/**
 * Pure projection of Gateway Skill summaries for the current account: notices, own-target install
 * states and the lifecycle actions the account may start. The store re-checks the same rules.
 */
import { platformCanonicalJson, type SkillDiff, type SkillInstallStatus, type SkillRemovalRecord, type SkillSummary, type SkillTarget } from "@dsh-mobile/protocol";

export type SkillLifecycleAction =
  | { readonly kind: "remove" | "restore"; readonly skillId: string; readonly targetId: string }
  | { readonly kind: "rollback"; readonly skillId: string; readonly releaseId: string }
  | { readonly kind: "track"; readonly skillId: string; readonly upstreamReleaseId: string; readonly decision: "ignore" | "adopt" };

export type SkillTone = "online" | "idle" | "warn" | "danger";

export interface SkillTargetRow {
  readonly key: string;
  readonly target: SkillTarget;
  readonly label: string;
  readonly state: string;
  readonly tone: SkillTone;
  readonly remove?: SkillLifecycleAction;
  readonly restore?: SkillLifecycleAction;
  /** Restore exists but the skill is retired. */
  readonly restoreBlocked?: boolean;
}

export interface SkillResourceRow {
  readonly skillId: string;
  readonly title: string;
  readonly retired: boolean;
  readonly notices: readonly string[];
  readonly targets: readonly SkillTargetRow[];
  readonly versions: readonly { readonly label: string; readonly action: SkillLifecycleAction }[];
  readonly track: readonly { readonly label: string; readonly action: SkillLifecycleAction }[];
}

const key = (target: SkillTarget) => platformCanonicalJson(target);

export function skillTargetLabel(target: SkillTarget): string {
  return target.targetKind === "node" ? `Bot ${target.botId}` : `电脑 ${target.targetId.slice(2, 10)}`;
}

function activeLocalRemoval(item: SkillSummary, target: SkillTarget): SkillRemovalRecord | undefined {
  return item.removals?.find(record => record.mode === "local" && record.restoredAt === undefined && record.target && key(record.target) === key(target));
}

function installState(install: SkillInstallStatus | undefined, removed: boolean): { state: string; tone: SkillTone } {
  if (install?.action === "remove") {
    if (install.state === "removed") return { state: "已卸载", tone: "idle" };
    if (install.state === "failed") return { state: "卸载失败", tone: "danger" };
    if (install.state === "unknown") return { state: "卸载结果待确认", tone: "warn" };
    return { state: "卸载中", tone: "warn" };
  }
  if (!install) return removed ? { state: "已卸载", tone: "idle" } : { state: "未安装", tone: "idle" };
  const version = install.appliedVersion ? ` · v${install.appliedVersion}` : "";
  switch (install.state) {
    case "applied": return install.action === "rollback" ? { state: `已回退${version}`, tone: "online" } : { state: `已安装${version}`, tone: "online" };
    case "removed": return { state: "已卸载", tone: "idle" };
    case "failed": return { state: install.action === "rollback" ? "回退失败" : "安装失败", tone: "danger" };
    case "unknown": return { state: "结果待确认", tone: "warn" };
    case "revoked": return { state: "授权已撤销", tone: "idle" };
    case "conflict": return { state: "依赖或范围冲突", tone: "warn" };
    default: return { state: install.action === "rollback" ? "回退中" : "安装中", tone: "warn" };
  }
}

function ownTargets(item: SkillSummary, accountId: string): SkillTarget[] {
  const seen = new Map<string, SkillTarget>();
  const add = (target: SkillTarget | undefined) => { if (target && target.accountId === accountId && !seen.has(key(target))) seen.set(key(target), target); };
  item.targets?.forEach(add);
  item.installs?.forEach(install => add(install.target));
  item.removals?.forEach(record => add(record.target));
  return [...seen.values()];
}

/**
 * Lifecycle actions offered for one skill. Admin-only actions such as retirement are never offered.
 * `library` (personal library mode) keeps conflicts and install states but drops copy/upstream notices,
 * tracking, version switches and per-target uninstall or restore: every computer follows the one library.
 */
export function skillResourceRow(item: SkillSummary, accountId: string, lifecycle: boolean, library = false): SkillResourceRow {
  if (library) lifecycle = false;
  const retired = item.retiredRevision !== undefined;
  const maintain = item.role === "maintain";
  const notices: string[] = [];
  if (retired) notices.push("已停用，不再分发");
  const upstream = library ? undefined : item.upstream;
  if (upstream?.state === "available") notices.push(`上游有更新 v${upstream.version}${upstream.modified ? "，本地已修改" : ""}`);
  else if (upstream?.state === "ignored") notices.push(`已忽略上游 v${upstream.version}`);
  else if (upstream?.state === "unavailable") notices.push("上游已不可用");
  for (const candidate of item.candidates ?? []) {
    if (candidate.state === "conflict") notices.push(`候选 v${candidate.version} 与当前版本冲突，需在管理端三方核对`);
  }
  const targets = ownTargets(item, accountId).map((target): SkillTargetRow => {
    const install = item.installs?.find(entry => key(entry.target) === key(target));
    const removal = activeLocalRemoval(item, target);
    const view = installState(install, !!removal);
    const canRemove = lifecycle && !retired && !removal && !!install && install.state !== "removed" && install.action !== "remove";
    return {
      key: key(target), target, label: skillTargetLabel(target), ...view,
      ...(canRemove ? { remove: { kind: "remove", skillId: item.skillId, targetId: target.targetId } } : {}),
      ...(lifecycle && removal ? { restore: { kind: "restore", skillId: item.skillId, targetId: target.targetId }, ...(retired ? { restoreBlocked: true } : {}) } : {}),
    };
  });
  const versions = lifecycle && maintain && !retired && item.currentReleaseId
    ? (item.releases ?? []).filter(release => release.releaseId !== item.currentReleaseId).slice(0, 5)
      .map(release => ({ label: `切换到 v${release.version}`, action: { kind: "rollback", skillId: item.skillId, releaseId: release.releaseId } as const }))
    : [];
  const track = lifecycle && maintain && !retired && upstream?.state === "available" ? [
    { label: "忽略本次更新", action: { kind: "track", skillId: item.skillId, upstreamReleaseId: upstream.releaseId, decision: "ignore" } as const },
    { label: `采用上游 v${upstream.version}`, action: { kind: "track", skillId: item.skillId, upstreamReleaseId: upstream.releaseId, decision: "adopt" } as const },
  ] : [];
  return { skillId: item.skillId, title: item.currentVersion ? `${item.name} · v${item.currentVersion}` : item.name, retired, notices, targets, versions, track };
}

const sameAction = (a: SkillLifecycleAction, b: SkillLifecycleAction) => platformCanonicalJson(a) === platformCanonicalJson(b);

export function skillActionAllowed(item: SkillSummary, accountId: string, action: SkillLifecycleAction, library = false): boolean {
  const row = skillResourceRow(item, accountId, true, library);
  const offered = [
    ...row.targets.flatMap(target => [target.remove, target.restoreBlocked ? undefined : target.restore]),
    ...row.versions.map(entry => entry.action), ...row.track.map(entry => entry.action),
  ];
  return offered.some(candidate => candidate !== undefined && sameAction(candidate, action));
}

export interface SkillConfirmationSummary {
  readonly title: string;
  readonly lines: readonly string[];
}

const ACTION_TITLE = { remove: "本机卸载", restore: "恢复", rollback: "切换版本", track: "上游更新" } as const;

/** Lines for the confirmation card. Every count comes from the Gateway preview diff. */
export function skillConfirmationSummary(action: SkillLifecycleAction, skillName: string, diff: SkillDiff, expiresAt: number): SkillConfirmationSummary {
  const lines: string[] = [];
  const title = action.kind === "track" ? (action.decision === "adopt" ? "采用上游" : "忽略本次更新") : ACTION_TITLE[action.kind];
  lines.push(`影响目标 · ${diff.targets?.length ? diff.targets.map(skillTargetLabel).join("、") : "无"}`);
  if (diff.before?.version || diff.after?.version) lines.push(`版本 · v${diff.before?.version ?? "—"} → v${diff.after?.version ?? "—"}`);
  if (diff.files.length) lines.push(`文件变更 · ${diff.files.length} 个`);
  if (diff.threeWay) lines.push(`三方比较 · 上游 ${diff.threeWay.theirs.length} 个文件，本地 ${diff.threeWay.ours.length} 个文件`);
  const at = new Date(expiresAt);
  lines.push(`有效至 ${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}:${String(at.getSeconds()).padStart(2, "0")}`);
  return { title: `${title} · ${skillName}`, lines };
}
