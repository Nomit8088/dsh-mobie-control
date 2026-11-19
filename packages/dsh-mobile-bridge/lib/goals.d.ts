/** Adapter for the optional local ctx.goals service, using exact live Agents and CAS refs. */
import { BridgeError, type SessionGoalUpdateArgs, type SessionGoalValue } from "@dsh-mobile/protocol";
interface GoalContext {
    get(name: string): unknown;
}
interface GoalController {
    resolveAgent(sessionId: string): Promise<unknown>;
}
export declare function mapGoalError(error: unknown): BridgeError;
export declare class GoalService {
    private readonly ctx;
    private readonly controller;
    constructor(ctx: GoalContext, controller: GoalController);
    private host;
    get readAvailable(): boolean;
    get updateAvailable(): boolean;
    private agent;
    get(request: {
        sessionId: string;
    }): Promise<SessionGoalValue>;
    update(input: SessionGoalUpdateArgs, authorize?: () => void): Promise<SessionGoalValue>;
}
export {};
