import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { BOT_CAP_COORD_VIEW, BOT_CAP_DSH_DISPATCH, BOT_CAP_WORK_ENTRY, BotError, checkBotWorkAccess, isBotWorkThread, isOwnedBotThreadId, parseBotContextV1, parseBotWorkContext, parseBotWorkLookupArgs, parseBotWorkReadArgs, parseBotWorkReadResult, parseBotWorkViewFrame } from "@dsh-mobile/protocol";
import { evaluateWork, natural } from "./work-evidence.js";
import { ReadQueue } from "./engine/read-queue.js";
import { matchingWork, redo } from "./work-focus.js";
const sourceKey = (sourceId, hostId, need) => JSON.stringify([sourceId, hostId, need]);
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const invalid = () => new BotError("protocol/args-invalid");
const denied = () => new BotError("permission/denied");
const unavailable = { outcome: "unavailable", coverage: "unknown" };
const choose = { outcome: "choose", coverage: "unknown", prompt: "请重新选择要核对的工作或版本。" };
const normalized = (s) => s.trim().normalize("NFKC").toLowerCase();
const id = (s) => typeof s === "string" && !!s.trim() && s.length <= 256;
function calendar(zone, now, period) {
    if (!period)
        return () => true;
    // Compare calendar dates at the event's instant. No assumption about the duration of a local day.
    const format = new Intl.DateTimeFormat("sv-SE", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" });
    const today = format.format(now);
    if ("day" in period) {
        const date = new Date(today);
        date.setUTCDate(date.getUTCDate() - 1);
        const day = period.day === "yesterday" ? date.toISOString().slice(0, 10) : period.day === "today" ? today : period.day;
        return (at) => format.format(at) === day;
    }
    return (at) => { const day = format.format(at); return day >= period.fromDay && day < period.untilDay; };
}
function collect(sources, grants, query, hostId, check, now, exclude, retired, revoke) {
    const { access, hosts } = grants;
    const ctx = access.context;
    const across = query.scope === "visible";
    const records = [];
    const inventory = grants.completeSources;
    let projected = false;
    let partial = !inventory?.length || inventory.length !== sources.length || sources.some(s => !inventory.includes(s.id))
        || hosts.some(h => (!hostId || hostId === h.hostId) && !h.actions.includes(query.need));
    for (const source of sources) {
        if (source.hostId && (hostId && hostId !== source.hostId || exclude.includes(source.hostId)))
            continue;
        // Keep authorized computer declarations in the candidate set. Their names can conflict
        // with a local download, even though they grant no right to read a computer file.
        const action = query.need === 'content' && (source.id === 'coord' || source.id === 'dispatch') ? 'artifact' : query.need;
        const host = (name, epoch) => hosts.find(h => h.hostId === name && h.grantEpoch === epoch
            && !exclude.includes(name) && (!hostId || hostId === name) && h.actions.includes(action)
            && !retired.has(sourceKey(source.id, name, action)));
        const allows = (name, epoch) => !!host(name, epoch);
        partial ||= hosts.some(h => (!hostId || hostId === h.hostId) && retired.has(sourceKey(source.id, h.hostId, query.need)));
        if (retired.has(sourceKey(source.id)) || source.botId !== ctx.botId || source.accountId !== ctx.accountId || source.nodeId !== ctx.nodeId
            || source.hostId !== undefined && !hosts.some(h => h.hostId === source.hostId && allows(h.hostId, h.grantEpoch))) {
            partial = true;
            continue;
        }
        if (source.projection === "coord" && !(ctx.coordView && access.offered.includes(BOT_CAP_COORD_VIEW)
            && ctx.negotiatedCaps.includes(BOT_CAP_COORD_VIEW))) {
            partial = true;
            continue;
        }
        let cursor;
        const seen = new Set();
        const start = records.length;
        do {
            check();
            let page;
            try {
                page = source.page({ access: structuredClone(access), across, now, allows, need: query.need, period: query.period }, cursor);
            }
            catch (error) {
                if (error instanceof BotError && error.code === "permission/denied") {
                    revoke(sourceKey(source.id));
                    if (sources.length === 1)
                        throw error;
                }
                records.length = start;
                partial = true;
                break;
            }
            check();
            if (across && source.projection === 'coord' && page.completeAssignments)
                projected = true;
            else
                partial ||= page.partial === true;
            for (const row of page.rows) {
                const b = row.binding;
                const grant = host(b.hostId, b.grantEpoch);
                if (!grant || source.hostId !== undefined && b.hostId !== source.hostId || b.accountId !== ctx.accountId
                    || b.nodeId !== ctx.nodeId || b.botId !== ctx.botId || b.spaceId !== access.spaceId
                    || !isBotWorkThread(b.threadId) || !isOwnedBotThreadId(b.threadId, ctx.botId, ctx.accountId)
                    || b.threadId !== access.threadId && (!across || source.projection !== "coord")) {
                    partial = true;
                    continue;
                }
                if (![b.authority, b.originalId, b.requestId, row.title].every(id) || !natural(row.sequence)
                    || b.requirement !== undefined && !natural(b.requirement) || !natural(row.assignedAt) || !natural(row.observedAt)
                    || row.assignedAt > row.observedAt || row.observedAt > now || !row.activity.every(t => natural(t) && t <= now)) {
                    partial = true;
                    continue;
                }
                const key = digest([b.threadId, b.authority, b.originalId, row.canonical === true ? null : source.id]);
                // An unverified finish may be filtered out below. It still prevents an exact total.
                partial ||= row.canonical !== true || row.freshness !== "current"
                    || query.period?.basis === "finished" && evaluateWork(row, [], now, false).finishedAt === undefined;
                records.push({ source, row: structuredClone(row), key, label: [...`${grant.label} · ${row.title}`].slice(0, 80).join("") });
            }
            cursor = page.nextCursor;
            if (cursor !== undefined && (!id(cursor) || seen.has(cursor) || seen.size >= 100)) {
                partial = true;
                break;
            }
            if (cursor)
                seen.add(cursor);
        } while (cursor);
    }
    // Include every revision and mirror of the original so that a new conflict also invalidates it.
    const keys = new Map();
    for (const { key, source, row } of records)
        keys.set(key, digest([keys.get(key), source.id, row]));
    return { records, partial: partial || projected, completeAssignments: !partial, proof: { snapshot: digest([partial, projected, [...keys]]), keys } };
}
// A source can allocate a distinct original for each attempt. Only one complete
// dispatch chain on one host and session may supply an implicit retry order.
function orderedAttempt(matches, first) {
    let chain, selected;
    const attempts = new Set(), requests = new Set(), starts = new Set();
    for (const c of matches) {
        const b = c.row.binding;
        if (b.dispatchId === undefined && c.row.attemptAt === undefined && c.row.attemptOrder === undefined)
            continue;
        if (c.conflict || c.row.freshness !== 'current' || !id(b.dispatchId) || !id(b.sessionId) || !id(b.attemptId) || !natural(b.requirement))
            return matches;
        const key = digest([c.source.id, b.threadId, b.authority, b.hostId, b.grantEpoch, b.sessionId, b.dispatchId, b.requirement]);
        const start = c.row.attemptAt ?? c.row.assignedAt;
        if (chain && chain !== key || attempts.has(b.attemptId) || requests.has(b.requestId) || starts.has(start)
            || !natural(start) || start > c.row.observedAt || start < c.row.assignedAt)
            return matches;
        chain = key;
        attempts.add(b.attemptId);
        requests.add(b.requestId);
        starts.add(start);
        if (!selected || first === (start < (selected.row.attemptAt ?? selected.row.assignedAt)))
            selected = c;
    }
    return selected && starts.size > 1 ? [selected] : matches;
}
function select(records, query, selection, pinned, matchesDay, now, complete) {
    const { original, requirement, attemptId, otherHost, earlier, first } = selection;
    const related = otherHost || earlier;
    // A receipt may precede the first run observation. Pin it once, without relaxing any other coordinate.
    if (pinned?.awaitingRun && !related && query.need === 'status') {
        const bound = records.filter(({ source, row }) => source.id === pinned.sourceId && (!pinned.observedRun || pinned.observedRun === row.binding.runId)
            && id(row.binding.runId) && (digest({ ...row.binding, runId: undefined }) === pinned.binding
            || pinned.observedSession && row.binding.sessionId === pinned.observedSession
                && digest({ ...row.binding, sessionId: undefined, runId: undefined }) === pinned.binding));
        if (bound.length === 1) {
            pinned.binding = digest(bound[0].row.binding);
            delete pinned.awaitingRun;
        }
    }
    const anchor = pinned ? records.find(c => c.source.id === pinned.sourceId && digest(c.row.binding) === pinned.binding)
        : selection.focus && records.find(c => digest([c.source.id, c.row.binding]) === selection.focus.key);
    if (pinned && !anchor || related && !anchor?.row.relation)
        return [];
    const started = (row) => row.attemptAt ?? row.assignedAt;
    const latest = new Map();
    for (const candidate of records) {
        const { row, key } = candidate, b = row.binding;
        if (original && (original.threadId !== b.threadId || original.authority !== b.authority || original.originalId !== b.originalId)
            || requirement !== undefined && b.requirement !== requirement || attemptId !== undefined && b.attemptId !== attemptId)
            continue;
        if (anchor && (related ? candidate.source.id !== anchor.source.id || row.relation !== anchor.row.relation
            || b.threadId !== anchor.row.binding.threadId || b.authority !== anchor.row.binding.authority
            || (earlier ? b.hostId !== anchor.row.binding.hostId || started(row) >= started(anchor.row) : b.hostId === anchor.row.binding.hostId)
            : key !== anchor.key))
            continue;
        if (selection.dated && query.period?.basis === 'assigned' && !matchesDay(started(row)))
            continue;
        if (selection.dated && query.period?.basis === 'activity') {
            if (!row.activity.some(matchesDay))
                continue;
            // A plan may register several retries together, before any of them actually runs.
            if (selection.redo && !matchesDay(started(row))) {
                const { firstRunAt } = evaluateWork(row, [], now, false);
                if (firstRunAt === undefined || !matchesDay(firstRunAt))
                    continue;
            }
        }
        const old = latest.get(key);
        if (!old) {
            latest.set(key, candidate);
            continue;
        }
        const prior = old.row.binding;
        if (natural(prior.requirement) && natural(b.requirement) && b.requirement !== prior.requirement) {
            if (first ? b.requirement < prior.requirement : b.requirement > prior.requirement)
                latest.set(key, candidate);
        }
        else if (natural(row.attemptOrder) && natural(old.row.attemptOrder) && row.attemptOrder !== old.row.attemptOrder
            && natural(b.requirement) && b.requirement === prior.requirement) {
            if (first ? row.attemptOrder < old.row.attemptOrder : row.attemptOrder > old.row.attemptOrder)
                latest.set(key, candidate);
        }
        else if (!isDeepStrictEqual(prior, b))
            old.conflict = true;
        else if (row.sequence > old.row.sequence)
            latest.set(key, { ...candidate, conflict: old.conflict });
        else if (row.sequence === old.row.sequence && !isDeepStrictEqual(row, old.row))
            old.conflict = true;
    }
    let matches = [...latest.values()].filter(candidate => {
        const { row, source } = candidate;
        if (pinned && !related && pinned.binding !== digest(row.binding))
            return false;
        if (!related && selection.focus && (digest([source.id, row.binding]) !== selection.focus.key || row.sequence < selection.focus.sequence
            || row.observedAt < selection.focus.observedAt))
            return false;
        switch (query.period?.basis) {
            case "assigned": return matchesDay(selection.dated ? started(row) : row.assignedAt);
            case "activity": return row.activity.some(matchesDay);
            case "finished": {
                const at = evaluateWork(row, [], now, false).finishedAt;
                candidate.finishedAt = at;
                return at !== undefined && matchesDay(at);
            }
            default: return true;
        }
    });
    if (selection.multiHost) {
        const grouped = new Map();
        for (const { row } of records)
            if (row.goalId && row.binding.authority === 'coord') {
                const hosts = grouped.get(row.goalId) ?? new Set();
                hosts.add(row.binding.hostId);
                grouped.set(row.goalId, hosts);
            }
        matches = matches.filter(c => c.row.goalId && (grouped.get(c.row.goalId)?.size ?? 0) > 1);
    }
    // Retry wording narrows the authorized records even if there is only one match.
    if (selection.redo)
        matches = matches.filter(({ row }) => redo.test(`${row.title}\n${row.searchText ?? ''}`));
    if (!selection.latest && query.hint && !(selection.redo && redo.exec(query.hint)?.[0] === query.hint)) {
        matches = matchingWork(matches, query.hint, !pinned && !selection.focus && !selection.redo && query.need === 'status');
    }
    if (complete && query.need === 'status' && !anchor && !query.period && !query.hint && !selection.latest && !related
        && !!selection.first !== !!selection.latestRun && matches.length > 1)
        return orderedAttempt(matches, !!selection.first);
    if (earlier) {
        const previous = matches.reduce((max, c) => Math.max(max, started(c.row)), -1);
        return matches.filter(c => started(c.row) === previous);
    }
    if (selection.latestFinish && query.period?.basis === 'finished') {
        const latest = matches.reduce((max, c) => Math.max(max, c.finishedAt), -1);
        return matches.filter(c => c.finishedAt === latest);
    }
    if (!selection.latest || pinned)
        return matches;
    const last = matches.reduce((max, c) => Math.max(max, c.row.assignedAt), -1);
    return matches.filter(c => c.row.assignedAt === last);
}
/** One authenticated connection. Retain only opaque display positions between turns. */
export class WorkReader {
    live;
    sources;
    now;
    send;
    start;
    views = new Map();
    entries = new WeakMap();
    async entry(viewRef, entryRef, signal) {
        const view = this.views.get(viewRef);
        const slot = view?.slots.find(item => item?.entryRef === entryRef);
        const resolve = slot && this.entries.get(slot);
        if (!resolve || !slot || !view || !this.allows(slot))
            throw denied();
        const entry = await resolve(signal);
        signal.throwIfAborted();
        this.revalidate();
        if (this.views.get(viewRef) !== view || !this.allows(slot))
            throw denied();
        return entry;
    }
    displayed = new Set();
    inspecting = new Map();
    retired = new Set();
    pending;
    active;
    closed = false;
    visibleGeneration = 0;
    constructor(live, sources, now, send) {
        this.live = live;
        this.sources = sources;
        this.now = now;
        this.send = send;
        const start = live();
        if (!start || !parseBotContextV1(start.access.context) || !Array.isArray(start.access.offered)
            || !start.hosts.length || new Set(start.hosts.map(h => h.hostId)).size !== start.hosts.length
            || start.hosts.some(h => !id(h.hostId) || !id(h.label) || !natural(h.grantEpoch) || !Array.isArray(h.actions))
            || new Set(sources.map(s => s.id)).size !== sources.length)
            throw denied();
        this.start = structuredClone(start);
        this.revalidate();
    }
    close() { this.closed = true; this.active?.abort(); this.views.clear(); this.displayed.clear(); }
    clear(viewRef, keepSelection = false) {
        const view = this.views.get(viewRef);
        if (view && !keepSelection)
            view.slots.length = 0;
        this.views.delete(viewRef);
    }
    refresh(scans) {
        if (this.pending && !this.pending(scans))
            this.active?.abort();
    }
    get hosts() { return structuredClone(this.start.hosts); }
    allows(grant) {
        const { sourceId, hostId, need } = grant;
        const pending = 'entryRef' in grant && typeof grant.entryRef === 'string' && grant.entryRef.startsWith('we_');
        return !this.retired.has(sourceKey(sourceId)) && !this.retired.has(sourceKey(sourceId, hostId, need))
            && (!pending || !this.retired.has(sourceKey(sourceId, hostId, 'pending')))
            && this.start.hosts.some(h => h.hostId === hostId && h.actions.includes(need) && (!pending || h.actions.includes('pending')));
    }
    invalidate(ref, view) {
        this.clear(ref, true);
        const { access } = this.start;
        this.send?.(access.connectionId, access.context.deviceId, { t: 'bot/work/view', schemaVersion: 1,
            threadId: access.threadId, requestId: view.requestId, seq: view.seq + 1, phase: 'clear' });
    }
    revoke(key) {
        if (key)
            this.retired.add(key);
        for (const [stop, grant] of this.inspecting)
            if (!this.allows(grant))
                stop.abort(denied());
        // A published position cannot be removed or reassigned on this wire version.
        for (const [ref, view] of this.views) {
            delete view.continuation;
            if (view.slots.some(slot => !this.allows(slot)))
                this.invalidate(ref, view);
        }
    }
    revalidate() {
        const live = this.live(), { access } = this.start, now = this.now();
        if (this.closed || !live || !parseBotContextV1(live.access.context) || !Array.isArray(live.access.offered)
            || !isDeepStrictEqual(this.start.completeSources, live.completeSources) && (!live.completeSources
                || live.completeSources.some(id => !this.start.completeSources?.includes(id)))
            || access.threadId !== access.context.threadsSummary?.activeThreadId
            || access.spaceId !== null && access.spaceId !== access.context.managedSkillSpaceId
            || access.context.coordView && access.offered.includes(BOT_CAP_COORD_VIEW) && (!live.access.context.coordView
                || !live.access.offered.includes(BOT_CAP_COORD_VIEW) || !live.access.context.negotiatedCaps.includes(BOT_CAP_COORD_VIEW))
            || !live.hosts.length || new Set(live.hosts.map(h => h.hostId)).size !== live.hosts.length
            || live.hosts.some(h => !this.start.hosts.some(original => h.hostId === original.hostId))
            || checkBotWorkAccess(access, live.access, "current", now) !== "ok"
            || ![access, live.access].every(a => a.context.dshDispatch === true && a.offered.includes(BOT_CAP_DSH_DISPATCH)
                && a.context.negotiatedCaps.includes(BOT_CAP_DSH_DISPATCH))) {
            this.close();
            throw denied();
        }
        // A connection may lose actions, never regain them through an old grant or a late inspection.
        for (const host of this.start.hosts) {
            const current = live.hosts.find(h => h.hostId === host.hostId);
            const actions = current && current.grantEpoch === host.grantEpoch && current.label === host.label
                && isDeepStrictEqual(current.aliases, host.aliases) && Array.isArray(current.actions)
                ? host.actions.filter(a => current.actions.includes(a)) : [];
            if (actions.length !== host.actions.length) {
                host.actions = actions;
                this.revoke();
            }
        }
        for (const id of this.start.completeSources ?? []) {
            const key = sourceKey(id);
            if (!live.completeSources?.includes(id) && !this.retired.has(key))
                this.revoke(key);
        }
        if (checkBotWorkAccess(access, live.access, "visible", now) !== "ok") {
            this.visibleGeneration++;
            for (const [key, view] of this.views)
                if (view.scope === "visible")
                    this.invalidate(key, view);
            return false;
        }
        return true;
    }
    begin(requestId, context, selected = {}) {
        const { access } = this.start;
        const origin = { schemaVersion: 1, threadId: access.threadId, requestId };
        const ctx = parseBotWorkContext(context);
        if (!ctx || !parseBotWorkLookupArgs({ ...origin, ...ctx, query: { need: "status" } }))
            throw invalid();
        this.revalidate();
        if (this.displayed.has(requestId))
            throw invalid();
        this.active?.abort();
        this.pending = undefined;
        const active = this.active = new AbortController();
        const time = this.now(), generation = this.visibleGeneration;
        const queue = new ReadQueue(this.now, time);
        let pageSize = 20;
        let beforeInspect = () => { };
        const proofs = new Map();
        const cursors = new Map();
        const viewRef = randomUUID();
        let seq = 0, call = 0, sentFinal = false;
        let validateSnapshot;
        let retained;
        let needsContext = false;
        active.signal.addEventListener("abort", () => { queue.close(); proofs.clear(); cursors.clear(); }, { once: true });
        const read = async (raw, signal, lockedHost, display = false, previous) => {
            let input = parseBotWorkReadArgs(raw);
            let selection = structuredClone(selected);
            // A model-created device list has no client-side query. Its one-use cursor retains the
            // exact original constraints on this connection. Never accept a client-supplied override.
            if (display && input?.cursor && input.need === 'recap' && Object.keys(input).length === 2 && !ctx.viewRef) {
                const cursor = input.cursor;
                const saved = [...this.views.values()].find(v => v.cursor === cursor)?.continuation?.original;
                if (saved && saved.zone === ctx.timeZone) {
                    input = { ...saved.query, cursor };
                    selection = structuredClone(saved.selection);
                }
            }
            let expiresAt = Infinity;
            if (!input || lockedHost !== undefined && (input.scope === "visible" || selection.otherHost
                || selection.hostId !== undefined && lockedHost !== selection.hostId))
                throw invalid();
            if (display && input.need === 'pending' && ['待审批', '待回答', '普通派发'].includes(input.hint ?? '')) {
                selection.approvalsOnly = input.hint === '待审批';
                selection.questionsOnly = input.hint === '待回答';
                selection.dispatchOnly = input.hint === '普通派发';
                delete input.hint;
            }
            // A related run must stay inside the original display's scope even if the
            // model proposes a wider search. Keep the device-only audience and grant checks.
            const view = ctx.viewRef && this.views.get(ctx.viewRef);
            let ordinal = selection.fileOrdinal && view ? view.files[selection.fileOrdinal - 1] : ctx.ordinal;
            const named = view && !ordinal && input.hint && !selection.requireOrdinal && !selection.otherHost && !selection.earlier;
            const related = selection.otherHost || selection.earlier;
            const narrow = related && selection.showChoices && !display && view && view.scope === 'current' && ordinal && view.slots[ordinal - 1]
                && input.scope === 'visible' && !input.cursor && !input.targetRef;
            const query = narrow ? { ...input, scope: 'current' }
                : (display || selection.showChoices) && lockedHost === undefined && view && (named || ordinal && view.slots[ordinal - 1])
                    && !input.scope && !input.cursor && !input.targetRef && view.scope === 'visible' ? { ...input, scope: 'visible' } : input;
            const { scope = "current", cursor, targetRef } = query;
            let device = display || scope === "visible" || !!narrow;
            if (sentFinal)
                throw invalid();
            const host = lockedHost ?? selection.hostId;
            const ticket = ++call;
            const check = () => {
                if (active.signal.aborted || signal.aborted || ticket !== call)
                    throw new BotError("turn/cancelled");
                const across = this.revalidate();
                if (seq && !this.views.has(viewRef))
                    throw new BotError('turn/cancelled');
                if ((scope === "visible" || narrow) && (!across || generation !== this.visibleGeneration) || device && !this.send)
                    throw denied();
            };
            check();
            if (previous && !this.allows(previous))
                throw denied();
            const publish = (data, slots = [], phase = "final", next) => {
                check();
                if (slots.some(slot => !this.allows(slot)))
                    throw denied();
                if (!device)
                    return parseBotWorkReadResult(data) ?? unavailable;
                const prior = this.views.get(viewRef);
                const clear = prior && prior.slots.some((s, i) => !isDeepStrictEqual(s, slots[i]));
                const frame = parseBotWorkViewFrame({ t: "bot/work/view", ...origin, seq: seq + 1,
                    ...(clear ? { phase: "clear" } : { phase, viewRef, ...data }) });
                if (!frame)
                    throw invalid();
                if (!seq && this.displayed.size >= 512)
                    throw new BotError('turn/busy');
                this.displayed.add(requestId);
                if (clear)
                    this.clear(viewRef);
                else {
                    const files = 'items' in data ? data.items.flatMap((item, i) => item.artifact === 'declared' || item.artifact === 'readable' ? [i + 1] : []) : [];
                    this.views.set(viewRef, { requestId, seq: seq + 1, scope, slots: [...slots], files,
                        cursor: data.outcome === 'found' ? data.nextCursor : undefined, continuation: next });
                }
                if (this.views.size > 8)
                    this.views.delete(this.views.keys().next().value);
                seq++;
                sentFinal = phase === "final";
                try {
                    if (this.send(access.connectionId, access.context.deviceId, frame, retained) === false) {
                        this.clear(viewRef);
                        return unavailable;
                    }
                }
                catch {
                    this.clear(viewRef);
                    return unavailable;
                }
                return { outcome: "shown_in_app" };
            };
            const proof = targetRef && proofs.get(targetRef);
            let pinned = view && view.scope === scope && ordinal ? view.slots[ordinal - 1] : proof ? proof.slot : undefined;
            if (selection.latest && (targetRef || pinned || query.period) || selection.requireOrdinal && !ordinal
                || ctx.viewRef && (!pinned && !(named && view && view.scope === scope) || targetRef) || targetRef && (!proof || device)
                || pinned && !this.allows(pinned) || related && !pinned && !selection.focus
                || selection.focus && (scope !== 'current' || !this.allows(selection.focus))
                || selection.entryRef && (!device || !pinned?.file || selection.entryRef !== pinned.entryRef || related))
                return publish(choose);
            if (!this.start.hosts.some(h => (!host || host === h.hostId) && !selection.exclude?.includes(h.hostId) && h.actions.includes(query.need)))
                return publish(unavailable);
            const period = query.period;
            // The first lookup can be redirected to the device after inspecting audience restrictions.
            const filter = () => digest([scope, query.need, query.hint, targetRef, period?.basis,
                period && ("day" in period ? period.day : [period.fromDay, period.untilDay]), host, device,
                ctx.timeZone, ctx.viewRef, ctx.ordinal, selection]);
            const priorView = cursor && display ? [...this.views.values()].find(v => v.cursor === cursor && v.scope === scope) : undefined;
            const continuation = cursor ? device ? priorView?.continuation : cursors.get(cursor) : undefined;
            if (cursor && continuation?.filter !== filter())
                return publish(unavailable);
            if (priorView)
                delete priorView.continuation;
            if (cursor)
                cursors.delete(cursor);
            const scan = (verify = check) => collect(this.sources, this.start, query, host, verify, this.now(), selection.exclude ?? [], this.retired, key => this.revoke(key));
            const { records, proof: { snapshot, keys }, partial, completeAssignments } = scan();
            const referenceTime = continuation?.time ?? time;
            const dateMatches = calendar(ctx.timeZone, referenceTime, query.period);
            const stamp = query.period?.basis === 'finished' || selection.evening && selection.dated ? new Intl.DateTimeFormat('sv-SE', { timeZone: ctx.timeZone,
                year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : undefined;
            const matchesDay = (at) => dateMatches(at) && (!stamp || !selection.evening || Number(stamp.format(at).slice(11, 13)) >= 18);
            if (named && view) {
                // An omitted ordinal can only resolve a name within this exact display, never another page.
                const matches = matchingWork(records, query.hint, false);
                const positions = view.slots.flatMap((slot, i) => matches.some(c => c.source.id === slot.sourceId && digest(c.row.binding) === slot.binding) ? [i] : []);
                if (positions.length !== 1)
                    return publish(choose);
                ordinal = positions[0] + 1;
                pinned = view.slots[ordinal - 1];
                if (!pinned || !this.allows(pinned))
                    return publish(choose);
            }
            const candidates = select(records, query, selection, pinned, matchesDay, this.now(), completeAssignments);
            if (query.need === 'content' && candidates.some(c => !this.start.hosts.some(h => h.hostId === c.row.binding.hostId
                && h.actions.includes('content'))))
                return publish(candidates.length === 1 ? unavailable : choose);
            const collection = selection.collection || selection.showChoices && (query.need === 'recap' && !selection.singleRun || query.need === 'pending'
                || query.need === 'status' && selection.pluralStatus && !selection.singleRun && !pinned && !selection.focus);
            const selectedKeys = new Map(candidates.map(c => [c.key, keys.get(c.key)]));
            const total = keys.size;
            const removed = new Set(), included = new Set();
            let changed = false;
            let exact = !candidates.length || !!(cursor || selection.latest || selection.latestRun || selection.latestFinish || selection.first || related);
            const matches = (value) => {
                if (value.snapshot === snapshot)
                    return true;
                if (exact || !pinned && value.keys.size > total)
                    return false;
                changed = true;
                for (const [key, version] of selectedKeys)
                    if (version !== value.keys.get(key)) {
                        if (!device || !collection || included.has(key))
                            return false;
                        removed.add(key);
                    }
                return true;
            };
            const retire = () => {
                if (view && ordinal) {
                    delete view.slots[ordinal - 1];
                    delete view.continuation;
                }
                if (targetRef)
                    proofs.delete(targetRef);
            };
            const current = () => {
                check();
                if (pinned && (!this.allows(pinned) || view && ordinal && view.slots[ordinal - 1] !== pinned))
                    return false;
                if (this.now() < expiresAt && matches(scan().proof))
                    return true;
                retire();
                return false;
            };
            validateSnapshot = current;
            // Recovery can only recheck the local projection. Never re-run an external inspection or revive a tool reference.
            const scanKey = digest([scope, query.need, query.period?.basis, host, selection.exclude ?? []]);
            let expired = false;
            retained = scans => {
                if (expired)
                    return false;
                expired = true;
                if (this.now() >= expiresAt)
                    return false;
                const across = this.revalidate();
                if (scope === 'visible' && (!across || generation !== this.visibleGeneration))
                    return false;
                const verify = () => { this.revalidate(); };
                const value = scans?.get(scanKey) ?? scan(verify).proof;
                scans?.set(scanKey, value);
                expired = !matches(value);
                return !expired;
            };
            if (!completeAssignments && selection.latest)
                return publish(unavailable);
            if (cursor && continuation?.snapshot !== snapshot)
                return publish(unavailable);
            const grantOf = ({ source, row }) => ({ sourceId: source.id, hostId: row.binding.hostId, need: query.need });
            const revision = (c) => ({ ...grantOf(c), key: digest([c.source.id, c.row.binding]), sequence: c.row.sequence, observedAt: c.row.observedAt });
            if (previous) {
                const next = candidates.length === 1 && revision(candidates[0]);
                if (!next || next.key !== previous.key || next.sequence < previous.sequence || next.observedAt < previous.observedAt
                    || next.sequence === previous.sequence && next.observedAt === previous.observedAt || candidates[0].row.freshness !== 'current')
                    return unavailable;
            }
            if (!candidates.length) {
                if (pinned && !related)
                    retire();
                needsContext = display && !pinned && !cursor && scope === 'current';
                return publish(pinned || selection.focus ? choose : unavailable);
            }
            if (candidates.some(c => c.row.audience === "device")) {
                if (!this.send || targetRef)
                    return unavailable;
                device = true;
            }
            const ambiguous = !collection && candidates.length > 1;
            if (selection.showChoices && (ambiguous || collection || related || query.need === 'artifact' || candidates.some(c => c.row.pending)))
                device = true;
            if (ambiguous && (candidates.length > 20 || new Set(candidates.map(c => normalized(c.label))).size !== candidates.length))
                return publish(choose);
            // An explicit approval list is narrower than a general pending-work query.
            // Filter after revision selection, before paging. Preserve the original proof
            // and slot checks for a pinned follow-up, even when its card has just closed.
            const entryCap = access.offered.includes(BOT_CAP_WORK_ENTRY) && access.context.negotiatedCaps.includes(BOT_CAP_WORK_ENTRY);
            const approvalsOnly = collection && query.need === 'pending' && (selection.approvalsOnly || entryCap) && !pinned && !previous && !selection.original;
            const eligible = approvalsOnly ? candidates.filter(c => c.row.pending === true || c.conflict || c.row.freshness !== 'current'
                || entryCap && c.source.id === 'coord' && c.row.observation && c.row.binding.threadId === access.threadId) : candidates;
            const offset = continuation?.offset ?? 0;
            const page = eligible.slice(offset, offset + (device || ambiguous ? 20 : pageSize));
            const items = [];
            const slots = [];
            // The formal work inventory cannot attest to all conversation, schedule and app activity.
            let incomplete = partial || !!selection.broadRecap || offset > 0 || eligible.length > page.length
                || !!approvalsOnly && candidates.some(c => c.row.pending === undefined);
            const canInspect = ({ row, source }) => !ambiguous && !!source.inspect && row.freshness !== 'offline'
                && (!source.needsInspection || (scope === 'current' || query.need === 'pending' && source.id === 'coord' && entryCap)
                    && source.needsInspection(row, query.need))
                && row.binding.threadId === access.threadId;
            const parallel = collection && !pinned && page.length > 1 && page.every(c => !c.conflict && canInspect(c)
                && (c.source.concurrency === 1 || c.source.concurrency === 2));
            const inspect = async (candidate) => {
                const { row, source } = candidate;
                let issuedAt = this.now();
                const grant = grantOf(candidate);
                const controller = new AbortController();
                this.pending = retained;
                this.inspecting.set(controller, grant);
                const fence = () => { if (!current() || !this.allows(grant) || removed.has(candidate.key))
                    throw denied(); };
                try {
                    const live = await queue.run({ source: source.id, limit: source.concurrency, resource: source.resource }, digest([source.id, row.binding, row.sequence, row.freshness, row.observedAt, filter(), cursor]), AbortSignal.any([active.signal, signal, controller.signal]), fence, stop => {
                        beforeInspect();
                        issuedAt = this.now();
                        return source.inspect(structuredClone(row.binding), query.need, stop, structuredClone(row));
                    });
                    return { live, issuedAt, missed: false };
                }
                catch (error) {
                    check();
                    if (error instanceof BotError && error.code === 'permission/denied') {
                        if (this.allows(grant) && current() && !removed.has(candidate.key))
                            this.revoke(sourceKey(source.id, grant.hostId, grant.need));
                        if (!this.allows(grant) && !(device && collection))
                            throw denied();
                    }
                    return { live: [], issuedAt, missed: true };
                }
                finally {
                    this.inspecting.delete(controller);
                    if (!this.inspecting.size)
                        this.pending = undefined;
                }
            };
            const pending = new Map();
            const partialFailed = (hostId, missed) => {
                if (!parallel || !device || !items.length || seq || !pending.size || missed
                    || [...pending.keys()].some(c => c.row.binding.hostId === hostId))
                    return false;
                if (publish({ outcome: 'found', coverage: 'partial', items }, slots, 'partial').outcome === 'shown_in_app')
                    return false;
                active.abort();
                return true;
            };
            if (parallel)
                for (const candidate of page) {
                    check();
                    // A sibling may revoke the entire reader synchronously, before the first race is reached.
                    pending.set(candidate, inspect(candidate).then(result => ({ candidate, result }), error => ({ error })));
                }
            for (const original of page) {
                check();
                const ready = parallel ? await Promise.race(pending.values()) : undefined;
                if (ready && 'error' in ready)
                    throw ready.error;
                if (ready)
                    pending.delete(ready.candidate);
                const candidate = ready?.candidate ?? original;
                const { row, source, label, conflict } = candidate;
                if (removed.has(candidate.key))
                    continue;
                if (conflict) {
                    retire();
                    return publish(choose);
                }
                if (pinned?.file && !related) {
                    const declared = evaluateWork(row, [], this.now(), false).file;
                    if (!declared || digest([declared.id, declared.file]) !== pinned.file) {
                        retire();
                        return publish(choose);
                    }
                }
                let live = [], missed = false;
                let issuedAt = this.now();
                if (canInspect(candidate)) {
                    if (!current())
                        return publish(unavailable);
                    if (!parallel && device && items.length && !seq && (items.length === page.length - 1 || row.binding.hostId !== page[0].row.binding.hostId)) {
                        const sent = publish({ outcome: "found", coverage: "partial", items }, slots, "partial");
                        if (sent.outcome !== "shown_in_app")
                            return sent;
                        if (!current())
                            return publish(unavailable);
                    }
                    ({ live, missed, issuedAt } = ready?.result ?? await inspect(candidate));
                    if (!current())
                        return publish(unavailable);
                    if (removed.has(candidate.key))
                        continue;
                }
                const evaluated = evaluateWork(row, live, this.now(), query.need === "content" && scope === "current", missed, issuedAt, ctx.timeZone);
                const { item, file } = evaluated;
                if (stamp && query.period?.basis === 'finished' && evaluated.finishedAt !== undefined && matchesDay(evaluated.finishedAt)) {
                    (item.facts ??= []).unshift({ kind: 'recap', evidence: item.evidence,
                        text: `完成时间 ${stamp.format(evaluated.finishedAt)}${selection.evening ? '（晚间按当地 18:00 起）' : ''}。` });
                }
                if (selection.unfinished && collection && !pinned && evaluated.settled)
                    continue;
                if (evaluated.actionable.some(card => card.entry)) {
                    if (!this.allows({ ...grantOf(candidate), need: 'pending' }))
                        return publish(unavailable);
                    if (!device && entryCap) {
                        if (!this.send || targetRef)
                            return unavailable;
                        device = true;
                    }
                }
                const cards = evaluated.actionable.filter(c => query.need !== 'pending' || (!selection.approvalsOnly || c.kind === 'approval')
                    && (!selection.questionsOnly || c.kind === 'question') && (!selection.dispatchOnly || c.entry?.kind === 'dispatch'));
                for (const card of cards)
                    expiresAt = Math.min(expiresAt, card.expiresAt);
                incomplete ||= evaluated.conflict || evaluated.stale;
                if (approvalsOnly && !cards.length) {
                    incomplete = true;
                    continue;
                }
                if (device && entryCap && cards.length && cards.every(card => card.entry)) {
                    for (const card of cards) {
                        const key = digest([card.kind, card.cardId, card.revision, card.entry]);
                        if (pinned?.approval && pinned.approval !== key || slots.some(s => s.approval === key))
                            continue;
                        if (items.length >= 20) {
                            incomplete = true;
                            break;
                        }
                        const slot = { ...grantOf(candidate), binding: digest(row.binding), approval: key, entryRef: `we_${randomUUID()}` };
                        const valid = retained;
                        this.entries.set(slot, async (stop) => {
                            if (!valid() || !this.allows(slot))
                                throw denied();
                            if (card.entry.kind === 'workbench') {
                                if (!source.inspect || row.binding.threadId !== access.threadId)
                                    throw denied();
                                const issued = this.now();
                                const fresh = await source.inspect(structuredClone(row.binding), 'pending', stop, structuredClone(row));
                                const latest = evaluateWork(row, fresh, this.now(), false, false, issued);
                                if (!latest.actionable.some(next => digest([next.kind, next.cardId, next.revision, next.entry]) === key
                                    && next.expiresAt === card.expiresAt && next.binding.runId === card.binding.runId))
                                    throw denied();
                            }
                            if (!valid())
                                throw denied();
                            return card.entry;
                        });
                        const facts = item.facts?.filter(f => f.kind !== 'pending') ?? [];
                        facts.push({ kind: 'pending', text: `${card.label}${card.kind === 'question' ? '待本人回答' : '待本人确认'}。`, evidence: item.evidence });
                        slots.push(slot);
                        items.push({ ...item, ref: randomUUID(), facts, label, entryRef: slot.entryRef });
                        included.add(candidate.key);
                    }
                    if (pinned?.approval && !items.length) {
                        retire();
                        return publish(choose);
                    }
                    if (partialFailed(row.binding.hostId, missed))
                        return unavailable;
                    continue;
                }
                const slot = { ...grantOf(candidate), binding: digest(row.binding), ...(file && { file: digest([file.id, file.file]) }) };
                if (!related && (pinned?.observedRun && pinned.observedRun !== evaluated.runId
                    || pinned?.observedSession && pinned.observedSession !== evaluated.sessionId)) {
                    retire();
                    return publish(choose);
                }
                if ((source.id === 'coord' && source.projection === 'coord' && row.binding.authority === 'coord' || source.id === 'dispatch')
                    && evaluated.sessionId && row.binding.runId === undefined && !file && !evaluated.pending) {
                    slot.awaitingRun = true;
                    if (evaluated.runId)
                        slot.observedRun = evaluated.runId;
                    if (!row.binding.sessionId)
                        slot.observedSession = evaluated.sessionId;
                }
                if (pinned?.file && !related && pinned.file !== slot.file) {
                    retire();
                    return publish(choose);
                }
                if (evaluated.pending)
                    slot.approval = digest([evaluated.pending.cardId, evaluated.pending.revision]);
                if (pinned?.approval && !related && pinned.approval !== slot.approval) {
                    retire();
                    return publish(choose);
                }
                if (device && (slot.approval || file && query.need !== 'pending') && !evaluated.stale)
                    slot.entryRef = randomUUID();
                // The existing opaque goal key can only be opened through the authorized topic reader.
                if (device && !slot.entryRef && (source.id === 'coord' && source.projection === 'coord' && row.binding.authority === 'coord'
                    || source.id === 'dispatch' && row.binding.authority === 'dispatch' && row.goalId)
                    && /^g_[\w-]{1,62}$/.test(row.goalId ?? row.binding.originalId))
                    slot.entryRef = row.goalId ?? row.binding.originalId;
                const visible = { ...item, label, ...(slot.entryRef && { entryRef: slot.entryRef }) };
                if (previous && (evaluated.stale || evaluated.conflict || item.run === 'unknown'))
                    return unavailable;
                if (!device)
                    proofs.set(item.ref, { slot, item: digest(visible), valid: current, revision: revision(candidate) });
                included.add(candidate.key);
                slots.push(slot);
                items.push(visible);
                if (partialFailed(row.binding.hostId, missed))
                    return unavailable;
            }
            if (!current())
                return publish(unavailable);
            incomplete ||= changed;
            if (!items.length)
                return publish(approvalsOnly && incomplete ? { outcome: 'unavailable', coverage: 'partial' } : unavailable);
            const coverage = incomplete ? "partial" : "complete";
            if (ambiguous)
                return publish({ outcome: "choose", coverage, items }, slots);
            const next = offset + page.length;
            const nextCursor = !changed && next < eligible.length ? randomUUID() : undefined;
            exact ||= !!nextCursor || !!collection && !incomplete;
            const resume = { snapshot, filter: filter(), offset: next, time: referenceTime,
                ...(device && selection.showChoices && { original: { query, selection, zone: ctx.timeZone } }) };
            if (nextCursor && !device)
                cursors.set(nextCursor, resume);
            // A returned work item is not itself proof of an actionable approval. Keep the
            // evidence for single-target follow-ups without counting closed or unknown cards.
            const countable = !selection.latestFinish && (query.need !== 'pending' || slots.every(slot => slot.approval)) && !eligible.some(c => c.row.goalId);
            if (device && collection && !changed && query.need === 'recap' && eligible.length > 20 && !offset) {
                exact = true;
                const goals = new Map();
                for (const c of eligible) {
                    const key = c.row.goalId ?? c.key;
                    const settled = !c.conflict && evaluateWork(c.row, [], this.now(), false).settled;
                    goals.set(key, settled && goals.get(key) !== false);
                }
                const done = [...goals.values()].filter(Boolean).length;
                const first = items[0];
                (first.facts ??= []).unshift({ kind: 'recap', evidence: first.evidence,
                    text: `已查到 ${goals.size} 项记录，其中 ${done} 项有完成证据。${partial ? '总数待核实。' : ''}` });
            }
            return publish({ outcome: "found", coverage, items, ...(nextCursor && { nextCursor }),
                ...(!incomplete && collection && countable && { count: items.length }) }, slots, "final", nextCursor ? resume : undefined);
        };
        return {
            queue, time,
            configure(size, check) { pageSize = size; beforeInspect = check; },
            needsContext: () => needsContext,
            active: () => !active.signal.aborted,
            retained: () => retained,
            current: () => !active.signal.aborted && !!validateSnapshot?.(),
            read: (query, signal, previous) => read(query, signal, undefined, false, previous),
            revision: (item) => proofs.get(item.ref)?.revision,
            display: (query, signal) => read(query, signal, undefined, true),
            readWork: (request, host, query, signal) => {
                if (request !== requestId || !id(host))
                    throw denied();
                return read(query, signal, host);
            },
            verifies: (item) => {
                const proof = proofs.get(item.ref);
                try {
                    return !!proof && proof.item === digest(item) && proof.valid();
                }
                catch {
                    return false;
                }
            },
            end: () => active.abort(),
        };
    }
}
