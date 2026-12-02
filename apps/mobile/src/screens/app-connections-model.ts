import type { AppConnection, AppConnectionRequest, AppConnectionResponse } from "@dsh-mobile/protocol";
import type { PlatformAccountFailure, PlatformAccountResult } from "../agent/platform-account.ts";

export type ConnectionList = Extract<AppConnectionResponse, { action: "list" }>;
export type ConnectionResources = Extract<AppConnectionResponse, { action: "resources" }>;
export type ConnectionBot = ConnectionList["bots"][number];
export type ConnectionBotTarget = Pick<ConnectionBot, "nodeId" | "botId" | "displayName">;
export type ConnectResult<Request extends AppConnectionRequest> = PlatformAccountResult<Extract<AppConnectionResponse, { action: Request["action"] }> | null>;

export function githubAuthorizationUrl(value: string): string | null {
  if (/[\s\\]/u.test(value)) return null;
  try {
    const url = new URL(value);
    return url.origin === "https://github.com" && url.pathname === "/login/oauth/authorize"
      && !url.username && !url.password && !url.hash ? url.href : null;
  } catch {
    return null;
  }
}

export function sameConnectionBot(left: Pick<ConnectionBot, "nodeId" | "botId">, right: Pick<ConnectionBot, "nodeId" | "botId">): boolean {
  return left.nodeId === right.nodeId && left.botId === right.botId;
}

export function connectionBotResources(connection: AppConnection, bot: ConnectionBot): readonly string[] {
  return connection.grants.find(grant => sameConnectionBot(grant, bot))?.resourceIds ?? [];
}

export function connectionFailure(failure: PlatformAccountFailure, operation: string): string {
  if (failure.error === "conflict") return "连接状态已变化，请刷新后重试。";
  if (failure.error === "not-logged-in" || failure.error === "unauthorized") return "登录已失效，请重新登录。";
  if (failure.error === "stale-generation") return "网络或登录状态已变化，请刷新后重试。";
  if (failure.status === 403) return "当前账号或手机没有执行该操作的权限。";
  if (failure.status === 404) return "连接或授权记录已不存在，请刷新。";
  if (failure.status === 429) return "请求过于频繁，请稍后重试。";
  return `${operation}未完成，请重试。`;
}
