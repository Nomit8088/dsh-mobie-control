import type { UpgradeObservation } from "@dsh-mobile/protocol";
type Snapshot = UpgradeObservation & {
    nodeId: string;
    version: string;
    authEpoch: number | null;
    reported: boolean;
};
type Hooks = {
    sample(): Snapshot;
    activate(): Promise<void>;
    quiesce(): Promise<void>;
};
/** Only the host can replace the gate. A restarted draining process cannot attest to the previous process's work. */
export declare class UpgradeControl {
    #private;
    constructor(file: string);
    get serving(): boolean;
    start(hooks: Hooks, port?: number): Promise<string | import("net").AddressInfo | null>;
    close(): void;
    private activate;
    private drain;
    private run;
    private handle;
}
export {};
