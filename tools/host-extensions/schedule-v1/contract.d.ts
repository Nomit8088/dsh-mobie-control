// Appended to the upstream types declaration by the version-locked installer.
export type ScheduleStatus = 'active' | 'inactive' | 'paused';
export interface ScheduleExtensionCapabilities {
    readonly version: 1;
    readonly pause: true;
    readonly resume: true;
    readonly run: true;
}
export interface ScheduleControlRequest extends ScheduleDeleteRequest {
    readonly expected: ScheduleRecord;
    readonly expectedStatus: ScheduleStatus;
}
export interface ScheduleRunRequest extends ScheduleControlRequest {
    readonly requestId: string;
}
export interface ScheduleControlError {
    readonly id?: ScheduleId;
    readonly code: 'schedule_not_found' | 'schedule_conflict' | 'schedule_ended' | 'subagent_session' | 'request_conflict' | 'run_limit_reached' | 'invalid_request';
    readonly message?: string;
}
export type ScheduleControlResult = {
    readonly id: ScheduleId;
    readonly changed: boolean;
    readonly record: ScheduleRecord;
    readonly status: ScheduleStatus;
} | ScheduleControlError;
export type ScheduleRunResult = {
    readonly id: ScheduleId;
    readonly requestId: string;
    readonly outcome: 'accepted';
    readonly messageId: MessageId;
    readonly deliveredAt: string;
} | {
    readonly id: ScheduleId;
    readonly requestId: string;
    readonly outcome: 'unknown';
} | ScheduleControlError;
export interface ScheduleRunLedgerEntry {
    readonly requestId: string;
    readonly expected: string;
    readonly expectedStatus: ScheduleStatus;
    readonly outcome: 'accepted' | 'unknown';
    readonly messageId?: string;
    readonly deliveredAt?: string;
}
