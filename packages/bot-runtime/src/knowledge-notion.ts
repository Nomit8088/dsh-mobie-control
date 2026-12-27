import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

// The public API has no global revision or conditional writes. Only a new direct child
// of an explicit root is safe there. Other providers must guarantee atomic creation.
export interface NotionUpstream {
  readonly createMode?: "root-child";
  /** `verifier` is the RFC 7636 code verifier when the node sent an S256 challenge. */
  exchange(code: string, verifier?: string): Promise<{ token: string; expiresAt: number }>;
  refresh?(token: string): Promise<string>;
  /** Connection identity for root-child mode, otherwise a revision covering ancestry, content and grants. */
  revision(token: string): Promise<string>;
  inspect(token: string, id: string, kind?: "page" | "block"): Promise<NotionItem>;
  children(token: string, parentId: string, cursor?: string): Promise<{
    ids: string[]; items?: NotionItem[]; nextCursor: string | null; truncated: boolean;
  }>;
  create(token: string, draft: Template, revision: string): Promise<{ id: string }>;
  /**
   * Optional: pages the upstream actually shared with this connection, for root selection only.
   * Every candidate is re-inspected before it is offered; nothing here widens the grant.
   */
  candidates?(token: string, cursor?: string): Promise<{ ids: string[]; nextCursor: string | null }>;
}

export interface NotionItem {
  id: string;
  parentId: string | null;
  parentKind?: "page" | "block";
  hasChildren?: boolean;
  version?: string;
  kind: "page" | "text" | "link" | "attachment" | "synced" | "database";
  readable: boolean;
  writable: boolean | "on-create";
  truncated: boolean;
  // Normalized plain text only. Never expand links, mentions or synced content.
  value: string;
}

type Template = { parentId: string; title: string; text: string };
type Guard = () => void;
type Preview = { previewId: string; draft: Template; revision: string; targetVersion?: string };
/**
 * Shared confirmation slot. A node service keeps one per trusted connection revision so that a
 * preview made in one request can be confirmed (once) in another, by a fresh instance.
 */
export interface NotionPreviewSlot { value?: Preview; writing?: boolean }
/** Persisted connection restored by the node; never from tool arguments or the App. */
export interface NotionRestore { readonly token: string; readonly expiresAt: number; readonly roots: readonly string[] }
type Options = {
  upstream: NotionUpstream; manage: Guard; read: Guard; write: Guard; now?: () => number;
  restore?: NotionRestore; previews?: NotionPreviewSlot;
  /** Synchronously seals the rotated grant against this connection's current revision and old token. */
  rotateToken?: (previous: string, next: string) => void;
  /** Called once when the upstream rejects the connection itself (401, or 403 on the revision probe). */
  onRevoked?: () => void;
};
type Access = { check: Guard; session: { token: string }; remaining: number };

function requireNotion(ok: unknown, reason = "denied"): asserts ok {
  if (!ok) throw new Error(`notion/${reason}`);
}

function valid(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 512;
}

function validToken(value: string) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 4096;
}

/** One instance per trusted binding and revision. Only search, read and preview are model-facing. */
export class KnowledgeNotion {
  readonly #options: Options;
  readonly #now: () => number;
  #pending?: { state: string; expiresAt: number };
  #session?: { token: string; expiresAt: number };
  #roots = new Set<string>();
  readonly #slot: NotionPreviewSlot;

  constructor(options: Options) {
    this.#options = { ...options };
    this.#now = options.now ?? Date.now;
    this.#slot = options.previews ?? {};
    const restore = options.restore;
    if (restore) {
      requireNotion(validToken(restore.token) && Number.isFinite(restore.expiresAt) && Array.isArray(restore.roots) &&
        restore.roots.length <= 64 && restore.roots.every(valid), "disconnected");
      this.#session = { token: restore.token, expiresAt: restore.expiresAt };
      this.#roots = new Set(restore.roots);
    }
  }

  get #preview() { return this.#slot.value; }
  set #preview(value: Preview | undefined) { this.#slot.value = value; }

  get ready(): boolean {
    try {
      this.#access(this.#options.read);
      return true;
    } catch {
      return false;
    }
  }

  captureRead(): Guard {
    return this.#access(this.#options.read).check;
  }

  disconnect() {
    this.#options.manage();
    this.#reset();
  }

  #reset(revoked = false) {
    const active = this.#session !== undefined;
    this.#pending = undefined;
    this.#session = undefined;
    this.#roots = new Set();
    this.#preview = undefined;
    if (revoked && active) this.#options.onRevoked?.();
  }

  beginAuthorization() {
    this.disconnect();
    this.#pending = { state: randomUUID(), expiresAt: this.#now() + 300_000 };
    return this.#pending.state;
  }

  async completeAuthorization(state: string, code: string) {
    const { manage, upstream } = this.#options;
    manage();
    const pending = this.#pending;
    requireNotion(pending && pending.state === state && pending.expiresAt > this.#now(), "callback");
    this.#pending = undefined;
    const generation = this.#roots;
    requireNotion(valid(code), "callback");
    let result;
    try {
      result = await upstream.exchange(code);
    } catch {
      throw new Error("notion/callback");
    }
    manage();
    requireNotion(generation === this.#roots && pending.expiresAt > this.#now() && validToken(result?.token) &&
      Number.isFinite(result.expiresAt) && result.expiresAt > this.#now(), "callback");
    this.#session = { token: result.token, expiresAt: result.expiresAt };
  }

  #access(guard: Guard, selecting = false): Access {
    const session = this.#session;
    const roots = this.#roots;
    const check = () => {
      guard();
      requireNotion(session && session === this.#session && session.expiresAt > this.#now(), "disconnected");
      requireNotion(roots === this.#roots && (selecting || roots.size), "select-roots");
    };
    check();
    return { session: session!, check, remaining: 2048 };
  }

  async #call<T>(access: Access, request: (api: NotionUpstream, token: string) => Promise<T>, mode: "probe" | "read" | "create" = "read") {
    access.check();
    requireNotion(--access.remaining >= 0, "truncated");
    const { upstream, rotateToken, restore } = this.#options;
    const token = access.session.token;
    let value: T;
    try {
      try {
        value = await request(upstream, token);
      } catch (error) {
        if (mode === "create" || (error as { status?: number })?.status !== 401 || !upstream.refresh || (restore && !rotateToken)) throw error;
        access.check();
        if (access.session.token === token) {
          const next = await upstream.refresh(token);
          access.check();
          requireNotion(validToken(next));
          rotateToken?.(token, next);
          access.session.token = next;
        }
        access.check();
        value = await request(upstream, access.session.token);
      }
    } catch (error) {
      const status = (error as { status?: number } | null)?.status;
      // Connection-level rejection: forget the session even when another check fails first.
      try { access.check(); }
      finally {
        if (this.#session === access.session && (status === 401 || (mode === "probe" && status === 403))) this.#reset(true);
      }
      throw new Error(status === 429 || status === 529 ? "notion/rate-limited" : status === 401 || status === 403 || status === 404 ? "notion/denied" :
        status === 409 ? "notion/conflict" : "notion/unavailable");
    }
    access.check();
    return value;
  }

  async #revision(access: Access, expected?: string) {
    const value = await this.#call(access, (api, token) => api.revision(token), "probe");
    requireNotion(valid(value) && (expected === undefined || value === expected), "conflict");
    return value;
  }

  async #item(access: Access, id: string, kind?: "page" | "block", listed?: NotionItem) {
    requireNotion(valid(id));
    if (listed) requireNotion(--access.remaining >= 0, "truncated");
    const item = listed ?? await this.#call(access, (api, token) => api.inspect(token, id, kind));
    requireNotion(item?.id === id && item.readable === true);
    requireNotion(item.truncated === false && typeof item.value === "string" && item.value.length <= 65_536, "truncated");
    return { ...item };
  }

  async selectRoots(ids: readonly string[]) {
    const access = this.#access(() => {
      this.#options.manage();
      this.#options.read();
    }, true);
    requireNotion(Array.isArray(ids) && ids.length <= 64, "select-roots");
    const roots = new Set(ids);
    const verified: { id: string; title: string }[] = [];
    if (roots.size) {
      const revision = await this.#revision(access);
      for (const id of roots) {
        const item = await this.#item(access, id);
        requireNotion(item.kind === "page");
        verified.push({ id, title: item.value });
      }
      await this.#revision(access, revision);
    }
    access.check();
    this.#roots = roots;
    this.#preview = undefined;
    return verified;
  }

  /** Pages the upstream shares with this connection, re-inspected one by one. Never descends. */
  async candidates(cursor?: string) {
    const access = this.#access(() => {
      this.#options.manage();
      this.#options.read();
    }, true);
    const list = this.#options.upstream.candidates;
    requireNotion(typeof list === "function", "unsupported");
    requireNotion(cursor === undefined || valid(cursor), "truncated");
    const revision = await this.#revision(access);
    const batch = await this.#call(access, (api, token) => list.call(api, token, cursor));
    requireNotion(batch && Array.isArray(batch.ids) && batch.ids.length <= 100 &&
      (batch.nextCursor === null || valid(batch.nextCursor)), "truncated");
    const items: { id: string; title: string }[] = [];
    for (const id of new Set(batch.ids)) {
      let item: NotionItem;
      try {
        item = await this.#item(access, id);
      } catch (error) {
        // A page the connection cannot read is simply not offered; connection failures still abort.
        if ((error as Error).message === "notion/denied") continue;
        throw error;
      }
      if (item.kind === "page") items.push({ id, title: item.value });
    }
    await this.#revision(access, revision);
    access.check();
    return { items, nextCursor: batch.nextCursor };
  }

  async #page(access: Access, id: string, write = false) {
    const rootOnly = this.#options.upstream.createMode === "root-child";
    if (write && rootOnly) requireNotion(this.#roots.has(id), "select-target");
    const page = await this.#item(access, id);
    requireNotion(page.kind === "page" && (!write || page.writable === true || (rootOnly && page.writable === "on-create")));
    if (rootOnly) requireNotion(valid(page.version), "conflict");
    const visited = new Set<string>();
    let current = page;
    while (!this.#roots.has(current.id)) {
      requireNotion(current.parentId && !visited.has(current.id) && visited.size < 64);
      visited.add(current.id);
      current = await this.#item(access, current.parentId, current.parentKind);
      requireNotion(current.kind === "page" || current.kind === "text");
    }
    requireNotion(current.kind === "page");
    return { id, title: page.value, version: page.version, parentId: page.parentId };
  }

  async *#children(access: Access, parentId: string) {
    const cursors = new Set<string>();
    let cursor: string | undefined;
    for (;;) {
      const batch = await this.#call(access, (api, token) => api.children(token, parentId, cursor));
      requireNotion(batch?.truncated === false && Array.isArray(batch.ids) && batch.ids.length <= 512, "truncated");
      if (batch.items) requireNotion(batch.items.length === batch.ids.length, "truncated");
      for (const [index, id] of batch.ids.entries()) {
        const item = await this.#item(access, id, "block", batch.items?.[index]);
        requireNotion(item.parentId === parentId);
        yield item;
      }
      if (batch.nextCursor === null) return;
      cursor = batch.nextCursor;
      requireNotion(valid(cursor) && !cursors.has(cursor), "truncated");
      cursors.add(cursor);
    }
  }

  async search(query: string) {
    return (await this.#titles(query)).items;
  }

  async browse(cursor?: string) {
    requireNotion(cursor === undefined || valid(cursor), "truncated");
    return this.#titles("", { cursor });
  }

  async *#pages(access: Access) {
    const seen = new Set(this.#roots);
    const queue = [...this.#roots];
    for (const id of this.#roots) {
      const root = await this.#item(access, id);
      requireNotion(root.kind === "page");
      yield root;
    }
    // Yield a whole level before requesting descendants. A full browse page can stop here.
    for (const id of queue) {
      for await (const child of this.#children(access, id)) {
        if (seen.has(child.id) || (child.kind !== "page" && child.kind !== "text")) continue;
        seen.add(child.id);
        if (child.kind === "page") yield child;
        if (child.hasChildren !== false) queue.push(child.id);
      }
    }
  }

  async #titles(query: string, browse?: { cursor?: string }) {
    const access = this.#access(this.#options.read);
    requireNotion(typeof query === "string" && query.length <= 512, "truncated");
    const revision = await this.#revision(access);
    const needle = query.toLowerCase();
    const results: { id: string; title: string }[] = [];
    let after = browse?.cursor;
    let nextCursor: string | undefined;
    let size = 0;
    for await (const { id, value: title } of this.#pages(access)) {
      if (after !== undefined) {
        if (id === after) after = undefined;
        continue;
      }
      if (!title.toLowerCase().includes(needle)) continue;
      if (browse && results.length === 20) {
        nextCursor = results.at(-1)!.id;
        break;
      }
      size += id.length + title.length;
      requireNotion(results.length < 100 && size <= 65_536, "truncated");
      results.push({ id, title });
    }
    requireNotion(after === undefined, "conflict");
    for (const result of results) requireNotion((await this.#page(access, result.id)).title === result.title, "conflict");
    await this.#revision(access, revision);
    access.check();
    return { items: results, ...(nextCursor ? { nextCursor } : {}) };
  }

  async readPage(id: string) {
    const access = this.#access(this.#options.read);
    const revision = await this.#revision(access);
    return this.#readPage(access, id, revision);
  }

  async #blocks(access: Access, id: string) {
    const seen = new Set([id]);
    const blocks: NotionItem[] = [];
    let size = 0;
    const visit = async (parent: string, depth: number) => {
      requireNotion(depth <= 64, "truncated");
      for await (const child of this.#children(access, parent)) {
        requireNotion(!seen.has(child.id), "truncated");
        seen.add(child.id);
        if (child.kind === "page") continue;
        requireNotion(child.kind === "text", "unsupported");
        size += child.value.length + (blocks.length ? 1 : 0);
        requireNotion(size <= 65_536, "truncated");
        blocks.push(child);
        if (child.hasChildren !== false) await visit(child.id, depth + 1);
      }
    };
    await visit(id, 0);
    return blocks;
  }

  async #readPage(access: Access, id: string, revision: string, expectedParent?: string) {
    const page = await this.#page(access, id);
    requireNotion(expectedParent === undefined || page.parentId === expectedParent, "conflict");
    const blocks = await this.#blocks(access, id);
    // Re-list complete batches to detect insertions, moves and reordering as well as edited text.
    requireNotion(isDeepStrictEqual(await this.#blocks(access, id), blocks), "conflict");
    await this.#revision(access, revision);
    requireNotion(isDeepStrictEqual(await this.#page(access, id), page), "conflict");
    access.check();
    return { id, title: page.title, text: blocks.map(block => block.value).join("\n") };
  }

  #writeAccess(confirm: boolean) {
    return this.#access(() => {
      if (confirm) this.#options.manage();
      this.#options.read();
      this.#options.write();
    });
  }

  async previewTemplate(parentId: string, title: string, text: string) {
    const access = this.#writeAccess(false);
    requireNotion(valid(parentId), "select-target");
    requireNotion(valid(title) && typeof text === "string" && text.length <= 65_536 && !/\p{Cs}/u.test(title) && !/\p{Cs}/u.test(text));
    const revision = await this.#revision(access);
    const target = await this.#page(access, parentId, true);
    await this.#revision(access, revision);
    access.check();
    const draft = { parentId, title, text };
    const previewId = randomUUID();
    this.#preview = { previewId, draft, revision, targetVersion: target.version };
    return { previewId, ...draft };
  }

  cancelTemplate(previewId: string) {
    this.#options.manage();
    requireNotion(this.#preview && this.#preview.previewId === previewId, "preview");
    this.#preview = undefined;
  }

  /**
   * `commit` runs after every pre-write check and immediately before the upstream create. If it
   * throws, nothing is created; the preview is already consumed either way.
   */
  async confirmTemplate(previewId: string, commit?: () => void) {
    const access = this.#writeAccess(true);
    const preview = this.#preview;
    requireNotion(preview && preview.previewId === previewId && !this.#slot.writing, "preview");
    this.#slot.writing = true;
    try {
      await this.#revision(access, preview.revision);
      const target = await this.#page(access, preview.draft.parentId, true);
      requireNotion(target.version === preview.targetVersion, "conflict");
      requireNotion(this.#preview === preview, "preview");
      access.check();
      this.#preview = undefined;
      commit?.();
      try {
        const created = await this.#call(access, (api, token) => api.create(token, { ...preview.draft }, preview.revision), "create");
        const revision = await this.#revision(access);
        const page = await this.#readPage(access, created.id, revision, preview.draft.parentId);
        requireNotion(page.title === preview.draft.title && page.text === preview.draft.text);
        access.check();
        return { id: page.id, title: page.title };
      } catch {
        // The upstream may already have committed. Do not offer the same confirmation again.
        throw new Error("notion/unknown");
      }
    } finally {
      this.#slot.writing = false;
    }
  }
}
