/** Negotiated only on a successful authenticated HTTP control response. */
export declare const CONTROL_STREAM_PATH = "/api/v1/bridge/control-stream";
export declare const CONTROL_STREAM_HEADER = "x-cetus-control-stream";
export declare const CONTROL_STREAM_VERSION = "cetus.control.v1";
export declare const CONTROL_STREAM_HELLO: Readonly<{
    protocol: "cetus.control.v1";
}>;
export declare const CONTROL_STREAM_WAIT_MS = 12000;
export declare const CONTROL_STREAM_MAX_BYTES: number;
export interface ControlStreamRead {
    seq: number;
    afterCursor: number;
    reconcileOperationIds: string[];
    waitMs: number;
}
export declare function isControlStreamRead(value: unknown, expected: number): value is ControlStreamRead;
/** Check the envelope here. Both transports use the same policy, checkpoint and delivery validators. */
export declare function isControlStreamReply(value: unknown, expected: number): value is {
    seq: number;
    poll: unknown;
};
