import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import fs, { link, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defer, fixtureDir } from "./fixture-cleanup.mjs";
import { promisify } from "node:util";
import { BotAppConnections } from "../lib/app-connections.js";
import { BotLedger } from "../lib/ledger.js";
import { runObsidianGitProcess } from "../lib/obsidian-git.js";
import { ObsidianVault } from "../lib/obsidian-vault.js";
import { measureVault } from "../lib/obsidian-vault-fs.js";
import { BotSkillManager } from "../lib/skills.js";

const run = promisify(execFile);
const HOST = "obsidian-fixture.invalid";
const TOKEN = "fixture-token";
const AUTH = `Basic ${Buffer.from(`oauth2:${TOKEN}`).toString("base64")}`;
const ACCOUNT = `acc_${Buffer.alloc(16, 1).toString("base64url")}`;
const OTHER_ACCOUNT = `acc_${Buffer.alloc(16, 2).toString("base64url")}`;

async function git(cwd, ...args) {
  const { stdout } = await run("git", args, {
    cwd,
    env: {
      PATH: process.env.PATH,
      LC_ALL: "C",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.invalid",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.invalid",
    },
  });
  return stdout.trim();
}

function serveGit(request, response, root) {
  const url = new URL(request.url, `https://${HOST}`);
  const backend = spawn("git", ["http-backend"], {
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_PROJECT_ROOT: root,
      GIT_HTTP_EXPORT_ALL: "1",
      CONTENT_TYPE: request.headers["content-type"],
      CONTENT_LENGTH: request.headers["content-length"],
      HTTP_GIT_PROTOCOL: request.headers["git-protocol"],
      REQUEST_METHOD: request.method,
      PATH_INFO: url.pathname,
      QUERY_STRING: url.search.slice(1),
      REMOTE_USER: "fixture",
    },
    stdio: ["pipe", "pipe", "ignore"],
  });
  backend.stdin.on("error", () => {});
  request.pipe(backend.stdin);
  let buffered = Buffer.alloc(0);
  backend.stdout.on("data", chunk => {
    if (response.headersSent) {
      response.write(chunk);
      return;
    }
    buffered = Buffer.concat([buffered, chunk]);
    const divider = buffered.indexOf("\r\n\r\n");
    if (divider < 0) return;
    for (const line of buffered.subarray(0, divider).toString().split("\r\n")) {
      const separator = line.indexOf(":");
      const name = line.slice(0, separator);
      const value = line.slice(separator + 1).trim();
      if (name.toLowerCase() === "status") response.statusCode = Number(value.slice(0, 3));
      else response.setHeader(name, value);
    }
    response.write(buffered.subarray(divider + 4));
  });
  backend.once("close", code => {
    if (!response.headersSent && code !== 0) response.statusCode = 500;
    response.end();
  });
  response.once("close", () => {
    if (!response.writableFinished) backend.kill();
  });
}

async function fixture(t, { pinnedIp = "127.0.0.1" } = {}) {
  const root = await realpath(fixtureDir(t, "cetus-obsidian-test-"));
  const workspace = join(root, "seed");
  const bare = join(root, "vault.git");
  const cert = join(root, "ca.pem");
  const key = join(root, "tls.key");
  await run("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", `/CN=${HOST}`,
    "-addext", `subjectAltName=DNS:${HOST}`, "-keyout", key, "-out", cert]);
  await mkdir(workspace);
  await git(root, "init", "--bare", "--initial-branch=main", bare);
  await git(bare, "config", "http.receivepack", "true");
  await git(workspace, "init", "--initial-branch=main");
  await mkdir(join(workspace, "notes"));
  await mkdir(join(workspace, "skills"));
  await mkdir(join(workspace, ".obsidian"));
  await writeFile(join(workspace, "notes", "initial.md"), "# Initial\nSearch me.\n");
  await writeFile(join(workspace, "notes", "other.md"), "Other note.\n");
  await writeFile(join(workspace, "skills", "skill.md"), "Skill note.\n");
  await writeFile(join(workspace, ".obsidian", "private.md"), "Hidden settings.\n");
  await git(workspace, "add", ".");
  await git(workspace, "commit", "-m", "Initial fixture");
  await git(workspace, "remote", "add", "origin", bare);
  await git(workspace, "push", "-u", "origin", "main");
  const incoming = [];
  let slowRequest;
  let rejectPush = false;
  const server = createServer({ cert: await readFile(cert), key: await readFile(key) }, (req, res) => {
    incoming.push({ url: req.url, sni: req.socket.servername, auth: req.headers.authorization });
    if (req.headers.authorization !== AUTH) {
      res.writeHead(401, { "WWW-Authenticate": 'Basic realm="fixture"' });
      res.end();
    } else if (req.url.startsWith("/redirect.git/")) {
      res.writeHead(302, { Location: `/vault.git/info/refs?service=git-upload-pack` });
      res.end();
    } else if (req.url.startsWith("/slow.git/")) {
      slowRequest?.(req.socket);
    } else if (rejectPush && req.url.includes("git-receive-pack")) {
      res.writeHead(503);
      res.end(`Rejected ${AUTH}`);
    } else {
      serveGit(req, res, root);
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  defer(t, () => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  const port = server.address().port;
  const dataDir = join(root, "data");
  const remote = { url: `https://${HOST}:${port}/vault.git`, pinnedIp, branch: "main", authorization: AUTH };
  const checkedCommands = [];
  const gitRunner = command => {
    const containsAuth = Object.values(command.env).includes(`Authorization: ${AUTH}`);
    const env = { ...command.env, GIT_SSL_CAINFO: cert };
    assert.equal(command.args.some(arg => arg.includes(AUTH)), false);
    assert.equal(command.env.HTTPS_PROXY, undefined);
    assert.equal(command.env.GIT_TRACE_CURL, undefined);
    assert.equal(command.env.GIT_CONFIG_NOSYSTEM, "1");
    assert.equal(command.env.GIT_CONFIG_GLOBAL, "/dev/null");
    if (containsAuth) {
      assert.equal(command.env.GIT_ALLOW_PROTOCOL, "https");
      const config = Object.fromEntries(Array.from({ length: Number(command.env.GIT_CONFIG_COUNT) }, (_, i) => [
        command.env[`GIT_CONFIG_KEY_${i}`], command.env[`GIT_CONFIG_VALUE_${i}`],
      ]));
      assert.equal(config["http.curloptResolve"], `${HOST}:${port}:${pinnedIp}`);
      const pinConfigKey = Object.keys(env).find(key => /^GIT_CONFIG_KEY_\d+$/.test(key) && env[key] === "http.curloptResolve");
      env[pinConfigKey.replace("GIT_CONFIG_KEY_", "GIT_CONFIG_VALUE_")] = `${HOST}:${port}:127.0.0.1`;
      assert.equal(config["http.followRedirects"], "false");
      assert.equal(config["http.proxy"], "");
      assert.equal(config["core.hooksPath"], "/dev/null");
      assert.equal(config["protocol.file.allow"], "never");
    }
    checkedCommands.push({ command: command.args[0], containsAuth });
    return runObsidianGitProcess({ ...command, env });
  };
  return {
    bare, workspace, dataDir, remote, incoming, checkedCommands, port, root,
    vaultRoot: join(dataDir, "accounts", ACCOUNT, "obsidian", "vault"),
    waitForSlowRequest: () => new Promise(resolve => { slowRequest = resolve; }),
    setPushRejected: value => { rejectPush = value; },
    createVault: options => new ObsidianVault({ dataDir, gitRunner, ...options }),
  };
}

const errorCode = code => error => error?.code === code;

test("uses pinned TLS, validates the branch, commits only the note and preserves conflicting local edits", async t => {
  const f = await fixture(t);
  const vault = f.createVault();
  assert.deepEqual(await vault.test(ACCOUNT, f.remote), { status: "reachable" });
  await assert.rejects(vault.test(ACCOUNT, { ...f.remote, branch: "missing" }), errorCode("git-failed"));
  assert.equal((await vault.clone(ACCOUNT, f.remote)).status, "synced");
  assert.equal((await vault.clone(ACCOUNT, f.remote)).status, "unchanged");
  assert.deepEqual((await vault.list(ACCOUNT)).map(({ path, kind }) => [path, kind]), [
    ["notes", "directory"], ["notes/initial.md", "file"], ["notes/other.md", "file"],
    ["skills", "directory"], ["skills/skill.md", "file"],
  ]);
  assert.deepEqual(await vault.search(ACCOUNT, "search", { prefix: "notes" }), [
    { path: "notes/initial.md", line: 2, snippet: "Search me." },
  ]);
  assert.equal((await vault.recent(ACCOUNT, { limit: 1 }))[0].kind, "file");
  assert.deepEqual((await vault.listSkillFiles(ACCOUNT, "skills")).map(item => item.path), ["skills/skill.md"]);
  assert.deepEqual(await vault.listSkillFiles(ACCOUNT, "obsolete-skills"), []);
  assert.equal((await vault.read(ACCOUNT, "notes/initial.md")).content, "# Initial\nSearch me.\n");
  await assert.rejects(vault.read(OTHER_ACCOUNT, "notes/initial.md"), errorCode("not-connected"));
  const alternateCase = ACCOUNT.replace("B", "b");
  assert.notEqual(alternateCase, ACCOUNT);
  await assert.rejects(vault.read(alternateCase, "notes/initial.md"), error => ["unsafe-vault", "not-connected"].includes(error.code));
  await vault.remove(alternateCase).catch(error => assert.equal(error.code, "unsafe-vault"));
  assert.equal((await vault.read(ACCOUNT, "notes/initial.md")).content, "# Initial\nSearch me.\n");
  await assert.rejects(vault.read(ACCOUNT, ".obsidian/private.md"), errorCode("invalid-path"));
  await assert.rejects(vault.read(ACCOUNT, ".GiT/config.md"), errorCode("invalid-path"));
  await assert.rejects(vault.read(ACCOUNT, "../notes/initial.md"), errorCode("invalid-path"));
  await assert.rejects(vault.writeNote(ACCOUNT, f.remote, { action: "create", path: "skills/new.md", content: "No." }), errorCode("invalid-path"));
  await assert.rejects(vault.writeNote(ACCOUNT, f.remote, { action: "create", path: "notes/protected/new.md", content: "No.", skillsSubdir: "notes/protected" }), errorCode("invalid-path"));
  await assert.rejects(vault.writeNote(ACCOUNT, f.remote, { action: "create", path: "NOTES/alias.md", content: "No.", notesSubdir: "notes" }), errorCode("unsafe-vault"));
  const write = await vault.writeNote(ACCOUNT, f.remote, {
    action: "create", path: "notes/nested/café[1].md", content: "New note.\n", notesSubdir: "notes",
  });
  assert.equal(write.status, "pushed");
  assert.equal(await git(f.bare, "show", "--name-only", "--format=", "--no-renames", "main"), '"notes/nested/caf\\303\\251[1].md"');
  assert.equal(await git(f.bare, "show", "main:notes/nested/café[1].md"), "New note.");
  assert.equal((await vault.writeNote(ACCOUNT, f.remote, { action: "append", path: "notes/nested/café[1].md", content: "Extra.\n" })).status, "pushed");
  assert.equal((await vault.read(ACCOUNT, "notes/nested/café[1].md")).content, "New note.\nExtra.\n");
  assert.equal((await vault.sync(ACCOUNT, f.remote)).status, "unchanged");

  const other = join(f.vaultRoot, "notes", "other.md");
  await writeFile(other, "Outside the write operation.\n");
  await git(f.vaultRoot, "add", "notes/other.md");
  const dirty = await vault.writeNote(ACCOUNT, f.remote, { action: "create", path: "notes/isolated.md", content: "Do not commit other note." });
  assert.equal(dirty.reason, "local-changes");
  assert.equal((await vault.read(ACCOUNT, "notes/other.md")).content, "Outside the write operation.\n");
  await git(f.vaultRoot, "restore", "--source=HEAD", "--staged", "--worktree", "--", "notes/other.md");

  await git(f.workspace, "pull", "--ff-only");
  await writeFile(join(f.workspace, "notes", "other.md"), "Fast forward.\n");
  await git(f.workspace, "commit", "-am", "Fast forward");
  await git(f.workspace, "push");
  assert.equal((await vault.sync(ACCOUNT, f.remote)).status, "synced");
  assert.equal((await vault.read(ACCOUNT, "notes/other.md")).content, "Fast forward.\n");
  await writeFile(join(f.workspace, "notes", "initial.md"), "Remote edit.\n");
  await git(f.workspace, "commit", "-am", "Remote edit");
  await git(f.workspace, "push");
  const conflict = await vault.writeNote(ACCOUNT, f.remote, { action: "replace", path: "notes/initial.md", content: "Local edit.\n" });
  assert.equal(conflict.status, "conflict");
  assert.equal(conflict.reason, "remote-changed");
  assert.match(conflict.conflictPath, /^\.cetus-conflicts\/[a-f0-9]+\.md$/);
  assert.match(conflict.remotePath, /^\.cetus-conflicts\/[a-f0-9]+-remote-[a-f0-9]+\.md$/);
  assert.equal((await vault.read(ACCOUNT, conflict.conflictPath)).content, "Local edit.\n");
  assert.equal((await vault.read(ACCOUNT, conflict.remotePath)).content, "Remote edit.\n");
  assert.equal((await vault.read(ACCOUNT, "notes/initial.md")).content, "Local edit.\n");
  assert.equal(await git(f.bare, "show", "main:notes/initial.md"), "Remote edit.");
  assert.equal((await vault.sync(ACCOUNT, f.remote)).conflictPath, conflict.conflictPath);
  assert.equal((await vault.clone(ACCOUNT, f.remote)).conflictPath, conflict.conflictPath);
  assert.equal((await vault.push(ACCOUNT, f.remote)).conflictPath, conflict.conflictPath);

  assert.ok(f.incoming.length > 0);
  assert.ok(f.incoming.every(request => request.sni === HOST && request.auth === AUTH));
  assert.ok(f.checkedCommands.some(command => command.command === "push" && command.containsAuth));
  assert.ok(f.checkedCommands.every(({ command, containsAuth }) => !containsAuth || ["clone", "ls-remote", "fetch", "push"].includes(command)));
  const persisted = await readFile(join(f.vaultRoot, ".git", "config"), "utf8");
  assert.equal(persisted.includes(AUTH), false);
  assert.equal(persisted.includes("fixture-token"), false);
});

test("a Git scan recounts the whole stage once after pack publication or config replacement", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "vault-race-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pack = join(root, ".git", "objects", "pack");
  await mkdir(pack, { recursive: true });
  const temp = join(pack, "tmp_rev_1wFgzl");
  const config = join(root, ".git", "config");
  const lstat = fs.lstat;
  let scans = 0, replacedAt = 0, replaceUntil = 0;
  const stat = t.mock.method(fs, "lstat", async path => {
    if (path === root) scans++;
    if (path === temp) {
      await link(temp, join(pack, "pack-final.rev"));
      const result = await lstat(path);
      await unlink(temp);
      return result;
    }
    if (path === config && scans <= replaceUntil && scans !== replacedAt) {
      replacedAt = scans;
      const old = await fs.open(path);
      try {
        await unlink(path);
        await writeFile(path, "replacement");
        return await old.stat();
      } finally { await old.close(); }
    }
    return lstat(path);
  });
  syncBuiltinESMExports();
  try {
    await writeFile(temp, "1234");
    assert.equal(await measureVault(root, 4, undefined, "git"), 4);
    assert.equal(scans, 2);
    await writeFile(config, "old");
    replaceUntil = scans + 1;
    assert.equal(await measureVault(root, 20, undefined, "git"), 15);
    assert.equal(scans, 4);
    replaceUntil = scans + 2;
    await assert.rejects(measureVault(root, 20, undefined, "git"), errorCode("unsafe-vault"));
    assert.equal(scans, 6);
  } finally {
    stat.mock.restore();
    syncBuiltinESMExports();
  }
});

test("growing and final scans enforce links and quota even on temporary Git pack files", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "vault-pack-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const stage = join(root, "stage");
  const pack = join(stage, ".git", "objects", "pack");
  await mkdir(pack, { recursive: true });
  const outside = join(root, "outside");
  const temp = join(pack, "tmp_rev_1wFgzl");
  await writeFile(outside, "x");
  for (const changing of ["git", true, false]) {
    for (const create of [link, symlink]) {
      await create(outside, temp);
      await assert.rejects(measureVault(stage, 8, undefined, changing), errorCode("unsafe-vault"));
      await unlink(temp);
    }
    await writeFile(temp, "oversized");
    await assert.rejects(measureVault(stage, 8, undefined, changing), errorCode("quota-exceeded"));
    await unlink(temp);
  }
});

test("blocks redirects, unsafe filesystem paths and over-quota Git storage while retaining the active checkout", async t => {
  const f = await fixture(t);
  const vault = f.createVault({ maxVaultBytes: 20_000 });
  await assert.rejects(vault.test(ACCOUNT, { ...f.remote, url: "file:///srv/repo" }), errorCode("invalid-remote"));
  await assert.rejects(vault.test(ACCOUNT, { ...f.remote, url: f.remote.url.replace("https:", "http:") }), errorCode("invalid-remote"));
  await assert.rejects(vault.test(ACCOUNT, { ...f.remote, url: f.remote.url.replace("vault.git", "redirect.git") }), errorCode("git-failed"));
  assert.equal(f.incoming.length, 1);
  assert.equal((await vault.clone(ACCOUNT, f.remote)).status, "synced");

  const metadata = join(f.vaultRoot, ".git", "config");
  const originalConfig = await readFile(metadata);
  await git(f.vaultRoot, "config", `url.${f.remote.url.replace("vault.git", "redirect.git")}.insteadOf`, f.remote.url);
  const requestCount = f.incoming.length;
  await assert.rejects(vault.sync(ACCOUNT, f.remote), errorCode("unsafe-vault"));
  assert.equal(f.incoming.length, requestCount);
  await writeFile(metadata, originalConfig);

  await assert.rejects(vault.clone(ACCOUNT, { ...f.remote, url: f.remote.url.replace("vault.git", "redirect.git") }), errorCode("git-failed"));
  assert.equal((await vault.read(ACCOUNT, "notes/initial.md")).content, "# Initial\nSearch me.\n");
  await symlink(join(f.workspace, "notes"), join(f.vaultRoot, "escape"), "dir");
  await assert.rejects(vault.read(ACCOUNT, "escape/initial.md"), errorCode("unsafe-vault"));
  await rm(join(f.vaultRoot, "escape"));
  await assert.rejects(f.createVault({ maxVaultBytes: 100 }).read(ACCOUNT, "notes/initial.md"), errorCode("quota-exceeded"));

  await symlink("notes/initial.md", join(f.workspace, "link.md"));
  await git(f.workspace, "add", "link.md");
  await git(f.workspace, "commit", "-m", "Unsafe incoming checkout");
  await git(f.workspace, "push");
  await assert.rejects(vault.sync(ACCOUNT, f.remote), errorCode("unsafe-vault"));
  assert.equal((await vault.read(ACCOUNT, "notes/initial.md")).content, "# Initial\nSearch me.\n");
  await rm(join(f.workspace, "link.md"));
  await writeFile(join(f.workspace, "over-file-limit.bin"), Buffer.alloc(257));
  await git(f.workspace, "add", "-A");
  await git(f.workspace, "commit", "-m", "Exceeded per-file budget");
  await git(f.workspace, "push");
  const limited = f.createVault({ maxVaultBytes: 20_000, maxNoteBytes: 256 });
  await assert.rejects(limited.sync(ACCOUNT, f.remote), errorCode("quota-exceeded"));
  await assert.rejects(limited.clone(OTHER_ACCOUNT, f.remote), errorCode("quota-exceeded"));
  await assert.rejects(limited.list(OTHER_ACCOUNT), errorCode("not-connected"));
  await rm(join(f.workspace, "over-file-limit.bin"));
  await writeFile(join(f.workspace, "notes", "over-limit.md"), "a".repeat(32_000));
  await git(f.workspace, "add", "-A");
  await git(f.workspace, "commit", "-m", "Too large checkout");
  await git(f.workspace, "push");
  await assert.rejects(vault.sync(ACCOUNT, f.remote), errorCode("quota-exceeded"));
  assert.deepEqual(await readdir(join(f.dataDir, "accounts", ACCOUNT, "obsidian")), ["vault"]);
  assert.equal((await vault.read(ACCOUNT, "notes/initial.md")).content, "# Initial\nSearch me.\n");
  await vault.remove(ACCOUNT);
  await assert.rejects(vault.list(ACCOUNT), errorCode("not-connected"));
});

test("an unconfirmed push retains the commit and allows a later explicit fast-forward push", async t => {
  const f = await fixture(t);
  const vault = f.createVault();
  await vault.clone(ACCOUNT, f.remote);
  f.setPushRejected(true);
  const pending = await vault.writeNote(ACCOUNT, f.remote, { action: "create", path: "notes/pending.md", content: "Saved locally." });
  assert.equal(pending.status, "pending");
  assert.equal(pending.reason, "push-unconfirmed");
  assert.equal((await vault.read(ACCOUNT, pending.path)).content, "Saved locally.");
  assert.ok(!JSON.stringify(pending).includes(AUTH));
  const sync = await vault.sync(ACCOUNT, f.remote);
  assert.equal(sync.reason, "pending-local");
  assert.equal((await vault.read(ACCOUNT, sync.conflictPath)).content, "Saved locally.");
  f.setPushRejected(false);
  assert.equal((await vault.push(ACCOUNT, f.remote)).status, "pushed");
  assert.equal(await git(f.bare, "show", "main:notes/pending.md"), "Saved locally.");
  assert.equal((await vault.sync(ACCOUNT, f.remote)).status, "unchanged");
  assert.equal((await vault.read(ACCOUNT, sync.conflictPath)).content, "Saved locally.");
});

test("the Obsidian connection imports, refreshes, gates and removes synced Skills over HTTPS", { timeout: 30_000 }, async t => {
  const pinnedIp = "10.12.0.2";
  const f = await fixture(t, { pinnedIp });
  const nodeId = "bn_0123456789abcdef0123456789abcdef";
  const config = {
    platformId: "plat_obsidian_fixture", platformOrigin: "https://platform.example.com", nodeId, dataDir: f.dataDir,
    obsidian: { enabled: true },
    intranetHostAllowlist: [{ host: HOST, ports: [f.port], allowedConnectors: ["gitlab"] }],
  };
  const permissions = { connectors: true, intranetConnectors: true };
  const actor = { nodeId, accountId: ACCOUNT, botId: "bot_fixture", authEpoch: { account: 1, node: 1, botGrant: 1 }, permissions: () => permissions };
  const other = { ...actor, accountId: OTHER_ACCOUNT };
  const paths = join(f.workspace, "skills");
  const doc = (slug, name, body) => `---\nslug: ${slug}\nname: ${name}\n---\n${body}\n`;
  await writeFile(join(paths, "skill.md"), doc("vault-skill", "Vault skill", "Use {{VAULT_ROOT}}notes/initial.md."));
  await writeFile(join(paths, "removed.md"), doc("old-vault", "Old vault skill", "Remove me on next sync."));
  await writeFile(join(paths, "manual.md"), doc("local-skill", "Remote version", "Skip this duplicate."));
  await writeFile(join(paths, "invalid.md"), doc("invalid-skill", "Invalid skill", "<script>test</script>"));
  await git(f.workspace, "add", "skills");
  await git(f.workspace, "commit", "-m", "Seed vault Skills");
  await git(f.workspace, "push");
  await mkdir(f.dataDir, { recursive: true });
  const ledger = new BotLedger(join(f.dataDir, "ledger.sqlite"));
  defer(t, () => ledger.close());
  const service = new BotAppConnections(config, ledger.appConnections, ledger.skills, 10, Buffer.alloc(32, 17), {
    resolve: async host => {
      assert.equal(host, HOST);
      return [{ address: pinnedIp, family: 4 }];
    },
    obsidianVault: f.createVault(),
  });
  defer(t, () => service.close());
  const manager = new BotSkillManager({ store: ledger.skills });
  const context = {
    accountId: ACCOUNT, botId: actor.botId, permissions,
    isConnectorAuthorized: id => id === "obsidian" && Boolean(service.obsidianForTools(actor)),
  };
  manager.upsertPrivateSkill(context, [], { slug: "local-skill", name: "Manual version", content: "# Manual version\nLocal content." });
  const { connection } = await service.obsidian(actor, {
    action: "connect", remoteUrl: f.remote.url, branch: f.remote.branch, accessToken: TOKEN, notesSubdir: "notes", skillsSubdir: "skills",
  });
  assert.equal(connection.state, "connected");
  assert.equal(JSON.stringify(connection).includes(TOKEN), false);
  assert.equal((await service.obsidian(actor, { action: "test" })).connection.state, "connected");
  const imported = ledger.skills.getBySlug(ACCOUNT, "vault-skill");
  assert.equal(imported.source, "obsidian");
  assert.equal(ledger.skills.getBySlug(ACCOUNT, "old-vault").source, "obsidian");
  assert.equal(ledger.skills.getBySlug(ACCOUNT, "local-skill").source, "manual");
  assert.equal(ledger.skills.getBySlug(ACCOUNT, "local-skill").name, "Manual version");
  assert.equal(ledger.skills.getBySlug(ACCOUNT, "invalid-skill"), null);
  assert.equal(ledger.skills.getBySlug(OTHER_ACCOUNT, "vault-skill"), null);
  assert.equal((await service.obsidian(other, { action: "view" })).connection, null);
  assert.equal(manager.readForTool(context, [], "vault-skill").content, "Use vault:/notes/initial.md.");
  assert.throws(() => manager.readForTool({ ...context, isConnectorAuthorized: () => false }, [], "vault-skill"), { code: "skill/not-found" });

  await writeFile(join(paths, "skill.md"), doc("vault-skill", "Updated vault skill", "Updated instructions."));
  await rm(join(paths, "removed.md"));
  await git(f.workspace, "add", "-A", "skills");
  await git(f.workspace, "commit", "-m", "Refresh vault Skills");
  await git(f.workspace, "push");
  assert.equal((await service.obsidian(actor, { action: "sync" })).status, "synced");
  const updated = ledger.skills.getBySlug(ACCOUNT, "vault-skill");
  assert.equal(updated.skillId, imported.skillId);
  assert.equal(updated.revision, imported.revision + 1);
  assert.equal(updated.name, "Updated vault skill");
  assert.equal(ledger.skills.getBySlug(ACCOUNT, "old-vault"), null);
  assert.equal(ledger.skills.getBySlug(ACCOUNT, "local-skill").name, "Manual version");

  assert.deepEqual(await service.obsidian(actor, { action: "disconnect", revision: connection.revision }), { action: "disconnect", connection: null });
  await assert.rejects(readdir(f.vaultRoot), { code: "ENOENT" });
  assert.deepEqual(ledger.skills.listByAccount(ACCOUNT).map(skill => [skill.slug, skill.source]), [["local-skill", "manual"]]);
  assert.ok(f.incoming.every(request => request.sni === HOST && request.auth === AUTH));
});

test(process.platform === 'win32' ? 'unsupported Windows vault Git opens no HTTPS helper connection'
  : 'aborting an in-flight Git operation closes the HTTPS helper connection', { timeout: 30000 }, async t => {
  const f = await fixture(t);
  const vault = f.createVault();
  const controller = new AbortController();
  const requested = f.waitForSlowRequest();
  const testing = vault.test(ACCOUNT, { ...f.remote, url: f.remote.url.replace("vault.git", "slow.git") }, controller.signal);
  if (process.platform === 'win32') {
    await assert.rejects(testing, errorCode('git-unavailable'));
    assert.deepEqual(f.checkedCommands, []);
    assert.deepEqual(f.incoming, []);
    return;
  }
  const socket = await Promise.race([requested, testing.then(() => assert.fail('expected a pending Git request'))]);
  const rejection = assert.rejects(testing, errorCode("aborted"));
  const closed = new Promise(resolve => socket.once("close", resolve));
  controller.abort(new Error("private caller information"));
  await Promise.all([rejection, closed]);
});
