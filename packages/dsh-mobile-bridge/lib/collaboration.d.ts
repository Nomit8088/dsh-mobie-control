import { type SessionTimelineOverviewItem, type SessionActivitySendValue, type SessionTimelineValue, type DshTimelineBinding, type DshTimelineLocateBinding, type DshTimelineLocateReply, type DshTimelineSummary } from "@dsh-mobile/protocol";
import type { ActivityService, CaptureSubagent } from "./activity.ts";
import type { SessionControllerLike } from "./sessions.ts";
export declare const collaborationMethods: readonly ["session/timeline/get", "session/timeline/overview/get", "session/timeline/update", "session/team/get", "session/team/update", "session/activity/send"];
interface RequestScope {
    authorize(): void;
    archived(id: string): boolean;
    canRead?(sessionId: string): boolean;
    accountId: string;
    signal: AbortSignal;
    captureBlankTeamRead?: () => Promise<void>;
    captureSubagent?: CaptureSubagent;
    verifyTimelineBinding?: (binding: Record<string, unknown>) => void;
}
export declare class CollaborationService {
    private readonly controller;
    private readonly get;
    private readonly activity;
    private readonly budget;
    private readonly log?;
    private readonly writes;
    constructor(controller: SessionControllerLike, get: (name: string) => unknown, activity: ActivityService, maxBytes?: number, log?: (level: "info" | "warn" | "error", message: string) => void);
    supports(method: string): boolean;
    private timelineView;
    readTimelineSummary(args: {
        sessionId: string;
        taskId: string;
        attemptId: string;
        treeId: string;
        binding?: DshTimelineBinding;
    }, scope: RequestScope): Promise<DshTimelineSummary>;
    locateTimeline(args: {
        sessionId: string;
        binding: DshTimelineLocateBinding;
    }, scope: RequestScope): Promise<DshTimelineLocateReply>;
    private once;
    /** Never resolveAgent here. A home read must not resume a cold session. */
    private overview;
    request(method: string, args: Record<string, unknown>, scope: RequestScope): Promise<SessionActivitySendValue | SessionTimelineValue | {
        items: SessionTimelineOverviewItem[];
    } | {
        sessionId: string;
        enabled: boolean;
    }>;
    private edit;
}
export {};
