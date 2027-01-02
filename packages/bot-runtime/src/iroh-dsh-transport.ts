/**
 * Bot Runtime -> DSH Bridge iroh QUIC dialer (`cetus/bot-dsh/v1`).
 *
 * Implements the exact `DshSocket` / `DshDialer` contract over `cetus-iroh`
 * so Bot Runtime can dispatch to DSH hosts over iroh QUIC P2P + domestic Relay
 * without Tailscale or `dsh-tailnet-relay.mjs`.
 */
import { addAbortListener } from "node:events";
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  IROH_ALPN_BOT_DSH_V1,
  IROH_IDLE_TIMEOUT_MS,
  IROH_KEEPALIVE_INTERVAL_MS,
  isIrohEndpointId,
  type IrohEndpointDescriptor,
} from "@dsh-mobile/protocol";
import type { DshSocket } from "./dsh-transport.ts";

interface IrohNodeLike {
  readonly endpointId: string;
  connect(
    remoteEndpointId: string,
    alpn: string,
    options?: { relayUrl?: string; directAddrs?: string[] },
  ): Promise<{ connId: number; remoteEndpointId: string }>;
  sendText(connId: number, text: string): void;
  closeConnection(connId: number, code?: number, reason?: string): void;
  shutdown(): Promise<void>;
}

export interface IrohDshDialerOptions {
  readonly stateDir?: string;
  readonly relayUrl?: string;
  readonly startNode?: (
    cfg: { stateDir?: string; relayUrl?: string; alpns: string[]; keepaliveSecs: number; idleTimeoutSecs: number },
    onEvent: (ev: { type: string; connId: number; text?: string; reason?: string }) => void,
  ) => Promise<IrohNodeLike>;
}

export class IrohDshDialerPool {
  private readonly opts: IrohDshDialerOptions;
  private node: IrohNodeLike | null = null;
  private readonly listeners = new Map<number, { onText: (text: string) => void; onClose: (reason: string) => void }>();

  constructor(opts: IrohDshDialerOptions = {}) {
    this.opts = opts;
  }

  async ensureStarted(): Promise<IrohNodeLike> {
    if (this.node) return this.node;
    const startFn = this.opts.startNode ?? (async (cfg, onEv) => {
      const candidates = [
        new URL("../cetus-iroh/index.mjs", import.meta.url),
        new URL("../../cetus-iroh/index.mjs", import.meta.url),
      ];
      const chosen = candidates.find((u) => existsSync(fileURLToPath(u)));
      const specifier = chosen ? pathToFileURL(fileURLToPath(chosen)).href : "../../cetus-iroh/index.mjs";
      const mod = (await import(specifier)) as { IrohNode: { start: (c: unknown, cb: (ev: never) => void) => Promise<IrohNodeLike> } };
      return mod.IrohNode.start(cfg, onEv as never);
    });
    this.node = await startFn(
      {
        ...(this.opts.stateDir && { stateDir: this.opts.stateDir }),
        ...(this.opts.relayUrl && { relayUrl: this.opts.relayUrl }),
        alpns: [],
        keepaliveSecs: Math.round(IROH_KEEPALIVE_INTERVAL_MS / 1000),
        idleTimeoutSecs: Math.round(IROH_IDLE_TIMEOUT_MS / 1000),
      },
      (ev) => {
        const sub = this.listeners.get(ev.connId);
        if (!sub) return;
        if (ev.type === "text" && typeof ev.text === "string") sub.onText(ev.text);
        else if (ev.type === "closed") sub.onClose(ev.reason ?? "closed");
      },
    );
    return this.node;
  }

  async dial(target: IrohEndpointDescriptor, signal: AbortSignal): Promise<DshSocket> {
    if (!isIrohEndpointId(target.endpointId)) {
      throw new Error("Invalid iroh EndpointId for DSH dispatch");
    }
    signal.throwIfAborted();
    const node = await this.ensureStarted();
    const conn = await node.connect(target.endpointId, IROH_ALPN_BOT_DSH_V1, {
      ...(target.relayUrl ? { relayUrl: target.relayUrl } : this.opts.relayUrl ? { relayUrl: this.opts.relayUrl } : {}),
      ...(target.directAddrs ? { directAddrs: [...target.directAddrs] } : {}),
    });

    const queue: string[] = [];
    let closed = false;
    let closeError: Error | null = null;
    let waiter: { resolve: (text: string) => void; reject: (err: Error) => void } | null = null;

    const finishClose = (reason: string) => {
      if (closed) return;
      closed = true;
      closeError = new Error(`iroh DSH socket closed: ${reason}`);
      this.listeners.delete(conn.connId);
      if (waiter) {
        const w = waiter;
        waiter = null;
        w.reject(closeError);
      }
    };

    this.listeners.set(conn.connId, {
      onText(text) {
        if (waiter) {
          const w = waiter;
          waiter = null;
          w.resolve(text);
        } else {
          queue.push(text);
        }
      },
      onClose: finishClose,
    });

    const abortSub = addAbortListener(signal, () => {
      node.closeConnection(conn.connId, 1000, "aborted");
      finishClose("aborted");
    });

    return {
      observeAdvertised: true,
      workObserveAdvertised: true,
      workDetailAdvertised: true,
      timelineAdvertised: true,
      configAdvertised: true,
      knowledgeAdvertised: true,
      dispatchWatchAdvertised: true,
      send(text: string) {
        if (closed) throw closeError ?? new Error("iroh DSH socket closed");
        node.sendText(conn.connId, text);
      },
      next(readSignal: AbortSignal): Promise<string> {
        if (queue.length > 0) return Promise.resolve(queue.shift()!);
        if (closed) return Promise.reject(closeError ?? new Error("iroh DSH socket closed"));
        if (readSignal.aborted) return Promise.reject(readSignal.reason ?? new Error("aborted"));
        return new Promise<string>((resolve, reject) => {
          const readSub = addAbortListener(readSignal, () => {
            if (waiter?.resolve === resolve) waiter = null;
            node.closeConnection(conn.connId, 1000, "read_aborted");
            finishClose("read_aborted");
            reject(readSignal.reason instanceof Error ? readSignal.reason : new Error("read aborted"));
          });
          waiter = {
            resolve(text) {
              readSub[Symbol.dispose]();
              resolve(text);
            },
            reject(err) {
              readSub[Symbol.dispose]();
              reject(err);
            },
          };
        });
      },
      close() {
        abortSub[Symbol.dispose]();
        node.closeConnection(conn.connId, 1000, "closed");
        finishClose("closed");
      },
    };
  }

  async shutdown(): Promise<void> {
    const node = this.node;
    this.node = null;
    this.listeners.clear();
    if (node) await node.shutdown();
  }
}
