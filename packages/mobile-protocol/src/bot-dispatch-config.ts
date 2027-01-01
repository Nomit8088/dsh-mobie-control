/**
 * CET-055 shared contracts for model & reasoning-effort selection before Bot → DSH dispatch.
 * Covers both negotiation segments strictly:
 *   1. App ↔ Runtime: `bot/v1/dispatch-config` over `/bot/v1`
 *   2. Runtime ↔ Gateway ↔ Bridge: `dispatch/config-v1` + `bot-dsh-config-lease` over `/mobile/bot-v1`
 */
import { platformParseData } from "./platform-data.ts";
import { platformCanonicalJson } from "./platform-sign.ts";
import {
  BOT_DSH_LEASE_MAX_MS,
  isBotNodeId,
  isPlatformBase64url,
  parsePlatformSigned,
  platformExact,
  platformInteger,
  type BotDshAuthEpoch,
  type BotDshConfigLease,
  type PlatformSigned,
} from "./platform.ts";
import {
  BOT_PRIVATE_MAX_LIMIT,
  BOT_PRIVATE_PAGE_BYTES,
  isBotPrivateOperationId,
  type BotPrivateSource,
  type BotPrivateTopic,
} from "./bot-private.ts";
import { isBotSpaceId } from "./bot-spaces.ts";
import { isBotCoordTopicId, isBotThreadId } from "./bot-threads.ts";
import { utf8 } from "./util.ts";

export const BOT_CAP_DISPATCH_CONFIG = "bot/v1/dispatch-config" as const;
export const BOT_CAP_DISPATCH_PLAN = "bot/v1/dispatch-plan" as const;
export const BOT_DISPATCH_PLAN_MAX_ITEMS = 16;
/** Optional capability gating `DispatchWireTask.receiptMessageId` and `BotHistoryItem.{turnId,dispatchReceipt}`. */
export const BOT_CAP_DISPATCH_RECEIPTS = "bot/v1/dispatch-receipts" as const;
export const BOT_DSH_CONFIG = "dispatch/config-v1" as const;
export const BOT_DSH_CONFIG_HEADER = "x-cetus-dispatch-config" as const;
/** Discovery hint only. The signed lease and Bridge independently enforce the route. */
export const BOT_DSH_CONFIG_ROUTE_HEADER = "x-cetus-dispatch-route" as const;
/** Optional zero-content push channel on `/mobile/bot-v1` (authorized by existing `dispatch/inspect` lease). */
export const BOT_DSH_DISPATCH_WATCH = "dispatch/watch-v1" as const;
export const BOT_DSH_DISPATCH_WATCH_HEADER = "x-cetus-dispatch-watch" as const;
export const BOT_DSH_DISPATCH_WATCH_METHODS = ["dispatch/watch", "dispatch/unwatch"] as const;
export type BotDshDispatchWatchMethod = (typeof BOT_DSH_DISPATCH_WATCH_METHODS)[number];
export const DSH_DISPATCH_WATCH_EVENT_KINDS = [
  "step_start",
  "assistant_message",
  "turn_end",
  "needs_user",
  "pending_resolved",
] as const;
export type DshDispatchWatchEventKind = (typeof DSH_DISPATCH_WATCH_EVENT_KINDS)[number];
export const PLATFORM_BOT_NODE_DSH_CONFIG_LEASES_PATH = "/api/v1/bot-nodes/dsh-config-leases" as const;

export const BOT_DSH_CONFIG_ORDINARY_METHODS = [
  "dispatch/catalog",
  "dispatch/open",
  "dispatch/send",
  "dispatch/inspect",
] as const;
export const BOT_DSH_CONFIG_PERSONAL_METHODS = [
  "dispatch/catalog",
  "dispatch/open",
  "dispatch/send",
  "dispatch/inspect",
] as const;
export const BOT_DSH_CONFIG_METHODS = [
  "dispatch/catalog",
  "dispatch/open",
  "dispatch/send",
  "dispatch/inspect",
] as const;
export type BotDshConfigMethod = (typeof BOT_DSH_CONFIG_METHODS)[number];
export type BotDispatchRoute = "ordinary" | "personal";

const BOT_DISPATCH_PLAN_RPC_METHODS = [
  "bot/dispatch/plans",
  "bot/dispatch/plan",
  "bot/dispatch/control",
] as const;

export function isBotDispatchPlanMethod(method: unknown): method is (typeof BOT_DISPATCH_PLAN_RPC_METHODS)[number] {
  return typeof method === "string" && (BOT_DISPATCH_PLAN_RPC_METHODS as readonly string[]).includes(method);
}

export const BOT_DISPATCH_CONFIG_RPC_METHODS = [
  ...BOT_DISPATCH_PLAN_RPC_METHODS,
  "bot/dispatch/origin",
  "bot/dispatch/options",
  "bot/dispatch/prepare",
  "bot/dispatch/preview",
  "bot/dispatch/models",
  "bot/dispatch/revise",
  "bot/dispatch/confirm",
  "bot/dispatch/dismiss",
  "bot/dispatch/inspect",
  "bot/dispatch/calls",
  "bot/dispatch/personal/inspect",
  "bot/private/resolve",
] as const;
export type BotDispatchConfigMethod = (typeof BOT_DISPATCH_CONFIG_RPC_METHODS)[number];

export const BOT_DISPATCH_ACTUAL_MAX_INLINE = 32;
export const BOT_DISPATCH_CATALOG_MAX_PAGE = 50;
export const BOT_DISPATCH_INSTRUCTION_MAX = 16_000;
export const BOT_DISPATCH_FILES_MAX = 32;
export const BOT_DISPATCH_DISCLOSURE = "该电脑会话后续也沿用此配置，不改变电脑默认值和小鲸的对话模型" as const;

export function isBotDispatchConfigMethod(method: unknown): method is BotDispatchConfigMethod {
  return typeof method === "string" && (BOT_DISPATCH_CONFIG_RPC_METHODS as readonly string[]).includes(method);
}

export function isBotDshConfigMethod(method: unknown): method is BotDshConfigMethod {
  return typeof method === "string" && (BOT_DSH_CONFIG_METHODS as readonly string[]).includes(method);
}

export function isBotDshDispatchWatchMethod(method: unknown): method is BotDshDispatchWatchMethod {
  return typeof method === "string" && (BOT_DSH_DISPATCH_WATCH_METHODS as readonly string[]).includes(method);
}

export function isBotDshConfigAllowedForRoute(route: BotDispatchRoute, method: string): boolean {
  const list = route === "personal" ? BOT_DSH_CONFIG_PERSONAL_METHODS : BOT_DSH_CONFIG_ORDINARY_METHODS;
  return (list as readonly string[]).includes(method);
}

// ---------------------------------------------------------------------------
// Core dispatch-config data structures
// ---------------------------------------------------------------------------

export type DispatchModelChoice = {
  readonly provider: string;
  readonly model: string;
} & (
  | { readonly effortMode: "explicit"; readonly reasoningEffort: string }
  | { readonly effortMode: "default"; readonly effectiveDefault: string }
  | { readonly effortMode: "unsupported" }
);

export interface DispatchActualCall {
  readonly step: number;
  readonly attempt: number;
  readonly headerSeq: number;
  readonly eventSeq: number;
  readonly eventKind: "assistant/attempt" | "assistant/message";
  readonly choice: DispatchModelChoice;
}

export interface DispatchModelOption {
  readonly provider: string;
  readonly model: string;
  readonly name: string;
  readonly efforts: readonly string[];
  readonly defaultEffort?: string;
  readonly effortSupport: "selectable" | "unsupported" | "unknown";
}

export interface DispatchModelPick {
  readonly provider: string;
  readonly model: string;
  readonly choice?: DispatchModelChoice;
}

export type DispatchTarget = {
  readonly hostId: string;
  readonly workspaceId: string;
  readonly route: BotDispatchRoute;
} & (
  | { readonly mode: "create"; readonly sessionId?: never }
  | { readonly mode: "continue"; readonly sessionId: string }
);

export interface DispatchHumanSource extends BotPrivateTopic {
  readonly turnId: string;
  readonly userMessageId: string;
  readonly textDigest: string;
  readonly origin: "user_message" | "direct_entry";
  readonly revision: number;
}

export type DispatchOriginInput = BotPrivateTopic & { readonly schemaVersion: 1; readonly operationId: string } & (
  | { readonly kind: "message"; readonly turnId: string; readonly userMessageId: string }
  | { readonly kind: "pending"; readonly confirmId: string }
  | { readonly kind: "direct"; readonly text: string; readonly replace?: { readonly itemId: string; readonly queueRevision: number } }
  | { readonly kind: "recheck"; readonly dispatchId: string; readonly attemptId: string; readonly queueRevision?: number }
);

export type DispatchTargetOption = {
  readonly label: string;
  readonly revision: number;
  readonly expiresAt: number;
} & (
  | { readonly kind: "host" | "workspace"; readonly optionId: string }
  | { readonly kind: "target"; readonly targetRef: string; readonly mode: "create" | "continue"; readonly route: BotDispatchRoute; readonly sessionId?: string }
);

export interface DispatchOptionPage {
  readonly items: readonly DispatchTargetOption[];
  readonly revision: number;
  readonly nextCursor?: string;
}

export interface DispatchCatalog {
  readonly catalogRevision: string;
  readonly configRevision: string;
  readonly models: readonly DispatchModelOption[];
  readonly selected?: DispatchModelChoice;
  readonly origin: "host_default" | "session";
  readonly partial: boolean;
  readonly busy: boolean;
  readonly expiresAt: number;
  readonly nextCursor?: string;
}

export interface DispatchPreview {
  readonly previewId: string;
  readonly originRef: string;
  readonly source: BotPrivateSource;
  readonly confirmId: string;
  readonly target: DispatchTarget;
  readonly hostName: string;
  readonly workspaceName: string;
  readonly sessionName?: string;
  readonly instruction: string;
  readonly instructionDigest: string;
  readonly catalog: DispatchCatalog;
  readonly pick?: { readonly provider: string; readonly model: string };
  readonly choice?: DispatchModelChoice;
  readonly scope: "session";
  readonly revision: number;
  readonly bindingDigest: string;
  readonly expiresAt: number;
  readonly ready: boolean;
  readonly humanSource?: DispatchHumanSource;
  readonly executeBy?: number;
  readonly reasonCode?: string;
  readonly needsSecondCheck?: boolean;
}

export type DispatchDelivery =
  | "prepared"
  | "creating"
  | "created"
  | "queued"
  | "configuring"
  | "configured"
  | "sending"
  | "accepted"
  | "denied"
  | "unknown";

export type DispatchTaskResult =
  | "pending"
  | "running"
  | "needs_user"
  | "turn_end"
  | "succeeded"
  | "paused"
  | "not_sent"
  | "failed"
  | "interrupted"
  | "cancelled"
  | "unknown";

export interface DispatchWireProgress {
  readonly treeId: string;
  readonly sourceRevision: number;
  readonly observedAt: number;
  readonly weightedProgress?: number;
  readonly leaves?: { readonly done: number; readonly total: number };
  readonly stage?: string;
}

export interface DispatchWireTask {
  readonly dispatchId: string;
  /** Do not relabel one surviving receipt as the entire plan. */
  readonly planMember?: true;
  /** A verified checklist belongs to this attempt, including a standalone dispatch. */
  readonly goalVerified?: true;
  readonly attemptId: string;
  readonly sendRequestId: string;
  readonly source: BotPrivateSource;
  readonly target: DispatchTarget;
  readonly boundSessionId?: string;
  readonly taskId?: string;
  readonly runId?: string;
  readonly revision: number;
  readonly title: string;
  readonly hostName: string;
  readonly workspaceName: string;
  readonly sessionName?: string;
  readonly origin: "host_default" | "session";
  readonly queue?: { readonly itemId: string; readonly revision: number; readonly executeBy: number };
  readonly statusText: string;
  readonly workbenchRef?: string;
  readonly actualTruncated: boolean;
  readonly requested: DispatchModelChoice;
  readonly applied?: DispatchModelChoice;
  readonly actual?: readonly DispatchActualCall[];
  readonly verification: "pending" | "matched" | "mismatch" | "unknown";
  readonly delivery: DispatchDelivery;
  readonly result: DispatchTaskResult;
  readonly freshness: "current" | "stale" | "offline";
  readonly updatedAt: number;
  readonly verifiedAt?: number;
  readonly progress?: DispatchWireProgress;
  readonly evidenceRef?: string;
  readonly files: readonly { readonly ref: string; readonly name: string }[];
  readonly canOpenWorkbench: boolean;
  readonly reasonCode?: string;
  /** Controlled follow-up receipt message id emitted for the latest milestone (if any). */
  readonly receiptMessageId?: string;
}

export interface DispatchPersonalInspectItem {
  readonly itemId: string;
  readonly dispatchId?: string;
  readonly attemptId?: string;
  readonly state: "waiting" | "configuring" | "sending" | "accepted" | "unknown" | "paused";
  readonly textDigest: string;
  readonly text: string;
  readonly revision: number;
  readonly executeBy?: number;
  readonly boundChoice?: DispatchModelChoice;
  readonly legacyUnbound?: true;
  readonly reasonCode?: string;
}

export interface DispatchPersonalInspectResult {
  readonly schemaVersion: 1;
  readonly hostId: string;
  readonly sessionId: string;
  readonly queueRevision: number;
  readonly paused: boolean;
  readonly reason: string;
  readonly items: readonly DispatchPersonalInspectItem[];
}

export interface DispatchPendingPage {
  readonly schemaVersion: 1;
  readonly entries: readonly {
    readonly previewId: string;
    readonly originRevision: number;
    readonly turnId: string;
    readonly state: "pending" | "waiting";
  }[];
  readonly nextCursor?: string;
}

export interface DispatchPlanItem {
  readonly previewId: string;
  readonly title: string;
  /** Earlier preview ids in the same immutable graph, never client-supplied indices. */
  readonly dependsOn: readonly string[];
  readonly state: "pending" | "waiting" | "submitted" | "cancelled" | "expired";
  readonly dispatchId?: string;
  readonly attemptId?: string;
}

export interface DispatchPlan {
  readonly schemaVersion: 1;
  readonly turnId: string;
  readonly revision: number;
  readonly paused: boolean;
  readonly items: readonly DispatchPlanItem[];
  readonly operationRecorded?: boolean;
}

export interface DispatchPlanAuthorization {
  readonly previewId: string;
  readonly confirmId: string;
  readonly expectedRevision: number;
  readonly bindingDigest: string;
  readonly choice: DispatchModelChoice;
}

export type DispatchPlanControl = BotPrivateTopic & {
  readonly schemaVersion: 1;
  readonly turnId: string;
  readonly operationId: string;
  readonly expectedRevision: number;
} & (
  | { readonly action: "authorize"; readonly items: readonly DispatchPlanAuthorization[] }
  | { readonly action: "withdraw" | "cancel"; readonly previewIds: readonly string[] }
  | { readonly action: "pause" | "resume" }
);

export interface BotDispatchConfigRpcArgsMap {
  "bot/dispatch/plans": BotPrivateTopic & { readonly schemaVersion: 1; readonly cursor?: string };
  "bot/dispatch/plan": BotPrivateTopic & { readonly schemaVersion: 1; readonly operationId?: string } & (
    | { readonly previewId: string }
    | { readonly turnId: string }
  );
  "bot/dispatch/control": DispatchPlanControl;
  "bot/dispatch/origin": DispatchOriginInput;
  "bot/dispatch/options": BotPrivateTopic & {
    readonly schemaVersion: 1;
    readonly originRef?: string;
    readonly previewId?: string;
    readonly parentOptionId?: string;
    readonly expectedRevision?: number;
    readonly cursor?: string;
    readonly limit?: number;
  };
  "bot/dispatch/prepare": BotPrivateTopic & {
    readonly schemaVersion: 1;
    readonly operationId: string;
    readonly originRef: string;
    readonly originRevision: number;
    readonly targetRef?: string;
    readonly optionsRevision?: number;
  };
  "bot/dispatch/preview": BotPrivateTopic & { readonly schemaVersion: 1; readonly previewId: string };
  "bot/dispatch/models": BotPrivateTopic & {
    readonly schemaVersion: 1;
    readonly previewId: string;
    readonly expectedRevision: number;
    readonly catalogRevision: string;
    readonly cursor?: string;
    readonly limit?: number;
  };
  "bot/dispatch/revise": BotPrivateTopic & {
    readonly schemaVersion: 1;
    readonly previewId: string;
    readonly operationId: string;
    readonly expectedRevision: number;
  } & (
    | { readonly targetRef: string; readonly optionsRevision: number }
    | { readonly pick: DispatchModelPick }
    | { readonly instruction: string }
  );
  "bot/dispatch/confirm": BotPrivateTopic & {
    readonly schemaVersion: 1;
    readonly previewId: string;
    readonly confirmId: string;
    readonly operationId: string;
    readonly expectedRevision: number;
    readonly bindingDigest: string;
    readonly choice: DispatchModelChoice;
    readonly scope: "session";
    readonly secondCheckConfirmed?: true;
  };
  "bot/dispatch/dismiss": BotPrivateTopic & {
    readonly schemaVersion: 1;
    readonly operationId: string;
    readonly expectedRevision: number;
  } & (
    | { readonly previewId: string; readonly originRef?: never }
    | { readonly originRef: string; readonly previewId?: never }
  );
  "bot/dispatch/inspect": BotPrivateTopic & {
    readonly schemaVersion: 1;
    readonly dispatchId: string;
    readonly attemptId: string;
  };
  "bot/dispatch/calls": BotPrivateTopic & {
    readonly schemaVersion: 1;
    readonly dispatchId: string;
    readonly attemptId: string;
    readonly expectedRevision: number;
    readonly cursor?: string;
    readonly limit?: number;
  };
  "bot/dispatch/personal/inspect": BotPrivateTopic & {
    readonly schemaVersion: 1;
    readonly hostId: string;
    readonly sessionId: string;
  };
  "bot/private/resolve": BotPrivateTopic & {
    readonly schemaVersion: 1;
    readonly ref: string;
    readonly kind: "navigate" | "file" | "workbench";
    readonly dispatchId?: string;
    readonly attemptId?: string;
  };
}

export type DispatchPrepareResult =
  | { readonly schemaVersion: 1; readonly kind: "preview"; readonly preview: DispatchPreview }
  | { readonly schemaVersion: 1; readonly kind: "select"; readonly originRef: string; readonly originRevision: number; readonly page: DispatchOptionPage };

export type DispatchResolveResult = { readonly schemaVersion: 1 } & (
  | { readonly kind: "navigate"; readonly target: "message" | "approval" | "task"; readonly id: string }
  | { readonly kind: "file"; readonly hostId: string; readonly sessionId: string; readonly seq: number; readonly index: number; readonly name: string }
  | { readonly kind: "workbench"; readonly hostId: string; readonly hostName: string; readonly sessionId: string; readonly workspaceName: string }
);

export interface BotDispatchConfigResults {
  "bot/dispatch/plans": DispatchPendingPage;
  "bot/dispatch/plan": DispatchPlan;
  "bot/dispatch/control": DispatchPlan;
  "bot/dispatch/origin": { readonly schemaVersion: 1; readonly originRef: string; readonly originRevision: number; readonly expiresAt: number; readonly previewId?: string };
  "bot/dispatch/options": { readonly schemaVersion: 1 } & DispatchOptionPage;
  "bot/dispatch/prepare": DispatchPrepareResult;
  "bot/dispatch/preview": { readonly schemaVersion: 1; readonly preview: DispatchPreview; readonly expired?: true };
  "bot/dispatch/models": { readonly schemaVersion: 1; readonly catalog: DispatchCatalog };
  "bot/dispatch/revise": { readonly schemaVersion: 1; readonly preview: DispatchPreview };
  "bot/dispatch/confirm": { readonly schemaVersion: 1; readonly operationId: string; readonly dispatchId: string; readonly attemptId: string; readonly task: DispatchWireTask };
  "bot/dispatch/dismiss": { readonly schemaVersion: 1; readonly state: "cancelled" | "already_claimed"; readonly dispatchId?: string; readonly attemptId?: string };
  "bot/dispatch/inspect": { readonly schemaVersion: 1; readonly task: DispatchWireTask };
  "bot/dispatch/calls": { readonly schemaVersion: 1; readonly items: readonly DispatchActualCall[]; readonly nextCursor?: string };
  "bot/dispatch/personal/inspect": DispatchPersonalInspectResult;
  "bot/private/resolve": DispatchResolveResult;
}

export const BOT_DISPATCH_LOOKUP_NAMESPACES = ["origin", "prepare", "revise", "confirm", "dismiss"] as const;
export type BotDispatchLookupNamespace = (typeof BOT_DISPATCH_LOOKUP_NAMESPACES)[number];
export type BotDispatchLookupArgs = BotPrivateTopic & {
  readonly schemaVersion: 1;
  readonly namespace: BotDispatchLookupNamespace;
  readonly operationId: string;
};
export type BotDispatchLookupResult = { readonly schemaVersion: 1 } & (
  | { readonly state: "pending" | "unknown" }
  | {
      readonly state: "recorded";
      readonly ref:
        | { readonly kind: "origin"; readonly originRef: string; readonly originRevision: number }
        | { readonly kind: "preview"; readonly previewId: string }
        | { readonly kind: "task"; readonly dispatchId: string; readonly attemptId: string }
        | { readonly kind: "dismissed"; readonly originRef: string; readonly previewId?: string };
    }
);

export interface BotDispatchTaskChanged {
  readonly schemaVersion: 1;
  readonly t: "bot/private/changed";
  readonly threadId: string;
  readonly kind: "task";
  readonly id: string;
  readonly revision: number;
}

export interface BotDispatchPreviewChanged {
  readonly schemaVersion: 1;
  readonly t: "bot/private/changed";
  readonly threadId: string;
  readonly kind: "preview";
  readonly id: string;
  readonly revision: number;
  readonly originRef: string;
}

// ---------------------------------------------------------------------------
// Gateway / Bridge paired lease & RPC contracts (`dispatch/config-v1`)
// ---------------------------------------------------------------------------

export interface BotDshConfigLeaseRequest {
  readonly schemaVersion: 1;
  readonly accountId: string;
  readonly botId: string;
  readonly hostId: string;
  readonly grantEpoch: number;
  readonly route: BotDispatchRoute;
  readonly requestedCaps: readonly BotDshConfigMethod[];
}

export interface BotDshConfigLeasePair {
  readonly schemaVersion: 1;
  readonly lease: PlatformSigned<"bot-dsh-lease">;
  readonly configLease: PlatformSigned<"bot-dsh-config-lease">;
}

export interface DshConfigBound {
  readonly dispatchId: string;
  readonly attemptId: string;
  readonly sendRequestId: string;
  readonly target: DispatchTarget;
  readonly choice: DispatchModelChoice;
  readonly catalogRevision: string;
  readonly configRevision: string;
  readonly instructionDigest: string;
  readonly bindingDigest: string;
  readonly executeBy: number;
  readonly originRevision: number;
  readonly sourceRevision: number;
}

export interface DshConfigCatalogArgs {
  readonly schemaVersion: 1;
  readonly target: DispatchTarget;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface DshConfigOpenArgs {
  readonly schemaVersion: 1;
  readonly bound: DshConfigBound;
}

export interface DshConfigOpenReply {
  readonly dispatchId: string;
  readonly sessionId: string;
  readonly workspaceId: string;
  readonly revision: number;
  readonly boundConfigRevision: string;
  readonly defaultDrifted?: true;
  readonly nonBlank?: true;
}

export interface DshConfigSendArgs {
  readonly schemaVersion: 1;
  readonly bound: DshConfigBound;
  readonly sessionId: string;
  readonly text: string;
  readonly cursor?: string;
  readonly boundConfigRevision?: string;
}

export interface DshConfigSendReply {
  readonly dispatchId: string;
  readonly sessionId: string;
  readonly sendRequestId: string;
  readonly applied: DispatchModelChoice;
  readonly accepted: true;
  readonly revision: number;
}

export interface DshConfigInspectArgs {
  readonly schemaVersion: 1;
  readonly dispatchId: string;
  readonly attemptId: string;
  readonly sendRequestId: string;
  readonly sessionId?: string;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface DshConfigInspectFile {
  readonly seq: number;
  readonly index: number;
  readonly name: string;
}

export interface DshConfigInspectReply {
  readonly delivery: DispatchDelivery;
  readonly sessionId?: string;
  readonly revision: number;
  readonly applied?: DispatchModelChoice;
  readonly actual?: readonly DispatchActualCall[];
  readonly actualTruncated?: boolean;
  readonly nextCursor?: string;
  readonly verification: "pending" | "matched" | "mismatch" | "unknown";
  readonly runId?: string;
  readonly observedAt: number;
  readonly boundConfigRevision?: string;
  readonly executionEnded?: boolean;
  readonly turnOutcome?: "completed" | "failed" | "cancelled" | "interrupted" | "unknown";
  readonly sessionBusy?: boolean;
  readonly pendingInteraction?: boolean;
  readonly files?: readonly DshConfigInspectFile[];
  readonly reasonCode?: string;
}

export interface DshDispatchWatchArgs {
  readonly schemaVersion: 1;
  readonly dispatchId: string;
  readonly attemptId: string;
  readonly sendRequestId: string;
  readonly sessionId: string;
}

export interface DshDispatchWatchReply {
  readonly watching: true;
  readonly dispatchId: string;
  readonly attemptId: string;
  readonly sessionId: string;
}

export interface DshDispatchUnwatchArgs {
  readonly schemaVersion: 1;
  readonly dispatchId: string;
  readonly attemptId: string;
}

export interface DshDispatchUnwatchReply {
  readonly unwatched: true;
}

/** Zero-content hint frame pushed by Bridge when a watched session advances. */
export interface DshDispatchChangedEvent {
  readonly t: "event";
  readonly event: "dispatch/changed";
  readonly schemaVersion: 1;
  readonly dispatchId: string;
  readonly attemptId: string;
  readonly sessionId: string;
  readonly eventKind: DshDispatchWatchEventKind;
  readonly seq: number;
  readonly at: number;
}

// ---------------------------------------------------------------------------
// Strict validators
// ---------------------------------------------------------------------------

type Check = (x: unknown) => boolean;
const rec = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const opt = (x: object, name: string, check: Check) => Object.hasOwn(x, name) ? { [name]: check } : {};
const oneOf = (...vals: string[]) => (x: unknown) => typeof x === "string" && vals.includes(x);
const bool = (x: unknown) => typeof x === "boolean";
const positive = (x: unknown): x is number => typeof x === "number" && platformInteger(x) && x > 0;
const nonNeg = platformInteger;
const digest = (x: unknown): x is string => typeof x === "string" && /^[a-f0-9]{64}$/u.test(x);
const hostId = (x: unknown): x is string => typeof x === "string" && /^h_[a-f0-9]{32}$/u.test(x);
const accountId = (x: unknown): x is string => typeof x === "string" && x.startsWith("acc_") && isPlatformBase64url(x.slice(4), 16);
const sendReqId = (x: unknown): x is string => typeof x === "string" && /^bot_[a-f0-9]{32}$/u.test(x);
const idToken = (x: unknown): x is string => typeof x === "string" && /^[A-Za-z0-9._:@+-]{1,256}$/u.test(x);
const modelIdToken = (x: unknown): x is string =>
  typeof x === "string" && /^[A-Za-z0-9._:@+/-]{1,256}$/u.test(x) && !x.includes("..");
const shortId = (x: unknown): x is string => typeof x === "string" && /^[A-Za-z0-9._:-]{1,128}$/u.test(x);
const actionMessageId = (x: unknown) => shortId(x) && !/^(turn|user):/.test(x);
const threadId = (x: unknown) => isBotThreadId(x) && x.trim() === x && !x.startsWith("group:") && !isBotCoordTopicId(x);
const routeCheck = oneOf("ordinary", "personal");
const noControl = (max: number) => (x: unknown): x is string =>
  typeof x === "string" && x.length > 0 && x.length <= max && !!x.trim()
  && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cs}]/u.test(x);
const instructionText = (x: unknown): x is string =>
  typeof x === "string" && x.length > 0 && x.length <= BOT_DISPATCH_INSTRUCTION_MAX
  && !!x.trim() && !/[\0\p{Cs}]/u.test(x);
const topicFields = (x: object) => ({
  threadId,
  ...opt(x, "spaceId", isBotSpaceId),
  ...opt(x, "contextId", isBotSpaceId),
});
const version = { schemaVersion: (x: unknown) => x === 1 };

export function checkDispatchModelChoice(x: unknown): x is DispatchModelChoice {
  if (!rec(x)) return false;
  const base = { provider: modelIdToken, model: modelIdToken };
  switch (x.effortMode) {
    case "explicit":
      return platformExact(x, { ...base, effortMode: oneOf("explicit"), reasoningEffort: idToken });
    case "default":
      return platformExact(x, { ...base, effortMode: oneOf("default"), effectiveDefault: idToken });
    case "unsupported":
      return platformExact(x, { ...base, effortMode: oneOf("unsupported") });
    default:
      return false;
  }
}

export function sameDispatchModelChoice(a: DispatchModelChoice | undefined, b: DispatchModelChoice | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return platformCanonicalJson(a) === platformCanonicalJson(b);
}

/** Canonical wire comparison ignoring adapter-default materialization difference? No: exact match. */
export function choiceToHostSelection(choice: DispatchModelChoice): { provider: string; model: string; reasoningEffort?: string } {
  return choice.effortMode === "explicit"
    ? { provider: choice.provider, model: choice.model, reasoningEffort: choice.reasoningEffort }
    : { provider: choice.provider, model: choice.model };
}

export function checkDispatchTarget(x: unknown): x is DispatchTarget {
  if (!rec(x)) return false;
  const base = { hostId, workspaceId: idToken, route: routeCheck };
  if (x.mode === "create") return platformExact(x, { ...base, mode: oneOf("create") });
  if (x.mode === "continue") return platformExact(x, { ...base, mode: oneOf("continue"), sessionId: idToken });
  return false;
}

const sourceCheck: Check = x => rec(x) && platformExact(x, {
  ...topicFields(x),
  requestId: shortId,
  turnId: shortId,
  sourceMessageId: shortId,
  sourceKind: oneOf("assistant", "operation", "user"),
  sourceRevision: nonNeg,
});

const humanSourceCheck: Check = x => rec(x) && platformExact(x, {
  ...topicFields(x),
  turnId: shortId,
  userMessageId: shortId,
  textDigest: digest,
  origin: oneOf("user_message", "direct_entry"),
  revision: nonNeg,
});

const modelOptionCheck: Check = x => rec(x) && platformExact(x, {
  provider: modelIdToken,
  model: modelIdToken,
  name: noControl(128),
  efforts: v => Array.isArray(v) && v.length <= 32 && v.every(idToken) && new Set(v).size === v.length,
  ...opt(x, "defaultEffort", idToken),
  effortSupport: oneOf("selectable", "unsupported", "unknown"),
}) && (
  x.effortSupport === "unsupported"
    ? (x.efforts as string[]).length === 0 && !Object.hasOwn(x, "defaultEffort")
    : x.effortSupport === "unknown"
      ? (x.efforts as string[]).length === 0
      : (x.efforts as string[]).length > 0
        && (x.defaultEffort === undefined || (x.efforts as string[]).includes(x.defaultEffort as string))
);

const catalogCheck: Check = x => rec(x) && platformExact(x, {
  catalogRevision: digest,
  configRevision: digest,
  models: v => Array.isArray(v) && v.length <= BOT_DISPATCH_CATALOG_MAX_PAGE && v.every(modelOptionCheck)
    && new Set(v.map((m: DispatchModelOption) => JSON.stringify([m.provider, m.model]))).size === v.length,
  ...opt(x, "selected", checkDispatchModelChoice),
  origin: oneOf("host_default", "session"),
  partial: bool,
  busy: bool,
  expiresAt: positive,
  ...opt(x, "nextCursor", idToken),
});

const modelPickCheck: Check = x => rec(x) && platformExact(x, {
  provider: modelIdToken,
  model: modelIdToken,
  ...opt(x, "choice", c => checkDispatchModelChoice(c) && c.provider === x.provider && c.model === x.model),
});

const previewCheck: Check = x => {
  if (!rec(x)) return false;
  const ok = platformExact(x, {
    previewId: shortId,
    originRef: shortId,
    source: sourceCheck,
    confirmId: shortId,
    target: checkDispatchTarget,
    hostName: noControl(256),
    workspaceName: noControl(512),
    ...opt(x, "sessionName", noControl(512)),
    instruction: instructionText,
    instructionDigest: digest,
    catalog: catalogCheck,
    ...opt(x, "pick", p => platformExact(p, { provider: modelIdToken, model: modelIdToken })),
    ...opt(x, "choice", checkDispatchModelChoice),
    scope: oneOf("session"),
    revision: positive,
    bindingDigest: digest,
    expiresAt: positive,
    ready: bool,
    ...opt(x, "humanSource", humanSourceCheck),
    ...opt(x, "executeBy", positive),
    ...opt(x, "reasonCode", shortId),
    ...opt(x, "needsSecondCheck", v => v === true),
  });
  if (!ok) return false;
  const target = x.target as DispatchTarget;
  const isPersonal = target.route === "personal";
  if (isPersonal !== (Object.hasOwn(x, "humanSource") && Object.hasOwn(x, "executeBy"))) return false;
  if (!isPersonal && (Object.hasOwn(x, "humanSource") || Object.hasOwn(x, "executeBy"))) return false;
  if (x.ready === true) {
    if (!Object.hasOwn(x, "choice")) return false;
    const choice = x.choice as DispatchModelChoice;
    const pick = x.pick as { provider: string; model: string } | undefined;
    if (pick && (pick.provider !== choice.provider || pick.model !== choice.model)) return false;
  }
  return true;
};

const actualCallCheck: Check = x => rec(x) && platformExact(x, {
  step: positive,
  attempt: positive,
  headerSeq: nonNeg,
  eventSeq: nonNeg,
  eventKind: oneOf("assistant/attempt", "assistant/message"),
  choice: checkDispatchModelChoice,
});

const progressCheck: Check = x => rec(x) && platformExact(x, {
  treeId: idToken,
  sourceRevision: nonNeg,
  observedAt: positive,
  ...opt(x, "weightedProgress", v => typeof v === "number" && nonNeg(v) && v <= 10_000),
  ...opt(x, "leaves", v => rec(v) && platformExact(v, { done: nonNeg, total: positive }) && Number(v.done) <= Number(v.total)),
  ...opt(x, "stage", noControl(120)),
});

const deliveryCheck = oneOf("prepared", "creating", "created", "queued", "configuring", "configured", "sending", "accepted", "denied", "unknown");
const taskResultCheck = oneOf("pending", "running", "needs_user", "turn_end", "succeeded", "paused", "not_sent", "failed", "interrupted", "cancelled", "unknown");

const wireTaskCheck: Check = x => {
  if (!rec(x)) return false;
  const ok = platformExact(x, {
    dispatchId: shortId,
    attemptId: shortId,
    sendRequestId: sendReqId,
    source: sourceCheck,
    target: checkDispatchTarget,
    ...opt(x, "boundSessionId", idToken),
    ...opt(x, "taskId", idToken),
    ...opt(x, "planMember", v => v === true),
    ...opt(x, "goalVerified", v => v === true),
    ...opt(x, "runId", idToken),
    revision: positive,
    title: noControl(160),
    hostName: noControl(256),
    workspaceName: noControl(512),
    ...opt(x, "sessionName", noControl(512)),
    origin: oneOf("host_default", "session"),
    ...opt(x, "queue", q => platformExact(q, { itemId: shortId, revision: positive, executeBy: positive })),
    statusText: noControl(240),
    ...opt(x, "workbenchRef", shortId),
    actualTruncated: bool,
    requested: checkDispatchModelChoice,
    ...opt(x, "applied", checkDispatchModelChoice),
    ...opt(x, "actual", a => Array.isArray(a) && a.length <= BOT_DISPATCH_ACTUAL_MAX_INLINE && a.every(actualCallCheck)),
    verification: oneOf("pending", "matched", "mismatch", "unknown"),
    delivery: deliveryCheck,
    result: taskResultCheck,
    freshness: oneOf("current", "stale", "offline"),
    updatedAt: positive,
    ...opt(x, "verifiedAt", positive),
    ...opt(x, "progress", progressCheck),
    ...opt(x, "evidenceRef", shortId),
    files: f => Array.isArray(f) && f.length <= BOT_DISPATCH_FILES_MAX && f.every(item => platformExact(item, { ref: shortId, name: noControl(256) }))
      && new Set(f.map((item: { ref: string }) => item.ref)).size === f.length,
    canOpenWorkbench: bool,
    ...opt(x, "reasonCode", shortId),
    ...opt(x, "receiptMessageId", shortId),
  });
  if (!ok) return false;
  const target = x.target as DispatchTarget;
  if (target.mode === "continue" && x.boundSessionId !== undefined && x.boundSessionId !== target.sessionId) return false;
  if (x.result === "succeeded" && (x.delivery !== "accepted" || x.verification !== "matched" || !x.runId || !x.evidenceRef)) return false;
  if (x.goalVerified && (x.result !== "succeeded" || x.freshness !== "current" || !x.taskId)) return false;
  return true;
};

const targetOptionCheck: Check = x => {
  if (!rec(x)) return false;
  const base = { label: noControl(256), revision: positive, expiresAt: positive };
  if (x.kind === "host" || x.kind === "workspace") {
    return platformExact(x, { ...base, kind: oneOf("host", "workspace"), optionId: idToken });
  }
  if (x.kind === "target") {
    return platformExact(x, {
      ...base,
      kind: oneOf("target"),
      targetRef: idToken,
      mode: oneOf("create", "continue"),
      route: routeCheck,
      ...opt(x, "sessionId", idToken),
    });
  }
  return false;
};

const optionPageCheck: Check = x => rec(x) && platformExact(x, {
  items: v => Array.isArray(v) && v.length <= BOT_DISPATCH_CATALOG_MAX_PAGE && v.every(targetOptionCheck),
  revision: positive,
  ...opt(x, "nextCursor", idToken),
});

const boundCheck: Check = x => rec(x) && platformExact(x, {
  dispatchId: shortId,
  attemptId: shortId,
  sendRequestId: sendReqId,
  target: checkDispatchTarget,
  choice: checkDispatchModelChoice,
  catalogRevision: digest,
  configRevision: digest,
  instructionDigest: digest,
  bindingDigest: digest,
  executeBy: positive,
  originRevision: nonNeg,
  sourceRevision: nonNeg,
});

// ---------------------------------------------------------------------------
// App ↔ Runtime parsers
// ---------------------------------------------------------------------------

export function isBotDispatchLookupArgs(raw: unknown): boolean {
  return rec(raw) && typeof raw.namespace === "string"
    && (BOT_DISPATCH_LOOKUP_NAMESPACES as readonly string[]).includes(raw.namespace);
}

export function parseBotDispatchLookupArgs(raw: unknown): BotDispatchLookupArgs | null {
  return platformParseData(raw, x => rec(x) && platformExact(x, {
    ...version,
    ...topicFields(x),
    namespace: oneOf(...BOT_DISPATCH_LOOKUP_NAMESPACES),
    operationId: isBotPrivateOperationId,
  }));
}

export function parseBotDispatchLookupResult(raw: unknown): BotDispatchLookupResult | null {
  return platformParseData(raw, x => {
    if (!rec(x)) return false;
    if (x.state === "pending" || x.state === "unknown") {
      return platformExact(x, { ...version, state: oneOf("pending", "unknown") });
    }
    if (x.state !== "recorded") return false;
    return platformExact(x, {
      ...version,
      state: oneOf("recorded"),
      ref: r => {
        if (!rec(r)) return false;
        switch (r.kind) {
          case "origin": return platformExact(r, { kind: oneOf("origin"), originRef: shortId, originRevision: positive });
          case "preview": return platformExact(r, { kind: oneOf("preview"), previewId: shortId });
          case "task": return platformExact(r, { kind: oneOf("task"), dispatchId: shortId, attemptId: shortId });
          case "dismissed": return platformExact(r, { kind: oneOf("dismissed"), originRef: shortId, ...opt(r, "previewId", shortId) });
          default: return false;
        }
      },
    });
  });
}

export function isBotDispatchTaskChanged(value: unknown): value is BotDispatchTaskChanged {
  return rec(value) && platformExact(value, {
    ...version,
    t: oneOf("bot/private/changed"),
    threadId,
    kind: oneOf("task"),
    id: shortId,
    revision: positive,
  });
}

export function isBotDispatchPreviewChanged(value: unknown): value is BotDispatchPreviewChanged {
  return rec(value) && platformExact(value, {
    ...version,
    t: oneOf("bot/private/changed"),
    threadId,
    kind: oneOf("preview"),
    id: shortId,
    revision: positive,
    originRef: shortId,
  });
}

function planIds(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= BOT_DISPATCH_PLAN_MAX_ITEMS && value.every(shortId)
    && new Set(value).size === value.length;
}

function planItems(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > BOT_DISPATCH_PLAN_MAX_ITEMS) return false;
  const previous = new Set<string>(), attempts = new Set<string>(), dispatches = new Set<string>();
  for (const item of value) {
    if (!rec(item) || !platformExact(item, {
      previewId: shortId, title: noControl(160), dependsOn: planIds,
      state: oneOf("pending", "waiting", "submitted", "cancelled", "expired"),
      ...(item.state === "submitted" ? { dispatchId: shortId, attemptId: shortId } : {}),
    })) return false;
    const row = item as unknown as DispatchPlanItem;
    if (previous.has(row.previewId) || !row.dependsOn.every(id => previous.has(id))) return false;
    previous.add(row.previewId);
    if (row.attemptId && row.dispatchId) {
      if (attempts.has(row.attemptId) || dispatches.has(row.dispatchId)) return false;
      attempts.add(row.attemptId);
      dispatches.add(row.dispatchId);
    }
  }
  return true;
}

export function parseBotDispatchConfigRpcArgs<M extends BotDispatchConfigMethod>(
  method: M,
  raw: unknown,
): BotDispatchConfigRpcArgsMap[M] | null {
  return platformParseData(raw, x => {
    if (!rec(x)) return false;
    const base = { ...version, ...topicFields(x) };
    switch (method) {
      case "bot/dispatch/plans":
        return platformExact(x, { ...base, ...opt(x, "cursor", shortId) });
      case "bot/dispatch/plan":
        return platformExact(x, { ...base, ...(Object.hasOwn(x, "previewId") ? { previewId: shortId } : { turnId: shortId }),
          ...opt(x, "operationId", isBotPrivateOperationId) });
      case "bot/dispatch/control": {
        const common = { ...base, turnId: shortId, operationId: isBotPrivateOperationId, expectedRevision: positive };
        if (x.action === "authorize") return platformExact(x, { ...common, action: oneOf("authorize"),
          items: rows => Array.isArray(rows) && rows.length > 0 && rows.length <= BOT_DISPATCH_PLAN_MAX_ITEMS
            && rows.every(row => platformExact(row, { previewId: shortId, confirmId: shortId, expectedRevision: positive,
              bindingDigest: digest, choice: checkDispatchModelChoice })) && planIds(rows.map(row => row.previewId)) });
        if (x.action === "withdraw" || x.action === "cancel") return platformExact(x, { ...common, action: oneOf("withdraw", "cancel"),
          previewIds: ids => planIds(ids) && ids.length > 0 });
        return platformExact(x, { ...common, action: oneOf("pause", "resume") });
      }
      case "bot/dispatch/origin": {
        const common = { ...base, operationId: isBotPrivateOperationId };
        switch (x.kind) {
          case "message": return platformExact(x, { ...common, kind: oneOf("message"), turnId: shortId, userMessageId: shortId });
          case "pending": return platformExact(x, { ...common, kind: oneOf("pending"), confirmId: shortId });
          case "direct": return platformExact(x, {
            ...common, kind: oneOf("direct"), text: instructionText,
            ...opt(x, "replace", r => platformExact(r, { itemId: shortId, queueRevision: positive })),
          });
          case "recheck": return platformExact(x, {
            ...common, kind: oneOf("recheck"), dispatchId: shortId, attemptId: shortId,
            ...opt(x, "queueRevision", positive),
          });
          default: return false;
        }
      }
      case "bot/dispatch/options": {
        const hasOrigin = Object.hasOwn(x, "originRef");
        const hasPreview = Object.hasOwn(x, "previewId");
        if (hasOrigin === hasPreview) return false;
        return platformExact(x, {
          ...base,
          ...(hasOrigin ? { originRef: shortId } : { previewId: shortId }),
          ...opt(x, "parentOptionId", idToken),
          ...opt(x, "expectedRevision", positive),
          ...opt(x, "cursor", idToken),
          ...opt(x, "limit", v => positive(v) && Number(v) <= BOT_PRIVATE_MAX_LIMIT),
        });
      }
      case "bot/dispatch/prepare": {
        const hasTarget = Object.hasOwn(x, "targetRef");
        const hasOptRev = Object.hasOwn(x, "optionsRevision");
        if (hasTarget !== hasOptRev) return false;
        return platformExact(x, {
          ...base,
          operationId: isBotPrivateOperationId,
          originRef: shortId,
          originRevision: positive,
          ...(hasTarget ? { targetRef: idToken, optionsRevision: positive } : {}),
        });
      }
      case "bot/dispatch/preview":
        return platformExact(x, { ...base, previewId: shortId });
      case "bot/dispatch/models":
        return platformExact(x, {
          ...base,
          previewId: shortId,
          expectedRevision: positive,
          catalogRevision: digest,
          ...opt(x, "cursor", idToken),
          ...opt(x, "limit", v => positive(v) && Number(v) <= BOT_DISPATCH_CATALOG_MAX_PAGE),
        });
      case "bot/dispatch/revise": {
        const hasTarget = Object.hasOwn(x, "targetRef");
        const hasPick = Object.hasOwn(x, "pick");
        if (Number(hasTarget) + Number(hasPick) + Number(Object.hasOwn(x, "instruction")) !== 1) return false;
        return platformExact(x, {
          ...base,
          previewId: shortId,
          operationId: isBotPrivateOperationId,
          expectedRevision: positive,
          ...(hasTarget ? { targetRef: idToken, optionsRevision: positive } : hasPick ? { pick: modelPickCheck } : { instruction: instructionText }),
        });
      }
      case "bot/dispatch/confirm":
        return platformExact(x, {
          ...base,
          previewId: shortId,
          confirmId: shortId,
          operationId: isBotPrivateOperationId,
          expectedRevision: positive,
          bindingDigest: digest,
          choice: checkDispatchModelChoice,
          scope: oneOf("session"),
          ...opt(x, "secondCheckConfirmed", v => v === true),
        });
      case "bot/dispatch/dismiss": {
        const hasPreview = Object.hasOwn(x, "previewId");
        const hasOrigin = Object.hasOwn(x, "originRef");
        if (hasPreview === hasOrigin) return false;
        return platformExact(x, {
          ...base,
          operationId: isBotPrivateOperationId,
          expectedRevision: positive,
          ...(hasPreview ? { previewId: shortId } : { originRef: shortId }),
        });
      }
      case "bot/dispatch/inspect":
        return platformExact(x, { ...base, dispatchId: shortId, attemptId: shortId });
      case "bot/dispatch/calls":
        return platformExact(x, {
          ...base,
          dispatchId: shortId,
          attemptId: shortId,
          expectedRevision: positive,
          ...opt(x, "cursor", idToken),
          ...opt(x, "limit", v => positive(v) && Number(v) <= BOT_DISPATCH_ACTUAL_MAX_INLINE),
        });
      case "bot/dispatch/personal/inspect":
        return platformExact(x, { ...base, hostId, sessionId: idToken });
      case "bot/private/resolve":
        return platformExact(x, {
          ...base,
          ref: shortId,
          kind: oneOf("navigate", "file", "workbench"),
          ...opt(x, "dispatchId", shortId),
          ...opt(x, "attemptId", shortId),
        }) && (x.kind !== "file" || (Object.hasOwn(x, "dispatchId") && Object.hasOwn(x, "attemptId")));
      default:
        return false;
    }
  });
}

export function parseBotDispatchConfigResult<M extends BotDispatchConfigMethod>(
  method: M,
  raw: unknown,
): BotDispatchConfigResults[M] | null {
  return platformParseData(raw, x => {
    if (!rec(x) || utf8(JSON.stringify(x)).length > BOT_PRIVATE_PAGE_BYTES) return false;
    switch (method) {
      case "bot/dispatch/plans":
        return platformExact(x, { ...version, ...opt(x, "nextCursor", shortId),
          entries: rows => Array.isArray(rows) && rows.length <= BOT_PRIVATE_MAX_LIMIT
            && rows.every(item => platformExact(item, { previewId: shortId, originRevision: positive, turnId: shortId, state: oneOf("pending", "waiting") }))
            && new Set(rows.map(row => row.previewId)).size === rows.length });
      case "bot/dispatch/plan":
      case "bot/dispatch/control":
        return platformExact(x, { ...version, turnId: shortId, revision: positive, paused: bool, items: planItems,
          ...opt(x, "operationRecorded", bool) });
      case "bot/dispatch/origin":
        return platformExact(x, {
          ...version,
          originRef: shortId,
          originRevision: positive,
          expiresAt: positive,
          ...opt(x, "previewId", shortId),
        });
      case "bot/dispatch/options":
        return platformExact(x, {
          ...version,
          items: v => Array.isArray(v) && v.length <= BOT_DISPATCH_CATALOG_MAX_PAGE && v.every(targetOptionCheck),
          revision: positive,
          ...opt(x, "nextCursor", idToken),
        });
      case "bot/dispatch/prepare":
        return x.kind === "preview"
          ? platformExact(x, { ...version, kind: oneOf("preview"), preview: previewCheck })
          : platformExact(x, { ...version, kind: oneOf("select"), originRef: shortId, originRevision: positive, page: optionPageCheck });
      case "bot/dispatch/preview":
        return platformExact(x, { ...version, preview: previewCheck, ...opt(x, "expired", v => v === true) });
      case "bot/dispatch/models":
        return platformExact(x, { ...version, catalog: catalogCheck });
      case "bot/dispatch/revise":
        return platformExact(x, { ...version, preview: previewCheck });
      case "bot/dispatch/confirm":
        return platformExact(x, {
          ...version,
          operationId: isBotPrivateOperationId,
          dispatchId: shortId,
          attemptId: shortId,
          task: wireTaskCheck,
        });
      case "bot/dispatch/dismiss":
        return platformExact(x, {
          ...version,
          state: oneOf("cancelled", "already_claimed"),
          ...opt(x, "dispatchId", shortId),
          ...opt(x, "attemptId", shortId),
        });
      case "bot/dispatch/inspect":
        return platformExact(x, { ...version, task: wireTaskCheck });
      case "bot/dispatch/calls":
        return platformExact(x, {
          ...version,
          items: v => Array.isArray(v) && v.length <= BOT_DISPATCH_ACTUAL_MAX_INLINE && v.every(actualCallCheck),
          ...opt(x, "nextCursor", idToken),
        });
      case "bot/dispatch/personal/inspect":
        return platformExact(x, {
          ...version,
          hostId,
          sessionId: idToken,
          queueRevision: positive,
          paused: bool,
          reason: v => typeof v === "string" && v.length <= 512,
          items: v => Array.isArray(v) && v.length <= 128 && v.every(item => rec(item) && platformExact(item, {
            itemId: shortId,
            ...opt(item, "dispatchId", shortId),
            ...opt(item, "attemptId", shortId),
            state: oneOf("waiting", "configuring", "sending", "accepted", "unknown", "paused"),
            textDigest: digest,
            text: instructionText,
            revision: positive,
            ...opt(item, "executeBy", positive),
            ...opt(item, "boundChoice", checkDispatchModelChoice),
            ...opt(item, "legacyUnbound", f => f === true),
            ...opt(item, "reasonCode", shortId),
          })),
        });
      case "bot/private/resolve":
        switch (x.kind) {
          case "navigate": return platformExact(x, { ...version, kind: oneOf("navigate"), target: oneOf("message", "approval", "task"), id: shortId });
          case "file": return platformExact(x, { ...version, kind: oneOf("file"), hostId, sessionId: idToken, seq: nonNeg, index: nonNeg, name: noControl(256) });
          case "workbench": return platformExact(x, { ...version, kind: oneOf("workbench"), hostId, hostName: noControl(256), sessionId: idToken, workspaceName: noControl(512) });
          default: return false;
        }
      default:
        return false;
    }
  });
}

/** Validate `bot/private/records` when `dispatchConfig` is negotiated (permits non-empty `tasks`). */
export function parseDispatchRecordsTasks(tasks: unknown): DispatchWireTask[] | null {
  return platformParseData(tasks, v => Array.isArray(v) && v.length <= BOT_PRIVATE_MAX_LIMIT
    && v.every(wireTaskCheck) && new Set(v.map((t: DispatchWireTask) => t.attemptId)).size === v.length);
}

export function isValidDispatchActionMessageId(value: unknown): boolean {
  return actionMessageId(value);
}

// ---------------------------------------------------------------------------
// Gateway / Bridge paired lease & RPC parsers
// ---------------------------------------------------------------------------

export function parseBotDshConfigLeaseRequest(raw: unknown): BotDshConfigLeaseRequest | null {
  return platformParseData(raw, x => rec(x) && platformExact(x, {
    ...version,
    accountId,
    botId: idToken,
    hostId,
    grantEpoch: positive,
    route: routeCheck,
    requestedCaps: caps => Array.isArray(caps) && caps.length > 0 && caps.length <= BOT_DSH_CONFIG_METHODS.length
      && caps.every(c => isBotDshConfigAllowedForRoute((x.route as BotDispatchRoute), String(c)))
      && new Set(caps).size === caps.length,
  }));
}

export function parseBotDshConfigSignedLease(v: unknown): PlatformSigned<"bot-dsh-config-lease"> | null {
  const lease = parsePlatformSigned(v);
  return lease?.purpose === "bot-dsh-config-lease" ? lease : null;
}

export function parseBotDshConfigLeasePair(raw: unknown): BotDshConfigLeasePair | null {
  return platformParseData(raw, x => {
    if (!rec(x)) return false;
    const ok = platformExact(x, {
      ...version,
      lease: l => parsePlatformSigned(l)?.purpose === "bot-dsh-lease",
      configLease: l => parseBotDshConfigSignedLease(l) !== null,
    });
    if (!ok) return false;
    const ord = parsePlatformSigned(x.lease) as PlatformSigned<"bot-dsh-lease">;
    const cfg = parseBotDshConfigSignedLease(x.configLease)!;
    return checkConfigLeaseMatchesOrdinary(ord, cfg);
  });
}

export function checkConfigLeaseMatchesOrdinary(
  ordinary: PlatformSigned<"bot-dsh-lease">,
  config: PlatformSigned<"bot-dsh-config-lease">,
  ordinaryDigestHex?: string,
): boolean {
  const o = ordinary.payload;
  const c = config.payload;
  if (o.policyRevision === undefined || c.policyRevision !== o.policyRevision) return false;
  if (c.pairedLeaseId !== o.leaseId) return false;
  if (ordinaryDigestHex !== undefined && c.pairedLeaseDigest !== ordinaryDigestHex) return false;
  if (c.accountId !== o.accountId || c.nodeId !== o.nodeId || c.nodeKeyFingerprint !== o.nodeKeyFingerprint
    || c.hostId !== o.hostId || c.hostPublicKey !== o.hostPublicKey || c.botHostGrantEpoch !== o.botHostGrantEpoch) return false;
  if (platformCanonicalJson(c.authEpoch) !== platformCanonicalJson(o.authEpoch)) return false;
  if (c.expiresAt > o.expiresAt || c.expiresAt - c.issuedAt > BOT_DSH_LEASE_MAX_MS || c.expiresAt <= c.issuedAt) return false;
  return c.allowedMethods.every(m => isBotDshConfigAllowedForRoute(c.route, m));
}

export function botDshConfigScopeDigest(
  input: {
    readonly leaseId: string;
    readonly pairedLeaseDigest: string;
    readonly accountId: string;
    readonly nodeId: string;
    readonly botId: string;
    readonly hostId: string;
    readonly route: BotDispatchRoute;
    readonly grantEpoch: number;
    readonly policyRevision: number;
    readonly authEpoch: Readonly<BotDshAuthEpoch>;
    readonly allowedMethods: readonly BotDshConfigMethod[];
    readonly enforcementMode: "mandatory" | "optional";
  },
  sha256Hex: (value: string) => string,
): string {
  return sha256Hex(platformCanonicalJson([
    "dispatch/config-v1",
    input.leaseId,
    input.pairedLeaseDigest,
    input.accountId,
    input.nodeId,
    input.botId,
    input.hostId,
    input.route,
    input.grantEpoch,
    input.policyRevision,
    input.authEpoch,
    [...input.allowedMethods].sort(),
    input.enforcementMode,
  ]));
}

export function botDshConfigConnectionScopeDigest(
  authEpoch: unknown,
  offerScopeDigest: string,
  sha256Hex: (value: string) => string,
): string {
  return sha256Hex(platformCanonicalJson(["dispatch-config-connection/v1", authEpoch, offerScopeDigest]));
}

export function parseDshConfigCatalogArgs(raw: unknown): DshConfigCatalogArgs | null {
  return platformParseData(raw, x => rec(x) && platformExact(x, {
    ...version,
    target: checkDispatchTarget,
    ...opt(x, "cursor", idToken),
    ...opt(x, "limit", v => positive(v) && Number(v) <= BOT_DISPATCH_CATALOG_MAX_PAGE),
  }));
}

export function parseDshConfigOpenArgs(raw: unknown): DshConfigOpenArgs | null {
  return platformParseData(raw, x => rec(x) && platformExact(x, {
    ...version,
    bound: b => boundCheck(b) && (b as DshConfigBound).target.mode === "create",
  }));
}

export function parseDshConfigOpenReply(raw: unknown): DshConfigOpenReply | null {
  return platformParseData(raw, x => rec(x) && platformExact(x, {
    dispatchId: shortId,
    sessionId: idToken,
    workspaceId: idToken,
    revision: positive,
    boundConfigRevision: digest,
    ...opt(x, "defaultDrifted", v => v === true),
    ...opt(x, "nonBlank", v => v === true),
  }));
}

export function parseDshConfigSendArgs(raw: unknown): DshConfigSendArgs | null {
  return platformParseData(raw, x => {
    if (!rec(x)) return false;
    const ok = platformExact(x, {
      ...version,
      bound: boundCheck,
      sessionId: idToken,
      text: instructionText,
      ...opt(x, "cursor", idToken),
      ...opt(x, "boundConfigRevision", digest),
    });
    if (!ok) return false;
    const b = x.bound as DshConfigBound;
    if (b.target.mode === "continue" && b.target.sessionId !== x.sessionId) return false;
    if (b.target.route === "personal" && !Object.hasOwn(x, "cursor")) return false;
    if (b.target.mode === "create" && !Object.hasOwn(x, "boundConfigRevision")) return false;
    return true;
  });
}

export function parseDshConfigSendReply(raw: unknown): DshConfigSendReply | null {
  return platformParseData(raw, x => rec(x) && platformExact(x, {
    dispatchId: shortId,
    sessionId: idToken,
    sendRequestId: sendReqId,
    applied: checkDispatchModelChoice,
    accepted: v => v === true,
    revision: positive,
  }));
}

export function parseDshConfigInspectArgs(raw: unknown): DshConfigInspectArgs | null {
  return platformParseData(raw, x => rec(x) && platformExact(x, {
    ...version,
    dispatchId: shortId,
    attemptId: shortId,
    sendRequestId: sendReqId,
    ...opt(x, "sessionId", idToken),
    ...opt(x, "cursor", idToken),
    ...opt(x, "limit", v => positive(v) && Number(v) <= BOT_DISPATCH_ACTUAL_MAX_INLINE),
  }));
}

export function parseDshConfigInspectReply(raw: unknown): DshConfigInspectReply | null {
  return platformParseData(raw, x => rec(x) && platformExact(x, {
    delivery: deliveryCheck,
    ...opt(x, "sessionId", idToken),
    revision: positive,
    ...opt(x, "applied", checkDispatchModelChoice),
    ...opt(x, "actual", a => Array.isArray(a) && a.length <= BOT_DISPATCH_ACTUAL_MAX_INLINE && a.every(actualCallCheck)),
    ...opt(x, "actualTruncated", bool),
    ...opt(x, "nextCursor", idToken),
    verification: oneOf("pending", "matched", "mismatch", "unknown"),
    ...opt(x, "runId", idToken),
    observedAt: positive,
    ...opt(x, "boundConfigRevision", digest),
    ...opt(x, "executionEnded", bool),
    ...opt(x, "turnOutcome", oneOf("completed", "failed", "cancelled", "interrupted", "unknown")),
    ...opt(x, "sessionBusy", bool),
    ...opt(x, "pendingInteraction", bool),
    ...opt(x, "files", f => Array.isArray(f) && f.length <= BOT_DISPATCH_FILES_MAX
      && f.every(item => platformExact(item, { seq: nonNeg, index: nonNeg, name: noControl(256) }))),
    ...opt(x, "reasonCode", shortId),
  }));
}

export function parseDshDispatchWatchArgs(raw: unknown): DshDispatchWatchArgs | null {
  return platformParseData(raw, x => rec(x) && platformExact(x, {
    ...version,
    dispatchId: shortId,
    attemptId: shortId,
    sendRequestId: sendReqId,
    sessionId: idToken,
  }));
}

export function parseDshDispatchWatchReply(raw: unknown): DshDispatchWatchReply | null {
  return platformParseData(raw, x => rec(x) && platformExact(x, {
    watching: v => v === true,
    dispatchId: shortId,
    attemptId: shortId,
    sessionId: idToken,
  }));
}

export function parseDshDispatchUnwatchArgs(raw: unknown): DshDispatchUnwatchArgs | null {
  return platformParseData(raw, x => rec(x) && platformExact(x, {
    ...version,
    dispatchId: shortId,
    attemptId: shortId,
  }));
}

export function parseDshDispatchUnwatchReply(raw: unknown): DshDispatchUnwatchReply | null {
  return platformParseData(raw, x => rec(x) && platformExact(x, {
    unwatched: v => v === true,
  }));
}

export function parseDshDispatchChangedEvent(raw: unknown): DshDispatchChangedEvent | null {
  return platformParseData(raw, x => rec(x) && platformExact(x, {
    t: oneOf("event"),
    event: oneOf("dispatch/changed"),
    ...version,
    dispatchId: shortId,
    attemptId: shortId,
    sessionId: idToken,
    eventKind: oneOf(...DSH_DISPATCH_WATCH_EVENT_KINDS),
    seq: nonNeg,
    at: positive,
  }));
}

/** Canonical digest binding every security-relevant property of a preview / confirmed dispatch. */
export function computeDispatchBindingDigest(
  input: {
    readonly previewId: string;
    readonly originRef: string;
    readonly confirmId: string;
    readonly accountId: string;
    readonly nodeId: string;
    readonly botId: string;
    readonly threadId: string;
    readonly target: DispatchTarget;
    readonly instructionDigest: string;
    readonly catalogRevision: string;
    readonly configRevision: string;
    readonly choice: DispatchModelChoice;
    readonly scope: "session";
    readonly executeBy?: number;
    readonly humanSourceDigest?: string;
    readonly policyRevision?: number;
    readonly grantEpoch?: number;
    readonly switchRevision?: number;
  },
  sha256Hex: (value: string) => string,
): string {
  return sha256Hex(platformCanonicalJson([
    "cetus/dispatch-binding/v1",
    input.previewId,
    input.originRef,
    input.confirmId,
    input.accountId,
    input.nodeId,
    input.botId,
    input.threadId,
    input.target,
    input.instructionDigest,
    input.catalogRevision,
    input.configRevision,
    input.choice,
    input.scope,
    input.executeBy ?? null,
    input.humanSourceDigest ?? null,
    input.policyRevision ?? null,
    input.grantEpoch ?? null,
    input.switchRevision ?? null,
  ]));
}

export type { BotDshConfigLease, BotDshAuthEpoch };
export { isBotNodeId };
