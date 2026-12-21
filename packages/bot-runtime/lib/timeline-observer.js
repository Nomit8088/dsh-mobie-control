import { BotError, parseDshEvidenceRecord, parseDshTimelineObservation, } from "@dsh-mobile/protocol";
const key = (taskId, attemptId) => JSON.stringify([taskId, attemptId]);
const validId = (value) => typeof value === "string" && /^[\w.:@+-]{1,256}$/u.test(value);
const ensureId = (value) => { if (!validId(value))
    throw new BotError("protocol/args-invalid"); };
/** Durable read-only Timeline observer. It never creates a DSH write request or retries one. */
export class TimelineObserver {
    now;
    db;
    reader;
    authority;
    watches = new Set();
    constructor(db, reader, now = Date.now, authority) {
        this.db = db;
        this.reader = reader;
        this.authority = authority;
        this.now = now;
        db.exec(`CREATE TABLE IF NOT EXISTS bot_dsh_timeline_observations(
      coordKey TEXT PRIMARY KEY, taskId TEXT NOT NULL, attemptId TEXT NOT NULL, sourceRef TEXT NOT NULL,
      binding TEXT NOT NULL, observation TEXT, freshness TEXT NOT NULL, observedAt INTEGER NOT NULL, error TEXT,
      UNIQUE(taskId,attemptId)) STRICT;`);
    }
    register(input) {
        ensureId(input.taskId);
        ensureId(input.attemptId);
        if (input.sourceRef !== "session/timeline/summary" || !this.authority?.isRegistered(input))
            throw new BotError("permission/denied");
        const row = { ...input, observation: null, freshness: "unknown", observedAt: 0 };
        this.db.prepare(`INSERT INTO bot_dsh_timeline_observations(coordKey,taskId,attemptId,sourceRef,binding,observation,freshness,observedAt,error)
      VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(coordKey) DO UPDATE SET sourceRef=excluded.sourceRef,binding=excluded.binding`).run(key(input.taskId, input.attemptId), input.taskId, input.attemptId, input.sourceRef, JSON.stringify(input.binding), null, "unknown", 0, null);
        return row;
    }
    row(taskId, attemptId) {
        const raw = this.db.prepare("SELECT * FROM bot_dsh_timeline_observations WHERE taskId=? AND attemptId=?").get(taskId, attemptId);
        if (!raw)
            return undefined;
        return { taskId: String(raw.taskId), attemptId: String(raw.attemptId), sourceRef: String(raw.sourceRef), binding: JSON.parse(String(raw.binding)),
            observation: raw.observation ? JSON.parse(String(raw.observation)) : null, freshness: raw.freshness,
            observedAt: Number(raw.observedAt), ...(raw.error ? { error: String(raw.error) } : {}) };
    }
    async observe(taskId, attemptId, signal) {
        const current = this.row(taskId, attemptId);
        if (!current)
            throw new BotError("dsh/target-changed");
        try {
            const observation = parseDshTimelineObservation(await this.reader.read({ taskId, attemptId, sourceRef: current.sourceRef, binding: current.binding }, signal));
            if (!observation || observation.taskId !== taskId || observation.attemptId !== attemptId
                || observation.sourceRef !== current.sourceRef || observation.summary.sessionId !== current.binding.sessionId
                || observation.summary.treeId !== current.binding.treeId)
                throw new BotError("dsh/result-unknown");
            const observedAt = Math.max(this.now(), current.observedAt);
            this.db.prepare("UPDATE bot_dsh_timeline_observations SET observation=?,freshness=?,observedAt=?,error=NULL WHERE taskId=? AND attemptId=?")
                .run(JSON.stringify(observation), observation.freshness, observedAt, taskId, attemptId);
            return { ...current, observation, freshness: observation.freshness, observedAt, error: undefined };
        }
        catch (error) {
            const code = error instanceof BotError ? error.code : "dsh/host-offline";
            const freshness = code === "permission/denied" ? "revoked" : "unknown";
            const observedAt = Math.max(this.now(), current.observedAt);
            this.db.prepare("UPDATE bot_dsh_timeline_observations SET freshness=?,observedAt=?,error=? WHERE taskId=? AND attemptId=?")
                .run(freshness, observedAt, code, taskId, attemptId);
            return { ...current, freshness, observedAt, error: code };
        }
    }
    recover(taskId, attemptId) {
        const row = this.row(taskId, attemptId);
        if (!row)
            throw new BotError("dsh/target-changed");
        return row;
    }
    /** Observe an existing coordinate in the background. Only changed digest or freshness emits a callback. */
    watch(taskId, attemptId, options = {}) {
        const intervalMs = Math.max(10, Math.floor(options.intervalMs ?? 15_000));
        const controller = new AbortController();
        const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
        let previous = this.recover(taskId, attemptId);
        const tick = async () => {
            if (signal.aborted)
                return;
            const next = await this.observe(taskId, attemptId, signal);
            const oldDigest = previous.observation?.snapshotDigest;
            const newDigest = next.observation?.snapshotDigest;
            if (oldDigest !== newDigest || previous.freshness !== next.freshness || previous.error !== next.error)
                options.onChange?.(next, previous);
            previous = next;
        };
        const timer = setInterval(() => { void tick(); }, intervalMs);
        timer.unref?.();
        const stop = () => { controller.abort(); clearInterval(timer); this.watches.delete(record); };
        const record = { timer, stop };
        this.watches.add(record);
        signal.addEventListener("abort", stop, { once: true });
        return stop;
    }
    close() {
        for (const watch of [...this.watches])
            watch.stop();
    }
}
/** Conservative evidence gate. Timeline done alone can never produce completed. */
export function finalizeTask(input, finalizedAt = Date.now()) {
    const parsedEvidence = input.evidence.filter(item => parseDshEvidenceRecord(item) !== null);
    const uniqueIds = new Set(parsedEvidence.map(item => item.evidenceId));
    const boundEvidence = parsedEvidence.length === input.evidence.length && uniqueIds.size === parsedEvidence.length
        && parsedEvidence.every(item => item.taskId === input.taskId && item.attemptId === input.attemptId && item.observedAt <= finalizedAt);
    const finalEvidence = boundEvidence ? parsedEvidence.find(item => item.kind === "finalization" && item.authority === "bot-runtime"
        && item.sourceRef === "ledger") : undefined;
    const requiredKinds = new Set(parsedEvidence.map(item => item.kind));
    const evidenceKindsComplete = requiredKinds.has("delivery") && requiredKinds.has("execution") && requiredKinds.has("artifact") && requiredKinds.has("timeline");
    const pendingHuman = input.interactions?.some(item => item.status === "pending") ?? false;
    const timelineDone = input.timeline?.status === "done" && input.timeline.truncated === false && input.timeline.freshness === "fresh";
    const complete = !!finalEvidence && boundEvidence && evidenceKindsComplete && timelineDone && input.deliveryVerified && input.executionVerified && input.artifactsVerified && !pendingHuman;
    return { taskId: input.taskId, finalizationEvidenceRef: finalEvidence?.evidenceId ?? "pending", status: complete ? "completed" : "review-required", finalizedAt };
}
