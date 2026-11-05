/** Optional Host schedule adapter. No local clock, scheduler, replay, or guessed Host methods. */
import { BridgeError, type ScheduleCatalogValue, type ScheduleValue, type ScheduleHistoryValue, type ScheduleDeleteValue, type ScheduleTransitionValue, type ScheduleRunValue } from "@dsh-mobile/protocol";
interface ScheduleContext {
    get(name: string): unknown;
}
/** Exported for regression coverage; raw Host messages never cross the mobile boundary. */
export declare function mapScheduleError(error: unknown, mutation?: boolean): BridgeError;
export declare class ScheduleService {
    private readonly ctx;
    constructor(ctx: ScheduleContext);
    private host;
    private extension;
    get readAvailable(): boolean;
    get historyAvailable(): boolean;
    get updateAvailable(): boolean;
    /** Legacy delete cannot atomically compare the observed record and is never advertised. */
    get deleteAvailable(): boolean;
    get pauseAvailable(): boolean;
    get resumeAvailable(): boolean;
    get runAvailable(): boolean;
    catalog(input?: unknown): Promise<ScheduleCatalogValue>;
    get(input: unknown): Promise<ScheduleValue>;
    history(input: unknown): Promise<ScheduleHistoryValue>;
    update(input: unknown): Promise<ScheduleValue>;
    delete(input: unknown): Promise<ScheduleDeleteValue>;
    private transition;
    pause(input: unknown): Promise<ScheduleTransitionValue>;
    resume(input: unknown): Promise<ScheduleTransitionValue>;
    run(input: unknown): Promise<ScheduleRunValue>;
}
export {};
