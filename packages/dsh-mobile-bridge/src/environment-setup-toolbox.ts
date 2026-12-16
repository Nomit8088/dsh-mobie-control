/**
 * P8 restricted process toolbox. Fixed argv, no shell, minimal environment, timeouts, and a digest
 * check of every executable immediately before it runs. Raw tool output never leaves this module.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, copyFile, lstat, open } from 'node:fs/promises';
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path';
import type { SetupReason } from '@dsh-mobile/protocol';

export interface SetupToolPin { path: string; sha256: string }
/** `login-required`: the owner must sign in locally; the executor waits and never retries on its own. */
export type SetupToolOutcome = 'ok' | 'login-required';
export type SetupManager = 'uv' | 'poetry';
import { setupCommandDigest, type SetupLoginBroker, type SetupLoginGuard, type SetupLoginScope } from './environment-setup-login.ts';

export interface SetupToolLogin { broker: SetupLoginBroker; scope: SetupLoginScope; guard: SetupLoginGuard }
export interface CloneInput { git: SetupToolPin; remote: string; target: string; branch?: string; home: string; login?: SetupToolLogin }
export interface SyncInput { manager: SetupManager; tool: SetupToolPin; venv: string; work: string; platform: 'darwin' | 'win32'; home: string; login?: SetupToolLogin }
export interface SetupToolbox {
  /** Copies a pinned artifact into an existing, run-owned directory and returns the verified copy. */
  installTool(input: { source: SetupToolPin; directory: string }): Promise<string>;
  /** `target` is an existing empty directory owned by this run; `home` is the run-private HOME. */
  clone(input: CloneInput): Promise<SetupToolOutcome>;
  /** `venv` is an existing empty directory owned by this run. */
  createEnvironment(input: { manager: SetupManager; tool: SetupToolPin; interpreter: SetupToolPin; venv: string; work: string; home: string }): Promise<SetupToolOutcome>;
  syncDependencies(input: SyncInput): Promise<SetupToolOutcome>;
}
export class SetupStepError extends Error {
  readonly reason: SetupReason;
  constructor(reason: SetupReason) { super(reason); this.reason = reason; }
}
export interface ProcessToolboxOptions {
  timeoutMs?: Partial<Record<'clone' | 'environment' | 'dependencies', number>>;
  /** Tests only: allow `file://` remotes. Production accepts https and ssh. */
  allowFileProtocol?: boolean;
}

const MAX_TOOL = 512 * 1024 * 1024;
const fail = (reason: SetupReason): never => { throw new SetupStepError(reason); };
const local = (p: string) => isAbsolute(p) && !/[\x00-\x1f]/.test(p) && !p.split(/[/\\]/).includes('..');
export async function verifySetupPin(pin: SetupToolPin): Promise<void> {
  if (!local(pin.path) || !/^[a-f0-9]{64}$/.test(pin.sha256)) throw new SetupStepError('path-denied');
  let info;
  try { info = await lstat(pin.path); } catch { throw new SetupStepError('tool-missing'); }
  if (!info.isFile() || info.size > MAX_TOOL) throw new SetupStepError('digest-mismatch');
  const hash = createHash('sha256');
  const handle = await open(pin.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(() => fail('tool-missing'));
  try { for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk as Buffer); } finally { await handle.close(); }
  if (hash.digest('hex') !== pin.sha256) throw new SetupStepError('digest-mismatch');
}

/** https, ssh or scp-like `user@host:path`; never credentials in the URL, options or whitespace. */
export function setupRemoteAllowed(remote: string, allowFile = false) {
  if (!remote || remote.length > 1024 || /[\x00-\x20\\]/.test(remote) || remote.startsWith('-')) return false;
  if (/^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:(?!\/\/)[A-Za-z0-9._~/-]+$/.test(remote)) return !remote.includes('..');
  let url: URL;
  try { url = new URL(remote); } catch { return false; }
  if (url.protocol === 'file:') return allowFile && !url.search && !url.hash;
  if (url.protocol !== 'https:' && url.protocol !== 'ssh:') return false;
  return !!url.hostname && !url.password && !(url.protocol === 'https:' && url.username) && !url.search && !url.hash;
}
const branchAllowed = (b: string) => /^[A-Za-z0-9][\w./-]{0,127}$/.test(b) && !b.includes('..') && !b.endsWith('.lock');

// No HOME, USERPROFILE, SSH_AUTH_SOCK, proxies or tokens: tools see a run-private home and no owner credentials.
const PASS = ['SystemRoot', 'windir', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL'];
function isolatedEnv(home: string, toolDirs: string[], extra: Record<string, string>) {
  const env: Record<string, string> = { HOME: home, ...(process.platform === 'win32' ? { USERPROFILE: home } : {}) };
  for (const key of PASS) { const v = process.env[key]; if (v !== undefined) env[key] = v; }
  const system = process.platform === 'win32' ? [join(process.env.SystemRoot ?? 'C:\\Windows', 'System32'), join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'OpenSSH')]
    : ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  env.PATH = [...toolDirs, ...system].join(delimiter);
  return { ...env, ...extra };
}
interface Exit { code: number; stderr: string }
function run(file: string, args: string[], cwd: string, env: Record<string, string>, timeout: number, input?: string, signal?: AbortSignal): Promise<Exit> {
  return new Promise((resolve, reject) => {
    let result: Exit | undefined;
    const child = execFile(file, args, { cwd, env, timeout, signal, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024, windowsHide: true, shell: false }, (error, _stdout, stderr) => {
      if (!error) result = { code: 0, stderr: String(stderr) };
      else if (!error.killed && !error.signal && typeof error.code === 'number') result = { code: error.code, stderr: String(stderr) };
    });
    // Abort can trigger execFile's error callback before the process has actually exited.
    child.once('close', () => result ? resolve(result) : reject(new SetupStepError('step-failed')));
    child.stdin?.on('error', () => child.kill('SIGKILL'));
    child.stdin?.end(input);
  });
}
const GIT_LOGIN = /Authentication failed|could not read (?:Username|Password)|Permission denied \(publickey|terminal prompts disabled|Host key verification failed/i;
const INDEX_LOGIN = /\b(?:401|403)\b|Unauthorized|Forbidden|missing credentials|credentials? (?:were|was) not/i;
function outcome(exit: Exit, login: RegExp): SetupToolOutcome {
  if (exit.code === 0) return 'ok';
  if (login.test(exit.stderr)) return 'login-required';
  throw new SetupStepError('step-failed');
}

const nul = process.platform === 'win32' ? 'NUL' : '/dev/null';
function cloneArgs({ remote, target, branch }: CloneInput, allowFile = false) {
  return ['-c', `core.hooksPath=${nul}`, '-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', 'protocol.ssh.allow=always',
    ...(allowFile ? ['-c', 'protocol.file.allow=always'] : []),
    '-c', 'credential.helper=', '-c', 'core.fsmonitor=false', '-c', 'submodule.recurse=false', '-c', 'core.sshCommand=false',
    'clone', '--template=', '--no-recurse-submodules', '--origin', 'origin', ...(branch ? ['--branch', branch] : []), '--', remote, target];
}
const syncArgs = (manager: SetupManager) => manager === 'uv'
  ? ['sync', '--frozen', '--no-install-project', '--no-config', '--no-python-downloads']
  : ['install', '--no-root', '--no-interaction', '--no-ansi'];
export function setupLoginCommand(input: CloneInput | SyncInput) {
  return 'git' in input ? setupCommandDigest(input.git.path, cloneArgs(input), dirname(input.target), input.git.sha256)
    : setupCommandDigest(input.tool.path, syncArgs(input.manager), input.work, input.tool.sha256);
}
async function authenticated(login: SetupToolLogin, pin: SetupToolPin, args: string[], cwd: string, env: Record<string, string>, timeout: number): Promise<SetupToolOutcome> {
  const scope = { ...login.scope, toolDigest: pin.sha256, commandDigest: setupCommandDigest(pin.path, args, cwd, pin.sha256) };
  let child: Promise<Exit> | undefined;
  const success = await login.broker.run(scope, login.guard, async (input, signal) => {
    await verifySetupPin(pin);
    if (signal.aborted || !login.broker.immutableHelper(pin.path, pin.sha256)) return false;
    child = run(pin.path, args, cwd, env, timeout, input, signal);
    return (await child).code === 0;
  });
  // The broker releases the reference immediately. Keep the resource claim until child close.
  await child?.catch(() => undefined);
  return success ? 'ok' : 'login-required';
}

export function processToolbox(options: ProcessToolboxOptions = {}): SetupToolbox {
  const time = (k: 'clone' | 'environment' | 'dependencies', d: number) => options.timeoutMs?.[k] ?? d;
  const paths = (...ps: string[]) => { if (!ps.every(local)) throw new SetupStepError('path-denied'); };
  return {
    async installTool({ source, directory }) {
      paths(directory);
      await verifySetupPin(source);
      const target = join(directory, basename(source.path));
      await copyFile(source.path, target, constants.COPYFILE_EXCL);
      if (process.platform !== 'win32') await chmod(target, 0o755);
      await verifySetupPin({ path: target, sha256: source.sha256 });
      return target;
    },
    async clone(input) {
      const { git, remote, target, branch, home, login } = input;
      paths(target, home);
      if (!setupRemoteAllowed(remote, options.allowFileProtocol) || (branch !== undefined && !branchAllowed(branch))) throw new SetupStepError('repo-mismatch');
      // OpenSSH can consult the real user's configuration even with HOME replaced.
      if (!/^https:\/\//i.test(remote) && !(options.allowFileProtocol && remote.startsWith('file://'))) return 'login-required';
      await verifySetupPin(git);
      const allow = options.allowFileProtocol ? 'https:file' : 'https';
      const args = cloneArgs(input, options.allowFileProtocol);
      const env = isolatedEnv(home, [dirname(git.path)], {
        GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: nul, GIT_ALLOW_PROTOCOL: allow, GIT_LFS_SKIP_SMUDGE: '1',
      });
      if (login) return authenticated(login, git, args, dirname(target), env, time('clone', 600_000));
      return outcome(await run(git.path, args, dirname(target), env, time('clone', 600_000)), GIT_LOGIN);
    },
    async createEnvironment({ manager, tool, interpreter, venv, work, home }) {
      paths(venv, work, home);
      await verifySetupPin(tool); await verifySetupPin(interpreter);
      const env = isolatedEnv(home, [dirname(tool.path)], { UV_NO_CONFIG: '1', UV_PYTHON_DOWNLOADS: 'never' });
      const [file, args] = manager === 'uv'
        ? [tool.path, ['venv', '--no-config', '--no-python-downloads', '--allow-existing', '--python', interpreter.path, venv]]
        : [interpreter.path, ['-I', '-m', 'venv', venv]];
      return outcome(await run(file, args, work, env, time('environment', 120_000)), INDEX_LOGIN);
    },
    async syncDependencies({ manager, tool, venv, work, platform, home, login }) {
      paths(venv, work, home);
      await verifySetupPin(tool);
      const bin = join(venv, platform === 'win32' ? 'Scripts' : 'bin');
      const args = syncArgs(manager);
      const extra: Record<string, string> = manager === 'uv'
        ? { UV_PROJECT_ENVIRONMENT: venv, UV_NO_CONFIG: '1', UV_PYTHON_DOWNLOADS: 'never' }
        : { POETRY_VIRTUALENVS_CREATE: 'false', VIRTUAL_ENV: venv, POETRY_NO_INTERACTION: '1' };
      const env = isolatedEnv(home, manager === 'poetry' ? [bin, dirname(tool.path)] : [dirname(tool.path)], extra);
      if (login) return authenticated(login, tool, args, work, env, time('dependencies', 1_800_000));
      return outcome(await run(tool.path, args, work, env, time('dependencies', 1_800_000)), INDEX_LOGIN);
    },
  };
}
