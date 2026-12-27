import { type HostNotificationEvent, type NotificationSubscribeArgs, type NotificationSubscribeValue } from "@dsh-mobile/protocol";
import type { MobileSink } from "./sessions.ts";
interface NotificationSink extends MobileSink {
    readonly negotiatedCapabilities?: readonly string[];
}
export interface ScopedNotificationRecipient {
    key: string;
    accountId: string;
    /** Current recipient grant generation, valid even between socket connections. */
    sessionVersion(sessionId: string): string | null;
}
interface Options {
    hostBootId: string;
    hostId?: string;
    onLiveTurn?(event: HostNotificationEvent): void;
    authorize(connection: NotificationSink): boolean;
    isScoped?(connection: NotificationSink): boolean;
    authorizeSession?(connection: NotificationSink, sessionId: string): boolean;
    scopedRecipient?(connection: NotificationSink): ScopedNotificationRecipient | undefined;
    workspaceIdForSession?(id: string): string | undefined;
    capacity?: number;
}
export declare class NotificationService {
    private sequence;
    private readonly ring;
    private readonly subscribers;
    private readonly scopedConnections;
    private readonly scopedRecipients;
    private readonly seen;
    private stopped;
    private readonly capacity;
    private readonly options;
    constructor(options: Options);
    private cursor;
    private usesScopedNotifications;
    private mayRead;
    private sessionVersion;
    private subscribeScoped;
    subscribe(connection: NotificationSink, args: NotificationSubscribeArgs): NotificationSubscribeValue;
    unsubscribe(id: string, forgetReplay?: boolean): void;
    private removeFromReplay;
    retireSession(connectionId: string, sessionId: string): void;
    retireRecipientSession(accountId: string, sessionId: string): void;
    retireDeletedSession(sessionId: string): void;
    dispose(): void;
    private publishScoped;
    onSessionEvent(input: unknown, raw: unknown): void;
}
export {};
