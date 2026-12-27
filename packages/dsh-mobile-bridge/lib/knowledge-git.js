import { execFile } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import { isUtf8 } from "node:buffer";
import { isBotKnowledgeCommit, isKnowledgeWritePath } from "@dsh-mobile/protocol";
export class KnowledgeConflict extends Error {
}
export class StaleKnowledgeRef extends KnowledgeConflict {
}
function check(ok) {
    if (!ok)
        throw new KnowledgeConflict();
}
const MAX_NOTE = 2 * 1024 * 1024;
const SAFE_KEY = /^(?:core\.(?:repositoryformatversion|filemode|bare|logallrefupdates|symlinks|ignorecase|precomposeunicode|autocrlf|protectntfs|protecthfs)|extensions\.objectformat|user\.(?:name|email)|remote\.origin\.(?:url|fetch|tagopt)|branch\..+\.(?:merge|remote|vscode-merge-base))$/iu;
const FLAGS = ["--no-pager", "--no-optional-locks", "--literal-pathspecs", "--no-replace-objects",
    "-c", "core.hooksPath=/dev/null", "-c", "core.attributesFile=/dev/null", "-c", "core.fsmonitor=false", "-c", "core.autocrlf=false",
    "-c", "core.protectHFS=true", "-c", "core.protectNTFS=true", "-c", "credential.helper=",
    "-c", "http.followRedirects=false", "-c", "http.sslVerify=true", "-c", "submodule.recurse=false",
    "-c", "fetch.fsckObjects=true", "-c", "gc.auto=0", "-c", "maintenance.auto=false",
    "-c", "user.name=Cetus Bridge", "-c", "user.email=cetus-bridge@users.noreply.invalid"];
function gitExecutable() {
    // Resolve outside the checkout. On Windows an unqualified executable can resolve in the child cwd.
    for (const directory of (process.env.PATH ?? "").split(delimiter)) {
        if (!isAbsolute(directory))
            continue;
        const file = join(directory, process.platform === "win32" ? "git.exe" : "git");
        if (lstatSync(file, { throwIfNoEntry: false }))
            return realpathSync.native(file);
    }
    throw new Error("Git unavailable");
}
function physical(path) {
    const stat = lstatSync(path, { bigint: true });
    check(stat.isDirectory() && realpathSync.native(path) === path);
    return [stat.dev, stat.ino, stat.birthtimeNs].join(":");
}
/** Dedicated clone only. Neither arbitrary refs, Git options nor working directories come from the peer. */
export class KnowledgeGit {
    binary = gitExecutable();
    repo;
    ref;
    check;
    signal = AbortSignal.timeout(18_000);
    constructor(repo, authorize) {
        this.repo = repo;
        this.ref = `refs/heads/${repo.branch}`;
        const dotGit = join(repo.root, ".git");
        const config = join(dotGit, "config");
        const stamp = () => {
            const root = physical(repo.root), git = physical(dotGit);
            check(!lstatSync(join(dotGit, "commondir"), { throwIfNoEntry: false }));
            const cfg = lstatSync(config, { bigint: true });
            check(cfg.isFile() && cfg.nlink === 1n);
            return [root, git, cfg.ino, cfg.ctimeNs, cfg.size].join(":");
        };
        const original = stamp();
        this.check = () => { authorize(); this.signal.throwIfAborted(); check(original === stamp()); };
    }
    async run(args, options = {}) {
        this.check();
        const { root, remoteUrl, authorizationEnv } = this.repo;
        const env = {
            PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1",
            GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_TERMINAL_PROMPT: "0",
            GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: options.network ? new URL(remoteUrl).protocol.slice(0, -1) : "",
            ...(options.index ? { GIT_INDEX_FILE: options.index } : {}),
        };
        if (options.network && authorizationEnv) {
            const auth = process.env[authorizationEnv];
            if (!auth || !/^(?:Basic|Bearer) [!-~]{1,8192}$/u.test(auth))
                throw new Error("Credentials unavailable");
            env.GIT_CONFIG_COUNT = "1";
            env.GIT_CONFIG_KEY_0 = "http.extraHeader";
            env.GIT_CONFIG_VALUE_0 = `Authorization: ${auth}`;
        }
        try {
            return await new Promise((resolve, reject) => {
                const child = execFile(this.binary, [...FLAGS, ...args], { cwd: root, env, signal: this.signal, windowsHide: true,
                    timeout: options.network ? 7_000 : 4_000, maxBuffer: 4 * 1024 * 1024, encoding: "buffer" }, (err, stdout) => {
                    if (err)
                        reject(args[0] === "push" && stdout.includes("[rejected] (stale info)")
                            ? new StaleKnowledgeRef() : new Error("Git operation failed"));
                    else
                        resolve(stdout);
                });
                child.stdin?.on("error", () => reject(new Error("Git input failed"))).end(options.input);
            });
        }
        finally {
            this.check();
        }
    }
    async text(...args) {
        const bytes = await this.run(args);
        check(isUtf8(bytes));
        return bytes.toString("utf8").replace(/\r?\n$/u, "");
    }
    async verify() {
        const { root, remoteUrl } = this.repo;
        for (const dir of ["objects", "refs"])
            physical(join(root, ".git", dir));
        for (const file of ["HEAD", "index"]) {
            const stat = lstatSync(join(root, ".git", file));
            check(stat.isFile() && stat.nlink === 1);
        }
        const fields = (await this.text("config", "--file", join(root, ".git", "config"), "--no-includes", "--null", "--list"))
            .split("\0").filter(Boolean);
        check(fields.every(row => SAFE_KEY.test(row.split("\n", 1)[0]))
            && fields.filter(row => row.startsWith("remote.origin.url\n")).length === 1
            && fields.includes(`remote.origin.url\n${remoteUrl}`));
        check((await this.text("rev-parse", "--show-prefix", "--symbolic-full-name", "HEAD")) === `\n${this.ref}`);
        for (const file of ["MERGE_HEAD", "REBASE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "index.lock",
            "objects/info/alternates", "objects/info/http-alternates", "info/grafts"]) {
            check(!lstatSync(join(root, ".git", file), { throwIfNoEntry: false }));
        }
    }
    async local() {
        const [status, tracked] = await Promise.all([
            this.text("status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--ignored", "--ignore-submodules=all"),
            this.text("ls-files", "-v", "--stage", "-z"),
        ]);
        const [oid, branch, ...entries] = status.split("\0");
        const commit = oid.slice("# branch.oid ".length);
        check(isBotKnowledgeCommit(commit) && branch === `# branch.head ${this.repo.branch}`);
        const dirty = entries.some(row => row && !row.startsWith("# "))
            || tracked.split("\0").some(row => row && !row.startsWith("H 100644 "));
        return { commit, dirty };
    }
    async remote() {
        const output = (await this.run(["ls-remote", "--refs", this.repo.remoteUrl, this.ref], { network: true })).toString().trim();
        const oid = output.split("\t", 1)[0];
        check(isBotKnowledgeCommit(oid) && output === `${oid}\t${this.ref}`);
        return oid;
    }
    /** Missing remote objects cannot prove divergence. Status never fetches to fill a gap. */
    async hasUnpublished(local, remote) {
        return local !== remote && await this.text("rev-list", "--count", "--max-count=1", local, "--not", remote).catch(() => "") === "1";
    }
    async checkPath(path) {
        check(isKnowledgeWritePath(path) && /\.md$/iu.test(path)
            && (!this.repo.notesSubdir || path.startsWith(`${this.repo.notesSubdir}/`)));
        const parts = path.split("/");
        let current = this.repo.root;
        for (const [i, part] of parts.entries()) {
            const key = (s) => s.normalize("NFKC").replace(/\p{Default_Ignorable_Code_Point}/gu, "").toLowerCase();
            const matches = (await readdir(current)).filter(name => key(name) === key(part));
            if (!matches.length)
                return;
            check(matches.length === 1 && matches[0] === part);
            current = join(current, part);
            const stat = lstatSync(current);
            check(i === parts.length - 1 ? stat.isFile() && stat.nlink === 1 : stat.isDirectory());
        }
    }
    async content(change) {
        await this.checkPath(change.ref);
        const entry = await this.text("ls-tree", "-z", change.baseVersion, "--", change.ref);
        let old = Buffer.alloc(0);
        if (entry) {
            const oid = entry.split("\t", 1)[0].split(" ")[2];
            check(isBotKnowledgeCommit(oid) && entry === `100644 blob ${oid}\t${change.ref}\0`);
            old = await this.run(["cat-file", "blob", oid]);
            check(isUtf8(old) && !old.includes(0));
        }
        const bytes = Buffer.concat([old, Buffer.from(change.text)]);
        check(bytes.length <= MAX_NOTE);
        return bytes;
    }
    /** Construct exactly one descendant without touching the user's index or staging any working-tree edits. */
    async candidate(change, bytes, dataDir) {
        const temp = await mkdtemp(join(dataDir, "knowledge-index-"));
        try {
            const index = join(temp, "index");
            const [hash] = await Promise.all([this.run(["hash-object", "-w", "--stdin"], { input: bytes }),
                this.run(["read-tree", change.baseVersion], { index })]);
            const oid = hash.toString().trim();
            check(isBotKnowledgeCommit(oid));
            await this.run(["update-index", "--add", "--cacheinfo", "100644", oid, change.ref], { index });
            const tree = (await this.run(["write-tree"], { index })).toString().trim();
            check(isBotKnowledgeCommit(tree));
            const commit = await this.text("commit-tree", tree, "-p", change.baseVersion, "-m", "Update knowledge note");
            check(isBotKnowledgeCommit(commit));
            const [ancestry, diff, content] = await Promise.all([
                this.text("rev-list", "--parents", "-n", "1", commit),
                this.text("diff-tree", "--no-commit-id", "--name-only", "-r", "-z", commit),
                this.run(["cat-file", "blob", `${commit}:${change.ref}`]),
            ]);
            check(ancestry === `${commit} ${change.baseVersion}` && diff === `${change.ref}\0` && content.equals(bytes));
            return commit;
        }
        finally {
            await rm(temp, { recursive: true, force: true });
        }
    }
    async publish(base, commit) {
        // A normal push could recreate a deleted branch or advance a rewound one. The verified sole parent must still be HEAD.
        await this.run(["push", "--porcelain", "--no-follow-tags", "--recurse-submodules=no", `--force-with-lease=${this.ref}:${base}`,
            this.repo.remoteUrl, `${commit}:${this.ref}`], { network: true });
    }
    async fastForward(base, target, fetch) {
        if (fetch) {
            await this.run(["fetch", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", this.repo.remoteUrl, this.ref], { network: true });
            check(await this.text("merge-base", base, target) === base);
            const changes = (await this.text("diff-tree", "--no-renames", "--no-commit-id", "--raw", "-r", "-z", base, target)).split("\0");
            for (let i = 0; i < changes.length - 1; i += 2) {
                check(/^:(?:000000|100644) 100644 [a-f0-9]+ [a-f0-9]+ [AM]$/u.test(changes[i]));
                await this.checkPath(changes[i + 1]);
            }
            check(await this.remote() === target);
        }
        const before = await this.local();
        check(!before.dirty && before.commit === base);
        await this.run(["merge", "--ff-only", "--no-overwrite-ignore", "--no-autostash", "--no-edit", "--no-stat", target]);
        const after = await this.local();
        check(!after.dirty && after.commit === target);
    }
}
