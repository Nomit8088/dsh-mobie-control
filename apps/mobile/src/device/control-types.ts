/** Shared phone control contracts. IDs/locators never confer authority by themselves. */
import type { KeyValueStore } from "../contracts/storage.ts";
export type ControlAction = "read" | "create" | "modify" | "rename" | "move" | "delete" | "observe" | "act";
export type ResourceKind = "app" | "file" | "directory" | "media" | "calendar";
export interface ControlResource {
  resourceId: string; kind: ResourceKind; displayName: string;
  /** Only trusted OS selections and discovery may populate these identities. */
  locator?: { uri?: string; path?: string; provider?: string; documentId?: string };
  parentResourceId?: string; packageName?: string; userId?: string;
  systemActions: ControlAction[]; version?: string;
  /** Actual native selector facts; create is consumed durably before the first write. */
  selection?: "existing" | "create"; mimeType?: string;
}
export interface ResourceIntentInput { kind: "file" | "app"; selection: "existing" | "create"; displayNameHint?: string; locationHint?: string; mimeTypes?: string[]; packageHint?: string }
export type PermissionTarget = { kind: "resource"; resourceId: string } | { kind: "intent"; intent: ResourceIntentInput };
export interface ControlSource { sourceId: string; kind: "local" | "host"; displayName?: string; enabled: boolean; policyEpoch: number }
export interface ControlGrant { grantId: string; sourceId: string; resourceId: string; actions: ControlAction[]; lifetime: "persistent" | "task"; taskId?: string; createdAt: number; expiresAt?: number }
export interface ControlSettings { schemaVersion: 2; paused: boolean; confirmFinalSubmission: boolean; revision: number }
/** Minted in memory by connectSource and checked by object identity on every call. */
export interface TrustedControlCaller { readonly token: string }
export interface TrustedSourceInput { sourceId: string; kind: "local" | "host"; connectionId?: string; authLeaseExpiresAt?: number }
export interface ControlOwnerInput { ownerId: string; ownerEpoch: number; originInputId: string; sessionId?: string; agentId?: string; hostBootId?: string }
export type ControlTaskState = "created" | "ready" | "running" | "waiting_authorization" | "waiting_system_permission" | "waiting_unlock" | "waiting_confirmation" | "waiting_continuation" | "paused_user" | "succeeded" | "failed" | "cancelled" | "expired";
export interface ControlTask extends ControlOwnerInput { taskId: string; sourceId: string; deviceId: string; connectionId: string; generation: number; policyEpoch: number; state: ControlTaskState; createdAt: number; deadlineAt: number; reason?: string;
  /** Pause retires every earlier worker and requires a newly authorized UI observation. */
  pausedGeneration?: number; observeRequired?: boolean;
}
export interface ControlPermissionRequest {
  requestId: string; taskId: string; sourceId: string; requestKeys: string[]; requestKeyHashes?: Record<string, string>;
  target: { kind: "resource"; resourceId: string } | { kind: "intent"; intentId: string; intent: ResourceIntentInput };
  actions: ControlAction[]; state: "pending" | "approved" | "denied" | "cancelled" | "expired" | "superseded";
  dedupeKey: string; resolvedDedupeKey?: string; taskGeneration: number; policyEpoch: number; selectionRevision: number;
  resolvedResourceId?: string; selectionChanged?: boolean; reason?: string; decisionId?: string; createdAt: number; deadlineAt: number;
}
export interface ControlContinuation { continuationId: string; taskId: string; sourceId: string; connectionId: string; ownerId: string; ownerEpoch: number; decisionId: string; expectedGeneration: number; expiresAt: number; consumedGeneration?: number; /** Trusted internal cause; omitted from wire receipt. */ reason?: "user_resume" }
export type ControlOperationName = "ui.observe" | "ui.tap" | "ui.longPress" | "ui.scroll" | "ui.setText" | "ui.openApp" | "ui.back" | "file.list" | "file.search" | "file.read" | "file.create" | "file.modify" | "file.rename" | "file.move" | "file.delete" | "media.recent" | "calendar.upcoming";
export interface ControlOperationInput { taskId: string; taskGeneration?: number; operationId: string; operation: ControlOperationName; input: Record<string, unknown> }
export interface ControlOperationRecord {
  operationId: string; taskId: string; requestHash: string; operation: ControlOperationName; generation: number;
  phase: "accepted" | "waiting" | "ready" | "dispatched" | "settled"; effect: "not_started" | "executed" | "unknown";
  verification: "passed" | "failed" | "not_checked"; createdAt: number;
  /** Result payloads stay in task-scoped volatile storage, never in the ledger. */
  error?: { code: string; message?: string; retryable: false };
  waiting?: { kind: string; requestId?: string; resourceId?: string; actions?: ControlAction[]; lifetime?: "task" };
  resourceIds: string[];
}
export interface NativeControlContext {
  sourceId: string; sourceKind: "local" | "host"; taskId: string; ownerId: string; ownerEpoch: number; generation: number; policyEpoch: number;
  settingsRevision: number; connectionId: string; leaseFence?: number; leaseExpiresAt?: number; deadlineAt: number;
  allowedApps: Array<{ packageName: string; userId: string; actions: ControlAction[] }>;
  resources: Array<ControlResource & { actions: ControlAction[] }>; confirmFinalSubmission: boolean;
}
export interface NativeControlOutcome { effect: "not_started" | "executed" | "unknown"; verification?: "passed" | "failed" | "not_checked"; result?: unknown; error?: { code: string; message?: string; retryable?: boolean } }
export interface NativeControlAdapter {
  installContext(context: NativeControlContext): Promise<void>;
  revokeTask(taskId: string): Promise<void>;
  invalidateTask?(taskId: string): Promise<void>;
  execute(input: { context: NativeControlContext; operationId: string; operation: ControlOperationName; input: Record<string, unknown> }): Promise<NativeControlOutcome>;
  checkContext?(context: NativeControlContext): Promise<void>;
  readArtifact?(context: NativeControlContext, artifactId: string, offset: number, maxBytes: number): Promise<Record<string, unknown>>;
}
export interface ControlEvent {
  taskId: string; sourceId: string; connectionId: string; generation: number; seq: number;
  kind: "task" | "permission" | "operation"; state: string; requestId?: string; operationId?: string;
  /** Trusted adapter event only; strip before exposing to the model. */
  decisionId?: string;
  reason?: "user_resume";
  operation?: Pick<ControlOperationRecord, "operationId" | "phase" | "effect" | "verification" | "error">;
  continuation?: ControlContinuation;
}
export interface ControlAuditEntry { at: number; sourceId: string; taskId?: string; resourceId?: string; action: string; decision: string }
export interface ControlSnapshot {
  schemaVersion: 2; revision: number; settings: ControlSettings; sources: ControlSource[]; resources: ControlResource[];
  grants: ControlGrant[]; tasks: ControlTask[]; requests: ControlPermissionRequest[]; continuations: ControlContinuation[];
  operations: ControlOperationRecord[]; audit: ControlAuditEntry[]; lease?: { taskId: string; fence: number; expiresAt: number }; fence: number;
}
export interface ControlServiceOptions {
  storage: KeyValueStore; native: NativeControlAdapter; now?: () => number; id?: () => string;
  onEvent?: (event: ControlEvent) => void; storageKey?: string; taskTtlMs?: number; requestTtlMs?: number;
  leaseTtlMs?: number; artifactTtlMs?: number; artifactMaxBytes?: number; artifactMaxCount?: number;
}
