import { platformExact } from "./platform.js";
export const CAP_SESSION_RESUME = "session/subscribe-resume/v1";
export function isSessionResume(value) {
    return platformExact(value, {
        count: n => typeof n === "number" && Number.isSafeInteger(n) && n > 0,
        digest: s => typeof s === "string" && /^[0-9a-f]{64}$/.test(s),
    });
}
/** SHA-256 over this UTF-8 wire JSON. Preserve record order, clipping flags and opaque event fields. */
export function sessionResumeInput(sessionId, records) {
    return JSON.stringify([CAP_SESSION_RESUME, sessionId, records]);
}
