import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, open, readFile, realpath, stat } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
const sha = (value) => createHash('sha256').update(value).digest('hex');
const object = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (s) => typeof s === 'string' && s.length > 0 && s.length <= 4096 && !/[\x00-\x1f$`]|%[^%]+%/.test(s);
const local = (s) => text(s) && isAbsolute(s) && !/^[/\\]{2}/.test(s) && !s.split(/[/\\]/).includes('..');
const digest = (s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const relativeEntry = (s) => text(s) && !s.includes(':')
    && s.split(/[/\\]/).every(part => !!part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git');
const version = (s) => typeof s === 'string' && /^\d{1,4}(?:\.\d{1,4}){0,2}(?:\.x)?$/.test(s);
const entry = (map, key) => Object.hasOwn(map, key) ? map[key] : undefined;
/** Copy a bounded set of local keys. In particular, never expand services, commands or variables. */
export function parseEnvironmentMapping(value) {
    if (!object(value) || !object(value.roots) || !object(value.projects))
        return null;
    const roots = Object.create(null), projects = Object.create(null);
    for (const [ref, root] of Object.entries(value.roots)) {
        if (!text(ref) || !object(root) || !local(root.path) || !digest(root.identity))
            return null;
        roots[ref] = { path: root.path, identity: root.identity };
    }
    for (const [id, p] of Object.entries(value.projects)) {
        if (!text(id) || !object(p) || !local(p.root) || !digest(p.repoKey) || !version(p.version)
            || !(p.runtime === 'native' || p.runtime === 'native-rosetta' || p.runtime === 'container' || p.runtime === 'none'))
            return null;
        const project = { root: p.root, repoKey: p.repoKey, version: p.version, runtime: p.runtime };
        if (p.workspaceIdentity !== undefined) {
            if (!digest(p.workspaceIdentity))
                return null;
            project.workspaceIdentity = p.workspaceIdentity;
        }
        const worktreeRoot = p.worktreeRoot ?? (object(value.workspace) ? value.workspace.worktreeRoot : undefined);
        if (worktreeRoot !== undefined) {
            if (!local(worktreeRoot))
                return null;
            project.worktreeRoot = worktreeRoot;
        }
        if (p.python !== undefined) {
            if (!local(p.python))
                return null;
            project.python = p.python;
        }
        if (p.pythonVersion !== undefined) {
            if (!version(p.pythonVersion))
                return null;
            project.pythonVersion = p.pythonVersion;
        }
        if (p.pythonArch !== undefined) {
            if (!text(p.pythonArch))
                return null;
            project.pythonArch = p.pythonArch;
        }
        if (p.pythonSha256 !== undefined) {
            if (!digest(p.pythonSha256))
                return null;
            project.pythonSha256 = p.pythonSha256;
        }
        if (p.envFiles !== undefined) {
            if (!Array.isArray(p.envFiles) || p.envFiles.length > 32 || !p.envFiles.every(s => text(s) && !s.split(/[/\\]/).includes('..')))
                return null;
            project.envFiles = [...p.envFiles];
        }
        if (p.dependencyPaths !== undefined) {
            if (!Array.isArray(p.dependencyPaths) || p.dependencyPaths.length > 128 || !p.dependencyPaths.every(relativeEntry))
                return null;
            project.dependencyPaths = [...p.dependencyPaths];
        }
        projects[id] = project;
    }
    return Object.keys(roots).length && Object.keys(projects).length ? { roots, projects } : null;
}
/** Local enrollment only. The caller must not repin on a missing or replaced volume. */
export async function environmentRootIdentity(path) {
    if (!local(path))
        throw new Error('path-denied');
    const info = await lstat(path, { bigint: true });
    const canonical = await realpath(path);
    if (!info.isDirectory() || info.ino === 0n || relative(canonical, path))
        throw new Error('path-denied');
    return sha(JSON.stringify([canonical, String(info.dev), String(info.ino), String(info.birthtimeNs)]));
}
export function environmentRepoKey(remote) {
    if (/[\x00-\x20]/.test(remote))
        throw new Error('repo-mismatch');
    const url = new URL(remote.replace(/^(?:[^@/:]+@)?([^/:]+):([^/].*)$/, 'ssh://$1/$2'));
    if (!['ssh:', 'https:', 'http:', 'git:'].includes(url.protocol) || !url.hostname || url.pathname === '/')
        throw new Error('repo-mismatch');
    return sha(`${url.host}${url.pathname.replace(/\/$/, '').replace(/\.git$/, '')}`);
}
function inside(root, path) {
    const rel = relative(root, path);
    return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}
async function confined(root, path, kind) {
    if (!local(path) || !inside(root, path))
        return false;
    let cursor = root, info = await lstat(cursor, { bigint: true });
    const device = info.dev;
    if (!info.isDirectory())
        return false;
    for (const segment of relative(root, path).split(sep).filter(Boolean)) {
        cursor = join(cursor, segment);
        info = await lstat(cursor, { bigint: true });
        if (info.isSymbolicLink() || info.dev !== device)
            return false;
    }
    return (kind === 'directory' ? info.isDirectory() : info.isFile()) && !relative(path, await realpath(path));
}
const optionalFile = (root, path) => confined(root, path, 'file').catch(() => false);
const arch = (value) => value === 'x86_64' ? 'x64' : value === 'aarch64' ? 'arm64' : value;
const exec = promisify(execFile);
const isolatedEnv = () => ({ SystemRoot: process.env.SystemRoot, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' });
async function tool(name, options) {
    const override = options.tools?.[name];
    const names = process.platform === 'win32' ? [`${name}.exe`] : [name];
    const candidates = override === undefined ? (process.env.PATH ?? '').split(delimiter).filter(local).flatMap(dir => names.map(n => join(dir, n))) : [override];
    for (const candidate of candidates) {
        if (!local(candidate))
            continue;
        try {
            const path = await realpath(candidate);
            if (Object.values(options.roots).some(root => inside(root.path, path)))
                continue;
            await access(path, constants.X_OK);
            if ((await stat(path)).isFile())
                return path;
        }
        catch { /* Not visible to this process. */ }
    }
}
// No `git status`, `diff-files` or `ls-files --modified`: those can run working-tree clean filters.
// Compare index and stat metadata only. Never open tracked files (which can include env files).
async function dirtyState(work, git) {
    try {
        if (await git('ls-files', '--others', '--exclude-standard', '-z'))
            return true;
        const tree = await git('ls-tree', '-r', '-z', 'HEAD');
        const index = await git('ls-files', '--stage', '-z');
        if (tree.includes('\ufffd') || index.includes('\ufffd'))
            return;
        const expected = tree.split('\0').map(line => line.replace(/^(\d+) (?:blob|commit) ([a-f0-9]+)\t/, '$1 $2 0\t')).join('\0');
        if (expected !== index)
            return true;
        const entries = index.split('\0').filter(Boolean);
        if (entries.length > 512)
            return;
        const metadata = (await git('ls-files', '--debug', '-z')).split('\0');
        if (metadata.length !== entries.length + 1)
            return;
        for (const [n, item] of entries.entries()) {
            const match = /^(100644|100755) ([a-f0-9]+) 0\t(.+)$/.exec(item);
            if (!match || !relativeEntry(match[3]) || !metadata[n].endsWith(match[3]))
                return;
            const fields = /^  ctime: (\d+):(\d+)\n  mtime: (\d+):(\d+)\n[^\n]+\n[^\n]+\n  size: (\d+)\s+flags: 0(?:\n|$)/.exec(metadata[n + 1]);
            if (!fields)
                return;
            const file = join(work, match[3]);
            if (!await confined(work, file, 'file'))
                return;
            const info = await lstat(file, { bigint: true });
            if (info.size !== BigInt(fields[5]))
                return true;
            if (info.ctimeNs !== BigInt(fields[1]) * 1000000000n + BigInt(fields[2])
                || info.mtimeNs !== BigInt(fields[3]) * 1000000000n + BigInt(fields[4]))
                return;
        }
        return false;
    }
    catch {
        return undefined;
    }
}
// Only native Git builtins. Check metadata before asking Git to discover a worktree.
async function repository(git, main, work) {
    const common = join(main, '.git'), marker = join(work, '.git');
    if (!await confined(main, common, 'directory'))
        throw new Error('worktree-mismatch');
    const metadata = async (base, path) => {
        if (!await confined(base, path, 'file') || (await stat(path)).size > 8192)
            throw new Error('worktree-mismatch');
        return (await readFile(path, 'utf8')).trim();
    };
    let gitDir = common;
    if (relative(main, work)) {
        const link = /^gitdir: (.+)$/.exec(await metadata(work, marker));
        if (!link)
            throw new Error('worktree-mismatch');
        gitDir = resolve(work, link[1]);
        if (relative(dirname(gitDir), join(common, 'worktrees')) || !await confined(common, gitDir, 'directory')
            || relative(resolve(gitDir, await metadata(gitDir, join(gitDir, 'commondir'))), common)
            || relative(resolve(gitDir, await metadata(gitDir, join(gitDir, 'gitdir'))), marker))
            throw new Error('worktree-mismatch');
    }
    const run = async (...args) => (await exec(git, ['--no-optional-locks', '--no-pager', ...args], {
        cwd: work, env: isolatedEnv(), timeout: 4000, maxBuffer: 256 * 1024, windowsHide: true,
    })).stdout.trim();
    const config = join(common, 'config');
    if (!await confined(common, config, 'file'))
        throw new Error('repo-mismatch');
    const names = await run('config', '--file', config, '--no-includes', '--name-only', '--list');
    if (/^(?:include(?:if)?\.|filter\.|core\.(?:worktree|fsmonitor|hookspath|attributesfile)|extensions\.(?:worktreeconfig|partialclone)|remote\..*\.promisor|url\.)/im.test(names))
        throw new Error('git-unsafe');
    const repoKey = environmentRepoKey(await run('config', '--file', config, '--no-includes', '--get-all', 'remote.origin.url'));
    const builtin = (...args) => run(`--git-dir=${gitDir}`, `--work-tree=${work}`, '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', ...args);
    const head = await builtin('rev-parse', '--verify', 'HEAD^{commit}');
    const branch = await builtin('rev-parse', '--abbrev-ref', 'HEAD');
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head))
        throw new Error('git-unsafe');
    const dirty = await dirtyState(work, builtin);
    return { repoKey, head, branch, dirty, gitDir };
}
function matches(family, actual) {
    const prefix = family.replace(/\.x$/, '');
    return actual === prefix || actual.startsWith(prefix + '.');
}
async function versionFile(work) {
    const file = join(work, 'VERSION');
    try {
        if (!await confined(work, file, 'file'))
            return { denied: true };
        const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
            const info = await handle.stat({ bigint: true });
            const path = await lstat(file, { bigint: true });
            if (!info.isFile() || info.size > 64n || info.dev !== path.dev || info.ino !== path.ino || !path.isFile())
                return { denied: true };
            const buffer = Buffer.alloc(65);
            const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
            if (BigInt(bytesRead) !== info.size)
                return { denied: true };
            const raw = buffer.subarray(0, bytesRead);
            const value = raw.toString('utf8').trim().replace(/^v/, '');
            return { digest: sha(raw), value: version(value) ? value : undefined };
        }
        finally {
            await handle.close();
        }
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return {};
        throw error;
    }
}
function versionEvidence(family, mapped, branch, file) {
    // Require a dotted segment so an ordinary issue number cannot identify a release.
    const sources = Array.from(branch.matchAll(/(?:^|\/)v?(\d{1,4}(?:\.x|\.\d{1,4}(?:\.\d{1,4})?(?:\.x)?))(?=$|[-/])/g), m => m[1]);
    if (file)
        sources.push(file);
    // Compatible versions form a chain of prefixes. Keep the most specific observed version.
    const specific = (a, b) => a.length >= b.length ? a : b;
    const observed = sources.map(v => v.replace(/\.x$/, '')).reduce(specific, '');
    const expected = specific(family.replace(/\.x$/, ''), mapped.replace(/\.x$/, ''));
    const longest = specific(observed, expected);
    const conflict = [family, mapped, ...sources].some(v => !matches(v, longest));
    return { conflict, actual: matches(expected, observed) ? observed : undefined };
}
/** Reads a signed, already authorized target. No path in the signed plan can add a local root. */
export async function probeEnvironment(config, options) {
    const { instance: i, template, host } = config;
    const platform = options.platform ?? process.platform;
    const names = new Set(['volume', 'path', 'workspace', 'git', 'repoIdentity', 'versionMatch', 'branch', 'worktree',
        'python', 'task', 'glab', 'gitlabAuth', 'suiteEvidence', ...Object.values(template.requirements).flat()]);
    const checks = new Map();
    const facts = {};
    const set = (name, state, reason, v) => {
        checks.set(name, { name, state, ...(reason && { reason }), ...(v && { version: v }) });
    };
    const finish = () => ({ ...facts, observedAt: (options.now ?? Date.now)(), checks: [...names].map(name => checks.get(name) ?? { name, state: 'unknown', reason: 'not-observed' }) });
    const stop = (name, reason) => { set(name, 'blocked', reason); return finish(); };
    const p = entry(options.projects, i.instanceId) ?? entry(options.projects, i.projectId);
    const root = entry(options.roots, i.rootRef);
    const allowed = (ref, pin) => host.roots.some(r => r.ref === ref && (r.path === undefined || r.path === pin.path));
    if (!root || !p || !allowed(i.rootRef, root) || host.hostId !== i.hostId || template.projectId !== i.projectId || template.templateId !== i.templateId)
        return stop('path', 'path-denied');
    if (host.platform !== platform || !template.platforms.includes(host.platform) || arch(host.arch) !== arch(options.arch ?? process.arch))
        return stop('path', 'platform-mismatch');
    const verify = async (pin) => {
        try {
            return await environmentRootIdentity(pin.path) === pin.identity ? null : 'volume-changed';
        }
        catch (e) {
            return e.code === 'ENOENT' ? 'volume-missing' : 'volume-changed';
        }
    };
    const missing = await verify(root);
    if (missing)
        return stop('volume', missing);
    set('volume', 'ready');
    if (!await confined(root.path, p.root, 'directory').catch(() => false))
        return stop('path', 'path-denied');
    set('path', 'ready');
    let work;
    try {
        work = options.pathFor(i.workspaceId);
    }
    catch {
        return finish();
    }
    if (!work)
        return stop('workspace', 'workspace-unregistered');
    const linked = !!relative(work, p.root);
    const trees = entry(options.roots, host.worktreeRootRef);
    if (linked) {
        if (!trees || !allowed(host.worktreeRootRef, trees))
            return stop('workspace', 'workspace-mismatch');
        const unavailable = await verify(trees);
        if (unavailable)
            return stop('volume', unavailable);
        const base = p.worktreeRoot ?? trees.path;
        if (!await confined(trees.path, base, 'directory').catch(() => false) || !await confined(base, work, 'directory').catch(() => false))
            return stop('workspace', 'workspace-mismatch');
    }
    else if (!local(work))
        return stop('workspace', 'workspace-mismatch');
    set('workspace', 'ready');
    const git = await tool('git', options);
    if (!git)
        return stop('git', 'git-missing');
    let repo;
    try {
        repo = await repository(git, p.root, work);
    }
    catch (e) {
        if (e instanceof Error && e.message === 'worktree-mismatch')
            return stop('worktree', 'worktree-mismatch');
        if (e instanceof Error && e.message === 'repo-mismatch')
            return stop('repoIdentity', 'repo-mismatch');
        return finish();
    }
    set('git', 'ready');
    set('worktree', 'ready');
    if (repo.repoKey !== i.repoKey || repo.repoKey !== p.repoKey)
        return stop('repoIdentity', 'repo-mismatch');
    set('repoIdentity', 'ready');
    facts.head = repo.head;
    if (repo.dirty !== undefined)
        facts.dirty = repo.dirty;
    if (/^[a-zA-Z0-9][\w./-]{0,127}$/.test(repo.branch) && repo.branch !== 'HEAD')
        facts.branch = repo.branch;
    let initial;
    try {
        initial = await versionFile(work);
    }
    catch {
        return finish();
    }
    if (initial.denied)
        return stop('path', 'path-denied');
    const { conflict, actual } = versionEvidence(template.versionFamily, p.version, repo.branch, initial.value);
    if (conflict)
        return stop('versionMatch', 'version-mismatch');
    if (i.branch && i.branch !== repo.branch)
        return stop('branch', 'branch-conflict');
    if (!facts.branch)
        return finish();
    set('branch', 'ready');
    options.watchGit?.(repo.gitDir, repo.branch);
    if (!actual)
        return finish();
    set('versionMatch', 'ready', undefined, actual);
    const observe = async (name, reason) => {
        try {
            const state = await options.check?.(name, config);
            if (state === 'ready' || state === 'blocked')
                set(name, state, state === 'blocked' ? reason : undefined);
        }
        catch { /* No raw diagnostics or speculative success. */ }
    };
    for (const name of names) {
        if (checks.has(name))
            continue;
        if (i.runtime === 'none') {
            set(name, 'blocked', 'source-only');
            continue;
        }
        if (i.runtime !== p.runtime || (i.runtime === 'native-rosetta' && platform !== 'darwin')) {
            set(name, 'blocked', 'runtime-mismatch');
            continue;
        }
        if (name === 'glab' || name === 'poetry' || name === 'uv' || name === 'task') {
            if (await tool(name, options))
                set(name, 'ready');
            else
                set(name, 'blocked', 'tool-missing');
        }
        else if (name === 'python') {
            if (i.runtime === 'container') {
                await observe(name, 'python-missing');
                continue;
            }
            const python = p.python;
            const expected = platform === 'win32' ? 'Scripts/python.exe' : 'bin/python';
            if (!python || !python.split(sep).join('/').endsWith('/' + expected) || !await optionalFile(work, python)) {
                set(name, 'blocked', 'python-missing');
                continue;
            }
            const target = arch(i.pythonArch ?? (i.runtime === 'native-rosetta' ? 'x64' : host.arch));
            if (p.pythonArch && arch(p.pythonArch) !== target || i.runtime === 'native-rosetta' && target !== 'x64') {
                set(name, 'blocked', 'python-arch');
                continue;
            }
            if (p.pythonVersion && ((names.has('uv') && !matches('3.11', p.pythonVersion)) || (names.has('poetry') && !matches('3.6', p.pythonVersion)))) {
                set(name, 'blocked', 'python-version');
                continue;
            }
            // A repository-controlled executable must never run just because its filename looks familiar.
            if (!p.pythonSha256) {
                await observe(name, 'python-missing');
                continue;
            }
            try {
                if ((await stat(python)).size > 128 * 1024 * 1024 || sha(await readFile(python)) !== p.pythonSha256) {
                    set(name, 'blocked', 'python-missing');
                    continue;
                }
                const { stdout } = await exec(python, ['-I', '-S', '-B', '-c', 'import sys,platform;print(platform.python_version(),platform.machine())'], { cwd: dirname(process.execPath), env: { SystemRoot: process.env.SystemRoot }, timeout: 3000, maxBuffer: 256, windowsHide: true });
                const [v, machine] = stdout.trim().split(' ');
                if (!version(v) || !machine)
                    continue;
                if (!p.pythonVersion || !matches(p.pythonVersion, v))
                    set(name, 'blocked', 'python-version');
                else if (arch(machine.toLowerCase().replace('amd64', 'x64')) !== target)
                    set(name, 'blocked', 'python-arch');
                else
                    set(name, 'ready', undefined, v);
            }
            catch { /* unknown */ }
        }
        else if (name === 'testConfig') {
            if (!p.envFiles?.length)
                continue;
            const files = await Promise.all(p.envFiles.map(file => optionalFile(work, resolve(work, file))));
            if (files.every(Boolean))
                set(name, 'ready');
            else
                set(name, 'blocked', 'config-missing');
        }
        else if (name === 'privateDependencies') {
            if (!p.dependencyPaths?.length) {
                await observe(name, 'dependency-missing');
                continue;
            }
            // Presence evidence only. Never import packages or read metadata contents.
            const present = await Promise.all(p.dependencyPaths.map(async (path) => {
                if (!relativeEntry(path))
                    return false;
                const target = resolve(work, path);
                return await optionalFile(work, target) || await confined(work, target, 'directory').catch(() => false);
            }));
            if (present.every(Boolean))
                set(name, 'ready');
            else
                set(name, 'blocked', 'dependency-missing');
        }
        else if (name === 'testDb')
            await observe(name, 'service-unavailable');
        else if (name === 'gitlabAuth')
            await observe(name, 'login-required');
        else if (name === 'suiteEvidence')
            await observe(name, 'suite-unverified');
    }
    // Named checks can outlive a mount, registration or checkout. Discard the whole sample on drift.
    const discard = (name, reason) => {
        checks.clear();
        delete facts.head;
        delete facts.branch;
        delete facts.dirty;
        return name && reason ? stop(name, reason) : finish();
    };
    const changed = await verify(root) ?? (linked && trees ? await verify(trees) : null);
    if (changed)
        return discard('volume', changed);
    try {
        if (options.pathFor(i.workspaceId) !== work)
            return discard('workspace', 'workspace-mismatch');
        if (!await confined(root.path, p.root, 'directory') || linked && trees && !await confined(trees.path, work, 'directory'))
            return discard('path', 'path-denied');
        const latest = await repository(git, p.root, work);
        if (latest.repoKey !== repo.repoKey)
            return discard('repoIdentity', 'repo-mismatch');
        const current = await versionFile(work);
        if (current.denied)
            return discard('path', 'path-denied');
        if (versionEvidence(template.versionFamily, p.version, latest.branch, current.value).conflict)
            return discard('versionMatch', 'version-mismatch');
        if (current.digest !== initial.digest)
            return discard();
        if (latest.gitDir !== repo.gitDir || latest.branch !== repo.branch || latest.head !== repo.head || latest.dirty !== repo.dirty)
            return discard();
    }
    catch {
        return discard();
    }
    return finish();
}
