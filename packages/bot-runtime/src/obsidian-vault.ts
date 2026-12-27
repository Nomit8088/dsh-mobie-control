import { opendir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  checkObsidianAbort,
  ObsidianGit,
  ObsidianVaultError,
  runObsidianGitProcess,
  validateObsidianRemote,
  type ObsidianGitRemote,
  type ObsidianGitRunner,
} from "./obsidian-git.ts";
import {
  decodeVaultText,
  discardStage,
  inspectVaultPath,
  isMarkdown,
  MAX_VAULT_ENTRIES,
  measureVault,
  pathKey,
  publishVault,
  readVaultBytes,
  recoverVault,
  stageVault,
  storeVaultNote,
  validateVaultAccount,
  vaultPathParts,
  vaultStorage,
  verifyVaultMetadata,
  type VaultStoragePaths,
} from "./obsidian-vault-fs.ts";

export { ObsidianVaultError } from "./obsidian-git.ts";
export type { ObsidianGitRemote, ObsidianGitRunner, ObsidianVaultErrorCode } from "./obsidian-git.ts";

export const DEFAULT_VAULT_BYTES = 256 * 1024 * 1024;
export const DEFAULT_NOTE_BYTES = 2 * 1024 * 1024;
const DEFAULT_RESULT_LIMIT = 50;
const MAX_RESULTS = 200;
const MAX_SEARCH_BYTES = 8 * 1024 * 1024;
const MAX_SEARCH_FILES = 2_048;
const PUBLISHED_REF = "refs/obsidian/published";
const PENDING_REF = "refs/obsidian/pending";
const CONFLICT_DIR = ".cetus-conflicts";
const CONFLICT_METADATA = [".git", "obsidian-conflicts"];
const HEAD_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const CONFLICT_FILE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})(?:-remote-(?:[0-9a-f]{40}|[0-9a-f]{64}))?\.md$/;

export interface ObsidianVaultOptions {
  readonly dataDir: string;
  readonly maxVaultBytes?: number;
  readonly maxNoteBytes?: number;
  readonly gitBin?: string;
  /** Trusted fixture injection only. */
  readonly gitRunner?: ObsidianGitRunner;
  readonly check?: () => void;
}

export interface ObsidianVaultEntry {
  readonly path: string;
  readonly kind: "directory" | "file";
  readonly sizeBytes: number;
  readonly modifiedAt: number;
}

export interface ObsidianVaultListOptions {
  /** Optional vault-relative directory. */
  readonly prefix?: string;
  readonly limit?: number;
}

export interface ObsidianVaultNote extends Omit<ObsidianVaultEntry, "kind"> {
  readonly content: string;
}

export interface ObsidianVaultSearchResult {
  readonly path: string;
  readonly line: number;
  readonly snippet: string;
}

export interface ObsidianVaultWrite {
  readonly action: "create" | "replace" | "append";
  readonly path: string;
  readonly content: string;
  readonly notesSubdir?: string | null;
  readonly skillsSubdir?: string | null;
}

export type ObsidianVaultReceipt =
  | { readonly status: "synced" | "pushed" | "unchanged"; readonly commit: string; readonly path?: string }
  | { readonly status: "pending"; readonly reason: "push-unconfirmed"; readonly commit: string; readonly path?: string }
  | {
    readonly status: "conflict";
    readonly reason: "local-changes" | "pending-local" | "diverged" | "remote-changed";
    readonly commit: string;
    /** Vault-relative snapshot of the retained local edit. */
    readonly conflictPath?: string;
    /** Readable snapshot of the remote note when both versions were available. */
    readonly remotePath?: string;
  };

function positiveInteger(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value <= 0) throw new ObsidianVaultError("quota-exceeded");
  return value;
}

function isWithin(path: readonly string[], parent: readonly string[]): boolean {
  return parent.every((segment, index) => index < path.length && pathKey(segment) === pathKey(path[index]!));
}

function noteParts(path: string): string[] {
  const parts = vaultPathParts(path);
  if (pathKey(parts[0]!) === CONFLICT_DIR || !isMarkdown(parts.at(-1)!)) throw new ObsidianVaultError("invalid-path");
  return parts;
}

function resultLimit(options: ObsidianVaultListOptions): number {
  return Math.min(MAX_RESULTS, positiveInteger(options.limit, DEFAULT_RESULT_LIMIT));
}

function parseGitText(bytes: Buffer): string {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new ObsidianVaultError("unsafe-vault"); }
}

async function safeOperation<T>(operation: () => Promise<T>): Promise<T> {
  try { return await operation(); }
  catch (error) {
    if (error instanceof ObsidianVaultError) throw error;
    throw new ObsidianVaultError("storage-failed");
  }
}

/** Local engine. The owning service serializes operations per account and owns authorization. */
export class ObsidianVault {
  readonly #dataDir: string;
  readonly #maxVaultBytes: number;
  readonly #maxNoteBytes: number;
  readonly #git: ObsidianGit;
  readonly #check: (() => void) | undefined;

  constructor(options: ObsidianVaultOptions) {
    this.#dataDir = options.dataDir;
    this.#check = options.check;
    this.#maxVaultBytes = positiveInteger(options.maxVaultBytes, DEFAULT_VAULT_BYTES);
    this.#maxNoteBytes = positiveInteger(options.maxNoteBytes, DEFAULT_NOTE_BYTES);
    this.#git = new ObsidianGit(options.gitBin ?? "git", options.gitRunner ?? runObsidianGitProcess);
  }

  async test(accountId: string, remote: ObsidianGitRemote, signal?: AbortSignal): Promise<{ status: "reachable" }> {
    await this.remoteHead(accountId, remote, signal);
    return { status: "reachable" };
  }

  async remoteHead(accountId: string, remote: ObsidianGitRemote, signal?: AbortSignal): Promise<string> {
    validateVaultAccount(accountId);
    const target = validateObsidianRemote(remote);
    const ref = `refs/heads/${target.branch}`;
    const output = await this.#git.require("/", ["ls-remote", "--exit-code", "--heads", "--", target.url, ref], signal, target);
    const [commit, name, extra] = output.toString().replace(/\r?\n$/, "").split("\t");
    if (!commit || !HEAD_ID.test(commit) || name !== ref || extra !== undefined) throw new ObsidianVaultError("git-failed");
    return commit;
  }

  async clone(accountId: string, remote: ObsidianGitRemote, signal?: AbortSignal): Promise<ObsidianVaultReceipt> {
    return safeOperation(async () => {
      checkObsidianAbort(signal);
      const target = validateObsidianRemote(remote);
      const paths = (await vaultStorage(this.#dataDir, accountId, true))!;
      const active = await recoverVault(paths);
      if (active) {
        await this.#verifyLocal(paths.root, signal);
        const state = await this.#state(paths.root, signal);
        if (state.dirty) return { status: "conflict", reason: "local-changes", commit: state.head };
        if (state.head !== state.published) return this.#pendingConflict(paths.root, state, "pending-local", signal);
        if (await this.#matchesRemote(paths.root, target, signal)) return { status: "unchanged", commit: state.head };
      }
      try {
        await this.#withGrowingVault(paths.stage, signal, guarded => this.#git.require(paths.container, [
          "clone", "--quiet", "--no-local", "--no-checkout", "--no-tags", "--single-branch", "--no-recurse-submodules",
          "--template=", "--branch", target.branch, "--", target.url, paths.stage,
        ], guarded, target));
        await this.#verifyLocal(paths.stage, signal);
        const head = await this.#head(paths.stage, "HEAD", signal);
        // A named tag can also satisfy git clone --branch. A vault is always a branch checkout.
        if (!await this.#matchesRemote(paths.stage, target, signal)) throw new ObsidianVaultError("invalid-remote");
        await this.#verifyTree(paths.stage, head, signal);
        await this.#withGrowingVault(paths.stage, signal, guarded => this.#git.require(paths.stage, ["reset", "--hard", head], guarded));
        await this.#git.require(paths.stage, ["update-ref", PUBLISHED_REF, head], signal);
        await measureVault(paths.stage, this.#maxVaultBytes, signal);
        await publishVault(paths, active, signal, this.#check);
        checkObsidianAbort(signal);
        return { status: "synced", commit: head };
      } finally {
        await discardStage(paths);
      }
    });
  }

  async sync(accountId: string, remote: ObsidianGitRemote, signal?: AbortSignal): Promise<ObsidianVaultReceipt> {
    return this.#sync(accountId, remote, false, signal);
  }

  /** Never reconcile unpublished edits, even if the remote happens to contain them. */
  async syncReadOnly(accountId: string, remote: ObsidianGitRemote, signal?: AbortSignal): Promise<ObsidianVaultReceipt> {
    return safeOperation(async () => {
      const paths = await vaultStorage(this.#dataDir, accountId, false);
      if (!paths || !await recoverVault(paths)) return this.clone(accountId, remote, signal);
      return this.#sync(accountId, remote, true, signal);
    });
  }

  /** Assert the checkout is clean and published, and return the commit that it is at. */
  async requirePublished(accountId: string, remote: ObsidianGitRemote, signal?: AbortSignal): Promise<string> {
    return safeOperation(async () => {
      const paths = await this.#active(accountId, signal);
      await this.#assertRemote(paths.root, remote, signal);
      const state = await this.#state(paths.root, signal, true);
      if (state.dirty || state.head !== state.published) throw new ObsidianVaultError("unsafe-vault");
      return state.published;
    });
  }

  async #sync(accountId: string, remote: ObsidianGitRemote, readOnly: boolean, signal?: AbortSignal): Promise<ObsidianVaultReceipt> {
    return safeOperation(async () => {
      const target = validateObsidianRemote(remote);
      const paths = await this.#active(accountId, signal);
      await this.#assertRemote(paths.root, target, signal);
      const state = await this.#state(paths.root, signal, readOnly);
      if (state.dirty) return { status: "conflict", reason: "local-changes", commit: state.head };
      if (readOnly && state.head !== state.published) return { status: "conflict", reason: "pending-local", commit: state.head };
      try {
        await stageVault(paths, signal);
        await this.#withGrowingVault(paths.stage, signal, guarded => this.#git.require(paths.stage, [
          "fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--", target.url, `refs/heads/${target.branch}`,
        ], guarded, target));
        const incoming = await this.#head(paths.stage, "FETCH_HEAD", signal);
        if (incoming === state.head && state.published === state.head) return { status: "unchanged", commit: state.head };
        if (incoming !== state.head) {
          const ancestor = await this.#git.run(paths.stage, ["merge-base", "--is-ancestor", state.head, incoming], signal);
          if (ancestor.code === 1) {
            const downstream = await this.#git.run(paths.stage, ["merge-base", "--is-ancestor", incoming, state.head], signal);
            if (downstream.code !== 0 && downstream.code !== 1) throw new ObsidianVaultError("git-failed");
            const reason = downstream.code === 0 && state.head !== state.published ? "pending-local" : "diverged";
            return await this.#pendingConflict(paths.root, state, reason, signal, { root: paths.stage, commit: incoming });
          }
          if (ancestor.code !== 0) throw new ObsidianVaultError("git-failed");
          await this.#verifyTree(paths.stage, incoming, signal);
          const merge = await this.#withGrowingVault(paths.stage, signal, guarded => this.#git.run(paths.stage, [
            "merge", "--quiet", "--ff-only", "--no-edit", "--no-overwrite-ignore", incoming,
          ], guarded));
          if (merge.code !== 0) return this.#pendingConflict(paths.root, state, "local-changes", signal);
        }
        await this.#git.require(paths.stage, ["update-ref", PUBLISHED_REF, incoming], signal);
        await measureVault(paths.stage, this.#maxVaultBytes, signal);
        if (readOnly) {
          const live = await this.#state(paths.root, signal, true);
          if (live.dirty || live.head !== state.head || live.published !== state.published) {
            return { status: "conflict", reason: "local-changes", commit: live.head };
          }
        }
        await publishVault(paths, true, signal, this.#check);
        checkObsidianAbort(signal);
        return { status: "synced", commit: incoming };
      } finally {
        await discardStage(paths);
      }
    });
  }

  async push(accountId: string, remote: ObsidianGitRemote, signal?: AbortSignal): Promise<ObsidianVaultReceipt> {
    return safeOperation(async () => {
      const target = validateObsidianRemote(remote);
      const paths = await this.#active(accountId, signal);
      await this.#assertRemote(paths.root, target, signal);
      const state = await this.#state(paths.root, signal);
      if (state.dirty) return { status: "conflict", reason: "local-changes", commit: state.head };
      if (state.head === state.published) return { status: "unchanged", commit: state.head };
      const path = await this.#pendingPath(paths.root, state, signal);
      if (!path) return { status: "conflict", reason: "local-changes", commit: state.head };
      return this.#push(accountId, paths.root, target, state.head, path, signal);
    });
  }

  async writeNote(accountId: string, remote: ObsidianGitRemote, request: ObsidianVaultWrite, signal?: AbortSignal): Promise<ObsidianVaultReceipt> {
    return safeOperation(async () => {
      const target = validateObsidianRemote(remote);
      const parts = noteParts(request.path);
      const protectedPaths = [["skills"], ...(request.skillsSubdir ? [vaultPathParts(request.skillsSubdir)] : [])];
      if (
        protectedPaths.some(parent => isWithin(parts, parent)) ||
        (request.notesSubdir && !isWithin(parts.slice(0, -1), vaultPathParts(request.notesSubdir)))
      ) throw new ObsidianVaultError("invalid-path");
      if (
        !["create", "replace", "append"].includes(request.action) || typeof request.content !== "string" ||
        request.content.includes("\0") || Buffer.byteLength(request.content) > this.#maxNoteBytes ||
        Buffer.from(request.content).toString() !== request.content
      ) throw new ObsidianVaultError("invalid-note");
      const paths = await this.#active(accountId, signal);
      await this.#assertRemote(paths.root, target, signal);
      const state = await this.#state(paths.root, signal);
      if (state.dirty) return { status: "conflict", reason: "local-changes", commit: state.head };
      if (state.head !== state.published) return this.#pendingConflict(paths.root, state, "pending-local", signal);
      let commit: string;
      try {
        await stageVault(paths, signal);
        const path = await inspectVaultPath(paths.stage, parts, {
          missingLeaf: true,
          createParents: request.action === "create",
        });
        if (path.stats && request.action === "create") throw new ObsidianVaultError("already-exists");
        if (!path.stats && request.action !== "create") throw new ObsidianVaultError("not-found");
        if (path.stats && !path.stats.isFile()) throw new ObsidianVaultError("invalid-path");
        const before = path.stats ? await readVaultBytes(paths.stage, parts, this.#maxNoteBytes, signal) : undefined;
        if (before) decodeVaultText(before.bytes);
        const input = Buffer.from(request.content);
        const bytes = request.action === "append" && before ? Buffer.concat([before.bytes, input]) : input;
        if (bytes.length > this.#maxNoteBytes) throw new ObsidianVaultError("invalid-note");
        if (before?.bytes.equals(bytes)) return { status: "unchanged", commit: state.head, path: request.path };
        const used = await measureVault(paths.stage, this.#maxVaultBytes, signal);
        if (used + bytes.length > this.#maxVaultBytes) throw new ObsidianVaultError("quota-exceeded");
        await storeVaultNote(paths.stage, parts, path, bytes, signal);
        await this.#git.require(paths.stage, ["add", "--", request.path], signal);
        await this.#git.require(paths.stage, ["commit", "--quiet", "--only", "--no-gpg-sign", "-m", "Update vault note", "--", request.path], signal);
        commit = await this.#head(paths.stage, "HEAD", signal);
        const committed = await this.#git.require(paths.stage, ["cat-file", "blob", `${commit}:${request.path}`], signal);
        if (!committed.equals(bytes)) throw new ObsidianVaultError("invalid-note");
        await this.#git.require(paths.stage, ["update-ref", PENDING_REF, commit], signal);
        // Reserve room for a distinct local conflict copy before publishing the edit.
        await measureVault(paths.stage, this.#maxVaultBytes - bytes.length, signal);
        await publishVault(paths, true, signal, this.#check);
      } finally {
        await discardStage(paths);
      }
      return this.#push(accountId, paths.root, target, commit, request.path, signal);
    });
  }

  async list(accountId: string, options: ObsidianVaultListOptions = {}, signal?: AbortSignal): Promise<ObsidianVaultEntry[]> {
    return safeOperation(async () => {
      const paths = await this.#active(accountId, signal);
      return (await this.#entries(paths.root, options.prefix, signal)).slice(0, resultLimit(options));
    });
  }

  async listDirectory(accountId: string, prefix?: string, signal?: AbortSignal): Promise<ObsidianVaultEntry[]> {
    return safeOperation(async () => {
      const paths = await this.#active(accountId, signal);
      return this.#entries(paths.root, prefix, signal, false);
    });
  }

  async listSkillFiles(accountId: string, prefix: string, signal?: AbortSignal): Promise<ObsidianVaultEntry[]> {
    return safeOperation(async () => {
      vaultPathParts(prefix);
      const paths = await this.#active(accountId, signal);
      try {
        return (await this.#entries(paths.root, prefix, signal)).filter(entry => entry.kind === "file");
      } catch (error) {
        if (error instanceof ObsidianVaultError && error.code === "not-found") return [];
        throw error;
      }
    });
  }

  async recent(accountId: string, options: ObsidianVaultListOptions = {}, signal?: AbortSignal): Promise<ObsidianVaultEntry[]> {
    return safeOperation(async () => {
      const paths = await this.#active(accountId, signal);
      return (await this.#entries(paths.root, options.prefix, signal)).filter(entry => entry.kind === "file")
        .sort((a, b) => b.modifiedAt - a.modifiedAt || a.path.localeCompare(b.path)).slice(0, resultLimit(options));
    });
  }

  async read(accountId: string, path: string, signal?: AbortSignal): Promise<ObsidianVaultNote> {
    return safeOperation(async () => {
      const sections = vaultPathParts(path);
      const conflict = sections[0] === CONFLICT_DIR && sections.length === 2 && CONFLICT_FILE.test(sections[1]!);
      const parts = conflict ? [...CONFLICT_METADATA, sections[1]!] : noteParts(path);
      const paths = await this.#active(accountId, signal);
      const file = await readVaultBytes(paths.root, parts, this.#maxNoteBytes, signal);
      return { path, content: decodeVaultText(file.bytes), sizeBytes: file.stats.size, modifiedAt: file.stats.mtimeMs };
    });
  }

  async search(accountId: string, query: string, options: ObsidianVaultListOptions = {}, signal?: AbortSignal, matchPath = false): Promise<ObsidianVaultSearchResult[]> {
    return safeOperation(async () => {
      if (typeof query !== "string" || !query.trim() || Buffer.byteLength(query) > 512) throw new ObsidianVaultError("invalid-note");
      const needle = query.trim().toLowerCase();
      const paths = await this.#active(accountId, signal);
      const results: ObsidianVaultSearchResult[] = [];
      const limit = resultLimit(options);
      let budget = MAX_SEARCH_BYTES;
      let visited = 0;
      for (const entry of await this.#entries(paths.root, options.prefix, signal)) {
        if (entry.kind !== "file" || entry.sizeBytes > this.#maxNoteBytes) continue;
        if (++visited > MAX_SEARCH_FILES || budget < entry.sizeBytes) break;
        budget -= entry.sizeBytes;
        const file = await readVaultBytes(paths.root, vaultPathParts(entry.path), this.#maxNoteBytes, signal);
        let lines: string[];
        try { lines = decodeVaultText(file.bytes).split(/\r?\n/); }
        catch { continue; }
        if (matchPath && entry.path.toLowerCase().includes(needle)) {
          results.push({ path: entry.path, line: 1, snippet: (lines[0] ?? "").slice(0, 200) });
          if (results.length >= limit) return results;
          continue;
        }
        for (const [index, line] of lines.entries()) {
          const position = line.toLowerCase().indexOf(needle);
          if (position < 0) continue;
          results.push({ path: entry.path, line: index + 1, snippet: line.slice(Math.max(0, position - 80), position + 200) });
          if (results.length >= limit) return results;
        }
      }
      checkObsidianAbort(signal);
      return results;
    });
  }

  async remove(accountId: string): Promise<void> {
    return safeOperation(async () => {
      const paths = await vaultStorage(this.#dataDir, accountId, false);
      if (paths) await rm(paths.container, { recursive: true, force: true });
    });
  }

  async #active(accountId: string, signal?: AbortSignal): Promise<VaultStoragePaths> {
    checkObsidianAbort(signal);
    const paths = await vaultStorage(this.#dataDir, accountId, false);
    if (!paths || !await recoverVault(paths)) throw new ObsidianVaultError("not-connected");
    await this.#verifyLocal(paths.root, signal);
    return paths;
  }

  async #verifyLocal(root: string, signal?: AbortSignal): Promise<void> {
    await measureVault(root, this.#maxVaultBytes, signal);
    await verifyVaultMetadata(root, signal);
  }

  async #head(root: string, ref: string, signal?: AbortSignal): Promise<string> {
    const output = await this.#git.require(root, ["rev-parse", "--verify", `${ref}^{commit}`], signal);
    const head = output.toString("ascii").trim();
    if (!HEAD_ID.test(head)) throw new ObsidianVaultError("git-failed");
    return head;
  }

  async #state(root: string, signal?: AbortSignal, strict = false): Promise<{ head: string; published: string; dirty: boolean }> {
    const head = await this.#head(root, "HEAD", signal);
    const published = await this.#head(root, PUBLISHED_REF, signal);
    if (strict) {
      const branch = (await this.#git.require(root, ["symbolic-ref", "--quiet", "HEAD"], signal)).toString().trim();
      const allowed = new Set([branch, PUBLISHED_REF, "refs/remotes/origin/HEAD", branch.replace("refs/heads/", "refs/remotes/origin/")]);
      const refs = await this.#git.require(root, ["for-each-ref", "--format=%(refname)"], signal);
      if (refs.toString().split("\n").some(ref => ref && !allowed.has(ref))) return { head, published, dirty: true };
      const index = await this.#git.require(root, ["ls-files", "-v", "-z"], signal);
      if (index.toString().split("\0").some(row => row && !row.startsWith("H "))) return { head, published, dirty: true };
    }
    const status = await this.#git.require(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none",
      ...(strict ? ["--ignored"] : [])], signal);
    return { head, published, dirty: status.length !== 0 };
  }

  async #matchesRemote(root: string, remote: ObsidianGitRemote, signal?: AbortSignal): Promise<boolean> {
    const url = await this.#git.require(root, ["config", "--local", "--get", "remote.origin.url"], signal);
    const branch = await this.#git.run(root, ["symbolic-ref", "--quiet", "HEAD"], signal);
    return url.toString() === `${remote.url}\n` && branch.code === 0 && branch.stdout.toString() === `refs/heads/${remote.branch}\n`;
  }

  async #assertRemote(root: string, remote: ObsidianGitRemote, signal?: AbortSignal): Promise<void> {
    if (!await this.#matchesRemote(root, remote, signal)) throw new ObsidianVaultError("invalid-remote");
  }

  async #verifyTree(root: string, commit: string, signal?: AbortSignal): Promise<void> {
    const tree = await this.#git.require(root, ["ls-tree", "-rlz", commit], signal);
    let bytes = await measureVault(join(root, ".git"), this.#maxVaultBytes, signal);
    const names = new Map<string, string>();
    for (const record of parseGitText(tree).split("\0")) {
      if (!record) continue;
      checkObsidianAbort(signal);
      const separator = record.indexOf("\t");
      const match = /^(100644|100755) blob [a-f0-9]+ +([0-9]+)$/.exec(record.slice(0, separator));
      if (!match || separator < 0) throw new ObsidianVaultError("unsafe-vault");
      const parts = vaultPathParts(record.slice(separator + 1), "checkout");
      if (pathKey(parts[0]!) === CONFLICT_DIR) throw new ObsidianVaultError("unsafe-vault");
      const size = Number(match[2]);
      if (size > this.#maxNoteBytes) throw new ObsidianVaultError("quota-exceeded");
      bytes += size;
      let exact = "";
      let portable = "";
      for (const segment of parts) {
        exact += `/${segment}`;
        portable += `/${pathKey(segment)}`;
        const previous = names.get(portable);
        if (previous && previous !== exact) throw new ObsidianVaultError("unsafe-vault");
        names.set(portable, exact);
      }
      if (bytes > this.#maxVaultBytes || names.size > MAX_VAULT_ENTRIES) throw new ObsidianVaultError("quota-exceeded");
    }
  }

  async #withGrowingVault<T>(root: string, signal: AbortSignal | undefined, action: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const budget = new AbortController();
    const guarded = signal ? AbortSignal.any([signal, budget.signal]) : budget.signal;
    let scan: Promise<void> | undefined;
    let scanError: unknown;
    const timer = setInterval(() => {
      if (scan || guarded.aborted) return;
      scan = measureVault(root, this.#maxVaultBytes, guarded, "git").then(() => {}, error => {
        if (!guarded.aborted) { scanError = error; budget.abort(); }
      }).finally(() => { scan = undefined; });
    }, 100);
    try {
      return await action(guarded);
    } finally {
      clearInterval(timer);
      await scan;
      checkObsidianAbort(signal);
      if (scanError) throw scanError;
      await measureVault(root, this.#maxVaultBytes, signal, true);
    }
  }

  async #pendingPath(root: string, state: { head: string; published: string }, signal?: AbortSignal): Promise<string | undefined> {
    if (state.head === state.published) return;
    const pending = await this.#git.run(root, ["rev-parse", "--verify", "--quiet", `${PENDING_REF}^{commit}`], signal);
    if (pending.code !== 0 || pending.stdout.toString().trim() !== state.head) return;
    const lineage = await this.#git.require(root, ["rev-list", "--parents", "-n", "1", state.head], signal);
    if (lineage.toString().trim() !== `${state.head} ${state.published}`) return;
    const changed = await this.#git.require(root, ["diff", "--name-status", "--no-renames", "--no-ext-diff", "-z", state.published, state.head, "--"], signal);
    const [status, path, empty, extra] = parseGitText(changed).split("\0");
    if ((status !== "A" && status !== "M") || !path || empty !== "" || extra !== undefined) return;
    noteParts(path);
    return path;
  }

  async #conflictSnapshot(root: string, name: string, bytes: Buffer, signal?: AbortSignal): Promise<string> {
    const parts = [...CONFLICT_METADATA, name];
    const destination = await inspectVaultPath(root, parts, { missingLeaf: true, createParents: true });
    if (!destination.stats) {
      await measureVault(root, this.#maxVaultBytes - bytes.length, signal);
      await storeVaultNote(root, parts, destination, bytes, signal);
    }
    return `${CONFLICT_DIR}/${name}`;
  }

  async #pendingConflict(
    root: string, state: { head: string; published: string },
    reason: "pending-local" | "diverged" | "local-changes" | "remote-changed", signal?: AbortSignal,
    incoming?: { root: string; commit: string },
  ): Promise<Extract<ObsidianVaultReceipt, { status: "conflict" }>> {
    const receipt = { status: "conflict" as const, reason, commit: state.head };
    const path = await this.#pendingPath(root, state, signal);
    if (!path) return receipt;
    const local = await this.#git.require(root, ["cat-file", "blob", `${state.head}:${path}`], signal);
    if (local.length > this.#maxNoteBytes) return receipt;
    const conflictPath = await this.#conflictSnapshot(root, `${state.head}.md`, local, signal);
    if (!incoming || reason === "pending-local") return { ...receipt, conflictPath };
    const entry = await this.#git.require(incoming.root, ["ls-tree", "-rlz", incoming.commit, "--", path], signal);
    const size = /^100(?:644|755) blob [a-f0-9]+ +([0-9]+)\t/.exec(entry.toString())?.[1];
    if (!size || Number(size) > this.#maxNoteBytes) return { ...receipt, conflictPath };
    const remote = await this.#git.require(incoming.root, ["cat-file", "blob", `${incoming.commit}:${path}`], signal);
    try {
      decodeVaultText(remote);
      const remotePath = await this.#conflictSnapshot(root, `${state.head}-remote-${incoming.commit}.md`, remote, signal);
      return { ...receipt, conflictPath, remotePath };
    } catch (error) {
      if (!(error instanceof ObsidianVaultError) || (error.code !== "quota-exceeded" && error.code !== "invalid-note")) throw error;
      return { ...receipt, conflictPath };
    }
  }

  async #push(accountId: string, root: string, remote: ObsidianGitRemote, commit: string, path: string | undefined, signal?: AbortSignal): Promise<ObsidianVaultReceipt> {
    try {
      const ref = `refs/heads/${remote.branch}`;
      const args = ["push", "--porcelain", "--no-progress", "--no-verify", "--signed=false", "--", remote.url, `HEAD:${ref}`];
      const result = await this.#git.run(root, args, signal, remote);
      if (result.code !== 0) {
        const rejected = result.stdout.toString().split("\n").some(line =>
          line.startsWith(`!\tHEAD:${ref}\t[rejected]`) || line.startsWith(`!\tHEAD:${ref}\t[remote rejected] (failed to update ref)`));
        if (rejected) {
          const published = await this.#head(root, PUBLISHED_REF, signal);
          const conflict = await this.#pendingConflict(root, { head: commit, published }, "remote-changed", signal);
          try {
            const refreshed = await this.sync(accountId, remote, signal);
            if (refreshed.status === "conflict" && refreshed.remotePath) return { ...conflict, remotePath: refreshed.remotePath };
          } catch {
            // Return the durable local conflict copy even if the informational fetch fails.
            checkObsidianAbort(signal);
          }
          return conflict;
        }
        throw new ObsidianVaultError("git-failed");
      }
      checkObsidianAbort(signal);
      await this.#git.require(root, ["update-ref", PUBLISHED_REF, commit], signal);
      return { status: "pushed", commit, ...(path ? { path } : {}) };
    } catch (error) {
      checkObsidianAbort(signal);
      if (!(error instanceof ObsidianVaultError)) throw error;
      return { status: "pending", reason: "push-unconfirmed", commit, ...(path ? { path } : {}) };
    }
  }

  async #entries(root: string, prefix: string | undefined, signal?: AbortSignal, recursive = true): Promise<ObsidianVaultEntry[]> {
    const starting = prefix ? vaultPathParts(prefix) : [];
    const pending = [starting];
    const entries: ObsidianVaultEntry[] = [];
    while (pending.length > 0) {
      const directory = pending.pop()!;
      checkObsidianAbort(signal);
      const resolved = await inspectVaultPath(root, directory);
      if (!resolved.stats?.isDirectory()) throw new ObsidianVaultError("not-found");
      for await (const item of await opendir(resolved.absolute)) {
        checkObsidianAbort(signal);
        const parts = [...directory, item.name];
        const path = parts.join("/");
        try { vaultPathParts(path); }
        catch (error) { if (error instanceof ObsidianVaultError && error.code === "invalid-path") continue; throw error; }
        const { stats } = await inspectVaultPath(root, parts);
        if (!stats) continue;
        if (stats.isDirectory()) {
          if (recursive) pending.push(parts);
        } else if (!isMarkdown(item.name)) continue;
        entries.push({ path, kind: stats.isDirectory() ? "directory" : "file", sizeBytes: stats.isDirectory() ? 0 : stats.size, modifiedAt: stats.mtimeMs });
        if (entries.length > MAX_VAULT_ENTRIES) throw new ObsidianVaultError("quota-exceeded");
      }
    }
    checkObsidianAbort(signal);
    return entries.sort((a, b) => a.path.localeCompare(b.path));
  }
}
