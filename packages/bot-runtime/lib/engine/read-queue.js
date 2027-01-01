const timeoutError = () => new DOMException('Read timed out', 'TimeoutError');
/** Owned by one authenticated turn. Only leaf I/O takes a slot. Unclassified reads run alone. */
export class ReadQueue {
    now;
    running = new Set();
    waiting = new Set();
    pending = new Map();
    failed = new Set();
    closed = new AbortController();
    deadline;
    constructor(now, started = now()) {
        this.now = now;
        this.deadline = started + 30_000;
    }
    get expired() { return this.now() >= this.deadline; }
    close() { this.closed.abort(); }
    drain() {
        for (const job of this.waiting) {
            if (this.running.size >= 3 || this.closed.signal.aborted)
                return;
            const { source, limit, resource } = job.slot;
            const busy = [...this.running].map(j => j.slot);
            if (busy.length && (!limit || busy.some(s => !s.limit)))
                return;
            const same = busy.filter(s => s.source === source);
            if (resource && busy.some(s => s.resource === resource))
                continue;
            if (same.length && (limit === 1 || same.length >= 2 || same[0].limit === 1))
                continue;
            this.waiting.delete(job);
            this.running.add(job);
            job.start();
        }
    }
    async run(slot, key, signal, check, execute, timeoutMs = 5000) {
        signal.throwIfAborted();
        this.closed.signal.throwIfAborted();
        check();
        if (key && this.failed.has(key))
            throw timeoutError();
        const expires = Math.min(this.deadline, this.now() + timeoutMs);
        const remaining = expires - this.now();
        if (remaining <= 0)
            throw timeoutError();
        const timer = new AbortController();
        const stop = AbortSignal.any([signal, this.closed.signal, timer.signal]);
        const timeout = setTimeout(() => timer.abort(timeoutError()), remaining);
        const checkDeadline = () => {
            if (this.now() >= expires)
                timer.abort(timeoutError());
            stop.throwIfAborted();
        };
        let resolve, reject;
        const result = new Promise((ok, fail) => { resolve = ok; reject = fail; });
        const abort = () => reject(stop.reason);
        stop.addEventListener('abort', abort, { once: true });
        const other = key && this.pending.get(key);
        if (other) {
            try {
                slot.onMerge?.();
                const value = await Promise.race([other, result]);
                checkDeadline();
                check();
                return value;
            }
            finally {
                clearTimeout(timeout);
                stop.removeEventListener('abort', abort);
            }
        }
        // A caller can stop waiting before the transport stops. Only the transport's own settlement
        // releases its slot and mutex. A queued caller still owns a separate deadline.
        const job = { slot, start: async () => {
                try {
                    checkDeadline();
                    check();
                    resolve(await execute(stop, checkDeadline));
                }
                catch (error) {
                    reject(error);
                }
                finally {
                    this.running.delete(job);
                    if (stop.aborted)
                        this.drain();
                }
            } };
        const checked = result.then(value => {
            checkDeadline();
            check();
            return value;
        });
        if (key)
            this.pending.set(key, checked);
        this.waiting.add(job);
        this.drain();
        try {
            return await checked;
        }
        catch (error) {
            if (key)
                this.failed.add(key);
            throw error;
        }
        finally {
            clearTimeout(timeout);
            stop.removeEventListener('abort', abort);
            if (key)
                this.pending.delete(key);
            this.waiting.delete(job);
            if (!this.running.has(job))
                this.drain();
        }
    }
}
