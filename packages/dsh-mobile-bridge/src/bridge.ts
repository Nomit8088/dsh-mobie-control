/**
 * The P1 bridge: owns durable state, the owner event client, the pending
 * registry, the mobile transport and the loopback admin surface. The Cordis
 * plugin entry (index.ts) only adapts the host context into this class.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { BRIDGE_CAPABILITIES, DEFAULT_LIMITS, PROTOCOL_VERSION } from "../../mobile-protocol/src/constants.ts";
import { BridgeError, toWireError } from "../../mobile-protocol/src/errors.ts";
import { makeResError, makeResOk, type ResFrame, type ReqFrame } from "../../mobile-protocol/src/frames.ts";
import { encodePairingUri } from "../../mobile-protocol/src/qr.ts";
import { b64urlEncode, deriveHostId, newHostBootId, nowMs } from "../../mobile-protocol/src/util.ts";
import { generateEd25519Identity } from "../../mobile-protocol/src/sign.ts";
import { AdminServer } from "./admin.ts";
import { checkConnectionAuthorization } from "./auth.ts";
import { PairingManager, type PairingClaimInput } from "./pairing.ts";
import { PendingManager } from "./pending.ts";
import { OwnerEventClient } from "./owner-client.ts";
import { SessionService, type MobileSink, type SessionControllerLike } from "./sessions.ts";
import { BridgeStore, identityFromStored, newStoreData, type StoreData } from "./store.ts";
import { generateTlsMaterial, localLanAddresses, pickLanAddress, validateTlsMaterial } from "./tls.ts";
import { BRIDGE_VERSION, type BridgeConfig, type HostDescriptor } from "./types.ts";
import { MobileTransport, type MobileConnection } from "./transport.ts";

export interface BridgeContext {
  sessionController: SessionControllerLike;
  userQuestions: { answer(agent: unknown, callId: string, answer: unknown): boolean };
  webServer: { getOrigin(): string };
  connection: { authenticatedUrl(baseUrl: string): string };
  logger: { info(message: string): void; warn(message: string): void; error(message: string): void };
  on(event: "dispose", callback: () => void): void;
}

interface ValidatedSend {
  sessionId: string;
  requestId: string;
  mode: "queue" | "steer";
  content: Array<{ type: "text"; text: string }>;
  clientTimeZone?: string;
}

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new BridgeError("protocol/args-invalid");
  return value as Record<string, unknown>;
}

function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value.length === 0) throw new BridgeError("protocol/args-invalid", key + " must be a non-empty string");
  return value;
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new BridgeError("protocol/args-invalid", key + " must be a string");
  return value;
}

function optionalNumber(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new BridgeError("protocol/args-invalid", key + " must be a safe integer");
  return value;
}

function optionalBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw new BridgeError("protocol/args-invalid", key + " must be a boolean");
  return value;
}

function parseSendArgs(args: Record<string, unknown>): ValidatedSend {
  const sessionId = requireString(args, "sessionId");
  const requestId = requireString(args, "requestId");
  if (!/^[A-Za-z0-9._-]{8,128}$/.test(requestId)) throw new BridgeError("protocol/args-invalid", "requestId must be 8-128 URL-safe characters");
  const mode = args.mode === undefined ? "queue" : args.mode;
  if (mode !== "queue" && mode !== "steer") throw new BridgeError("protocol/args-invalid", "mode must be queue or steer");
  const rawContent = args.content;
  if (!Array.isArray(rawContent) || rawContent.length === 0) throw new BridgeError("protocol/args-invalid", "content must be a non-empty array");
  const content: Array<{ type: "text"; text: string }> = [];
  for (const part of rawContent) {
    const item = asObject(part);
    if (item.type !== "text" || typeof item.text !== "string") throw new BridgeError("protocol/args-invalid", "only text content parts are supported");
    content.push({ type: "text", text: part.text as string });
  }
  const clientTimeZone = optionalString(args, "clientTimeZone");
  return { sessionId, requestId, mode, content, ...(clientTimeZone === undefined ? {} : { clientTimeZone }) };
}

export class Bridge {
  private readonly ctx: BridgeContext;
  private readonly config: BridgeConfig;
  private readonly dataDir: string;
  private store: BridgeStore | undefined;
  private pairing: PairingManager | undefined;
  private sessions: SessionService | undefined;
  private owner: OwnerEventClient | undefined;
  private pending: PendingManager | undefined;
  private transport: MobileTransport | undefined;
  private admin: AdminServer | undefined;
  private hostIdentity: import("../../mobile-protocol/src/sign.ts").Ed25519Identity | undefined;
  private hostId = "";
  private hostName = "";
  private hostBootId = "";
  private wsUrl = "";
  private maintenanceTimer: NodeJS.Timeout | undefined;
  private ownerRetryTimer: NodeJS.Timeout | undefined;
  private stopped = false;
  private started = false;
  private readonly recentLogs: string[] = [];

  constructor(ctx: BridgeContext, config: BridgeConfig) {
    this.ctx = ctx;
    this.config = config;
    const dshHome = process.env.DSH_HOME ?? join(homedir(), ".dsh");
    this.dataDir = config.dataDir ?? join(dshHome, "mobile-bridge");
  }

  get hostDescriptor(): HostDescriptor {
    return {
      hostId: this.hostId,
      name: this.hostName,
      platform: process.platform,
      dshVersion: this.config.dshVersion ?? process.env.DSH_VERSION ?? "unknown",
      bridgeVersion: BRIDGE_VERSION,
    };
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    const store = await this.initializeStore();
    this.store = store;
    const data = store.current;
    this.hostIdentity = identityFromStored(data.host);
    this.hostId = data.host.hostId;
    this.hostName = data.host.hostName;
    this.hostBootId = newHostBootId();
    const tls = data.tls;
    const bindHost = pickLanAddress(this.config.host);
    const port = this.config.port ?? 3780;
    const adminHost = this.config.adminHost ?? "127.0.0.1";
    const adminPort = this.config.adminPort ?? 3781;

    const pairing = new PairingManager(store, {
      hostId: this.hostId,
      hostName: this.hostName,
      hostIdentity: this.hostIdentity,
      tlsFp: tls.spkiFingerprint,
      dshVersion: this.hostDescriptor.dshVersion,
      platform: process.platform,
      bridgeVersion: BRIDGE_VERSION,
      pairTtlMs: this.config.pairTtlMs,
    });
    this.pairing = pairing;

    let pending: PendingManager | undefined;
    const sessions = new SessionService(this.ctx.sessionController, {
      maxMessages: this.config.maxMessages ?? 50,
      onSessionEvent: (sessionId, event) => pending?.onSessionEvent(sessionId, event),
    });
    this.sessions = sessions;

    const owner = new OwnerEventClient(
      {
        getOrigin: () => this.ctx.webServer.getOrigin(),
        authenticatedUrl: (baseUrl) => this.ctx.connection.authenticatedUrl(baseUrl),
        log: (level, message) => this.log(level, message),
      },
      {
        onReady: (info) => {
          this.log("info", "owner $events ready (clientId " + info.clientId.slice(0, 8) + "…)");
          pending?.onOwnerReady({ clientId: info.clientId, generation: info.generation });
        },
        onWaterfall: (frame) => pending?.onWaterfall(frame),
        onCancel: (eventId) => pending?.onCancel(eventId),
        onDisconnect: (reason) => pending?.onOwnerDisconnect(reason),
      },
    );
    this.owner = owner;
    pending = new PendingManager({
      owner,
      userQuestions: this.ctx.userQuestions,
      sessions,
      broadcast: (frame) => {
        for (const connection of this.transport?.readyConnections() ?? []) connection.send(frame);
      },
      sendTo: (connection: MobileSink, frame) => {
        connection.send(frame);
      },
      log: (level, message) => this.log(level, message),
    });
    this.pending = pending;

    const transport = new MobileTransport(
      {
        store,
        hostIdentity: this.hostIdentity,
        hostId: this.hostId,
        hostName: this.hostName,
        platform: process.platform,
        dshVersion: this.hostDescriptor.dshVersion,
        bridgeVersion: BRIDGE_VERSION,
        tls,
        caps: [...BRIDGE_CAPABILITIES],
        hostBootId: this.hostBootId,
        bindHost,
        port,
        adminHost,
        adminPort,
        pairingHandler: (body, remoteIp) => this.handlePairClaim(body, remoteIp),
      },
      {
        onReady: (connection) => {
          this.log("info", "phone authenticated: device=" + (connection.deviceId ?? "?") + " binding=" + (connection.bindingId ?? "?"));
          pending?.sendSnapshotTo(connection);
        },
        onRequest: (connection, frame) => this.handleRequest(connection, frame),
        onClose: (connection, code, reason) => {
          sessions.closeConnection(connection.id);
          this.log("info", "phone disconnected: " + (connection.deviceId ?? "unauthenticated") + " code=" + code + " reason=" + reason);
        },
      },
      (level, message) => this.log(level as "info" | "warn" | "error", message),
    );
    this.transport = transport;
    const started = await transport.start();
    this.wsUrl = started.wsUrl;

    const admin = new AdminServer({
      info: async () => this.adminInfo(),
      newPairing: async (ipOverride?: string) => this.adminNewPairing(ipOverride),
      bindings: () => this.adminBindings(),
      revoke: (input) => this.adminRevoke(input),
      debug: () => this.adminDebug(),
      log: (level, message) => this.log(level, message),
    });
    this.admin = admin;
    await admin.start(adminHost, adminPort);

    this.maintenanceTimer = setInterval(() => {
      void this.pairing?.maintain();
    }, 30_000);
    this.maintenanceTimer.unref?.();

    this.startOwnerWithRetry();
    this.ctx.on("dispose", () => {
      void this.stop();
    });

    const pairingInfo = await this.issuePairing();
    this.log("info", "P1 bridge ready: " + this.wsUrl + " hostId=" + this.hostId + " tlsFp=" + tls.spkiFingerprint);
    this.log("info", "pairing code issued (not logged; read it from the loopback admin API /admin/pair/new), expires " + new Date(pairingInfo.expiresAt).toISOString());
  }

  private async initializeStore(): Promise<BridgeStore> {
    await mkdir(this.dataDir, { recursive: true });
    const store = new BridgeStore({ dataDir: this.dataDir });
    let data: StoreData | undefined;
    try {
      data = await store.load();
      if (!validateTlsMaterial(data.tls).ok) {
        this.log("warn", "stored TLS material is invalid or expired; regenerating (existing phone pins become stale)");
        const hostName = data.host.hostName;
        const generated = await generateTlsMaterial(hostName, localLanAddresses());
        await store.mutate((state) => {
          state.tls = { ...generated.material, createdAt: generated.material.createdAt };
        });
        data = store.current;
      }
    } catch (error) {
      if (!(error instanceof Error) || !/does not exist/.test(error.message)) throw error;
      const identity = await generateEd25519Identity();
      const hostPubKey = b64urlEncode(identity.publicKey);
      const hostId = await deriveHostId(identity.publicKey);
      const hostName = this.config.hostName ?? "DSH Host";
      const generated = await generateTlsMaterial(hostName, localLanAddresses());
      const dataInit = newStoreData({
        host: {
          hostId,
          hostName,
          publicKey: hostPubKey,
          privateKey: b64urlEncode(identity.privateKey),
          createdAt: nowMs(),
        },
        tls: generated.material,
      });
      await store.initialize(dataInit);
      data = store.current;
      this.log("info", "initialized bridge state in " + this.dataDir + " (hostId " + hostId + ")");
    }
    // Persist the boot count so hostBootCount is observable across restarts.
    await store.mutate((state) => {
      state.hostBootCount += 1;
    });
    return store;
  }

  private startOwnerWithRetry(): void {
    const owner = this.owner;
    if (owner === undefined || this.stopped) return;
    owner.start().catch((error: unknown) => {
      this.log("warn", "owner $events client first connect failed: " + (error instanceof Error ? error.message : String(error)) + "; the client keeps retrying in the background");
    });
  }

  private async issuePairing(ipOverride?: string): Promise<{ code: string; expiresAt: number; pairingUri: string; wsUrl: string }> {
    if (this.pairing === undefined) throw new BridgeError("internal/bridge-error", "pairing manager not ready");
    const issued = await this.pairing.issue();
    let wsUrl = this.wsUrl;
    if (ipOverride) {
      try {
        const parsed = new URL(this.wsUrl);
        parsed.hostname = ipOverride;
        wsUrl = parsed.toString();
      } catch {
        // keep default
      }
    }
    const uri = encodePairingUri({
      v: PROTOCOL_VERSION,
      u: wsUrl,
      h: this.hostId,
      hn: this.hostName,
      hk: b64urlEncode(this.hostIdentity?.publicKey ?? new Uint8Array(32)),
      fp: this.store?.current.tls.spkiFingerprint ?? "",
      c: issued.code,
      exp: issued.expiresAt,
    });
    return { code: issued.code, expiresAt: issued.expiresAt, pairingUri: uri, wsUrl };
  }

  private async handlePairClaim(body: unknown, remoteIp: string): Promise<Record<string, unknown>> {
    const input = asObject(body);
    if (input.v !== PROTOCOL_VERSION) throw new BridgeError("protocol/version-unsupported");
    const device = asObject(input.device);
    const proof = asObject(input.claimProof);
    const claim: PairingClaimInput = {
      code: requireString(input, "code"),
      device: {
        deviceId: requireString(device, "deviceId"),
        pubKey: requireString(device, "pubKey"),
        ...(optionalString(device, "platform") === undefined ? {} : { platform: optionalString(device, "platform") }),
        ...(optionalString(device, "appVersion") === undefined ? {} : { appVersion: optionalString(device, "appVersion") }),
      },
      claimProof: { alg: requireString(proof, "alg"), sig: requireString(proof, "sig") },
    };
    if (this.pairing === undefined) throw new BridgeError("internal/bridge-error", "pairing manager not ready");
    const result = await this.pairing.claim(claim, remoteIp);
    return {
      host: result.host,
      binding: result.binding,
      certificate: result.certificate,
      endpoints: { wss: this.wsUrl },
      ...(result.duplicate ? { duplicate: true } : {}),
    };
  }

  private async handleRequest(connection: MobileConnection, frame: ReqFrame): Promise<ResFrame> {
    const id = frame.id;
    const store = this.store;
    if (store === undefined) return makeResError(id, new BridgeError("internal/bridge-error", "store not ready").toWire());
    const authorization = checkConnectionAuthorization(store.current, connection.bindingId, connection.authEpoch);
    if (!authorization.ok) {
      // docs/protocol.md §8.3/§8.5 #4: every request re-checks revocation/epoch.
      // Pending answers get the specific interaction/revoked code (§8.5 #5);
      // every method then closes the still-open socket.
      const isInteractionAnswer = frame.method === "approval/respond" || frame.method === "question/respond";
      const failure = isInteractionAnswer && authorization.code === "auth/binding-revoked"
        ? new BridgeError("interaction/revoked")
        : new BridgeError(authorization.code);
      setImmediate(() => {
        connection.close(authorization.code === "auth/binding-revoked" ? 4001 : 4003, authorization.code, true);
      });
      return makeResError(id, failure.toWire());
    }
    try {
      const args = frame.args;
      switch (frame.method) {
        case "host/info":
          return makeResOk(id, {
            host: this.hostDescriptor,
            caps: [...BRIDGE_CAPABILITIES],
            limits: { ...DEFAULT_LIMITS },
            authEpoch: connection.authEpoch ?? 0,
          });
        case "session/list":
          return makeResOk(id, await this.requireSessions().list());
        case "session/search":
          return makeResOk(id, await this.requireSessions().search({ query: requireString(args, "query") }));
        case "session/create": {
          const cwd = optionalString(args, "cwd");
          const agentPreset = optionalString(args, "agentPreset");
          return makeResOk(id, await this.requireSessions().create({ ...(cwd === undefined ? {} : { cwd }), ...(agentPreset === undefined ? {} : { agentPreset }) }));
        }
        case "session/rename":
          return makeResOk(id, await this.requireSessions().rename({ sessionId: requireString(args, "sessionId"), title: requireString(args, "title") }));
        case "session/fork": {
          const atSeq = optionalNumber(args, "atSeq");
          const allowMigration = optionalBoolean(args, "allowMigration");
          return makeResOk(id, await this.requireSessions().fork({ sessionId: requireString(args, "sessionId"), ...(atSeq === undefined ? {} : { atSeq }), ...(allowMigration === undefined ? {} : { allowMigration }) }));
        }
        case "session/history": {
          const throughSeq = optionalNumber(args, "throughSeq");
          if (throughSeq === undefined) throw new BridgeError("protocol/args-invalid", "throughSeq is required");
          const beforeSeq = optionalNumber(args, "beforeSeq");
          const maxMessages = optionalNumber(args, "maxMessages");
          return makeResOk(id, await this.requireSessions().page({ sessionId: requireString(args, "sessionId"), throughSeq, ...(beforeSeq === undefined ? {} : { beforeSeq }), ...(maxMessages === undefined ? {} : { maxMessages }), ...(args.turnWindow === undefined ? {} : { turnWindow: args.turnWindow }) }));
        }
        case "session/send":
          return makeResOk(id, await this.requireSessions().prompt(parseSendArgs(args)));
        case "session/stop":
          return makeResOk(id, await this.requireSessions().cancel({ sessionId: requireString(args, "sessionId") }));
        case "session/subscribe": {
          const sessionId = requireString(args, "sessionId");
          const assistantStream = optionalBoolean(args, "assistantStream");
          const maxMessages = optionalNumber(args, "maxMessages");
          const value = await this.requireSessions().subscribe(connection, {
            sessionId,
            ...(assistantStream === undefined ? {} : { assistantStream }),
            ...(maxMessages === undefined ? {} : { maxMessages }),
          });
          return makeResOk(id, value);
        }
        case "session/unsubscribe":
          return makeResOk(id, this.requireSessions().unsubscribe(connection.id, requireString(args, "subId")));
        case "session/projections":
          return makeResOk(id, await this.requireSessions().projections({ sessionId: requireString(args, "sessionId") }));
        case "pending/list":
          return makeResOk(id, this.requirePending().list());
        case "approval/respond": {
          const value = requireString(args, "value");
          if (value !== "allowed-once" && value !== "rejected") throw new BridgeError("protocol/args-invalid", "approval value must be allowed-once or rejected");
          return makeResOk(id, await this.requirePending().respond(connection.deviceId ?? "", connection.bindingId, requireString(args, "pendingId"), "approval", { value }));
        }
        case "question/respond": {
          if (!Array.isArray(args.answers)) throw new BridgeError("protocol/args-invalid", "answers must be an array");
          return makeResOk(id, await this.requirePending().respond(connection.deviceId ?? "", connection.bindingId, requireString(args, "pendingId"), "question", { answers: args.answers as Array<{ id: string; selected: string[]; custom?: string }> }));
        }
        default:
          throw new BridgeError("protocol/unknown-method", "unknown method " + frame.method);
      }
    } catch (error) {
      return makeResError(id, toWireError(error));
    }
  }

  private requireSessions(): SessionService {
    if (this.sessions === undefined) throw new BridgeError("internal/bridge-error", "session service not ready");
    return this.sessions;
  }

  private requirePending(): PendingManager {
    if (this.pending === undefined) throw new BridgeError("internal/bridge-error", "pending service not ready");
    return this.pending;
  }

  adminDebug(): Record<string, unknown> {
    return {
      logs: [...this.recentLogs],
      owner: this.owner?.diagnostics() ?? null,
      pending: this.pending?.debugState() ?? null,
      subscriptions: this.sessions?.activeSubscriptionIds() ?? [],
    };
  }

  private adminInfo(): Record<string, unknown> {
    return {
      host: this.hostDescriptor,
      hostPubKey: b64urlEncode(this.hostIdentity?.publicKey ?? new Uint8Array(32)),
      tlsFp: this.store?.current.tls.spkiFingerprint ?? "",
      wsUrl: this.wsUrl,
      adminUrl: this.admin?.url ?? "",
      caps: [...BRIDGE_CAPABILITIES],
      pending: this.pending?.debugState() ?? null,
      startedAt: this.store?.current.hostBootCount ?? 0,
    };
  }

  private async adminNewPairing(ipOverride?: string): Promise<Record<string, unknown>> {
    const issued = await this.issuePairing(ipOverride);
    return {
      code: issued.code,
      expiresAt: issued.expiresAt,
      pairingUri: issued.pairingUri,
      lanAddresses: localLanAddresses(),
      qr: {
        v: PROTOCOL_VERSION,
        u: issued.wsUrl,
        h: this.hostId,
        hn: this.hostName,
        hk: b64urlEncode(this.hostIdentity?.publicKey ?? new Uint8Array(32)),
        fp: this.store?.current.tls.spkiFingerprint ?? "",
        c: issued.code,
        exp: issued.expiresAt,
      },
    };
  }

  private adminBindings(): Record<string, unknown> {
    const data = this.store?.current;
    if (data === undefined) return { items: [] };
    return {
      hostId: this.hostId,
      items: Object.values(data.bindings).map((binding) => {
        const device = data.devices[binding.deviceId];
        return {
          bindingId: binding.bindingId,
          deviceId: binding.deviceId,
          deviceName: device?.name ?? null,
          platform: device?.platform ?? null,
          role: binding.role,
          authEpoch: binding.authEpoch,
          createdAt: binding.createdAt,
          certificateExpiresAt: binding.certificateExpiresAt,
          revokedAt: binding.revokedAt ?? null,
        };
      }),
    };
  }

  private async adminRevoke(input: unknown): Promise<Record<string, unknown>> {
    const body = asObject(input);
    const bindingId = optionalString(body, "bindingId");
    const deviceId = optionalString(body, "deviceId");
    if (bindingId === undefined && deviceId === undefined) throw new BridgeError("protocol/args-invalid", "bindingId or deviceId required");
    // Test/diagnostic hatch: keep sockets open so the per-request authorization
    // check (§8.5 #4) can be exercised deterministically. It never skips the
    // revocation itself; a revoked device's next request is still rejected.
    const closeConnections = optionalBoolean(body, "closeConnections") !== false;
    const store = this.store;
    if (store === undefined) throw new BridgeError("internal/bridge-error", "store not ready");
    const revokedBindings: string[] = [];
    const revokedDevices: string[] = [];
    const revokedEpochs = new Map<string, number>();
    await store.mutate((state) => {
      if (bindingId !== undefined) {
        const binding = state.bindings[bindingId];
        if (binding === undefined) throw new BridgeError("auth/unknown-binding");
        binding.revokedAt = nowMs();
        binding.authEpoch += 1;
        revokedBindings.push(bindingId);
        revokedEpochs.set(bindingId, binding.authEpoch);
      }
      if (deviceId !== undefined) {
        const device = state.devices[deviceId];
        if (device === undefined) throw new BridgeError("auth/unknown-binding");
        device.revokedAt = nowMs();
        revokedDevices.push(deviceId);
        for (const binding of Object.values(state.bindings)) {
          if (binding.deviceId !== deviceId || binding.revokedAt !== undefined) continue;
          binding.revokedAt = nowMs();
          binding.authEpoch += 1;
          revokedBindings.push(binding.bindingId);
          revokedEpochs.set(binding.bindingId, binding.authEpoch);
        }
      }
    });
    let closedConnections = 0;
    const revokeConnections = (bindingIdForFrame: string, connections: MobileConnection[], reason: "device-revoked" | "binding-revoked"): void => {
      const epoch = revokedEpochs.get(bindingIdForFrame) ?? store.current.bindings[bindingIdForFrame]?.authEpoch ?? 0;
      for (const connection of connections) {
        connection.send({
          t: "binding/revoked",
          bindingId: connection.bindingId ?? bindingIdForFrame,
          authEpoch: revokedEpochs.get(connection.bindingId ?? bindingIdForFrame) ?? epoch,
          reason,
          at: nowMs(),
        });
        if (closeConnections) {
          connection.close(4001, "revoked");
          closedConnections += 1;
        }
      }
    };
    for (const revokedDevice of revokedDevices) {
      const connections = this.transport?.activeConnectionsForDevice(revokedDevice) ?? [];
      this.pending?.onDeviceRevoked(revokedDevice, connections);
      const deviceBindings = Object.values(store.current.bindings).filter((binding) => binding.deviceId === revokedDevice);
      for (const binding of deviceBindings) revokeConnections(binding.bindingId, connections.filter((connection) => connection.bindingId === binding.bindingId), "device-revoked");
    }
    const deviceBound = new Set(
      revokedDevices.flatMap((revokedDevice) => Object.values(store.current.bindings).filter((binding) => binding.deviceId === revokedDevice).map((binding) => binding.bindingId)),
    );
    for (const revokedBinding of revokedBindings) {
      if (deviceBound.has(revokedBinding)) continue;
      const connections = this.transport?.activeConnectionsForBinding(revokedBinding) ?? [];
      this.pending?.onBindingRevoked(revokedBinding, connections);
      revokeConnections(revokedBinding, connections, "binding-revoked");
    }
    return { revoked: true, bindings: revokedBindings, devices: revokedDevices, closeConnections, closedConnections };
  }

  private log(level: "info" | "warn" | "error", message: string): void {
    this.recentLogs.push(new Date().toISOString() + " " + level + " " + message);
    if (this.recentLogs.length > 500) this.recentLogs.shift();
    try {
      if (level === "error") this.ctx.logger.error("[mobile-bridge] " + message);
      else if (level === "warn") this.ctx.logger.warn("[mobile-bridge] " + message);
      else this.ctx.logger.info("[mobile-bridge] " + message);
    } catch {
      // Logging must never break the bridge.
    }
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    if (this.ownerRetryTimer !== undefined) clearTimeout(this.ownerRetryTimer);
    if (this.maintenanceTimer !== undefined) clearInterval(this.maintenanceTimer);
    await this.owner?.stop().catch(() => undefined);
    await this.transport?.stop().catch(() => undefined);
    await this.admin?.stop().catch(() => undefined);
    this.started = false;
    this.log("info", "mobile bridge stopped");
  }
}
