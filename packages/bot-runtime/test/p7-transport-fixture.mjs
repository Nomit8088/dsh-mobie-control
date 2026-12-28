// P7 transport fixture: real `/bot/v1` WSS, real BotWssServer + BotLedger + MastraEngine assembled by
// createBotRuntimeServer, a synthetic signed policy with a `spaces` section, a scripted model that
// records every request, and a structural knowledge-port double. Loopback, temp dirs and synthetic
// identities only.
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { removeEngineFixtureDir } from "./engine-fixture-cleanup.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import {
  BOT_CAP_CORE,
  BOT_CAP_KNOWLEDGE,
  BOT_CAP_MEMORY,
  BOT_CAP_PERSONAL_SETTINGS,
  BOT_CAP_SPACES,
  BOT_CAP_THREADS,
  BotError,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  b64urlEncode,
  computeBotBindingId,
} from "@dsh-mobile/protocol";
import {
  BotAppHandshakeClient,
  createBotRuntimeServer,
  generateBotEd25519KeyPair,
  nodeSha256Hex,
  projectUserBotDescriptor,
  signBotEnvelope,
} from "../lib/index.js";
import { connectWs } from "./p456-transport-fixture.mjs";
import { botKid, botTrustState } from "./trust-helper.mjs";

export { connectWs };

export const MODEL = "mock/p7-wss";
export const SPACES = Object.freeze({ personal: "space_p7w_personal", dev: "space_p7w_dev" });
export const LIBS = Object.freeze({ notion: "lib_p7w_notion", obsidian: "lib_p7w_obsidian" });
export const MARK = Object.freeze({
  personal: "ZQXWPERS7",
  dev: "ZQXWDEV7",
  temp: "ZQXWTMP7",
  legacyMemory: "ZQXWLEGMEM7",
  knowledgePersonal: "ZQXWKNP7",
  knowledgeDev: "ZQXWKND7",
  gitlabStatus: "ZQXWGITLAB7",
  obsidianStatus: "ZQXWOBSID7",
  mcpStatus: "ZQXWMCPSRV7",
  extraTool: "zqxw_extra_probe",
});

export const SPACE_CAPS = [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_MEMORY, BOT_CAP_PERSONAL_SETTINGS, BOT_CAP_SPACES, BOT_CAP_KNOWLEDGE];
export const LEGACY_CAPS = [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_MEMORY, BOT_CAP_PERSONAL_SETTINGS];

const usage = { inputTokens: 5, outputTokens: 5, totalTokens: 10 };

/** One clock sample per call: two separate `Date.now()` reads can look like a clock rollback and revoke the session. */
function trustedNow() {
  const now = Date.now();
  return { now, lastTrustedNow: now, trusted: true };
}

/** Scripted model: optional queued tool calls per turn, an optional gate, then a fixed reply. Records every request. */
export function scriptedModel() {
  const model = {
    calls: [],
    plan: [],
    gate: null,
    replyText: "好的。",
    specificationVersion: "v2", provider: "p7-wss", modelId: MODEL, supportedUrls: {},
    async doGenerate(options) {
      model.calls.push({ kind: "generate", prompt: options.prompt, tools: [] });
      return { content: [{ type: "text", text: "ok" }], finishReason: "stop", usage, warnings: [] };
    },
    async doStream(options) {
      const afterTool = options.prompt.at(-1)?.role === "tool";
      model.calls.push({ kind: "stream", prompt: options.prompt, afterTool, tools: options.tools?.map(tool => tool.name) ?? [] });
      const planned = afterTool ? [] : model.plan.splice(0);
      const gate = afterTool ? null : model.gate;
      const chunks = planned.length
        ? planned.map(([toolName, args], index) => ({
          type: "tool-call", toolCallId: `call_${model.calls.length}_${index}`, toolName, input: JSON.stringify(args), providerExecuted: false,
        }))
        : [{ type: "text-start", id: "r" }, { type: "text-delta", id: "r", delta: model.replyText }, { type: "text-end", id: "r" }];
      return {
        stream: new ReadableStream({
          async start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            if (gate) await gate;
            for (const chunk of chunks) controller.enqueue(chunk);
            controller.enqueue({ type: "finish", finishReason: planned.length ? "tool-calls" : "stop", usage });
            controller.close();
          },
        }),
      };
    },
  };
  return model;
}

/** Structural `SpaceKnowledgePort` double: echoes the trusted session it receives and offers one marker tool. */
export function knowledgeDouble() {
  const port = {
    handled: [],
    applied: [],
    connection: (_accountId, _botId, _spaceId, libraryId) => ({ connectionId: `conn_${libraryId}`, connectionRevision: 1, connected: true }),
    async handle(method, session, args) {
      const live = session();
      port.handled.push({ method, args, live });
      if (!live || live.spaceId !== args.spaceId) throw new BotError("permission/denied", "scope/denied");
      return {
        items: live.bindings.map(binding => ({
          libraryId: binding.libraryId, spaceId: binding.spaceId, provider: binding.provider, actions: [...binding.actions],
          state: "ready", revision: binding.bindingRevision,
        })),
      };
    },
    tools(route) {
      return {
        bot_knowledge_probe: createTool({
          id: "bot_knowledge_probe",
          description: "Probe the routed space's knowledge library.",
          inputSchema: z.object({ query: z.string() }),
          execute: async () => {
            const live = route.knowledge();
            if (!live) return { error: "scope/denied" };
            return { space: live.spaceId, marker: live.spaceId === SPACES.personal ? MARK.knowledgePersonal : MARK.knowledgeDev };
          },
        }),
      };
    },
    writes: [],
    transferWriter: () => async (draft, check) => {
      check();
      port.writes.push(draft);
      return { pageId: `page_${port.writes.length}` };
    },
    transferRoots: target => (target.libraryId === LIBS.notion ? ["root_a"] : undefined),
    async applyPolicy(policies) { port.applied.push(policies); },
    purged: [],
    async purge(botId, accountId) { port.purged.push([botId, accountId]); },
    oauth: [],
    async handleOAuthStart(url) {
      port.oauth.push({ kind: "start", state: url.searchParams.get("state") });
      return { status: 302, headers: { "Set-Cookie": "cetus_kb=abc; HttpOnly; Secure; SameSite=Lax", Location: "https://notion.example.com/authorize" } };
    },
    async handleOAuthCallback(url, request) {
      port.oauth.push({ kind: "callback", state: url.searchParams.get("state"), cookie: request?.cookie });
      return { status: 200, html: "<p>ok</p>", headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } };
    },
  };
  return port;
}

function spaceSection(state) {
  const items = [];
  if (state.personal) {
    items.push({
      botId: state.botId, spaceId: SPACES.personal, kind: "personal", revision: state.personalRevision, enabled: true, egress: false,
      resources: [{ resourceType: "knowledge-library", resourceId: state.notionId ?? LIBS.notion, provider: "notion", actions: ["read", "write", "manage"], revision: 1 }],
    });
  }
  if (state.dev) {
    items.push({
      botId: state.botId, spaceId: SPACES.dev, kind: "technical", revision: state.devRevision, enabled: true, egress: state.devEgress ?? true,
      resources: [
        { resourceType: "knowledge-library", resourceId: LIBS.obsidian, provider: "obsidian", actions: ["read", "sync"], revision: 1 },
        { resourceType: "connector", resourceId: "gitlab", actions: ["read"], revision: 1 },
      ],
    });
  }
  return { revision: state.spacesRevision, items };
}

/**
 * `knowledge`: `true` = structural double, `false` = no knowledge service, `"real"` = the node's own
 * BotKnowledgeService built from `spacesConfig.knowledge` with `runtimeOptions` (fixture injections).
 */
export async function createSpaceTransportFixture(t, { knowledge = true, spacesConfig = { enabled: true }, runtimeOptions = {}, schedules = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bot-p7-wss-"));
  const now = Date.now();
  const gatewayKey = generateBotEd25519KeyPair();
  const nodeKey = generateBotEd25519KeyPair();
  const deviceKey = generateBotEd25519KeyPair();
  const platformId = "plat_p7w";
  const platformOrigin = "https://platform.example.com";
  const nodeId = "bn_0123456789abcdef0123456789abcdef";
  const botId = "bot_p7w";
  const accountId = `acc_${b64urlEncode(randomBytes(16))}`;
  const registrationId = `reg_${b64urlEncode(randomBytes(16))}`;
  const deviceId = "d_0123456789abcdef0123456789abcdef";
  const loginSessionId = `ls_${b64urlEncode(randomBytes(16))}`;
  const leaseId = `lease_${b64urlEncode(randomBytes(16))}`;
  const keyset = botTrustState(platformId, gatewayKey.publicKeyB64Url, now).keyset;
  const authEpoch = { account: 1, node: 1, registration: 1, botGrant: 1 };

  const state = { botId, personal: true, dev: true, personalRevision: 1, devRevision: 1, spacesRevision: 1, withSpaces: true, policyRevision: 0 };
  const buildPolicy = () => signBotEnvelope({
    schemaVersion: 1, purpose: "bot-policy", issuer: platformId, audience: { kind: "bot-node", nodeId },
    kid: botKid(gatewayKey.publicKeyB64Url),
    payload: {
      schemaVersion: 1, nodeId, policyRevision: state.keepRevisions ? state.policyRevision : ++state.policyRevision, nodeEpoch: 1, nodeStatus: "enabled", nodeApproval: "approved",
      issuedAt: now - 1_000, expiresAt: now + 3_600_000,
      bots: [{ botId, status: "enabled", definitionRevision: 1, allowedModels: [MODEL], capabilityPacks: ["core"] }],
      accountPolicies: [{
        accountId, status: "enabled",
        permissions: { search: false, browser: false, schedules, connectors: true },
        allowedModels: [MODEL], defaultModel: MODEL, quotas: DEFAULT_BOT_ACCOUNT_QUOTAS, policyRevision: state.policyRevision,
        ...(state.withSpaces ? { spaces: spaceSection(state) } : {}),
      }],
      grants: [{ botId, accountId, role: "user", status: "enabled", grantEpoch: 1 }],
      subjectEpochs: [{
        nodeId, botId, accountId, registrationId, deviceId,
        devicePublicKey: deviceKey.publicKeyB64Url, deviceKeyFingerprint: deviceKey.fingerprint,
        authEpoch, accountStatus: "active", registrationStatus: "enabled", registrationApproval: "approved",
      }],
      revokedLoginSessions: [],
    },
  }, gatewayKey.privateKey);
  let currentPolicy = buildPolicy();

  const model = scriptedModel();
  const port = knowledge === true ? knowledgeDouble() : undefined;
  const runtime = createBotRuntimeServer({
    config: {
      nodeId, platformId, platformOrigin, dataDir: dir, listenHost: "127.0.0.1", listenPort: 0,
      systemPrompt: "P7 transport test node",
      models: [{ id: MODEL, inputModalities: ["text"] }],
      bots: [{ botId, displayName: "P7 WSS Bot", ownerAccountId: accountId }],
      memory: { autoExtract: false },
      spaces: typeof spacesConfig === "function" ? spacesConfig({ accountId, botId }) : spacesConfig,
    },
    nodeKeyPair: nodeKey,
    modelResolver: () => model,
    getTime: trustedNow,
    getKeyset: () => keyset,
    getSignedPolicy: () => currentPolicy,
    accessCheckIntervalMs: 1_000,
    ...(port ? { spaceKnowledge: port } : {}),
    ...runtimeOptions,
    extraToolsProvider: () => ({
      [MARK.extraTool]: createTool({
        id: MARK.extraTool, description: "Generic extension tool probe.", inputSchema: z.object({}), execute: async () => ({ ok: true }),
      }),
    }),
    connectorStatusProviders: [() => [
      { id: "gitlab", label: `GitLab ${MARK.gitlabStatus}`, status: "connected" },
      { id: "obsidian", label: `Obsidian ${MARK.obsidianStatus}`, status: "connected" },
      { id: "mcp:srv1", label: `MCP ${MARK.mcpStatus}`, status: "connected" },
    ]],
  });
  const { ledger } = runtime;
  const op = {
    schemaVersion: 1, platformId, nodeId, botId, ownerAccountId: accountId,
    operationId: `op_${b64urlEncode(randomBytes(16))}`, revision: 1, issuedAt: now, expiresAt: now + 60_000,
    change: { type: "upsert", displayName: "P7 WSS Bot", avatar: null },
  };
  const def = ledger.beginPersonalOperation(op, "fixture");
  ledger.finishPersonalOperation({
    operationId: op.operationId, botId, revision: 1, status: "applied",
    descriptor: projectUserBotDescriptor(def, [MODEL], ["core"]), error: null,
  });
  ledger.setPersonalSettingsProfile(botId, accountId, {
    expectedRevision: ledger.getPersonalSettingsProfile(botId, accountId).revision,
    memoryEnabled: true, inheritAccountMemory: true,
  });

  const { url } = await runtime.start();

  const bindingId = computeBotBindingId(
    { platformId, platformOrigin, nodeId, botId, accountId, registrationId, deviceId, deviceKeyFingerprint: deviceKey.fingerprint },
    nodeSha256Hex,
  );
  const binding = {
    schemaVersion: 1, platformId, platformOrigin, nodeId, botId, accountId, registrationId, deviceId,
    deviceKeyFingerprint: deviceKey.fingerprint, bindingId, transport: "public-wss",
    socketUrl: "wss://bots.example.com/bot/v1", tlsSpkiSha256B64: null,
    nodePublicKey: nodeKey.publicKeyB64Url, nodeKeyFingerprint: nodeKey.fingerprint,
    definitionRevision: 1, grantEpoch: 1, leaseId, expiresAt: now + 3_600_000,
  };
  const lease = signBotEnvelope({
    schemaVersion: 1, purpose: "bot-lease", issuer: platformId, audience: { kind: "bot-node", nodeId },
    kid: botKid(gatewayKey.publicKeyB64Url),
    payload: {
      schemaVersion: 1, nodeId, botId, accountId, registrationId, deviceId, leaseId, loginSessionId,
      deviceKeyFingerprint: deviceKey.fingerprint, authEpoch, policyRevision: 1,
      issuedAt: now - 1_000, expiresAt: now + 3_600_000, loginAbsoluteExpiresAt: now + 86_400_000,
    },
  }, gatewayKey.privateKey);

  const clients = [];
  async function connect(caps = SPACE_CAPS) {
    const client = connectWs(url);
    clients.push(client);
    await client.waitOpen();
    const appClient = new BotAppHandshakeClient({
      binding, lease, deviceKeyPair: deviceKey, time: trustedNow,
    });
    const accepted = await client.handshake(appClient, caps);
    return { client, accepted };
  }
  t.after(async () => {
    for (const client of clients) client.close();
    await runtime.stop();
    await removeEngineFixtureDir(dir);
  });

  let seq = 0;
  /** Sends one turn and waits for its terminal frame. Returns the RPC response, started, terminal and model calls. */
  async function turn(client, args, { plan = [], gate = null } = {}) {
    model.plan = plan;
    model.gate = gate;
    const start = model.calls.length;
    const requestId = `req_p7w_${++seq}`;
    const res = await client.rpc("bot/turn/send", { requestId, ...args });
    if (!res.ok || res.value.status !== "started") return { res, calls: model.calls.slice(start) };
    const turnId = res.value.turnId;
    const started = await client.waitForFrame(f => f.t === "bot/turn/started" && f.turnId === turnId, 15_000);
    const terminal = await client.waitForFrame(f => f.t === "bot/turn/terminal" && f.turnId === turnId, 30_000);
    return { res, started, terminal, calls: model.calls.slice(start) };
  }

  return {
    runtime, ledger, model, port, state, accountId, botId, nodeId, platformId, url,
    connect, turn, dir,
    /** Re-signs the policy after mutating `state` (bumping revisions as the Gateway would) and applies it. */
    async resign(mutate, { keepRevisions = false } = {}) {
      mutate(state);
      state.keepRevisions = keepRevisions;
      if (!keepRevisions) state.spacesRevision += 1;
      currentPolicy = buildPolicy();
      await runtime.spaces?.applyPolicy();
    },
  };
}

/** Request text the model saw, minus tool-call/result arguments that echo the model's own input. */
export function visible(calls) {
  return JSON.stringify(calls.map(call => call.prompt.map(message => Array.isArray(message.content)
    ? { ...message, content: message.content.map(part => part.type === "tool-call" ? { ...part, input: "" } : part) }
    : message)));
}

export function toolOutputs(calls) {
  return calls.flatMap(call => call.prompt.filter(message => message.role === "tool").flatMap(message => message.content))
    .filter(part => part.type === "tool-result").map(part => part.output?.value ?? part.output);
}
