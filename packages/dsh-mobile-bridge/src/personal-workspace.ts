import { execFile } from 'node:child_process';
import { lstatSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { BridgeError, type PersonalHostRequest } from '@dsh-mobile/protocol';
import type { TaskSessionLike } from './task-cordis-host.ts';
import type { BridgeConfig } from './types.ts';
import type { WorkspaceService } from './workspaces.ts';
import { directoryIdentity } from './workspace-environment.ts';

export type PersonalGrant = NonNullable<BridgeConfig['personalBot']>;
type Request = Extract<PersonalHostRequest, {action:'workspace'}>;
const run = promisify(execFile);

function check(ok: unknown): asserts ok {
  if (!ok) throw new BridgeError('workspace/invalid-path');
}

/** Check a cold target without activating it or using list metadata as evidence. */
export async function dispatchEnvironment(workspaces: WorkspaceService, sessionId: string, session?: TaskSessionLike) {
  if (session) return workspaces.localSessionEnvironment(sessionId, session);
  try {
    const captured = await workspaces.captureSessionEnvironment(sessionId);
    return workspaces.environmentCurrent(sessionId,captured) ? captured : undefined;
  } catch { return undefined; }
}

// Require operator-configured physical directories. No expansion or parent creation.
function directory(path: string) {
  check(resolve(path) === path && dirname(path) !== path);
  const identity = directoryIdentity(path);
  check(identity);
  return identity;
}

async function addLocalTree(source: string, path: string, name: string, recheck: () => void) {
  const git = async (...args: string[]) => {
    recheck();
    const {stdout} = await run('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
      '-c', 'branch.autoSetupMerge=false', '-c', 'submodule.recurse=false', ...args], {
      cwd:source, timeout:30_000, maxBuffer:256 * 1024,
      env:{PATH:process.env.PATH, SystemRoot:process.env.SystemRoot, GIT_CONFIG_NOSYSTEM:'1',
        GIT_CONFIG_GLOBAL:process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_TERMINAL_PROMPT:'0',
        GIT_ALLOW_PROTOCOL:'', GIT_NO_LAZY_FETCH:'1', GIT_NO_REPLACE_OBJECTS:'1'},
    });
    return stdout.trim();
  };
  const dotGit = join(source, '.git');
  directory(dotGit);
  check((await git('rev-parse','--show-toplevel')).replaceAll('/',sep) === source);
  check((await git('rev-parse','--path-format=absolute','--git-common-dir')).replaceAll('/',sep) === dotGit);
  const keys = await git('config','--name-only','--list');
  check(!/^(filter\.|extensions\.worktreeconfig|core\.worktree|include(if)?\.)/im.test(keys));
  const head = await git('rev-parse','--verify','HEAD^{commit}');
  check(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(head));
  // Only a fresh local branch from the verified commit. Never force, merge, push or clean up partial results.
  await git('worktree','add','--no-track','-b',`cetus/${name}`,path,head);
}

export async function personalWorkspace(grant: PersonalGrant, request: Request, workspaces: WorkspaceService, authorize: () => void) {
  const {mode, name, workspaceId} = request;
  check(/^[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,95}$/u.test(name) && !name.includes('..') && !name.endsWith('.')
    && !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name));
  check((mode === 'worktree') === (workspaceId !== undefined));
  if (!workspaces.managementAvailable) throw new BridgeError('workspace/unavailable');
  authorize();
  const root = mode === 'worktree' ? grant.worktreeRoot : grant.projectRoot;
  const stamp = directory(root);
  const path = join(root,name);
  const current = () => { authorize(); check(directory(root) === stamp); };
  if (mode === 'worktree') {
    const environment = workspaces.localWorkspaceEnvironment(workspaceId!);
    check(environment && dirname(environment.path) === grant.projectRoot);
    const source = environment.path;
    await addLocalTree(source,path,name,() => {
      current();
      check(workspaces.localWorkspaceEnvironment(workspaceId!)?.identity === environment.identity);
      check(!lstatSync(path,{throwIfNoEntry:false}));
    });
    check(workspaces.localWorkspaceEnvironment(workspaceId!)?.identity === environment.identity);
  } else if (mode === 'create') {
    current();
    mkdirSync(path,{mode:0o700});
  }
  current();
  const identity = directory(path);
  const result = await workspaces.create({path});
  current();
  if (identity !== directory(path) || workspaces.localWorkspaceEnvironment(result.workspaceId)?.path !== path) throw new BridgeError('operation/unknown');
  return result;
}
