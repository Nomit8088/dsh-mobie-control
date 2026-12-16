import {
  parseBotDshGrantRequest,
  type BotDshDispatchReceipt,
  type BotDshHostsDirectory,
  type BotPendingConfirmation,
} from "@dsh-mobile/protocol";

export function canShowBotDshHosts(
  directory: BotDshHostsDirectory | null,
  options: { current: boolean; hasBotTarget: boolean; botAuthorized: boolean; activeNodeId?: string },
): directory is BotDshHostsDirectory {
  return directory !== null && directory.hosts.length > 0 && options.current
    && (!options.hasBotTarget || options.botAuthorized)
    && (options.activeNodeId === undefined || directory.nodeId === options.activeNodeId);
}

export function botDshGrantChange(directory: BotDshHostsDirectory, hostId: string, enabled: boolean, registrationId: string) {
  const host = directory.hosts.find(item => item.hostId === hostId);
  if (!host || (host.status === "enabled") === enabled) return null;
  return parseBotDshGrantRequest({ nodeId: directory.nodeId, hostId, enabled, expectedRevision: host.revision, registrationId });
}

export function isBotDshTool(name: string): boolean {
  return name.startsWith("bot_dsh_");
}

export function isBotDshWriteTool(name: string): boolean {
  return name === "bot_dsh_dispatch" || name === "bot_dsh_stop";
}

export function botDshApprovalTarget(confirmation: BotPendingConfirmation) {
  const args = confirmation.argsPreview;
  if (!args) return null;
  const { action, hostId, hostName, workspaceName, sessionId, sessionName, instruction } = args;
  if (confirmation.toolName === "bot_dsh_stop" ? action !== "stop"
    : confirmation.toolName !== "bot_dsh_dispatch" || (action !== "create_and_send" && action !== "send_to_session")) return null;
  if (typeof hostId !== "string" || !/^h_[0-9a-f]{32}$/u.test(hostId)
    || typeof hostName !== "string" || !hostName.trim()
    || typeof workspaceName !== "string" || !workspaceName.trim()
    || (action !== "create_and_send" && (typeof sessionId !== "string" || !sessionId.trim()))) return null;
  return {
    action, hostId, hostName, workspaceName,
    sessionId: typeof sessionId === "string" ? sessionId : undefined,
    sessionName: typeof sessionName === "string" ? sessionName : undefined,
    instruction: typeof instruction === "string" ? instruction : undefined,
  };
}

export async function openBotDshReceipt(
  business: Pick<import("./platform-business.ts").PlatformBusinessStore, "openHostSession" | "getSnapshot">,
  receipt: BotDshDispatchReceipt,
  registrationId: string,
  isCurrent: () => boolean,
  options?: { readonly interactionKey?: string },
): Promise<"opened" | "unavailable" | "stale"> {
  if (!isCurrent()) return "stale";
  const result = await business.openHostSession({
    hostId: receipt.hostId,
    displayName: receipt.hostName,
    sessionId: receipt.sessionId,
    registrationId,
    ...(options?.interactionKey ? { interactionKey: options.interactionKey } : {}),
  }, isCurrent);
  if (!isCurrent()) return "stale";
  const state = business.getSnapshot();
  return result.ok && state.active?.hostId === receipt.hostId && state.active.registrationId === registrationId
    && state.sessionId === receipt.sessionId ? "opened" : "unavailable";
}
