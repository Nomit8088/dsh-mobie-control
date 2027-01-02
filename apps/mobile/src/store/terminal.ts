/**
 * Connection-scoped interactive terminal controller (CET-085).
 *
 * Shared between Managed (`/mobile/v3`) and Personal Direct (`/personal/workbench/v1`)
 * via {@link TerminalTransport}. Strictly enforces:
 * - Scope isolation (no state leaks across host/binding/session/connection switches)
 * - Zero offline input queueing or automatic replay after disconnect/revocation
 * - Monotonic uplink sequence numbers
 * - Chunked initial snapshot reassembly before live output
 * - Agent terminal observation (`typed: false`) vs user takeover (`typed: true`) & hand-back confirmation
 */
import type {
  TerminalAttachArgs,
  TerminalAttachValue,
  TerminalCloseArgs,
  TerminalCreateArgs,
  TerminalCreateValue,
  TerminalDetachArgs,
  TerminalEnvironmentInfo,
  TerminalEnvironmentValue,
  TerminalEventFrame,
  TerminalHandBackArgs,
  TerminalHandBackValue,
  TerminalInputArgs,
  TerminalInputValue,
  TerminalListValue,
  TerminalRenameArgs,
  TerminalResizeArgs,
  TerminalResizeValue,
  TerminalShellInfo,
  TerminalShellsValue,
  TerminalSummary,
} from "@dsh-mobile/protocol";

export interface TerminalTransport {
  readonly scopeKey: string;
  readonly available: boolean;
  list(sessionId: string): Promise<TerminalListValue>;
  environment(sessionId: string): Promise<TerminalEnvironmentValue>;
  shells(sessionId: string): Promise<TerminalShellsValue>;
  create(args: TerminalCreateArgs): Promise<TerminalCreateValue>;
  rename(args: TerminalRenameArgs): Promise<void>;
  close(args: TerminalCloseArgs): Promise<void>;
  handBack(args: TerminalHandBackArgs): Promise<TerminalHandBackValue>;
  attach(args: TerminalAttachArgs): Promise<TerminalAttachValue>;
  detach(args: TerminalDetachArgs): Promise<void>;
  input(args: TerminalInputArgs): Promise<TerminalInputValue>;
  resize(args: TerminalResizeArgs): Promise<TerminalResizeValue>;
  subscribeEvents(listener: (frame: TerminalEventFrame) => void): () => void;
  subscribeDisconnect(listener: (reason: string) => void): () => void;
}

export type TerminalViewStatus =
  | "idle"
  | "loading"
  | "attaching"
  | "connected"
  | "readonly"
  | "exited"
  | "failed"
  | "disconnected"
  | "revoked";

export interface TerminalStatusBanner {
  readonly tone: "info" | "warning" | "danger";
  readonly text: string;
  readonly action?: "handback" | "reconnect" | "reopen";
}

export interface TerminalSessionState {
  readonly scopeKey: string;
  readonly sessionId: string;
  readonly items: readonly TerminalSummary[];
  readonly environment: TerminalEnvironmentInfo | null;
  readonly shells: readonly TerminalShellInfo[];
  readonly activeTerminalId: string | null;
  readonly attachId: string | null;
  readonly writable: boolean;
  readonly status: TerminalViewStatus;
  readonly banner: TerminalStatusBanner | null;
  readonly error: string | null;
  readonly busy: boolean;
  readonly pendingHandBackConfirm: { readonly terminalId: string; readonly title: string } | null;
}

export interface TerminalScreenSink {
  onSnapshot(screen: string, cols: number, rows: number): void;
  onOutput(data: string): void;
  onClear(): void;
}

interface SnapshotAssembly {
  readonly sequence: number;
  readonly chunkCount: number;
  readonly chunks: Array<string | undefined>;
  received: number;
  readonly terminal: TerminalSummary;
  readonly writable: boolean;
}

function deriveStatusAndBanner(
  terminal: TerminalSummary | undefined,
  writable: boolean,
  connectionState: "live" | "disconnected" | "revoked",
): { status: TerminalViewStatus; banner: TerminalStatusBanner | null } {
  if (connectionState === "revoked") {
    return {
      status: "revoked",
      banner: {
        tone: "danger",
        text: "授权已变更或失效，终端输入已锁定",
      },
    };
  }
  if (connectionState === "disconnected") {
    return {
      status: "disconnected",
      banner: {
        tone: "warning",
        text: "连接已断开，宿主机终端仍在后台运行（未发送的输入不会重放）",
        action: "reconnect",
      },
    };
  }
  if (!terminal) {
    return { status: "idle", banner: null };
  }
  if (terminal.state === "exited") {
    return {
      status: "exited",
      banner: {
        tone: "info",
        text: `进程已退出（退出码 ${terminal.exitCode ?? 0}）`,
        action: "reopen",
      },
    };
  }
  if (terminal.state === "failed") {
    return {
      status: "failed",
      banner: {
        tone: "danger",
        text: terminal.error ? `终端启动失败：${terminal.error}` : "终端启动失败",
        action: "reopen",
      },
    };
  }
  if (!writable) {
    return {
      status: "readonly",
      banner: {
        tone: "warning",
        text: "当前处于只读观察状态（其他窗口或客户端正在控制此终端）",
      },
    };
  }
  if (terminal.origin === "agent") {
    if (terminal.control === "agent") {
      return {
        status: "connected",
        banner: {
          tone: "info",
          text: "Agent 终端 · 正在观察输出，直接键入即可接管控制权",
        },
      };
    }
    return {
      status: "connected",
      banner: {
        tone: "info",
        text: "已接管 Agent 终端 · 完成后可归还给 Agent 继续执行",
        action: "handback",
      },
    };
  }
  return { status: "connected", banner: null };
}

function makeTerminalId(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  const stamp = Date.now().toString(36);
  return `term_${stamp}_${rand}`;
}

function formatTerminalError(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  const msg = error instanceof Error ? error.message : String(error);
  const key = typeof code === "string" ? code : msg;
  if (key.includes("terminal/unavailable")) return "当前宿主机未启用交互式终端";
  if (key.includes("terminal/limit-reached")) return "已达到单会话或单连接终端数量上限";
  if (key.includes("terminal/not-found")) return "目标终端不存在或已关闭";
  if (key.includes("terminal/not-attached")) return "终端连接已结束，请重新附着";
  if (key.includes("terminal/control-unavailable")) return "当前无法切换该终端的控制权";
  if (key.includes("permission/denied") || key.includes("auth/")) return "当前权限不足或授权已变更";
  return msg || "终端操作失败";
}

export class TerminalSessionController {
  private readonly transport: TerminalTransport;
  private readonly sessionId: string;
  private readonly sink?: TerminalScreenSink;
  private state: TerminalSessionState;
  private readonly listeners = new Set<() => void>();
  private readonly unsubEvents: () => void;
  private readonly unsubDisconnect: () => void;
  private disposed = false;
  private generation = 0;
  private uplinkSeq = 0;
  private lastResizeKey = "";
  private snapshotAssembly: SnapshotAssembly | null = null;
  private bufferedOutputDuringSnapshot: string[] = [];

  constructor(transport: TerminalTransport, sessionId: string, sink?: TerminalScreenSink) {
    this.transport = transport;
    this.sessionId = sessionId;
    this.sink = sink;
    this.state = {
      scopeKey: transport.scopeKey,
      sessionId,
      items: [],
      environment: null,
      shells: [],
      activeTerminalId: null,
      attachId: null,
      writable: false,
      status: "idle",
      banner: null,
      error: null,
      busy: false,
      pendingHandBackConfirm: null,
    };
    this.unsubEvents = transport.subscribeEvents((frame) => this.handleEvent(frame));
    this.unsubDisconnect = transport.subscribeDisconnect((reason) => this.handleDisconnect(reason));
  }

  getSnapshot = (): TerminalSessionState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private publish(patch: Partial<TerminalSessionState>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  private isCurrent(gen: number): boolean {
    return !this.disposed && this.generation === gen;
  }

  async open(initialCols = 80, initialRows = 24, autoCreateIfEmpty = true): Promise<void> {
    if (this.disposed) return;
    const gen = ++this.generation;
    this.publish({ status: "loading", error: null, busy: true, pendingHandBackConfirm: null });
    try {
      const [listed, shellsRes] = await Promise.all([
        this.transport.list(this.sessionId),
        this.transport.shells(this.sessionId).catch(() => ({ shells: [] as TerminalShellInfo[] })),
      ]);
      if (!this.isCurrent(gen)) return;
      this.publish({
        items: listed.items,
        environment: listed.environment ?? null,
        shells: shellsRes.shells,
        busy: false,
      });

      if (listed.items.length > 0) {
        const preferred = listed.items.find((item) => item.id === this.state.activeTerminalId)
          ?? listed.items.find((item) => item.state === "running")
          ?? listed.items[0]!;
        await this.attachInternal(preferred.id, gen, initialCols, initialRows);
      } else if (autoCreateIfEmpty) {
        await this.createTerminal(initialCols, initialRows);
      } else {
        this.publish({ status: "idle", activeTerminalId: null, attachId: null, writable: false, banner: null });
      }
    } catch (error) {
      if (!this.isCurrent(gen)) return;
      const msg = formatTerminalError(error);
      this.publish({
        busy: false,
        status: "failed",
        error: msg,
        banner: { tone: "danger", text: msg, action: "reconnect" },
      });
    }
  }

  async refreshList(): Promise<void> {
    if (this.disposed) return;
    try {
      const listed = await this.transport.list(this.sessionId);
      if (this.disposed) return;
      const active = listed.items.find((item) => item.id === this.state.activeTerminalId);
      const derived = this.state.status === "disconnected" || this.state.status === "revoked"
        ? { status: this.state.status, banner: this.state.banner }
        : deriveStatusAndBanner(active, this.state.writable, "live");
      this.publish({
        items: listed.items,
        environment: listed.environment ?? this.state.environment,
        status: derived.status,
        banner: derived.banner,
      });
    } catch {
      // Keep current list on transient refresh failure.
    }
  }

  async selectTerminal(terminalId: string, cols?: number, rows?: number): Promise<void> {
    if (this.disposed) return;
    if (this.state.activeTerminalId === terminalId && this.state.attachId !== null && this.state.status !== "disconnected") {
      return;
    }
    const gen = ++this.generation;
    await this.detachActiveQuietly();
    if (!this.isCurrent(gen)) return;
    await this.attachInternal(terminalId, gen, cols, rows);
  }

  async createTerminal(cols = 80, rows = 24, shellPath?: string): Promise<TerminalSummary | null> {
    if (this.disposed) return null;
    const gen = ++this.generation;
    this.publish({ busy: true, error: null });
    try {
      await this.detachActiveQuietly();
      if (!this.isCurrent(gen)) return null;
      const clampedCols = Math.max(20, Math.min(240, Math.floor(cols)));
      const clampedRows = Math.max(6, Math.min(120, Math.floor(rows)));
      const created = await this.transport.create({
        sessionId: this.sessionId,
        terminalId: makeTerminalId(),
        cols: clampedCols,
        rows: clampedRows,
        ...(shellPath ? { shellPath } : {}),
      });
      if (!this.isCurrent(gen)) return null;
      const nextItems = [...this.state.items.filter((i) => i.id !== created.terminal.id), created.terminal];
      this.publish({ items: nextItems, busy: false });
      await this.attachInternal(created.terminal.id, gen, clampedCols, clampedRows);
      return created.terminal;
    } catch (error) {
      if (!this.isCurrent(gen)) return null;
      const msg = formatTerminalError(error);
      this.publish({
        busy: false,
        error: msg,
        banner: { tone: "danger", text: msg },
      });
      return null;
    }
  }

  async renameTerminal(terminalId: string, title: string): Promise<boolean> {
    if (this.disposed) return false;
    const trimmed = title.trim();
    if (!trimmed) return false;
    this.publish({ busy: true, error: null });
    try {
      await this.transport.rename({ sessionId: this.sessionId, terminalId, title: trimmed });
      if (this.disposed) return false;
      const items = this.state.items.map((item) => (item.id === terminalId ? { ...item, title: trimmed } : item));
      this.publish({ items, busy: false });
      return true;
    } catch (error) {
      if (this.disposed) return false;
      this.publish({ busy: false, error: formatTerminalError(error) });
      return false;
    }
  }

  async closeTerminal(terminalId: string): Promise<boolean> {
    if (this.disposed) return false;
    const gen = ++this.generation;
    this.publish({ busy: true, error: null, pendingHandBackConfirm: null });
    try {
      if (this.state.activeTerminalId === terminalId) {
        await this.detachActiveQuietly();
      }
      await this.transport.close({ sessionId: this.sessionId, terminalId });
      if (!this.isCurrent(gen)) return false;
      const remaining = this.state.items.filter((item) => item.id !== terminalId);
      const wasActive = this.state.activeTerminalId === terminalId;
      this.publish({
        items: remaining,
        busy: false,
        ...(wasActive ? { activeTerminalId: null, attachId: null, writable: false } : {}),
      });
      if (wasActive) {
        this.sink?.onClear();
        if (remaining.length > 0) {
          await this.attachInternal(remaining[0]!.id, gen);
        } else {
          this.publish({ status: "idle", banner: null });
        }
      }
      return true;
    } catch (error) {
      if (!this.isCurrent(gen)) return false;
      this.publish({ busy: false, error: formatTerminalError(error) });
      return false;
    }
  }

  async requestHandBack(terminalId: string, confirmed = false): Promise<TerminalHandBackValue["outcome"] | null> {
    if (this.disposed) return null;
    this.publish({ busy: true, error: null });
    try {
      const res = await this.transport.handBack({
        sessionId: this.sessionId,
        terminalId,
        confirmed,
      });
      if (this.disposed) return null;
      if (res.outcome === "needs-confirmation") {
        const term = this.state.items.find((i) => i.id === terminalId);
        this.publish({
          busy: false,
          pendingHandBackConfirm: { terminalId, title: term?.title ?? terminalId },
        });
      } else {
        this.publish({ busy: false, pendingHandBackConfirm: null });
        if (res.outcome === "returned") {
          await this.refreshList();
        } else {
          this.publish({
            banner: { tone: "warning", text: "Agent 当前不在等待此终端，无法归还控制权" },
          });
        }
      }
      return res.outcome;
    } catch (error) {
      if (this.disposed) return null;
      this.publish({ busy: false, pendingHandBackConfirm: null, error: formatTerminalError(error) });
      return null;
    }
  }

  dismissHandBackConfirm(): void {
    if (this.state.pendingHandBackConfirm) {
      this.publish({ pendingHandBackConfirm: null });
    }
  }

  /**
   * Send user or terminal-emulated input to the attached PTY.
   * Never queues or replays when disconnected, revoked, or not running.
   */
  async sendInput(data: string, typed = true): Promise<boolean> {
    if (this.disposed || !data) return false;
    const { attachId, status, writable } = this.state;
    if (!attachId || status === "disconnected" || status === "revoked" || status === "exited" || status === "failed") {
      return false;
    }
    if (!writable && typed) {
      return false;
    }
    const sequence = ++this.uplinkSeq;
    try {
      const res = await this.transport.input({ attachId, sequence, data, typed });
      return res.accepted === true;
    } catch (error) {
      if (!this.disposed) {
        this.publish({ error: formatTerminalError(error) });
      }
      return false;
    }
  }

  async sendResize(cols: number, rows: number): Promise<boolean> {
    if (this.disposed) return false;
    const clampedCols = Math.max(20, Math.min(240, Math.floor(cols)));
    const clampedRows = Math.max(6, Math.min(120, Math.floor(rows)));
    const key = `${clampedCols}x${clampedRows}`;
    const { attachId, status } = this.state;
    if (!attachId || status === "disconnected" || status === "revoked" || status === "exited" || status === "failed") {
      return false;
    }
    if (key === this.lastResizeKey) return true;
    this.lastResizeKey = key;
    const sequence = ++this.uplinkSeq;
    try {
      const res = await this.transport.resize({ attachId, sequence, cols: clampedCols, rows: clampedRows });
      return res.accepted === true;
    } catch {
      return false;
    }
  }

  private async attachInternal(terminalId: string, gen: number, cols?: number, rows?: number): Promise<void> {
    this.snapshotAssembly = null;
    this.bufferedOutputDuringSnapshot = [];
    this.uplinkSeq = 0;
    this.lastResizeKey = "";
    this.publish({
      activeTerminalId: terminalId,
      attachId: null,
      status: "attaching",
      error: null,
      pendingHandBackConfirm: null,
    });
    try {
      const attached = await this.transport.attach({
        sessionId: this.sessionId,
        terminalId,
        retain: true,
      });
      if (!this.isCurrent(gen)) {
        void this.transport.detach({ attachId: attached.attachId }).catch(() => {});
        return;
      }
      const items = this.upsertSummary(attached.terminal);
      const derived = deriveStatusAndBanner(attached.terminal, attached.writable, "live");
      this.publish({
        items,
        activeTerminalId: attached.terminal.id,
        attachId: attached.attachId,
        writable: attached.writable,
        status: derived.status,
        banner: derived.banner,
        error: null,
      });
      if (cols && rows && attached.writable && attached.terminal.state === "running") {
        void this.sendResize(cols, rows);
      }
    } catch (error) {
      if (!this.isCurrent(gen)) return;
      const msg = formatTerminalError(error);
      this.publish({
        attachId: null,
        writable: false,
        status: "failed",
        error: msg,
        banner: { tone: "danger", text: msg, action: "reconnect" },
      });
    }
  }

  private async detachActiveQuietly(): Promise<void> {
    const attachId = this.state.attachId;
    this.snapshotAssembly = null;
    this.bufferedOutputDuringSnapshot = [];
    if (!attachId) return;
    this.publish({ attachId: null });
    try {
      await this.transport.detach({ attachId });
    } catch {
      // Best-effort detach on switch/close; never kill the PTY.
    }
  }

  private upsertSummary(summary: TerminalSummary): TerminalSummary[] {
    const idx = this.state.items.findIndex((i) => i.id === summary.id);
    if (idx < 0) return [...this.state.items, summary];
    const next = [...this.state.items];
    next[idx] = summary;
    return next;
  }

  private handleEvent(frame: TerminalEventFrame): void {
    if (this.disposed) return;
    if (!this.state.attachId || frame.attachId !== this.state.attachId) return;

    switch (frame.t) {
      case "terminal/snapshot": {
        if (frame.chunkCount === 1 && frame.chunkIndex === 0) {
          this.snapshotAssembly = null;
          this.bufferedOutputDuringSnapshot = [];
          const items = this.upsertSummary(frame.terminal);
          const derived = deriveStatusAndBanner(frame.terminal, frame.writable, "live");
          this.publish({
            items,
            writable: frame.writable,
            status: derived.status,
            banner: derived.banner,
          });
          this.sink?.onSnapshot(frame.screen, frame.terminal.cols, frame.terminal.rows);
          return;
        }
        if (
          !this.snapshotAssembly
          || this.snapshotAssembly.sequence !== frame.sequence
          || this.snapshotAssembly.chunkCount !== frame.chunkCount
        ) {
          this.snapshotAssembly = {
            sequence: frame.sequence,
            chunkCount: frame.chunkCount,
            chunks: new Array<string | undefined>(frame.chunkCount),
            received: 0,
            terminal: frame.terminal,
            writable: frame.writable,
          };
          this.bufferedOutputDuringSnapshot = [];
        }
        if (this.snapshotAssembly.chunks[frame.chunkIndex] === undefined) {
          this.snapshotAssembly.chunks[frame.chunkIndex] = frame.screen;
          this.snapshotAssembly.received += 1;
        }
        if (this.snapshotAssembly.received === this.snapshotAssembly.chunkCount) {
          const fullScreen = this.snapshotAssembly.chunks.join("");
          const { terminal, writable } = this.snapshotAssembly;
          const queued = this.bufferedOutputDuringSnapshot;
          this.snapshotAssembly = null;
          this.bufferedOutputDuringSnapshot = [];
          const items = this.upsertSummary(terminal);
          const derived = deriveStatusAndBanner(terminal, writable, "live");
          this.publish({
            items,
            writable,
            status: derived.status,
            banner: derived.banner,
          });
          this.sink?.onSnapshot(fullScreen, terminal.cols, terminal.rows);
          for (const chunk of queued) this.sink?.onOutput(chunk);
        }
        return;
      }

      case "terminal/output": {
        if (this.snapshotAssembly) {
          this.bufferedOutputDuringSnapshot.push(frame.data);
          return;
        }
        this.sink?.onOutput(frame.data);
        return;
      }

      case "terminal/state": {
        const items = this.upsertSummary(frame.terminal);
        const derived = deriveStatusAndBanner(frame.terminal, frame.writable, "live");
        this.publish({
          items,
          writable: frame.writable,
          status: derived.status,
          banner: derived.banner,
        });
        return;
      }

      case "terminal/ack": {
        if (frame.refusal === "read-only") {
          this.publish({
            writable: false,
            status: "readonly",
            banner: {
              tone: "warning",
              text: "输入已被拒绝：当前终端处于只读状态",
            },
          });
        } else if (frame.refusal === "not-running") {
          this.publish({
            banner: {
              tone: "info",
              text: "终端进程已结束，无法继续输入",
              action: "reopen",
            },
          });
        }
        return;
      }

      case "terminal/closed": {
        this.snapshotAssembly = null;
        this.bufferedOutputDuringSnapshot = [];
        if (frame.reason === "revoked") {
          const derived = deriveStatusAndBanner(undefined, false, "revoked");
          this.publish({
            attachId: null,
            writable: false,
            status: derived.status,
            banner: derived.banner,
          });
        } else if (frame.reason === "overflow" || frame.reason === "error") {
          this.publish({
            attachId: null,
            writable: false,
            status: "disconnected",
            banner: {
              tone: "warning",
              text: frame.reason === "overflow"
                ? "输出速率过高导致流断开，可重新附着恢复最新屏幕"
                : (frame.message ? `终端流中断：${frame.message}` : "终端流已断开，可重新附着"),
              action: "reconnect",
            },
          });
        } else if (frame.reason === "closed" || frame.reason === "exited") {
          this.publish({
            attachId: null,
            writable: false,
            status: "exited",
            banner: {
              tone: "info",
              text: "终端已关闭",
              action: "reopen",
            },
          });
          void this.refreshList();
        }
        return;
      }
    }
  }

  private handleDisconnect(reason: string): void {
    if (this.disposed) return;
    this.snapshotAssembly = null;
    this.bufferedOutputDuringSnapshot = [];
    const isRevoked = reason.includes("revoked") || reason.includes("denied") || reason.includes("auth/");
    const derived = deriveStatusAndBanner(undefined, false, isRevoked ? "revoked" : "disconnected");
    this.publish({
      attachId: null,
      writable: false,
      busy: false,
      pendingHandBackConfirm: null,
      status: derived.status,
      banner: derived.banner,
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.generation++;
    const attachId = this.state.attachId;
    this.unsubEvents();
    this.unsubDisconnect();
    this.listeners.clear();
    if (attachId) {
      void this.transport.detach({ attachId }).catch(() => {});
    }
  }
}
