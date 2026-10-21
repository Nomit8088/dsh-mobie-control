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

export type ChipState = "online" | "reconnecting" | "offline" | "revoked";

export interface DeviceChipModel {
  id: string;
  label: string;
  scope: "all" | "host";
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

/**
 * Chips are "全部" first, then every non-revoked host uppercased — exactly the
 * rail shown in the reference screenshot ("全部", "● NOMIT", "● DAISY", "+").
 */
export function buildDeviceChips(
  hosts: ReadonlyArray<HostChipSource>,
  options: { scope: string; currentHostId: string | null; phase: ConnectionPhase },
): DeviceChipModel[] {
  const all: DeviceChipModel = {
    id: "all",
    label: "全部",
    scope: "all",
    selected: options.scope === "all",
    state: options.phase.kind === "ready" ? "online" : "offline",
  };
  const perHost = hosts
    .filter((host) => !host.revoked)
    .map((host) => ({
      id: host.hostId,
      label: host.hostName.toUpperCase(),
      scope: "host" as const,
      selected: options.scope === host.hostId,
      state: host.hostId !== options.currentHostId && host.online === true
        ? "online" as const
        : chipStateFor(options.phase, {
            isCurrentHost: host.hostId === options.currentHostId,
            revoked: false,
          }),
    }));
  return [all, ...perHost];
}

/** Search over session title and working directory (case-insensitive). */
export function filterSessions(sessions: ReadonlyArray<SessionSummary>, query: string): SessionSummary[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return [...sessions];
  return sessions.filter(
    (session) =>
      sessionTitle(session).toLowerCase().includes(needle) || (session.cwd ?? "").toLowerCase().includes(needle),
  );
}

/** Copy shown when a host is reachable but has no sessions yet. */
export function emptySessionCopy(hostName: string | undefined): string {
  if (hostName === undefined) return "电脑端暂无会话。";
  return `「${hostName}」上暂无会话，点击右上角新建，或在下方直接发送指令。`;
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

/** Shorten a working directory for one-line metadata ("…/dsh-mobie-control"). */
export function shortDir(cwd: string): string {
  const parts = cwd.split(/[\\/]/).filter((part) => part.length > 0);
  if (parts.length <= 2) return cwd;
  return `…/${parts.slice(-2).join("/")}`;
}
