import {
  b64urlEncode,
  type BotConnectorAccessRow,
  type BotConnectorChangeRequest,
  type BotConnectorMemberRow,
  type BotConnectorOperationResult,
  type BotConnectorPolicy,
  type BotConnectorTarget,
  type BotContextV1,
} from "@dsh-mobile/protocol";
import type { BotStore } from "./bot-store.ts";

export type CalendarPermissionMode = "disabled" | "read" | "write";

export interface PendingConnectorSettingOp {
  readonly accountId: string;
  readonly nodeId: string;
  readonly target: BotConnectorTarget;
  readonly operationId: string;
  readonly revision: number;
  readonly updatedAt: number;
}

const pendingOpsByScope = new Map<string, PendingConnectorSettingOp>();

function scopeKey(accountId: string, nodeId: string, target: BotConnectorTarget): string {
  return JSON.stringify([accountId, nodeId, target.app, target.instance]);
}

export function createConnectorOperationId(): string {
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return `op_${b64urlEncode(bytes)}`;
}

export function rememberPendingConnectorOp(op: PendingConnectorSettingOp): void {
  pendingOpsByScope.set(scopeKey(op.accountId, op.nodeId, op.target), op);
}

export function getPendingConnectorOp(
  accountId: string,
  nodeId: string,
  target: BotConnectorTarget,
): PendingConnectorSettingOp | null {
  return pendingOpsByScope.get(scopeKey(accountId, nodeId, target)) ?? null;
}

export function clearPendingConnectorOp(accountId: string, nodeId: string, target: BotConnectorTarget): void {
  pendingOpsByScope.delete(scopeKey(accountId, nodeId, target));
}

export function clearPendingConnectorOpsForOtherAccounts(accountId: string): void {
  for (const [key, op] of pendingOpsByScope) {
    if (op.accountId !== accountId) pendingOpsByScope.delete(key);
  }
}

export function calendarModeOf(policy: BotConnectorPolicy): {
  readonly mode: CalendarPermissionMode;
  readonly allowDelete: boolean;
  readonly groupRead: boolean;
  readonly scheduleRead: boolean;
} {
  const actions = new Set(policy.actions);
  const hasWrite = actions.has("create_event") || actions.has("update_event");
  const hasRead = actions.has("search") || actions.has("read");
  const mode: CalendarPermissionMode = hasWrite ? "write" : hasRead ? "read" : "disabled";
  return {
    mode,
    allowDelete: mode === "write" && actions.has("delete_event"),
    groupRead: mode !== "disabled" && policy.groupRead,
    scheduleRead: mode !== "disabled" && policy.scheduleRead,
  };
}

export function buildCalendarPolicy(input: {
  readonly mode: CalendarPermissionMode;
  readonly allowDelete: boolean;
  readonly groupRead: boolean;
  readonly scheduleRead: boolean;
}): BotConnectorPolicy {
  if (input.mode === "disabled") {
    return {
      service: "calendar",
      actions: [],
      resource: { kind: "primary" },
      groupRead: false,
      scheduleRead: false,
    };
  }
  const actions = input.mode === "read"
    ? ["search", "read"]
    : input.allowDelete
      ? ["search", "read", "create_event", "update_event", "delete_event"]
      : ["search", "read", "create_event", "update_event"];
  return {
    service: "calendar",
    actions,
    resource: { kind: "primary" },
    groupRead: input.groupRead,
    scheduleRead: input.scheduleRead,
  };
}

export function calendarModeLabel(mode: CalendarPermissionMode): string {
  switch (mode) {
    case "disabled": return "不允许";
    case "read": return "仅查看";
    case "write": return "修改前询问";
  }
}

export function formatPolicySummary(policy: BotConnectorPolicy): string {
  if (policy.service === "calendar") {
    const state = calendarModeOf(policy);
    if (state.mode === "disabled") return "不允许";
    if (state.mode === "read") return "仅查看";
    return state.allowDelete ? "修改与删除前询问" : "修改前询问";
  }
  if (policy.actions.length === 0) return "未开放";
  const hasWrite = policy.actions.some(a => !["list_folders", "list", "search", "read", "view"].includes(a));
  return hasWrite ? "写入前询问" : "仅查看";
}

export async function listAllAccessRows(
  store: BotStore,
  context: BotContextV1,
  view: { readonly view: "apps" } | { readonly view: "bot"; readonly botId: string },
  signal?: AbortSignal,
): Promise<readonly BotConnectorAccessRow[]> {
  const rows: BotConnectorAccessRow[] = [];
  let cursor: string | undefined;
  let snapshotRevision: string | undefined;
  for (let page = 0; page < 10; page++) {
    const res = await store.connectorAccess(
      context,
      view.view === "apps"
        ? { schemaVersion: 1, action: "list", view: "apps", ...(cursor ? { cursor } : {}), limit: 50 }
        : { schemaVersion: 1, action: "list", view: "bot", botId: view.botId, ...(cursor ? { cursor } : {}), limit: 50 },
      signal,
    );
    if (res.action !== "list") break;
    if (snapshotRevision && res.snapshotRevision !== snapshotRevision) {
      // Snapshot drifted mid-pagination: restart cleanly once from page 0.
      rows.length = 0;
      cursor = undefined;
      snapshotRevision = undefined;
      continue;
    }
    snapshotRevision = res.snapshotRevision;
    rows.push(...(res.items as readonly BotConnectorAccessRow[]));
    if (!res.nextCursor) break;
    cursor = res.nextCursor;
  }
  return rows;
}

export async function listAllMemberRows(
  store: BotStore,
  context: BotContextV1,
  target: BotConnectorTarget,
  service: string,
  signal?: AbortSignal,
): Promise<readonly BotConnectorMemberRow[]> {
  const rows: BotConnectorMemberRow[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const res = await store.connectorAccess(
      context,
      { schemaVersion: 1, action: "list", view: "members", target, service, ...(cursor ? { cursor } : {}), limit: 50 },
      signal,
    );
    if (res.action !== "list") break;
    rows.push(...(res.items as readonly BotConnectorMemberRow[]));
    if (!res.nextCursor) break;
    cursor = res.nextCursor;
  }
  return rows;
}

export async function previewAndApplyConnectorChange(
  store: BotStore,
  context: BotContextV1,
  input: {
    readonly target: BotConnectorTarget;
    readonly expectedRevision: number;
    readonly change: BotConnectorChangeRequest;
    readonly operationId?: string;
  },
  signal?: AbortSignal,
): Promise<{
  readonly preview: Extract<Awaited<ReturnType<BotStore["connectorAccess"]>>, { action: "preview" }>;
  readonly applied: BotConnectorOperationResult;
}> {
  const preview = await store.connectorAccess(
    context,
    {
      schemaVersion: 1,
      action: "preview",
      target: input.target,
      expectedRevision: input.expectedRevision,
      change: input.change,
    },
    signal,
  );
  if (preview.action !== "preview") throw new Error("Unexpected connector preview response");
  const operationId = input.operationId ?? createConnectorOperationId();
  rememberPendingConnectorOp({
    accountId: context.accountId,
    nodeId: context.nodeId,
    target: input.target,
    operationId,
    revision: preview.revision,
    updatedAt: Date.now(),
  });
  const applied = await store.connectorAccess(
    context,
    {
      schemaVersion: 1,
      action: "apply",
      previewId: preview.previewId,
      expectedRevision: preview.revision,
      operationId,
    },
    signal,
  );
  if (applied.action !== "apply") throw new Error("Unexpected connector apply response");
  if (applied.state === "applied" || applied.state === "cancelled" || applied.state === "failed" || applied.state === "expired") {
    clearPendingConnectorOp(context.accountId, context.nodeId, input.target);
  }
  return { preview, applied };
}
