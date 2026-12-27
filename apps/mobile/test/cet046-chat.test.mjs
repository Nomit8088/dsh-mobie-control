import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as protocol from "@dsh-mobile/protocol";
import { KNOWLEDGE_REQUESTS_KEY } from "../src/store/private-requests.ts";
import { metrics, codexColors } from "../src/ui/codex/palette.ts";
import { BOT_CLIENT_CAPS, supportsBotKnowledgeHub } from "../src/transport/bot-connection.ts";
import { createTaskHarness, HOST_1, HOST_2, waitFor } from "./support/bot-task-harness.mjs";
import {
  deferred, newSpacesState, spacesNode, SPACES_CAPS, SPACES_MARKERS,
  LIB_NOTION, LIB_OBSIDIAN, SPACE_TECH, SPACE_PERSONAL,
} from "./support/bot-spaces-node.mjs";

const { BOT_CAP_KNOWLEDGE_HUB } = protocol;
const caps = [...SPACES_CAPS, BOT_CAP_KNOWLEDGE_HUB];
const markers = { ...SPACES_MARKERS, knowledgeHub: true };
const commit = "a".repeat(40);
const draft = { ref: "notes/a.md", title: "排查笔记", text: "\n\n记录原文\n" };
const calls = (h, kind) => h.rpcCalls.filter(call => call.method === `bot/knowledge/${kind}`);
const view = (spaceId, libraryId, provider = "obsidian") => ({ spaceId, libraryId, provider, revision: 2,
  state: "ready", actions: ["read", "manage", "write", ...(provider === "obsidian" ? ["sync"] : [])],
  ...(provider === "notion" && { roots: [{ rootId: "root", title: "收件箱" }] }) });

// Signed App connection, strict protocol frame parsing and actual topic/knowledge stores. Only the peer is a fixture.
async function open(t, options = {}) {
  const state = newSpacesState({ libraries: {
    [SPACE_TECH]: [view(SPACE_TECH, LIB_OBSIDIAN), view(SPACE_TECH, LIB_NOTION, "notion")],
    [SPACE_PERSONAL]: [view(SPACE_PERSONAL, LIB_OBSIDIAN)],
  } });
  const fallback = spacesNode(state);
  const git = { libraryId: LIB_OBSIDIAN, label: "资料", provider: "obsidian", mode: "bot", autoSync: false,
    suggest: true, revision: 2, managed: false, branch: "main" };
  const notion = { ...git, libraryId: LIB_NOTION, provider: "notion", suggest: false };
  delete notion.branch;
  Object.assign(state, { git, notion, defaultSpaceId: SPACE_TECH, count: 0 });
  const h = await createTaskHarness(t, { caps, markers, history: threadId => state.messages[threadId] ?? [], ...options,
    handle(frame, reply, reject, ws) {
      const { method, args } = frame;
      if (state.intercept?.(frame, reply, reject, ws)) return true;
      switch (method) {
        case "bot/knowledge/catalog": reply({ items: [git, notion], notionAvailable: true,
          ...(state.defaultSpaceId && { defaultSpaceId: state.defaultSpaceId }) }); break;
        case "bot/knowledge/default": state.defaultSpaceId = args.defaultSpaceId; reply({ defaultSpaceId: args.defaultSpaceId }); break;
        case "bot/knowledge/register": reply({ item: { ...git, libraryId: "new", label: args.label } }); break;
        case "bot/knowledge/forget": reply({ removed: true }); break;
        case "bot/knowledge/settings":
          Object.assign(git, { suggest: args.suggest, autoSync: args.autoSync, mode: args.mode, revision: args.expectedRevision + 1 });
          reply({ item: git }); break;
        case "bot/knowledge/browse": reply({ items: [{ ref: draft.ref, kind: "note", title: draft.title }], freshness: "fresh" }); break;
        case "bot/knowledge/status": reply({ botCommit: commit, hosts: [{ hostId: HOST_1, state: "current", label: "电脑" }], events: [] }); break;
        case "bot/knowledge/pull": reply({ state: "pulled", commit }); break;
        case "bot/knowledge/preview": {
          const { threadId, spaceId, ...note } = args;
          reply({ ...note, previewId: `preview_${++state.count}`, expiresAt: Date.now() + 60_000, baseVersion: commit,
            mode: args.libraryId === LIB_NOTION ? notion.mode : git.mode, ...state.override });
          break;
        }
        case "bot/knowledge/confirm": reply({ previewId: args.previewId, ...(args.decision === "cancel" ? { state: "cancelled" }
          : args.libraryId === LIB_NOTION ? { state: "written", pageId: "new_child" } : { state: "pending" }) }); break;
        case "bot/knowledge/receipt": reply({ previewId: args.previewId, state: "indexed", commit }); break;
        default: return fallback(frame, reply, reject, ws);
      }
      return true;
    },
  });
  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active?.historyLoaded && h.store.spaces.getSnapshot().loaded);
  return { h, state, k: h.store.knowledge, s: h.store.spaces };
}

async function turn(h, text = "解释一下") {
  const result = await h.store.sendMessage(text);
  assert.equal(result.ok, true, JSON.stringify(result));
  await waitFor(() => h.store.getSnapshot().active.messages.at(-1)?.messageId === `assistant:${result.turnId}`);
  return h.store.getSnapshot().active.messages.at(-1);
}

async function bound(t) {
  const context = await open(t);
  const { h, k } = context;
  const thread = await h.store.createThread();
  assert.equal((await k.list(SPACE_TECH)).ok, true);
  const message = await turn(h);
  return { ...context, thread, message };
}

test("hub requires accepted knowledge and spaces plus its marker; legacy peers receive no new requests", async t => {
  assert.ok(BOT_CLIENT_CAPS.includes(BOT_CAP_KNOWLEDGE_HUB));
  const ctx = { negotiatedCaps: caps, ...markers };
  assert.ok(supportsBotKnowledgeHub(ctx));
  for (const patch of [{ spaces: false }, { knowledge: false }, { knowledgeHub: false }, { negotiatedCaps: SPACES_CAPS }, { threadId: "group:g" }]) {
    assert.equal(supportsBotKnowledgeHub({ ...ctx, ...patch }), false);
  }
  const { h, k } = await open(t, { markers: SPACES_MARKERS });
  await h.store.createThread();
  await waitFor(() => h.store.spaces.getSnapshot().loaded);
  assert.equal((await k.catalog()).code, "capability/unavailable");
  assert.equal(calls(h, "catalog").length, 0);
  assert.ok((await k.list(SPACE_TECH)).ok);
});

test("catalog bootstrap and settings never cache credentials; browse, status and pull use the requested space and host", async t => {
  const { h, k } = await open(t);
  assert.ok((await k.catalog()).ok);
  assert.deepEqual(calls(h, "catalog")[0].args, { threadId: "thr_main" });
  const registration = await k.register({ provider: "obsidian", label: "新库", remoteUrl: "https://git.example.org/u/notes.git", branch: "main", token: "test-token" });
  assert.ok(registration.ok, JSON.stringify(registration));
  assert.equal(k.getSnapshot().catalog.items.at(-1).libraryId, "new");
  assert.doesNotMatch(JSON.stringify(k.getSnapshot()), /test-token|git\.example/);
  assert.equal((await k.browse(SPACE_TECH, LIB_OBSIDIAN)).value.items[0].ref, draft.ref);
  const status = (await k.status(SPACE_TECH, LIB_OBSIDIAN)).value;
  assert.equal((await k.pull(SPACE_TECH, LIB_OBSIDIAN, HOST_1, status.botCommit)).value.state, "pulled");
  assert.deepEqual(calls(h, "pull")[0].args, { threadId: "thr_main", spaceId: SPACE_TECH, libraryId: LIB_OBSIDIAN, hostId: HOST_1, baseVersion: commit });
  assert.ok((await k.settings(SPACE_TECH, LIB_OBSIDIAN, { mode: "dsh", suggest: false, autoSync: false, expectedRevision: 2 })).ok);
  assert.equal(k.getSnapshot().catalog.items.find(item => item.libraryId === LIB_OBSIDIAN).suggest, false);
});

test("removing an unbound registration needs explicit consent and an exact server receipt before eviction", async t => {
  const { h, state, k } = await open(t);
  await k.catalog();
  await k.register({ provider: "obsidian", label: "新库", remoteUrl: "https://git.example.org/u/notes.git", branch: "main" });
  assert.equal((await k.forget("new", 2)).code, "confirmation/required");
  assert.equal(calls(h, "forget").length, 0);
  state.intercept = ({ method }, reply) => {
    if (method !== "bot/knowledge/forget") return false;
    reply({ removed: false });
    return true;
  };
  assert.equal((await k.forget("new", 2, { confirmed: true })).ok, false);
  assert.equal(k.getSnapshot().catalog.items.at(-1).libraryId, "new");
  state.intercept = null;
  assert.ok((await k.forget("new", 2, { confirmed: true })).ok);
  assert.deepEqual(calls(h, "forget").at(-1).args, { libraryId: "new", expectedRevision: 2, threadId: "thr_main" });
  assert.equal(k.getSnapshot().catalog.items.some(item => item.libraryId === "new"), false);
});

test("default applies only at creation, with no later rebind of empty topics or overwrite of an explicit clear", async t => {
  const { h, k, s, state } = await open(t);
  assert.ok((await k.setDefault(SPACE_PERSONAL)).ok);
  assert.equal(s.getSnapshot().selection, null);
  const earlier = await h.store.createThread();
  assert.deepEqual(s.getSnapshot().selection, { mode: "bind", threadId: earlier.threadId, spaceId: SPACE_PERSONAL });
  assert.ok((await k.setDefault(SPACE_TECH)).ok);
  assert.equal(s.sendTarget(earlier.threadId), SPACE_PERSONAL);
  const next = await h.store.createThread();
  assert.equal(s.sendTarget(next.threadId), SPACE_TECH);
  await h.store.selectThread(earlier.threadId);
  await waitFor(() => s.getSnapshot().loaded);
  assert.equal(s.sendTarget(earlier.threadId), undefined);
  const gate = deferred();
  state.intercept = ({ method }, reply) => {
    if (method !== "bot/knowledge/catalog") return false;
    void gate.promise.then(() => reply({ items: [], notionAvailable: false, defaultSpaceId: SPACE_PERSONAL }));
    return true;
  };
  const creating = h.store.createThread();
  await waitFor(() => calls(h, "catalog").length === 3);
  s.choose(null);
  gate.resolve();
  assert.equal(s.sendTarget((await creating).threadId), undefined);
  const explicit = await h.store.createThread(undefined, undefined, SPACE_TECH);
  assert.equal(s.sendTarget(explicit.threadId), SPACE_TECH, "explicit citation target wins over the saved default");
});

test("citation sends a single scoped locator without title or content; switching spaces clears it and forbids a temporary turn export", async t => {
  const { h, k, s } = await open(t);
  await h.store.createThread();
  await Promise.all([k.list(SPACE_TECH), k.list(SPACE_PERSONAL)]);
  assert.equal(k.cite(SPACE_PERSONAL, LIB_OBSIDIAN, draft.ref, "other").ok, false);
  assert.ok(k.cite(SPACE_TECH, LIB_OBSIDIAN, draft.ref, "private title").ok);
  const reply = await turn(h);
  const sent = h.rpcCalls.find(c => c.method === "bot/turn/send").args;
  assert.equal(sent.spaceTarget, SPACE_TECH);
  assert.deepEqual(JSON.parse(sent.text.split("\n").at(-1)), { libraryId: LIB_OBSIDIAN, ref: draft.ref });
  assert.match(sent.text, /bot_knowledge_read/);
  assert.doesNotMatch(sent.text, /private title|记录原文/);
  assert.equal(k.getSnapshot().reference, null);
  assert.equal(k.getSnapshot().sentReference.requestId, h.store.knowledgeMessageRoute(reply).requestId);
  k.cite(SPACE_TECH, LIB_OBSIDIAN, draft.ref, draft.title);
  s.choose(SPACE_PERSONAL);
  assert.equal(k.getSnapshot().reference, null);
  const temporary = await turn(h);
  assert.equal(h.store.knowledgeMessageRoute(temporary), undefined);
  assert.equal((await k.preview(temporary.messageId, SPACE_TECH, LIB_OBSIDIAN, draft)).ok, false);
  assert.equal((await k.preview(reply.messageId, SPACE_PERSONAL, LIB_OBSIDIAN, draft)).ok, false);
  assert.equal(calls(h, "preview").length, 0);
});

test("one exact DSH preview needs a matching host and expiry, then explicit approval; a pending outcome can only be queried", async t => {
  const { h, k, state, message } = await bound(t);
  assert.ok((await k.settings(SPACE_TECH, LIB_OBSIDIAN, { mode: "dsh", suggest: false, autoSync: false, expectedRevision: 2 })).ok);
  const preview = (hostId = HOST_1) => k.preview(message.messageId, SPACE_TECH, LIB_OBSIDIAN, { ...draft, hostId });
  assert.equal((await k.preview(message.messageId, SPACE_TECH, LIB_OBSIDIAN, draft)).ok, false);
  for (const override of [{ hostId: HOST_2 }, { text: draft.text.trim() }, { expiresAt: 1 }, { ref: "other.md" }]) {
    state.override = override;
    assert.equal((await preview()).ok, false);
    assert.equal(k.getSnapshot().change, null);
  }
  state.override = {};
  const result = await preview();
  assert.ok(result.ok, JSON.stringify(result));
  const { previewId } = result.value;
  assert.equal((await k.confirm(previewId, "approve")).code, "confirmation/required");
  assert.equal(calls(h, "confirm").length, 0);
  const approve = () => k.confirm(previewId, "approve", { confirmed: true });
  const first = approve();
  assert.equal((await approve()).ok, false);
  assert.equal((await first).value.state, "pending");
  assert.equal((await approve()).ok, false);
  assert.equal((await preview()).ok, false);
  assert.equal((await k.receipt(previewId)).value.state, "indexed");
  assert.equal(calls(h, "confirm").length, 1);
  assert.equal(calls(h, "receipt").length, 1);
  assert.equal(k.getSnapshot().change.receipt.commit, commit);
});

test("Notion creates only directly under selected roots, with cancellation and read-only mode enforced", async t => {
  const { k, state, message } = await bound(t);
  const preview = ref => k.preview(message.messageId, SPACE_TECH, LIB_NOTION, { ...draft, ref });
  assert.equal((await preview("child")).ok, false);
  const cancelled = await preview("root");
  assert.equal((await k.confirm(cancelled.value.previewId, "cancel")).value.state, "cancelled");
  assert.equal((await k.confirm(cancelled.value.previewId, "approve", { confirmed: true })).ok, false);
  const approved = await preview("root");
  assert.equal((await k.confirm(approved.value.previewId, "approve", { confirmed: true })).value.pageId, "new_child");
  state.notion.mode = "read";
  await k.catalog();
  assert.equal((await preview("root")).ok, false);
  assert.equal((await k.previewTemplate(SPACE_TECH, LIB_NOTION, "root", "weekly")).ok, false);
});

test("concurrent search never overwrites another space's reader, and policy change clears references and invalidates previews", async t => {
  const { k, s, state, message } = await bound(t);
  const gate = deferred();
  state.hold = { method: "bot/knowledge/query", release: gate.promise };
  const first = k.query(SPACE_TECH, LIB_OBSIDIAN, { query: "early" });
  await waitFor(() => state.hold === null);
  await k.query(SPACE_PERSONAL, LIB_OBSIDIAN, { query: "latest" });
  gate.resolve();
  assert.ok((await first).ok);
  assert.equal(k.getSnapshot().query.spaceId, SPACE_PERSONAL);
  assert.equal(k.getSnapshot().query.query, "latest");
  state.failNext = { method: "bot/knowledge/query", code: "permission/denied", message: "knowledge/denied" };
  await k.query(SPACE_TECH, LIB_OBSIDIAN, { ref: draft.ref });
  assert.equal(k.getSnapshot().query.result, null);
  k.cite(SPACE_TECH, LIB_OBSIDIAN, draft.ref, draft.title);
  const preview = await k.preview(message.messageId, SPACE_TECH, LIB_OBSIDIAN, draft);
  state.items.find(item => item.spaceId === SPACE_TECH).revision++;
  await s.list();
  assert.equal(k.getSnapshot().reference, null);
  assert.equal(k.getSnapshot().change, null);
  assert.equal((await k.confirm(preview.value.previewId, "approve", { confirmed: true })).ok, false);
});

test("a lost confirmation can be checked after redial in its original topic without reloading the body or replaying approval", async t => {
  const { h, k, s, state, message, thread } = await bound(t);
  const { previewId } = (await k.preview(message.messageId, SPACE_TECH, LIB_OBSIDIAN, draft)).value;
  state.intercept = ({ method }, _reply, _reject, ws) => {
    if (method !== "bot/knowledge/confirm") return false;
    ws.terminate();
    return true;
  };
  assert.equal((await k.confirm(previewId, "approve", { confirmed: true })).ok, false);
  await waitFor(() => !k.getSnapshot().connKey);
  const stored = h.storage.map.get(KNOWLEDGE_REQUESTS_KEY);
  assert.equal(JSON.parse(stored)[0].requestId, previewId);
  assert.doesNotMatch(stored, /notes\/a\.md|记录原文|排查笔记|hostId|token/);
  assert.equal(k.getSnapshot().change, null);
  assert.equal(k.pendingReceipt(), undefined);
  await h.store.reconnectActive();
  await waitFor(() => s.getSnapshot().loaded);
  await h.store.selectThread("thr_main");
  assert.equal((await k.receipt(previewId)).ok, false);
  await h.store.selectThread(thread.threadId);
  await waitFor(() => s.getSnapshot().loaded);
  await s.resolve("user:turn_1");
  assert.equal(k.pendingReceipt()?.previewId, previewId);
  assert.equal((await k.receipt(previewId)).value.state, "indexed");
  assert.equal(k.pendingReceipt(), undefined);
  assert.equal(calls(h, "confirm").length, 1);
  assert.equal(calls(h, "receipt").length, 1);
  await waitFor(() => !h.storage.map.has(KNOWLEDGE_REQUESTS_KEY));
});

test("receipt storage failure prevents approval, uncertain results require an explicit check before releasing reminder", async t => {
  const { h, k, state, message } = await bound(t);
  const { previewId } = (await k.preview(message.messageId, SPACE_TECH, LIB_OBSIDIAN, draft)).value;
  const set = h.storage.set;
  h.storage.set = (key, value) => key === KNOWLEDGE_REQUESTS_KEY ? undefined : set(key, value);
  const approve = () => k.confirm(previewId, "approve", { confirmed: true });
  assert.equal((await approve()).code, "storage/unavailable");
  assert.equal(calls(h, "confirm").length, 0);
  h.storage.set = set;
  state.intercept = ({ method }, reply) => {
    if (method !== "bot/knowledge/confirm" && method !== "bot/knowledge/receipt") return false;
    reply({ previewId, state: "unknown" });
    return true;
  };
  assert.equal((await approve()).value.state, "unknown");
  assert.equal(await k.acknowledgeReceipt(previewId), false);
  assert.equal((await k.receipt(previewId)).value.state, "unknown");
  assert.ok(await k.acknowledgeReceipt(previewId));
  assert.equal(h.storage.map.has(KNOWLEDGE_REQUESTS_KEY), false);
  assert.equal((await approve()).ok, false);
  assert.equal(calls(h, "confirm").length, 1);
  assert.ok((await k.preview(message.messageId, SPACE_TECH, LIB_OBSIDIAN, draft)).ok);
});

test("a topic switch while storing the receipt locator cancels before any write is dispatched", async t => {
  const { h, k, message } = await bound(t);
  const { previewId } = (await k.preview(message.messageId, SPACE_TECH, LIB_OBSIDIAN, draft)).value;
  const gate = deferred(), entered = deferred();
  const set = h.storage.set;
  h.storage.set = async (key, value) => {
    if (key === KNOWLEDGE_REQUESTS_KEY) { entered.resolve(); await gate.promise; }
    return set(key, value);
  };
  const pending = k.confirm(previewId, "approve", { confirmed: true });
  await entered.promise;
  const switching = h.store.selectThread("thr_main");
  await waitFor(() => k.getSnapshot().threadId === "thr_main");
  gate.resolve();
  await switching;
  assert.equal((await pending).code, "turn/cancelled");
  assert.equal(calls(h, "confirm").length, 0);
  await waitFor(() => !h.storage.map.has(KNOWLEDGE_REQUESTS_KEY));
});

test("disconnecting shared Notion clears old roots in every space without copying the managing grant", async t => {
  const { k, state } = await bound(t);
  const sibling = { ...view(SPACE_PERSONAL, LIB_NOTION, "notion"), actions: ["read"] };
  state.libraries[SPACE_PERSONAL].push(sibling);
  await k.list(SPACE_PERSONAL);
  assert.equal(k.library(SPACE_PERSONAL, LIB_NOTION).roots[0].rootId, 'root');
  let finish;
  state.intercept = ({ method }, reply) => {
    if (method === "bot/knowledge/list") finish = () => reply({ items: [
      { spaceId: SPACE_PERSONAL, libraryId: LIB_NOTION, provider: 'notion', revision: 2, state: 'unconnected', actions: [] },
    ] });
    else if (method === "bot/knowledge/connection") reply({ library: {
      spaceId: SPACE_TECH, libraryId: LIB_NOTION, provider: 'notion', revision: 2, state: 'unconnected', actions: ['manage'],
    } });
    else return false;
    return true;
  };
  assert.ok((await k.disconnect(SPACE_TECH, LIB_NOTION, { confirmed: true })).ok);
  assert.equal(k.library(SPACE_PERSONAL, LIB_NOTION), null);
  await waitFor(() => !!finish);
  finish();
  await waitFor(() => k.library(SPACE_PERSONAL, LIB_NOTION)?.state === 'unconnected');
  assert.deepEqual(k.library(SPACE_PERSONAL, LIB_NOTION).actions, []);
  assert.ok(k.getSnapshot().catalog.items.some(item => item.libraryId === LIB_NOTION));
});

test("an unverifiable Git status refreshes a formerly ready library and removes revoked write targets", async t => {
  const { k, state } = await bound(t);
  assert.ok(k.writable(SPACE_TECH).some(item => item.libraryId === LIB_OBSIDIAN));
  state.intercept = ({ method }, reply) => {
    if (method !== 'bot/knowledge/status') return false;
    reply({ hosts: [], events: [] });
    return true;
  };
  const target = state.libraries[SPACE_TECH].find(item => item.libraryId === LIB_OBSIDIAN);
  Object.assign(target, { state: 'revoked', actions: ['sync', 'manage'], reason: 'denied' });
  assert.ok((await k.status(SPACE_TECH, LIB_OBSIDIAN)).ok);
  await waitFor(() => k.library(SPACE_TECH, LIB_OBSIDIAN)?.state === 'revoked');
  assert.equal(k.writable(SPACE_TECH).some(item => item.libraryId === LIB_OBSIDIAN), false);
});

test("owner Git disconnect retires all space views and fences late list and content reads", async t => {
  const { k, state } = await bound(t);
  await k.list(SPACE_PERSONAL);
  const replies = [];
  state.intercept = ({ method }, reply) => {
    if (method === "bot/knowledge/list") replies.push(() => reply({ items: state.libraries[SPACE_PERSONAL] }));
    else if (method === "bot/knowledge/query") replies.push(() => reply({ items: [{ ref: draft.ref, title: "旧数据" }], freshness: "fresh" }));
    else if (method === "bot/knowledge/connection") reply({ library: { ...view(SPACE_TECH, LIB_OBSIDIAN), state: "unconnected", actions: [] } });
    else return false;
    return true;
  };
  const list = k.list(SPACE_PERSONAL);
  assert.equal(k.list(SPACE_PERSONAL), list, "concurrent chat and reader share one request");
  const reader = k.query(SPACE_TECH, LIB_OBSIDIAN, { ref: draft.ref });
  await waitFor(() => replies.length === 2);
  assert.ok((await k.disconnect(SPACE_TECH, LIB_OBSIDIAN, { confirmed: true })).ok);
  replies.forEach(reply => reply());
  assert.equal((await list).ok, false);
  assert.equal((await reader).ok, false);
  assert.equal(k.getSnapshot().query, null);
  assert.equal(k.library(SPACE_TECH, LIB_OBSIDIAN), null);
  assert.equal(k.library(SPACE_PERSONAL, LIB_OBSIDIAN), null);
  assert.equal(k.getSnapshot().catalog.items.some(item => item.libraryId === LIB_OBSIDIAN), false);
});

// Same lightweight native-control fixture as ui.home-session-menu. Run the actual TSX event handlers over WSS.
function render(name) {
  const source = readFileSync(new URL("../src/screens/KnowledgeChat.tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } });
  const values = [];
  let cursor;
  const jsx = (type, props) => ({ type, props });
  const controls = new Proxy({}, { get: (_, id) => id });
  const modules = {
    react: { useState(initial) {
      const i = cursor++;
      if (!(i in values)) values[i] = initial;
      return [values[i], value => { values[i] = value; }];
    }, useRef: current => values[cursor++] ??= { current }, useEffect(fn, deps) {
      const i = cursor++;
      if (values[i]?.every((value, index) => value === deps[index])) return;
      values[i] = deps;
      fn();
    } },
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "@dsh-mobile/protocol": protocol,
    "../ui/codex/tokens.ts": { useCodexColors: () => codexColors("light"), useCodexFonts: () => metrics.font, metrics },
    "../ui/codex/Primitives.tsx": { ActionButton: "ActionButton", Hint: "Hint", Card: "Card", text: (_, style) => style },
  };
  const exports = {};
  compileFunction(outputText, ["require", "exports"])(id => modules[id] ?? controls, exports);
  const controlsOf = node => node?.props ? [node.props, ...[node.props.children].flat(Infinity).flatMap(controlsOf)] : [];
  return props => {
    cursor = 0;
    const nodes = controlsOf(exports[name]({ ...props, knowledge: props.store.knowledge.getSnapshot() }));
    return label => nodes.find(el => (el.label ?? el.accessibilityLabel ?? el.title) === label);
  };
}

test("chat suggestion can be ignored; manual preview chooses a current DSH host and shows the exact append before confirming", async t => {
  const { h, k, message } = await bound(t);
  const { store } = h;
  const reply = render("KnowledgeReply");
  let review;
  const props = { store, message, latest: true, onSave: choice => { review = choice; } };
  reply(props)("忽略").onPress();
  assert.equal(reply(props)("预览变更"), undefined);
  assert.equal(calls(h, "preview").length, 0);
  await k.settings(SPACE_TECH, LIB_OBSIDIAN, { expectedRevision: 2, mode: "dsh", autoSync: false, suggest: false });
  render("KnowledgeReply")(props)("保存到知识库").onPress();
  const sheet = render("KnowledgeSaveSheet");
  let closed = false;
  const page = () => sheet({ store, message, review, onClose: () => { closed = true; } });
  page()("笔记路径").onChangeText(draft.ref);
  page()("待保存正文").onChangeText("精确的变更");
  await waitFor(() => !!page()("电脑"));
  assert.equal(page()("生成预览").disabled, true);
  page()("电脑").onPress();
  assert.equal(page()("生成预览").disabled, false);
  page()("生成预览").onPress();
  await waitFor(() => !!page()("确认并同步"));
  assert.equal(k.getSnapshot().change.preview.text, "\n\n精确的变更\n");
  assert.equal(calls(h, "preview")[0].args.hostId, HOST_1);
  assert.equal(calls(h, "confirm").length, 0);
  page()("确认并同步").onPress();
  await waitFor(() => closed);
  assert.equal(calls(h, "confirm").length, 1);
  const bar = render("KnowledgeChatBar");
  bar({ store, notify() {} })("核实保存结果").onPress();
  await waitFor(() => k.getSnapshot().change.receipt.state === "indexed");
  assert.ok(reply(props)("查看已保存的笔记"));
});
