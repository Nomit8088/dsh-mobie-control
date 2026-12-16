import { createHash } from "node:crypto";

// In-memory dedicated Notion upstream for P6 service tests. Synthetic pages only; no network.
// Tokens are issued per authorization code; every call checks the token and the live share list.

export function notionMock() {
  const items = new Map();
  const state = { revision: 1, codes: new Set(), challenges: new Map(), tokens: new Set(), fail: undefined, failRevision: undefined, nextId: 1 };
  // Top-level pages the owner shared with the integration (Notion "page access").
  const shared = new Set();
  const calls = { exchange: 0, create: [], candidates: 0, upstream: 0 };

  function add(id, parentId, kind, value, extra = {}) {
    items.set(id, { id, parentId, kind, value, readable: true, writable: true, truncated: false, ...extra });
  }
  function visible(id) {
    const seen = new Set();
    for (let item = items.get(id); item; item = items.get(item.parentId)) {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      if (shared.has(item.id)) return true;
    }
    return false;
  }
  function authorize(token, operation) {
    calls.upstream++;
    if (state.fail && (!state.fail.only || state.fail.only === operation)) {
      throw Object.assign(new Error(`synthetic upstream failure ${token}`), { status: state.fail.status });
    }
    if (!state.tokens.has(token)) throw Object.assign(new Error("synthetic unauthorized"), { status: 401 });
  }

  const api = {
    async exchange(code, verifier) {
      calls.exchange++;
      calls.verifiers = [...(calls.verifiers ?? []), verifier];
      if (!state.codes.has(code)) throw Object.assign(new Error("invalid_grant"), { status: 400 });
      const challenge = state.challenges.get(code);
      state.codes.delete(code);
      if (challenge && (typeof verifier !== "string" || createHash("sha256").update(verifier).digest("base64url") !== challenge)) {
        throw Object.assign(new Error("invalid_grant"), { status: 400 });
      }
      const token = `secret_synthetic_${state.nextId++}_${"t".repeat(24)}`;
      state.tokens.add(token);
      return { token, expiresAt: 4_000_000_000_000 };
    },
    async revision(token) {
      authorize(token, "revision");
      return String(state.revision);
    },
    async inspect(token, id) {
      authorize(token, "inspect");
      const item = items.get(id);
      if (!item || !visible(id)) return { id, parentId: null, kind: "page", value: "", readable: false, writable: false, truncated: false };
      return { ...item };
    },
    async children(token, parentId, cursor) {
      authorize(token, "children");
      const ids = visible(parentId) ? [...items.values()].filter(item => item.parentId === parentId).map(item => item.id) : [];
      const start = Number(cursor ?? 0);
      return { ids: ids.slice(start, start + 2), nextCursor: start + 2 < ids.length ? String(start + 2) : null, truncated: false };
    },
    async create(token, draft, revision) {
      authorize(token, "create");
      if (revision !== String(state.revision)) throw Object.assign(new Error("conflict"), { status: 409 });
      const parent = items.get(draft.parentId);
      if (!parent || !visible(parent.id) || !parent.writable) throw Object.assign(new Error("forbidden"), { status: 403 });
      calls.create.push({ ...draft });
      const id = `created-${calls.create.length}`;
      add(id, draft.parentId, "page", draft.title);
      draft.text.split("\n").forEach((line, index) => add(`${id}-b${index}`, id, "text", line));
      state.revision++;
      return { id };
    },
    async candidates(token, cursor) {
      authorize(token, "candidates");
      calls.candidates++;
      const ids = [...shared];
      const start = Number(cursor ?? 0);
      return { ids: ids.slice(start, start + 50), nextCursor: start + 50 < ids.length ? String(start + 50) : null };
    },
  };

  // Personal workspace: two shared roots with same-name notes, a shared but unselected page and an unshared page.
  add("root-a", null, "page", "Personal A");
  add("root-b", null, "page", "Personal B");
  add("note-a", "root-a", "page", "Note");
  add("note-b", "root-b", "page", "Note");
  add("note-a-1", "note-a", "text", "ZQXNOTIONA body");
  add("note-b-1", "note-b", "text", "ZQXNOTIONB body");
  add("side", null, "page", "SIDE-TITLE-ZQX");
  add("hidden", null, "page", "HIDDEN-TITLE-ZQX");
  add("hidden-1", "hidden", "text", "HIDDEN body");
  shared.add("root-a").add("root-b").add("side");

  return { api, items, state, shared, calls, add, issueCode(code, challenge) { state.codes.add(code); if (challenge) state.challenges.set(code, challenge); return code; } };
}
