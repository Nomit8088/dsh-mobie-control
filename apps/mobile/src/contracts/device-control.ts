/** Phone-owned administration contract. Never expose this surface as model tools. */
export type DeviceCapabilityStatus = "unconfigured" | "system_permission_required" | "partial" | "available" | "temporarily_unavailable" | "unsupported" | "unknown";
export type DeviceResourceKind = "app" | "file" | "directory" | "media" | "calendar";
export type DeviceGrantAction = "observe" | "act" | "read" | "create" | "modify" | "rename" | "move" | "delete";
export interface DeviceControlResource {
  resourceId: string;
  kind: DeviceResourceKind;
  displayName: string;
  /** Package + Android profile, or provider identity; never a raw access credential. */
  identitySummary?: string;
  userId?: string;
  systemActions: DeviceGrantAction[];
}
export interface DeviceControlSource {
  sourceId: string;
  kind: "local" | "host";
  displayName: string;
  enabled: boolean;
  /** Offline is availability, not an authorization state. */
  online: boolean;
  dataDestination: string;
}
export interface DeviceControlGrant {
  grantId: string;
  sourceId: string;
  resourceId: string;
  actions: DeviceGrantAction[];
  lifetime: "persistent" | "task";
  taskId?: string;
}
export interface DeviceControlCapability {
  id: string;
  label: string;
  status: DeviceCapabilityStatus;
  detail?: string;
  canRequestSystemPermission?: boolean;
  /** Actual OS access, independent of grants to any assistant or paired computer. */
  systemPermission?: { status: "granted" | "partial" | "denied" | "unknown" | "not_required"; canAskAgain: boolean };
}
export interface DeviceControlRequest {
  requestId: string;
  sourceId: string;
  taskId: string;
  taskSummary: string;
  targetSummary: string;
  actions: DeviceGrantAction[];
  state: "pending" | "approved" | "denied" | "cancelled" | "expired" | "superseded";
  deadlineAt: string;
  selectionRevision: number;
  resolvedResource?: DeviceControlResource;
  needsSelection: boolean;
  selectionKind?: "app" | "file" | "directory";
  /** Trusted selector compared intent with actual identity. */
  selectionChanged?: boolean;
  originalTargetSummary?: string;
  /** New pending request replaces a superseded intent; original stays in history. */
  replacesRequestId?: string;
  dataDestination: string;
}
export interface DeviceControlTask {
  taskId: string;
  sourceId: string;
  summary: string;
  state: string;
  controlsUi: boolean;
  /** Exact task generation for phone-owned pause/resume compare-and-set. */
  generation?: number;
}
/** Deliberately no arbitrary payload field: no captured or entered content. */
export interface DeviceControlAudit {
  auditId: string;
  at: string;
  sourceId: string;
  resourceSummary: string;
  actions: DeviceGrantAction[];
  decision: string;
  result: string;
}
export interface DeviceControlSnapshot {
  revision: number;
  settings: { schemaVersion: 2; paused: boolean; confirmFinalSubmission: boolean; revision: number };
  capabilities: DeviceControlCapability[];
  sources: DeviceControlSource[];
  resources: DeviceControlResource[];
  grants: DeviceControlGrant[];
  tasks: DeviceControlTask[];
  requests: DeviceControlRequest[];
  audit: DeviceControlAudit[];
  migrationPending: boolean;
  /** Display-only legacy access; these rows are not v2 resources or grants. */
  migrationDirectories?: { displayName: string; mode: "ro" | "rw"; available: boolean }[];
  /** Only actually verified adapters belong here. Empty means manual handoff. */
  submissionAdapters: string[];
}
export interface DeviceControlApi {
  /** Refresh actual OS permissions, not merely cached app intent. */
  snapshot(): Promise<DeviceControlSnapshot>;
  subscribe(listener: () => void): () => void;
  updateSettings(patch: { paused?: boolean; confirmFinalSubmission?: boolean }): Promise<void>;
  stopTask(taskId: string): Promise<void>;
  /** Phone UI only. Pause preserves the goal, not its old observations or actions. */
  pauseTask?(taskId: string, expectedGeneration: number): Promise<void>;
  /** Sends a trusted continuation to the original owner; never executes old work. */
  resumeTask?(taskId: string, expectedGeneration: number): Promise<void>;
  setSourceEnabled(sourceId: string, enabled: boolean): Promise<void>;
  /** Request only; refresh snapshot() for actual OS state. Never grants a source access. */
  ensureSystemPermission(capabilityId: string): Promise<boolean>;
  /** Explicit user navigation: accessibility settings, or this App's permission settings. */
  openSystemPermissionSettings?(capabilityId: string): Promise<void>;
  /** Verified launchable apps from native PackageManager, scoped by Android user. */
  listApps(): Promise<DeviceControlResource[]>;
  /** Native file chooser; app selections use listApps() in the phone UI. */
  pickResource(options: { kind: "app" | "directory" | "file"; writable: boolean; sourceId: string }): Promise<DeviceControlResource | null>;
  /** App act requires observe. Delete is independent and absent by default. */
  saveGrant(input: { sourceId: string; resourceId: string; actions: DeviceGrantAction[] }): Promise<void>;
  revokeGrant(grantId: string): Promise<void>;
  /** User-only native selection + binding, guarded against late callbacks.
   * A changed selection supersedes the original; return its actual resource and
   * selectionChanged=true. Explicit acceptSelectionChange creates the traceable
   * replacement request before approving. Never grant during selection. */
  selectRequestResource(requestId: string, selectedAppResourceId?: string): Promise<DeviceControlRequest | null>;
  /** Transaction checks task/source liveness, generation, epoch, selection revision.
   * Approval creates only a task grant and continuation, never executes the action. */
  decideRequest(input: { requestId: string; selectionRevision: number; decision: "approved" | "denied"; acceptSelectionChange: boolean }): Promise<{ state: DeviceControlRequest["state"] }>;
}
