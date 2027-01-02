import { DEFAULT_LIMITS, isTerminalEventType, parseBotServerFrame, parsePersonalHandshake, parsePersonalResponse, parsePersonalRpc, platformExact, utf8,
  type PersonalContext, type PersonalHandshake, type PersonalKind, type PersonalRpc } from "@dsh-mobile/protocol";

type Device = { keyRef: string; publicKeyB64url: string; revoked?: boolean };
type PreparedRoute = { routeId: string; connectionGeneration: number };
export type PersonalSocketEvent = { socketId: number; connectionGeneration: number; event: "open" | "text" | "close" | "error";
  text?: string; code?: number; errorCode?: string };

export interface PersonalNative {
  createPersonalIdentity(kind: PersonalKind, targetId: string, signKey: string, pin: string): Promise<Device>;
  getPersonalIdentity(keyRef: string): Promise<Device>;
  deletePersonalIdentity(keyRef: string): Promise<void>;
  listPersonalBindings(): Promise<string[]>;
  getPersonalBinding(keyRef: string): Promise<string | null>;
  pickPersonalExportDirectory?(keyRef: string, connectionId: string): Promise<string | null>;
  savePersonalBinding(keyRef: string, json: string): Promise<void>;
  personalStorageGet(keyRef: string, key: string): Promise<string | null>;
  personalStorageSet(keyRef: string, key: string, value: string): Promise<void>;
  personalStorageDelete(keyRef: string, key: string): Promise<void>;
  verifyText(key: string, text: string, proof: string): Promise<boolean>;
  signPersonalText(keyRef: string, text: string): Promise<string>;
  randomBytes(length: number): Promise<string>;
  preparePersonalRoute(keyRef: string, endpoint: string | null): Promise<PreparedRoute>;
  getPersonalRoute?(keyRef: string): Promise<string | null>;
  savePersonalRoute?(keyRef: string, text: string, proof: string, routeId: string): Promise<void>;
  preparePersonalVpnRoute?(keyRef: string, routeId: string, routeRev: number): Promise<PreparedRoute>;
  preparePersonalAddressChange?(keyRef: string, kind: PersonalKind, targetId: string, signKey: string, pin: string, endpoint: string): Promise<PreparedRoute>;
  openPersonalSocket(route: string, generation: number, id: number): Promise<void>;
  confirmPersonalSocket(id: number, generation: number, maxFrameBytes: number): Promise<void>;
  sendPersonalSocket(id: number, generation: number, text: string): Promise<void>;
  closePersonalSocket(id: number, generation: number): Promise<void>;
  addListener(name: "onPersonalSocketEvent", cb: (event: PersonalSocketEvent) => void): { remove(): void };
}

export interface PersonalCallbacks {
  kind?: PersonalKind;
  signal?: AbortSignal;
  beforeDial?(): void;
  onClosed?(code: string): void;
  onEvent?(frame: unknown): void;
}

let nextId = 0;
type Waiter<T> = { resolve(value: T): void; reject(error: Error): void };
// An explicit rejection or a replacement connection must not trigger a network retry.
const targetClose: Record<number, string> = {
  4001: "auth/binding-revoked", 4002: "protocol/bad-frame", 4003: "auth/invalid",
  4005: "personal/replaced", 4009: "authority/unavailable",
};

/** One native socket per challenge. Never register it as a managed/control transport. */
export class PersonalSocket {
  private readonly id = ++nextId;
  private generation = 0;
  private readonly native: PersonalNative;
  private readonly callbacks: PersonalCallbacks;
  private listener?: { remove(): void };
  private next?: Waiter<PersonalHandshake | undefined>;
  private waitingForOpen = true;
  private context?: PersonalContext;
  private serial = 0;
  private pending = new Map<string, Waiter<unknown>>();
  private timer?: ReturnType<typeof setTimeout>;
  private closed?: Error;
  private closing?: Promise<void>;

  constructor(native: PersonalNative, callbacks: PersonalCallbacks) {
    this.native = native;
    this.callbacks = callbacks;
  }

  private abort = () => { void this.close("pair/cancelled"); };

  close(code = "closed"): Promise<void> {
    if (this.closed) return this.closing ?? Promise.resolve();
    this.closed = new Error(code);
    this.callbacks.signal?.removeEventListener("abort", this.abort);
    this.listener?.remove();
    clearTimeout(this.timer);
    this.next?.reject(this.closed);
    for (const p of this.pending.values()) p.reject(this.closed);
    this.pending.clear();
    if (this.listener) {
      this.closing = this.native.closePersonalSocket(this.id, this.generation);
      void this.closing.catch(() => {}); // The owner awaits the same close before switching.
    }
    if (this.context) this.callbacks.onClosed?.(code);
    return this.closing ?? Promise.resolve();
  }

  check() {
    if (this.callbacks.signal?.aborted) this.abort();
    if (this.context?.validUntil !== undefined && Date.now() >= this.context.validUntil) void this.close("auth/expired");
    if (this.closed) throw this.closed;
  }

  private event = (e: PersonalSocketEvent) => {
    if (this.closed || e.socketId !== this.id || e.connectionGeneration !== this.generation) return;
    if (e.event === "error" || e.event === "close") {
      void this.close(targetClose[e.code ?? 0] ?? e.errorCode ?? "ERR_PERSONAL_NETWORK");
      return;
    }
    try {
      this.check();
      if (this.waitingForOpen && e.event === "open" && this.next) {
        this.waitingForOpen = false;
        this.next.resolve(undefined);
        this.next = undefined;
        return;
      }
      const text = e.text;
      if (this.waitingForOpen || e.event !== "text" || !text || utf8(text).length > (this.context?.limits.maxFrameBytes ?? 16384)) throw Error();
      const frame = JSON.parse(text);
      if (JSON.stringify(frame) !== text) throw Error(); // Includes duplicate and escaped duplicate keys.
      if (!this.context) {
        const step = parsePersonalHandshake(frame);
        if (!step) throw Error();
        if (step.t === "pair/rejected" || step.t === "connect/rejected") {
          void this.close(step.code);
          return;
        }
        if (!this.next) throw Error();
        this.next.resolve(step);
        this.next = undefined;
        return;
      }
      if (frame?.t === "connect/rejected") {
        // Native storage checks the device-bound evidence. JS only retires the socket.
        const rejection = parsePersonalHandshake(frame);
        if (!rejection || !("revokedProof" in rejection)) throw Error();
        void this.close(rejection.code);
        return;
      }
      if (this.context.kind === "bot" && (frame?.t === "bot/turn/delta" || frame?.t === "bot/turn/terminal")) {
        const event = parseBotServerFrame(text, this.context.limits.maxFrameBytes);
        this.callbacks.onEvent?.(event);
        return;
      }
      if (this.context.kind === "workbench" && (["event", "assistant", "sub_end", "pending_on_host", "approval/request",
        "question/request", "interaction/closed"].includes(frame?.t) || isTerminalEventType(frame?.t))) {
        this.callbacks.onEvent?.(frame);
        return;
      }
      const response = parsePersonalResponse(frame);
      if (!response) throw Error();
      const waiter = this.pending.get(response.id);
      if (!waiter) throw Error();
      this.pending.delete(response.id);
      if (response.ok) waiter.resolve(response.value);
      else {
        waiter.reject(new Error(response.error.code));
        if (response.error.code.startsWith("auth/") || response.error.code === "permission/denied") void this.close(response.error.code);
      }
    } catch { void this.close("protocol/bad-frame"); }
  };

  async open(keyRef: string, endpoint: string | null, prepare?: () => Promise<PreparedRoute>) {
    this.check();
    this.callbacks.beforeDial?.();
    const route = await (prepare ? prepare() : this.native.preparePersonalRoute(keyRef, endpoint));
    this.check();
    this.callbacks.beforeDial?.();
    this.generation = route.connectionGeneration;
    this.listener = this.native.addListener("onPersonalSocketEvent", this.event);
    this.callbacks.signal?.addEventListener("abort", this.abort);
    this.timer = setTimeout(() => void this.close("ERR_PERSONAL_NETWORK"), DEFAULT_LIMITS.reqTimeoutMs);
    await new Promise<PersonalHandshake | undefined>((resolve, reject) => {
      this.next = { resolve, reject };
      this.native.openPersonalSocket(route.routeId, this.generation, this.id).catch(reject);
    });
  }

  // Owner confirmation and the phone decision may arrive in either order.
  waitForDecision(expiresAt: number, decide: () => Promise<"allow" | "deny">) {
    this.check();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.close("pair/expired"), Math.max(0, expiresAt - Date.now()));
    return new Promise<"allow" | "deny">((resolve, reject) => {
      this.next = { reject, resolve: () => reject(new Error("protocol/bad-frame")) };
      decide().then(resolve, reject);
    }).finally(() => { this.next = undefined; });
  }

  exchange(frame: PersonalHandshake) {
    this.check();
    if (!parsePersonalHandshake(frame)) throw new Error("protocol/bad-frame");
    return new Promise<PersonalHandshake | undefined>((resolve, reject) => {
      this.next = { resolve, reject };
      this.native.sendPersonalSocket(this.id, this.generation, JSON.stringify(frame)).catch(reject);
    });
  }

  async authorize(context: PersonalContext) {
    this.check();
    await this.native.confirmPersonalSocket(this.id, this.generation, context.limits.maxFrameBytes);
    this.check();
    this.context = context;
    clearTimeout(this.timer);
    const checkExpiry = () => {
      if (context.validUntil === undefined || this.closed) return;
      const delay = context.validUntil - Date.now();
      if (delay <= 0) void this.close("auth/expired");
      else this.timer = setTimeout(checkExpiry, Math.min(delay, 2_147_483_647));
    };
    checkExpiry();
    this.check();
  }

  async request(method: PersonalRpc["method"], args: unknown, operationId?: string) {
    this.check();
    const id = String(++this.serial);
    const req = this.context && parsePersonalRpc({ t: "req", id, method, args, ...(operationId && { operationId }) }, this.context.kind);
    if (!req || !this.context) throw new Error("protocol/args-invalid");
    const text = JSON.stringify(req);
    if (utf8(text).length > this.context.limits.maxFrameBytes) throw new Error("protocol/args-invalid");
    if (this.pending.size >= DEFAULT_LIMITS.maxInFlight) throw new Error("rate/limited");
    const timer = setTimeout(() => void this.close("ERR_PERSONAL_NETWORK"), DEFAULT_LIMITS.reqTimeoutMs);
    try {
      const value = await new Promise<unknown>((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        this.native.sendPersonalSocket(this.id, this.generation, text).catch(() => void this.close("ERR_PERSONAL_NETWORK"));
      });
      // The server immediately closes a revoked binding after its final acknowledgement.
      if (method !== "personal/device/unbind" || !platformExact(value, { state: v => v === "revoked" })) this.check();
      return value;
    } finally { clearTimeout(timer); }
  }
}
