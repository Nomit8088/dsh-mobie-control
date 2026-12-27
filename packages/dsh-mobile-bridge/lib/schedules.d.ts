/** RC1 catalogs are host-wide. A task id proves neither a delivery's Session nor the mobile CAS conditions. */
export declare class ScheduleService {
    readonly readAvailable = false;
    readonly historyAvailable = false;
    readonly updateAvailable = false;
    readonly deleteAvailable = false;
    readonly pauseAvailable = false;
    readonly resumeAvailable = false;
    readonly runAvailable = false;
    catalog(input?: unknown): Promise<never>;
    get(input: unknown): Promise<never>;
    history(input: unknown): Promise<never>;
    update(input: unknown): Promise<never>;
    delete(input: unknown): Promise<never>;
    pause(input: unknown): Promise<never>;
    resume(input: unknown): Promise<never>;
    run(input: unknown): Promise<never>;
}
