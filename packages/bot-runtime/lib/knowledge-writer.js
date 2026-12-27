import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { isBotKnowledgeCommit, isBotSpaceId, isKnowledgeWritePath, isKnowledgeWriteText } from "@dsh-mobile/protocol";
import { checkObsidianAbort, ObsidianGit, ObsidianVaultError, runObsidianGitProcess, validateObsidianRemote } from "./obsidian-git.js";
import { DEFAULT_NOTE_BYTES, DEFAULT_VAULT_BYTES, ObsidianVault } from "./obsidian-vault.js";
import { decodeVaultText, inspectVaultPath, isMarkdown, measureVault, readVaultBytes, storeVaultNote, vaultPathParts, vaultStorage } from "./obsidian-vault-fs.js";
export function isKnowledgeNotePath(ref, notesSubdir) {
    return isKnowledgeWritePath(ref) && isMarkdown(ref) && (notesSubdir === undefined ||
        (isKnowledgeWritePath(notesSubdir) && ref.startsWith(`${notesSubdir}/`)));
}
/** Only for a consumed owner confirmation. Never reuse a reader's checkout or unpublished history. */
export async function writeKnowledgeNote(options, { ref, text, baseVersion, previewId }, signal) {
    const maxNote = options.maxNoteBytes ?? DEFAULT_NOTE_BYTES;
    const maxVault = options.maxVaultBytes ?? DEFAULT_VAULT_BYTES;
    if (!isKnowledgeNotePath(ref, options.notesSubdir) || !isKnowledgeWriteText(text) || Buffer.byteLength(text) > maxNote ||
        !isBotKnowledgeCommit(baseVersion) || !isBotSpaceId(previewId))
        return { state: "failed" };
    const check = () => { checkObsidianAbort(signal); options.check?.(); };
    const run = options.gitRunner ?? runObsidianGitProcess;
    const gitRunner = async (command) => {
        check();
        try {
            return await run(command);
        }
        finally {
            check();
        }
    };
    let attempted;
    try {
        check();
        const remote = validateObsidianRemote(options.remote);
        const branch = `refs/heads/${remote.branch}`;
        const git = new ObsidianGit(options.gitBin ?? "git", gitRunner);
        const remoteHead = async () => {
            const result = await git.run("/", ["ls-remote", "--exit-code", "--heads", "--", remote.url, branch], signal, remote);
            if (result.code === 2)
                return undefined;
            if (result.code !== 0)
                throw new ObsidianVaultError("git-failed");
            const match = result.stdout.toString().split("\n").find(line => line.endsWith(`\t${branch}`))?.split("\t")[0];
            if (!isBotKnowledgeCommit(match))
                throw new ObsidianVaultError("git-failed");
            return match;
        };
        if (await remoteHead() !== baseVersion)
            return { state: "conflict" };
        await mkdir(options.dataDir, { recursive: true, mode: 0o700 });
        const dataDir = await mkdtemp(join(await realpath(options.dataDir), "knowledge-write-"));
        try {
            const vault = new ObsidianVault({ ...options, dataDir, gitRunner });
            const cloned = await vault.clone("write", remote, signal);
            if (cloned.status !== "synced" || cloned.commit !== baseVersion)
                return { state: "conflict" };
            const { root } = (await vaultStorage(dataDir, "write", false));
            const local = (...args) => git.require(root, args, signal);
            const parts = vaultPathParts(ref);
            const target = await inspectVaultPath(root, parts, { missingLeaf: true, createParents: true });
            const before = target.stats ? (await readVaultBytes(root, parts, maxNote, signal)).bytes : Buffer.alloc(0);
            if (target.stats) {
                decodeVaultText(before);
                if (!before.equals(await local("cat-file", "blob", `${baseVersion}:${ref}`)))
                    return { state: "conflict" };
            }
            const bytes = Buffer.concat([before, Buffer.from(text)]);
            if (bytes.length > maxNote)
                return { state: "failed" };
            await measureVault(root, maxVault - bytes.length, signal);
            check();
            await storeVaultNote(root, parts, target, bytes, signal);
            await local("add", "--", ref);
            const changeId = createHash("sha256").update(previewId).digest("hex");
            await local("commit", "--quiet", "--only", "--no-gpg-sign", "-m", `Update knowledge note (${changeId})`, "--", ref);
            const lineage = (await local("rev-list", "--parents", "-n", "1", "HEAD")).toString().trim();
            const commit = lineage.split(" ")[0];
            if (!isBotKnowledgeCommit(commit) || lineage !== `${commit} ${baseVersion}`)
                return { state: "conflict" };
            const diff = await local("diff", "--raw", "--no-renames", "--no-ext-diff", "-z", baseVersion, commit, "--");
            const [header, path, end, extra] = diff.toString().split("\0");
            if (!header?.startsWith(target.stats ? ":100644 100644 " : ":000000 100644 ") || path !== ref || end !== "" || extra !== undefined ||
                !bytes.equals(await local("cat-file", "blob", `${commit}:${ref}`)))
                return { state: "conflict" };
            await measureVault(root, maxVault, signal);
            if (await remoteHead() !== baseVersion)
                return { state: "conflict" };
            // The exact lease requires the sole verified parent, even if the branch is deleted or rewound mid-push.
            check();
            attempted = commit;
            const report = await git.run(root, ["push", "--porcelain", "--no-progress", "--no-verify", "--signed=false",
                `--force-with-lease=${branch}:${baseVersion}`, "--", remote.url, `${commit}:${branch}`], signal, remote).catch(() => undefined);
            check();
            const tip = await remoteHead();
            if (tip === commit)
                return { state: "pushed", commit };
            // A transport failure can also produce a '!' record without a definite rejection.
            if (report?.code && report.stdout.toString().split("\n").some(line => line.startsWith(`!\t${commit}:${branch}\t[rejected]`) || line.startsWith(`!\t${commit}:${branch}\t[remote rejected]`))) {
                return { state: tip === baseVersion ? "failed" : "conflict" };
            }
            return { state: "unknown", commit };
        }
        finally {
            await rm(dataDir, { recursive: true, force: true, maxRetries: 3 });
        }
    }
    catch {
        return attempted ? { state: "unknown", commit: attempted } : { state: "failed" };
    }
}
