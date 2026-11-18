/** Cooperative, process-local admission for one loaded persistence generation.
 * Only the owning provider retains the registry. Never infer domain-wide
 * exclusivity from membership, an empty active count, or a completed drain.
 */
export class ProviderWriterRegistry {
  private readonly owners = new Set<object>();
  private active = 0;
  private stopped = false;
  private unattributed = false;
  private drain?: Promise<void>;
  private drained?: () => void;

  register(owner: object) {
    if (this.stopped || this.unattributed) throw new Error('writer admission closed');
    if (this.owners.has(owner)) throw new Error('writer already registered');
    this.owners.add(owner);
    let retired = false;
    return Object.freeze({
      run: async <T>(operation: () => Promise<T>): Promise<T> => {
        if (retired || this.stopped || this.unattributed) throw new Error('writer admission closed');
        this.active++;
        try {
          return await operation();
        } finally {
          if (--this.active === 0) this.drained?.();
        }
      },
      retire: () => {
        if (retired) return;
        retired = true;
        this.owners.delete(owner);
      },
    });
  }

  /** Sticky until the owning generation is replaced and reconciled. */
  observeUnattributedChange(): void {
    this.unattributed = true;
  }

  stop(): Promise<void> {
    this.stopped = true;
    this.owners.clear();
    if (!this.active) return Promise.resolve();
    return this.drain ??= new Promise<void>((resolve) => { this.drained = resolve; });
  }

  status() {
    return { registered: this.owners.size, active: this.active, stopped: this.stopped,
      unattributed: this.unattributed, allWritersFenced: false as const };
  }
}
