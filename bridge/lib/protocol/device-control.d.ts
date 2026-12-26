/** Opt-in phone-authoritative control extension; never implied by the legacy device bit. */
import { DEVICE_CONTROL_LIMITS } from "./constants.ts";
import { type WireError } from "./errors.ts";
export declare const DEVICE_CONTROL_METHODS: readonly ["device/control/open", "device/control/status", "device/control/permission/request", "device/control/continue", "device/control/execute", "device/control/operation/get", "device/control/cancel", "device/control/close", "device/control/artifact/read", "device/control/artifact/begin", "device/control/artifact/chunk", "device/control/artifact/seal"];
export type DeviceControlMethod = typeof DEVICE_CONTROL_METHODS[number];
export declare const DEVICE_CONTROL_TASK_STATES: readonly ["created", "ready", "running", "waiting_authorization", "waiting_system_permission", "waiting_unlock", "waiting_confirmation", "waiting_continuation", "paused_user", "succeeded", "failed", "cancelled", "expired"];
export type DeviceControlTaskState = typeof DEVICE_CONTROL_TASK_STATES[number];
export type DeviceControlResourceKind = "app" | "file" | "directory" | "media" | "calendar";
export declare const DEVICE_CONTROL_ACTIONS: readonly ["observe", "act", "read", "create", "modify", "rename", "move", "delete"];
export type DeviceControlAction = typeof DEVICE_CONTROL_ACTIONS[number];
export interface DeviceControlResourceRef {
    resourceId: string;
    kind: DeviceControlResourceKind;
}
/** Hints are display-only. They must never be interpreted as paths or access credentials. */
export interface DeviceControlResourceIntent {
    kind: "file" | "app";
    selection: "existing" | "create";
    displayNameHint?: string;
    locationHint?: string;
    mimeTypes?: string[];
    packageHint?: string;
}
export type DeviceControlPermissionTarget = {
    kind: "resource";
    resourceId: string;
} | {
    kind: "intent";
    intent: DeviceControlResourceIntent;
};
/** Constructed by the trusted adapter, not an LLM tool schema. Source is derived from the authenticated connection. */
export interface DeviceControlOwner {
    ownerId: string;
    originInputId: string;
    ownerEpoch: number;
    hostBootId: string;
    sessionId: string;
    agentId: string;
}
export interface DeviceControlTaskContext {
    taskId: string;
    taskGeneration: number;
}
export interface DeviceControlSettings {
    schemaVersion: 2;
    paused: boolean;
    confirmFinalSubmission: boolean;
    revision: number;
}
export type DeviceControlCapabilityState = "unconfigured" | "system_permission_missing" | "partial" | "available" | "temporarily_unavailable" | "unsupported" | "unknown";
export interface DeviceControlContinuation {
    continuationId: string;
    taskId: string;
    ownerId: string;
    decisionId: string;
    expectedGeneration: number;
    ownerEpoch: number;
    expiresAt: string;
}
export interface DeviceControlImageTransform {
    scaleX: number;
    scaleY: number;
    offsetX: number;
    offsetY: number;
}
export interface DeviceControlImage {
    artifactId: string;
    mediaType: "image/png" | "image/jpeg" | "image/webp";
    width: number;
    height: number;
    bytes: number;
    sha256: string;
    imageToScreen: DeviceControlImageTransform;
}
export interface DeviceControlObservation {
    observationId: string;
    packageName: string;
    userId: string;
    windowId: number;
    rotation: number;
    capturedAt: string;
    expiresAt: string;
    nodes: Array<{
        nodeId: string;
        role?: string;
        text?: string;
        description?: string;
    }>;
    image?: DeviceControlImage;
}
export type DeviceControlOperationPhase = "accepted" | "waiting" | "ready" | "dispatched" | "settled";
export type DeviceControlEffect = "not_started" | "executed" | "unknown";
export type DeviceControlVerification = "passed" | "failed" | "not_checked";
export interface DeviceControlOperationSummary {
    operationId: string;
    phase: DeviceControlOperationPhase;
    effect: DeviceControlEffect;
    verification: DeviceControlVerification;
    error?: WireError;
}
export interface DeviceControlOperationValue extends DeviceControlOperationSummary {
    taskId: string;
    accepted: true;
    result?: Record<string, unknown>;
    waiting?: {
        kind: "authorization" | "system_permission" | "unlock" | "confirmation";
        requestId?: string;
        resourceId?: string;
        actions?: DeviceControlAction[];
        lifetime?: "task";
    };
}
export interface DeviceControlTaskResource {
    resourceId: string;
    kind: DeviceControlResourceKind;
    displayName: string;
    actions: DeviceControlAction[];
}
export interface DeviceControlTaskRequest {
    requestId: string;
    state: DeviceControlPermissionState;
    resolvedResourceId?: string;
    actions: DeviceControlAction[];
}
export interface DeviceControlTaskValue {
    taskId: string;
    generation: number;
    state: DeviceControlTaskState;
    deadlineAt: string;
    reason?: string;
    continuation?: DeviceControlContinuation;
    /** Metadata projected from current source grants and this task's requests only. */
    resources?: DeviceControlTaskResource[];
    requests?: DeviceControlTaskRequest[];
}
/** Terminal/reconnected queries are deliberately incapable of carrying content or receipts. */
export interface DeviceControlLedgerValue {
    taskId: string;
    taskState: "succeeded" | "failed" | "cancelled" | "expired";
    taskReason?: string;
    contentAvailable: false;
    operation?: DeviceControlOperationSummary;
}
export type DeviceControlPermissionState = "pending" | "approved" | "denied" | "cancelled" | "expired" | "superseded";
export interface DeviceControlPermissionValue {
    taskId: string;
    requestId: string;
    state: DeviceControlPermissionState;
    target: {
        kind: "resource";
        resourceId: string;
    } | {
        kind: "intent";
        intentId: string;
    };
    actions: DeviceControlAction[];
    lifetime: "task";
    deadlineAt: string;
    waitingKind?: "authorization" | "system_permission";
    resolvedResourceId?: string;
    selectionRevision?: number;
    decisionId?: string;
}
export type DeviceControlOperation = "ui.observe" | "ui.tap" | "ui.longPress" | "ui.scroll" | "ui.setText" | "ui.openApp" | "ui.back" | "file.list" | "file.search" | "file.read" | "file.create" | "file.modify" | "file.rename" | "file.move" | "file.delete" | "media.recent" | "calendar.upcoming";
export interface DeviceControlMethodArgsMap {
    "device/control/open": {
        deviceId: string;
        owner: DeviceControlOwner;
        description?: string;
    };
    "device/control/status": {
        taskId: string;
        owner?: DeviceControlOwner;
    };
    "device/control/permission/request": DeviceControlTaskContext & {
        requestKey: string;
        target: DeviceControlPermissionTarget;
        actions: DeviceControlAction[];
        purpose?: string;
    };
    "device/control/continue": {
        taskId: string;
        owner: DeviceControlOwner;
        expectedGeneration: number;
        continuationId: string;
        decisionId: string;
    };
    "device/control/execute": DeviceControlTaskContext & {
        operationId: string;
        operation: DeviceControlOperation;
        input: Record<string, unknown>;
    };
    "device/control/operation/get": {
        taskId: string;
        operationId: string;
    };
    "device/control/cancel": {
        taskId: string;
        operationId?: string;
        reason?: string;
    };
    "device/control/close": {
        taskId: string;
        reason: string;
    };
    "device/control/artifact/read": DeviceControlTaskContext & {
        artifactId: string;
        offset: number;
        maxBytes: number;
    };
    "device/control/artifact/begin": DeviceControlTaskContext & {
        mediaType: string;
        bytes: number;
        sha256: string;
    };
    "device/control/artifact/chunk": DeviceControlTaskContext & {
        uploadId: string;
        offset: number;
        data: string;
    };
    "device/control/artifact/seal": DeviceControlTaskContext & {
        uploadId: string;
    };
}
export interface DeviceControlArtifactValue {
    artifactId: string;
    mediaType: string;
    bytes: number;
    sha256: string;
    expiresAt: string;
}
export interface DeviceControlArtifactReadValue {
    artifactId: string;
    offset: number;
    data: string;
    length: number;
    bytes: number;
    sha256: string;
    eof: boolean;
}
export interface DeviceControlMethodValueMap {
    "device/control/open": DeviceControlTaskValue;
    "device/control/status": DeviceControlTaskValue | DeviceControlLedgerValue;
    "device/control/permission/request": DeviceControlPermissionValue;
    "device/control/continue": DeviceControlTaskValue & {
        duplicate?: boolean;
    };
    "device/control/execute": DeviceControlOperationValue;
    "device/control/operation/get": DeviceControlOperationValue | DeviceControlLedgerValue;
    "device/control/cancel": DeviceControlTaskValue | DeviceControlOperationValue;
    "device/control/close": DeviceControlTaskValue;
    "device/control/artifact/read": DeviceControlArtifactReadValue;
    "device/control/artifact/begin": {
        uploadId: string;
        chunkBytes: number;
        expiresAt: string;
    };
    "device/control/artifact/chunk": {
        uploadId: string;
        received: number;
    };
    "device/control/artifact/seal": DeviceControlArtifactValue;
}
export type DeviceControlRequest<M extends DeviceControlMethod = DeviceControlMethod> = M extends DeviceControlMethod ? {
    t: "req";
    id: string;
    method: M;
    args: DeviceControlMethodArgsMap[M];
} : never;
export interface DeviceControlEventFrame {
    t: "device/control/event";
    taskId: string;
    generation: number;
    seq: number;
    event: {
        type: "task" | "permission" | "operation" | "policy";
        state?: DeviceControlTaskState;
        requestId?: string;
        decisionId?: string;
        continuation?: DeviceControlContinuation;
        operation?: DeviceControlOperationSummary;
        policyEpoch?: number;
        settingsRevision?: number;
        reason?: string;
    };
}
export type DeviceControlLimits = {
    -readonly [K in keyof typeof DEVICE_CONTROL_LIMITS]: number;
};
export declare function validateDeviceControlOwner(value: unknown): DeviceControlOwner;
export declare function validateDeviceControlResourceIntent(value: unknown): DeviceControlResourceIntent;
/** Decode canonical padded base64 only, bounded before allocating the raw buffer. */
export declare function decodeDeviceControlChunk(value: unknown, maxBytes?: number): Uint8Array;
export declare function validateDeviceControlOperation(operation: unknown, value: unknown): Record<string, unknown>;
export declare function isDeviceControlMethod(value: string): value is DeviceControlMethod;
/** All extension use is opt-in on both ends; legacy `device` grants no v2 authority. */
export declare function negotiateDeviceControlCapabilities(local: readonly string[], remote: readonly string[]): string[];
export declare function assertDeviceControlCapability(capabilities: readonly string[]): void;
/** Hard wire ceilings; deployment/phone budgets may only narrow these values. */
export declare function negotiateDeviceControlLimits(local?: Partial<DeviceControlLimits>, remote?: Partial<DeviceControlLimits>): DeviceControlLimits;
export declare function assertDeviceControlFrameBudget(frame: unknown, maxBytes?: number): void;
export declare function validateDeviceControlArgs<M extends DeviceControlMethod>(method: M, value: unknown): DeviceControlMethodArgsMap[M];
export declare function parseDeviceControlRequest(value: unknown, capabilities: readonly string[]): DeviceControlRequest;
export declare function makeDeviceControlRequest<M extends DeviceControlMethod>(id: string, method: M, args: DeviceControlMethodArgsMap[M], capabilities: readonly string[]): DeviceControlRequest<M>;
export declare function validateDeviceControlContinuation(value: unknown): DeviceControlContinuation;
export declare function parseDeviceControlEvent(value: unknown, capabilities: readonly string[]): DeviceControlEventFrame;
export declare function makeDeviceControlEvent(input: Omit<DeviceControlEventFrame, "t">, capabilities: readonly string[]): DeviceControlEventFrame;
/** Validate content-free same-source terminal reconciliation before exposing it to a new connection. */
export declare function validateDeviceControlLedger(value: unknown): DeviceControlLedgerValue;
/** Remove trusted receipt material from the model-visible projection. */
export declare function projectDeviceControlTask(value: DeviceControlTaskValue): Omit<DeviceControlTaskValue, "continuation">;
export declare function validateDeviceControlImage(value: unknown): DeviceControlImage;
export declare function validateDeviceControlArtifactRead(value: unknown): DeviceControlArtifactReadValue;
export declare function validateDeviceControlTask(value: unknown, allowDuplicate?: boolean): DeviceControlTaskValue;
export declare function validateDeviceControlPermission(value: unknown): DeviceControlPermissionValue;
export declare function validateDeviceControlOperationValue(value: unknown): DeviceControlOperationValue;
/** Validate reverse-RPC values against the method before releasing them to a model. */
export declare function validateDeviceControlValue<M extends DeviceControlMethod>(method: M, value: unknown): DeviceControlMethodValueMap[M];
