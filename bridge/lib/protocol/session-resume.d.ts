import type { SessionRecord } from "./methods.ts";
export declare const CAP_SESSION_RESUME: "session/subscribe-resume/v1";
/** A hint for one fresh subscription. Only the durable record prefix may be omitted. */
export interface SessionResume {
    count: number;
    digest: string;
}
export declare function isSessionResume(value: unknown): value is SessionResume;
/** SHA-256 over this UTF-8 wire JSON. Preserve record order, clipping flags and opaque event fields. */
export declare function sessionResumeInput(sessionId: string, records: readonly SessionRecord[]): string;
