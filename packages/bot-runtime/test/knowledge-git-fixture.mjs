import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const env = {
  PATH: process.env.PATH, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ALLOW_PROTOCOL: "file",
  GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

export async function git(cwd, ...args) {
  // Match the worker. Detached maintenance after a fixture commit can create temporary hard links during inspection.
  return (await run("git", ["-c", "maintenance.auto=false", "-c", "gc.auto=0", ...args], { cwd, env })).stdout.trim();
}

export async function knowledgeGitFixture(t, content = "fixture") {
  const root = await realpath(await mkdtemp(join(tmpdir(), "cetus-knowledge-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const workspace = join(root, "seed");
  const bare = join(root, "fixture.git");
  const remote = { url: `https://fixture.invalid/${randomUUID()}.git`, pinnedIp: "93.184.215.14", branch: "main" };
  await mkdir(dataDir);
  await git(root, "init", "--bare", "--initial-branch=main", bare);
  await git(root, "init", "--initial-branch=main", workspace);
  await mkdir(join(workspace, "notes"));
  await writeFile(join(workspace, "outside.md"), "outside fixture");
  async function advance(text) {
    await writeFile(join(workspace, "notes", "same.md"), text);
    await git(workspace, "add", ".");
    await git(workspace, "commit", "-m", "Synthetic notes");
    await git(workspace, "push", bare, "main");
    return git(bare, "rev-parse", "HEAD");
  }
  await advance(content);
  const commands = [];
  async function gitRunner({ args, cwd, env: childEnv, signal }) {
    const command = args[0];
    commands.push(command);
    assert.ok(!["push", "commit"].includes(command));
    const network = ["clone", "fetch", "ls-remote"].includes(command);
    if (network) assert.ok(args.includes(remote.url));
    const local = args.map(arg => arg === remote.url ? bare : arg);
    try {
      const { stdout } = await run("git", local, { cwd, signal, encoding: "buffer", env: { ...childEnv, GIT_ALLOW_PROTOCOL: "file" } });
      if (command === "clone") await git(local.at(-1), "remote", "set-url", "origin", remote.url);
      return { code: 0, stdout };
    } catch (error) {
      if (typeof error.code !== "number") throw error;
      return { code: error.code, stdout: error.stdout };
    }
  }
  return { dataDir, remote, gitRunner, commands, bare, workspace, advance };
}
