import {
  DEFAULT_LIMITS,
  type MethodArgsMap,
  type MethodValueMap,
  type ReqFrame,
} from "@dsh-mobile/protocol";
import type { PinnedSocket } from "../contracts/transport.ts";

/** Shared business envelopes on an already accepted v3 connection. No dial or retry. */
export type PlatformBusinessMethod = "session/list" | "session/history" | "session/send" | "file/list";

export class PlatformBusinessRpcError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
    this.name = "PlatformBusinessRpcError";
  }
}

interface Pending {
  finish(error: PlatformBusinessRpcError | null, value?: unknown): void;
}

export function businessRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export class PlatformBusinessRpc {
  private requests = new Map<string, Pending>();
  private sequence = 0;
  private closed = false;
  private readonly socket: PinnedSocket;
  private readonly isCurrent: () => boolean;

  constructor(socket: PinnedSocket, isCurrent: () => boolean) {
    this.socket = socket;
    this.isCurrent = isCurrent;
  }

  request<M extends PlatformBusinessMethod>(method: M, args: MethodArgsMap[M]): Promise<MethodValueMap[M]> {
    if (this.closed || !this.isCurrent()) return Promise.reject(new PlatformBusinessRpcError("authority/unavailable"));
    if (this.requests.size >= DEFAULT_LIMITS.maxInFlight) return Promise.reject(new PlatformBusinessRpcError("transport/queue-full"));
    const id = "p" + (++this.sequence).toString(36);
    const frame: ReqFrame = { t: "req", id, method, args: { ...args } };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new PlatformBusinessRpcError("transport/request-timeout")), 15_000);
      const finish = (error: PlatformBusinessRpcError | null, value?: unknown) => {
        clearTimeout(timer);
        this.requests.delete(id);
        if (error !== null) reject(error);
        else resolve(value as MethodValueMap[M]);
      };
      this.requests.set(id, { finish });
      try {
        this.socket.send(JSON.stringify(frame));
      } catch {
        finish(new PlatformBusinessRpcError("authority/unavailable"));
      }
    });
  }

  receive(text: string): void {
    if (this.closed || !this.isCurrent()) return;
    let frame: Record<string, unknown> | undefined;
    try { frame = businessRecord(JSON.parse(text)); } catch { return; }
    if (frame?.t !== "res" || typeof frame.id !== "string") return;
    const pending = this.requests.get(frame.id);
    if (pending === undefined) return;
    if (frame.ok === true) pending.finish(null, frame.value);
    else {
      const code = frame.ok === false ? businessRecord(frame.error)?.code : undefined;
      pending.finish(new PlatformBusinessRpcError(typeof code === "string" ? code : "protocol/bad-frame"));
    }
  }

  close(): void {
    this.closed = true;
    for (const pending of this.requests.values()) pending.finish(new PlatformBusinessRpcError("authority/unavailable"));
  }
}
