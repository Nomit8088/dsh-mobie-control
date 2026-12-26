/** Optional Goal management. Durable projections and live activation are distinct. */
import { BridgeError } from "./errors.js";
export const GOAL_MAX_OBJECTIVE_CHARS = 32_000;
function object(value) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
        throw new BridgeError("goal/invalid-params");
    return value;
}
function identifier(value) {
    if (typeof value !== "string" || value.length === 0 || value.length > 256 || value.trim() !== value || /[\u0000-\u001f\u007f]/.test(value))
        throw new BridgeError("goal/invalid-params");
    return value;
}
/** Validate the full request before any Agent lookup or durable mutation. */
export function parseSessionGoalUpdateArgs(value) {
    const args = object(value), ref = object(args.ref), action = object(args.action);
    const sessionId = identifier(args.sessionId), id = identifier(ref.id);
    if (typeof ref.revision !== "number" || !Number.isSafeInteger(ref.revision) || ref.revision < 1)
        throw new BridgeError("goal/invalid-params");
    if (Object.keys(args).some(key => !["sessionId", "ref", "action"].includes(key)) || Object.keys(ref).some(key => !["id", "revision"].includes(key)))
        throw new BridgeError("goal/invalid-params");
    if (action.kind === "edit") {
        if (Object.keys(action).some(key => !["kind", "objective", "maxGoalRounds"].includes(key)) || action.objective === undefined && action.maxGoalRounds === undefined)
            throw new BridgeError("goal/invalid-params");
        if (action.objective !== undefined && (typeof action.objective !== "string" || action.objective.trim().length === 0 || action.objective.length > GOAL_MAX_OBJECTIVE_CHARS))
            throw new BridgeError("goal/invalid-params");
        if (action.maxGoalRounds !== undefined && (typeof action.maxGoalRounds !== "number" || !Number.isSafeInteger(action.maxGoalRounds) || action.maxGoalRounds < 1))
            throw new BridgeError("goal/invalid-params");
        return { sessionId, ref: { id, revision: ref.revision }, action: { kind: "edit", ...(action.objective === undefined ? {} : { objective: action.objective }), ...(action.maxGoalRounds === undefined ? {} : { maxGoalRounds: action.maxGoalRounds }) } };
    }
    if (!["pause", "resume", "clear"].includes(String(action.kind)) || Object.keys(action).length !== 1)
        throw new BridgeError("goal/invalid-params");
    return { sessionId, ref: { id, revision: ref.revision }, action: { kind: action.kind } };
}
