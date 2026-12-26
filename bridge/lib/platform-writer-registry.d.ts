/** Cooperative, process-local admission for one loaded persistence generation.
 * Only the owning provider retains the registry. Never infer domain-wide
 * exclusivity from membership, an empty active count, or a completed drain.
 */
export declare class ProviderWriterRegistry {
    private readonly owners;
    private active;
    private stopped;
    private unattributed;
    private drain?;
    private drained?;
    register(owner: object): Readonly<{
        run: <T>(operation: () => Promise<T>) => Promise<T>;
        retire: () => void;
    }>;
    /** Sticky until the owning generation is replaced and reconciled. */
    observeUnattributedChange(): void;
    stop(): Promise<void>;
    status(): {
        registered: number;
        active: number;
        stopped: boolean;
        unattributed: boolean;
        allWritersFenced: false;
    };
}
