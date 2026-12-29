/** RC1 groups Sessions by registry identity. A default directory can belong to several workspaces. */
import { lstatSync, realpathSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import type { CheckedWorkspaceManagementV1 } from "./workspace-management.ts";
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
import {
  captureSessionEnvironment,
  directoryIdentity,
  environmentCurrent,
  localSessionEnvironment,
  localWorkspaceEnvironment,
  type EnvironmentHost,
  type LocalEnvironment,
} from "./workspace-environment.ts";

/** Minimal shape of `ctx.workspaceRegistry` (a Workspace entity accessor). */
interface WorkspaceEntityLike {
  readonly id: string;
  readonly defaultEnvironmentId: string;
  readonly title: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly sessionIds: readonly string[];
}

export interface WorkspaceRegistryLike {
  list(): WorkspaceEntityLike[];
  get(id: string): WorkspaceEntityLike | undefined;
  resolveBySession(sessionId: string): WorkspaceEntityLike | undefined;
  readonly environments: {
    mainDirectory(id: string): string;
    get(id: string): { readonly id: string; readonly updatedAt?: string; readonly resources: readonly { kind: "dir"; path: string }[] } | undefined;
  };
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
  readonly checkedManagementV1?: CheckedWorkspaceManagementV1;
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
  host?: EnvironmentHost;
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
  private ensurePromise: Promise<string> | undefined;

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
    const registry = this.registry;
    return typeof registry?.list === "function" && typeof registry.get === "function" &&
      typeof registry.resolveBySession === "function" && typeof registry.environments?.mainDirectory === "function" &&
      typeof registry.environments.get === "function";
  }

  /** True only when the composed host supports all registration mutations. */
  get managementAvailable(): boolean {
    return this.available && typeof this.controller?.create === "function" &&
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
    return this.available && controller !== undefined &&
      typeof controller.archiveSession === "function" &&
      typeof controller.unarchiveSession === "function" &&
      typeof controller.pinSession === "function" &&
      typeof controller.unpinSession === "function" &&
      typeof controller.insertSessionBefore === "function";
  }

  /** The controller reuses the first match, so refuse ambiguity both before and after the write. */
  async create(request: { path: string }): Promise<{ workspaceId: string }> {
    this.requireManagement();
    const path = this.validateText(request.path, "path", 4096);
    if (!qualifiedPath(path)) throw new BridgeError("workspace/invalid-path");
    let canonical: string;
    try { canonical = realpathSync.native(path); } catch { throw new BridgeError("workspace/invalid-path"); }
    return { workspaceId: await this.register(canonical) };
  }

  private async register(path: string): Promise<string> {
    const before = this.matches(path);
    const stamp = directoryIdentity(path);
    if (!this.controller || before.length > 1 || !stamp) throw new BridgeError("workspace/invalid-path");
    const result = await this.controller.create({ path });
    const workspaceId = this.validateText(result.workspace.workspaceId, "workspaceId", 256);
    const matches = this.matches(path);
    if (result.workspace.path !== path || matches.length !== 1 || matches[0].id !== workspaceId
      || (before.length && before[0].id !== workspaceId) || directoryIdentity(path) !== stamp) {
      throw new BridgeError("workspace/invalid-path");
    }
    return workspaceId;
  }

  async rename(request: { workspaceId: string; title: string }): Promise<{ workspaceId: string }> {
    this.requireManagement();
    const workspaceId = this.requireWorkspace(request.workspaceId);
    const title = this.validateText(request.title, "title", 256);
    const result = await this.controller!.rename!({ workspaceId, title });
    if (result.workspace.workspaceId !== workspaceId) throw new BridgeError("internal/upstream-error");
    return { workspaceId };
  }

  /** Delete the registration only; never remove directories or Session history. */
  async remove(request: { workspaceId: string }): Promise<{ workspaceId: string }> {
    this.requireManagement();
    const workspaceId = this.requireWorkspace(request.workspaceId);
    const result = await this.controller!.delete!({ workspaceId });
    if (result.deleted !== true) throw new BridgeError("workspace/delete-failed", "workspace deletion was not confirmed");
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
      } catch {
        this.options.log?.("warn", "session/reorder: host registry order not updated");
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

  localWorkspaceEnvironment(workspaceId: string): LocalEnvironment | undefined {
    return localWorkspaceEnvironment(this.registry, workspaceId);
  }

  localSessionEnvironment(sessionId: string, source: unknown): LocalEnvironment | undefined {
    return localSessionEnvironment(this.registry, sessionId, source, this.options.host);
  }

  captureSessionEnvironment(sessionId: string): Promise<LocalEnvironment> {
    return captureSessionEnvironment(this.registry, sessionId, this.options.host);
  }

  environmentCurrent(sessionId: string, expected: LocalEnvironment): boolean {
    return environmentCurrent(this.registry, sessionId, expected, this.options.host);
  }

  /** Single-root consumers cannot use a multi-directory default as an execution boundary. */
  pathFor(workspaceId: string): string | undefined {
    if (!this.available) throw new BridgeError("workspace/unavailable");
    return this.localWorkspaceEnvironment(workspaceId)?.path;
  }

  private matches(path: string): WorkspaceEntityLike[] {
    const registry = this.registry;
    if (!registry || !this.available) throw new BridgeError("workspace/unavailable");
    return registry.list().filter(workspace => samePath(registry.environments.mainDirectory(workspace.defaultEnvironmentId), path));
  }

  /** Resolve an exact registered path without changing its registration. */
  idForRegisteredPath(path: string): string {
    const target = this.validateText(path, "path", 4096);
    const matches = this.matches(target);
    if (matches.length !== 1 || this.pathFor(matches[0].id) !== target) throw new BridgeError("workspace/not-found");
    return matches[0].id;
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
    const registry = this.registry;
    if (!registry || !this.available) throw new BridgeError("workspace/unavailable");
    const counts = new Map<string, number>();
    const running = new Map<string, number>();
    for (const session of visibleSessions) {
      if (canRead && !canRead(session.sessionId)) continue;
      const workspaceId = registry.resolveBySession(session.sessionId)?.id;
      if (workspaceId === undefined) continue;
      counts.set(workspaceId, (counts.get(workspaceId) ?? 0) + 1);
      if (session.running === true) running.set(workspaceId, (running.get(workspaceId) ?? 0) + 1);
    }
    const items: WorkspaceSummary[] = registry.list().map((workspace) => ({
      workspaceId: workspace.id,
      title: workspace.title,
      path: canRead && !counts.has(workspace.id) ? "" : registry.environments.mainDirectory(workspace.defaultEnvironmentId),
      sessionCount: counts.get(workspace.id) ?? 0,
      // Always emitted, zero included: the host CAN see every workspace, so a
      // zero is a fact here, unlike the absent-field case on an older bridge.
      runningCount: running.get(workspace.id) ?? 0,
      createdAt: workspace.createdAt,
      updatedAt: workspace.updatedAt,
    }));
    // Read from the registry, not from ensureDefault: a bridge that never served
    // a create must still report a default it could resolve synchronously.
    const resolved = this.defaultFromRegistry();
    const pinned = this.pinnedSessionIds();
    return {
      items,
      archivedSessionIds: [...registry.archivedSessionIds].filter((id) => canRead?.(id) ?? true),
      // Only when the registry really exposes a pin set; a host without one must
      // not look like a host with an empty one (§5.8.4).
      ...(pinned === undefined ? {} : { pinnedSessionIds: [...pinned].filter((id) => canRead?.(id) ?? true) }),
      ...(resolved === undefined || (canRead && !counts.has(resolved)) ? {} : { defaultWorkspaceId: resolved }),
    };
  }

  /**
   * Session id → owning Workspace id. Built from the registry's per-Workspace
   * `sessionIds`; unknown sessions (unaccounted) produce no entry, which the
   * phone renders as "Ungrouped".
   */
  ownershipIndex(): Map<string, string> {
    const index = new Map<string, string>();
    if (!this.registry || !this.available) return index;
    for (const workspace of this.registry.list()) {
      for (const sessionId of workspace.sessionIds) {
        const owner = this.registry.resolveBySession(sessionId);
        if (owner) index.set(sessionId, owner.id);
      }
    }
    return index;
  }

  /** Workspace id for one session, when it is accounted. */
  workspaceIdFor(sessionId: string): string | undefined {
    return this.available ? this.registry!.resolveBySession(sessionId)?.id : undefined;
  }

  /** Display only an unambiguous single-root default, without creating or caching a registration. */
  private defaultFromRegistry(): string | undefined {
    const path = this.options.defaultWorkspacePath;
    if (!path || !qualifiedPath(path)) return undefined;
    const matches = this.matches(resolve(path));
    if (matches.length !== 1) return undefined;
    const [workspace] = matches;
    const environment = this.registry!.environments.get(workspace.defaultEnvironmentId);
    if (environment?.id !== workspace.defaultEnvironmentId || environment.resources.length !== 1) return undefined;
    const [root] = environment.resources;
    return root.kind === "dir" && samePath(root.path, resolve(path)) ? workspace.id : undefined;
  }

  /** Concurrent callers can share one registration. No ID survives a change to the registry. */
  async resolveDefault(): Promise<string> {
    if (!this.configured) throw new BridgeError("workspace/unavailable", "no default workspace is configured");
    if (this.ensurePromise) return this.ensurePromise;
    this.ensurePromise = this.ensureDefault();
    try {
      return await this.ensurePromise;
    } finally {
      this.ensurePromise = undefined;
    }
  }

  private async ensureDefault(): Promise<string> {
    const configured = this.options.defaultWorkspacePath!;
    try {
      if (!qualifiedPath(configured) || !this.available) throw new Error();
      const path = resolve(configured);
      const [existing] = this.matches(path);
      if (existing ? this.defaultFromRegistry() !== existing.id : typeof this.controller?.create !== "function") throw new Error();
      if (this.options.ensureDefaultWorkspace && !lstatSync(path, { throwIfNoEntry: false })) {
        let ancestor = dirname(path);
        while (!lstatSync(ancestor, { throwIfNoEntry: false }) && ancestor !== dirname(ancestor)) ancestor = dirname(ancestor);
        if (!samePath(realpathSync.native(ancestor), ancestor)) throw new Error();
        await mkdir(path, { recursive: true });
      }
      const canonical = realpathSync.native(path);
      if (!samePath(canonical, path)) throw new Error();
      const id = existing?.id ?? await this.register(canonical);
      if (this.defaultFromRegistry() !== id || this.pathFor(id) !== canonical) throw new Error();
      return id;
    } catch {
      throw new BridgeError("workspace/default-unavailable", "default workspace could not be created or resolved", { path: configured });
    }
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

function qualifiedPath(path: string): boolean {
  return isAbsolute(path) && (process.platform !== "win32" || /^[A-Za-z]:[\\/]/.test(path));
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
