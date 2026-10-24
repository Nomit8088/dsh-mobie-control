/**
 * Deliverable workspace gate (protocol §5.11, threat-model plan §4).
 *
 * The host reports `inWorkspace` as `ctx.fs.contains(workspaceRoot, target)`.
 * It is OPTIONAL in the protocol: the bridge omits it whenever the containment
 * answer cannot be computed (no resolvable workspace root, unsupported path
 * form). A missing field therefore means UNKNOWN — never "inside".
 *
 * Fail-closed rule: anything that is not an explicit `true` must be confirmed
 * by the user before a byte leaves the host. Treating "unknown" as "inside"
 * silently downloaded files whose location the phone could not vouch for.
 */

/** Why the download needs confirmation. */
export type WorkspaceRisk = "outside" | "unknown";

export interface WorkspaceMeta {
  inWorkspace?: boolean;
}

/**
 * True when the deliverable must pass the explicit confirmation gate.
 * Fail-closed: only an explicit `true` skips the gate.
 */
export function needsWorkspaceConfirmation(meta: WorkspaceMeta): boolean {
  return meta.inWorkspace !== true;
}

/** Distinguishes "proven outside the workspace" from "unproven" for the copy. */
export function workspaceRiskOf(meta: WorkspaceMeta): WorkspaceRisk {
  return meta.inWorkspace === false ? "outside" : "unknown";
}

/** Alert/body title for a confirmed-risky download. */
export function workspaceConfirmationTitle(risk: WorkspaceRisk): string {
  return risk === "outside" ? "该文件位于会话工作区之外" : "无法确认该文件在工作区内";
}

/** Inline phase text shown while the confirmation is pending. */
export function workspaceConfirmationHint(risk: WorkspaceRisk): string {
  return risk === "outside"
    ? "该文件位于会话工作区之外，等待确认…"
    : "无法确认该文件是否位于会话工作区内，等待确认…";
}
