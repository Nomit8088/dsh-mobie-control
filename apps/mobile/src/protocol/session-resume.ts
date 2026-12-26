import { sha256 } from "@noble/hashes/sha2.js";
import {
  CAP_SESSION_RESUME, sessionResumeInput, toHex, utf8,
  type MethodValueMap, type SessionRecord, type SessionSnapshot,
} from "@dsh-mobile/protocol";

/** Bind the offer and the reply to the same authorized session's original opening window. */
export function prepareSessionResume(caps: readonly string[], sessionId: string, records?: readonly SessionRecord[]) {
  const digest = (rows: readonly SessionRecord[]) => toHex(sha256(utf8(sessionResumeInput(sessionId, rows))));
  const resume = records?.length && caps.includes(CAP_SESSION_RESUME)
    ? { count: records.length, digest: digest(records) } : undefined;
  return {
    args: resume ? { resume } : {},
    restore(response: MethodValueMap["session/subscribe"]): SessionSnapshot | undefined {
      if (response?.resumedDigest === undefined) return response?.snapshot;
      if (!resume || !records || !Array.isArray(response.snapshot?.records)) return undefined;
      const merged = [...records, ...response.snapshot.records];
      if (digest(merged) !== response.resumedDigest) return undefined;
      return { ...response.snapshot, records: merged };
    },
  };
}
