export type TimelinePriority = 'P0' | 'P1' | 'P2' | 'P3' | null;
export type TimelineTarget = {
    kind: 'tree';
    tree: string;
} | {
    kind: 'task';
    tree: string;
    task: string;
} | {
    kind: 'report';
    report: string;
};
export interface TimelineAnnotation {
    id: string;
    target: TimelineTarget;
    text: string;
    createdAt: number;
    reply: {
        text: string;
        createdAt: number;
    } | null;
    control?: {
        action: 'pause' | 'resume';
        delivery: 'sending' | 'accepted' | 'unknown';
        outcome: {
            status: 'applied' | 'completed' | 'unavailable' | 'answered' | 'superseded';
            at: number;
        } | null;
    };
}
export interface TimelineTask {
    id: string;
    parent: string | null;
    title: string;
    description: string;
    status: 'pending' | 'active' | 'paused' | 'blocked' | 'done' | 'retired';
    done: [number, number];
    timeShare: number;
    note: string;
    details: string;
    priority: TimelinePriority;
    createdAt: number;
    updatedAt: number;
}
export interface TimelineTree {
    id: string;
    title: string;
    description: string;
    tasks: TimelineTask[];
    createdAt: number;
}
export interface TimelineReport {
    id: string;
    level: number;
    start: number;
    end: number;
    children: string[];
    source: 'model' | 'no-activity';
    summary: {
        progress: string[];
        uncertainties: string[];
        userActions: string[];
    };
}
export interface SessionTimelineValue {
    notification?: 'accepted' | 'unknown';
    sessionId: string;
    enabled: boolean;
    activeTreeId: string | null;
    trees: TimelineTree[];
    annotations: TimelineAnnotation[];
    reports: TimelineReport[];
    error: string | null;
    periodsMs?: number[];
    truncated?: boolean;
}
/** Exclusive mobile/v3 read of already-loaded sessions. No reports, arguments or session paths. */
export declare const CAP_SESSION_TIMELINE_OVERVIEW: "session/timeline/overview/get";
export declare const TIMELINE_OVERVIEW_LIMIT = 20;
export interface SessionTimelineOverviewArgs {
    sessionIds: string[];
}
export interface SessionTimelineOverviewItem {
    sessionId: string;
    treeId: string;
    step: string;
    status: 'active' | 'pending' | 'paused' | 'blocked';
    progressBps: number;
    completed: number;
    total: number;
}
/** Missing entries have no available measurement. A completed tree alone cannot establish a successful outcome. */
export interface SessionTimelineOverviewValue {
    items: SessionTimelineOverviewItem[];
}
export type TimelineAction = {
    action: 'annotate';
    target: TimelineTarget;
    text: string;
} | {
    action: 'control';
    target: Exclude<TimelineTarget, {
        kind: 'report';
    }>;
    intent: 'pause' | 'resume';
    text: string;
} | {
    action: 'priority';
    tree: string;
    task: string;
    priority: TimelinePriority;
};
export interface SessionTeamValue {
    sessionId: string;
    enabled: boolean;
}
export interface SessionActivitySendValue {
    sessionId: string;
    childSessionId: string;
    messageId: string;
}
export declare const MAX_SUBAGENT_TEXT = 16000;
interface SessionWrite {
    sessionId: string;
    operationId: string;
}
export type SessionTimelineUpdateArgs = SessionWrite & TimelineAction;
export interface SessionTeamUpdateArgs extends SessionWrite {
    enabled: boolean;
}
export interface SessionActivitySendArgs extends SessionWrite {
    childSessionId: string;
    text: string;
}
export declare function isSessionTimelineOverviewArgs(v: unknown): v is SessionTimelineOverviewArgs;
export declare function isSessionTimelineOverviewValue(v: unknown, requested: readonly string[]): v is SessionTimelineOverviewValue;
export declare function isTimelineAction(v: unknown): v is TimelineAction;
export declare function isSessionTimelineUpdateArgs(v: unknown): v is SessionTimelineUpdateArgs;
export declare function isSessionTeamUpdateArgs(v: unknown): v is SessionTeamUpdateArgs;
export declare function isSessionActivitySendArgs(v: unknown): v is SessionActivitySendArgs;
export declare function isSessionActivitySendValue(v: unknown): v is SessionActivitySendValue;
export declare function isSessionTeamValue(v: unknown): v is SessionTeamValue;
export declare function isSessionTimelineValue(v: unknown): v is SessionTimelineValue;
export {};
