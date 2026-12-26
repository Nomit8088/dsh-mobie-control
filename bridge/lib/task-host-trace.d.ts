import type { CordisEventTrace, CordisSessionEventLike, CordisUserMessageLike, TaskSessionLike } from "./task-cordis-host.ts";
export declare function snapshotTaskSession(session: TaskSessionLike, sessionId: string): readonly CordisSessionEventLike[] | undefined;
interface ExpectedFile {
    digest: string;
    bytes: number;
}
export declare function matchesTaskInput(message: CordisUserMessageLike, requestId: string, textDigest: string, files?: readonly ExpectedFile[]): boolean;
/** A claim by itself is not a recording. Only a unique queue → claim → user/message chain can finish. */
export declare function traceTaskInput(events: readonly CordisSessionEventLike[], requestId: string, textDigest: string, inherited?: number, files?: readonly ExpectedFile[]): CordisEventTrace;
export declare function traceTaskInput(events: readonly CordisSessionEventLike[], requestId: string, textDigest: string, inherited: number | undefined, files: readonly ExpectedFile[], channel: 'personal'): CordisEventTrace | {
    status: 'claimed';
};
export {};
