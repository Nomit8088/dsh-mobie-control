import { randomBytes } from "node:crypto";
import { BridgeError, WORKSPACE_MANAGEMENT_METHODS, isWorkspaceDisplayName, parseWorkspaceManagementArgs, parseWorkspaceManagementValue, platformCanonicalJson, } from "@dsh-mobile/protocol";
import { sha256Hex } from "./platform-http.js";
import { withTimeout } from "./sessions-budget.js";
import { reorderContainer } from "./sessions-organization.js";
import { WorkspaceOperations } from "./workspace-operations.js";
const digest = (value) => sha256Hex(JSON.stringify(value));
const conflict = () => new BridgeError("revision/conflict");
const unknown = () => new BridgeError("operation/unknown");
const commandKey = (op, sessionId) => digest([op.key, op.digest, sessionId]);
const responseKey = (scope, target) => digest([scope.owner, target.operationId]);
const writes = new Map([
    ["workspace/reorder", "reorder"], ["workspace/rename/checked", "rename"],
    ["workspace/remove/checked", "remove"], ["workspace/archive/commit", "archive"],
]);
const blocked = (member, includePinned) => member.reason ?? (member.pinned && !includePinned ? "pinned" : undefined);
function provider(host) {
    const controller = host.get("workspaceController");
    const checked = controller?.checkedManagementV1;
    return checked && Array.isArray(checked.actions) && typeof checked.inspect === "function"
        && typeof checked.commit === "function" && typeof checked.status === "function" ? checked : undefined;
}
// Cordis returns trace proxies. A provider swap invalidates an outstanding check even if its methods look identical.
function original(value) {
    return value && (Reflect.get(value, Symbol.for("cordis.original")) ?? value);
}
// A ticket must not keep a retired registry or provider alive or transfer consent to a replacement.
function serviceGuard(host, registry, checked) {
    const source = new WeakRef(original(registry));
    const writer = checked && new WeakRef(original(checked));
    return () => {
        const currentRegistry = source.deref();
        const currentWriter = writer?.deref();
        return !!currentRegistry && !!currentWriter && currentWriter === original(provider(host))
            && currentRegistry === original(host.get("workspaceRegistry"));
    };
}
export function workspaceMethods(host, negotiated) {
    const checked = provider(host);
    return WORKSPACE_MANAGEMENT_METHODS.filter(method => {
        if (negotiated && !negotiated.includes(method))
            return false;
        const action = writes.get(method);
        return !action || (!!checked?.actions.includes(action) && (!negotiated || (negotiated.includes("workspace/management/get")
            && (action === "archive" ? negotiated.includes("workspace/archive/preview") && negotiated.includes("workspace/archive/status")
                : negotiated.includes("workspace/operation/status")))));
    });
}
/** A complete, synchronous controller snapshot is required to assert safety. RC1 only exposes indexed members and
 * an optional activity waterfall. Positive evidence from those services is useful even on a read-only host. */
export class WorkspaceManagement {
    host;
    pending;
    dir;
    operations;
    previews = new Map();
    constructor(host, dir, pending) {
        this.host = host;
        this.pending = pending;
        this.dir = dir;
    }
    get ledger() { return this.operations ??= new WorkspaceOperations(this.dir); }
    close() { this.previews.clear(); this.operations?.close(); }
    view(scope, workspaceId, activity) {
        scope.authorize();
        const registry = this.host.get("workspaceRegistry");
        const target = registry.get(workspaceId);
        if (!target || target.id !== workspaceId)
            throw new BridgeError("workspace/not-found");
        const entries = registry.list();
        const workspaceIds = entries.map(entry => entry.id);
        if (new Set(workspaceIds).size !== workspaceIds.length || !workspaceIds.includes(workspaceId))
            throw conflict();
        const environment = registry.environments.get(target.defaultEnvironmentId);
        const identity = digest([scope.owner, workspaceId, target.createdAt, target.updatedAt, target.title,
            target.defaultEnvironmentId, environment?.updatedAt, environment?.resources]);
        const orderRevision = digest([scope.owner, workspaceIds]);
        const ids = target.sessionIds;
        if (!Array.isArray(ids) || new Set(ids).size !== ids.length || !Array.isArray(registry.archivedSessionIds))
            throw conflict();
        const other = new Set(entries.filter(entry => entry.id !== workspaceId).flatMap(entry => entry.sessionIds));
        const pinned = new Set(registry.pinnedSessionIds);
        const archived = new Set(registry.archivedSessionIds);
        const checked = provider(this.host);
        const facts = checked?.inspect(workspaceId);
        const byId = new Map(facts?.members.map(entry => [entry.sessionId, entry]));
        let complete = facts?.complete === true && facts.members.length === ids.length && byId.size === ids.length
            && environment?.id === target.defaultEnvironmentId && Array.isArray(registry.pinnedSessionIds);
        const pending = this.pending();
        const reasons = new Set();
        const members = [];
        for (const sessionId of ids) {
            if (!scope.canRead(sessionId)) {
                complete = false;
                reasons.add("access");
                continue;
            }
            const fact = byId.get(sessionId);
            let reason;
            if (!fact)
                complete = false;
            if (other.has(sessionId) || registry.resolveBySession(sessionId)?.id !== workspaceId) {
                reason = "access";
                complete = false;
            }
            else if (activity?.has(sessionId) || fact?.active === true)
                reason = "active";
            else if (pending.has(sessionId) || fact?.pending === true)
                reason = "pending";
            else if (fact && (fact.unknown !== false || fact.active !== false || fact.pending !== false
                || !isWorkspaceDisplayName(fact.revision) || !Array.isArray(registry.pinnedSessionIds)))
                reason = "unknown";
            else if (fact?.worktree === true || this.hasLiveWorktree(sessionId))
                reason = "worktree";
            else if (fact?.worktree !== false)
                reason = "unknown";
            if (reason)
                reasons.add(reason);
            members.push({ sessionId, archived: archived.has(sessionId), pinned: pinned.has(sessionId), reason, stamp: fact?.revision });
        }
        if (!complete)
            reasons.add("unknown");
        return { workspaceId, workspaceIds, title: target.title, identity, members, complete, blockedBy: [...reasons], orderRevision,
            revision: digest([identity, complete, members]), servicesCurrent: serviceGuard(this.host, registry, checked) };
    }
    hasLiveWorktree(id) {
        const sessions = this.host.get("sessions");
        const state = sessions?.get(id)?.readonlyView().getState("worktree")?.value;
        return !!(state?.created?.length || state?.entered?.length);
    }
    async inspect(scope, workspaceId) {
        const first = this.view(scope, workspaceId);
        if (first.complete || !this.host.waterfall)
            return first;
        const active = new Set();
        const deadline = performance.now() + 5_000;
        for (const { sessionId, reason } of first.members) {
            if (reason === "access")
                continue;
            const remaining = deadline - performance.now();
            if (remaining <= 0)
                break;
            scope.authorize();
            const activity = await withTimeout(this.host.waterfall("workspace/session-activity", { sessionId }, async () => []), remaining, "workspace/session-activity").catch(() => []);
            if (Array.isArray(activity) && activity.length)
                active.add(sessionId);
        }
        const current = this.view(scope, workspaceId, active);
        if (current.identity !== first.identity || current.complete)
            throw conflict();
        return current;
    }
    management(scope, view) {
        const { workspaceId, workspaceIds, title, revision, orderRevision, members, complete } = view;
        const pending = !!provider(this.host) && this.ledger.pending(workspaceId);
        const blockedBy = pending ? [...new Set([...view.blockedBy, "unknown"])] : view.blockedBy;
        const methods = workspaceMethods(this.host, scope.negotiated);
        return { workspaceId, title, workspaceIds, revision, orderRevision,
            actions: {
                reorder: !pending && methods.includes("workspace/reorder"),
                rename: !pending && methods.includes("workspace/rename/checked"),
                remove: complete && !blockedBy.length && methods.includes("workspace/remove/checked"),
                preview: methods.includes("workspace/archive/preview"),
                archive: complete && !pending && methods.includes("workspace/archive/commit"),
            },
            removeImpact: { complete, total: members.length, unarchived: members.filter(member => !member.archived).length, blockedBy } };
    }
    preview(scope, view, includePinned) {
        const { workspaceId, members, complete, revision } = view;
        const result = { workspaceId, revision, complete, includePinned, unarchived: 0, eligible: 0, skippedByReason: {} };
        for (const member of members) {
            if (member.archived)
                continue;
            result.unarchived++;
            const reason = blocked(member, includePinned);
            if (reason)
                result.skippedByReason[reason] = (result.skippedByReason[reason] ?? 0) + 1;
            else
                result.eligible++;
        }
        if (result.eligible && this.management(scope, view).actions.archive && view.servicesCurrent()) {
            const now = scope.now();
            for (const [key, preview] of this.previews)
                if (preview.expiresAt <= now)
                    this.previews.delete(key);
            if (this.previews.size >= 256)
                this.previews.delete(this.previews.keys().next().value);
            result.previewId = randomBytes(24).toString("base64url");
            result.expiresAt = now + 60_000;
            this.previews.set(result.previewId, { revision, includePinned, expiresAt: result.expiresAt, servicesCurrent: view.servicesCurrent });
        }
        return result;
    }
    async dispatch(scope, change, check) {
        const host = provider(this.host);
        if (!host?.actions.includes(change.action))
            return { requestId: change.requestId, state: "changed" };
        const servicesCurrent = serviceGuard(this.host, this.host.get("workspaceRegistry"), host);
        let admitted = false;
        let expired = false;
        try {
            const receipt = await host.commit(Object.freeze(change), () => {
                if (expired || !servicesCurrent() || !host.actions.includes(change.action))
                    throw conflict();
                expired = true;
                scope.authorize();
                check();
                admitted = true;
            });
            if (receipt.requestId === change.requestId && (admitted || receipt.state === "changed" || receipt.state === "failed"))
                return receipt;
        }
        catch (error) {
            if (!admitted && error instanceof BridgeError && error.code === "revision/conflict")
                return { requestId: change.requestId, state: "changed" };
        }
        finally {
            expired = true;
        }
        return undefined;
    }
    async lookup(scope, requestId) {
        scope.authorize();
        const controller = this.host.get("workspaceController");
        const source = controller?.checkedManagementV1;
        const receipt = await source?.status?.(requestId).catch(() => undefined);
        scope.authorize();
        const current = this.host.get("workspaceController");
        return receipt?.requestId === requestId && original(current?.checkedManagementV1) === original(source) ? receipt : undefined;
    }
    outcome(scope, op, target, receipt) {
        const { workspaceId, operationId } = target;
        const action = op.action;
        if (action === "archive")
            throw unknown();
        const base = { workspaceId, operationId, action };
        const uncertain = { ...base, state: "unknown" };
        let result;
        if (receipt?.state === "failed" || receipt?.state === "changed")
            result = { ...base, state: "failed" };
        else if (receipt?.state !== "committed")
            return uncertain;
        else if (action === "reorder") {
            const workspaceIds = receipt.workspaceIds;
            if (!workspaceIds || digest(workspaceIds) !== op.expected)
                return uncertain;
            result = { ...base, action, state: "completed", workspaceIds, orderRevision: digest([scope.owner, workspaceIds]) };
        }
        else if (action === "rename") {
            const view = this.view(scope, workspaceId);
            if (digest(view.title) !== op.expected)
                return uncertain;
            result = { ...base, action, state: "completed", revision: view.revision };
        }
        else {
            if (this.host.get("workspaceRegistry").get(workspaceId))
                return uncertain;
            result = { ...base, action, state: "completed", removed: true };
        }
        this.ledger.record(op.key, result);
        return result;
    }
    async status(scope, target, op) {
        if (op.action === "archive")
            throw unknown();
        if (op.outcome)
            return parseWorkspaceManagementValue("workspace/operation/status", JSON.parse(op.outcome), target);
        if (this.ledger.isRunning(op.key))
            return { workspaceId: target.workspaceId, operationId: target.operationId, action: op.action, state: "running" };
        return this.outcome(scope, op, target, await this.lookup(scope, commandKey(op)));
    }
    async change(scope, args, op) {
        const { workspaceId } = args;
        const initial = this.view(scope, workspaceId);
        const requestId = commandKey(op);
        let change;
        if ("orderRevision" in args) {
            const { beforeWorkspaceId } = args;
            if (beforeWorkspaceId !== undefined && !initial.workspaceIds.includes(beforeWorkspaceId))
                throw conflict();
            op.expected = digest(reorderContainer(initial.workspaceIds, workspaceId, beforeWorkspaceId));
            change = { action: "reorder", workspaceId, requestId, ...(beforeWorkspaceId ? { beforeWorkspaceId } : {}) };
        }
        else if ("title" in args) {
            op.expected = digest(args.title);
            change = { action: "rename", workspaceId, requestId, title: args.title };
        }
        else
            change = { action: "remove", workspaceId, requestId };
        const check = () => {
            const view = this.view(scope, workspaceId);
            if ("orderRevision" in args ? view.orderRevision !== args.orderRevision : view.revision !== args.revision)
                throw conflict();
            if (change.action === "remove" && (!view.complete || view.blockedBy.length))
                throw conflict();
        };
        check();
        this.ledger.begin(op);
        try {
            const receipt = await this.dispatch(scope, change, check);
            scope.authorize();
            const result = this.outcome(scope, op, args, receipt);
            if (result.state !== "completed")
                throw result.state === "failed" ? conflict() : unknown();
            return result;
        }
        catch (error) {
            if (error instanceof BridgeError && error.code === "revision/conflict" && this.ledger.lookup(op.key)?.outcome)
                throw error;
            throw unknown();
        }
        finally {
            this.ledger.finish(op.key);
        }
    }
    settleItem(key, sessionId, receipt) {
        if (receipt?.state === "committed") {
            const registry = this.host.get("workspaceRegistry");
            const archived = registry?.archivedSessionIds;
            const pinned = registry?.pinnedSessionIds;
            if (!Array.isArray(archived) || !Array.isArray(pinned) || !archived.includes(sessionId) || pinned.includes(sessionId))
                return;
            this.ledger.recordItem(key, { sessionId, result: "archived" }, "unknown");
        }
        if (receipt?.state === "failed")
            this.ledger.recordItem(key, { sessionId, result: "failed", reason: "failed" }, "unknown");
        if (receipt?.state === "changed")
            this.ledger.recordItem(key, { sessionId, result: "skipped", reason: "changed" }, "unknown");
    }
    async archive(scope, args, op) {
        const { workspaceId, previewId, includePinned, revision } = args;
        const preview = this.previews.get(previewId);
        if (!preview || !preview.servicesCurrent() || preview.revision !== revision || preview.includePinned !== includePinned)
            throw conflict();
        const plan = this.view(scope, workspaceId);
        if (!plan.complete || plan.revision !== revision || preview.expiresAt <= scope.now())
            throw conflict();
        const candidates = plan.members.filter(member => !member.archived);
        const items = candidates.map(member => {
            const reason = blocked(member, includePinned);
            return reason ? { sessionId: member.sessionId, result: "skipped", reason } : { sessionId: member.sessionId, result: "remaining" };
        });
        if (!items.some(item => item.result === "remaining"))
            throw conflict();
        this.ledger.begin(op, items);
        this.previews.delete(previewId);
        try {
            for (const [i, member] of candidates.entries()) {
                if (items[i].result !== "remaining")
                    continue;
                const { sessionId } = member;
                scope.authorize();
                if (!preview.servicesCurrent())
                    break;
                this.ledger.recordItem(op.key, { sessionId, result: "unknown", reason: "receipt_missing" }, "remaining");
                const receipt = await this.dispatch(scope, { action: "archive", workspaceId, sessionId, includePinned,
                    requestId: commandKey(op, sessionId) }, () => {
                    const current = this.view(scope, workspaceId);
                    const row = current.members.find(entry => entry.sessionId === sessionId);
                    if (current.identity !== plan.identity || !row || !current.complete || row.archived || row.stamp !== member.stamp
                        || row.pinned !== member.pinned || blocked(row, includePinned))
                        throw conflict();
                });
                this.settleItem(op.key, sessionId, receipt);
            }
        }
        finally {
            this.ledger.finish(op.key);
        }
    }
    async archiveStatus(scope, target, op, reconcile) {
        if (op.action !== "archive")
            throw unknown();
        // Totals cover the entire batch, so a permission change outside this page must also withhold the response.
        const uncertain = this.ledger.authorizedItems(op.key, scope.canRead);
        if (reconcile && !this.ledger.isRunning(op.key)) {
            for (const id of uncertain) {
                if (!scope.canRead(id))
                    throw new BridgeError("permission/denied");
                this.settleItem(op.key, id, await this.lookup(scope, commandKey(op, id)));
            }
            if (uncertain.length)
                this.ledger.authorizedItems(op.key, scope.canRead);
        }
        return this.ledger.page(op.key, target, scope.budget);
    }
    async request(method, raw, scope) {
        scope.authorize();
        if (!workspaceMethods(this.host, scope.negotiated).includes(method))
            throw new BridgeError("protocol/unsupported-capability");
        const args = parseWorkspaceManagementArgs(method, raw);
        let result;
        if (!("operationId" in args)) {
            const view = await this.inspect(scope, args.workspaceId);
            result = "includePinned" in args ? this.preview(scope, view, args.includePinned) : this.management(scope, view);
        }
        else {
            const key = responseKey(scope, args);
            const existing = this.ledger.lookup(key);
            const action = writes.get(method);
            const intent = sha256Hex(platformCanonicalJson([method, args]));
            if (existing && action && existing.digest !== intent)
                throw new BridgeError("operation/conflict");
            if (existing && existing.workspaceId !== args.workspaceId)
                throw unknown();
            if (!action) {
                if (!existing)
                    throw unknown();
                result = method === "workspace/archive/status" ? await this.archiveStatus(scope, args, existing, true)
                    : await this.status(scope, args, existing);
            }
            else if ("previewId" in args) {
                const op = existing ?? { key, workspaceId: args.workspaceId, action, digest: intent, expected: "", outcome: null };
                if (!existing)
                    await this.archive(scope, args, op);
                result = await this.archiveStatus(scope, args, op, false);
            }
            else if (existing) {
                const status = await this.status(scope, args, existing);
                if (status.state !== "completed")
                    throw status.state === "failed" ? conflict() : unknown();
                result = status;
            }
            else if ("orderRevision" in args || "revision" in args) {
                result = await this.change(scope, args, { key, workspaceId: args.workspaceId, action, digest: intent, expected: "", outcome: null });
            }
        }
        scope.authorize();
        if (Buffer.byteLength(JSON.stringify(result)) > scope.budget)
            throw new BridgeError("transport/frame-too-large");
        return parseWorkspaceManagementValue(method, result, args);
    }
}
