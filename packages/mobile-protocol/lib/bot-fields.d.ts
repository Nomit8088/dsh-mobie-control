export declare function exact<T>(value: unknown, fields: {
    [K in keyof T]-?: (value: unknown) => value is T[K];
}): value is T;
export declare function actionOf(value: unknown): unknown;
export declare const ID_TOKEN_RE: RegExp;
export declare const literal: <T extends string | number | boolean>(expected: T) => (value: unknown) => value is T;
export declare const bool: (value: unknown) => value is boolean;
export declare const positiveInt: (value: unknown) => value is number;
export { positiveInt as revision };
export declare const attemptId: (value: unknown) => value is string;
export type ConnectionAttemptState = "pending" | "connected" | "failed" | "expired" | "cancelled";
export declare const attemptState: (value: unknown) => value is ConnectionAttemptState;
export declare const connectionState: (value: unknown) => value is "connected" | "reauthorize";
export declare const isSha256Hex: (v: unknown) => boolean;
export declare const isBotReviewerKey: (v: unknown) => v is string;
export declare const isBotReviewReference: (v: unknown) => v is string;
export declare const isModelId: (v: unknown) => boolean;
