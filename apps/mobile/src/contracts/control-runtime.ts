/** Bootstrap-owned boundary between the authenticated socket and phone authority. */
import type { DeviceControlEventFrame, DeviceControlMethod } from "@dsh-mobile/protocol";

export interface ControlConnectionIdentity {
  sourceId: string;
  hostId: string;
  bindingId: string;
  hostBootId: string;
  connectionId: string;
  generation: number;
  deviceId: string;
  authLeaseExpiresAt: number;
}
export interface ControlConnectionRuntime {
  rpc(method: DeviceControlMethod, args: Record<string, unknown>): Promise<unknown>;
  subscribe(listener: (event: DeviceControlEventFrame) => void): () => void;
  /** Invalidates the caller synchronously before any asynchronous cleanup. */
  disconnect(): void | Promise<void>;
}
export interface DeviceControlRuntime {
  connect(identity: ControlConnectionIdentity): Promise<ControlConnectionRuntime>;
}
