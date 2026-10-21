/**
 * Workspace classification and default-Workspace resolution for the phone.
 *
 * DSH facts this module is built on (docs/implementation-facts.md §L):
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
}

/** Minimal shape of the `workspaceController` Remote service we consume. */
export interface WorkspaceControllerLike {
  create(request: { path: string }): Promise<{ workspace: { workspaceId: string; path: string; title: string } }>;
  rename?(request: { workspaceId: string; title: string }): Promise<{ workspace: { workspaceId: string; path: string; title: string } }>;
  delete?(request: { workspaceId: string }): Promise<{ deleted: true }>;
}

export interface WorkspaceServiceOptions {
  /** Fully qualified path whose Workspace new phone sessions join by default. */
  defaultWorkspacePath?: string;
  /** Create the default Workspace directory (recursively) when it is missing. */
  ensureDefaultWorkspace?: boolean;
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
   * Project every Workspace plus the archived set and the configured default.
   *
   * `sessionCount` is computed from the SAME filtered session list the phone
   * receives (protocol §5.8.2), so a group header can never claim a count the
   * phone cannot actually see.
   */
  list(visibleSessions: readonly SessionSummary[]): WorkspaceListValue {
    if (this.registry === undefined) throw new BridgeError("workspace/unavailable");
    const counts = new Map<string, number>();
    for (const session of visibleSessions) {
      const workspaceId = session.workspaceId;
      if (workspaceId === undefined) continue;
      counts.set(workspaceId, (counts.get(workspaceId) ?? 0) + 1);
    }
    const items: WorkspaceSummary[] = this.registry.list().map((workspace) => ({
      workspaceId: String(workspace.id),
      title: workspace.title,
      path: workspace.path,
      sessionCount: counts.get(String(workspace.id)) ?? 0,
      createdAt: workspace.createdAt,
      updatedAt: workspace.updatedAt,
    }));
    // Read from the registry, not from ensureDefault: a bridge that never served
    // a create must still report a default it could resolve synchronously.
    const resolved = this.resolveFromRegistry();
    return {
      items,
      archivedSessionIds: [...this.registry.archivedSessionIds],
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
