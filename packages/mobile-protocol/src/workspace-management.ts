import { BridgeError } from "./errors.ts";
import { platformParseData } from "./platform-data.ts";
import { platformExact, platformInteger } from "./platform.ts";

/** Each method has its own capability. Only the authorized exclusive connection may negotiate these. */
export const WORKSPACE_MANAGEMENT_METHODS = [
  "workspace/management/get", "workspace/reorder", "workspace/rename/checked", "workspace/remove/checked",
  "workspace/operation/status", "workspace/archive/preview", "workspace/archive/commit", "workspace/archive/status",
] as const;
export type WorkspaceManagementMethod = typeof WORKSPACE_MANAGEMENT_METHODS[number];
export function isWorkspaceManagementMethod(value: unknown): value is WorkspaceManagementMethod {
  return WORKSPACE_MANAGEMENT_METHODS.some(method => value === method);
}

export const WORKSPACE_PROTECTION_REASONS = ["access", "active", "pending", "unknown", "worktree", "pinned"] as const;
export type WorkspaceProtectionReason = typeof WORKSPACE_PROTECTION_REASONS[number];
export const WORKSPACE_RECEIPT_PAGE_LIMIT = 50;

interface WorkspaceTarget { workspaceId: string }
interface WorkspaceOperation extends WorkspaceTarget { operationId: string }
export interface WorkspaceManagementMethodArgsMap {
  "workspace/management/get": WorkspaceTarget;
  "workspace/reorder": WorkspaceOperation & { orderRevision: string; beforeWorkspaceId?: string };
  "workspace/rename/checked": WorkspaceOperation & { revision: string; title: string };
  "workspace/remove/checked": WorkspaceOperation & { revision: string };
  "workspace/operation/status": WorkspaceOperation;
  "workspace/archive/preview": WorkspaceTarget & { includePinned: boolean };
  "workspace/archive/commit": WorkspaceOperation & { previewId: string; revision: string; includePinned: boolean };
  "workspace/archive/status": WorkspaceOperation & { cursor?: string; limit?: number };
}

export interface WorkspaceManagementValue extends WorkspaceTarget {
  title: string;
  workspaceIds: string[];
  revision: string;
  orderRevision: string;
  actions: { reorder: boolean; rename: boolean; remove: boolean; preview: boolean; archive: boolean };
  removeImpact: { complete: boolean; total: number; unarchived: number; blockedBy: WorkspaceProtectionReason[] };
}

export interface WorkspaceArchivePreview extends WorkspaceTarget {
  includePinned: boolean;
  revision: string;
  complete: boolean;
  unarchived: number;
  eligible: number;
  skippedByReason: Partial<Record<WorkspaceProtectionReason, number>>;
  previewId?: string;
  expiresAt?: number;
}

export interface WorkspaceArchiveReceipt extends WorkspaceOperation {
  state: "accepted" | "running" | "needs_check" | "partial" | "completed";
  unarchivedAtPreview: number;
  counts: { archived: number; skipped: number; failed: number; unknown: number; remaining: number };
  items: WorkspaceArchiveItem[];
  nextCursor?: string;
}

export interface WorkspaceArchiveItem {
  sessionId: string;
  result: keyof WorkspaceArchiveReceipt["counts"];
  reason?: WorkspaceProtectionReason | "changed" | "receipt_missing" | "failed" | "revoked";
}

type WorkspaceChange = WorkspaceOperation & { state: "completed" } & (
  | { action: "reorder"; workspaceIds: string[]; orderRevision: string }
  | { action: "rename"; revision: string }
  | { action: "remove"; removed: true }
);
export type WorkspaceOperationStatus = WorkspaceChange | (WorkspaceOperation & {
  action: WorkspaceChange["action"];
  state: "unknown" | "failed" | "running";
});

export interface WorkspaceManagementMethodValueMap {
  "workspace/management/get": WorkspaceManagementValue;
  "workspace/reorder": Extract<WorkspaceChange, { action: "reorder" }>;
  "workspace/rename/checked": Extract<WorkspaceChange, { action: "rename" }>;
  "workspace/remove/checked": Extract<WorkspaceChange, { action: "remove" }>;
  "workspace/operation/status": WorkspaceOperationStatus;
  "workspace/archive/preview": WorkspaceArchivePreview;
  "workspace/archive/commit": WorkspaceArchiveReceipt;
  "workspace/archive/status": WorkspaceArchiveReceipt;
}

export function isWorkspaceDisplayName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256 && value.trim() === value
    && !/[\p{Cc}\p{Cs}]/u.test(value);
}
export function isWorkspaceOperationId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

type Check = (value: unknown) => boolean;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const id = (value: unknown) => isWorkspaceDisplayName(value) && !/[\s/\\]/u.test(value);
const flag = (value: unknown) => typeof value === "boolean";
const positive = (value: unknown): value is number => typeof value === "number" && platformInteger(value) && value > 0;
const cursor = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_.:-]{1,1024}$/.test(value);
const target = { workspaceId: id };
const operation = { ...target, operationId: isWorkspaceOperationId };
const oneOf = (values: readonly string[]): Check => value => typeof value === "string" && values.includes(value);
const unique = (values: unknown, check: Check) => Array.isArray(values) && values.every(check) && new Set(values).size === values.length;

export function parseWorkspaceManagementArgs<M extends WorkspaceManagementMethod>(
  method: M, raw: unknown,
): WorkspaceManagementMethodArgsMap[M] {
  const args = platformParseData<WorkspaceManagementMethodArgsMap[M]>(raw, value => {
    if (!record(value)) return false;
    switch (method) {
      case "workspace/management/get": return platformExact(value, target);
      case "workspace/reorder": return platformExact(value, {
        ...operation, orderRevision: id, ...(Object.hasOwn(value, "beforeWorkspaceId") ? { beforeWorkspaceId: id } : {}),
      }) && value.beforeWorkspaceId !== value.workspaceId;
      case "workspace/rename/checked": return platformExact(value, { ...operation, revision: id, title: isWorkspaceDisplayName });
      case "workspace/remove/checked": return platformExact(value, { ...operation, revision: id });
      case "workspace/operation/status": return platformExact(value, operation);
      case "workspace/archive/preview": return platformExact(value, { ...target, includePinned: flag });
      case "workspace/archive/commit": return platformExact(value, { ...operation, previewId: id, revision: id, includePinned: flag });
      case "workspace/archive/status": return platformExact(value, {
        ...operation, ...(Object.hasOwn(value, "cursor") ? { cursor } : {}),
        ...(Object.hasOwn(value, "limit") ? { limit: n => positive(n) && n <= WORKSPACE_RECEIPT_PAGE_LIMIT } : {}),
      });
      default: return false;
    }
  });
  if (!args) throw new BridgeError("protocol/args-invalid", "invalid workspace management request");
  return args;
}

const protection = oneOf(WORKSPACE_PROTECTION_REASONS);
const orderFor = (workspaceId: unknown): Check => ids => Array.isArray(ids) && unique(ids, id) && ids.includes(workspaceId);

function management(value: Record<string, unknown>): boolean {
  const { actions, removeImpact } = value;
  return record(actions) && record(removeImpact) && platformExact(value, {
    ...target, revision: id, title: isWorkspaceDisplayName, workspaceIds: orderFor(value.workspaceId), orderRevision: id,
    actions: v => platformExact(v, { reorder: flag, rename: flag, remove: flag, preview: flag, archive: flag }),
    removeImpact: v => platformExact(v, {
      complete: flag, total: platformInteger, unarchived: platformInteger, blockedBy: reasons => unique(reasons, protection),
    }),
  }) && Number(removeImpact.unarchived) <= Number(removeImpact.total)
    && (!actions.archive || actions.preview === true)
    && (!actions.remove || (removeImpact.complete === true && Array.isArray(removeImpact.blockedBy) && !removeImpact.blockedBy.length));
}

function preview(value: Record<string, unknown>): boolean {
  const hasTicket = Object.hasOwn(value, "previewId");
  if (!platformExact(value, {
    ...target, includePinned: flag, revision: id, complete: flag, unarchived: platformInteger, eligible: platformInteger,
    skippedByReason: v => record(v) && Object.entries(v).every(([key, count]) => protection(key) && platformInteger(count)),
    ...(hasTicket ? { previewId: id, expiresAt: positive } : {}),
  }) || !record(value.skippedByReason)) return false;
  const skipped = Object.values(value.skippedByReason).reduce<number>((sum, n) => sum + Number(n), 0);
  return skipped + Number(value.eligible) === value.unarchived && !(value.includePinned && value.skippedByReason.pinned)
    && (!hasTicket || (value.complete === true && positive(value.eligible)));
}

function change(value: Record<string, unknown>, action?: WorkspaceChange["action"]): boolean {
  const completed = { ...operation, state: (v: unknown) => v === "completed", action: (v: unknown) => v === value.action };
  if (action !== undefined && value.action !== action) return false;
  if (action === undefined && value.state !== "completed") return platformExact(value, {
    ...operation, action: oneOf(["rename", "reorder", "remove"]), state: oneOf(["unknown", "failed", "running"]),
  });
  switch (value.action) {
    case "rename": return platformExact(value, { ...completed, revision: id });
    case "remove": return platformExact(value, { ...completed, removed: v => v === true });
    case "reorder": return platformExact(value, { ...completed, workspaceIds: orderFor(value.workspaceId), orderRevision: id });
    default: return false;
  }
}

const resultCounts = { archived: platformInteger, skipped: platformInteger, failed: platformInteger, unknown: platformInteger, remaining: platformInteger };
const itemResult = oneOf(Object.keys(resultCounts));
const reason = oneOf([...WORKSPACE_PROTECTION_REASONS, "changed", "receipt_missing", "failed", "revoked"]);
function archiveItem(value: unknown): value is WorkspaceArchiveItem {
  return record(value) && platformExact(value, {
    sessionId: id, result: itemResult,
    ...(value.result !== "archived" && Object.hasOwn(value, "reason") ? { reason } : {}),
  });
}

function receiptShape(value: unknown): value is WorkspaceArchiveReceipt {
  return record(value) && platformExact(value, {
    ...operation, state: oneOf(["accepted", "running", "needs_check", "partial", "completed"]),
    unarchivedAtPreview: positive, counts: v => platformExact(v, resultCounts),
    items: v => Array.isArray(v) && v.length <= WORKSPACE_RECEIPT_PAGE_LIMIT && v.every(archiveItem),
    ...(Object.hasOwn(value, "nextCursor") ? { nextCursor: cursor } : {}),
  });
}

function receipt(value: unknown): value is WorkspaceArchiveReceipt {
  if (!receiptShape(value)) return false;
  const { counts, items, state, unarchivedAtPreview, nextCursor } = value;
  if (Object.values(counts).reduce((sum, n) => sum + n, 0) !== unarchivedAtPreview
    || (nextCursor && (!items.length || items.length >= unarchivedAtPreview))
    || new Set(items.map(item => item.sessionId)).size !== items.length) return false;
  const available = { ...counts };
  for (const item of items) if (--available[item.result] < 0) return false;
  switch (state) {
    case "completed": return counts.archived > 0 && !counts.failed && !counts.unknown && !counts.remaining;
    case "partial": return !counts.unknown && (counts.failed > 0 || counts.remaining > 0 || counts.skipped > 0);
    case "needs_check": return counts.unknown > 0;
    case "accepted": return !counts.archived && !counts.failed && !counts.unknown && counts.remaining > 0;
    case "running": return counts.remaining > 0 || counts.unknown > 0;
  }
}

/** Supply the original request at the consumer boundary to reject replies for another target, intent or page. */
export function parseWorkspaceManagementValue<M extends WorkspaceManagementMethod>(
  method: M, raw: unknown, args?: WorkspaceManagementMethodArgsMap[M],
): WorkspaceManagementMethodValueMap[M] {
  const value = platformParseData<WorkspaceManagementMethodValueMap[M]>(raw, result => {
    if (!record(result) || (args && (result.workspaceId !== args.workspaceId
      || ("operationId" in args && result.operationId !== args.operationId)))) return false;
    switch (method) {
      case "workspace/management/get": return management(result);
      case "workspace/reorder": return change(result, "reorder") && (!args || (Array.isArray(result.workspaceIds)
        && result.workspaceIds[result.workspaceIds.indexOf(args.workspaceId) + 1] === ("beforeWorkspaceId" in args ? args.beforeWorkspaceId : undefined)));
      case "workspace/rename/checked": return change(result, "rename");
      case "workspace/remove/checked": return change(result, "remove");
      case "workspace/operation/status": return change(result);
      case "workspace/archive/preview": return preview(result) && (!args || ("includePinned" in args && result.includePinned === args.includePinned));
      case "workspace/archive/commit": return receipt(result);
      case "workspace/archive/status": return receipt(result) && (!args || (
        (!("limit" in args) || (args.limit !== undefined && result.items.length <= args.limit))
        && (!("cursor" in args) || result.nextCursor !== args.cursor)));
      default: return false;
    }
  });
  if (!value) throw new BridgeError("protocol/bad-frame", "invalid workspace management reply");
  return value;
}
