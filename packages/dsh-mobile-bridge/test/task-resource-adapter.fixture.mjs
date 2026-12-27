// M1-C synthetic fixtures: fake DSH with real temp directories, controllable synthetic fence, Git helpers.
// No real DSH, profile, network or business data is used.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterTaskHandles, taskContext, taskQuery, taskRegistry, taskSession, taskWorkspace } from './fixtures/task-environment.mjs';

export const GIT = (() => {
  try {
    if (process.platform === 'win32') return execFileSync('where.exe', ['git.exe'], {encoding:'utf8'}).trim().split(/\r?\n/u)[0];
    const path = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    return path.startsWith("/") ? path : undefined;
  } catch { return undefined; }
})();
export const LSOF = "/usr/sbin/lsof";

export function git(cwd, ...args) {
  return execFileSync(GIT, ["-c", "user.name=synthetic", "-c", "user.email=synthetic@example.invalid", "-c", "init.defaultBranch=main", ...args],
    { cwd, encoding: "utf8", env: { PATH: process.platform === 'win32' ? process.env.PATH : '/usr/bin:/bin', SystemRoot: process.env.SystemRoot,
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_CONFIG_NOSYSTEM: "1", HOME: cwd } });
}

/** Temp root with a Git repository, a second worktree of it, a shared SQLite file and the host-wide ledger path. */
export function makeTree(t, { withGit = true } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "m1c-res-")));
  afterTaskHandles(t, () => {
    assert.equal(dirname(root), realpathSync(tmpdir()));
    rmSync(root, { recursive: true, force: true });
  });
  const wt1 = join(root, "repo"), wt2 = join(root, "repo-wt2"), other = join(root, "other");
  mkdirSync(wt1);
  mkdirSync(other);
  if (withGit && GIT) {
    git(wt1, "init", "-q");
    writeFileSync(join(wt1, "README"), "synthetic\n");
    git(wt1, "add", "README");
    git(wt1, "commit", "-q", "-m", "init");
    git(wt1, "worktree", "add", "-q", wt2, "-b", "wt2");
    git(other, "init", "-q");
    writeFileSync(join(other, "README"), "other\n");
    git(other, "add", "README");
    git(other, "commit", "-q", "-m", "init");
  } else {
    mkdirSync(wt2);
  }
  const testDb = join(root, "shared-test.sqlite");
  writeFileSync(testDb, "synthetic");
  return { root, wt1, wt2, other, testDb, ledgerPath: join(root, "host-claims.sqlite") };
}

/** Synthetic fence. Release-phase descendants default to unknown: only an explicit `stopped` frees a claim. */
export function makeFence() {
  const ctl = { directDsh: "idle", externalWriters: "idle", residual: "idle", descendants: new Map(), resources: new Map(), calls: 0 };
  ctl.fence = {
    directDsh: () => (ctl.calls++, ctl.directDsh),
    externalWriters: () => ctl.externalWriters,
    residual: () => ctl.residual,
    descendants: (claim, phase) => ctl.descendants.get(claim.ownerRunId) ?? (phase === "acquire" ? "notStarted" : "unknown"),
    resource: r => ctl.resources.get(r.kind === "port" ? r.port : r.path ?? r.id) ?? "idle",
  };
  return ctl;
}

/** Fake DSH of one process: sessions in real workspace paths, queued prompts, turns that perform one business action. */
export function createDsh(workspaces) {
  const wsMap = new Map(Object.entries(workspaces).map(([id, path]) => [id, taskWorkspace(id, [], realpathSync.native(path))]));
  const workspaceRegistry = taskRegistry(wsMap);
  const agents = new Map(), sessions = new Map(), disk = new Map();
  const counts = { created: 0, prompts: 0, actions: 0 };
  let nextTurn = 1, clock = 1;
  const entryOf = id => { let e = disk.get(id); if (!e) disk.set(id, e = { events: [], materialized: false }); return e; };
  const push = (entry, type, data) => entry.events.push({ type, seq: entry.events.length, time: clock++, data });
  function makeAgent(id) {
    const entry = entryOf(id);
    const inbox = { nextTurn: [], nextStep: [] };
    let status = "idle";
    entry.session ??= taskSession(id, workspaceRegistry.resolveBySession(id)?.resources[0].path);
    const session = { ...entry.session, id, get seq() { return entry.events.length; }, inheritedEventCount: 0, snapshotEvents: (o = 0) => structuredClone(entry.events.slice(o)) };
    const agent = {
      id, session, get status() { return status; },
      inbox: {
        get nextTurn() { return inbox.nextTurn; }, get nextStep() { return inbox.nextStep; },
        remove(messageId) {
          const i = inbox.nextTurn.findIndex(m => m.id === messageId);
          if (i < 0) return false;
          inbox.nextTurn.splice(i, 1);
          push(entry, "agent/inbox/spliced", { target: "next-turn", start: i, removedCount: 1, inserted: [], outcome: "canceled" });
          return true;
        },
      },
      cancel() {
        if (status !== "running") return;
        status = "idle";
        const turn = [...entry.events].reverse().find(e => e.type === "turn/start").data.turn;
        push(entry, "turn/end", { turn, reason: { kind: "aborted" } });
      },
      async whenIdle() {},
      enqueue(rpcId, text) {
        const msg = { id: `msg_${entry.events.length}`, role: "user", source: { kind: "user", rpcId }, content: [{ type: "text", text }] };
        push(entry, "agent/inbox/spliced", { target: "next-turn", start: inbox.nextTurn.length, inserted: [msg] });
        inbox.nextTurn.push(msg);
      },
      startTurn() {
        const msg = inbox.nextTurn.shift();
        assert.ok(msg, "expected a queued message");
        const turn = nextTurn++;
        status = "running";
        push(entry, "turn/start", { turn });
        push(entry, "agent/inbox/spliced", { target: "next-turn", start: 0, removedCount: 1, inserted: [] });
        push(entry, "step/start", { turn, step: 1 });
        push(entry, "user/message", msg);
        counts.actions++; // the synthetic business effect of this turn
        return turn;
      },
      finishTurn(turn) {
        push(entry, "step/end", { turn, step: 1 });
        push(entry, "turn/end", { turn, reason: { kind: "completed" } });
        status = "idle";
      },
      /** A direct owner turn that did not come through the Bot. */
      startDirect() { status = "running"; push(entry, "turn/start", { turn: nextTurn++ }); },
    };
    sessions.set(id, session);
    agents.set(id, agent);
    return agent;
  }
  const sessionController = {
    async create(req) {
      counts.created++;
      wsMap.get(req.workspaceId).sessionIds.push(req.sessionId);
      if (!agents.has(req.sessionId)) makeAgent(req.sessionId);
      return { sessionId: req.sessionId };
    },
    async prompt(req, signal) {
      signal?.throwIfAborted();
      counts.prompts++;
      (agents.get(req.sessionId) ?? makeAgent(req.sessionId)).enqueue(req.requestId, req.content.map(c => c.text).join(""));
      return { accepted: true };
    },
    async cancel({ sessionId }) { agents.get(sessionId)?.cancel(); },
  };
  const sessionPersistence = {
    async open(id, access) {
      const entry = disk.get(id);
      if (!entry?.materialized) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      if (access === "write" && agents.has(id)) throw Object.assign(new Error("already owned"), { name: "SessionAlreadyOwnedError" });
      return {
        id, access, header: entry.session.header, inheritedEventCount: 0,
        async read(o = 0) { return { events: structuredClone(entry.events.slice(o)) }; },
        async append(events) { for (const ev of events) entry.events.push(structuredClone(ev)); },
        async flush() {}, async close() {},
      };
    },
    async flush() {},
  };
  return {
    agents, counts, sessionController, sessionPersistence, makeAgent,
    sessionStore: { get: id => sessions.get(id), async flush(session) { entryOf(session.id).materialized = true; return true; } },
    agentRegistry: { get: id => agents.get(id) },
    host: taskContext(sessions), sessionQuery: taskQuery(disk), workspaceRegistry,
    addSession(workspaceId, id) { wsMap.get(workspaceId).sessionIds.push(id); return makeAgent(id); },
    simulateCrash() {
      agents.clear();
      sessions.clear();
      for (const [id, entry] of [...disk]) if (!entry.materialized) disk.delete(id);
    },
  };
}

// Child mode: one more host process composes the adapter, takes a claim, reports it and waits to be killed.
if (process.send && process.argv[2] === "m1c-child") {
  const { assembleSyntheticTaskResourceClaims, createGitWorktreeObserver, createInProcessDshObserver } = await import("../lib/task-resource-adapter.js");
  const [, , , ledgerPath, dir, testDb, runId] = process.argv;
  const dsh = createDsh({ ws: dir });
  dsh.addSession("ws", "s_child");
  const fence = makeFence();
  const map = { version: 1, workspaces: { ws: { revision: 1, directory: dir, shared: [{ kind: "databaseFile", path: testDb }] } } };
  const adapter = assembleSyntheticTaskResourceClaims({
    assembly: "synthetic-test", ledgerPath, machineId: "mac-synthetic", map: () => map, fence: fence.fence,
    host: dsh.host, agents: () => dsh.agentRegistry, workspaceRegistry: () => dsh.workspaceRegistry,
    observers: [createInProcessDshObserver({ host: dsh.host, workspaceRegistry: () => dsh.workspaceRegistry, agents: () => dsh.agentRegistry, runOf: () => ({ sessionId: "s_child", settled: false }) }),
      createGitWorktreeObserver({ git: GIT })],
  });
  const resources = adapter.resourceClaims.resourcesFor({}, { hostId: "h", workspaceId: "ws", sessionId: "s_child" });
  process.send(adapter.ledger.acquire({ owner: "owner", taskId: "task", ownerRunId: runId, resources }));
  setInterval(() => {}, 1000);
}
