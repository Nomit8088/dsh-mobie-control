import { createHash } from "node:crypto";
import { lstat, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { legacyDomainMatches, stableDomainId } from "./physical-domain.js";
const generations = /^session(?:\.v(3|4))?\.jsonl(?:\.zstd)?$/;
const digest = (value) => createHash("sha256").update(value).digest("hex");
const failure = (code) => new Error(`domain-catalog/${code}`);
const entryBudget = 250_000;
async function directory(input) {
    const canonical = await realpath(input);
    if (!isAbsolute(input) || canonical !== resolve(input) || !(await lstat(canonical)).isDirectory()) {
        throw failure("noncanonical-directory");
    }
    return canonical;
}
// POSIX DSH can stop after link(tmp, final) but before removing tmp. Only final is provider-visible.
async function publicationTemp(dir, entries, final) {
    const logs = entries.filter(e => e.name !== "session.lock");
    if (process.platform === "win32" || logs.length !== 2 ||
        !logs[1].isFile() || !/^session\.v4\.jsonl\.zstd\.[0-9a-f]{12}\.tmp$/.test(logs[1].name) ||
        final.ino <= 0n || final.size <= 0n)
        return;
    const tmp = await lstat(join(dir, logs[1].name), { bigint: true });
    if (tmp.isFile() && tmp.nlink === 2n && tmp.dev === final.dev && tmp.ino === final.ino &&
        tmp.size === final.size && tmp.ctimeNs === final.ctimeNs && tmp.mtimeNs === final.mtimeNs &&
        tmp.birthtimeNs === final.birthtimeNs)
        return logs[1].name;
}
async function physical(root) {
    const artifacts = new Map();
    const counts = { legacy: 0, v3: 0, v4: 0 };
    const issues = new Set();
    const hash = createHash("sha256");
    let visited = 0;
    const rootStat = await lstat(root, { bigint: true });
    const domain = stableDomainId({ dev: rootStat.dev, ino: rootStat.ino, birthtimeNs: rootStat.birthtimeNs }, [root]);
    hash.update(domain);
    async function names(dir) {
        if ((await realpath(dir)) !== dir || !(await lstat(dir)).isDirectory())
            throw failure("redirected-directory");
        const entries = await readdir(dir, { withFileTypes: true });
        visited += entries.length;
        if (visited > entryBudget)
            throw failure("entry-budget");
        return entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    }
    for (const project of await names(root)) {
        if (project.name === ".cetus-fixed-owner.v1" && project.isFile()) {
            const marker = await lstat(join(root, project.name), { bigint: true });
            if (!marker.isFile() || marker.nlink !== 1n)
                issues.add("aliased-owner-marker");
            hash.update(JSON.stringify([project.name, ...[marker.dev, marker.ino, marker.size, marker.ctimeNs, marker.mtimeNs].map(String)]));
            continue;
        }
        if (project.name === ".cetus-fixed-owner.v1" || !project.isDirectory()) {
            issues.add("unknown-project-entry");
            continue;
        }
        const projectPath = join(root, project.name);
        for (const session of await names(projectPath)) {
            if (!session.isDirectory()) {
                issues.add("unknown-session-entry");
                continue;
            }
            const sessionPath = join(projectPath, session.name);
            const files = new Set();
            const entries = await names(sessionPath);
            let publishedTemp;
            for (const file of entries) {
                // names() sorts the final log before its temporary hard link.
                if (file.name === publishedTemp)
                    continue;
                // DSH >= 0.2.2 POSIX persistence keeps a session.lock lease file beside logs.
                if (file.name === "session.lock") {
                    const st = await lstat(join(sessionPath, file.name), { bigint: true });
                    if (!file.isFile() || !st.isFile() || st.nlink !== 1n)
                        issues.add("aliased-artifact");
                    continue;
                }
                const match = generations.exec(file.name);
                if (!match || !file.isFile()) {
                    issues.add("unsupported-artifact");
                    continue;
                }
                const filePath = join(sessionPath, file.name);
                const st = await lstat(filePath, { bigint: true });
                if (!st.isFile()) {
                    issues.add("aliased-artifact");
                    continue;
                }
                if (st.nlink !== 1n) {
                    if (file.name === "session.v4.jsonl.zstd" && st.nlink === 2n && st.dev === rootStat.dev) {
                        publishedTemp = await publicationTemp(sessionPath, entries, st);
                    }
                    if (!publishedTemp) {
                        issues.add("aliased-artifact");
                        continue;
                    }
                    hash.update(JSON.stringify([publishedTemp, String(st.nlink)]));
                }
                if (st.size === 0n)
                    issues.add("empty-artifact");
                counts[match[1] === "4" ? "v4" : match[1] === "3" ? "v3" : "legacy"]++;
                files.add(filePath);
                hash.update(JSON.stringify([project.name, session.name, file.name,
                    ...[st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs, st.birthtimeNs].map(String)]));
            }
            if (files.size === 0) {
                issues.add("no-artifact");
                continue;
            }
            // Stock JSONL stores unsafe UTF-16 code units as ~XXXX in the directory name.
            const id = session.name.replace(/~([0-9A-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
            if (artifacts.has(id))
                issues.add("duplicate-disk-id");
            artifacts.set(id, files);
        }
    }
    return { artifacts, counts, issues, domain, fingerprint: hash.digest("hex") };
}
// Provider/OS exceptions may contain full paths, historical headers or event excerpts.
function scanError(error) {
    if (error instanceof Error && /^domain-catalog\/(noncanonical-directory|redirected-directory|entry-budget|invalid-provider-list)$/.test(error.message))
        return error;
    return failure("source-unavailable");
}
/** Offline preflight only. Provider membership and concurrent changes require scanDomainCatalog. */
export async function scanDomainDiskIssues(root) {
    try {
        return [...(await physical(await directory(root))).issues].sort();
    }
    catch (error) {
        throw scanError(error);
    }
}
/** Host-local metadata check. No history handles, session headers, paths or IDs in the result. */
export async function scanDomainCatalog(root, list) {
    try {
        const path = await directory(root);
        const first = await physical(path);
        const rows = await list();
        if (!Array.isArray(rows) || rows.length > entryBudget)
            throw failure("invalid-provider-list");
        const second = await physical(path);
        const issues = new Set([...first.issues, ...second.issues]);
        if (first.fingerprint !== second.fingerprint)
            issues.add("disk-changed");
        const ids = new Set();
        for (const row of rows) {
            const id = row?.header?.id;
            if (typeof id !== "string" || !id) {
                issues.add("invalid-provider-id");
                continue;
            }
            if (ids.has(id))
                issues.add("duplicate-provider-id");
            ids.add(id);
            if (!row.location?.path || !second.artifacts.get(id)?.has(row.location.path))
                issues.add("unmatched-location");
        }
        let missing = 0, extra = 0;
        for (const id of second.artifacts.keys())
            if (!ids.has(id))
                missing++;
        for (const id of ids)
            if (!second.artifacts.has(id))
                extra++;
        if (missing || extra)
            issues.add("inventory-mismatch");
        return { domain: second.domain, fingerprint: second.fingerprint, counts: second.counts,
            onDiskCount: second.artifacts.size, providerCount: rows.length, missing, extra,
            issues: [...issues].sort(), contentStatus: "unverified", modeEligible: false };
    }
    catch (error) {
        throw scanError(error);
    }
}
/** Monotonic local observation number, never an admission token. A caller retaining an
 * independent revision floor can also detect a consistent backup rollback/deletion. */
export async function observeDomainCatalog(options) {
    const { root, dataDir, hostId, list, minimumRevision = 0 } = options;
    if (!hostId || !Number.isSafeInteger(minimumRevision) || minimumRevision < 0)
        throw failure("invalid-binding");
    const history = await directory(root), state = await directory(dataDir);
    const rel = relative(history, state);
    if (rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`)))
        throw failure("sidecar-in-history");
    const file = join(state, "platform-domain-catalog.sqlite");
    for (const suffix of ["", "-journal", "-wal", "-shm"]) {
        const st = await lstat(file + suffix).catch((e) => {
            if (e.code !== "ENOENT")
                throw e;
            return undefined;
        });
        if (st && (!st.isFile() || st.nlink !== 1))
            throw failure("aliased-sidecar");
    }
    // Lazy import so host-local v2 continues to work on Node versions without node:sqlite.
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(file);
    try {
        const schema = "CREATE TABLE cursor (id INTEGER PRIMARY KEY CHECK(id=1), host TEXT NOT NULL, domain TEXT NOT NULL, fingerprint TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0)) STRICT";
        const version = db.prepare("PRAGMA user_version").get()?.user_version;
        const objects = db.prepare("SELECT sql FROM sqlite_schema ORDER BY name").all();
        if (version === 0 && objects.length === 0 && minimumRevision === 0) {
            db.exec(`BEGIN IMMEDIATE; ${schema}; PRAGMA user_version=1; COMMIT`);
        }
        else if (version === 0 && objects.length === 0) {
            throw failure("revision-rollback");
        }
        else if (version !== 1 || objects.length !== 1 || objects[0].sql !== schema) {
            throw failure("unsupported-sidecar-schema");
        }
        db.exec("PRAGMA synchronous=FULL");
        const read = () => db.prepare("SELECT host,domain,fingerprint,revision FROM cursor WHERE id=1").get();
        const prior = read();
        if ((prior?.revision ?? 0) < minimumRevision)
            throw failure("revision-rollback");
        const observation = await scanDomainCatalog(history, list);
        if (observation.issues.length)
            throw failure(`blocked/${observation.issues.join(",")}`);
        if (prior) {
            // Older builds hashed `st_dev`, which moves with the mount; a record from
            // such a build is the same domain when only the device number changed.
            // Adopt the stable id below (this write migrates the cursor).
            let sameDomain = prior.domain === observation.domain;
            if (!sameDomain) {
                const stat = await lstat(history, { bigint: true });
                const identity = { dev: stat.dev, ino: stat.ino, birthtimeNs: stat.birthtimeNs };
                sameDomain = stat.isDirectory() && legacyDomainMatches(prior.domain, identity, [history]);
            }
            if (prior.host !== hostId || !sameDomain)
                throw failure("binding-changed");
        }
        db.exec("BEGIN IMMEDIATE");
        const current = read();
        if (current?.revision !== prior?.revision || current?.fingerprint !== prior?.fingerprint ||
            current?.domain !== prior?.domain || current?.host !== prior?.host)
            throw failure("stale-observation");
        const revision = prior?.fingerprint === observation.fingerprint ? prior.revision : (prior?.revision ?? 0) + 1;
        if (!Number.isSafeInteger(revision) || revision < 1)
            throw failure("revision-overflow");
        db.prepare("INSERT OR REPLACE INTO cursor(id,host,domain,fingerprint,revision) VALUES(1,?,?,?,?)")
            .run(hostId, observation.domain, observation.fingerprint, revision);
        db.exec("COMMIT");
        return { observation, revision };
    }
    finally {
        db.close();
    } // SQLite rolls back any uncommitted transaction on close.
}
