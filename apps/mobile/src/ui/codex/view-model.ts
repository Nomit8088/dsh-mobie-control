/**
 * Pure view-model helpers for the ChatGPT-style control surface.
 *
 * Kept free of React / React Native imports (like `store/logic.ts`) so the
 * presentation decisions — chip state, scope filtering, session search, empty
 * copy and composer placeholder — can be unit tested with `node --test`.
 */
import type { SessionSummary } from "@dsh-mobile/protocol";

import type { ConnectionPhase } from "../../contracts/host.ts";
import { sessionTitle } from "../../store/logic.ts";
import type { WorkspaceActivity } from "../../store/workspaces.ts";

export type ChipState = "online" | "reconnecting" | "offline" | "revoked";

export interface DeviceChipModel {
  id: string;
  label: string;
  scope: "host";
  selected: boolean;
  state: ChipState;
}

export interface HostChipSource {
  hostId: string;
  hostName: string;
  revoked: boolean;
  /** Gateway presence for a host that is not the active connection. */
  online?: boolean;
  revokedReason?: string;
}

/** Connection state as shown by the coloured dot inside a host chip. */
export function chipStateFor(phase: ConnectionPhase, options: { isCurrentHost: boolean; revoked: boolean }): ChipState {
  if (options.revoked) return "revoked";
  if (!options.isCurrentHost) return "offline";
  switch (phase.kind) {
    case "ready":
      return "online";
    case "connecting":
    case "handshaking":
    case "reconnecting":
      return "reconnecting";
    default:
      return "offline";
  }
}

/** Each chip selects one computer; the store owns the selected host. */
export function buildDeviceChips(
  hosts: ReadonlyArray<HostChipSource>,
  options: { currentHostId: string | null; phase: ConnectionPhase },
): DeviceChipModel[] {
  return hosts.map((host) => ({
      id: host.hostId,
      label: host.hostName.toUpperCase(),
      scope: "host" as const,
      selected: options.currentHostId === host.hostId,
      state: host.revoked ? "revoked" as const : host.hostId !== options.currentHostId && host.online === true
        ? "online" as const
        : chipStateFor(options.phase, {
            isCurrentHost: host.hostId === options.currentHostId,
            revoked: host.revoked,
          }),
    }));
}

export interface HostConnectionCard {
  title: string;
  description: string;
  busy: boolean;
  actionLabel?: string;
}

/** One status card owns progress and retry for the selected computer. */
export function hostConnectionCard(
  phase: ConnectionPhase,
  host: Pick<HostChipSource, "hostName" | "revoked" | "revokedReason">,
): HostConnectionCard | null {
  const name = host.hostName.toUpperCase();
  if (host.revoked || phase.kind === "revoked") {
    return {
      title: `需要重新配对 · ${name}`,
      description: host.revokedReason ?? (phase.kind === "revoked" ? phase.reason : "这台电脑的授权已失效。"),
      busy: false,
      actionLabel: "重新配对",
    };
  }
  switch (phase.kind) {
    case "ready":
      return null;
    case "connecting":
      return { title: `正在连接 · ${name}`, description: "正在建立连接，请稍候。", busy: true };
    case "handshaking":
      return { title: `正在认证 · ${name}`, description: "正在进行安全认证，通过后会自动加载会话。", busy: true };
    case "reconnecting":
      return {
        title: `等待重连 · ${name}`,
        description: "连接已中断，正在自动重试。也可以立即重连。",
        busy: false,
        actionLabel: "立即重连",
      };
    case "fatal":
      return {
        title: `连接失败 · ${name}`,
        description: phase.message.length > 0 ? phase.message : "请检查电脑上的 DSH、桥接插件和网络连接后重试。",
        busy: false,
        actionLabel: "重试连接",
      };
    case "offline":
      return { title: `未连接 · ${name}`, description: "连接这台电脑后，即可查看它的会话。", busy: false, actionLabel: "连接电脑" };
  }
}

/**
 * Local search over the loaded page.
 *
 * The authoritative search runs on the host (protocol §5.8.5), so a host that
 * supports it already returns only matching rows. This local pass is the
 * fallback for an older host, and it also narrows a page that a host searched
 * by title only. Matching the session id keeps an untitled but existing session
 * findable by its id.
 */
/** Button under the connection card. Revoked hosts keep the pairing action instead. */
export function connectionHoldAction(phase: ConnectionPhase, revoked = false): "stop" | "reconnect" | null {
  if (revoked || phase.kind === "revoked" || phase.kind === "ready") return null;
  if (phase.kind === "connecting" || phase.kind === "handshaking" || phase.kind === "reconnecting") return "stop";
  if (phase.kind === "offline" || phase.kind === "fatal") return "reconnect";
  return null;
}

export function filterSessions(sessions: ReadonlyArray<SessionSummary>, query: string): SessionSummary[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return [...sessions];
  return sessions.filter(
    (session) =>
      sessionTitle(session).toLowerCase().includes(needle) ||
      session.sessionId.toLowerCase().includes(needle) ||
      (session.cwd ?? "").toLowerCase().includes(needle),
  );
}

/**
 * Copy shown when a host is reachable but has no sessions yet.
 */
export function emptySessionCopy(hostName: string | undefined): string {
  if (hostName === undefined) return "电脑端暂无会话。";
  return `「${hostName}」上暂无会话，点击右上角新建，或在下方直接发送指令。`;
}

/**
 * The session count line.
 *
 * A host that serves the whole list shows a plain count. A paged host reports
 * the scope total, so the line says how many of them are on screen — claiming
 * "372 sessions" while showing 50 would be a lie the user can count.
 */
export function sessionCountLabel(visible: number, total: number): string {
  if (total > visible) return `会话 · ${String(visible)} / ${String(total)}`;
  return `会话 · ${String(visible)}`;
}

/**
 * Composer placeholder.
 *
 * Empty while connected: the capsule already sits under a visible send control
 * and the input carries its own accessibility label, so a prompt phrase inside
 * the box is noise. Offline keeps the message, because there the reason you
 * cannot type is worth stating.
 */
export function composerPlaceholder(phase: ConnectionPhase): string {
  return phase.kind === "ready" ? "" : "连接电脑后可发送指令";
}

/** Headline count line under the session section, e.g. "1 运行中". */
export function runningSummary(sessions: ReadonlyArray<SessionSummary>): string | undefined {
  const running = sessions.filter((session) => session.running === true).length;
  return running === 0 ? undefined : `${String(running)} 运行中`;
}

/**
 * Chip labels for one workspace's activity, in reading order.
 *
 * Zero counts are omitted entirely: a 「0 运行中」 chip on every idle workspace
 * would be noise on a picker whose job is to answer "where is the work?". The
 * running figure is dropped when the host cannot report it (`undefined`), while
 * a pending count of zero is a real fact and simply draws no chip.
 */
export function workspaceActivityBadges(activity: WorkspaceActivity): string[] {
  const labels: string[] = [];
  if (activity.running !== undefined && activity.running > 0) labels.push(`${String(activity.running)} 运行中`);
  if (activity.pending > 0) labels.push(`${String(activity.pending)} 待审批`);
  return labels;
}

/**
 * Spoken form of {@link workspaceActivityBadges} for one sheet row.
 *
 * `undefined` when there is nothing to announce, so the row's accessibility
 * label keeps its plain shape instead of gaining a dangling comma.
 */
export function workspaceActivityLabel(activity: WorkspaceActivity): string | undefined {
  const labels = workspaceActivityBadges(activity);
  return labels.length === 0 ? undefined : labels.join("，");
}

/** Shorten a working directory for one-line metadata ("…/dsh-mobie-control"). */
export function shortDir(cwd: string): string {
  const parts = cwd.split(/[\\/]/).filter((part) => part.length > 0);
  if (parts.length <= 2) return cwd;
  return `…/${parts.slice(-2).join("/")}`;
}
