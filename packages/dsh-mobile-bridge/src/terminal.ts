/**
 * DSH interactive terminal host adapter (CET-085).
 *
 * Lazily probes `terminalController`, `typertGateway`, and `connection` from
 * Cordis without adding them to `export const inject`, so DSH instances without
 * `@deepseek-ai/dsh-api-terminal-controller` load normally and withhold the
 * terminal capability.
 *
 * Lifecycle invariant:
 * - Detach, socket disconnect, revocation, or Bridge stop ONLY aborts the
 *   attach stream and disposes the connection's owner PeerScope. It NEVER calls
 *   `terminal/close` on DSH, preserving background PTYs for reconnect.
 * - Every RPC and push emission rechecks the caller's authorization fence.
 */
import { randomUUID } from "node:crypto";
import {
  BridgeError,
  DEFAULT_LIMITS,
  TERMINAL_LIMITS,
  chunkTerminalScreen,
  parseTerminalEnvironmentValue,
  parseTerminalHandBackValue,
  parseTerminalShellInfo,
  parseTerminalSummary,
  utf8,
  type TerminalAttachArgs,
  type TerminalAttachValue,
  type TerminalCloseArgs,
  type TerminalCloseReason,
  type TerminalCreateArgs,
  type TerminalCreateValue,
  type TerminalDetachArgs,
  type TerminalEnvironmentArgs,
  type TerminalEnvironmentValue,
  type TerminalEventFrame,
  type TerminalHandBackArgs,
  type TerminalHandBackValue,
  type TerminalInputArgs,
  type TerminalInputValue,
  type TerminalListArgs,
  type TerminalListValue,
  type TerminalRenameArgs,
  type TerminalResizeArgs,
  type TerminalResizeValue,
  type TerminalShellsArgs,
  type TerminalShellsValue,
  type TerminalSummary,
} from "@dsh-mobile/protocol";

// ---------------------------------------------------------------------------
// Structural contracts mirroring DSH 0.4.0-rc.1 terminal & typert services
// ---------------------------------------------------------------------------

export interface HostPeerLike {
  dispose(): void | Promise<void>;
}

export interface HostConnectionLike {
  createPeer(options: { principal: { kind: "owner" }; interactions: "none" }): HostPeerLike;
}

export interface HostTypertGatewayLike {
  invoke<T = unknown>(request: {
    namespace: string;
    method: string;
    args: Record<string, unknown>;
    peer: HostPeerLike;
    signal?: AbortSignal;
  }): Promise<T>;
  stream<T = unknown>(request: {
    namespace: string;
    method: string;
    args: Record<string, unknown>;
    uplink?: AsyncIterable<unknown>;
    peer: HostPeerLike;
    signal?: AbortSignal;
  }): Promise<AsyncIterable<T>> | AsyncIterable<T>;
}

export type HostTerminalDownlinkFrame =
  | { readonly type: "snapshot"; readonly sequence: number; readonly screen: string; readonly info: unknown; readonly writable: boolean }
  | { readonly type: "output"; readonly sequence: number; readonly data: string }
  | { readonly type: "state"; readonly info: unknown; readonly writable: boolean }
  | { readonly type: "ack"; readonly sequence: number; readonly refusal?: "read-only" | "not-running" };

export type HostTerminalUplinkFrame =
  | { readonly type: "write"; readonly sequence: number; readonly data: string; readonly typed?: boolean }
  | { readonly type: "resize"; readonly sequence: number; readonly cols: number; readonly rows: number };

export interface TerminalBridgeOptions {
  getService: <T>(name: string) => T | undefined;
  getConnection?: () => unknown;
  maxFrameBytes?: number;
  coalesceMs?: number;
  log?: (level: "info" | "warn" | "error", message: string) => void;
}

interface AsyncQueue<T> extends AsyncIterable<T> {
  push(item: T): void;
  end(): void;
}

function createAsyncQueue<T>(): AsyncQueue<T> {
  const buffer: T[] = [];
  let wake: (() => void) | undefined;
  let ended = false;
  return {
    push(item: T) {
      if (ended) return;
      buffer.push(item);
      if (wake) {
        const resolve = wake;
        wake = undefined;
        resolve();
      }
    },
    end() {
      if (ended) return;
      ended = true;
      if (wake) {
        const resolve = wake;
        wake = undefined;
        resolve();
      }
    },
    [Symbol.asyncIterator](): AsyncIterator<T> {
      return {
        async next(): Promise<IteratorResult<T>> {
          while (buffer.length === 0 && !ended) {
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
          }
          if (buffer.length > 0) {
            return { value: buffer.shift()!, done: false };
          }
          return { value: undefined, done: true };
        },
        async return(): Promise<IteratorResult<T>> {
          ended = true;
          if (wake) {
            const resolve = wake;
            wake = undefined;
            resolve();
          }
          return { value: undefined, done: true };
        },
      };
    },
  };
}

interface ActiveAttachment {
  readonly attachId: string;
  readonly connectionId: string;
  readonly sessionId: string;
  readonly terminalId: string;
  readonly authorize: () => void;
  readonly send: (frame: TerminalEventFrame) => boolean;
  readonly uplink: AsyncQueue<HostTerminalUplinkFrame>;
  readonly abort: AbortController;
  readonly retainAbort?: AbortController;
  lastInputSeq: number;
  outputBuffer: string;
  outputBytes: number;
  outputSeq: number;
  flushTimer?: NodeJS.Timeout;
  closed: boolean;
  closedNotified: boolean;
}

interface ConnectionTerminalState {
  readonly connectionId: string;
  readonly peer: HostPeerLike;
  readonly attachments: Map<string, ActiveAttachment>;
}

const RPC_TIMEOUT_MS = 10_000;

function extractErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function extractErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string") {
    return (error as { message: string }).message;
  }
  return String(error);
}

function mapHostTerminalError(error: unknown): BridgeError {
  if (error instanceof BridgeError) return error;
  const code = extractErrorCode(error);
  const message = extractErrorMessage(error);
  if (code === "terminal/limit-reached") return new BridgeError("terminal/limit-reached", message);
  if (code === "terminal/control-unavailable") return new BridgeError("terminal/control-unavailable", message);
  if (code === "terminal/not-found") return new BridgeError("terminal/not-found", message);
  if (code === "terminal/unavailable" || code === "gateway/not-found" || code === "gateway/unavailable") {
    return new BridgeError("terminal/unavailable", message);
  }
  if (/not found/i.test(message) || /unknown terminal/i.test(message)) {
    return new BridgeError("terminal/not-found", message);
  }
  if (/unknown agent|session not found/i.test(message)) {
    return new BridgeError("session/not-found", message);
  }
  if (/limit/i.test(message) && /terminal/i.test(message)) {
    return new BridgeError("terminal/limit-reached", message);
  }
  return new BridgeError("terminal/unavailable", message);
}

function normalizeSummary(raw: unknown): TerminalSummary {
  return parseTerminalSummary(raw);
}

export class TerminalBridgeService {
  private readonly getService: <T>(name: string) => T | undefined;
  private readonly getConnection?: () => unknown;
  private readonly maxOutputBytes: number;
  private readonly maxSnapshotChunkChars: number;
  private readonly coalesceMs: number;
  private readonly log?: (level: "info" | "warn" | "error", message: string) => void;
  private readonly connections = new Map<string, ConnectionTerminalState>();
  private readonly attachmentsById = new Map<string, ActiveAttachment>();
  private stopped = false;

  constructor(options: TerminalBridgeOptions) {
    this.getService = options.getService;
    this.getConnection = options.getConnection;
    const frameBudget = Math.max(8192, (options.maxFrameBytes ?? DEFAULT_LIMITS.maxFrameBytes) - 4096);
    this.maxOutputBytes = Math.min(TERMINAL_LIMITS.maxOutputChunkBytes, frameBudget);
    // Conservative char budget for JSON-escaped ANSI snapshots so frames stay well below maxFrameBytes.
    this.maxSnapshotChunkChars = Math.min(TERMINAL_LIMITS.maxSnapshotChunkChars, Math.max(2048, Math.floor(frameBudget / 2)));
    this.coalesceMs = options.coalesceMs ?? TERMINAL_LIMITS.coalesceMs;
    this.log = options.log;
  }

  private resolveHost(): { gateway: HostTypertGatewayLike; connection: HostConnectionLike } | undefined {
    if (this.stopped) return undefined;
    const controller = this.getService<unknown>("terminalController");
    if (!controller) return undefined;
    const gateway = this.getService<HostTypertGatewayLike>("typertGateway");
    if (!gateway || typeof gateway.invoke !== "function" || typeof gateway.stream !== "function") {
      return undefined;
    }
    const connCandidate = this.getService<HostConnectionLike>("connection") ?? (this.getConnection?.() as HostConnectionLike | undefined);
    if (!connCandidate || typeof connCandidate.createPeer !== "function") {
      return undefined;
    }
    return { gateway, connection: connCandidate };
  }

  get available(): boolean {
    return this.resolveHost() !== undefined;
  }

  private requireHost(): { gateway: HostTypertGatewayLike; connection: HostConnectionLike } {
    const resolved = this.resolveHost();
    if (!resolved) throw new BridgeError("terminal/unavailable", "terminal controller is not available on this host");
    return resolved;
  }

  private getOrCreateConnection(connectionId: string, hostConn: HostConnectionLike): ConnectionTerminalState {
    let state = this.connections.get(connectionId);
    if (!state) {
      const peer = hostConn.createPeer({ principal: { kind: "owner" }, interactions: "none" });
      state = { connectionId, peer, attachments: new Map() };
      this.connections.set(connectionId, state);
    }
    return state;
  }

  private withTimeout(signal?: AbortSignal): AbortSignal {
    const timeout = AbortSignal.timeout(RPC_TIMEOUT_MS);
    return signal ? AbortSignal.any([signal, timeout]) : timeout;
  }

  async list(connectionId: string, args: TerminalListArgs, authorize: () => void, signal?: AbortSignal): Promise<TerminalListValue> {
    authorize();
    const { gateway, connection } = this.requireHost();
    const conn = this.getOrCreateConnection(connectionId, connection);
    const callSignal = this.withTimeout(signal);
    try {
      const [rawList, rawEnv] = await Promise.all([
        gateway.invoke<unknown[]>({
          namespace: "terminal",
          method: "list",
          args: { sessionId: args.sessionId },
          peer: conn.peer,
          signal: callSignal,
        }),
        gateway.invoke<unknown>({
          namespace: "terminal",
          method: "environment",
          args: { agentId: args.sessionId },
          peer: conn.peer,
          signal: callSignal,
        }).catch(() => undefined),
      ]);
      authorize();
      const items = Array.isArray(rawList) ? rawList.map(normalizeSummary) : [];
      const environment = rawEnv !== undefined ? parseTerminalEnvironmentValue(rawEnv) : undefined;
      return { items, ...(environment ? { environment } : {}) };
    } catch (error) {
      throw mapHostTerminalError(error);
    }
  }

  async environment(connectionId: string, args: TerminalEnvironmentArgs, authorize: () => void, signal?: AbortSignal): Promise<TerminalEnvironmentValue> {
    authorize();
    const { gateway, connection } = this.requireHost();
    const conn = this.getOrCreateConnection(connectionId, connection);
    try {
      const raw = await gateway.invoke<unknown>({
        namespace: "terminal",
        method: "environment",
        args: { agentId: args.sessionId },
        peer: conn.peer,
        signal: this.withTimeout(signal),
      });
      authorize();
      return parseTerminalEnvironmentValue(raw);
    } catch (error) {
      throw mapHostTerminalError(error);
    }
  }

  async shells(connectionId: string, args: TerminalShellsArgs, authorize: () => void, signal?: AbortSignal): Promise<TerminalShellsValue> {
    authorize();
    const { gateway, connection } = this.requireHost();
    const conn = this.getOrCreateConnection(connectionId, connection);
    try {
      const raw = await gateway.invoke<unknown[]>({
        namespace: "terminal",
        method: "shells",
        args: { agentId: args.sessionId },
        peer: conn.peer,
        signal: this.withTimeout(signal),
      });
      authorize();
      return { shells: Array.isArray(raw) ? raw.map(parseTerminalShellInfo) : [] };
    } catch (error) {
      throw mapHostTerminalError(error);
    }
  }

  async create(connectionId: string, args: TerminalCreateArgs, authorize: () => void, signal?: AbortSignal): Promise<TerminalCreateValue> {
    authorize();
    const { gateway, connection } = this.requireHost();
    const conn = this.getOrCreateConnection(connectionId, connection);
    try {
      const raw = await gateway.invoke<unknown>({
        namespace: "terminal",
        method: "create",
        args: {
          agentId: args.sessionId,
          request: {
            id: args.terminalId,
            cols: args.cols,
            rows: args.rows,
            ...(args.shellPath === undefined ? {} : { shellPath: args.shellPath }),
          },
        },
        peer: conn.peer,
        signal: this.withTimeout(signal),
      });
      authorize();
      return { terminal: normalizeSummary(raw) };
    } catch (error) {
      throw mapHostTerminalError(error);
    }
  }

  async rename(connectionId: string, args: TerminalRenameArgs, authorize: () => void, signal?: AbortSignal): Promise<Record<string, never>> {
    authorize();
    const { gateway, connection } = this.requireHost();
    const conn = this.getOrCreateConnection(connectionId, connection);
    try {
      await gateway.invoke({
        namespace: "terminal",
        method: "rename",
        args: { agentId: args.sessionId, id: args.terminalId, title: args.title },
        peer: conn.peer,
        signal: this.withTimeout(signal),
      });
      authorize();
      return {};
    } catch (error) {
      throw mapHostTerminalError(error);
    }
  }

  async close(connectionId: string, args: TerminalCloseArgs, authorize: () => void, signal?: AbortSignal): Promise<Record<string, never>> {
    authorize();
    const { gateway, connection } = this.requireHost();
    const conn = this.getOrCreateConnection(connectionId, connection);
    try {
      await gateway.invoke({
        namespace: "terminal",
        method: "close",
        args: { agentId: args.sessionId, id: args.terminalId },
        peer: conn.peer,
        signal: this.withTimeout(signal),
      });
      authorize();
      return {};
    } catch (error) {
      throw mapHostTerminalError(error);
    }
  }

  async handBack(connectionId: string, args: TerminalHandBackArgs, authorize: () => void, signal?: AbortSignal): Promise<TerminalHandBackValue> {
    authorize();
    const { gateway, connection } = this.requireHost();
    const conn = this.getOrCreateConnection(connectionId, connection);
    try {
      const raw = await gateway.invoke<unknown>({
        namespace: "terminal",
        method: "handBack",
        args: { agentId: args.sessionId, id: args.terminalId, confirmed: args.confirmed },
        peer: conn.peer,
        signal: this.withTimeout(signal),
      });
      authorize();
      const outcome = typeof raw === "string" ? raw : (raw as { outcome?: unknown } | null)?.outcome;
      return parseTerminalHandBackValue({ outcome });
    } catch (error) {
      throw mapHostTerminalError(error);
    }
  }

  async attach(
    connectionId: string,
    args: TerminalAttachArgs,
    authorize: () => void,
    send: (frame: TerminalEventFrame) => boolean,
    signal?: AbortSignal,
  ): Promise<TerminalAttachValue> {
    authorize();
    const { gateway, connection } = this.requireHost();
    const conn = this.getOrCreateConnection(connectionId, connection);
    if (conn.attachments.size >= TERMINAL_LIMITS.maxAttachmentsPerConnection) {
      throw new BridgeError("terminal/limit-reached", `at most ${TERMINAL_LIMITS.maxAttachmentsPerConnection} concurrent terminal attachments per connection`);
    }

    const attachId = `att_${randomUUID().replace(/-/g, "")}`;
    const abort = new AbortController();
    const uplink = createAsyncQueue<HostTerminalUplinkFrame>();
    const retainAbort = args.retain ? new AbortController() : undefined;

    let stream: AsyncIterable<HostTerminalDownlinkFrame>;
    try {
      stream = await gateway.stream<HostTerminalDownlinkFrame>({
        namespace: "terminal",
        method: "attach",
        args: { agentId: args.sessionId, id: args.terminalId },
        uplink,
        peer: conn.peer,
        signal: abort.signal,
      });
    } catch (error) {
      abort.abort();
      uplink.end();
      throw mapHostTerminalError(error);
    }

    const iterator = stream[Symbol.asyncIterator]();
    let firstFrame: HostTerminalDownlinkFrame;
    try {
      const timeoutSignal = this.withTimeout(signal);
      const onTimeout = () => abort.abort();
      timeoutSignal.addEventListener("abort", onTimeout, { once: true });
      try {
        const first = await iterator.next();
        if (first.done || !first.value || first.value.type !== "snapshot") {
          throw new BridgeError("terminal/unavailable", "terminal attach stream closed before initial snapshot");
        }
        firstFrame = first.value;
      } finally {
        timeoutSignal.removeEventListener("abort", onTimeout);
      }
      authorize();
    } catch (error) {
      abort.abort();
      uplink.end();
      void iterator.return?.().catch(() => {});
      throw mapHostTerminalError(error);
    }

    const initialTerminal = normalizeSummary(firstFrame.info);
    const initialWritable = Boolean(firstFrame.writable);
    const initialSeq = Number.isSafeInteger(firstFrame.sequence) && firstFrame.sequence >= 0 ? firstFrame.sequence : 0;
    const snapshotChunks = chunkTerminalScreen(typeof firstFrame.screen === "string" ? firstFrame.screen : "", this.maxSnapshotChunkChars);

    const attachment: ActiveAttachment = {
      attachId,
      connectionId,
      sessionId: args.sessionId,
      terminalId: args.terminalId,
      authorize,
      send,
      uplink,
      abort,
      ...(retainAbort ? { retainAbort } : {}),
      lastInputSeq: 0,
      outputBuffer: "",
      outputBytes: 0,
      outputSeq: initialSeq,
      closed: false,
      closedNotified: false,
    };

    conn.attachments.set(attachId, attachment);
    this.attachmentsById.set(attachId, attachment);

    if (retainAbort) {
      void this.holdRetainStream(gateway, conn.peer, args.sessionId, args.terminalId, retainAbort.signal);
    }

    // Emit initial snapshot chunks on the next turn so the attach RPC response
    // containing `attachId` is written to the socket strictly before the first push
    // frame, and only start reading subsequent frames after the snapshot is emitted.
    setImmediate(() => {
      if (attachment.closed) return;
      try {
        attachment.authorize();
      } catch {
        this.teardownAttachment(attachment, "revoked", true);
        return;
      }
      for (let i = 0; i < snapshotChunks.length; i++) {
        if (!this.emitFrame(attachment, {
          t: "terminal/snapshot",
          attachId,
          sequence: initialSeq,
          screen: snapshotChunks[i]!,
          chunkIndex: i,
          chunkCount: snapshotChunks.length,
          terminal: initialTerminal,
          writable: initialWritable,
        })) {
          return;
        }
      }
      void this.pumpStream(attachment, iterator);
    });

    return {
      attachId,
      terminal: initialTerminal,
      writable: initialWritable,
    };
  }

  private async holdRetainStream(
    gateway: HostTypertGatewayLike,
    peer: HostPeerLike,
    sessionId: string,
    terminalId: string,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const stream = await gateway.stream({
        namespace: "terminal",
        method: "retain",
        args: { sessionId, id: terminalId },
        peer,
        signal,
      });
      for await (const _frame of stream) {
        if (signal.aborted) break;
      }
    } catch {
      // Optional hold stream ends silently on detach/abort or if unsupported.
    }
  }

  private async pumpStream(
    attachment: ActiveAttachment,
    iterator: AsyncIterator<HostTerminalDownlinkFrame>,
  ): Promise<void> {
    try {
      while (!attachment.closed) {
        const next = await iterator.next();
        if (attachment.closed) break;
        if (next.done) {
          this.flushOutput(attachment);
          this.teardownAttachment(attachment, "closed", true);
          return;
        }
        const frame = next.value;
        if (!frame || typeof frame !== "object") continue;
        try {
          attachment.authorize();
        } catch {
          this.teardownAttachment(attachment, "revoked", true);
          return;
        }
        if (frame.type === "output") {
          const data = typeof frame.data === "string" ? frame.data : "";
          if (data.length === 0) continue;
          const seq = Number.isSafeInteger(frame.sequence) && frame.sequence > 0
            ? frame.sequence
            : attachment.outputSeq + 1;
          this.enqueueOutput(attachment, seq, data);
        } else if (frame.type === "snapshot") {
          this.flushOutput(attachment);
          const terminal = normalizeSummary(frame.info);
          const chunks = chunkTerminalScreen(typeof frame.screen === "string" ? frame.screen : "", this.maxSnapshotChunkChars);
          const seq = Number.isSafeInteger(frame.sequence) && frame.sequence >= 0 ? frame.sequence : 0;
          for (let i = 0; i < chunks.length; i++) {
            if (!this.emitFrame(attachment, {
              t: "terminal/snapshot",
              attachId: attachment.attachId,
              sequence: seq,
              screen: chunks[i]!,
              chunkIndex: i,
              chunkCount: chunks.length,
              terminal,
              writable: Boolean(frame.writable),
            })) {
              return;
            }
          }
        } else if (frame.type === "state") {
          this.flushOutput(attachment);
          const terminal = normalizeSummary(frame.info);
          if (!this.emitFrame(attachment, {
            t: "terminal/state",
            attachId: attachment.attachId,
            terminal,
            writable: Boolean(frame.writable),
          })) {
            return;
          }
        } else if (frame.type === "ack") {
          this.flushOutput(attachment);
          if (!this.emitFrame(attachment, {
            t: "terminal/ack",
            attachId: attachment.attachId,
            sequence: frame.sequence,
            ...(frame.refusal === undefined ? {} : { refusal: frame.refusal }),
          })) {
            return;
          }
        }
      }
    } catch (error) {
      if (!attachment.closed) {
        this.flushOutput(attachment);
        const code = extractErrorCode(error);
        const reason: TerminalCloseReason = code === "gateway/cancelled" ? "detached" : "error";
        this.teardownAttachment(attachment, reason, true, reason === "error" ? extractErrorMessage(error) : undefined);
      }
    } finally {
      void iterator.return?.().catch(() => {});
    }
  }

  private enqueueOutput(attachment: ActiveAttachment, sequence: number, data: string): void {
    const chunkBytes = utf8(data).length;
    if (attachment.outputBytes > 0 && attachment.outputBytes + chunkBytes > this.maxOutputBytes) {
      this.flushOutput(attachment);
      if (attachment.closed) return;
    }
    if (chunkBytes > this.maxOutputBytes) {
      const parts = chunkTerminalScreen(data, Math.max(1024, Math.floor(this.maxOutputBytes / 2)));
      for (const part of parts) {
        if (!this.emitFrame(attachment, {
          t: "terminal/output",
          attachId: attachment.attachId,
          sequence,
          data: part,
        })) {
          return;
        }
      }
      attachment.outputSeq = sequence;
      return;
    }
    attachment.outputBuffer += data;
    attachment.outputBytes += chunkBytes;
    attachment.outputSeq = sequence;
    if (attachment.outputBytes >= this.maxOutputBytes || this.coalesceMs <= 0) {
      this.flushOutput(attachment);
      return;
    }
    if (!attachment.flushTimer) {
      attachment.flushTimer = setTimeout(() => {
        attachment.flushTimer = undefined;
        this.flushOutput(attachment);
      }, this.coalesceMs);
      attachment.flushTimer.unref?.();
    }
  }

  private flushOutput(attachment: ActiveAttachment): void {
    if (attachment.flushTimer) {
      clearTimeout(attachment.flushTimer);
      attachment.flushTimer = undefined;
    }
    if (attachment.closed || attachment.outputBuffer.length === 0) return;
    const data = attachment.outputBuffer;
    const sequence = Math.max(1, attachment.outputSeq);
    attachment.outputBuffer = "";
    attachment.outputBytes = 0;
    this.emitFrame(attachment, {
      t: "terminal/output",
      attachId: attachment.attachId,
      sequence,
      data,
    });
  }

  private emitFrame(attachment: ActiveAttachment, frame: TerminalEventFrame): boolean {
    if (attachment.closed) return false;
    try {
      attachment.authorize();
    } catch {
      this.teardownAttachment(attachment, "revoked", true);
      return false;
    }
    const ok = attachment.send(frame);
    if (!ok) {
      this.teardownAttachment(attachment, "overflow", false);
      return false;
    }
    return true;
  }

  private teardownAttachment(
    attachment: ActiveAttachment,
    reason: TerminalCloseReason,
    notifyClient: boolean,
    message?: string,
  ): void {
    if (attachment.closed) return;
    attachment.closed = true;
    if (attachment.flushTimer) {
      clearTimeout(attachment.flushTimer);
      attachment.flushTimer = undefined;
    }
    attachment.outputBuffer = "";
    attachment.outputBytes = 0;
    attachment.uplink.end();
    attachment.abort.abort();
    attachment.retainAbort?.abort();
    this.attachmentsById.delete(attachment.attachId);
    const conn = this.connections.get(attachment.connectionId);
    conn?.attachments.delete(attachment.attachId);

    if (notifyClient && !attachment.closedNotified) {
      attachment.closedNotified = true;
      try {
        attachment.send({
          t: "terminal/closed",
          attachId: attachment.attachId,
          reason,
          ...(message ? { message } : {}),
        });
      } catch {
        // Socket may already be closing.
      }
    }
  }

  private requireAttachment(connectionId: string, attachId: string, authorize: () => void): ActiveAttachment {
    authorize();
    const attachment = this.attachmentsById.get(attachId);
    if (!attachment || attachment.connectionId !== connectionId || attachment.closed) {
      throw new BridgeError("terminal/not-attached", "terminal attachment is not active");
    }
    try {
      attachment.authorize();
    } catch (error) {
      this.teardownAttachment(attachment, "revoked", true);
      throw error;
    }
    return attachment;
  }

  detach(connectionId: string, args: TerminalDetachArgs, authorize: () => void): Record<string, never> {
    const attachment = this.attachmentsById.get(args.attachId);
    authorize();
    if (!attachment || attachment.connectionId !== connectionId) {
      return {};
    }
    this.teardownAttachment(attachment, "detached", true);
    return {};
  }

  input(connectionId: string, args: TerminalInputArgs, authorize: () => void): TerminalInputValue {
    const attachment = this.requireAttachment(connectionId, args.attachId, authorize);
    if (args.sequence <= attachment.lastInputSeq) {
      throw new BridgeError("protocol/args-invalid", "terminal input sequence must be strictly increasing");
    }
    attachment.lastInputSeq = args.sequence;
    attachment.uplink.push({
      type: "write",
      sequence: args.sequence,
      data: args.data,
      ...(args.typed === undefined ? {} : { typed: args.typed }),
    });
    return { accepted: true };
  }

  resize(connectionId: string, args: TerminalResizeArgs, authorize: () => void): TerminalResizeValue {
    const attachment = this.requireAttachment(connectionId, args.attachId, authorize);
    if (args.sequence <= attachment.lastInputSeq) {
      throw new BridgeError("protocol/args-invalid", "terminal resize sequence must be strictly increasing");
    }
    attachment.lastInputSeq = args.sequence;
    attachment.uplink.push({
      type: "resize",
      sequence: args.sequence,
      cols: args.cols,
      rows: args.rows,
    });
    return { accepted: true };
  }

  recheckAll(): void {
    for (const attachment of [...this.attachmentsById.values()]) {
      try {
        attachment.authorize();
      } catch {
        this.teardownAttachment(attachment, "revoked", true);
      }
    }
  }

  revokeConnection(connectionId: string): void {
    const conn = this.connections.get(connectionId);
    if (!conn) return;
    this.connections.delete(connectionId);
    for (const attachment of [...conn.attachments.values()]) {
      this.teardownAttachment(attachment, "revoked", false);
    }
    try {
      void Promise.resolve(conn.peer.dispose()).catch((err) => {
        this.log?.("warn", `terminal peer dispose failed: ${extractErrorMessage(err)}`);
      });
    } catch (err) {
      this.log?.("warn", `terminal peer dispose threw: ${extractErrorMessage(err)}`);
    }
  }

  stop(): void {
    this.stopped = true;
    for (const connectionId of [...this.connections.keys()]) {
      this.revokeConnection(connectionId);
    }
  }

  get activeAttachmentCount(): number {
    return this.attachmentsById.size;
  }
}
