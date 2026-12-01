/**
 * Pure two-layer admission policy (ADR-6):
 *  - Layer 1 (Global admission): checks ONLY phone registration status
 *    (`unregistered / pending / blocked / approved`). As soon as the phone
 *    registration is approved & enabled, the user enters `AuthorizedShell` and
 *    `PlatformHomeScreen` immediately and `BootSplash` finishes waiting.
 *  - Layer 2 (Workbench on-demand overlay): Tailscale overlay (`enrolling`,
 *    `reporting`, `ready`, `retrying`) runs only when the account owns >=1
 *    authorized DSH instance or cached workbench state, and never blocks entry
 *    to Bots or Local Assistant.
 *
 * Free of React Native imports so `node --test` verifies it directly.
 */
import type { PlatformOverlayState } from "./platform-overlay.ts";

export const PLATFORM_ADMISSION_PROGRESS: Record<
  PlatformOverlayState,
  {
    readonly title: string;
    readonly detail?: string;
    readonly indicator: "progress" | "textSecondary" | "warn" | "danger" | "online";
  }
> = {
  idle: { title: "正在查询手机登记", indicator: "progress" },
  unregistered: { title: "尚未登记", detail: "登记此手机后，管理员可以为你分配 Bots 或工作台实例。", indicator: "textSecondary" },
  pending: { title: "等待管理员审核", detail: "登记已提交。审核通过后，Cetus 会自动进入首页。", indicator: "warn" },
  blocked: { title: "手机暂时无法接入", detail: "请联系管理员核对登记和网络状态。", indicator: "danger" },
  approved: { title: "手机已获批", indicator: "online" },
  enrolling: { title: "正在连接托管网络", indicator: "progress" },
  reporting: { title: "正在确认网络节点", indicator: "progress" },
  ready: { title: "手机已就绪", indicator: "online" },
  retrying: { title: "正在重试接入", detail: "暂时无法确认接入状态。", indicator: "progress" },
};

/**
 * Layer-1 gate: returns true as soon as phone registration is approved (even if
 * Layer-2 Tailscale overlay is idle/enrolling/reporting/retrying), or when a prior
 * local cache exists during cold-start recheck.
 */
export function canResumePlatformHome(
  phase: PlatformOverlayState,
  hasPriorConnection: boolean,
  hasApprovedRegistration = false,
): boolean {
  return (
    phase === "approved" ||
    phase === "ready" ||
    phase === "enrolling" ||
    phase === "reporting" ||
    (hasApprovedRegistration && phase === "retrying") ||
    (hasPriorConnection && (phase === "idle" || phase === "retrying"))
  );
}

/**
 * BootSplash status string. Returns `null` immediately once Layer-1 admission
 * allows entering the home screen (never holds BootSplash waiting for Tailscale).
 */
export function platformStartupProgress(
  phase: PlatformOverlayState,
  hasPriorConnection: boolean,
  hasApprovedRegistration = false,
): string | null {
  if (canResumePlatformHome(phase, hasPriorConnection, hasApprovedRegistration)) return null;
  return phase === "idle" ? PLATFORM_ADMISSION_PROGRESS[phase].title : null;
}

/**
 * Layer-2 decision: Tailscale overlay is required ONLY when the account has at least
 * one authorized DSH workbench instance, cached workbench host, or persisted DSH scope.
 * Pure Bot users (0 DSH instances, 0 cached hosts) return `false` and never call
 * `POST /api/v1/overlay/enroll` or start embedded Tailscale.
 */
export function shouldActivateWorkbenchOverlay(input: {
  readonly authorizedHostCount: number;
  readonly cachedHostCount: number;
  readonly hasActiveScope: boolean;
}): boolean {
  return input.authorizedHostCount > 0 || input.cachedHostCount > 0 || input.hasActiveScope;
}
