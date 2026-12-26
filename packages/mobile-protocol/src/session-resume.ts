import type { SessionRecord } from "./methods.ts";
import { platformExact } from "./platform.ts";

export const CAP_SESSION_RESUME = "session/subscribe-resume/v1" as const;

/** A hint for one fresh subscription. Only the durable record prefix may be omitted. */
export interface SessionResume {
  count: number;
  digest: string;
}

export function isSessionResume(value: unknown): value is SessionResume {
  return platformExact(value, {
    count: n => typeof n === "number" && Number.isSafeInteger(n) && n > 0,
    digest: s => typeof s === "string" && /^[0-9a-f]{64}$/.test(s),
  });
}

/** SHA-256 over this UTF-8 wire JSON. Preserve record order, clipping flags and opaque event fields. */
export function sessionResumeInput(sessionId: string, records: readonly SessionRecord[]): string {
  return JSON.stringify([CAP_SESSION_RESUME, sessionId, records]);
}
