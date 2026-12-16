import { execFile } from "node:child_process";
import { classifyGitFailure } from "./obsidian-git.js";
// This worker is forked once per command. An IPC disconnect also stops the entire
// group if the owning runtime exits during an authenticated Git operation.
process.once("disconnect", () => {
    try {
        process.kill(-process.pid, "SIGKILL");
    }
    catch {
        process.exit(1);
    }
});
process.once("message", ({ bin, args, cwd, env }) => {
    const git = execFile(bin, [...args], {
        cwd,
        env,
        shell: false,
        encoding: "buffer",
        maxBuffer: 17 * 1024 * 1024,
        killSignal: "SIGKILL",
    }, (error, stdout, stderr) => {
        let reply;
        if (error?.code === "ENOENT")
            reply = "git-unavailable";
        else if (error?.signal || typeof error?.code === "string")
            reply = "git-failed";
        else
            reply = (error?.code === 128 && classifyGitFailure(args, stderr.toString())) || { code: error?.code ?? 0, stdout };
        // Git stderr, error objects, argv, and env never leave this worker.
        process.send?.(reply);
    });
    git.stdin?.end();
});
