/** mobile/v2 error codes and wire error envelopes (docs/shared/protocol.md §4.3). */
export interface WireError {
    code: string;
    message: string;
    retryable: boolean;
    details?: Record<string, unknown>;
    traceId?: string;
}
interface ErrorDefinition {
    retryable: boolean;
    message: string;
}
/** Every code the bridge may emit; keep in sync with protocol.md §4.3. */
export declare const ERROR_DEFINITIONS: Record<string, ErrorDefinition>;
export type ErrorCode = keyof typeof ERROR_DEFINITIONS;
export declare class BridgeError extends Error {
    readonly code: string;
    readonly retryable: boolean;
    readonly details?: Record<string, unknown>;
    readonly traceId?: string;
    constructor(code: string, message?: string, details?: Record<string, unknown>, traceId?: string);
    toWire(): WireError;
}
/** Normalize any thrown value into a wire error; unknown failures become internal/bridge-error. */
export declare function toWireError(error: unknown, code?: string): WireError;
/** Errors that end the connection with an error frame followed by bye (protocol.md §4.1). */
export declare const FATAL_CODES: Set<string>;
export {};
