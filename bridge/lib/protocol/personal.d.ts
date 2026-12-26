export declare const BOT_CAP_PERSONAL: "bot/v1/personal";
export interface PersonalTarget {
    hostId: string;
    sessionId: string;
}
export type PersonalAction = {
    action: 'list' | 'pause' | 'resume' | 'clear' | 'stop';
} | {
    action: 'enqueue';
    id: string;
    text: string;
} | {
    action: 'edit';
    id: string;
    text: string;
} | {
    action: 'remove';
    id: string;
};
export type PersonalRequest = PersonalTarget & PersonalAction & {
    revision?: number;
};
export interface PersonalView extends PersonalTarget {
    revision: number;
    paused: boolean;
    state?: PersonalState;
    reason: string;
    items: readonly {
        id: string;
        text: string;
        state: 'waiting' | 'sending' | 'accepted' | 'unknown';
    }[];
}
export type PersonalState = 'idle' | 'running' | 'waiting' | 'completed' | 'stopped' | 'failed' | 'unknown' | 'conflict';
export interface PersonalObservation {
    state: PersonalState;
    nativePending: boolean;
    requestId?: string;
    completedId?: string;
    endedId?: string;
    /** Last abnormal end remains visible even when a later native turn completed between polls. */
    interruption?: string;
    location?: string;
    cursor: string;
}
export type PersonalHostRequest = {
    botId: string;
} & ({
    action: 'observe';
    sessionId: string;
    requestId?: string;
    view?: PersonalView;
    ack?: string;
} | {
    action: 'send';
    sessionId: string;
    requestId: string;
    text: string;
    cursor: string;
} | {
    action: 'stop';
    sessionId: string;
    cursor: string;
} | {
    action: 'discover';
} | {
    action: 'open';
    workspaceId: string;
    requestId: string;
} | {
    action: 'workspace';
    mode: 'register' | 'create' | 'worktree';
    name: string;
    workspaceId?: string;
});
export type PersonalHostReply = {
    observation: PersonalObservation;
    command?: {
        id: string;
        request: PersonalRequest;
    };
} | {
    personal: true;
    defaultWorkspaceId?: string;
} | {
    accepted: true;
} | {
    workspaceId: string;
    sessionId?: string;
};
export declare const parsePersonalRequest: (v: unknown) => PersonalRequest | null;
export declare const parsePersonalView: (v: unknown) => PersonalView | null;
export declare const parsePersonalHostRequest: (raw: unknown) => PersonalHostRequest | null;
export declare const parsePersonalHostReply: (raw: unknown) => PersonalHostReply | null;
