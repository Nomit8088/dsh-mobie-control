import assert from "node:assert/strict";
import test from "node:test";
import { AttachmentService } from "../../../packages/dsh-mobile-bridge/src/attachments.ts";
import { Bridge } from "../../../packages/dsh-mobile-bridge/src/bridge.ts";
import { SessionService } from "../../../packages/dsh-mobile-bridge/src/sessions.ts";
import { WorkspaceService } from "../../../packages/dsh-mobile-bridge/src/workspaces.ts";
import { taskRegistry, taskSession, taskWorkspace } from "../../../packages/dsh-mobile-bridge/test/fixtures/task-environment.mjs";
import { connectExclusive, fixture } from "./platform-business-harness.mjs";

const sessionId = "new-session";
const file = { localId: "u_file001", kind: "file", name: "memo.txt", byteLength: 2, uri: "file:///cache/memo.txt" };

// Exercise the real store, RPC, Bridge authorization, session and attachment adapters with an RC1-shaped host.
async function setup(t, enabled) {
  const identity = fixture();
  const workspace = taskWorkspace("w");
  const session = { ...taskSession(sessionId), id: sessionId, seq: 0 };
  const agent = { id: sessionId, session };
  const calls = [], prompts = [], uploads = [];
  const services = {
    workspaceRegistry: taskRegistry([workspace]),
    agents: new Map(), sessions: new Map(),
    sessionQuery: { async observeSession(id) {
      assert.equal(services.sessions.get(id), session);
      return { source: "live", header: session.header, cursor: session.seq - 1, data: session.readonlyView(), [Symbol.dispose]() {} };
    } },
    sandboxPolicy: { resolve: ({ session }) => ({ workspaceRoot: session.header.cwd, sessionId: session.id }) },
    subagents: { rootOf: caller => caller },
    agentTeams: {
      isEnabled(caller) { assert.equal(caller, agent); return enabled; },
      async setEnabled(caller, value) { assert.equal(caller, agent); enabled = value; session.seq++; },
    },
  };
  const controller = {
    async create({ workspaceId }) {
      assert.equal(workspaceId, workspace.id);
      workspace.sessionIds.push(sessionId);
      services.sessions.set(sessionId, session);
      services.agents.set(sessionId, agent);
      return { sessionId };
    },
    // RC1 keeps blank=true through team/mode and prompt admission, until the first turn/start.
    async list() { return { items: workspace.sessionIds.map(sessionId => ({ sessionId, blank: true, agentAvailable: true })) }; },
    async resolveAgent(id) { return { agent: services.agents.get(id) }; },
    async prompt(request) { prompts.push({ sessionId: request.sessionId, content: request.content, enabled }); return { accepted: true }; },
  };
  const host = { sessionController: controller, get: name => services[name] };
  const bridge = new Bridge(host, {});
  bridge.store = { current: { version: 3 } };
  bridge.workspaces = new WorkspaceService(services.workspaceRegistry, undefined, { host });
  bridge.sessions = new SessionService(controller, { workspaceOwnership: () => bridge.workspaces.ownershipIndex() });
  bridge.attachments = new AttachmentService({ fileUploads: { async uploadStream({ sessionId, name, data }) {
    uploads.push({ sessionId, name, bytes: [...Buffer.concat(await Array.fromAsync(data))] });
    return { receiptId: "file-receipt" };
  } } });
  const principal = { accountId: identity.accountId };
  const context = { mode: "exclusive", principal, actions: ["session.read", "session.create"] };
  const policy = { mode: "exclusive", exclusiveOwnerAccountId: identity.accountId };
  bridge.platformPlane = { admission: { recheckConnection: () => ({ admit: true }) }, authority: { effectivePolicy: () => policy } };
  const connection = { platformPrincipal: principal, platformContext: context, platformAuthorization: { mode: "exclusive" },
    deviceId: identity.deviceId, bindingId: identity.bindingId, capturePublicationGuard: () => () => {},
    signal: new AbortController().signal, negotiatedCapabilities: bridge.platformCapabilities(false, context) };
  const drafts = new Map();
  const { store } = await connectExclusive(t, identity, {
    settings: { get: async key => drafts.get(key) ?? null, set: async (key, value) => drafts.set(key, value), delete: async key => drafts.delete(key) },
    rpc: frame => { calls.push(frame.method); return bridge.handleRequest(connection, frame); },
  });
  store.selectWorkspace(workspace.id);
  const target = store.newSessionTarget();
  assert.ok(target);
  const save = draft => store.saveNewSessionDraft(target, draft);
  const send = draft => store.sendNewSessionDraft(target, draft, { save, accepted: () => save(null), readAttachment: async () => Uint8Array.of(1, 2) });
  return { calls, prompts, uploads, send, read: () => store.loadNewSessionDraft(target), services };
}

for (const desired of [true, false, undefined]) {
  test(`first prompt with attachment on a blank RC1 session uses Team ${desired ?? "host default"}`, async t => {
    const f = await setup(t, !desired);
    const draft = { text: "第一行\n第二行", attachments: [file], ...(desired === undefined ? {} : { teamEnabled: desired }) };
    assert.equal(await f.send(draft), "sent");
    const steps = desired === undefined ? [] : ["session/team/get", "session/team/update", "session/team/get"];
    assert.deepEqual(f.calls.slice(f.calls.indexOf("session/create")), ["session/create", ...steps,
      "attachment/begin", "attachment/chunk", "attachment/commit", "session/send", "session/list", "workspace/list"]);
    assert.deepEqual(f.uploads, [{ sessionId, name: file.name, bytes: [1, 2] }]);
    assert.deepEqual(f.prompts, [{ sessionId, enabled: desired ?? true, content: [
      { type: "text", text: draft.text }, { type: "file", receiptId: "file-receipt" },
    ] }]);
    assert.equal(await f.read(), null);
  });
}

test("Team rejection retains the original session and draft without uploading or sending", async t => {
  const f = await setup(t, false);
  f.services.agentTeams.setEnabled = async () => { throw Object.assign(new Error(), { code: "session/agent-busy" }); };
  const draft = { text: "首发", attachments: [file], teamEnabled: true };
  await assert.rejects(f.send(draft), { code: "session/agent-busy" });
  assert.deepEqual(await f.read(), { ...draft, sessionId });
  assert.equal(f.calls.filter(method => method === "session/create").length, 1);
  assert.equal(f.calls.some(method => method.startsWith("attachment/") || method === "session/send"), false);
  assert.deepEqual(f.prompts, []);
  assert.deepEqual(f.uploads, []);
});
