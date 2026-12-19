import { isPlatformBase64url, platformExact, platformInteger } from './platform.ts';

/** Negotiated only on a successful authenticated HTTP control response. */
export const CONTROL_STREAM_PATH = '/api/v1/bridge/control-stream';
export const CONTROL_STREAM_HEADER = 'x-cetus-control-stream';
export const CONTROL_STREAM_VERSION = 'cetus.control.v1';
export const CONTROL_STREAM_HELLO = Object.freeze({ protocol: CONTROL_STREAM_VERSION });
export const CONTROL_STREAM_WAIT_MS = 12_000;
export const CONTROL_STREAM_MAX_BYTES = 2 * 1024 * 1024;

export interface ControlStreamRead {
  seq: number;
  afterCursor: number;
  reconcileOperationIds: string[];
  waitMs: number;
}

export function isControlStreamRead(value: unknown, expected: number): value is ControlStreamRead {
  return platformExact(value, {
    seq: n => platformInteger(n) && n === expected && expected > 0,
    afterCursor: platformInteger,
    reconcileOperationIds: ids => Array.isArray(ids) && ids.length <= 16 && new Set(ids).size === ids.length
      && ids.every(id => typeof id === 'string' && id.startsWith('op_') && isPlatformBase64url(id.slice(3), 16)),
    waitMs: n => typeof n === 'number' && platformInteger(n) && n <= CONTROL_STREAM_WAIT_MS,
  });
}

/** Check the envelope here. Both transports use the same policy, checkpoint and delivery validators. */
export function isControlStreamReply(value: unknown, expected: number): value is { seq: number; poll: unknown } {
  return platformExact(value, {
    seq: n => platformInteger(n) && n === expected && expected > 0,
    poll: result => {
      if (!result || typeof result !== 'object') return false;
      const p = result as Record<string, unknown>;
      return platformInteger(p.controlCursor) && platformInteger(p.desiredRevision) && platformInteger(p.appliedRevision)
        && Array.isArray(p.deliveries) && p.deliveries.length <= 1 && Array.isArray(p.reconciliation) && p.reconciliation.length <= 16;
    },
  });
}
