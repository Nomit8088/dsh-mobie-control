/**
 * Fake P6/P7 node for the App space tests: `bot/space/*`, `bot/knowledge/*` and `bot/turn/send` with
 * `spaceTarget` routing, on top of the real-WSS harness (`bot-task-harness.mjs`). Arguments are already strictly
 * parsed by the shared frame parser; this module only models the node-side decisions the App relies on.
 */
import { createHash } from "node:crypto";
import {
  BOT_CAP_CORE,
  BOT_CAP_KNOWLEDGE,
  BOT_CAP_SPACES,
  BOT_CAP_THREADS,
  encodeBotFrame,
} from "@dsh-mobile/protocol";

export const SPACE_PERSONAL = "sp_personal";
export const SPACE_TECH = "sp_tech";
export const LIB_NOTION = "lib_notion";
export const LIB_OBSIDIAN = "lib_obsidian";

export const SPACES_CAPS = [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_SPACES, BOT_CAP_KNOWLEDGE];
export const SPACES_MARKERS = { spaces: true, knowledge: true };
export const SPACE_METHOD = /^bot\/(space|knowledge)\//;

export function memoryEntry(memoryId, level, extra = {}) {
  return {
    memoryId,
    level,
    ...(level === "space" ? { spaceId: SPACE_TECH } : {}),
    ...(level === "unclassified" ? { legacyLevel: "bot" } : {}),
    ...(level === "global" ? { evidence: "owner_classify" } : {}),
    category: "preference",
    content: `content ${memoryId}`,
    pinned: false,
    locked: false,
    createdAt: 1_000,
    updatedAt: 1_000,
    ...extra,
  };
}

export function newSpacesState(extra = {}) {
  return {
    items: [
      { spaceId: SPACE_PERSONAL, kind: "personal", revision: 1, egress: true, labelRevision: 0 },
      { spaceId: SPACE_TECH, kind: "technical", revision: 1, egress: false, label: "Kingeye", labelRevision: 1 },
    ],
    bindings: {},
    contexts: 0,
    turns: 0,
    messages: { thr_main: [{ messageId: "user:turn_old", role: "user", text: "旧消息", createdAt: 1_000 }] },
    memory: {
      global: [memoryEntry("g_1", "global")],
      space: { [SPACE_TECH]: [memoryEntry("s_1", "space")], [SPACE_PERSONAL]: [] },
      unclassified: [memoryEntry("u_1", "unclassified"), memoryEntry("u_2", "unclassified"), memoryEntry("u_3", "unclassified", { legacyLevel: "account" })],
    },
    batches: new Map(),
    transfers: new Map(),
    libraries: {
      [SPACE_PERSONAL]: [{ libraryId: LIB_NOTION, spaceId: SPACE_PERSONAL, provider: "notion", actions: ["read", "write"], state: "unconnected", reason: "disconnected", revision: 1 }],
      [SPACE_TECH]: [{ libraryId: LIB_OBSIDIAN, spaceId: SPACE_TECH, provider: "obsidian", actions: ["read", "sync"], state: "stale", lastSyncedAt: 5_000, reason: "offline", revision: 2 }],
    },
    roots: [{ rootId: "r_1", title: "收集箱" }, { rootId: "r_2", title: "学习" }, { rootId: "r_3", title: "计划" }],
    templates: new Map(),
    writes: [],
    denied: false,
    hold: null,
    ...extra,
  };
}

const sha = text => createHash("sha256").update(text).digest("hex");

function deny(replyErr, message = "scope/denied") {
  replyErr("permission/denied", message);
  return true;
}

function lib(state, spaceId, libraryId) {
  return state.libraries[spaceId]?.find(item => item.libraryId === libraryId);
}

function update(state, spaceId, libraryId, patch) {
  state.libraries[spaceId] = state.libraries[spaceId].map(item => {
    if (item.libraryId !== libraryId) return item;
    const next = { ...item, ...patch };
    for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
    return next;
  });
  return lib(state, spaceId, libraryId);
}

/** Generic harness handler. `state.hold` = { method, release: Promise } delays one response. */
export function spacesNode(state, calls) {
  return (frame, replyOk, replyErr, ws) => {
    const { method, args } = frame;
    if (method === "bot/turn/send") return turnSend(state, frame, replyOk, replyErr, ws);
    if (method === "bot/history" && state.denyHistory?.has(args.threadId ?? "thr_main")) return deny(replyErr);
    if (!SPACE_METHOD.test(method)) return false;
    calls?.push({ method, args });
    if (state.failNext?.method === method) {
      const { code, message } = state.failNext;
      state.failNext = null;
      replyErr(code, message);
      return true;
    }
    const answer = () => handle(state, method, args, replyOk, replyErr);
    if (state.hold && state.hold.method === method) {
      const { release } = state.hold;
      state.hold = null;
      void release.then(answer);
      return true;
    }
    answer();
    return true;
  };
}

function turnSend(state, frame, replyOk, replyErr, ws) {
  const { args } = frame;
  if (state.denySpaceTarget && args.spaceTarget !== undefined) return deny(replyErr);
  const threadId = args.threadId ?? "thr_main";
  const turnId = `turn_${++state.turns}`;
  const messages = state.messages[threadId] ?? (state.messages[threadId] = []);
  let space;
  const bound = state.bindings[threadId];
  if (args.spaceTarget !== undefined && !bound && messages.length === 0) {
    state.bindings[threadId] = { spaceId: args.spaceTarget, contextId: threadId };
    space = { mode: "primary", spaceId: args.spaceTarget, contextId: threadId };
  } else if (args.spaceTarget !== undefined && args.spaceTarget !== bound?.spaceId) {
    space = { mode: "temporary", spaceId: args.spaceTarget, contextId: `ctx_${++state.contexts}` };
  } else if (bound) {
    space = { mode: "primary", ...bound };
  }
  messages.push({ messageId: `user:${turnId}`, role: "user", text: args.text, createdAt: Date.now() });
  messages.push({ messageId: `assistant:${turnId}`, role: "assistant", text: "好的", createdAt: Date.now() });
  replyOk({ turnId, status: "started" });
  const now = Date.now();
  const terminal = () => ws.send(encodeBotFrame({
    t: "bot/turn/terminal", turnId, requestId: args.requestId, threadId, seq: 2, status: "completed", text: "好的",
    assistantMessageId: `assistant:${turnId}`, finishedAt: Date.now(),
  }));
  setTimeout(() => {
    ws.send(encodeBotFrame({
      t: "bot/turn/started", turnId, requestId: args.requestId, threadId, seq: 1, model: "deepseek-chat", startedAt: now,
      ...(space && state.echoSpace !== false ? { space } : {}),
    }));
    // `state.holdTerminal` (a promise) keeps the turn running until it resolves.
    if (state.holdTerminal) void state.holdTerminal.then(terminal);
    else terminal();
  }, 5);
  return true;
}

function handle(state, method, args, replyOk, replyErr) {
  if (state.denied) return deny(replyErr);
  switch (method) {
    case "bot/space/list":
      return replyOk({ items: state.items });
    case "bot/space/configure": {
      const item = state.items.find(entry => entry.spaceId === args.spaceId);
      if (!item) return deny(replyErr);
      if (item.labelRevision !== args.expectedRevision) return replyErr("protocol/args-invalid", "space/label-revision-conflict");
      item.label = args.label;
      item.labelRevision += 1;
      return replyOk({ spaceId: item.spaceId, revision: item.labelRevision });
    }
    case "bot/space/resolve": {
      const bound = state.bindings[args.threadId];
      if (args.explicitTarget && !bound && (state.messages[args.threadId]?.length ?? 0) === 0) {
        state.bindings[args.threadId] = { spaceId: args.explicitTarget, contextId: args.threadId };
        return replyOk({ mode: "primary", spaceId: args.explicitTarget, contextId: args.threadId });
      }
      if (bound) return replyOk({ mode: "primary", ...bound });
      return replyOk({ mode: "choose", choices: state.items.map(item => ({ spaceId: item.spaceId, kind: item.kind })) });
    }
    case "bot/space/memory/list": {
      const rows = args.level === "space" ? state.memory.space[args.spaceId] ?? [] : state.memory[args.level];
      const offset = args.offset ?? 0;
      return replyOk({ items: rows.slice(offset, offset + (args.limit ?? 100)), total: rows.length });
    }
    case "bot/space/memory/classify": {
      const prior = state.batches.get(args.batchId);
      if (prior) return replyOk({ revision: prior.revision, changed: prior.undone ? 0 : prior.moved.length });
      const moved = state.memory.unclassified.filter(entry => args.memoryIds.includes(entry.memoryId));
      if (moved.length !== args.memoryIds.length) return replyErr("protocol/args-invalid", "unknown memory");
      state.memory.unclassified = state.memory.unclassified.filter(entry => !args.memoryIds.includes(entry.memoryId));
      const target = args.targetLevel === "space" ? (state.memory.space[args.spaceId] ??= []) : state.memory.global;
      for (const entry of moved) {
        const { legacyLevel: _l, ...rest } = entry;
        target.push(args.targetLevel === "space" ? { ...rest, level: "space", spaceId: args.spaceId } : { ...rest, level: "global", evidence: "owner_classify" });
      }
      const revision = state.batches.size + 1;
      state.batches.set(args.batchId, { args, moved, revision, undone: false });
      return replyOk({ revision, changed: moved.length });
    }
    case "bot/space/memory/undo": {
      const batch = state.batches.get(args.batchId);
      if (!batch) return replyOk({ revision: 0, changed: 0 });
      if (batch.undone) return replyOk({ revision: batch.revision, changed: 0 });
      batch.undone = true;
      const ids = batch.moved.map(entry => entry.memoryId);
      if (batch.args.targetLevel === "space") {
        state.memory.space[batch.args.spaceId] = state.memory.space[batch.args.spaceId].filter(entry => !ids.includes(entry.memoryId));
      } else {
        state.memory.global = state.memory.global.filter(entry => !ids.includes(entry.memoryId));
      }
      state.memory.unclassified.push(...batch.moved);
      return replyOk({ revision: batch.revision, changed: ids.length });
    }
    case "bot/space/memory/delete": {
      const rows = args.level === "space" ? state.memory.space[args.spaceId] : state.memory.global;
      const index = rows.findIndex(entry => entry.memoryId === args.memoryId);
      if (index >= 0) rows.splice(index, 1);
      return replyOk({ deleted: index >= 0 });
    }
    case "bot/space/transfer/prepare": {
      const transferId = `tr_${state.transfers.size + 1}`;
      const text = args.sourceRefs.map(ref => ref.excerpt ?? `正文 ${ref.messageId}`).join("\n");
      const title = args.title ?? "转移内容";
      const preview = { fromSpaceId: SPACE_TECH, toSpaceId: args.toSpaceId, targetRef: args.targetRef, title, text, bytes: Buffer.byteLength(title + text) };
      const digest = sha(JSON.stringify(preview));
      state.transfers.set(transferId, { preview, digest, state: "pending" });
      return replyOk({ transferId, preview, digest, expiresAt: state.transferExpiresAt ?? Date.now() + 60_000 });
    }
    case "bot/space/transfer/confirm": {
      const transfer = state.transfers.get(args.transferId);
      if (!transfer || transfer.digest !== args.digest) return deny(replyErr);
      if (transfer.state !== "pending") return replyOk({ state: transfer.state === "written" ? "written" : "invalidated" });
      if (args.decision === "approve") {
        transfer.state = "written";
        state.writes.push({ kind: "transfer", transferId: args.transferId });
        return replyOk({ state: "written" });
      }
      transfer.state = args.decision === "reject" ? "rejected" : "cancelled";
      return replyOk({ state: transfer.state });
    }
    case "bot/knowledge/list":
      if (!state.libraries[args.spaceId]) return deny(replyErr);
      return replyOk({ items: state.libraries[args.spaceId] });
    case "bot/knowledge/connection": {
      const view = lib(state, args.spaceId, args.libraryId);
      if (!view) return deny(replyErr);
      if (args.action === "connect") {
        return replyOk({ library: view, authUrl: `https://api.notion.com/v1/oauth/authorize?state=${args.libraryId}` });
      }
      if (args.action === "disconnect") {
        state.writes.push({ kind: "disconnect", libraryId: args.libraryId });
        return replyOk({ library: update(state, args.spaceId, args.libraryId, { state: "unconnected", reason: "disconnected", roots: undefined }) });
      }
      return replyOk({ library: view });
    }
    case "bot/knowledge/roots": {
      if (args.cursor === undefined) return replyOk({ items: state.roots.slice(0, 2), nextCursor: "page2" });
      return replyOk({ items: state.roots.slice(2) });
    }
    case "bot/knowledge/roots/select": {
      const view = lib(state, args.spaceId, args.libraryId);
      if (view.revision !== args.expectedRevision) return replyErr("protocol/args-invalid", "stale revision");
      state.writes.push({ kind: "roots", rootIds: args.rootIds });
      return replyOk({ library: update(state, args.spaceId, args.libraryId, {
        state: "ready", reason: undefined, roots: state.roots.filter(root => args.rootIds.includes(root.rootId)), revision: view.revision + 1,
      }) });
    }
    case "bot/knowledge/query":
      return replyOk({ items: [{ ref: "notes/a.md", title: "A", snippet: `命中 ${args.query ?? args.ref}` }], freshness: "stale", lastSyncedAt: 5_000 });
    case "bot/knowledge/sync":
      return replyOk({ status: "updated", library: update(state, args.spaceId, args.libraryId, { state: "ready", reason: undefined, lastSyncedAt: 9_000 }) });
    case "bot/knowledge/template/preview": {
      const previewId = `tp_${state.templates.size + 1}`;
      state.templates.set(previewId, { args, state: "pending" });
      return replyOk({ previewId, parentId: args.parentId, title: "收集箱", text: "# 收集箱\n- 待整理" });
    }
    case "bot/knowledge/template/confirm": {
      const template = state.templates.get(args.previewId);
      if (!template || template.state !== "pending") return replyErr("permission/denied", "knowledge/preview");
      if (args.decision === "cancel") {
        template.state = "cancelled";
        return replyOk({ state: "cancelled" });
      }
      template.state = "written";
      state.writes.push({ kind: "template", previewId: args.previewId });
      return replyOk({ state: "written", pageId: "page_new" });
    }
    default:
      return replyErr("protocol/unknown-method", method);
  }
}

/** A deferred promise for `state.hold`. */
export function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}
