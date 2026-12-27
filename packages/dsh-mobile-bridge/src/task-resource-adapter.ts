/**
 * P5 host resource adapter for CordisTaskHost (M1-C). Off by default and assembled only by synthetic tests.
 *
 * - The trusted host map says which directory and shared resources (database files, logical databases, services,
 *   dependencies, ports) each DSH workspace may touch. It is host configuration, never RPC data, and is re-read on
 *   every call so a changed or broken map turns into an unknown inventory.
 * - Built-in observers can only add negative evidence (`busy`, `running`, `dirty`) or report `unknown`. They never
 *   prove that something is idle. Positive proof for direct DSH sessions in other processes, external writers,
 *   residual work and the executor's descendants must come from a trusted {@link TaskResourceFence}. No production
 *   fence exists in this build, so a real host cannot assemble the adapter and every gate stays unknown.
 * - Built-in observers run only on platforms verified for them (`darwin`). Elsewhere they report unknown.
 */
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import type { TaskCommand } from "@dsh-mobile/protocol/task-journal";
import type { CordisTaskResourceClaims, TaskAgentRegistryLike, TaskSessionStoreLike } from "./task-cordis-host.ts";
import {
  TaskResourceClaims, canonicalTaskResource,
  type TaskResource, type TaskResourceClaim, type TaskResourceConflict, type TaskResourceProbe,
} from "./task-resource-claims.ts";
import type { WorkspaceRegistryLike } from "./workspaces.ts";
import { localSessionEnvironment, localWorkspaceEnvironment, type EnvironmentHost } from "./workspace-environment.ts";

type Evidence = ReturnType<TaskResourceProbe>;
export type TaskOccupancy = Evidence["directDsh"];
export type TaskOwnerRun = Evidence["ownerRun"];
export type TaskWorktree = Evidence["worktree"];
type Phase = "acquire" | "release";

/** Platforms on which the built-in observers were exercised. Windows is not verified. */
export const TASK_RESOURCE_OBSERVER_PLATFORMS: readonly NodeJS.Platform[] = Object.freeze(["darwin"]);

// ---------------------------------------------------------------------------------------------------------------
// Trusted host map

export interface TaskResourceMapEntry {
  readonly workspaceId: string;
  /** Operator revision of this entry. Recorded for diagnostics; any change is a new inventory. */
  readonly revision: number;
  /** Worktree root. Must be the same directory object (device and inode) as the DSH workspace path. */
  readonly directory: string;
  /** Every other host resource the workspace's tasks may touch, including shared test databases and ports. */
  readonly shared: readonly TaskResource[];
}

const ID = /^[\w.:@+-]{1,256}$/;
const plain = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const onlyKeys = (value: Record<string, unknown>, keys: readonly string[]) => Object.keys(value).every(k => keys.includes(k));

function parseResource(raw: unknown): TaskResource {
  if (!plain(raw)) throw new Error("invalid task resource");
  switch (raw.kind) {
    case "environment": case "databaseFile":
      if (onlyKeys(raw, ["kind", "path"]) && typeof raw.path === "string" && isAbsolute(raw.path)) return { kind: raw.kind, path: raw.path };
      break;
    case "database": case "service": case "dependency":
      if (onlyKeys(raw, ["kind", "id"]) && typeof raw.id === "string" && ID.test(raw.id)) return { kind: raw.kind, id: raw.id };
      break;
    case "port":
      if (onlyKeys(raw, ["kind", "port"]) && Number.isInteger(raw.port) && (raw.port as number) > 0 && (raw.port as number) <= 65535) {
        return { kind: "port", port: raw.port as number };
      }
      break;
  }
  // Directories other than the worktree are not accepted here: one entry, one worktree root.
  throw new Error("invalid task resource");
}

/**
 * Parse the host map `{ version: 1, workspaces: { [workspaceId]: { revision, directory, shared } } }`.
 * Throws on any unknown key, relative path, duplicate or malformed value.
 */
export function parseTaskResourceMap(raw: unknown): ReadonlyMap<string, TaskResourceMapEntry> {
  if (!plain(raw) || !onlyKeys(raw, ["version", "workspaces"]) || raw.version !== 1 || !plain(raw.workspaces)) {
    throw new Error("invalid task resource map");
  }
  const out = new Map<string, TaskResourceMapEntry>();
  for (const [workspaceId, value] of Object.entries(raw.workspaces)) {
    if (!ID.test(workspaceId) || !plain(value) || !onlyKeys(value, ["revision", "directory", "shared"])
      || !Number.isSafeInteger(value.revision) || (value.revision as number) < 0
      || typeof value.directory !== "string" || !isAbsolute(value.directory)
      || !Array.isArray(value.shared)) {
      throw new Error("invalid task resource map");
    }
    const shared = value.shared.map(parseResource);
    const keys = shared.map(r => JSON.stringify(r));
    if (new Set(keys).size !== keys.length) throw new Error("invalid task resource map");
    out.set(workspaceId, { workspaceId, revision: value.revision as number, directory: value.directory, shared });
  }
  return out;
}

function directoryIdentity(path: string): string | undefined {
  try {
    if (!isAbsolute(path)) return undefined;
    const real = realpathSync.native(path);
    const stat = statSync(real, { bigint: true });
    if (!stat.isDirectory() || !stat.ino) return undefined;
    return `${stat.dev}:${stat.ino}`;
  } catch {
    return undefined;
  }
}

function canonicalKeys(resources: readonly TaskResource[]): string[] | undefined {
  try {
    return resources.map(r => JSON.stringify(canonicalTaskResource(r))).sort();
  } catch {
    return undefined;
  }
}

export interface TaskResourceInventoryOptions {
  host: EnvironmentHost;
  agents(): TaskAgentRegistryLike | undefined;
  /** Raw host map, re-read on every call. A throw or an invalid map means the inventory is unknown. */
  map(): unknown;
  workspaceRegistry(): WorkspaceRegistryLike | undefined;
}

export interface TaskResourceInventory {
  resourcesFor: CordisTaskResourceClaims["resourcesFor"];
  /** Current map entry of a workspace still at the same directory, without any session. `null` when unknown. */
  workspaceResources(workspaceId: string): readonly TaskResource[] | null;
  /** Require the original session and map revision. An alias cannot stand in for a missing workspace. */
  matches(claim: TaskResourceClaim, target: { workspaceId: string; sessionId: string; mapRevision: number }): boolean;
  /** `complete` only when the claim is exactly the current map entry of a workspace still at the same directory. */
  inventory(claim: TaskResourceClaim): "complete" | "unknown";
}

export function createTaskResourceInventory(options: TaskResourceInventoryOptions): TaskResourceInventory {
  const entries = (): ReadonlyMap<string, TaskResourceMapEntry> | undefined => {
    try { return parseTaskResourceMap(options.map()); } catch { return undefined; }
  };
  const resolve = (entry: TaskResourceMapEntry, sessionId?: string): TaskResource[] | undefined => {
    const registry = options.workspaceRegistry();
    const workspace = localWorkspaceEnvironment(registry, entry.workspaceId);
    if (!workspace) return undefined;
    if (sessionId !== undefined) {
      const attached = options.agents()?.get(sessionId)?.session;
      const session = (options.host.get("sessions") as TaskSessionStoreLike | undefined)?.get(sessionId);
      if (!session || !registry?.get(entry.workspaceId)?.sessionIds.includes(sessionId) || registry.archivedSessionIds.includes(sessionId)
        || (attached && attached !== session)
        || localSessionEnvironment(registry, sessionId, session, options.host)?.identity !== workspace.identity) return undefined;
    }
    const mapped = directoryIdentity(entry.directory);
    if (!mapped || mapped !== directoryIdentity(workspace.path)) return undefined;
    const resources: TaskResource[] = [{ kind: "directory", path: entry.directory }, ...structuredClone(entry.shared)];
    return canonicalKeys(resources) ? resources : undefined;
  };
  return {
    resourcesFor(_command: TaskCommand, target) {
      const entry = entries()?.get(target.workspaceId);
      if (!entry) return null;
      return resolve(entry, target.sessionId) ?? null;
    },
    workspaceResources(workspaceId) {
      const entry = entries()?.get(workspaceId);
      return (entry && resolve(entry)) ?? null;
    },
    matches(claim, target) {
      try {
        const entry = entries()?.get(target.workspaceId);
        if (!entry || entry.revision !== target.mapRevision) return false;
        const resources = resolve(entry, target.sessionId);
        const keys = resources && canonicalKeys(resources);
        const held = canonicalKeys(claim.resources);
        return !!keys && !!held && keys.length === held.length && keys.every((key, i) => key === held[i]);
      } catch { return false; }
    },
    inventory(claim) {
      const held = canonicalKeys(claim.resources);
      const map = entries();
      if (!held || !map) return "unknown";
      for (const entry of map.values()) {
        const resources = resolve(entry);
        const keys = resources && canonicalKeys(resources);
        if (keys && keys.length === held.length && keys.every((k, i) => k === held[i])) return "complete";
      }
      return "unknown";
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Evidence sources

type Observe<T> = (claim: TaskResourceClaim, phase: Phase) => T;

/** Negative evidence only. An observer answer of `idle` is treated as `unknown`. */
export interface TaskResourceObserver {
  directDsh?: Observe<TaskOccupancy>;
  externalWriters?: Observe<TaskOccupancy>;
  residual?: Observe<TaskOccupancy>;
  worktree?: Observe<TaskWorktree>;
  /** DSH-level view of the exact run (`ended` = no longer queued or running in DSH; says nothing about descendants). */
  run?: Observe<"notStarted" | "ended" | "running" | "unknown">;
  resource?: (resource: TaskResource, claim: TaskResourceClaim, phase: Phase) => TaskOccupancy;
}

/**
 * Trusted positive proof, for example an OS-enforced isolation boundary that excludes every other writer and
 * contains every descendant of the executor. None is shipped. Tests supply a synthetic fence.
 */
export interface TaskResourceFence {
  directDsh: Observe<TaskOccupancy>;
  externalWriters: Observe<TaskOccupancy>;
  residual: Observe<TaskOccupancy>;
  /** Executor descendants including orphans and pending work. */
  descendants: Observe<"notStarted" | "stopped" | "running" | "unknown">;
  resource: (resource: TaskResource, claim: TaskResourceClaim, phase: Phase) => TaskOccupancy;
}

const OCCUPANCY = new Set(["idle", "busy", "unknown"]);
function ask<T extends string>(allowed: ReadonlySet<string> | readonly string[], read: () => T | undefined): T | "unknown" {
  try {
    const value = read();
    const set = allowed instanceof Set ? allowed : new Set(allowed);
    return typeof value === "string" && set.has(value) ? value : "unknown";
  } catch {
    return "unknown";
  }
}

/** busy dominates; idle needs the fence and no busy observation. */
function occupancy(fenced: TaskOccupancy, observed: readonly TaskOccupancy[]): TaskOccupancy {
  if (fenced === "busy" || observed.includes("busy")) return "busy";
  return fenced === "idle" ? "idle" : "unknown";
}

export interface TaskResourceProbeOptions {
  inventory: TaskResourceInventory["inventory"];
  /** Omitted: every positive proof is missing and every gate reports unknown. */
  fence?: TaskResourceFence;
  observers?: readonly TaskResourceObserver[];
}

export function createTaskResourceProbe(options: TaskResourceProbeOptions): TaskResourceProbe {
  const observers = options.observers ?? [];
  const fence = options.fence;
  return (claim, phase) => {
    const field = (name: "directDsh" | "externalWriters" | "residual") => occupancy(
      fence ? ask(OCCUPANCY, () => fence[name](claim, phase)) : "unknown",
      observers.map(o => (o[name] ? ask(OCCUPANCY, () => o[name]!(claim, phase)) : "unknown")),
    );
    const worktrees = observers.filter(o => o.worktree).map(o => ask(["clean", "dirty", "unknown"], () => o.worktree!(claim, phase)));
    const worktree: TaskWorktree = worktrees.length === 0 || worktrees.includes("unknown") ? "unknown"
      : worktrees.includes("dirty") ? "dirty" : "clean";
    const runs = observers.filter(o => o.run).map(o => ask(["notStarted", "ended", "running", "unknown"], () => o.run!(claim, phase)));
    const descendants = fence ? ask(["notStarted", "stopped", "running", "unknown"], () => fence.descendants(claim, phase)) : "unknown";
    let ownerRun: TaskOwnerRun = "unknown";
    if (runs.includes("running") || descendants === "running") ownerRun = "running";
    else if (runs.length && runs.every(r => r === "notStarted") && descendants === "notStarted") ownerRun = "notStarted";
    else if (phase === "release" && runs.length && runs.every(r => r === "ended") && descendants === "stopped") ownerRun = "stopped";
    return {
      inventory: ask(["complete", "unknown"], () => options.inventory(claim)),
      directDsh: field("directDsh"),
      externalWriters: field("externalWriters"),
      worktree,
      residual: field("residual"),
      ownerRun,
      resources: claim.resources.map(resource => occupancy(
        fence ? ask(OCCUPANCY, () => fence.resource(resource, claim, phase)) : "unknown",
        observers.map(o => (o.resource ? ask(OCCUPANCY, () => o.resource!(resource, claim, phase)) : "unknown")),
      )),
    };
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Built-in observers

function within(parent: string, child: string): boolean {
  const suffix = relative(parent.normalize().toLowerCase(), child.normalize().toLowerCase());
  return !isAbsolute(suffix) && suffix !== ".." && !suffix.startsWith(`..${sep}`);
}

function overlapsDirectory(workspacePath: string, claimed: readonly string[]): boolean {
  let real: string;
  try { real = realpathSync.native(workspacePath); } catch { return true; } // unreadable: assume it may overlap
  const id = directoryIdentity(real);
  return claimed.some(dir => within(dir, real) || within(real, dir) || (id !== undefined && id === directoryIdentity(dir)));
}

export interface InProcessDshObserverOptions {
  host: EnvironmentHost;
  workspaceRegistry(): WorkspaceRegistryLike | undefined;
  agents(): TaskAgentRegistryLike | undefined;
  /**
   * Host record of the exact managed run (`ownerRunId` is the host requestId). `settled` means the host already holds
   * a terminal trace or a confirmed stop for it (CordisTaskHost `releasable`).
   */
  runOf(ownerRunId: string): { readonly sessionId: string; readonly settled: boolean } | undefined;
}

type MessageLike = { source?: { rpcId?: unknown } };
const fromRun = (message: unknown, runId: string) => (message as MessageLike | undefined)?.source?.rpcId === runId;

/**
 * This DSH process only. A running or queued session in any workspace that overlaps a claimed directory is busy.
 * It cannot see other DSH processes, so it never proves idle.
 */
export function createInProcessDshObserver(options: InProcessDshObserverOptions): TaskResourceObserver {
  return {
    directDsh(claim) {
      const registry = options.workspaceRegistry();
      const agents = options.agents();
      if (!registry || !agents) return "unknown";
      const dirs = claim.resources.flatMap(r => (r.kind === "directory" ? [r.path] : []));
      for (const workspace of registry.list()) {
        for (const id of workspace.sessionIds) {
          const agent = agents.get(id);
          if (!agent) continue;
          // An unverified live writer could overlap even if the workspace's main directory does not.
          const local = localSessionEnvironment(registry, id, agent.session, options.host);
          if (local && !overlapsDirectory(local.path, dirs)) continue;
          if (agent.status !== "idle") return "busy";
          const queued = [...agent.inbox.nextTurn, ...agent.inbox.nextStep];
          if (queued.some(m => !fromRun(m, claim.ownerRunId))) return "busy";
        }
      }
      return "unknown";
    },
    run(claim) {
      const record = options.runOf(claim.ownerRunId);
      const agents = options.agents();
      if (!record || !agents) return "unknown";
      const agent = agents.get(record.sessionId);
      if (!agent) return "unknown";
      const registry = options.workspaceRegistry();
      const local = localSessionEnvironment(registry, record.sessionId, agent.session, options.host);
      const directories = claim.resources.filter(r => r.kind === "directory");
      const identity = local?.workspaceId && registry?.get(local.workspaceId)?.sessionIds.includes(record.sessionId)
        && !registry.archivedSessionIds.includes(record.sessionId) && directoryIdentity(local.path);
      if (!identity || directories.length !== 1 || !("path" in directories[0])
        || directoryIdentity(directories[0].path) !== identity) return "unknown";
      if ([...agent.inbox.nextTurn, ...agent.inbox.nextStep].some(m => fromRun(m, claim.ownerRunId))) return "running";
      const events = agent.session.snapshotEvents?.(0);
      if (!Array.isArray(events)) return "unknown";
      const seen = events.some(e => {
        const data = (e as { data?: unknown }).data as { source?: unknown; inserted?: unknown } | undefined;
        return fromRun(data, claim.ownerRunId)
          || (Array.isArray(data?.inserted) && data.inserted.some(m => fromRun(m, claim.ownerRunId)));
      });
      if (!seen) return "notStarted";
      if (agent.status !== "idle") return "running";
      return record.settled === true ? "ended" : "unknown";
    },
  };
}

const SAFE_ENV = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LC_ALL: "C" };

function run(file: string, args: readonly string[], timeoutMs: number, extraEnv: Record<string, string> = {}) {
  const result = spawnSync(file, args, {
    encoding: "utf8", timeout: timeoutMs, maxBuffer: 1 << 20, windowsHide: true, shell: false,
    env: { ...SAFE_ENV, ...extraEnv }, stdio: ["ignore", "pipe", "pipe"],
  });
  return result.error || result.signal ? undefined : result;
}

export interface GitWorktreeObserverOptions {
  /** Absolute git binary. */
  git: string;
  timeoutMs?: number;
  platform?: NodeJS.Platform;
}

/**
 * `git status` of every claimed directory, which must be a worktree top level. Git runs without optional locks,
 * fsmonitor or global/system config. An in-progress Git operation, a timeout or any error reports unknown.
 * Repository-local config (for example clean filters) is still honoured.
 */
export function createGitWorktreeObserver(options: GitWorktreeObserverOptions): TaskResourceObserver {
  const platform = options.platform ?? process.platform;
  const timeoutMs = options.timeoutMs ?? 3_000;
  const env = { GIT_OPTIONAL_LOCKS: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" };
  const git = (dir: string, ...args: string[]) =>
    run(options.git, ["-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "-C", dir, ...args], timeoutMs, env);
  const status = (dir: string): TaskWorktree => {
    const top = git(dir, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir");
    if (!top || top.status !== 0) return "unknown";
    const [toplevel, gitDir] = top.stdout.split("\n");
    if (!toplevel || !gitDir || directoryIdentity(toplevel) !== directoryIdentity(dir)) return "unknown";
    for (const marker of ["index.lock", "MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD", "REVERT_HEAD", "BISECT_LOG"]) {
      if (existsSync(join(gitDir, marker))) return "unknown";
    }
    const out = git(dir, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none");
    if (!out || out.status !== 0) return "unknown";
    return out.stdout.length ? "dirty" : "clean";
  };
  return {
    worktree(claim) {
      if (!TASK_RESOURCE_OBSERVER_PLATFORMS.includes(platform) || !isAbsolute(options.git)) return "unknown";
      const states = claim.resources.flatMap(r => (r.kind === "directory" ? [status(r.path)] : []));
      if (!states.length || states.includes("unknown")) return "unknown";
      return states.includes("dirty") ? "dirty" : "clean";
    },
  };
}

export interface OpenFileObserverOptions {
  /** Absolute lsof binary. */
  lsof: string;
  timeoutMs?: number;
  platform?: NodeJS.Platform;
}

/**
 * Busy when a visible process listens on or connects through a claimed port, or holds a claimed file open.
 * lsof sees only what the current account may inspect, so "nothing found" stays unknown.
 */
export function createOpenFileObserver(options: OpenFileObserverOptions): TaskResourceObserver {
  const platform = options.platform ?? process.platform;
  const timeoutMs = options.timeoutMs ?? 3_000;
  const probe = (args: string[]): TaskOccupancy => {
    if (!TASK_RESOURCE_OBSERVER_PLATFORMS.includes(platform) || !isAbsolute(options.lsof)) return "unknown";
    const out = run(options.lsof, ["-nP", "-w", "-t", ...args], timeoutMs);
    if (!out) return "unknown";
    return out.status === 0 && out.stdout.trim().length > 0 ? "busy" : "unknown";
  };
  return {
    resource(resource) {
      if (resource.kind === "port") return probe([`-i:${resource.port}`]);
      if (resource.kind === "databaseFile" || resource.kind === "environment") return probe(["--", resource.path]);
      return "unknown";
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Assembly

export interface SyntheticTaskResourceAssembly extends TaskResourceInventoryOptions {
  /** Explicit acknowledgement that the fence is synthetic. */
  readonly assembly: "synthetic-test";
  /** Host-wide ledger shared by every DSH process and profile on this machine. Absolute path. */
  readonly ledgerPath: string;
  /** Machine identity of the ledger, the same for every profile on the host (not the Bridge hostId). */
  readonly machineId: string;
  readonly fence: TaskResourceFence;
  readonly observers?: readonly TaskResourceObserver[];
}

/** Read-only conflict view for discovery and before a session is created. Never a mutex: see {@link TaskResourceClaims.conflicts}. */
export interface TaskResourceConflictSource {
  /** Overlap of the workspace's current map entry with any active claim. An unmapped or moved workspace is unknown. */
  conflicts(target: { readonly hostId: string; readonly workspaceId: string }): TaskResourceConflict;
}

export interface AssembledTaskResourceClaims {
  readonly resourceClaims: CordisTaskResourceClaims & TaskResourceConflictSource;
  readonly ledger: TaskResourceClaims;
  close(): void;
}

/**
 * Compose the ledger, inventory and probe. Refused outside the Node test runner, without the synthetic
 * acknowledgement or without a fence. Throws instead of returning a partially working adapter.
 */
export function assembleSyntheticTaskResourceClaims(options: SyntheticTaskResourceAssembly): AssembledTaskResourceClaims {
  if (options?.assembly !== "synthetic-test" || typeof process.env.NODE_TEST_CONTEXT !== "string" || !options.fence) {
    throw new Error("task resource adapter is available only to synthetic tests");
  }
  const inventory = createTaskResourceInventory(options);
  const probe = createTaskResourceProbe({ inventory: inventory.inventory, fence: options.fence, observers: options.observers });
  const ledger = new TaskResourceClaims(options.ledgerPath, options.machineId, probe);
  return {
    ledger,
    resourceClaims: {
      ledger,
      resourcesFor: inventory.resourcesFor,
      conflicts(target) {
        let resources: readonly TaskResource[] | null;
        try { resources = inventory.workspaceResources(target.workspaceId); } catch { resources = null; }
        return resources ? ledger.conflicts(resources) : { state: "unknown", reason: "inventory" };
      },
    },
    close: () => ledger.close(),
  };
}
