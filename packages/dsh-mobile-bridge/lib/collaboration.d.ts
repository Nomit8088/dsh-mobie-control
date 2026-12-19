import { type SessionActivitySendValue, type SessionTimelineValue } from "@dsh-mobile/protocol";
import type { ActivityService } from "./activity.ts";
import type { SessionControllerLike } from "./sessions.ts";
export declare const collaborationMethods: readonly ["session/timeline/get", "session/timeline/update", "session/team/get", "session/team/update", "session/activity/send"];
interface RequestScope {
    authorize(): void;
    archived(id: string): boolean;
    accountId: string;
    signal: AbortSignal;
}
export declare class CollaborationService {
    private readonly controller;
    private readonly get;
    private readonly activity;
    private readonly budget;
    private readonly writes;
    constructor(controller: SessionControllerLike, get: (name: string) => unknown, activity: ActivityService, maxBytes?: number);
    supports(method: string): boolean;
    private once;
    request(method: string, args: Record<string, unknown>, scope: RequestScope): Promise<SessionActivitySendValue | SessionTimelineValue | {
        sessionId: string;
        enabled: boolean;
    }>;
    private edit;
}
export {};
