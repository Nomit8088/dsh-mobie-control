export declare const GOAL_MAX_OBJECTIVE_CHARS = 32000;
export interface GoalRef {
    id: string;
    revision: number;
}
export type GoalPhase = "active" | "paused" | "blocked" | "complete";
export type GoalActivation = "armed" | "disarmed";
export interface GoalSnapshot extends GoalRef {
    objective: string;
    phase: GoalPhase;
    maxGoalRounds: number;
    blockedReason?: {
        code: string;
        message: string;
    };
}
/** Durable `goal` projection: activation is deliberately absent. */
export interface GoalProjection {
    goal: GoalSnapshot;
    roundsStarted: number;
    createdAt: number;
    updatedAt: number;
}
/** Direct service view, flattened by the Host and carrying current activation. */
export interface GoalView extends GoalSnapshot {
    roundsStarted: number;
    createdAt: number;
    updatedAt: number;
    activation: GoalActivation;
}
export type SessionGoalAction = {
    kind: "edit";
    objective?: string;
    maxGoalRounds?: number;
} | {
    kind: "pause" | "resume" | "clear";
};
export interface SessionGoalUpdateArgs {
    sessionId: string;
    ref: GoalRef;
    action: SessionGoalAction;
}
export interface SessionGoalValue {
    /** Null is an authoritative absence, never an unavailable/error result. */
    goal: GoalView | null;
    /** Clear preserves history and returns the next-revision tombstone. */
    cleared?: GoalRef;
}
/** Validate the full request before any Agent lookup or durable mutation. */
export declare function parseSessionGoalUpdateArgs(value: unknown): SessionGoalUpdateArgs;
