/** Mobile transport budgets, never truncation of a Host record or its CAS snapshot. */
export declare const SCHEDULE_MAX_PROMPT_BYTES: number;
export declare const SCHEDULE_MAX_CATALOG_ENTRIES = 1000;
export declare const SCHEDULE_MAX_VALUE_BYTES: number;
export declare const SCHEDULE_CAPABILITIES: readonly ["schedule/read", "schedule/history", "schedule/update", "schedule/delete", "schedule/pause", "schedule/resume", "schedule/run"];
export type ScheduleCapability = typeof SCHEDULE_CAPABILITIES[number];
export type ScheduleStatus = "active" | "paused" | "inactive";
interface ScheduleBase {
    id: string;
    title: string;
    prompt: string;
    scheduledAt: string;
}
export type ScheduleRecord = ScheduleBase & ({
    kind: "after";
    afterSeconds: number;
} | {
    kind: "at";
} | {
    kind: "every";
    everySeconds: number;
} | {
    kind: "daily";
    time: string;
    timeZone: string;
} | {
    kind: "weekly";
    time: string;
    timeZone: string;
    weekdays: number[];
} | {
    kind: "cron";
    expression: string;
    timeZone: string;
});
export interface ScheduleDeliveryReceipt {
    scheduledAt: string;
    deliveredAt: string;
    messageId: string;
}
export interface ScheduleDeliveryRecord extends ScheduleDeliveryReceipt {
    prompt?: string;
}
export type ScheduleCatalogEntry = ScheduleRecord & {
    sessionId: string;
    status: ScheduleStatus;
    lastDelivery?: ScheduleDeliveryReceipt;
};
export interface ScheduleLocalAt {
    date: string;
    time: string;
    time_zone: string;
}
export interface ScheduleDailyInput {
    time: string;
    time_zone: string;
}
export type ScheduleTimingChange = {
    kind: "at";
    at: string | ScheduleLocalAt;
} | {
    kind: "every";
    every_seconds: number;
} | {
    kind: "daily";
    daily: ScheduleDailyInput;
} | {
    kind: "weekly";
    weekly: ScheduleDailyInput & {
        weekdays: number[];
    };
} | {
    kind: "cron";
    cron: {
        expression: string;
        time_zone: string;
    };
};
export interface ScheduleGetArgs {
    sessionId: string;
    id: string;
}
export interface ScheduleTransitionArgs extends ScheduleGetArgs {
    expected: ScheduleRecord;
    expectedStatus: ScheduleStatus;
}
export interface ScheduleUpdateArgs extends ScheduleTransitionArgs {
    title?: string;
    prompt?: string;
    change?: ScheduleTimingChange;
}
export type ScheduleDeleteArgs = ScheduleTransitionArgs;
export interface ScheduleRunArgs extends ScheduleTransitionArgs {
    requestId: string;
}
export interface ScheduleHistoryArgs extends ScheduleGetArgs {
    limit?: number;
    before?: string;
}
export interface ScheduleCatalogValue {
    schedules: ScheduleCatalogEntry[];
}
export interface ScheduleValue {
    schedule: ScheduleCatalogEntry;
}
export interface ScheduleHistoryValue {
    id: string;
    records: ScheduleDeliveryRecord[];
    earlierRecordsUnavailable: boolean;
    earlierRecordsPruned: boolean;
    retention: {
        days: number;
        records: number;
    };
    nextBefore?: string;
}
export interface ScheduleMethodArgsMap {
    "schedule/catalog": Record<string, never>;
    "schedule/get": ScheduleGetArgs;
    "schedule/history": ScheduleHistoryArgs;
    "schedule/update": ScheduleUpdateArgs;
    "schedule/delete": ScheduleDeleteArgs;
    "schedule/pause": ScheduleTransitionArgs;
    "schedule/resume": ScheduleTransitionArgs;
    "schedule/run": ScheduleRunArgs;
}
export interface ScheduleMethodValueMap {
    "schedule/catalog": ScheduleCatalogValue;
    "schedule/get": ScheduleValue;
    "schedule/history": ScheduleHistoryValue;
    "schedule/update": ScheduleValue;
    "schedule/delete": ScheduleDeleteValue;
    "schedule/pause": ScheduleTransitionValue;
    "schedule/resume": ScheduleTransitionValue;
    "schedule/run": ScheduleRunValue;
}
export interface ScheduleDeleteValue {
    id: string;
    deleted: true;
}
export interface ScheduleTransitionValue {
    id: string;
    changed: boolean;
    record: ScheduleRecord;
    status: ScheduleStatus;
}
/** accepted means durable inbox admission; unknown must never trigger a new requestId automatically. */
export type ScheduleRunValue = {
    id: string;
    requestId: string;
} & ({
    outcome: "accepted";
    messageId: string;
    deliveredAt: string;
} | {
    outcome: "unknown";
    messageId?: never;
    deliveredAt?: never;
});
/** Extract only the complete Host CAS record; catalog metadata never enters expected. */
export declare function scheduleRecordOf(value: unknown): ScheduleRecord;
export declare function parseScheduleCatalogArgs(value: unknown): Record<string, never>;
export declare function parseScheduleGetArgs(value: unknown): ScheduleGetArgs;
export declare function parseScheduleHistoryArgs(value: unknown): ScheduleHistoryArgs;
export declare function parseScheduleTransitionArgs(value: unknown): ScheduleTransitionArgs;
export declare const parseScheduleDeleteArgs: typeof parseScheduleTransitionArgs;
export declare function parseScheduleRunArgs(value: unknown): ScheduleRunArgs;
export declare function parseScheduleUpdateArgs(value: unknown): ScheduleUpdateArgs;
export declare function decodeScheduleEntry(value: unknown): ScheduleCatalogEntry;
export declare function decodeScheduleCatalogValue(value: unknown): ScheduleCatalogValue;
export declare function decodeScheduleValue(value: unknown): ScheduleValue;
export declare function decodeScheduleHistoryValue(value: unknown): ScheduleHistoryValue;
export declare function decodeScheduleDeleteValue(value: unknown): ScheduleDeleteValue;
export declare function decodeScheduleTransitionValue(value: unknown): ScheduleTransitionValue;
export declare function decodeScheduleRunValue(value: unknown): ScheduleRunValue;
export {};
