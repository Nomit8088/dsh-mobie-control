/**
 * P8 controlled execution of an approved setup run. Every step is gated by a successful checkpoint,
 * written as `intent` before it acts and `applied` after. A restart reconciles facts instead of
 * repeating work; anything it cannot prove stays `needs-verification`. Rollback removes only what this
 * run created and can still prove unchanged.
 */
import { lstat, mkdir, readdir, readFile, rename, rmdir } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { SETUP_RISKS, SETUP_TOOLS_DIR, SETUP_VENV_DIR, setupPreviewBlocked, setupPreviewDigest, } from '@dsh-mobile/protocol';
import { environmentRepoKey, environmentRootIdentity } from "./environment-probe.js";
import { setupOccupancyResources } from "./environment-setup-preview.js";
import { commitSetupJournal, isSetupLocalFacts, lockSetupRun, readSetupJournal, setupIdentity, setupJournalPath, setupTreeDigest, syntheticSetupReport, toJournalReport, } from "./environment-setup-journal.js";
import { SetupStepError, setupLoginCommand, verifySetupPin } from "./environment-setup-toolbox.js";
import { isSetupRunSealed } from "./environment-setup-journal.js";
const inflight = new Map();
/** Same run in the same process shares one execution; a cancel waits for it, then rolls back. */
export function runSetup(delivery, deps) {
    if (delivery.phase !== 'execute' && delivery.phase !== 'cancel')
        return Promise.resolve({ report: null, persisted: false, reason: 'authority-changed' });
    let key;
    try {
        key = setupJournalPath(resolve(deps.journalDir), delivery.runId);
    }
    catch {
        return Promise.resolve({ report: null, persisted: false, reason: 'path-denied' });
    }
    if (delivery.phase === 'cancel')
        deps.ctx.loginBroker?.revoke(delivery.runId);
    const running = inflight.get(key);
    if (running && running.phase === delivery.phase)
        return running.promise;
    const promise = (running ? running.promise.catch(() => undefined) : Promise.resolve()).then(() => guarded(delivery, deps));
    const entry = { phase: delivery.phase, promise };
    inflight.set(key, entry);
    void promise.finally(() => { if (inflight.get(key) === entry)
        inflight.delete(key); }).catch(() => { });
    return promise;
}
export function createSetupExecutor(deps) {
    return { run: (delivery, checkpoint) => runSetup(delivery, { ...deps, checkpoint }) };
}
const FINISHED = ['succeeded', 'rolled-back', 'cancelled', 'revoked', 'failed', 'needs-verification'];
const UNCANCELLABLE = ['succeeded', 'rolled-back', 'cancelled'];
const VENV_ENTRIES = new Set(['bin', 'Scripts', 'lib', 'Lib', 'lib64', 'include', 'Include', 'share', 'pyvenv.cfg', '.gitignore', 'CACHEDIR.TAG', '.lock']);
const fail = (reason) => { throw new SetupStepError(reason); };
/** A test crash raised inside an action must not be mistaken for a step failure. */
class HookCrash {
    cause;
    constructor(cause) { this.cause = cause; }
}
const within = (root, path) => {
    const rel = relative(root, path);
    return !!rel && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
};
async function exists(path) {
    try {
        await lstat(path);
        return true;
    }
    catch (e) {
        return e.code !== 'ENOENT';
    }
}
async function entryPresent(path) {
    try {
        const info = await lstat(path);
        return info.isFile() || info.isSymbolicLink();
    }
    catch {
        return false;
    }
}
/** Each segment below root: missing, a link or another volume. */
async function chain(root, path) {
    const device = (await lstat(root, { bigint: true })).dev;
    let cursor = root;
    for (const segment of relative(root, path).split(sep).filter(Boolean)) {
        cursor = join(cursor, segment);
        let info;
        try {
            info = await lstat(cursor, { bigint: true });
        }
        catch (e) {
            if (e.code === 'ENOENT')
                return 'missing';
            throw e;
        }
        if (info.isSymbolicLink() || info.dev !== device || (cursor !== path && !info.isDirectory()))
            return 'indirect';
    }
    return 'ok';
}
async function small(path) {
    const info = await lstat(path);
    if (!info.isFile() || info.size > 65536)
        throw new Error('git-unsafe');
    return readFile(path, 'utf8');
}
function originUrl(config) {
    let origin = false;
    for (const line of config.split(/\r?\n/)) {
        if (/^\s*\[/.test(line)) {
            origin = /^\s*\[remote\s+"origin"\]\s*$/.test(line);
            continue;
        }
        const m = origin ? /^\s*url\s*=\s*(\S+)\s*$/.exec(line) : null;
        if (m)
            return m[1];
    }
}
/** Read-only metadata check: Git directory, origin repo key and a resolvable HEAD. Runs no Git and no repository code. */
async function cloned(target, repoKey) {
    try {
        const git = join(target, '.git');
        const info = await lstat(git);
        if (!info.isDirectory())
            return false;
        const url = originUrl(await small(join(git, 'config')));
        if (!url || environmentRepoKey(url) !== repoKey)
            return false;
        const head = (await small(join(git, 'HEAD'))).trim();
        if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head))
            return true;
        const ref = /^ref: (refs\/heads\/[A-Za-z0-9][\w./-]{0,200})$/.exec(head)?.[1];
        if (!ref || ref.includes('..'))
            return false;
        const loose = await small(join(git, ...ref.split('/'))).catch(() => '');
        if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})\s*$/.test(loose))
            return true;
        const packed = await small(join(git, 'packed-refs')).catch(() => '');
        return packed.split(/\r?\n/).some(line => /^[0-9a-f]{40,64} /.test(line) && line.slice(line.indexOf(' ') + 1) === ref);
    }
    catch {
        return false;
    }
}
async function targetState(local, repoKey) {
    const c = await chain(local.rootPath, local.targetPath);
    if (c !== 'ok')
        return c === 'missing' ? 'absent' : 'indirect';
    if (!(await lstat(local.targetPath)).isDirectory())
        return 'non-empty';
    if (!(await readdir(local.targetPath)).length)
        return 'empty';
    return await cloned(local.targetPath, repoKey) ? 'existing-repo' : 'non-empty';
}
const interpreterIn = (venv, platform) => platform === 'win32' ? join(venv, 'Scripts', 'python.exe') : join(venv, 'bin', 'python');
async function guarded(d, deps) {
    if (d.phase !== 'execute' && d.phase !== 'cancel')
        return { report: null, persisted: false, reason: 'environment-mismatch' };
    const a = d.approval;
    if (a && (a.runId !== d.runId || a.recipeDigest !== d.recipeDigest))
        return { report: null, persisted: false, reason: 'authority-changed' };
    if (d.phase === 'execute' && !a)
        return { report: null, persisted: false, reason: 'authority-changed' };
    const unlock = await lockSetupRun(deps.journalDir, d.runId);
    try {
        if (await isSetupRunSealed(deps.journalDir, d.runId)) {
            deps.ctx.loginBroker?.revoke(d.runId);
            return { report: null, persisted: true, reason: 'authority-changed' };
        }
        if (!unlock) {
            const j = await readSetupJournal(deps.journalDir, d.runId).catch(() => 'corrupt');
            return { report: j && j !== 'corrupt' ? toJournalReport(j) : null, persisted: !!j, reason: 'resource-busy' };
        }
        return await new Run(d, deps).start();
    }
    catch (error) {
        deps.ctx.loginBroker?.revoke(d.runId);
        throw error;
    }
    finally {
        await unlock?.();
    }
}
function sameBinding(d, j) {
    const a = d.approval, b = j.binding;
    return d.runId === j.runId && d.recipeDigest === j.recipeDigest && d.configDigest === j.configDigest
        && d.accountId === b.accountId && d.recipe.hostId === b.hostId
        && (d.phase === 'cancel' || (d.hostEpoch === b.hostEpoch && d.grantEpoch === b.grantEpoch))
        && d.config.environmentRevision === b.environmentRevision && (!a || (j.approvalId === a.approvalId && a.runId === d.runId
        && a.recipeDigest === j.recipeDigest && a.previewDigest === j.previewDigest && a.configDigest === j.configDigest
        && a.hostId === b.hostId && a.accountId === b.accountId && a.hostEpoch === b.hostEpoch && a.grantEpoch === b.grantEpoch
        && a.environmentRevision === b.environmentRevision));
}
function loginFor(d, deps, j, stepId, resume) {
    const broker = deps.ctx.loginBroker, { recipe } = d, { local } = j;
    if (!broker || d.phase !== 'execute' || !d.approval || !sameBinding(d, j) || (stepId !== 'repository' && stepId !== 'dependencies'))
        return;
    const purpose = stepId === 'repository' ? 'git' : recipe.manager;
    const tool = j.resolved[purpose], source = stepId === 'repository' ? local.remote : broker.indexUrl;
    if (!tool || !source || tool.sha256 !== local.tools[purpose]?.sha256)
        return;
    if (stepId === 'repository' && (environmentRepoKey(source) !== recipe.repoKey || deps.ctx.mapping.repositories[recipe.repoKey]?.remote !== source))
        return;
    const home = join(deps.journalDir, `${d.runId}.home`);
    const commandDigest = setupLoginCommand(stepId === 'repository'
        ? { git: tool, remote: source, target: local.targetPath, branch: recipe.branch, home }
        : { manager: recipe.manager, tool, work: local.targetPath, venv: local.venvPath, platform: recipe.platform, home });
    const expires = Math.min(d.approval.expiresAt, d.expiresAt);
    return { broker, scope: { ...j.binding, runId: j.runId, approvalId: j.approvalId, recipeDigest: j.recipeDigest, previewDigest: j.previewDigest,
            stepId, purpose, source, resume, toolDigest: tool.sha256, commandDigest },
        guard: { signal: deps.signal, live: async () => deps.ctx.executor === 'enabled' && await deps.authority()
                && !await isSetupRunSealed(deps.journalDir, d.runId) && (deps.now?.() ?? deps.ctx.now?.() ?? Date.now()) < expires } };
}
/** Called only by the local host on an owner gesture. No login is started by a delivery or a poll. */
export async function beginSetupLogin(d, deps, resume) {
    const j = await readSetupJournal(deps.journalDir, d.runId).catch(() => null);
    if (!j || j === 'corrupt' || j.state !== 'waiting-login' || resume <= (j.resumes ?? 0))
        return false;
    const step = j.steps.find(s => s.state === 'waiting-login');
    const login = step && loginFor(d, deps, j, step.stepId, resume);
    return login ? login.broker.begin(login.scope, login.guard) : false;
}
class Run {
    now;
    d;
    deps;
    j;
    constructor(d, deps) {
        this.d = d;
        this.deps = deps;
        this.now = () => Math.max(1, Math.floor(deps.now?.() ?? deps.ctx.now?.() ?? Date.now()));
    }
    get local() { return this.j.local; }
    /** Run-private HOME for tools: no owner credentials, caches or config. Removed when the run finishes. */
    get home() { return join(this.deps.journalDir, `${this.d.runId}.home`); }
    plan(id) { return this.d.recipe.steps.find(s => s.stepId === id); }
    step(id) { return this.j.steps.find(s => s.stepId === id); }
    get runtime() { return this.plan('runtime').applicable; }
    refused(state, reason) {
        const first = state === 'failed' ? 'failed' : state === 'cancelled' ? 'cancelled' : 'pending';
        return { report: syntheticSetupReport(state, reason, this.now(), first, state === 'cancelled' ? 'cancelled' : 'pending'), persisted: false, reason };
    }
    async save() { this.j.updatedAt = this.now(); await commitSetupJournal(this.deps.journalDir, this.j); }
    report() { return toJournalReport(this.j); }
    unchanged() { return { report: this.report(), persisted: true, ...(this.j.reason ? { reason: this.j.reason } : {}) }; }
    async start() {
        const existing = await readSetupJournal(this.deps.journalDir, this.d.runId);
        if (!existing && (this.d.journalRequired || (this.d.phase === 'cancel' && this.d.approval))) {
            // A prior delivery might have started. Absence of its local history is never a cancellation receipt.
            return { report: syntheticSetupReport('needs-verification', 'outcome-unknown', this.now(), 'needs-verification'),
                persisted: false, reason: 'outcome-unknown' };
        }
        if (existing === 'corrupt') {
            return { report: syntheticSetupReport('needs-verification', 'outcome-unknown', this.now(), 'needs-verification'), persisted: true, reason: 'outcome-unknown' };
        }
        if (existing && !sameBinding(this.d, existing)) {
            return { report: null, persisted: true, reason: 'authority-changed' };
        }
        if (this.d.phase === 'cancel')
            return this.cancel(existing);
        if (existing) {
            this.j = existing;
            if (FINISHED.includes(existing.state))
                return this.unchanged();
            // Waiting for the owner: only an explicit, newer owner resume retries. Paused runs resume on their own.
            if (existing.state === 'waiting-login' || existing.state === 'waiting-manual') {
                const resume = this.d.resume ?? 0;
                if (!(resume > (existing.resumes ?? 0)))
                    return this.unchanged();
                this.j.resumes = resume;
            }
        }
        else {
            const admitted = await this.admit();
            if (admitted)
                return admitted;
        }
        const claim = await this.claim();
        if (claim.state !== 'acquired') {
            const reason = claim.state === 'busy' ? 'resource-busy' : 'occupancy-unknown';
            if (!existing)
                return this.refused('failed', reason);
            this.j.state = 'paused';
            this.j.reason = reason;
            await this.save();
            return { report: this.report(), persisted: true, reason };
        }
        try {
            if (!existing)
                await this.save();
            return await this.drive(!!existing);
        }
        finally {
            await claim.release().catch(() => { });
        }
    }
    /** First start: nothing is written unless the approved preview still holds. */
    async admit() {
        const { d, deps } = this, a = d.approval;
        if (!await deps.authority())
            return this.refused('revoked', 'authority-changed');
        if (this.now() >= a.expiresAt)
            return this.refused('paused', 'approval-expired');
        if (deps.ctx.executor !== 'enabled')
            return this.refused('failed', 'environment-mismatch');
        let observed;
        try {
            observed = await deps.preview(d, deps.ctx);
        }
        catch {
            return this.refused('failed', 'not-observed');
        }
        const { preview, local } = observed;
        if (preview.runId !== d.runId || preview.recipeDigest !== d.recipeDigest || !preview.risks.every(code => Object.hasOwn(SETUP_RISKS, code))) {
            return this.refused('failed', 'preview-changed');
        }
        // A blocked re-preview names its cause (busy, unknown occupancy, non-empty target) rather than "changed".
        if (setupPreviewBlocked(preview) || preview.executor !== 'enabled') {
            const reason = preview.risks.includes('resource-busy') ? 'resource-busy' : preview.risks.includes('occupancy-unknown') ? 'occupancy-unknown'
                : preview.steps.find(s => s.status === 'blocked')?.reason ?? 'environment-mismatch';
            return this.refused('failed', reason);
        }
        if (setupPreviewDigest(preview) !== a.previewDigest || local?.previewDigest !== a.previewDigest)
            return this.refused('failed', 'preview-changed');
        // Defence in depth: every risk that needs an explicit acknowledgement must be acknowledged by this approval.
        if (!preview.risks.every(code => !SETUP_RISKS[code].ack || a.acknowledgements.includes(code)))
            return this.refused('failed', 'preview-changed');
        if (!isSetupLocalFacts(local))
            return this.refused('failed', 'mapping-missing');
        const rel = d.recipe.target.relativePath.split('/');
        if (local.targetPath !== join(local.rootPath, ...rel) || local.venvPath !== join(local.targetPath, SETUP_VENV_DIR)
            || local.toolsPath !== join(local.rootPath, ...SETUP_TOOLS_DIR.split('/')))
            return this.refused('failed', 'path-denied');
        if (local.targetState === 'non-empty')
            return this.refused('failed', 'target-not-empty');
        if (local.targetState === 'indirect')
            return this.refused('failed', 'target-indirect');
        if (this.runtime && await exists(local.venvPath))
            return this.refused('failed', 'existing-environment');
        const at = this.now();
        this.j = {
            version: 1, runId: d.runId, approvalId: a.approvalId, recipeDigest: d.recipeDigest, previewDigest: a.previewDigest, configDigest: d.configDigest,
            binding: { accountId: a.accountId, hostId: a.hostId, hostEpoch: a.hostEpoch, grantEpoch: a.grantEpoch, environmentRevision: a.environmentRevision },
            verification: structuredClone({ config: d.config, request: d.request, approval: a }),
            journalSeq: 0, state: 'running', updatedAt: at, resumes: d.resume ?? 0, local: structuredClone(local), resolved: {},
            steps: d.recipe.steps.map(s => ({
                stepId: s.stepId, state: s.applicable ? 'pending' : 'skipped', attempt: 0, updatedAt: at, resources: [],
                ...(s.applicable ? {} : { phase: 'applied', reason: s.notApplicable ?? 'not-required' }),
            })),
        };
        return null;
    }
    async claim() {
        const root = Object.hasOwn(this.deps.ctx.mapping.roots, this.d.recipe.target.rootRef) ? this.deps.ctx.mapping.roots[this.d.recipe.target.rootRef] : undefined;
        if (!root || root.path !== this.local.rootPath || (this.local.rootIdentity && this.local.rootIdentity !== root.identity)
            || await environmentRootIdentity(root.path).catch(() => '') !== root.identity)
            return { state: 'unknown' };
        // Same keys and modes the preview peeked at, in one fixed order.
        const resources = setupOccupancyResources(this.d.recipe, root.identity, root.path);
        try {
            return await this.deps.ctx.occupancy.acquire({ runId: this.d.runId, resources, owner: this.d.accountId });
        }
        catch {
            return { state: 'unknown' };
        }
    }
    async drive(resumed) {
        if (resumed) {
            const stuck = await this.settlePending();
            if (this.j.state === 'rolling-back')
                return this.rollback(this.j.rollbackTo ?? 'rolled-back', stuck ? 'outcome-unknown' : undefined);
            if (stuck)
                return this.halt('needs-verification', 'outcome-unknown');
            const drift = await this.drift();
            if (drift)
                return drift;
        }
        for (const step of this.j.steps) {
            if (step.state === 'done' || step.state === 'skipped')
                continue;
            if (step.phase === 'intent') {
                const found = await this.reconcile(step).catch(() => 'unknown');
                if (found === 'unknown') {
                    Object.assign(step, { state: 'needs-verification', reason: 'outcome-unknown', updatedAt: this.now() });
                    return this.halt('needs-verification', 'outcome-unknown');
                }
                if (found === 'done') {
                    Object.assign(step, { state: 'done', phase: 'applied', updatedAt: this.now() });
                    await this.save();
                    continue;
                }
            }
            const gate = await this.boundary();
            if (gate !== 'continue')
                return this.stopAt(gate);
            let login;
            if (step.loginRequired || step.state === 'waiting-login') {
                login = loginFor(this.d, this.deps, this.j, step.stepId, this.d.resume ?? 0);
                if (!login || this.d.resume !== this.j.resumes || !login.broker.ready(login.scope) || step.phase === 'intent') {
                    Object.assign(step, { phase: 'applied', state: 'waiting-login', reason: 'login-required', loginRequired: true, updatedAt: this.now() });
                    return this.halt('waiting-login', 'login-required');
                }
            }
            Object.assign(step, { phase: 'intent', state: 'running', attempt: step.attempt + 1, updatedAt: this.now() });
            delete step.reason;
            this.j.state = 'running';
            delete this.j.reason;
            await this.save();
            await this.deps.hooks?.afterIntent?.(step.stepId);
            let result;
            try {
                result = await this.act(step, login);
            }
            catch (e) {
                if (e instanceof HookCrash)
                    throw e.cause;
                result = { state: 'failed', reason: e instanceof SetupStepError ? e.reason : 'step-failed' };
            }
            finally {
                login?.broker.revoke(this.d.runId);
            }
            if (result.state === 'waiting-login') {
                step.loginRequired = true;
                await this.save();
            }
            else
                delete step.loginRequired;
            // Only a successful action re-baselines what it wrote. After a failure the creation-time baseline stays,
            // so anything unexpected (partial output, someone else's file) is kept by rollback, never deleted.
            if (result.state === 'done' || (result.state === 'waiting-login' && step.stepId === 'dependencies'))
                await this.snapshot(step);
            await this.deps.hooks?.afterAction?.(step.stepId);
            Object.assign(step, { state: result.state, phase: 'applied', updatedAt: this.now() });
            for (const k of ['reason', 'version', 'workspaceId'])
                if (result[k])
                    step[k] = result[k];
            await this.save();
            await this.deps.hooks?.afterApplied?.(step.stepId);
            if (result.state === 'failed')
                return this.rollback('rolled-back');
            if (result.state !== 'done' && result.state !== 'skipped')
                return this.halt(result.state, result.reason);
        }
        return this.halt('succeeded');
    }
    async boundary() {
        const live = async () => this.deps.signal?.aborted ? 'cancel' : !await this.deps.authority() ? 'revoked'
            : this.now() >= this.d.approval.expiresAt ? 'expired' : null;
        const before = await live();
        if (before)
            return before;
        let answer;
        try {
            answer = await this.deps.checkpoint(this.report());
        }
        catch {
            answer = 'offline';
        }
        if (answer !== 'continue')
            return answer === 'cancel' || answer === 'stop' ? answer : 'offline';
        return await live() ?? 'continue';
    }
    /**
     * offline: pause quietly. Gateway `stop`: pause (approval-expired or authority-changed) and report it.
     * Only a local authority loss is terminal `revoked`. Reports after a stop are best effort.
     */
    stopAt(gate) {
        if (gate === 'cancel')
            return this.rollback('cancelled');
        if (gate === 'offline')
            return this.halt('paused', 'offline', false);
        if (gate === 'revoked')
            return this.halt('revoked', 'authority-changed');
        const expired = gate === 'expired' || this.now() >= this.d.approval.expiresAt;
        return this.halt('paused', expired ? 'approval-expired' : 'authority-changed');
    }
    async halt(state, reason, report = true) {
        if (reason !== 'offline')
            this.deps.ctx.loginBroker?.revoke(this.d.runId);
        this.j.state = state;
        if (reason)
            this.j.reason = reason;
        else
            delete this.j.reason;
        await this.save();
        // A tool or another writer may have left data here. Only remove an empty private HOME.
        if (FINISHED.includes(state))
            await rmdir(this.home).catch(() => { });
        if (report)
            await this.deps.checkpoint(this.report()).catch(() => undefined);
        return { report: this.report(), persisted: true, ...(reason ? { reason } : {}) };
    }
    /** Resume: same volume, and nothing this run created was changed by someone else. */
    async drift() {
        const pinned = this.deps.ctx.mapping.roots[this.d.recipe.target.rootRef];
        if (!pinned || pinned.path !== this.local.rootPath || await environmentRootIdentity(this.local.rootPath).catch(() => '') !== pinned.identity) {
            return this.halt('needs-verification', 'volume-changed');
        }
        for (const step of this.j.steps) {
            if (step.phase !== 'applied')
                continue;
            for (const r of step.resources) {
                if (r.state !== 'present')
                    continue;
                const v = await this.check(r).catch(() => 'changed');
                if (v === 'unbounded') {
                    Object.assign(step, { state: 'needs-verification', reason: 'outcome-unknown', updatedAt: this.now() });
                    return this.halt('needs-verification', 'outcome-unknown');
                }
                if (v === 'changed' || v === 'missing') {
                    Object.assign(step, { state: 'needs-verification', reason: 'external-change', updatedAt: this.now() });
                    return this.halt('needs-verification', 'external-change');
                }
            }
        }
        return null;
    }
    resources() { return this.j.steps.flatMap(s => s.resources); }
    recorded(path) { return this.resources().find(r => r.path === path && r.state === 'present'); }
    nested(r) { return this.resources().filter(o => o !== r && o.state === 'present' && within(r.path, o.path)).map(o => o.path); }
    /** Records a directory with its identity and current (normally empty) tree as this run's baseline. */
    async own(step, path, kind) {
        if (this.recorded(path))
            return;
        const r = { path, kind, ...await setupIdentity(path), tree: '', state: 'present' };
        r.tree = await setupTreeDigest(path, this.nested(r)).catch(() => 'unbounded');
        step.resources.push(r);
    }
    async snapshot(step) {
        const touched = step.stepId === 'dependencies' ? [...step.resources, ...this.step('runtime').resources] : step.resources;
        for (const r of touched)
            if (r.state === 'present')
                r.tree = await setupTreeDigest(r.path, this.nested(r)).catch(() => 'unbounded');
    }
    async identityOk(r) {
        if (await chain(this.local.rootPath, r.path).catch(() => 'indirect') !== 'ok')
            return false;
        const id = await setupIdentity(r.path).catch(() => null);
        return !!id && id.dev === r.dev && id.ino === r.ino && id.birthtimeNs === r.birthtimeNs;
    }
    async check(r) {
        const { rootPath, targetPath } = this.local;
        if (!within(rootPath, r.path) || (r.kind === 'contents' && r.path !== targetPath))
            return 'changed';
        const c = await chain(rootPath, r.path);
        if (c !== 'ok')
            return c === 'missing' ? 'missing' : 'changed';
        if (!await this.identityOk(r))
            return 'changed';
        const tree = await setupTreeDigest(r.path, this.nested(r));
        if (tree === 'unbounded' || r.tree === 'unbounded')
            return 'unbounded';
        return tree === r.tree ? 'same' : 'changed';
    }
    /**
     * Exclusive, non-recursive creation. The path is journaled as pending first, so a crash between mkdir and
     * the record is adopted on recovery; an existing directory is never claimed.
     */
    async createOwned(step, path, taken) {
        const mine = this.recorded(path);
        if (mine) {
            if (await this.check(mine) !== 'same')
                fail('external-change');
            return;
        }
        step.pending = [...(step.pending ?? []), path];
        await this.save();
        try {
            await mkdir(path, { mode: 0o755 });
        }
        catch (e) {
            step.pending = step.pending.filter(p => p !== path);
            await this.save();
            fail(e.code === 'EEXIST' ? taken : 'path-denied');
        }
        try {
            await this.deps.hooks?.afterCreate?.(path);
        }
        catch (e) {
            throw new HookCrash(e);
        }
        await this.own(step, path, 'dir');
        step.pending = step.pending.filter(p => p !== path);
        if (!step.pending.length)
            delete step.pending;
        await this.save();
    }
    /** Recovery: a pending directory that exists, is reached without links and is still empty was made by this run. */
    async settlePending() {
        let changed = false;
        for (const step of this.j.steps) {
            if (!step.pending?.length)
                continue;
            for (const path of step.pending) {
                const c = within(this.local.rootPath, path) ? await chain(this.local.rootPath, path).catch(() => 'indirect') : 'indirect';
                if (c === 'missing')
                    continue;
                const info = c === 'ok' ? await lstat(path).catch(() => null) : null;
                if (!info?.isDirectory() || (await readdir(path)).length) {
                    Object.assign(step, { state: 'needs-verification', reason: 'outcome-unknown', updatedAt: this.now() });
                    await this.save();
                    return step;
                }
                await this.own(step, path, 'dir');
            }
            delete step.pending;
            changed = true;
        }
        if (changed)
            await this.save();
        return null;
    }
    /** Creates missing directories below root, each recorded as created by this run. */
    async ensureDirs(step, dir) {
        const root = this.local.rootPath, device = (await lstat(root, { bigint: true })).dev;
        let cursor = root;
        for (const segment of relative(root, dir).split(sep).filter(Boolean)) {
            cursor = join(cursor, segment);
            let info;
            try {
                info = await lstat(cursor, { bigint: true });
            }
            catch (e) {
                if (e.code !== 'ENOENT')
                    throw e;
            }
            if (!info)
                await this.createOwned(step, cursor, 'external-change');
            else if (info.isSymbolicLink() || !info.isDirectory() || info.dev !== device)
                fail('target-indirect');
        }
    }
    pin(name) { return Object.hasOwn(this.j.resolved, name) ? this.j.resolved[name] : fail('tool-missing'); }
    async ownHome() {
        await mkdir(this.home, { mode: 0o700 }).catch(e => { if (e.code !== 'EEXIST')
            throw e; });
        const info = await lstat(this.home);
        if (!info.isDirectory() || info.isSymbolicLink())
            fail('path-denied');
        return this.home;
    }
    async installed(dir, t) {
        const names = await readdir(dir).catch(() => []);
        if (names.length !== 1 || names[0] !== basename(t.path))
            return false;
        return verifySetupPin({ path: join(dir, names[0]), sha256: t.sha256 }).then(() => true, () => false);
    }
    async venvShape(platform) {
        const names = await readdir(this.local.venvPath).catch(() => null);
        return !!names && names.every(n => VENV_ENTRIES.has(n)) && await entryPresent(interpreterIn(this.local.venvPath, platform))
            && await entryPresent(join(this.local.venvPath, 'pyvenv.cfg'));
    }
    /** The lockfile the plan names is the minimum evidence that a clone is the repository we meant. */
    async repositoryComplete() {
        const deps = this.d.recipe.steps.find(s => s.stepId === 'dependencies');
        if (!deps?.applicable)
            return true;
        const lock = deps.sources.find(s => s.kind === 'lockfile')?.name;
        return !lock || await exists(join(this.local.targetPath, lock));
    }
    async act(step, login) {
        const { d, deps, local } = this, { recipe } = d;
        // Re-verify the pinned root identity at every step, not only at precheck: a volume replaced or
        // re-mounted between steps must not let the rest of the run write somewhere else.
        const pinnedRoot = deps.ctx.mapping.roots[recipe.target.rootRef];
        if (!pinnedRoot || pinnedRoot.path !== local.rootPath)
            fail('mapping-missing');
        if (await environmentRootIdentity(local.rootPath).catch(() => '') !== pinnedRoot.identity)
            fail('volume-changed');
        if (step.stepId !== 'precheck') {
            // The target, its environment and the tool directory must still be reached without links at every step.
            for (const path of [local.targetPath, local.venvPath, local.toolsPath])
                if (await chain(local.rootPath, path) === 'indirect')
                    fail('target-indirect');
        }
        switch (step.stepId) {
            case 'precheck': {
                const pinned = deps.ctx.mapping.roots[recipe.target.rootRef];
                if (!pinned || pinned.path !== local.rootPath)
                    fail('mapping-missing');
                if (await environmentRootIdentity(local.rootPath).catch(() => '') !== pinned.identity)
                    fail('volume-changed');
                if ((deps.ctx.platform ?? process.platform) !== recipe.platform)
                    fail('platform-mismatch');
                if (await targetState(local, recipe.repoKey) !== local.targetState)
                    fail('source-changed');
                if (this.runtime && await exists(local.venvPath))
                    fail('existing-environment');
                return { state: 'done' };
            }
            case 'tools': {
                for (const name of recipe.tools) {
                    const t = Object.hasOwn(local.tools, name) ? local.tools[name] : undefined;
                    if (!t)
                        fail('tool-missing');
                    const source = { path: t.path, sha256: t.sha256 };
                    if (t.source === 'host') {
                        await verifySetupPin(source);
                        this.j.resolved[name] = source;
                        continue;
                    }
                    const leaf = `${name}-${t.version}`;
                    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(leaf) || leaf.includes('..'))
                        fail('path-denied');
                    await this.ensureDirs(step, local.toolsPath);
                    const dir = join(local.toolsPath, leaf), mine = this.recorded(dir);
                    if (mine && await this.identityOk(mine) && await this.installed(dir, source)) {
                        this.j.resolved[name] = { path: join(dir, basename(source.path)), sha256: source.sha256 };
                        continue;
                    }
                    await this.createOwned(step, dir, 'target-present');
                    this.j.resolved[name] = { path: await deps.toolbox.installTool({ source, directory: dir }), sha256: t.sha256 };
                }
                return { state: 'done' };
            }
            case 'repository': {
                if (local.targetState === 'existing-repo')
                    return { state: 'skipped', reason: 'target-present' };
                if (!local.remote)
                    fail('mapping-missing');
                const mine = this.recorded(local.targetPath);
                if (mine) {
                    if (await this.check(mine) !== 'same')
                        return { state: 'needs-verification', reason: 'external-change' };
                }
                else if (local.targetState === 'absent') {
                    if (await targetState(local, recipe.repoKey) !== 'absent')
                        return { state: 'needs-verification', reason: 'external-change' };
                    await this.ensureDirs(step, dirname(local.targetPath));
                    await this.createOwned(step, local.targetPath, 'external-change');
                }
                else {
                    // A pre-existing empty directory: the very one the preview saw, still empty. Its contents become ours.
                    const id = await setupIdentity(local.targetPath).catch(() => null), seen = local.targetIdentity;
                    if (await targetState(local, recipe.repoKey) !== 'empty' || !id
                        || (seen && (seen.dev !== id.dev || seen.ino !== id.ino || seen.birthtimeNs !== id.birthtimeNs)))
                        return { state: 'needs-verification', reason: 'external-change' };
                    await this.own(step, local.targetPath, 'contents');
                    await this.save();
                }
                const outcome = await deps.toolbox.clone({ login, git: this.pin('git'), remote: local.remote, target: local.targetPath, home: await this.ownHome(),
                    ...(recipe.branch ? { branch: recipe.branch } : {}) });
                if (outcome === 'login-required')
                    return { state: 'waiting-login', reason: 'login-required' };
                if (!await cloned(local.targetPath, recipe.repoKey))
                    fail('repo-mismatch');
                if (!await this.repositoryComplete())
                    fail('repo-mismatch');
                return { state: 'done' };
            }
            case 'runtime': {
                if (!local.interpreter)
                    fail('interpreter-missing');
                if (!this.recorded(local.venvPath) && await exists(local.venvPath))
                    fail('existing-environment');
                await this.createOwned(step, local.venvPath, 'existing-environment');
                const outcome = await deps.toolbox.createEnvironment({ manager: recipe.manager, tool: this.pin(recipe.manager), home: await this.ownHome(),
                    interpreter: { path: local.interpreter.path, sha256: local.interpreter.sha256 }, venv: local.venvPath, work: local.targetPath });
                if (outcome === 'login-required')
                    return { state: 'waiting-login', reason: 'login-required' };
                // Anything beyond a virtual environment's own layout was not written by the tool: leave it for review.
                if (!await this.venvShape(recipe.platform))
                    fail('external-change');
                return { state: 'done', version: local.interpreter.version };
            }
            case 'dependencies': {
                const runtime = this.step('runtime');
                const venv = runtime.resources.find(r => r.path === local.venvPath && r.state === 'present');
                // Only the environment this run created; never someone else's.
                if (runtime.state !== 'done' || !venv)
                    fail('environment-mismatch');
                const v = await this.check(venv);
                if (v !== 'same' && v !== 'unbounded')
                    return { state: 'needs-verification', reason: 'external-change' };
                const outcome = await deps.toolbox.syncDependencies({ login, manager: recipe.manager, tool: this.pin(recipe.manager), venv: local.venvPath, work: local.targetPath,
                    platform: recipe.platform, home: await this.ownHome() });
                return outcome === 'login-required' ? { state: 'waiting-login', reason: 'login-required' } : { state: 'done' };
            }
            case 'workspace': {
                const id = d.config.instance.workspaceId;
                let current;
                try {
                    current = deps.ctx.workspaces.pathFor(id);
                }
                catch {
                    current = undefined;
                }
                if (current === local.targetPath)
                    return step.attempt > 1 ? { state: 'done', workspaceId: id } : { state: 'skipped', reason: 'target-present' };
                if (current !== undefined)
                    return { state: 'waiting-manual', reason: 'environment-mismatch' };
                if (!deps.ctx.workspaces.register)
                    return { state: 'waiting-manual', reason: 'registration-unavailable' };
                return { state: 'done', workspaceId: await deps.ctx.workspaces.register(local.targetPath) };
            }
            case 'selfcheck': {
                if (!await cloned(local.targetPath, recipe.repoKey))
                    fail('repo-mismatch');
                if (this.runtime && !await entryPresent(interpreterIn(local.venvPath, recipe.platform)))
                    fail('interpreter-missing');
                return { state: 'done' };
            }
        }
    }
    /** An `intent` without `applied`: decide from recorded resources whether the action never ran, finished, or is unknown. */
    async reconcile(step) {
        const { d, local } = this, { recipe } = d;
        switch (step.stepId) {
            case 'precheck':
            case 'selfcheck': return 'redo';
            case 'tools': {
                // Recorded tool directories are reused or completed by the redo; an unrecorded one is someone else's.
                for (const name of recipe.tools) {
                    const t = local.tools[name];
                    if (t?.source !== 'staged')
                        continue;
                    const dir = join(local.toolsPath, `${name}-${t.version}`);
                    if (!this.recorded(dir) && await exists(dir))
                        return 'unknown';
                }
                return 'redo';
            }
            case 'repository': {
                if (local.targetState === 'existing-repo')
                    return 'redo';
                const mine = this.recorded(local.targetPath);
                if (!mine)
                    return await targetState(local, recipe.repoKey) === local.targetState ? 'redo' : 'unknown';
                if (await this.check(mine) === 'same')
                    return 'redo';
                if (!await this.identityOk(mine) || !await cloned(local.targetPath, recipe.repoKey))
                    return 'unknown';
                if (!await this.repositoryComplete())
                    return 'unknown';
                await this.snapshot(step);
                return 'done';
            }
            case 'runtime': {
                const mine = this.recorded(local.venvPath);
                if (!mine)
                    return await exists(local.venvPath) ? 'unknown' : 'redo';
                if (await this.check(mine) === 'same')
                    return 'redo';
                if (!await this.identityOk(mine) || !await this.venvShape(recipe.platform))
                    return 'unknown';
                await this.snapshot(step);
                if (local.interpreter)
                    step.version = local.interpreter.version;
                return 'done';
            }
            case 'dependencies': {
                const venv = this.step('runtime').resources.find(r => r.path === local.venvPath && r.state === 'present');
                // Unchanged since the environment was created: the sync never touched it.
                return venv && await this.check(venv) === 'same' ? 'redo' : 'unknown';
            }
            case 'workspace': {
                const id = d.config.instance.workspaceId;
                if (this.deps.ctx.workspaces.pathFor(id) === local.targetPath) {
                    step.workspaceId = id;
                    return 'done';
                }
                return this.deps.ctx.workspaces.register ? 'unknown' : 'redo';
            }
        }
    }
    /** Never recursively unlink a live path. Keep moved entries under the private journal even after success:
     * a writer with an open descriptor can still modify them. A leftover slot before journal commit is ambiguous. */
    async quarantine(r, slot) {
        const root = this.deps.ctx.mapping.roots[this.d.recipe.target.rootRef];
        if (!root || root.path !== this.local.rootPath || (this.local.rootIdentity && root.identity !== this.local.rootIdentity)
            || await environmentRootIdentity(root.path).catch(() => '') !== root.identity
            || this.nested(r).length || within(r.path, slot))
            return false;
        const contents = r.kind === 'contents';
        const names = contents ? await readdir(r.path) : [];
        if (!await this.identityOk(r))
            return false;
        const before = await setupTreeDigest(r.path, [], r.kind);
        if (before === 'unbounded' || (contents ? await this.check(r) !== 'same' : before !== r.tree))
            return false;
        // Exclusive mkdir, no copy/delete fallback on EXDEV. Never overwrite a previous recovery slot.
        await mkdir(slot, { mode: 0o700 });
        if (!await this.identityOk(r))
            return false;
        if (contents) {
            for (const name of names) {
                if (!await this.identityOk(r))
                    return false;
                await rename(join(r.path, name), join(slot, name));
            }
            return await this.identityOk(r) && !(await readdir(r.path)).length && await setupTreeDigest(slot, [], 'contents') === before;
        }
        const saved = join(slot, 'tree');
        await rename(r.path, saved);
        const id = await setupIdentity(saved);
        return id.dev === r.dev && id.ino === r.ino && id.birthtimeNs === r.birthtimeNs
            && await setupTreeDigest(saved) === before && !await exists(r.path);
    }
    /** Reverse order, provable resources only. Anything kept means the volume is not back: needs-verification. */
    async rollback(to, unresolved) {
        this.j.state = 'rolling-back';
        this.j.rollbackTo = to;
        await this.save();
        let residue = unresolved;
        for (const step of [...this.j.steps].reverse()) {
            if (!step.resources.length)
                continue;
            let kept;
            for (const r of [...step.resources].reverse()) {
                if (r.state === 'kept')
                    kept ??= 'external-change';
                if (r.state !== 'present')
                    continue;
                const slot = join(this.deps.journalDir, `${this.d.runId}.rollback-${step.stepId}-${step.resources.indexOf(r)}`);
                if (await exists(slot)) {
                    r.state = 'kept';
                    kept ??= 'outcome-unknown';
                    continue;
                }
                const blocked = this.resources().some(o => o !== r && o.state === 'kept' && within(r.path, o.path));
                const v = blocked ? 'changed' : await this.check(r).catch(() => 'changed');
                if (v === 'missing') {
                    r.state = 'removed';
                    continue;
                }
                if (v !== 'same') {
                    r.state = 'kept';
                    kept ??= v === 'unbounded' ? 'outcome-unknown' : 'external-change';
                    continue;
                }
                try {
                    await this.deps.hooks?.afterRollbackCheck?.(r.path);
                    if (await this.quarantine(r, slot))
                        r.state = 'removed';
                    else {
                        r.state = 'kept';
                        kept ??= 'external-change';
                    }
                }
                catch {
                    r.state = 'kept';
                    kept ??= 'outcome-unknown';
                }
            }
            if (step.state !== 'failed' && step.state !== 'needs-verification')
                step.state = kept ? 'rollback-skipped' : 'rolled-back';
            if (kept) {
                step.reason = kept;
                residue ??= kept;
            }
            step.updatedAt = this.now();
            await this.save();
        }
        if (to === 'cancelled') {
            for (const s of this.j.steps)
                if (['pending', 'running', 'waiting-login', 'waiting-manual'].includes(s.state))
                    Object.assign(s, { state: 'cancelled', updatedAt: this.now() });
        }
        if (residue)
            return this.halt('needs-verification', residue);
        if (to === 'cancelled')
            return this.halt('cancelled', 'cancelled');
        return this.halt(this.resources().length ? 'rolled-back' : 'failed', 'step-failed');
    }
    /** Cancel delivery: no new step. Settle interrupted steps, then roll back what this run provably owns; no approval expiry check. */
    async cancel(existing) {
        if (!existing) {
            const report = syntheticSetupReport('cancelled', 'cancelled', this.now(), 'cancelled', 'cancelled');
            await this.deps.checkpoint(report).catch(() => undefined);
            return { report, persisted: false, reason: 'cancelled' };
        }
        this.j = existing;
        if (UNCANCELLABLE.includes(existing.state))
            return this.unchanged();
        if (!await this.deps.authority())
            return { report: this.report(), persisted: true, reason: 'authority-changed' };
        const claim = await this.claim();
        if (claim.state !== 'acquired')
            return { report: this.report(), persisted: true, reason: claim.state === 'busy' ? 'resource-busy' : 'occupancy-unknown' };
        try {
            let unresolved = await this.settlePending() ? 'outcome-unknown' : undefined;
            for (const step of this.j.steps) {
                if (step.phase !== 'intent' || step.state === 'needs-verification')
                    continue;
                const found = await this.reconcile(step).catch(() => 'unknown');
                if (found === 'done')
                    Object.assign(step, { state: 'done', phase: 'applied', updatedAt: this.now() });
                if (found === 'unknown') {
                    Object.assign(step, { state: 'needs-verification', reason: 'outcome-unknown', updatedAt: this.now() });
                    unresolved = 'outcome-unknown';
                }
            }
            return await this.rollback('cancelled', unresolved);
        }
        finally {
            await claim.release().catch(() => { });
        }
    }
}
