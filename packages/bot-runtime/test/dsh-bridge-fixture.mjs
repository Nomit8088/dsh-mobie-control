import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { Server as HttpsServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deriveHostId, generateEd25519Identity } from "@dsh-mobile/protocol";
import { Bridge } from "../../dsh-mobile-bridge/src/bridge.ts";
import { BotDshTransport, botDshEndpointFor } from "../../dsh-mobile-bridge/src/bot-dsh-transport.ts";
import { ControlSettingsService } from "../../dsh-mobile-bridge/src/control-settings.ts";
import { PendingManager } from "../../dsh-mobile-bridge/src/pending.ts";
import { createNodePlatformTransport } from "../../dsh-mobile-bridge/src/platform-http.ts";
import { PlatformPlane } from "../../dsh-mobile-bridge/src/platform-plane.ts";
import { SessionService } from "../../dsh-mobile-bridge/src/sessions.ts";
import { generateTlsMaterial } from "../../dsh-mobile-bridge/src/tls.ts";
import { MobileTransport } from "../../dsh-mobile-bridge/src/transport.ts";
import { WorkspaceService } from "../../dsh-mobile-bridge/src/workspaces.ts";

/** Real fixed-owner control and WSS dispatch, with a fixture DSH persistence provider and session controller. */
export async function startDshBridgeFixture(t, {
  origin, gatewayPort, platformId, title = "Workstation", tailnetIp = "100.64.1.2", tailnetDns, startOffline = false,
  onPrompt, onCreate, onList,
}) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "bot-dsh-bridge-fixture-"));
  const history = mkdirSync(join(root, "history"), { recursive: true });
  const dataDir = mkdirSync(join(root, "authority"), { recursive: true });
  const cwd = mkdirSync(join(root, "workspace"), { recursive: true });
  const hostIdentity = await generateEd25519Identity();
  const hostId = await deriveHostId(hostIdentity.publicKey);
  const identity = { hostId, bootId: "fixture-boot", canonicalRoot: history, physicalDomain: "fixture",
    providerGeneration: hostId, bridgeVersion: "fixture", providerSha256: "a".repeat(64), backendVersion: "fixture", backendSha256: "b".repeat(64) };
  let providerClosed = false;
  const plane = new PlatformPlane({
    hostId, hostName: title, hostIdentity, origin, platformId, dataDir, dshVersion: "fixture", bridgeVersion: "fixture",
    provider: { identity: () => providerClosed ? undefined : identity, list: async () => [],
      unattributedChange() {}, close() { providerClosed = true; } },
    transport: createNodePlatformTransport({ baseUrl: `http://127.0.0.1:${gatewayPort}`, origin }),
  });
  const workspaceId = "workspace-fixture";
  const sessionId = "session-fixture";
  const workspace = { id: workspaceId, path: cwd, title: `${title} workspace`, createdAt: "2026-12-08", updatedAt: "2026-12-08", sessionIds: [sessionId] };
  const rows = new Map([[sessionId, { sessionId, cwd, running: true, blank: false, projections: { values: { title: `${title} session` } } }]]);
  const calls = { create: [], prompt: [], cancel: [], rename: [] };
  const controller = {
    async list() { await onList?.(); return { items: [...rows.values()] }; },
    async search() { return { items: [...rows.values()], hasMore: false }; },
    async page() { return { records: [{ type: "event", event: { seq: 1, type: "assistant/message", time: Date.now(),
      data: { message: { content: [{ type: "text", text: `Previously on ${title}` }] } } } }], hasMore: false }; },
    async projections() { return { values: { sessionListMetadata: { blank: false } } }; },
    async resolveAgent(id) { return { agent: { session: { id }, status: rows.get(id)?.running ? "running" : "idle", options: {} } }; },
    async create(args) {
      calls.create.push(args);
      await onCreate?.(args);
      const newId = `fixture-created-${calls.create.length}`;
      rows.set(newId, { sessionId: newId, cwd, running: false, blank: true });
      workspace.sessionIds.push(newId);
      return { sessionId: newId };
    },
    async rename(args) {
      calls.rename.push(args);
      rows.get(args.sessionId).projections = { values: { title: args.title } };
      return { title: args.title, seq: 1 };
    },
    async prompt(args) {
      calls.prompt.push(args);
      await onPrompt?.(args);
      Object.assign(rows.get(args.sessionId), { running: true, blank: false });
      return { accepted: true };
    },
    cancel(args) {
      calls.cancel.push(args);
      rows.get(args.sessionId).running = false;
      return { accepted: true };
    },
  };
  const ctx = { sessionController: controller, get: () => undefined };
  const bridge = new Bridge(ctx, { dataDir });
  bridge.platformPlane = plane;
  bridge.store = { current: {} };
  bridge.workspaces = new WorkspaceService({ list: () => [workspace], get: id => id === workspaceId ? workspace : undefined, archivedSessionIds: [] }, undefined);
  bridge.sessions = new SessionService(controller, { workspaceOwnership: () => bridge.workspaces.ownershipIndex() });
  bridge.pending = new PendingManager({ sessions: bridge.sessions });
  bridge.controls = new ControlSettingsService(ctx, controller);
  const { material: tls } = await generateTlsMaterial(title, [tailnetIp]);
  const bot = new BotDshTransport({
    admission: plane.admission, available: () => plane.businessAvailable, createHandshake: () => plane.createBotDshHandshake(),
    maxFrameBytes: 1024 * 1024, onRequest: (scope, frame) => bridge.handleBotDshRequest(scope, frame),
    onClose: connectionId => bridge.sessions.closeConnection(connectionId),
  });
  const unsubscribe = plane.authority.onPolicyChange(() => bot.recheckConnections());
  const transport = new MobileTransport({ tls, bindHost: tailnetIp, port: 0, platformRequired: true,
    platformTransport: { origin, createSession: () => plane.createHandshakeSession(), admission: plane.admission },
    isPlatformAvailable: () => plane.businessAvailable, botDshTransport: bot,
  }, { onRequest: (conn, frame) => bridge.handleRequest(conn, frame), onClose() {} }, () => {});
  let stopping;
  const stopListening = () => stopping ??= transport.stop();
  t.after(async () => {
    unsubscribe();
    await stopListening();
    bridge.pending.dispose();
    bridge.sessions.dispose();
    await plane.stop();
    rmSync(root, { recursive: true, force: true });
  });
  // Limit the listener to loopback while keeping the production Tailnet address checks and registration.
  const listen = HttpsServer.prototype.listen;
  const shim = t.mock.method(HttpsServer.prototype, "listen", function (port, bindHost, callback) {
    assert.equal(bindHost, tailnetIp);
    return listen.call(this, port, "127.0.0.1", callback);
  });
  let starting;
  try { starting = transport.start(); }
  finally { shim.mock.restore(); }
  const { port } = await starting;

  await plane.start({ registerHost: false });
  const endpoint = { socketUrl: `wss://${tailnetIp}:${port}/mobile/v3`, tlsSpkiSha256B64: Buffer.from(tls.spkiFingerprint, "base64url").toString("base64") };
  const botEndpoint = botDshEndpointFor(endpoint.socketUrl, tailnetDns);
  assert.ok(botEndpoint);
  await plane.reportBusinessEndpoint(endpoint, botEndpoint);
  assert.equal((await plane.registerHost()).approval, "pending");
  assert.equal(plane.time().trusted, true);
  if (startOffline) await stopListening();
  return { plane, hostId, domainId: plane.domain.domainId, endpoint, botEndpoint, port, pin: tls.spkiFingerprint,
    tls, calls, workspaceId, sessionId, cwd, stopListening };
}
