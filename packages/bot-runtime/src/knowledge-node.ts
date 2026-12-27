import { createHash } from "node:crypto";
import { isBotKnowledgeRef, type BotKnowledgeBrowseResponse, type BotKnowledgeEntry } from "@dsh-mobile/protocol";
import { authorizeKnowledge, type KnowledgeSession } from "./knowledge-scope.ts";
import { KnowledgeGit, type KnowledgeGitOptions } from "./knowledge-git.ts";
import { ObsidianVaultError, validateObsidianRemote } from "./obsidian-git.ts";
import { connectorRedactor } from "./rest-api-common.ts";

function noteRedactor(authorization?: string) {
  const encoded = authorization?.split(" ")[1];
  const token = authorization?.startsWith("Basic ") && encoded
    ? Buffer.from(encoded, "base64").toString().replace(/^[^:]*:/, "") : encoded;
  const redact = connectorRedactor(token || "\0");
  return (value: string) => redact(encoded ? value.replaceAll(encoded, "[redacted]") : value);
}

type Replica = {
  redact: (value: string) => string;
  git: KnowledgeGit;
  check?: () => void;
  active?: Promise<void>;
  cleanup?: Promise<void>;
  controller: AbortController;
  verified?: { commit: string; lastSyncedAt: number; stale: boolean };
};

function lock(replica: Replica, check: () => void) {
  if (replica.active) throw new Error("knowledge/busy");
  replica.check = check;
  let release!: () => void;
  replica.active = new Promise<void>(resolve => { release = resolve; });
  return () => {
    replica.check = undefined;
    replica.active = undefined;
    release();
  };
}

type Query = { path: string } | { query: string };
type Legacy = { protectKnowledgeGit(url: string, ownerAccountId?: string): Promise<void> };
const PAGE_SIZE = 50;

/** One registry per node. Only trusted provisioning supplies pinned remotes and credentials. */
export class KnowledgeNode {
  readonly #replicas = new Map<string, Replica>();
  readonly #legacy: Legacy;

  constructor(legacy: Legacy) {
    this.#legacy = legacy;
  }

  async attach(current: KnowledgeSession, libraryId: string, options: Omit<KnowledgeGitOptions, "storageKey" | "check">, ownerAccountId?: string) {
    const grant = authorizeKnowledge(current, libraryId, "obsidian", "sync");
    const config = { ...options, storageKey: grant.key, remote: validateObsidianRemote(options.remote) };
    if (ownerAccountId !== undefined && current()?.accountId !== ownerAccountId) throw new Error("scope/denied");
    await this.#legacy.protectKnowledgeGit(config.remote.url, ownerAccountId);
    grant.check();
    if (this.#replicas.has(grant.key)) throw new Error("knowledge/conflict");
    const replica: Replica = {
      git: new KnowledgeGit({ ...config, check: () => replica.check?.() }),
      redact: noteRedactor(config.remote.authorization), controller: new AbortController(),
    };
    this.#replicas.set(grant.key, replica);
    // Retain the cleanup handle in the node policy listener, never in the model or RPC response.
    return async () => {
      if (this.#replicas.get(grant.key) !== replica) return;
      replica.controller.abort();
      replica.git.forgetCredential();
      replica.redact = () => "";
      replica.verified = undefined;
      replica.cleanup ??= (async () => {
        await replica.active;
        await replica.git.cleanup();
        this.#replicas.delete(grant.key);
      })().catch(error => {
        replica.cleanup = undefined;
        throw error;
      });
      return replica.cleanup;
    };
  }

  /** Node-internal status by binding key, for owner views. Never exposes paths or content. */
  describe(key: string): { attached: boolean; verified?: Replica["verified"] } {
    const replica = this.#replicas.get(key);
    if (!replica || replica.controller.signal.aborted) return { attached: false };
    const verified = replica.verified;
    return verified ? { attached: true, verified: { ...verified } } : { attached: true };
  }

  #access(current: KnowledgeSession, libraryId: string, action: "sync" | "read") {
    const grant = authorizeKnowledge(current, libraryId, "obsidian", action);
    const replica = this.#replicas.get(grant.key);
    if (!replica || replica.controller.signal.aborted) throw new Error("scope/denied");
    return { replica, key: grant.key, check() {
      grant.check();
      if (replica.controller.signal.aborted) throw new Error("scope/denied");
    } };
  }

  /** Inspect the pinned branch without fetching, updating the index or advancing lastSyncedAt. */
  async remoteHead(current: KnowledgeSession, libraryId: string, signal: AbortSignal) {
    const { replica, check } = this.#access(current, libraryId, "sync");
    const release = lock(replica, check);
    try {
      const head = await replica.git.remoteHead(AbortSignal.any([signal, replica.controller.signal]));
      check();
      return head;
    } catch (error) {
      check();
      if (error instanceof ObsidianVaultError && error.code === "offline" && replica.verified) replica.verified.stale = true;
      else replica.verified = undefined;
      throw error;
    } finally { release(); }
  }

  async sync(current: KnowledgeSession, libraryId: string) {
    const { replica, check } = this.#access(current, libraryId, "sync");
    const release = lock(replica, check);
    try {
      const receipt = await replica.git.sync(replica.controller.signal);
      check();
      if (receipt.status === "conflict") {
        replica.verified = undefined;
        return { status: "conflict", reason: receipt.reason } as const;
      }
      replica.verified = { commit: receipt.commit, lastSyncedAt: Date.now(), stale: false };
      return { status: receipt.status, ...replica.verified };
    } catch (error) {
      if (error instanceof ObsidianVaultError && error.code === "offline" && replica.verified) {
        check();
        replica.verified.stale = true;
        return { status: "offline", ...replica.verified } as const;
      }
      replica.verified = undefined;
      check();
      throw error;
    } finally {
      release();
    }
  }

  async #read<T>(current: KnowledgeSession, libraryId: string,
    operation: (replica: Replica, signal: AbortSignal, commit: string, key: string) => Promise<T>) {
    const { replica, check, key } = this.#access(current, libraryId, "read");
    const verified = replica.verified;
    if (!verified) throw new Error("knowledge/unverified");
    const release = lock(replica, check);
    try {
      const signal = replica.controller.signal;
      // The checkout is named by the shared storage key, so another node may have synced it
      // since this replica last verified. Compare the on-disk published commit instead of
      // trusting the cached one, both before and after reading.
      const commit = await replica.git.currentCommit(signal);
      if (commit !== verified.commit) {
        replica.verified = undefined;
        throw new Error("knowledge/unverified");
      }
      const result = await operation(replica, signal, commit, key);
      if (await replica.git.currentCommit(signal) !== commit) {
        replica.verified = undefined;
        throw new Error("knowledge/unverified");
      }
      check();
      return { result, ...verified };
    } catch (error) {
      check();
      throw error;
    } finally {
      release();
    }
  }

  async query(current: KnowledgeSession, libraryId: string, request: Query) {
    const { result: items, ...verified } = await this.#read(current, libraryId, async ({ git, redact }, signal) => {
      if ("path" in request) {
        const note = await git.read(request.path, signal);
        const bytes = Buffer.from(redact(note.content));
        const truncated = bytes.length > 24 * 1024;
        const content = new TextDecoder().decode(bytes.subarray(0, 24 * 1024), { stream: truncated });
        return [{ ...note, path: redact(note.path), content, truncated }];
      }
      const hits = await git.search(request.query, { limit: 20 }, signal);
      return hits.map(hit => ({ ...hit, path: redact(hit.path), snippet: redact(hit.snippet) }));
    });
    return { items, ...verified };
  }

  async browse(current: KnowledgeSession, libraryId: string, { prefix, cursor }: { prefix?: string; cursor?: string } = {}): Promise<BotKnowledgeBrowseResponse> {
    const { result, stale, lastSyncedAt } = await this.#read(current, libraryId, async ({ git, redact }, signal, commit, key) => {
      const page = (offset: number) => `${offset}.${createHash("sha256").update(JSON.stringify([key, commit, prefix, offset])).digest("base64url")}`;
      const offset = cursor === undefined ? 0 : Number.parseInt(cursor, 10);
      if (cursor !== undefined && (!Number.isSafeInteger(offset) || offset <= 0 || cursor !== page(offset))) throw new Error("knowledge/unverified");
      const entries = (await git.directory(prefix, signal)).filter(({ path }) => isBotKnowledgeRef(path) && redact(path) === path);
      entries.sort((a, b) => a.kind === b.kind ? 0 : a.kind === "directory" ? -1 : 1);
      const items = entries.slice(offset, offset + PAGE_SIZE).map(({ path, kind }): BotKnowledgeEntry => {
        const name = path.split("/").at(-1)!;
        return kind === "directory" ? { kind: "folder", ref: path, title: name }
          : { kind: "note", ref: path, title: name.replace(/\.md$/i, "") || name };
      });
      const next = offset + items.length;
      return { items, ...(next < entries.length ? { nextCursor: page(next) } : {}) };
    });
    return { ...result, freshness: stale ? "stale" : "fresh", lastSyncedAt };
  }

  /** Complete restricted tool set for either interactive or scheduled reads. Never merge legacy/MCP tools. */
  tools(current: KnowledgeSession, libraryId: string) {
    try {
      const { replica, check } = this.#access(current, libraryId, "read");
      if (!replica.verified) return {};
      return { knowledge_read: async (request: Query) => {
        check();
        return this.query(current, libraryId, request);
      } };
    } catch { return {}; }
  }
}
