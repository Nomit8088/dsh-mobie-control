import {
  b64urlEncode,
  BotError,
  type BotConnectorAccessResponse,
  type BotConnectorAccessRow,
  type BotConnectorChangeSnapshot,
  type BotConnectorMemberRow,
  type BotConnectorOperationResult,
  type BotConnectorPolicy,
  type BotConnectorTarget,
  type BotContextV1,
} from "@dsh-mobile/protocol";
import type { KeyValueStore } from "../contracts/storage.ts";
import type { BotStore } from "./bot-store.ts";

export type CalendarPermissionMode = "disabled" | "read" | "write";
export type ConnectorOpStorage = Pick<KeyValueStore, "get" | "set" | "delete">;

export const CONNECTOR_PENDING_OPS_STORAGE_KEY = "dsh-mobile.bot.connector.ops.v1";
const MAX_PERSISTED_OPS = 32;

export interface PendingConnectorSettingOp {
  readonly accountId: string;
  readonly nodeId: string;
  readonly target: BotConnectorTarget;
  readonly operationId: string;
  readonly revision: number;
  readonly label?: string;
  readonly attemptId?: string;
  readonly updatedAt: number;
}

const pendingOpsByScope = new Map<string, PendingConnectorSettingOp>();

export class ConnectorOpStorageError extends Error {}

// Every target shares one persisted map. Serialize its read/modify/write, never the network RPC.
let pendingOpsTail: Promise<unknown> = Promise.resolve();
function serialPendingOps<T>(work: () => Promise<T>): Promise<T> {
  const result = pendingOpsTail.then(work);
  pendingOpsTail = result.catch(() => {});
  return result;
}

function scopeKey(accountId: string, nodeId: string, target: BotConnectorTarget): string {
  return JSON.stringify([accountId, nodeId, target.app, target.instance]);
}

function isValidPendingOp(raw: unknown): raw is PendingConnectorSettingOp {
  if (!raw || typeof raw !== "object") return false;
  const r = raw as Record<string, unknown>;
  const target = r.target as Record<string, unknown> | undefined;
  return typeof r.accountId === "string" && r.accountId.length > 0
    && typeof r.nodeId === "string" && r.nodeId.length > 0
    && Boolean(target && typeof target === "object" && typeof target.app === "string" && typeof target.instance === "string")
    && typeof r.operationId === "string" && r.operationId.startsWith("op_")
    && typeof r.revision === "number" && Number.isSafeInteger(r.revision) && r.revision > 0
    && typeof r.updatedAt === "number" && Number.isFinite(r.updatedAt);
}

async function readStoredMap(storage: ConnectorOpStorage | undefined): Promise<Record<string, PendingConnectorSettingOp>> {
  if (!storage) throw new ConnectorOpStorageError("本地存储不可用，暂时无法提交权限变更。");
  try {
    const raw = await storage.get(CONNECTOR_PENDING_OPS_STORAGE_KEY);
    if (raw === null) return {};
    const parsed = JSON.parse(raw) as Record<string, PendingConnectorSettingOp>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    for (const [key, op] of Object.entries(parsed)) {
      if (!isValidPendingOp(op) || key !== scopeKey(op.accountId, op.nodeId, op.target)) throw new Error();
    }
    return parsed;
  } catch {
    throw new ConnectorOpStorageError("无法读取待核实的权限变更，请检查本地存储后重试。");
  }
}

async function writeStoredMap(
  storage: ConnectorOpStorage | undefined,
  entries: Record<string, PendingConnectorSettingOp>,
): Promise<void> {
  if (!storage) throw new ConnectorOpStorageError("本地存储不可用，无法保存权限变更记录。");
  const raw = Object.keys(entries).length ? JSON.stringify(entries) : null;
  try {
    if (raw === null) await storage.delete(CONNECTOR_PENDING_OPS_STORAGE_KEY);
    else await storage.set(CONNECTOR_PENDING_OPS_STORAGE_KEY, raw);
    if (await storage.get(CONNECTOR_PENDING_OPS_STORAGE_KEY) !== raw) throw new Error();
  } catch {
    throw new ConnectorOpStorageError("无法保存权限变更记录，请检查本地存储并核实原操作。");
  }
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

export async function loadPendingConnectorOp(
  storage: ConnectorOpStorage | undefined,
  accountId: string,
  nodeId: string,
  target: BotConnectorTarget,
): Promise<PendingConnectorSettingOp | null> {
  const key = scopeKey(accountId, nodeId, target);
  // A screen may still display a cached operation when storage is offline. Submissions
  // independently require a successful read and reservation below.
  return serialPendingOps(async () => {
    const cached = pendingOpsByScope.get(key);
    if (cached) return cached;
    const found = (await readStoredMap(storage))[key];
    if (found) pendingOpsByScope.set(key, found);
    return found ?? null;
  }).catch(() => pendingOpsByScope.get(key) ?? null);
}

function reservePendingConnectorOp(
  storage: ConnectorOpStorage | undefined,
  op: PendingConnectorSettingOp,
): Promise<void> {
  const key = scopeKey(op.accountId, op.nodeId, op.target);
  return serialPendingOps(async () => {
    const stored = await readStoredMap(storage);
    if (stored[key] || pendingOpsByScope.has(key)) {
      throw new BotError("connector/conflict", "已有未核实的权限变更，请先核实原操作结果或取消后再提交新变更。");
    }
    if (Object.keys(stored).length >= MAX_PERSISTED_OPS) {
      throw new ConnectorOpStorageError("待核实的权限变更已达上限，请先核实或取消原操作。");
    }
    try {
      await writeStoredMap(storage, { ...stored, [key]: op });
    } catch (error) {
      // A write may have landed even though its acknowledgement was lost. Still inside
      // the same local transaction, restore the original records before releasing it.
      await writeStoredMap(storage, stored);
      throw error;
    }
    pendingOpsByScope.set(key, op);
  });
}

export async function deletePendingConnectorOp(
  storage: ConnectorOpStorage | undefined,
  accountId: string,
  nodeId: string,
  target: BotConnectorTarget,
  expectedOperationId: string,
): Promise<void> {
  const key = scopeKey(accountId, nodeId, target);
  return serialPendingOps(async () => {
    const stored = await readStoredMap(storage);
    if (stored[key]?.operationId === expectedOperationId) {
      delete stored[key];
      await writeStoredMap(storage, stored);
    }
    if (pendingOpsByScope.get(key)?.operationId === expectedOperationId) pendingOpsByScope.delete(key);
  });
}

export function clearPendingConnectorOpsForOtherAccounts(accountId: string): Promise<void> {
  // Switching accounts only drops the cache. The original owner can still reconcile after signing back in.
  return serialPendingOps(async () => {
    for (const [key, op] of pendingOpsByScope) {
      if (op.accountId !== accountId) pendingOpsByScope.delete(key);
    }
  });
}

/**
 * Only clears a persisted setting operationId when the server definitively rejected it before applying.
 * Network drops, timeouts, transport disconnects, and unknown errors MUST preserve the operationId!
 */
export function isDefinitivePreApplyRejection(error: unknown): boolean {
  if (!(error instanceof BotError)) return false;
  return error.code === "connector/conflict"
    || error.code === "protocol/args-invalid"
    || error.code === "permission/denied"
    || error.code === "capability/unavailable"
    || error.code === "auth/expired";
}

export function isTerminalConnectorOpState(state: BotConnectorOperationResult["state"]): boolean {
  return state === "applied" || state === "cancelled" || state === "expired" || state === "failed";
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

const ACTION_LABELS: Record<string, string> = {
  search: "搜索",
  read: "查看",
  list: "列表查询",
  list_folders: "文件夹列表",
  view: "查看详情",
  create_event: "创建日程（逐次确认）",
  update_event: "修改日程（逐次确认）",
  delete_event: "删除日程（敏感·逐次确认）",
  create_draft: "创建草稿（逐次确认）",
  send: "发送（敏感·逐次确认）",
  create_file: "创建文件（逐次确认）",
  mark_read: "标记已读（逐次确认）",
  mark_unread: "标记未读（逐次确认）",
  create_issue: "创建 Issue（逐次确认）",
  comment_issue: "评论 Issue（逐次确认）",
  create_pr: "创建 PR（逐次确认）",
  comment_pr: "评论 PR（逐次确认）",
  write: "审核后写入（逐次确认）",
};

const SERVICE_LABELS: Record<string, string> = {
  "*": "整个应用",
  calendar: "日历",
  gmail: "Gmail",
  drive: "Google Drive",
  mail: "QQ 邮箱",
  github: "GitHub",
  im: "消息",
  doc: "云文档",
  mcp: "远程 MCP",
};

export function formatActionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action;
}

export function formatServiceLabel(service: string): string {
  return SERVICE_LABELS[service] ?? service;
}

export function formatResourceLabel(resource: BotConnectorPolicy["resource"]): string {
  if (resource.kind === "primary") return "仅主日历";
  if (resource.kind === "account") return "账号默认范围";
  return `限定范围（${resource.ids.join("、")}）`;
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

export function formatChangeSnapshot(snapshot: BotConnectorChangeSnapshot | null | undefined): string {
  if (!snapshot || typeof snapshot !== "object") return "当前配置";
  if ("connected" in snapshot) {
    return snapshot.connected ? "已连接" : "已断开连接";
  }
  if (snapshot.kind === "exception") {
    const scopeText = formatServiceLabel(snapshot.service);
    return snapshot.blocked ? `已单独关闭（${scopeText}）` : `跟随账号共享（${scopeText}）`;
  }
  const p = snapshot.policy;
  if (!p || typeof p !== "object") return "当前权限配置";
  const svcLabel = formatServiceLabel(p.service);
  if (p.actions.length === 0) {
    return `${svcLabel}：未开放（不允许访问）`;
  }
  const parts = [
    `${svcLabel}：${p.actions.map(formatActionLabel).join("、")}`,
    formatResourceLabel(p.resource),
  ];
  if (p.groupRead) parts.push("个人群只读开启");
  if (p.scheduleRead) parts.push("定时简报只读开启");
  return parts.join(" · ");
}

export function describePreviewDiff(
  preview: Extract<BotConnectorAccessResponse, { action: "preview" }>,
): {
  readonly beforeText: string;
  readonly afterText: string;
  readonly impactSummary: string;
  readonly pendingSummary: string | null;
  readonly authSummary: string;
} {
  const beforeText = formatChangeSnapshot(preview.before);
  const afterText = formatChangeSnapshot(preview.after);
  const impactSummary = `跟随 ${preview.affected.following} 只 Bot · 保留例外 ${preview.affected.excluded} 只`;
  const pendingSummary = preview.affected.pendingCards > 0
    ? `有 ${preview.affected.pendingCards} 笔待确认审批将因此失效`
    : null;
  const authSummary = preview.requiresAuth
    ? `需要第三方授权：${preview.upstreamAdded.join("、") || "账号身份与权限确认"}`
    : preview.after && "policy" in preview.after && preview.after.policy.service === "mcp" && preview.after.policy.actions.length > 0
      ? "确认后，节点会在需要时使用已填写的凭据连接 MCP 服务并验证工具列表。"
      : "无需新增第三方授权，仅调整 Cetus 本地访问范围";
  return { beforeText, afterText, impactSummary, pendingSummary, authSummary };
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

export async function resolveSlotRevision(
  store: BotStore,
  context: BotContextV1,
  target: BotConnectorTarget,
  signal?: AbortSignal,
): Promise<number> {
  const rows = await listAllAccessRows(store, context, { view: "apps" }, signal);
  const match = rows.find(r => r.target.app === target.app && r.target.instance === target.instance);
  return match?.revision ?? 1;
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

/**
 * Applies a user-confirmed preview, persisting the operationId BEFORE outbound RPC so
 * network drops or process restarts can always reconcile via `status` / `cancel`.
 */
export async function applyConfirmedPreview(
  store: BotStore,
  context: BotContextV1,
  input: {
    readonly target: BotConnectorTarget;
    readonly preview: Extract<BotConnectorAccessResponse, { action: "preview" }>;
    readonly label?: string;
    readonly operationId?: string;
  },
  signal?: AbortSignal,
): Promise<{ readonly operationId: string; readonly applied: BotConnectorOperationResult }> {
  const storage = store.getConnectorOpStorage?.();
  const operationId = input.operationId ?? createConnectorOperationId();
  await reservePendingConnectorOp(storage, {
    accountId: context.accountId,
    nodeId: context.nodeId,
    target: input.target,
    operationId,
    revision: input.preview.revision,
    ...(input.label ? { label: input.label } : {}),
    updatedAt: Date.now(),
  });
  try {
    const applied = await store.connectorAccess(
      context,
      {
        schemaVersion: 1,
        action: "apply",
        previewId: input.preview.previewId,
        expectedRevision: input.preview.revision,
        operationId,
      },
      signal,
    );
    if (applied.action !== "apply" || applied.operationId !== operationId) throw new Error("Unexpected connector apply response");
    if (isTerminalConnectorOpState(applied.state)) {
      await deletePendingConnectorOp(storage, context.accountId, context.nodeId, input.target, operationId);
    }
    return { operationId, applied };
  } catch (error) {
    if (isDefinitivePreApplyRejection(error)) {
      await deletePendingConnectorOp(storage, context.accountId, context.nodeId, input.target, operationId);
    }
    throw error;
  }
}
