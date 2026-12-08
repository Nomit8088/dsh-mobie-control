/**
 * Workspace classification and default-Workspace resolution for the phone.
 *
 * DSH facts this module is built on (docs/shared/implementation-facts.md §L):
 *  - `ctx.workspaceRegistry.list()` is a SYNCHRONOUS in-memory projection that
 *    performs no persistence reads (§L6), so `workspace/list` needs no
 *    subscription, cache or incremental reconciliation;
 *  - session ownership is fixed at creation and there is no cross-workspace
 *    attach verb (§L1), so this module never moves sessions;
 *  - DSH's own "default Workspace" is a first-use/empty-history concept with no
 *    public id accessor (§L5/§L8), so the phone default comes from bridge config.
 *
 * Everything here degrades gracefully: when the host composes no workspace
 * controller (non-web profiles, §L9) the capability is simply not advertised.
 */
import { isAbsolute } from "node:path";
import {
  BridgeError,
  type SessionSummary,
  type WorkspaceListValue,
  type WorkspaceSummary,
} from "@dsh-mobile/protocol";
import {
  UNGROUPED_CONTAINER_KEY,
  containerKeyFor,
  effectiveContainerOrder,
  reorderContainer,
  type ManualOrderStore,
} from "./sessions.ts";

/** Minimal shape of `ctx.workspaceRegistry` (a Workspace entity accessor). */
interface WorkspaceEntityLike {
  readonly id: string;
  readonly path: string;
  readonly title: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly sessionIds: readonly string[];
}

export interface WorkspaceRegistryLike {
  list(): WorkspaceEntityLike[];
  get(id: string): WorkspaceEntityLike | undefined;
  readonly archivedSessionIds: readonly string[];
  /**
   * Registry-global pin set, most recently pinned first (protocol §5.8.4).
   * Optional because not every host exposes one: `undefined` means "no pin set",
   * which the phone must not confuse with an empty one.
   */
  readonly pinnedSessionIds?: readonly string[];
}

/** Minimal shape of the `workspaceController` Remote service we consume. */
export interface WorkspaceControllerLike {
  create(request: { path: string }): Promise<{ workspace: { workspaceId: string; path: string; title: string } }>;
  rename?(request: { workspaceId: string; title: string }): Promise<{ workspace: { workspaceId: string; path: string; title: string } }>;
  delete?(request: { workspaceId: string }): Promise<{ deleted: true }>;
  /**
   * Session organization verbs (protocol §5.8.2/§5.8.4). Each is optional so a
   * host that composes a partial controller still serves grouping; the matching
   * capability is advertised only when every one of them is present.
   */
  archiveSession?(request: { sessionId: string; stopActivity?: boolean }): Promise<{ archivedSessionIds: readonly string[] }>;
  unarchiveSession?(request: { sessionId: string }): Promise<{ archivedSessionIds: readonly string[] }>;
  pinSession?(request: { sessionId: string }): Promise<{ pinnedSessionIds: readonly string[] }>;
  unpinSession?(request: { sessionId: string }): Promise<{ pinnedSessionIds: readonly string[] }>;
  /**
   * Moves one accounted session inside the host registry array. Its receipt is
   * deliberately unused: the host array is membership, not the phone's display
   * order (see {@link WorkspaceService.reorderSession}).
   */
  insertSessionBefore?(request: { workspaceId: string; sessionId: string; beforeSessionId?: string }): Promise<unknown>;
}

export interface WorkspaceServiceOptions {
  /** Fully qualified path whose Workspace new phone sessions join by default. */
  defaultWorkspacePath?: string;
  /** Create the default Workspace directory (recursively) when it is missing. */
  ensureDefaultWorkspace?: boolean;
  /** Bridge-owned manual session order (protocol §5.8.4). */
  manualOrder?: ManualOrderStore;
  /** Bridge logger, so a failed registry mirror is visible in the admin log. */
  log?: (level: string, message: string) => void;
}

/** Result of resolving the default Workspace for one create call. */
export interface ResolvedDefault {
  workspaceId?: string;
  /** Set when configuration names a Workspace that cannot be used right now. */
  error?: BridgeError;
}

export class WorkspaceService {
  private readonly registry: WorkspaceRegistryLike | undefined;
  private readonly controller: WorkspaceControllerLike | undefined;
  private readonly options: WorkspaceServiceOptions;
  /** Canonical path → workspaceId, filled after a successful ensureDefault. */
  private defaultWorkspaceId: string | undefined;
  private ensurePromise: Promise<string | undefined> | undefined;

  constructor(
    registry: WorkspaceRegistryLike | undefined,
    controller: WorkspaceControllerLike | undefined,
    options: WorkspaceServiceOptions = {},
  ) {
    this.registry = registry;
    this.controller = controller;
    this.options = options;
  }

  /** True when this host can serve workspace grouping at all (protocol §3.5). */
  get available(): boolean {
    return this.registry !== undefined;
  }

  /** True only when the composed host supports all registration mutations. */
  get managementAvailable(): boolean {
    return this.registry !== undefined && typeof this.controller?.create === "function" &&
      typeof this.controller.rename === "function" && typeof this.controller.delete === "function";
  }

  /**
   * True only when this host can serve session organization end to end
   * (protocol §2.3): the archive and pin sets live in the Workspace registry,
   * and the order mirror needs the registry's session-move verb. A partial
   * controller keeps grouping working while the five capabilities stay hidden.
   */
  get organizationAvailable(): boolean {
    const controller = this.controller;
    return this.registry !== undefined && controller !== undefined &&
      typeof controller.archiveSession === "function" &&
      typeof controller.unarchiveSession === "function" &&
      typeof controller.pinSession === "function" &&
      typeof controller.unpinSession === "function" &&
      typeof controller.insertSessionBefore === "function";
  }

  /** Adopt an existing absolute host directory; the controller canonicalizes it. */
  async create(request: { path: string }): Promise<{ workspaceId: string }> {
    this.requireManagement();
    const path = this.validateText(request.path, "path", 4096);
    if (!isAbsolute(path)) throw new BridgeError("workspace/invalid-path", "an absolute host directory is required");
    const result = await this.controller!.create({ path });
    return { workspaceId: this.validateText(result.workspace.workspaceId, "workspaceId", 256) };
  }

  async rename(request: { workspaceId: string; title: string }): Promise<{ workspaceId: string }> {
    this.requireManagement();
    const workspaceId = this.requireWorkspace(request.workspaceId);
    const title = this.validateText(request.title, "title", 256);
    const result = await this.controller!.rename!({ workspaceId, title });
    return { workspaceId: this.validateText(result.workspace.workspaceId, "workspaceId", 256) };
  }

  /** Delete the registration only; never remove directories or Session history. */
  async remove(request: { workspaceId: string }): Promise<{ workspaceId: string }> {
    this.requireManagement();
    const workspaceId = this.requireWorkspace(request.workspaceId);
    const result = await this.controller!.delete!({ workspaceId });
    if (result.deleted !== true) throw new BridgeError("workspace/delete-failed", "workspace deletion was not confirmed");
    if (this.defaultWorkspaceId === workspaceId) this.defaultWorkspaceId = undefined;
    return { workspaceId };
  }

  /**
   * Archive one session (protocol §5.8.2). `stopActivity` is passed through
   * verbatim: the host treats only `true` as "stop the running work instead of
   * refusing", so `false` and omission already mean the same thing there and the
   * bridge must not invent a third state.
   */
  async archiveSession(request: { sessionId: string; stopActivity?: boolean }, scope?: OrganizationScope): Promise<{ archivedSessionIds: string[] }> {
    this.requireOrganization();
    const sessionId = this.validateSessionId(request.sessionId);
    const stopActivity = request.stopActivity;
    if (stopActivity !== undefined && typeof stopActivity !== "boolean") {
      throw new BridgeError("protocol/args-invalid", "stopActivity must be a boolean");
    }
    try {
      scope?.authorize();
      const value = await this.controller!.archiveSession!({
        sessionId,
        ...(stopActivity === undefined ? {} : { stopActivity }),
      });
      return { archivedSessionIds: this.scopedIdList(value.archivedSessionIds, "archivedSessionIds", scope) };
    } catch (error) {
      throw mapOrganizationError(error, "session/archive-failed");
    }
  }

  /**
   * Restore one session to the grouping surfaces (protocol §5.8.2). The host
   * treats this as idempotent and skips its existence check, so an already
   * unarchived — or already deleted — id resolves instead of failing.
   */
  async unarchiveSession(request: { sessionId: string }, scope?: OrganizationScope): Promise<{ archivedSessionIds: string[] }> {
    this.requireOrganization();
    const sessionId = this.validateSessionId(request.sessionId);
    try {
      scope?.authorize();
      const value = await this.controller!.unarchiveSession!({ sessionId });
      return { archivedSessionIds: this.scopedIdList(value.archivedSessionIds, "archivedSessionIds", scope) };
    } catch (error) {
      throw mapOrganizationError(error, "session/unarchive-failed");
    }
  }

  /**
   * Pin one session ahead of the unpinned block (protocol §5.8.4). The receipt
   * order is "most recently pinned first" and IS the display order of the pinned
   * block — unlike the archive set, whose order carries no meaning.
   */
  async pinSession(request: { sessionId: string }, scope?: OrganizationScope): Promise<{ pinnedSessionIds: string[] }> {
    this.requireOrganization();
    const sessionId = this.validateSessionId(request.sessionId);
    try {
      scope?.authorize();
      const value = await this.controller!.pinSession!({ sessionId });
      return { pinnedSessionIds: this.scopedIdList(value.pinnedSessionIds, "pinnedSessionIds", scope) };
    } catch (error) {
      throw mapOrganizationError(error, "session/pin-failed");
    }
  }

  async unpinSession(request: { sessionId: string }, scope?: OrganizationScope): Promise<{ pinnedSessionIds: string[] }> {
    this.requireOrganization();
    const sessionId = this.validateSessionId(request.sessionId);
    try {
      scope?.authorize();
      const value = await this.controller!.unpinSession!({ sessionId });
      return { pinnedSessionIds: this.scopedIdList(value.pinnedSessionIds, "pinnedSessionIds", scope) };
    } catch (error) {
      throw mapOrganizationError(error, "session/unpin-failed");
    }
  }

  /**
   * Move one session inside its container's saved order (protocol §5.8.4).
   *
   * The DSH registry array is *membership*, not display order: the desktop list
   * is ordered by `updatedAt`, and DSH's own manual-order mode keeps its state in
   * browser storage. The durable order the phone drags therefore lives in the
   * bridge store. `insertSessionBefore` is still called for accounted sessions to
   * keep the host registry in step, but it is best effort — a failure there is
   * logged and never fails the request, because the phone-visible order does not
   * depend on it and the desktop does not render it in its default sort anyway.
   *
   * `containerSessions` is the COMPLETE membership the bridge knows for every
   * container (the `show` view: archived rows included, subagents never), so the
   * saved order is stable regardless of which archive filter the drag happened
   * under. The moved session and its anchor are added if they are missing, which
   * only matters for a row outside that membership (a stale phone row).
   *
   * Ungrouped sessions are reorderable too: the container key is then the
   * `__ungrouped__` sentinel, and no host registry write happens because they
   * have no Workspace to write to.
   */
  async reorderSession(
    request: { sessionId: string; beforeSessionId?: string; workspaceId?: string },
    containerSessions: readonly SessionSummary[],
    scope?: OrganizationScope,
  ): Promise<{ workspaceId: string; sessionIds: string[] }> {
    this.requireOrganization();
    const store = this.requireManualOrder();
    const sessionId = this.validateSessionId(request.sessionId);
    const beforeSessionId = request.beforeSessionId === undefined ? undefined : this.validateSessionId(request.beforeSessionId);
    const key = containerKeyFor(this.workspaceIdFor(sessionId));
    if (request.workspaceId !== undefined) {
      const explicit = this.validateText(request.workspaceId, "workspaceId", 256);
      // The phone may echo the container id it was given; anything else would mean
      // the caller and the registry disagree, which must never be resolved silently.
      if (explicit !== key) {
        throw new BridgeError("protocol/args-invalid", "workspaceId does not match the session's container");
      }
    }
    if (beforeSessionId !== undefined && containerKeyFor(this.workspaceIdFor(beforeSessionId)) !== key) {
      throw new BridgeError("protocol/args-invalid", "beforeSessionId is not in the same container");
    }
    const members: string[] = [];
    for (const session of containerSessions) {
      if (containerKeyFor(session.workspaceId) !== key) continue;
      if (!members.includes(session.sessionId)) members.push(session.sessionId);
    }
    if (!members.includes(sessionId)) members.push(sessionId);
    if (beforeSessionId !== undefined && beforeSessionId !== sessionId && !members.includes(beforeSessionId)) {
      members.push(beforeSessionId);
    }
    const next = reorderContainer(effectiveContainerOrder(members, store.get(key)), sessionId, beforeSessionId);
    scope?.authorize();
    await store.set(key, next, scope && (() => scope.authorize()));
    scope?.authorize();
    if (key !== UNGROUPED_CONTAINER_KEY && beforeSessionId !== sessionId) {
      try {
        await this.controller!.insertSessionBefore!({
          workspaceId: key,
          sessionId,
          ...(beforeSessionId === undefined ? {} : { beforeSessionId }),
        });
      } catch (error) {
        this.options.log?.(
          "warn",
          "session/reorder: host registry order not updated for " +
            sessionId +
            ": " +
            (error instanceof Error ? error.message : String(error)),
        );
      }
    }
    return { workspaceId: key, sessionIds: this.scopedIdList(next, "sessionIds", scope) };
  }

  private scopedIdList(value: unknown, field: string, scope?: OrganizationScope): string[] {
    scope?.authorize();
    const ids = this.requireIdList(value, field);
    return scope ? ids.filter((id) => scope.canRead(id)) : ids;
  }

  private requireOrganization(): void {
    if (!this.organizationAvailable) throw new BridgeError("workspace/unavailable", "workspace organization unavailable");
  }

  private requireManualOrder(): ManualOrderStore {
    const store = this.options.manualOrder;
    if (store === undefined) throw new BridgeError("internal/bridge-error", "manual session order store is not available");
    return store;
  }

  private validateSessionId(value: unknown): string {
    if (typeof value !== "string" || value.length === 0 || value.length > 512 || /[\u0000-\u001f\u007f]/.test(value)) {
      throw new BridgeError("protocol/args-invalid", "invalid sessionId");
    }
    return value;
  }

  /** Host receipts are opaque at runtime; a malformed list must not reach the phone. */
  private requireIdList(value: unknown, field: string): string[] {
    if (!Array.isArray(value) || value.some((id) => typeof id !== "string")) {
      throw new BridgeError("internal/upstream-error", "host returned an invalid " + field);
    }
    return [...(value as string[])];
  }

  private requireManagement(): void {
    if (!this.managementAvailable) throw new BridgeError("workspace/unavailable", "workspace management unavailable");
  }

  private validateText(value: unknown, field: string, max: number): string {
    if (typeof value !== "string" || value.trim().length === 0 || value.trim() !== value || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) {
      throw new BridgeError(field === "path" ? "workspace/invalid-path" : "workspace/invalid-params", `invalid ${field}`);
    }
    return value;
  }

  private requireWorkspace(value: unknown): string {
    const workspaceId = this.validateText(value, "workspaceId", 256);
    if (this.registry?.get(workspaceId) === undefined) throw new BridgeError("workspace/not-found");
    return workspaceId;
  }

  /** True when a default Workspace is configured at all. */
  get configured(): boolean {
    return this.options.defaultWorkspacePath !== undefined && this.options.defaultWorkspacePath.length > 0;
  }

  /** Sessions hidden from the phone because they are archived (protocol §5.8.2). */
  archivedSessionIds(): readonly string[] {
    return this.registry?.archivedSessionIds ?? [];
  }

  /**
   * The registry-global pin set, or `undefined` when this host exposes none
   * (protocol §5.8.4). The distinction is load-bearing: an absent pin set must
   * hide every pin affordance rather than render an empty one.
   */
  pinnedSessionIds(): readonly string[] | undefined {
    return this.registry?.pinnedSessionIds;
  }

  /** Canonical directory for one workspace. Undefined when that id is not registered. */
  pathFor(workspaceId: string): string | undefined {
    if (this.registry === undefined) throw new BridgeError("workspace/unavailable");
    const found = this.registry.list().find((workspace) => String(workspace.id) === workspaceId);
    return found === undefined || found.path.length === 0 ? undefined : found.path;
  }

  /** Resolve an exact registered path without creating or opening a directory. */
  idForRegisteredPath(path: string): string {
    if (!this.registry) throw new BridgeError("workspace/unavailable");
    const target = this.validateText(path, "path", 4096);
    const matches = this.registry.list().filter(workspace => workspace.path === target);
    if (matches.length !== 1 || !isAbsolute(target)) throw new BridgeError("workspace/not-found");
    return String(matches[0]!.id);
  }

  /**
   * Project every Workspace plus the archived set and the configured default.
   *
   * `sessionCount` is computed from the SAME filtered session list the phone
   * receives (protocol §5.8.2), so a group header can never claim a count the
   * phone cannot actually see.
   *
   * `runningCount` rides on that same scan. It exists because the phone loads
   * only the CURRENT workspace's session page (protocol §5.8.5), so
   * `SessionSummary.running` is available exclusively for the workspace the user
   * happens to be looking at — every other workspace would look idle even while
   * an agent is working in it. Counting here costs one extra pass over rows the
   * caller already materialized, so no second upstream read is introduced.
   */
  list(visibleSessions: readonly SessionSummary[], canRead?: (sessionId: string) => boolean): WorkspaceListValue {
    if (this.registry === undefined) throw new BridgeError("workspace/unavailable");
    const counts = new Map<string, number>();
    const running = new Map<string, number>();
    for (const session of visibleSessions) {
      const workspaceId = session.workspaceId;
      if (workspaceId === undefined || (canRead && !canRead(session.sessionId))) continue;
      counts.set(workspaceId, (counts.get(workspaceId) ?? 0) + 1);
      if (session.running === true) running.set(workspaceId, (running.get(workspaceId) ?? 0) + 1);
    }
    const items: WorkspaceSummary[] = this.registry.list().map((workspace) => ({
      workspaceId: String(workspace.id),
      title: workspace.title,
      path: canRead && !counts.has(String(workspace.id)) ? "" : workspace.path,
      sessionCount: counts.get(String(workspace.id)) ?? 0,
      // Always emitted, zero included: the host CAN see every workspace, so a
      // zero is a fact here, unlike the absent-field case on an older bridge.
      runningCount: running.get(String(workspace.id)) ?? 0,
      createdAt: workspace.createdAt,
      updatedAt: workspace.updatedAt,
    }));
    // Read from the registry, not from ensureDefault: a bridge that never served
    // a create must still report a default it could resolve synchronously.
    const resolved = this.resolveFromRegistry();
    const pinned = this.pinnedSessionIds();
    return {
      items,
      archivedSessionIds: [...this.registry.archivedSessionIds].filter((id) => canRead?.(id) ?? true),
      // Only when the registry really exposes a pin set; a host without one must
      // not look like a host with an empty one (§5.8.4).
      ...(pinned === undefined ? {} : { pinnedSessionIds: [...pinned].filter((id) => canRead?.(id) ?? true) }),
      ...(resolved === undefined ? {} : { defaultWorkspaceId: resolved }),
    };
  }

  /**
   * Session id → owning Workspace id. Built from the registry's per-Workspace
   * `sessionIds`; unknown sessions (unaccounted) produce no entry, which the
   * phone renders as "Ungrouped".
   */
  ownershipIndex(): Map<string, string> {
    const index = new Map<string, string>();
    if (this.registry === undefined) return index;
    for (const workspace of this.registry.list()) {
      const workspaceId = String(workspace.id);
      for (const sessionId of workspace.sessionIds) {
        // First writer wins: a session is accounted exactly once (§L1 invariant),
        // and this keeps the index stable if the upstream data ever disagrees.
        if (!index.has(String(sessionId))) index.set(String(sessionId), workspaceId);
      }
    }
    return index;
  }

  /** Workspace id for one session, when it is accounted. */
  workspaceIdFor(sessionId: string): string | undefined {
    return this.ownershipIndex().get(sessionId);
  }

  /** Registry lookup of the configured default path (synchronous, no I/O). */
  private resolveFromRegistry(): string | undefined {
    if (!this.configured || this.registry === undefined) return undefined;
    const path = this.options.defaultWorkspacePath;
    if (path === undefined) return undefined;
    for (const workspace of this.registry.list()) {
      if (samePath(workspace.path, path)) return String(workspace.id);
    }
    return this.defaultWorkspaceId;
  }

  /**
   * Resolve (creating if necessary) the Workspace new sessions should join.
   *
   * `workspaceController.create({path})` is idempotent for an existing canonical
   * path (§L6), so resolving on demand is cheap and safe. When the directory is
   * missing and `ensureDefaultWorkspace` is false, this fails loudly with
   * `workspace/default-unavailable` rather than silently dropping the session
   * into "Ungrouped" — a misconfiguration must not look like normal operation.
   */
  async resolveDefault(): Promise<string> {
    if (!this.configured) throw new BridgeError("workspace/unavailable", "no default workspace is configured");
    const existing = this.resolveFromRegistry();
    if (existing !== undefined) return existing;
    if (this.ensurePromise !== undefined) {
      const pending = await this.ensurePromise;
      if (pending !== undefined) return pending;
      throw this.unavailableError();
    }
    this.ensurePromise = this.ensureDefault();
    try {
      const resolved = await this.ensurePromise;
      if (resolved !== undefined) return resolved;
      throw this.unavailableError();
    } finally {
      this.ensurePromise = undefined;
    }
  }

  private async ensureDefault(): Promise<string | undefined> {
    const path = this.options.defaultWorkspacePath;
    if (path === undefined || path.length === 0) return undefined;
    if (this.controller === undefined) throw new BridgeError("workspace/unavailable");
    try {
      if (this.options.ensureDefaultWorkspace === true) {
        const { mkdir } = await import("node:fs/promises");
        await mkdir(path, { recursive: true });
      }
      const value = await this.controller.create({ path });
      const workspaceId = String(value.workspace.workspaceId);
      this.defaultWorkspaceId = workspaceId;
      return workspaceId;
    } catch (error) {
      // Any failure to materialize the configured default is the SAME operator
      // problem (bad path, missing directory, unknown id) and must reach the
      // phone as one actionable code. Leaking `workspace/invalid-path` would
      // suggest the phone picked a bad Workspace, which it did not.
      throw this.unavailableError(error);
    }
  }

  private unavailableError(cause?: unknown): BridgeError {
    const detail = cause instanceof Error ? cause.message : cause === undefined ? undefined : String(cause);
    return new BridgeError(
      "workspace/default-unavailable",
      detail === undefined
        ? "default workspace could not be created or resolved"
        : "default workspace could not be created or resolved: " + detail,
      { path: this.options.defaultWorkspacePath ?? "" },
    );
  }
}

/**
 * Map one Workspace-organization failure onto the phone-facing code for the verb
 * that caused it (docs/shared/protocol.md §5.8.2/§5.8.4).
 *
 * Two translations are load-bearing: an unknown session becomes
 * `session/not-found`, and the host's "the session is still running" refusal
 * becomes `session/active` so the phone can tell the user to stop it first
 * (the host's `activity` list rides along in the error details). Everything else
 * — including a pin refused because the session is archived, which the host
 * reports as a generic `gateway/bad-request` — lands on the verb's own
 * `session/*-failed` code.
 */
interface OrganizationScope {
  authorize(): void;
  canRead(sessionId: string): boolean;
}

export function mapOrganizationError(error: unknown, fallback: string): BridgeError {
  if (error instanceof BridgeError) return error;
  const candidate = error as { code?: unknown; message?: unknown; details?: unknown };
  const message = typeof candidate?.message === "string" ? candidate.message : String(error);
  const details = asRecord(candidate?.details);
  if (candidate?.code === "session/not-found") return new BridgeError("session/not-found", message, details);
  if (candidate?.code === "workspace/session-active") return new BridgeError("session/active", message, details);
  return new BridgeError(fallback, message, details);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** Compare two directory spellings case-insensitively on Windows. */
function samePath(left: string, right: string): boolean {
  if (left === right) return true;
  if (process.platform !== "win32") return left === right;
  return left.toLowerCase() === right.toLowerCase();
}

/** Validate the workspace knobs of a bridge config. */
export function normalizeWorkspaceOptions(options: WorkspaceServiceOptions): WorkspaceServiceOptions {
  const path = options.defaultWorkspacePath;
  if (path !== undefined && (typeof path !== "string" || path.trim().length === 0)) {
    return { ...options, defaultWorkspacePath: undefined };
  }
  return options;
}
