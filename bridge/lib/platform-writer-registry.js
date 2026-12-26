/** Cooperative, process-local admission for one loaded persistence generation.
 * Only the owning provider retains the registry. Never infer domain-wide
 * exclusivity from membership, an empty active count, or a completed drain.
 */
export class ProviderWriterRegistry {
    owners = new Set();
    active = 0;
    stopped = false;
    unattributed = false;
    drain;
    drained;
    register(owner) {
        if (this.stopped || this.unattributed)
            throw new Error('writer admission closed');
        if (this.owners.has(owner))
            throw new Error('writer already registered');
        this.owners.add(owner);
        let retired = false;
        return Object.freeze({
            run: async (operation) => {
                if (retired || this.stopped || this.unattributed)
                    throw new Error('writer admission closed');
                this.active++;
                try {
                    return await operation();
                }
                finally {
                    if (--this.active === 0)
                        this.drained?.();
                }
            },
            retire: () => {
                if (retired)
                    return;
                retired = true;
                this.owners.delete(owner);
            },
        });
    }
    /** Sticky until the owning generation is replaced and reconciled. */
    observeUnattributedChange() {
        this.unattributed = true;
    }
    stop() {
        this.stopped = true;
        this.owners.clear();
        if (!this.active)
            return Promise.resolve();
        return this.drain ??= new Promise((resolve) => { this.drained = resolve; });
    }
    status() {
        return { registered: this.owners.size, active: this.active, stopped: this.stopped,
            unattributed: this.unattributed, allWritersFenced: false };
    }
}
