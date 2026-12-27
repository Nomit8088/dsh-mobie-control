import { createHash } from "node:crypto";
import { mkdir, readdir, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { checkObsidianAbort, ObsidianVaultError, runObsidianGitProcess, validateObsidianRemote } from "./obsidian-git.js";
import { pathKey, vaultPathParts, vaultStorage } from "./obsidian-vault-fs.js";
import { ObsidianVault } from "./obsidian-vault.js";
function storageId(options) {
    if (typeof options.storageKey !== "string" || !options.storageKey.trim())
        throw new ObsidianVaultError("invalid-path");
    return createHash("sha256").update(JSON.stringify([options.storageKey, options.remote.url, options.remote.branch,
        options.notesSubdir ?? null])).digest("hex");
}
export function getKnowledgeGitRoot(options) {
    return resolve(options.dataDir, "knowledge-git", "accounts", storageId(options), "obsidian", "vault");
}
const commands = new Set(["clone", "config", "symbolic-ref", "rev-parse", "ls-tree", "ls-files", "status", "fetch", "ls-remote",
    "for-each-ref", "merge-base", "merge", "reset", "update-ref"]);
const locks = new Map();
/** Internal provider only. The node owns authorization, destination pinning and freshness. */
export class KnowledgeGit {
    #vault;
    #id;
    #remote;
    forgetCredential() {
        const { url, branch, pinnedIp } = this.#remote;
        this.#remote = { url, branch, pinnedIp };
    }
    #prefix;
    #base;
    #check;
    constructor(options) {
        this.#remote = validateObsidianRemote(options.remote);
        this.#id = storageId(options);
        this.#prefix = options.notesSubdir;
        if (this.#prefix !== undefined)
            this.#scope(this.#prefix);
        this.#check = options.check;
        this.#base = resolve(options.dataDir);
        const run = options.gitRunner ?? runObsidianGitProcess;
        this.#vault = new ObsidianVault({ ...options, dataDir: join(this.#base, "knowledge-git"), gitRunner: async (command) => {
                this.#check?.();
                const [verb, flag, ref] = command.args;
                if (!verb || !commands.has(verb) || (verb === "merge" && !command.args.includes("--ff-only")) ||
                    (verb === "reset" && (flag !== "--hard" || !command.cwd.endsWith("/stage"))) ||
                    (verb === "update-ref" && flag !== "refs/obsidian/published") ||
                    (verb === "config" && (flag !== "--local" || ref !== "--get")))
                    throw new ObsidianVaultError("unsafe-vault");
                try {
                    return await run(command);
                }
                finally {
                    this.#check?.();
                }
            } });
    }
    #scope(path) {
        const parts = vaultPathParts(path);
        if (pathKey(parts[0]) === ".cetus-conflicts" || (this.#prefix !== undefined && path !== this.#prefix &&
            !path.startsWith(`${this.#prefix}/`)))
            throw new ObsidianVaultError("invalid-path");
        return path;
    }
    #options(options) {
        const prefix = options.prefix ?? this.#prefix;
        return { limit: options.limit, prefix: prefix === undefined ? undefined : this.#scope(prefix) };
    }
    async #locked(signal, operation) {
        const key = join(this.#base, this.#id);
        const previous = locks.get(key);
        const next = (async () => {
            await previous?.catch(() => { });
            checkObsidianAbort(signal);
            this.#check?.();
            try {
                await mkdir(this.#base, { recursive: true, mode: 0o700 });
                const directory = join(await realpath(this.#base), "knowledge-git");
                await mkdir(directory, { recursive: true, mode: 0o700 });
                if (await realpath(directory) !== directory)
                    throw new ObsidianVaultError("unsafe-vault");
                const paths = await vaultStorage(directory, this.#id, false);
                // An interrupted stage or backup may be the only remaining copy of a local edit.
                if (paths && (await readdir(paths.container)).some(name => name !== "vault"))
                    throw new ObsidianVaultError("unsafe-vault");
            }
            catch {
                throw new ObsidianVaultError("unsafe-vault");
            }
            const result = await operation();
            this.#check?.();
            return result;
        })();
        locks.set(key, next);
        try {
            return await next;
        }
        finally {
            if (locks.get(key) === next)
                locks.delete(key);
        }
    }
    remoteHead(signal) {
        return this.#vault.remoteHead(this.#id, this.#remote, signal);
    }
    sync(signal) {
        return this.#locked(signal, async () => {
            const receipt = await this.#vault.syncReadOnly(this.#id, this.#remote, signal);
            if (receipt.status === "conflict" && receipt.reason !== "remote-changed") {
                // A remote rewind can leave a clean published HEAD reachable only from this checkout.
                if (receipt.reason === "diverged") {
                    const paths = await vaultStorage(join(this.#base, "knowledge-git"), this.#id, false);
                    if (!paths)
                        throw new ObsidianVaultError("unsafe-vault");
                    try {
                        await mkdir(join(paths.container, "diverged"), { mode: 0o700 });
                    }
                    catch {
                        throw new ObsidianVaultError("storage-failed");
                    }
                }
                return { status: receipt.status, reason: receipt.reason, commit: receipt.commit };
            }
            if (receipt.status !== "synced" && receipt.status !== "unchanged")
                throw new ObsidianVaultError("unsafe-vault");
            return { status: receipt.status, commit: receipt.commit };
        });
    }
    /** Current published commit. Read-only: never fetches or changes the checkout. */
    currentCommit(signal) {
        return this.#locked(signal, () => this.#vault.requirePublished(this.#id, this.#remote, signal));
    }
    async #read(signal, operation) {
        return this.#locked(signal, async () => {
            await this.#vault.requirePublished(this.#id, this.#remote, signal);
            const result = await operation();
            await this.#vault.requirePublished(this.#id, this.#remote, signal);
            return result;
        });
    }
    read(path, signal) {
        return this.#read(signal, () => this.#vault.read(this.#id, this.#scope(path), signal));
    }
    list(options = {}, signal) {
        return this.#read(signal, () => this.#vault.list(this.#id, this.#options(options), signal));
    }
    directory(prefix, signal) {
        return this.#read(signal, () => this.#vault.listDirectory(this.#id, this.#options({ prefix }).prefix, signal));
    }
    search(query, options = {}, signal) {
        return this.#read(signal, () => this.#vault.search(this.#id, query, this.#options(options), signal, true));
    }
    cleanup(signal) {
        return this.#locked(signal, async () => {
            try {
                await this.#vault.requirePublished(this.#id, this.#remote, signal);
            }
            catch (error) {
                if (error instanceof ObsidianVaultError && error.code === "not-connected")
                    return;
                throw error;
            }
            checkObsidianAbort(signal);
            this.#check?.();
            await this.#vault.remove(this.#id);
        });
    }
}
