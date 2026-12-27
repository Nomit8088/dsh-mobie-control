import { dirname, isAbsolute, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BOT_KNOWLEDGE_MAX_LIBRARIES, BridgeError, isBotKnowledgeCommit, isBotNodeId, knowledgeHostLeaseMethod, parseKnowledgeHostRequest, platformCanonicalJson, } from "@dsh-mobile/protocol";
import { KnowledgeConflict, KnowledgeGit, StaleKnowledgeRef } from "./knowledge-git.js";
import { sha256Hex } from "./platform-http.js";
function validRemote(repo) {
    const url = URL.parse(repo.remoteUrl);
    if (!url || url.href !== repo.remoteUrl || url.username || url.password || url.search || url.hash)
        return false;
    // Explicit physical file origins are useful for an operator-owned local mirror. Never send credentials to one.
    if (url.protocol === "file:")
        return !repo.authorizationEnv && !url.host && !url.pathname.startsWith("//")
            && pathToFileURL(fileURLToPath(url)).href === url.href;
    return url.protocol === "https:" && /^\/(?:[\w.-]+\/)*[\w.-]+\/?$/u.test(url.pathname)
        && (repo.authorizationEnv === undefined || /^[A-Za-z_][A-Za-z0-9_]{0,127}$/u.test(repo.authorizationEnv));
}
function pin(repo) {
    const { nodeId, hostId, grantEpoch, root, remoteUrl, authorizationEnv, allowWrite, allowPull, ...fields } = repo;
    const target = parseKnowledgeHostRequest({ ...fields, action: "status", remoteHash: sha256Hex(remoteUrl) });
    if (!target || !isBotNodeId(nodeId) || !/^h_[a-f0-9]{32}$/u.test(hostId) || !Number.isSafeInteger(grantEpoch) || grantEpoch < 1
        || !isAbsolute(root) || root !== resolve(root) || dirname(root) === root || /[\p{Cc}\p{Cs}]/u.test(root)
        || !validRemote(repo))
        throw new TypeError("Invalid knowledgeRepositories entry");
    return Object.freeze({ ...repo, remoteHash: target.remoteHash });
}
/** A paired lease identifies the owner and Bot. The local pin alone chooses the repository. */
export class KnowledgeHost {
    repos;
    active = new Set();
    dataDir;
    constructor(dataDir, repositories = []) {
        this.dataDir = dataDir;
        this.repos = repositories.map(pin);
        if (repositories.length > BOT_KNOWLEDGE_MAX_LIBRARIES || new Set(repositories.map(r => r.root)).size !== repositories.length) {
            throw new TypeError("Invalid knowledgeRepositories list");
        }
    }
    get enabled() { return this.repos.length > 0; }
    async handle(scope, raw) {
        scope.authorize();
        const args = parseKnowledgeHostRequest(raw);
        if (!args)
            throw new BridgeError("protocol/args-invalid");
        const lease = scope.configLease?.payload;
        if (!lease || scope.taskLease || !scope.configScope || !scope.trustedNow || lease.botId !== args.botId
            || scope.accountId !== args.accountId || !lease.allowedMethods.includes(knowledgeHostLeaseMethod(args.action))
            || scope.knowledgeScope !== sha256Hex(platformCanonicalJson(args)))
            throw new BridgeError("permission/denied");
        const matches = this.repos.filter(r => r.accountId === scope.accountId && r.nodeId === scope.nodeId && r.hostId === scope.hostId
            && r.grantEpoch === scope.grantEpoch && r.botId === args.botId && r.spaceId === args.spaceId && r.libraryId === args.libraryId
            && r.remoteHash === args.remoteHash && r.branch === args.branch && r.notesSubdir === args.notesSubdir);
        const repo = matches[0];
        if (!repo || matches.length !== 1 || (args.action === "pull" && repo.allowPull !== true)
            || ((args.action === "prepare" || args.action === "confirm") && repo.allowWrite !== true))
            throw new BridgeError("permission/denied");
        if (this.active.has(repo.root))
            throw new BridgeError("transport/rate-limited");
        this.active.add(repo.root);
        try {
            const git = new KnowledgeGit(repo, scope.authorize);
            await git.verify();
            if (args.action === "status") {
                const { dirty, commit } = await git.local();
                const remoteCommit = await git.remote().catch(() => undefined);
                if (!dirty && remoteCommit && await git.hasUnpublished(commit, remoteCommit))
                    return { state: "conflict" };
                return { state: dirty ? "dirty" : "clean", commit, ...(remoteCommit ? { remoteCommit } : {}) };
            }
            if (args.action === "pull") {
                const { dirty, commit } = await git.local();
                if (dirty || await git.remote() !== args.baseVersion)
                    return { state: "conflict" };
                if (commit !== args.baseVersion)
                    await git.fastForward(commit, args.baseVersion, true);
                return { state: "pulled", commit: args.baseVersion };
            }
            return await this.note(git, scope, repo, args);
        }
        catch (error) {
            if (error instanceof BridgeError)
                throw error;
            if (error instanceof KnowledgeConflict)
                return { state: "conflict" };
            return { state: args.action === "pull" || args.action === "receipt" ? "unknown" : "failed" };
        }
        finally {
            this.active.delete(repo.root);
            scope.authorize();
        }
    }
    async note(git, scope, repo, args) {
        const id = sha256Hex(JSON.stringify([repo.hostId, repo.nodeId, repo.grantEpoch, repo.accountId, repo.botId, args.operationId]));
        const digest = sha256Hex(platformCanonicalJson([repo.root, { ...args, action: "prepare" }]));
        const db = new DatabaseSync(join(this.dataDir, "knowledge-host.sqlite"), { timeout: 500 });
        try {
            db.exec(`PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, digest TEXT NOT NULL, expires INTEGER NOT NULL,
          candidate TEXT, outcome TEXT NOT NULL DEFAULT 'pending') STRICT`);
            const row = db.prepare("SELECT * FROM notes WHERE id=?").get(id);
            if (row && row.digest !== digest)
                return { state: "conflict" };
            if (row?.candidate) {
                if (args.action === "prepare" || row.outcome === "conflict")
                    return { state: "conflict" };
                if (!isBotKnowledgeCommit(row.candidate))
                    return { state: "unknown" };
                if (row.outcome !== "pushed") {
                    if (await git.remote().catch(() => undefined) !== row.candidate)
                        return { state: "unknown" };
                    db.prepare("UPDATE notes SET outcome='pushed' WHERE id=?").run(id);
                }
                return { state: "pushed", commit: row.candidate };
            }
            if (args.action === "receipt")
                return { state: "unknown" };
            if ((!row && args.action === "confirm") || (row && Number(row.expires) <= scope.trustedNow()))
                return { state: "conflict" };
            const base = args.baseVersion;
            const local = await git.local();
            if (local.dirty || local.commit !== base || await git.remote() !== base)
                return { state: "conflict" };
            const bytes = await git.content(args);
            if (args.action === "prepare") {
                if (!row)
                    db.prepare("INSERT INTO notes (id,digest,expires) VALUES(?,?,?)").run(id, digest, scope.trustedNow() + 10 * 60_000);
                return { state: "ready", commit: base };
            }
            const commit = await git.candidate(args, bytes, this.dataDir);
            const current = await git.local();
            if (current.dirty || current.commit !== base)
                return { state: "conflict" };
            // Persist the expected commit before sending. A missing response can only be reconciled, never replayed.
            scope.authorize();
            if (db.prepare("UPDATE notes SET candidate=? WHERE id=? AND digest=? AND expires>? AND candidate IS NULL")
                .run(commit, id, digest, scope.trustedNow()).changes !== 1)
                return { state: "unknown" };
            try {
                await git.publish(base, commit);
                if (await git.remote() !== commit)
                    return { state: "unknown" };
                db.prepare("UPDATE notes SET outcome='pushed' WHERE id=?").run(id);
            }
            catch (error) {
                // Only an explicit stale-ref rejection proves the server refused this push. Lost evidence remains unknown.
                if (!(error instanceof StaleKnowledgeRef))
                    return { state: "unknown" };
                db.prepare("UPDATE notes SET outcome='conflict' WHERE id=?").run(id);
                return { state: "conflict" };
            }
            // Publication is durable. A concurrent local edit can leave the host behind and must never be discarded.
            await git.fastForward(base, commit, false).catch(() => { });
            return { state: "pushed", commit };
        }
        finally {
            db.close();
        }
    }
}
