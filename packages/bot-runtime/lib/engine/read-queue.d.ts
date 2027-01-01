type Slot = {
    source: string;
    limit?: 1 | 2;
    resource?: string;
    onMerge?: () => void;
};
/** Owned by one authenticated turn. Only leaf I/O takes a slot. Unclassified reads run alone. */
export declare class ReadQueue {
    private readonly now;
    private readonly running;
    private readonly waiting;
    private readonly pending;
    private readonly failed;
    private readonly closed;
    private readonly deadline;
    constructor(now: () => number, started?: number);
    get expired(): boolean;
    close(): void;
    private drain;
    run<T>(slot: Slot, key: string | undefined, signal: AbortSignal, check: () => void, execute: (stop: AbortSignal, checkDeadline: () => void) => Promise<T>, timeoutMs?: number): Promise<T>;
}
export {};
