import { execFile } from "node:child_process";
import { constants, lstatSync, realpathSync } from "node:fs";
import { lstat, open, readdir, readFile, realpath } from "node:fs/promises";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { BridgeError, TURN_DIFF_LIMITS, WORKSPACE_REVIEW_LIMITS, isWorkspaceRelativePath, parseTurnDiffPatch, parseWorkspaceFileReadValue, parseWorkspaceGitDiffSummary, parseWorkspaceTreeValue, } from "@dsh-mobile/protocol";
const execFileAsync = promisify(execFile);
const GIT_ENV = {
    SystemRoot: process.env.SystemRoot,
    LC_ALL: "C",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_NO_LAZY_FETCH: "1",
    GIT_ALLOW_PROTOCOL: "",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
};
// GIT_OPTIONAL_LOCKS alone does not stop diff refreshing the index on stat-only changes.
const GIT_FLAGS = ["--no-pager", "--literal-pathspecs", "--no-replace-objects", "-c", "core.quotepath=false",
    "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "-c", "core.hooksPath=/dev/null",
    "-c", "core.attributesFile=/dev/null", "-c", "core.excludesFile=/dev/null", "-c", "diff.autoRefreshIndex=false",
    "-c", "status.submoduleSummary=false", "-c", "submodule.recurse=false"];
const DIFF_FLAGS = ["diff", "--no-ext-diff", "--no-textconv", "--ignore-submodules=all"];
function fitsJson(value, maxBytes) {
    return Buffer.byteLength(JSON.stringify(value)) <= maxBytes;
}
function isContained(rootReal, candidate) {
    const rel = relative(rootReal, candidate);
    return rel === "" || (!rel.startsWith("..") && rel !== ".." && !isAbsolute(rel));
}
function toPosixRelative(rootReal, absPath) {
    const rel = relative(rootReal, absPath);
    if (rel === "" || rel.startsWith("..") || rel === ".." || isAbsolute(rel))
        return null;
    const posix = sep === "/" ? rel : rel.split(sep).join("/");
    return isWorkspaceRelativePath(posix, false) ? posix : null;
}
/**
 * Walks segment-by-segment from `rootReal` using `lstat` on every component to
 * reject symbolic links (both intermediate directories and leaf entries) and
 * confirms `realpath` containment.
 */
async function resolveConfinedPath(rootReal, relPath, options = {}) {
    if (!isWorkspaceRelativePath(relPath, options.allowEmpty === true)) {
        throw new BridgeError("file/resource-forbidden", "invalid workspace relative path");
    }
    if (relPath === "") {
        const stats = await lstat(rootReal).catch(() => null);
        if (!stats || stats.isSymbolicLink() || !stats.isDirectory()) {
            throw new BridgeError("file/unavailable", "workspace root is not an accessible directory");
        }
        return { absPath: rootReal, stats };
    }
    const segments = relPath.split("/");
    let current = rootReal;
    for (let i = 0; i < segments.length; i++) {
        const segment = segments[i];
        if (segment === "" || segment === "." || segment === ".." || segment.toLowerCase() === ".git") {
            throw new BridgeError("file/resource-forbidden", "disallowed path segment");
        }
        const next = join(current, segment);
        let stats;
        try {
            stats = await lstat(next);
        }
        catch (error) {
            const code = error?.code;
            if (code === "ENOENT" && options.allowMissingLeaf && i === segments.length - 1) {
                if (!isContained(rootReal, next))
                    throw new BridgeError("file/resource-forbidden");
                return { absPath: next, stats: null };
            }
            throw new BridgeError("file/not-found");
        }
        if (stats.isSymbolicLink()) {
            throw new BridgeError("file/resource-forbidden", "symbolic links are not permitted");
        }
        if (i < segments.length - 1 && !stats.isDirectory()) {
            throw new BridgeError("file/not-found");
        }
        current = next;
    }
    const targetReal = await realpath(current).catch(() => {
        throw new BridgeError("file/not-found");
    });
    if (!isContained(rootReal, targetReal)) {
        throw new BridgeError("file/resource-forbidden", "path escapes workspace root");
    }
    const finalStats = await lstat(targetReal).catch(() => {
        throw new BridgeError("file/not-found");
    });
    if (finalStats.isSymbolicLink()) {
        throw new BridgeError("file/resource-forbidden", "symbolic links are not permitted");
    }
    return { absPath: targetReal, stats: finalStats };
}
async function readConfinedTextFile(absPath) {
    const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
    let handle;
    try {
        handle = await open(absPath, constants.O_RDONLY | noFollow);
    }
    catch (error) {
        const code = error?.code;
        if (code === "ELOOP")
            throw new BridgeError("file/resource-forbidden", "symbolic links are not permitted");
        if (code === "ENOENT")
            throw new BridgeError("file/not-found");
        throw new BridgeError("file/unavailable");
    }
    try {
        const stats = await handle.stat();
        if (!stats.isFile())
            throw new BridgeError("file/not-regular-file");
        if (stats.size > WORKSPACE_REVIEW_LIMITS.fileMaxBytes) {
            throw new BridgeError("file/too-large", "file exceeds read limit", { limit: WORKSPACE_REVIEW_LIMITS.fileMaxBytes });
        }
        const maxRead = WORKSPACE_REVIEW_LIMITS.fileMaxBytes + 1;
        const buffer = Buffer.allocUnsafe(Math.min(Math.max(stats.size + 1, 1), maxRead));
        let offset = 0;
        while (offset < buffer.length) {
            const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
            if (bytesRead === 0)
                break;
            offset += bytesRead;
            if (offset > WORKSPACE_REVIEW_LIMITS.fileMaxBytes) {
                throw new BridgeError("file/too-large", "file grew beyond read limit", { limit: WORKSPACE_REVIEW_LIMITS.fileMaxBytes });
            }
        }
        const slice = buffer.subarray(0, offset);
        const sampleLen = Math.min(slice.length, WORKSPACE_REVIEW_LIMITS.binarySampleBytes);
        if (slice.subarray(0, sampleLen).includes(0)) {
            throw new BridgeError("file/binary-unsupported", "binary files cannot be previewed as text");
        }
        let content;
        try {
            content = new TextDecoder("utf-8", { fatal: true }).decode(slice);
        }
        catch {
            throw new BridgeError("file/binary-unsupported", "file is not valid UTF-8 text");
        }
        return { bytes: offset, content };
    }
    finally {
        await handle.close().catch(() => undefined);
    }
}
async function runGit(executable, cwd, args, signal) {
    try {
        const { stdout } = await execFileAsync(executable, [...GIT_FLAGS, ...args], {
            cwd,
            env: GIT_ENV,
            timeout: WORKSPACE_REVIEW_LIMITS.gitTimeoutMs,
            maxBuffer: WORKSPACE_REVIEW_LIMITS.gitMaxStdoutBytes,
            encoding: "utf8",
            signal,
            windowsHide: true,
        });
        return { ok: true, stdout, code: 0 };
    }
    catch (error) {
        if (signal.aborted)
            throw new BridgeError("file/cancelled");
        const err = error;
        if (err.code === "ENOENT") {
            throw new BridgeError("file/unavailable", "git executable not available");
        }
        if (err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
            return { ok: false, stdout: "", code: "MAXBUFFER" };
        }
        return { ok: false, stdout: typeof err.stdout === "string" ? err.stdout : "", code: err.code ?? 1 };
    }
}
function safeGit(ok) {
    if (!ok)
        throw new BridgeError("file/resource-forbidden", "cannot verify read-only Git access");
}
// A bare executable name can resolve in the checkout on Windows.
function reviewGitExecutable(top, common) {
    for (const dir of (process.env.PATH ?? "").split(delimiter)) {
        if (!isAbsolute(dir))
            continue;
        const file = join(dir, process.platform === "win32" ? "git.exe" : "git");
        if (!lstatSync(file, { throwIfNoEntry: false }))
            continue;
        const path = realpathSync.native(file);
        if (!isContained(top, path) && !isContained(common, path))
            return path;
    }
    throw new BridgeError("file/unavailable", "git executable not available");
}
/** Pin the actual checkout. A gitdir file alone would allow a directory to borrow any other repository's HEAD. */
async function reviewRepository(cwd, signal, authorize) {
    let top = cwd;
    while (!lstatSync(join(top, ".git"), { throwIfNoEntry: false })) {
        if (top === dirname(top))
            return undefined;
        top = dirname(top);
    }
    const marker = join(top, ".git");
    const stamps = new Map();
    const stamp = (path) => {
        const info = lstatSync(path, { bigint: true, throwIfNoEntry: false });
        if (!info)
            return undefined;
        safeGit(info.isFile() || info.isDirectory());
        const id = `${info.dev}:${info.ino}:${info.birthtimeNs}`;
        return info.isDirectory() ? id : `${id}:${info.ctimeNs}:${info.size}`;
    };
    const metadata = async (path) => {
        stamps.set(path, stamp(path));
        const info = await lstat(path);
        safeGit(info.isFile() && info.size <= 8192 && info.nlink === 1);
        return (await readFile(path, "utf8")).trim();
    };
    let gitDir = marker;
    let common = marker;
    if (!(await lstat(marker)).isDirectory()) {
        const link = /^gitdir: (.+)$/.exec(await metadata(marker));
        safeGit(link && !/^[\\/]{2}/u.test(link[1]));
        gitDir = resolve(top, link[1]);
        common = dirname(dirname(gitDir));
        safeGit(basename(common) === ".git" && basename(dirname(gitDir)) === "worktrees" && realpathSync.native(gitDir) === gitDir);
        safeGit(resolve(gitDir, await metadata(join(gitDir, "commondir"))) === common);
        safeGit(resolve(gitDir, await metadata(join(gitDir, "gitdir"))) === marker);
    }
    safeGit(realpathSync.native(common) === common);
    for (const path of [gitDir, common, join(common, "objects"), join(common, "refs"), join(gitDir, "HEAD"), join(gitDir, "index")]) {
        stamps.set(path, stamp(path));
    }
    for (const file of ["commondir", "objects/info/alternates", "objects/info/http-alternates", "info/grafts"]) {
        const path = join(common, file);
        safeGit(!stamp(path));
        stamps.set(path, undefined);
    }
    const config = join(common, "config");
    const configStat = lstatSync(config, { throwIfNoEntry: false });
    if (!configStat && !stamp(join(gitDir, "HEAD")))
        return undefined;
    safeGit(configStat?.isFile() && configStat.nlink === 1 && configStat.size <= 1024 * 1024);
    stamps.set(config, stamp(config));
    const executable = reviewGitExecutable(top, common);
    const check = () => {
        authorize();
        for (const [path, before] of stamps)
            safeGit(stamp(path) === before);
    };
    check();
    // A clean/process driver can run from status or diff even with --no-ext-diff and --no-textconv.
    const keys = await runGit(executable, dirname(executable), ["config", "--file", config, "--no-includes", "--null", "--name-only", "--list"], signal);
    const unsafe = /^(?:include(?:if)?\.|filter\.|core\.worktree$|diff\.orderfile$|extensions\.(?:worktreeconfig|partialclone)$|remote\..*\.promisor$)/iu;
    safeGit(keys.ok && !keys.stdout.split("\0").some(key => unsafe.test(key)));
    const run = async (args) => {
        check();
        const result = await runGit(executable, cwd, [`--git-dir=${gitDir}`, `--work-tree=${top}`, ...args], signal);
        check();
        return result;
    };
    check();
    // Keep Git's ownership and checkout discovery checks before pinning explicit locations.
    const rev = await runGit(executable, cwd, ["rev-parse", "--is-inside-work-tree", "--show-toplevel", "--absolute-git-dir"], signal);
    check();
    if (!rev.ok)
        return undefined;
    const [inside, work, metadataDir] = rev.stdout.trimEnd().split(/\r?\n/);
    safeGit(inside === "true" && work && metadataDir && resolve(work) === top && resolve(metadataDir) === gitDir);
    return { top, run };
}
function classifyPorcelain(x, y) {
    if (x === "?" && y === "?")
        return { status: "untracked", staged: false, unstaged: true };
    const staged = x !== " " && x !== "?";
    const unstaged = y !== " " && y !== "?";
    if (x === "R" || y === "R" || x === "C" || y === "C")
        return { status: "renamed", staged, unstaged };
    if (x === "D" || y === "D")
        return { status: "deleted", staged, unstaged };
    if (x === "A" || y === "A")
        return { status: "added", staged, unstaged };
    return { status: "modified", staged, unstaged };
}
function parsePorcelainZ(stdout, toplevelReal, rootReal) {
    const map = new Map();
    const tokens = stdout.split("\0");
    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        if (!token || token.length < 4 || token[2] !== " ")
            continue;
        const x = token[0];
        const y = token[1];
        const rawPath = token.slice(3);
        // In porcelain v1 -z, renames/copies emit a second NUL-terminated original path.
        if (x === "R" || x === "C" || y === "R" || y === "C")
            i++;
        if (x === "!" && y === "!")
            continue;
        const rel = toPosixRelative(rootReal, resolve(toplevelReal, rawPath));
        if (!rel)
            continue;
        const classified = classifyPorcelain(x, y);
        map.set(rel, { x, y, path: rel, ...classified });
    }
    return map;
}
function parseNumstatZ(stdout, toplevelReal, rootReal, target) {
    const tokens = stdout.split("\0");
    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        if (!token)
            continue;
        const firstTab = token.indexOf("\t");
        if (firstTab === -1)
            continue;
        const secondTab = token.indexOf("\t", firstTab + 1);
        if (secondTab === -1)
            continue;
        const addedStr = token.slice(0, firstTab);
        const deletedStr = token.slice(firstTab + 1, secondTab);
        let rawPath = token.slice(secondTab + 1);
        if (rawPath === "") {
            // Rename format under --numstat -z: "<add>\t<del>\t\0<old>\0<new>\0"
            const newPath = tokens[i + 2];
            i += 2;
            if (!newPath)
                continue;
            rawPath = newPath;
        }
        const rel = toPosixRelative(rootReal, resolve(toplevelReal, rawPath));
        if (!rel)
            continue;
        const binary = addedStr === "-" || deletedStr === "-";
        const added = binary ? 0 : Number.parseInt(addedStr, 10) || 0;
        const deleted = binary ? 0 : Number.parseInt(deletedStr, 10) || 0;
        const existing = target.get(rel);
        if (existing) {
            target.set(rel, {
                added: existing.added + added,
                deleted: existing.deleted + deleted,
                binary: existing.binary || binary,
            });
        }
        else {
            target.set(rel, { added, deleted, binary });
        }
    }
}
export function parseUnifiedGitDiff(diffText, maxBytes) {
    if (diffText.trim().length === 0) {
        return parseTurnDiffPatch({ kind: "text", hunks: [], coarse: false, before: true, after: true });
    }
    const lines = diffText.replace(/\r\n/g, "\n").split("\n");
    let before = true;
    let after = true;
    let isBinary = false;
    const hunks = [];
    let current = null;
    let totalLines = 0;
    let totalChars = 0;
    let tooLarge = false;
    for (const line of lines) {
        if (line.startsWith("Binary files ") || line === "GIT binary patch") {
            isBinary = true;
            break;
        }
        if (line.startsWith("new file mode ") || line === "--- /dev/null") {
            before = false;
            continue;
        }
        if (line.startsWith("deleted file mode ") || line === "+++ /dev/null") {
            after = false;
            continue;
        }
        if (line.startsWith("@@ ")) {
            const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
            if (!match)
                continue;
            current = {
                oldStart: Number.parseInt(match[1], 10),
                oldLines: match[2] === undefined ? 1 : Number.parseInt(match[2], 10),
                newStart: Number.parseInt(match[3], 10),
                newLines: match[4] === undefined ? 1 : Number.parseInt(match[4], 10),
                lines: [],
            };
            hunks.push(current);
            if (hunks.length > TURN_DIFF_LIMITS.patchLines) {
                tooLarge = true;
                break;
            }
            continue;
        }
        if (current !== null) {
            if (line.startsWith("+") || line.startsWith("-") || line.startsWith(" ")) {
                totalLines++;
                totalChars += line.length;
                if (totalLines > TURN_DIFF_LIMITS.patchLines || totalChars > TURN_DIFF_LIMITS.patchBytes) {
                    tooLarge = true;
                    break;
                }
                current.lines.push(line);
            }
            else if (line.startsWith("\\ No newline at end of file")) {
                continue;
            }
            else if (line.startsWith("diff --git ")) {
                current = null;
            }
        }
    }
    if (isBinary)
        return { kind: "binary" };
    if (tooLarge)
        return { kind: "too-large" };
    const nonEmptyHunks = hunks.filter((h) => h.lines.length > 0);
    const value = { kind: "text", hunks: nonEmptyHunks, coarse: false, before, after };
    if (!fitsJson(value, maxBytes))
        return { kind: "too-large" };
    return parseTurnDiffPatch(value);
}
export class WorkspaceReviewService {
    inFlight = 0;
    resolveSessionCwd;
    constructor(options) {
        this.resolveSessionCwd = options.resolveSessionCwd;
    }
    async runBounded(fn) {
        if (this.inFlight >= WORKSPACE_REVIEW_LIMITS.maxConcurrent) {
            throw new BridgeError("transport/rate-limited", "workspace review concurrency limit reached");
        }
        this.inFlight++;
        try {
            return await fn();
        }
        finally {
            this.inFlight--;
        }
    }
    async resolveRoot(sessionId, authorize) {
        authorize();
        const cwd = await this.resolveSessionCwd(sessionId);
        authorize();
        if (!cwd || cwd.trim().length === 0)
            return null;
        const rootReal = await realpath(cwd).catch(() => null);
        if (!rootReal)
            return null;
        const stats = await lstat(rootReal).catch(() => null);
        if (!stats || !stats.isDirectory())
            return null;
        return rootReal;
    }
    async gitContext(rootReal, signal, authorize) {
        const repo = await reviewRepository(rootReal, signal, authorize);
        if (!repo)
            return { isGitRepo: false };
        const { run, top: toplevelReal } = repo;
        const headCheck = await run(["rev-parse", "--verify", "--quiet", "HEAD"]);
        const hasHead = headCheck.ok;
        let branch;
        const sym = await run(["symbolic-ref", "--short", "HEAD"]);
        if (sym.ok && sym.stdout.trim()) {
            branch = sym.stdout.trim().slice(0, 256);
        }
        else if (hasHead) {
            const shortSha = await run(["rev-parse", "--short", "HEAD"]);
            if (shortSha.ok && shortSha.stdout.trim())
                branch = shortSha.stdout.trim().slice(0, 256);
        }
        return { isGitRepo: true, toplevelReal, hasHead, run, branch };
    }
    async gitDiffSummary(args, maxBytes, signal, authorize) {
        return this.runBounded(async () => {
            const rootReal = await this.resolveRoot(args.sessionId, authorize);
            if (!rootReal)
                return null;
            signal.throwIfAborted();
            const ctx = await this.gitContext(rootReal, signal, authorize);
            authorize();
            if (!ctx.isGitRepo) {
                return parseWorkspaceGitDiffSummary({
                    isGitRepo: false,
                    files: [],
                    total: 0,
                    added: 0,
                    deleted: 0,
                    limited: false,
                });
            }
            const statusRes = await ctx.run(["status", "--porcelain=v1", "-z", "-uall", "--ignore-submodules=all", "--", "."]);
            authorize();
            if (!statusRes.ok)
                throw new BridgeError("internal/upstream-error", "git status failed");
            const entries = parsePorcelainZ(statusRes.stdout, ctx.toplevelReal, rootReal);
            const statsMap = new Map();
            if (ctx.hasHead) {
                const diffRes = await ctx.run([...DIFF_FLAGS, "--numstat", "-z", "HEAD", "--", "."]);
                authorize();
                if (diffRes.ok)
                    parseNumstatZ(diffRes.stdout, ctx.toplevelReal, rootReal, statsMap);
            }
            else {
                const [stagedRes, unstagedRes] = await Promise.all([
                    ctx.run([...DIFF_FLAGS, "--cached", "--numstat", "-z", "--", "."]),
                    ctx.run([...DIFF_FLAGS, "--numstat", "-z", "--", "."]),
                ]);
                authorize();
                if (stagedRes.ok)
                    parseNumstatZ(stagedRes.stdout, ctx.toplevelReal, rootReal, statsMap);
                if (unstagedRes.ok)
                    parseNumstatZ(unstagedRes.stdout, ctx.toplevelReal, rootReal, statsMap);
            }
            const sortedPaths = [...entries.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
            const summary = {
                isGitRepo: true,
                ...(ctx.branch ? { branch: ctx.branch } : {}),
                files: [],
                total: 0,
                added: 0,
                deleted: 0,
                limited: false,
            };
            let candidateBytes = 0;
            let index = 0;
            for (const filePath of sortedPaths) {
                authorize();
                signal.throwIfAborted();
                const entry = entries.get(filePath);
                let added = 0;
                let deleted = 0;
                let binary = false;
                let oversized = false;
                if (entry.status === "untracked") {
                    try {
                        const confined = await resolveConfinedPath(rootReal, filePath);
                        if (!confined.stats?.isFile())
                            continue;
                        if (confined.stats.size > WORKSPACE_REVIEW_LIMITS.fileMaxBytes) {
                            oversized = true;
                        }
                        else {
                            try {
                                const { content } = await readConfinedTextFile(confined.absPath);
                                added = content.length === 0 ? 0 : content.replace(/\r?\n$/, "").split(/\r?\n/).length;
                            }
                            catch (error) {
                                if (error instanceof BridgeError && error.code === "file/binary-unsupported")
                                    binary = true;
                                else if (error instanceof BridgeError && error.code === "file/too-large")
                                    oversized = true;
                                else
                                    continue;
                            }
                        }
                    }
                    catch {
                        // Skip symlinks or vanished untracked files without failing the entire summary.
                        continue;
                    }
                }
                else {
                    const stat = statsMap.get(filePath);
                    if (stat) {
                        added = stat.added;
                        deleted = stat.deleted;
                        binary = stat.binary;
                    }
                }
                summary.total++;
                summary.added += added;
                summary.deleted += deleted;
                const row = {
                    index: index++,
                    path: filePath,
                    added,
                    deleted,
                    status: entry.status,
                    ...(binary ? { binary: true } : {}),
                    ...(oversized ? { oversized: true } : {}),
                    ...(entry.staged ? { staged: true } : {}),
                    ...(entry.unstaged ? { unstaged: true } : {}),
                };
                candidateBytes += Buffer.byteLength(JSON.stringify(row)) + 1;
                if (summary.files.length < TURN_DIFF_LIMITS.files && candidateBytes <= maxBytes) {
                    summary.files.push(row);
                }
                else {
                    summary.limited = true;
                }
            }
            while (summary.files.length > 0 && !fitsJson(summary, maxBytes)) {
                summary.files.pop();
                summary.limited = true;
            }
            authorize();
            return parseWorkspaceGitDiffSummary(summary);
        });
    }
    async gitDiffPatch(args, maxBytes, signal, authorize) {
        return this.runBounded(async () => {
            const rootReal = await this.resolveRoot(args.sessionId, authorize);
            if (!rootReal)
                return null;
            signal.throwIfAborted();
            const confined = await resolveConfinedPath(rootReal, args.path, { allowMissingLeaf: true });
            const ctx = await this.gitContext(rootReal, signal, authorize);
            authorize();
            if (!ctx.isGitRepo)
                return null;
            const statusRes = await ctx.run(["status", "--porcelain=v1", "-z", "-uall", "--ignore-submodules=all", "--", args.path]);
            authorize();
            if (!statusRes.ok)
                return null;
            const entries = parsePorcelainZ(statusRes.stdout, ctx.toplevelReal, rootReal);
            const entry = entries.get(args.path);
            if (!entry)
                return null;
            if (entry.status === "untracked") {
                if (!confined.stats?.isFile())
                    return null;
                if (confined.stats.size > WORKSPACE_REVIEW_LIMITS.fileMaxBytes)
                    return { kind: "oversized" };
                let content;
                try {
                    ({ content } = await readConfinedTextFile(confined.absPath));
                }
                catch (error) {
                    if (error instanceof BridgeError && error.code === "file/binary-unsupported")
                        return { kind: "binary" };
                    if (error instanceof BridgeError && error.code === "file/too-large")
                        return { kind: "oversized" };
                    return null;
                }
                authorize();
                const rawLines = content.length === 0 ? [] : content.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
                if (rawLines.length > TURN_DIFF_LIMITS.patchLines)
                    return { kind: "too-large" };
                const hunkLines = rawLines.map((line) => `+${line}`);
                const totalChars = hunkLines.reduce((sum, line) => sum + line.length, 0);
                if (totalChars > TURN_DIFF_LIMITS.patchBytes)
                    return { kind: "too-large" };
                const value = {
                    kind: "text",
                    hunks: hunkLines.length > 0 ? [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: hunkLines.length, lines: hunkLines }] : [],
                    coarse: false,
                    before: false,
                    after: true,
                };
                if (!fitsJson(value, maxBytes))
                    return { kind: "too-large" };
                return parseTurnDiffPatch(value);
            }
            const basis = ctx.hasHead ? ["HEAD"] : entry.staged ? ["--cached"] : [];
            const diffRes = await ctx.run([...DIFF_FLAGS, "--no-color", "-U3", ...basis, "--", args.path]);
            authorize();
            if (!diffRes.ok) {
                return diffRes.code === "MAXBUFFER" ? { kind: "too-large" } : null;
            }
            return parseUnifiedGitDiff(diffRes.stdout, maxBytes);
        });
    }
    async tree(args, maxBytes, authorize) {
        return this.runBounded(async () => {
            const rootReal = await this.resolveRoot(args.sessionId, authorize);
            if (!rootReal)
                throw new BridgeError("file/unavailable", "session workspace path unavailable");
            const relDir = args.path ?? "";
            const confined = await resolveConfinedPath(rootReal, relDir, { allowEmpty: true });
            authorize();
            if (!confined.stats?.isDirectory())
                throw new BridgeError("file/not-found", "directory not found");
            const dirents = await readdir(confined.absPath, { withFileTypes: true }).catch(() => {
                throw new BridgeError("file/unavailable", "unable to read workspace directory");
            });
            authorize();
            const allEntries = [];
            let scanned = 0;
            let truncated = false;
            for (const dirent of dirents) {
                if (scanned >= WORKSPACE_REVIEW_LIMITS.treeMaxScan) {
                    truncated = true;
                    break;
                }
                scanned++;
                const name = dirent.name;
                if (!name ||
                    name === "." ||
                    name === ".." ||
                    name.toLowerCase() === ".git" ||
                    name.includes("\uFFFD") ||
                    /[\\/\u0000-\u001f\u007f]/u.test(name) ||
                    dirent.isSymbolicLink()) {
                    continue;
                }
                const entryPath = relDir === "" ? name : `${relDir}/${name}`;
                if (!isWorkspaceRelativePath(entryPath, false))
                    continue;
                const fullPath = join(confined.absPath, name);
                const st = await lstat(fullPath).catch(() => null);
                if (!st || st.isSymbolicLink())
                    continue;
                if (st.isDirectory()) {
                    allEntries.push({ name, path: entryPath, kind: "dir" });
                }
                else if (st.isFile()) {
                    allEntries.push({
                        name,
                        path: entryPath,
                        kind: "file",
                        bytes: st.size,
                        readable: st.size <= WORKSPACE_REVIEW_LIMITS.fileMaxBytes,
                    });
                }
            }
            allEntries.sort((a, b) => {
                if (a.kind !== b.kind)
                    return a.kind === "dir" ? -1 : 1;
                return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
            });
            const offset = args.cursor === undefined ? 0 : Number.parseInt(args.cursor, 10);
            const limit = args.limit ?? WORKSPACE_REVIEW_LIMITS.treeDefaultLimit;
            const slice = allEntries.slice(offset, offset + limit);
            let hasMore = offset + slice.length < allEntries.length;
            const entries = [];
            for (const item of slice) {
                entries.push(item);
                const candidate = {
                    path: relDir,
                    entries,
                    hasMore: hasMore || entries.length < slice.length,
                    ...(hasMore || entries.length < slice.length ? { nextCursor: String(offset + entries.length) } : {}),
                    ...(truncated ? { truncated: true } : {}),
                };
                if (!fitsJson(candidate, maxBytes)) {
                    entries.pop();
                    hasMore = true;
                    break;
                }
            }
            if (entries.length < slice.length)
                hasMore = true;
            authorize();
            return parseWorkspaceTreeValue({
                path: relDir,
                entries,
                hasMore,
                ...(hasMore ? { nextCursor: String(offset + entries.length) } : {}),
                ...(truncated ? { truncated: true } : {}),
            });
        });
    }
    async readFile(args, maxBytes, authorize) {
        return this.runBounded(async () => {
            const rootReal = await this.resolveRoot(args.sessionId, authorize);
            if (!rootReal)
                throw new BridgeError("file/unavailable", "session workspace path unavailable");
            const confined = await resolveConfinedPath(rootReal, args.path);
            authorize();
            if (!confined.stats?.isFile())
                throw new BridgeError("file/not-regular-file");
            if (confined.stats.size > WORKSPACE_REVIEW_LIMITS.fileMaxBytes) {
                throw new BridgeError("file/too-large", "file exceeds read limit", { limit: WORKSPACE_REVIEW_LIMITS.fileMaxBytes });
            }
            const { bytes, content } = await readConfinedTextFile(confined.absPath);
            authorize();
            const value = {
                path: args.path,
                name: basename(args.path),
                bytes,
                content,
            };
            if (!fitsJson(value, maxBytes)) {
                throw new BridgeError("file/too-large", "encoded file exceeds frame budget");
            }
            return parseWorkspaceFileReadValue(value);
        });
    }
}
