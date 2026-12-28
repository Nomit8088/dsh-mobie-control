import type { WaterfallFrame } from "./owner-client.ts";
type PendingSource = {
    getPendingRemoteEvents(): readonly {
        event: string;
        agentId: string;
    }[];
};
type Observe = (event: string, handler: (...args: never[]) => unknown, options: {
    prepend: true;
}) => void;
export declare function fingerprint(event: string, agentId: string, request: Record<string, unknown>): string;
/** The owner stream starts with unmarked backlog. Require a matching, still-active local waterfall. */
export declare class PendingFreshness {
    private generation;
    private ready;
    private recovery;
    private readonly opening;
    private readonly active;
    private readonly source;
    constructor(source: PendingSource, observe: Observe);
    /** Snapshot before opening the stream, so closed-before-ready backlog is also suppressed. */
    beforeOpen(): void;
    get available(): boolean;
    onReady(): void;
    disconnect(): void;
    claim(frame: WaterfallFrame): (() => boolean) | undefined;
    private consume;
    private observe;
}
export {};
