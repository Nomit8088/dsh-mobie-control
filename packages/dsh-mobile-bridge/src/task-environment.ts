import { createHash } from 'node:crypto';
import { constants, lstatSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { environmentReadiness, type EnvironmentPlan, type EnvironmentProbe } from '@dsh-mobile/protocol';
import { environmentRootIdentity, parseEnvironmentMapping, probeEnvironment } from './environment-probe.ts';
import type { EnvironmentChannel } from './platform-environments.ts';
import type { TaskAction } from './task-host.ts';
import type { WorkspaceRegistryLike } from './workspaces.ts';
import { localSessionEnvironment, localWorkspaceEnvironment, type EnvironmentHost } from './workspace-environment.ts';

export interface TaskEnvironment {
  projectId: string;
  versionFamily: string;
  environmentRevision: number;
  policyRevision: number;
  identity: string;
  actions: TaskAction[];
  current(path: string): boolean;
  sessionReady(sessionId: string): Promise<boolean>;
}
export type TaskEnvironments = (accountId: string, workspaceId?: string) => Promise<Map<string, TaskEnvironment>>;

export interface TaskSessionQuery {
  observeSession(id: string, options: { signal: AbortSignal; projectionMode: 'none' }): Promise<Disposable & {
    source: 'live' | 'prepared';
    header: { id: string; cwd?: string }; cursor: number;
    persistedEventCount?: number;
  }>;
}
export interface TaskSessionState {
  state(request: { sessionId: string }, signal: AbortSignal): Promise<{
    cursor: number; active: boolean; running: boolean; queue: readonly unknown[] | null; pendingInput: readonly unknown[];
  }>;
}

// The registered workspace can remain unchanged when the session switches its working directory.
export function sessionReady(query: () => TaskSessionQuery | undefined, controller: TaskSessionState,
  registry: () => WorkspaceRegistryLike | undefined, host: EnvironmentHost) {
  return async (sessionId: string, path: string, workspaceId: string) => {
    try {
      const signal = AbortSignal.timeout(3000);
      const expected = localWorkspaceEnvironment(registry(), workspaceId);
      if (!expected || expected.path !== path) return false;
      const observation = await query()?.observeSession(sessionId, { signal, projectionMode: 'none' });
      if (!observation) return false;
      try {
        const current = () => localSessionEnvironment(registry(), sessionId, observation, host)?.identity === expected.identity;
        if (signal.aborted || observation.source !== 'live' || !current()) return false;
        const state = await controller.state({ sessionId }, signal);
        return !signal.aborted && state.cursor === observation.cursor && state.running === false
          && state.active === true && Array.isArray(state.queue) && state.queue.length === 0
          && Array.isArray(state.pendingInput) && state.pendingInput.length === 0 && current();
      } finally { observation[Symbol.dispose](); }
    } catch { return false; }
  };
}

// Fence local replacements between the async Git observation and synchronous claim / prompt.
function stamp(path: string) {
  try {
    const s = lstatSync(path, { bigint: true });
    const identity = [s.dev, s.ino, s.birthtimeNs].join(':');
    return s.isDirectory() ? identity : `${identity}:${s.ctimeNs}:${s.size}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

/** Publish only after the complete verified P2 sweep and its reports succeed. */
export function taskEnvironments(channel: EnvironmentChannel, refresh: (probe: (plan: EnvironmentPlan) => Promise<EnvironmentProbe>) => Promise<void>, file: string,
  pathFor: (id: string) => string | undefined, readyForSession: ReturnType<typeof sessionReady>): TaskEnvironments {
  return async (accountId, workspaceId) => {
    const result = new Map<string, TaskEnvironment>();
    if (!isAbsolute(file)) return result;
    const before = stamp(file);
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let mapping;
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > 1024 * 1024) return result;
      mapping = parseEnvironmentMapping(JSON.parse(await handle.readFile('utf8')));
    } finally { await handle.close(); }
    if (!mapping || !before || before !== stamp(file)) return result;
    const seen = new Set<string>();
    await refresh(async plan => {
      const { instance, template, environmentRevision, policyRevision } = plan;
      const id = instance.workspaceId;
      const live = () => {
        const a = channel.authority();
        return a && a.time.trusted && a.time.now >= plan.issuedAt && a.time.now < plan.expiresAt
          && a.hostId === instance.hostId && a.accountId === accountId && a.accountId === plan.accountId
          && a.hostEpoch === plan.hostEpoch && a.grantEpoch === plan.grantEpoch && a.policyRevision === policyRevision ? a.time.now : undefined;
      };
      const project = mapping.projects[instance.instanceId];
      const work = pathFor(id);
      const root = mapping.roots[instance.rootRef];
      const trees = mapping.roots[plan.host.worktreeRootRef];
      const stamps = new Map<string, string | undefined>();
      const watchGit = (directory: string, branch: string) => {
        if (!root || !work || !project?.workspaceIdentity) return;
        const common = join(project.root, '.git');
        for (const path of [file, root.path, work, join(work, 'VERSION'), join(work, '.git'),
          join(common, 'config'), join(common, 'packed-refs'), join(common, 'refs', 'heads', branch),
          join(directory, 'HEAD'), join(directory, 'commondir'), join(directory, 'gitdir')]) stamps.set(path, stamp(path));
      };
      if (live() === undefined || before !== stamp(file)) throw new Error('environment: changed');
      const probe = await probeEnvironment(plan, { ...mapping, pathFor, watchGit, now: () => live() ?? 0 });
      if (workspaceId !== undefined && workspaceId !== id) return probe;
      if (seen.has(id)) { result.delete(id); return probe; }
      seen.add(id);
      const ready = environmentReadiness(template.requirements, probe.checks);
      if (!work || !root || !project?.workspaceIdentity || project.runtime !== instance.runtime
        || ready.inspect !== 'ready' || !probe.head || !probe.branch) return probe;
      try {
        if (await environmentRootIdentity(work) !== project.workspaceIdentity) return probe;
        const current = (path: string) => {
          const now = live();
          return now !== undefined && now >= probe.observedAt && now - probe.observedAt < 30_000
            && path === work && pathFor(id) === work && before === stamps.get(file)
            && [...stamps].every(([p, expected]) => stamp(p) === expected);
        };
        if (!current(work)) return probe;
        const actions: TaskAction[] = ['inspect', 'discuss'];
        if (instance.runtime !== 'none') {
          actions.push('writeCode');
          if (ready.test === 'ready') actions.push('test');
          if (ready.deliver === 'ready') actions.push('publishMR');
        }
        const identity = createHash('sha256').update(JSON.stringify([plan.configDigest, root.identity,
          work === project.root ? null : trees?.identity, project])).digest('hex');
        result.set(id, { projectId: instance.projectId, versionFamily: template.versionFamily, environmentRevision, policyRevision,
          identity, actions, current,
          sessionReady: sid => readyForSession(sid, work, id) });
      } catch { /* Inaccessible or replaced workspace. Never return filesystem diagnostics. */ }
      return probe;
    });
    return result;
  };
}
