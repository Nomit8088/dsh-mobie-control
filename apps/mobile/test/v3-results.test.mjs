import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { BOT_CAP_ATTACHMENTS } from "@dsh-mobile/protocol";
import { askOutcome, bindOutcome, canReviseOutcome, currentOutcome, outcomeEntries, outcomeHistory, outcomePair, outcomeRevision,
  outcomeRows, restoreOutcomeHistory, saveOutcome, selectOutcome } from "../src/chat/dispatch-outcome.ts";
import { OUTCOME_HISTORY_KEY, PrivateRequests } from "../src/store/private-requests.ts";
import { PrivateDrafts } from "../src/chat/private-draft.ts";
import { decodeQuotes } from "../src/chat/quote-cards.ts";
import { readDeliverableFile, verifyDeliverableVersion } from "../src/store/platform-business/files.ts";

const receipt = () => ({ dispatchId: "dispatch-a", attemptId: "a", runId: "run-a", boundSessionId: "session-1",
  source: { threadId: "thread-a", turnId: "turn-a", requestId: "user-1" },
  target: { hostId: "mac", workspaceId: "workspace" }, hostName: "电脑 A", canOpenWorkbench: true,
  freshness: "current", delivery: "accepted", result: "succeeded", verification: "matched",
  files: ["before.png", "after.png", "report.md"].map((name, i) => ({ name, ref: `ref-${i}` })) });
const coord = { hostId: "mac", sessionId: "session-1", seq: 10, index: 2, name: "report.md" };
const bytes = () => ({ name: coord.name, target: { seq: 10, index: 2 }, mode: "markdown", sourceVersion: "immutable-a",
  bytes: new TextEncoder().encode("# 结果\n通过\n不属于选段的内容") });

test("同一委托按受理坐标核对，不按文件名、时间或会话号合并不同电脑", () => {
  const a = receipt(), b = { ...a, attemptId: "b", dispatchId: "dispatch-b", target: { ...a.target, hostId: "win" },
    source: { ...a.source, requestId: "user-2" } };
  assert.equal(outcomeEntries([a, a]).length, 3);
  assert.deepEqual(outcomeEntries([a, b]), []);
  const plan = { turnId: "turn-a", items: [a, b].map(t => ({ state: "submitted", dispatchId: t.dispatchId, attemptId: t.attemptId })) };
  const entries = outcomeEntries([a, b], plan);
  assert.equal(entries.length, 6);
  assert.deepEqual(outcomePair(entries, entries[4]), entries.slice(3, 5));
  assert.equal(outcomePair([entries[0], entries[4]]), undefined);
  assert.equal(outcomePair([entries[0], entries[1], { ...entries[0], ref: "more" }]), undefined);
  for (const key of ["threadId", "turnId", "spaceId", "contextId"]) {
    assert.deepEqual(outcomeEntries([a, { ...b, source: { ...b.source, [key]: "different" } }], plan), []);
  }
  assert.deepEqual(outcomeEntries([a, { ...b, attemptId: "unknown" }], plan), []);
  assert.deepEqual(outcomeEntries([{ ...a, canOpenWorkbench: false }]), []);
  assert.deepEqual(outcomeEntries([{ ...a, freshness: "stale" }]), []);
});

test("文件声明需要实际读取凭据，跨版本、跨目标和空版本都不给问答或比较", () => {
  const entry = outcomeEntries([receipt()])[2], file = bytes();
  const source = bindOutcome(entry, coord, file);
  assert.equal(bindOutcome(entry, coord, bytes(), source).key, source.key);
  for (const patch of [{ sourceVersion: "" }, { sourceVersion: "changed" }, { target: { seq: 10, index: 3 } }, { target: undefined }]) {
    assert.throws(() => bindOutcome(entry, coord, { ...file, ...patch }, source));
  }
  for (const patch of [{ hostId: "other" }, { sessionId: "other" }, { name: "copy.md" }, { index: 1 }]) {
    assert.throws(() => bindOutcome(entry, { ...coord, ...patch }, file));
  }
  assert.throws(() => bindOutcome({ ...entry, task: { ...entry.task, runId: "another" } }, coord, file, source));
});

test("保存、分享和问答复核原声明，只发 file/stat，失权、版本变化、离开会话均拒绝", async () => {
  const expected = { ...coord, version: "immutable-a" };
  let allowed = true, stat = { inWorkspace: true, version: expected.version, name: coord.name }, calls = 0;
  const host = {
    getState: () => ({ active: { hostId: coord.hostId }, sessionId: coord.sessionId, caps: ["file"] }),
    requireSessionRead: () => ({ context: { mode: "shared" }, rpc: { request(method, args) {
      calls++;
      assert.equal(method, "file/stat");
      assert.deepEqual(args, { sessionId: coord.sessionId, target: { seq: coord.seq, index: coord.index } });
      return Promise.resolve(stat);
    } } }),
    selection: () => ({ request: {}, check: () => { if (!allowed) throw new Error("lost"); }, settle: result => result }),
  };
  await verifyDeliverableVersion(host, expected);
  await assert.rejects(verifyDeliverableVersion(host, { ...expected, hostId: "win" }));
  assert.equal(calls, 1);
  for (const change of [{ version: "other" }, { name: "copy.md" }, { inWorkspace: false }, { absent: true }]) {
    stat = { name: coord.name, version: expected.version, inWorkspace: true, ...change };
    await assert.rejects(verifyDeliverableVersion(host, expected));
  }
  const late = verifyDeliverableVersion(host, expected);
  allowed = false;
  await assert.rejects(late, /lost/);
});

function fixture() {
  const task = receipt(), entry = outcomeEntries([task])[2], file = bytes();
  const source = bindOutcome(entry, coord, file);
  const state = { active: { context: { negotiatedCaps: [BOT_CAP_ATTACHMENTS], limits: { maxAttachmentBytes: 2048 } },
    activeThreadId: task.source.threadId, dshAccess: { hosts: new Set([coord.hostId]) }, attachmentMimeTypes: ["text/markdown"], connectionSerial: 42 } };
  const sent = [], uploaded = [], tasks = { a: task };
  const store = {
    getSnapshot: () => state, privateDispatch: { getSnapshot: () => ({ tasks }),
      resolveFileTarget: async (_dispatch, _attempt, _ref, current) => ({ res: coord, current }) }, privateDraftScope: () => "private-scope",
    knowledge: { getSnapshot: () => ({}) },
    uploadAttachment: async input => {
      uploaded.push(input);
      return { attachmentId: "att_x", mimeType: input.mimeType, bytes: input.bytes.length,
        sha256: createHash("sha256").update(input.bytes).digest("hex") };
    },
    sendMessage: async (body, options) => { sent.push({ ...decodeQuotes(body), options }); return { ok: true }; },
  };
  const ask = (selection, verify = async () => {}) => askOutcome(store, [{ entry, source, file, current: () => true }],
    "解释这里", selection, verify, new AbortController().signal);
  return { store, state, tasks, entry, source, file, sent, uploaded, ask };
}

test("选段只发送选中内容，版本不匹配绝不降级成发送全文件", async () => {
  const { source, ask, uploaded, sent, state } = fixture();
  const selection = selectOutcome(source, "通过");
  await ask(selection);
  assert.equal(uploaded.length, 0);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].options.expectedScope, "private-scope");
  assert.equal(sent[0].options.expectedConnectionSerial, 42);
  assert.match(sent[0].text, /选段.*正文.*仅供定位.*\n解释这里$/);
  assert.ok(!sent[0].text.includes(selection.text));
  assert.match(sent[0].quotes[0].text, /report.md · 电脑 A · 版本 .* · 原任务 a · 选段\n通过$/);
  assert.ok(!JSON.stringify(sent).includes("不属于选段的内容"));
  await assert.rejects(ask({ ...selection, key: "stale" }));
  assert.equal(uploaded.length, 0);
  state.active.dshAccess.hosts.clear();
  assert.equal(sent[0].options.outcomeCurrent(), false);
  await assert.rejects(ask(selection));
  assert.equal(sent.length, 1);
});

test("整文件按现有 Bot 附件授权发送，重连、撤权、换版或上传回执不匹配时停止", async () => {
  const one = fixture();
  await one.ask();
  assert.deepEqual(one.uploaded[0].bytes, one.file.bytes);
  assert.equal(one.sent[0].options.attachments[0].attachmentId, "att_x");
  for (const reason of ["revoked", "changed", "scope", "digest", "unsupported"]) {
    const { store, tasks, entry, state, ask, sent } = fixture();
    if (reason === "digest") store.uploadAttachment = async () => ({ sha256: "wrong" });
    if (reason === "unsupported") state.active.attachmentMimeTypes = [];
    await assert.rejects(ask(undefined, async () => {
      if (reason === "revoked") state.active.dshAccess.hosts.clear();
      if (reason === "changed") tasks.a = { ...tasks.a, revision: 2 };
      if (reason === "scope") state.active.context = { ...state.active.context };
    }));
    assert.equal(sent.length, 0);
    if (reason === "changed") assert.equal(currentOutcome(store.privateDispatch, entry), false);
  }
});

test("CSV 选行按原序保留引号和换行，变更行按原文读取，超限或损坏文件退回原预览器", () => {
  const rows = (name, raw) => outcomeRows({ name, bytes: new TextEncoder().encode(raw) });
  const data = rows("a.csv", 'name,note\r\n"alias,1","one\ntwo"\r\nnext,ok');
  assert.equal(data.table, true);
  assert.deepEqual(data.rows[1].cells, ["alias,1", "one\ntwo"]);
  assert.equal(data.rows.filter(row => row.label.includes("ok"))[0].index, 2);
  assert.equal(rows("a.diff", "- previous\n+ changed").rows[1].label, "+ changed");
  assert.equal(rows("a.csv", '"unterminated'), undefined);
  assert.equal(rows("a.csv", "x".repeat(512 * 1024 + 1)), undefined);
  assert.equal(rows("a.html", "<h1>abc</h1>"), undefined);
});

test("继续修改仅以显式选中的原版本和新回合回执关联历史，撤权或版本变化时阻止提交", async t => {
  const { store, state, entry, source, tasks } = fixture();
  const subscribe = () => () => {};
  let sent = 0, verified = false;
  Object.assign(state.active, { connectionState: "connected", messages: [], modelCatalog: ["text"], imageModels: [] });
  Object.assign(store, { subscribe, privateDraftOwner: () => "owner", spaces: { subscribe, sendTarget: () => undefined,
    getSnapshot: () => ({ threadRoutes: {}, items: [] }) }, sendMessage: async (_text, options) => {
    assert.equal(options.outcomeCurrent(), true);
    sent++; return { ok: true, turnId: "turn-b", status: "started" };
  } });
  const drafts = new PrivateDrafts(store, { release() {} });
  t.after(drafts.mount());
  const previous = outcomeRevision(store.privateDispatch, entry, source, async value => {
    assert.equal(value, source);
    if (!verified) throw new Error("file/conflict");
  });
  const next = { ...entry.task, attemptId: "next", source: { ...entry.task.source, turnId: "turn-b" } };
  const scope = store.privateDraftScope();
  drafts.quote(scope, { kind: "assistant", text: "选中的版本", messageId: "outcome:test", outcome: previous });
  drafts.edit(scope, "继续修改");
  assert.match(await drafts.send(scope), /核对文件版本/);
  assert.equal(drafts.current().text, "继续修改");
  assert.equal(sent, 0);
  assert.deepEqual(outcomeHistory(store.privateDispatch, next), []);
  verified = true;
  await drafts.send(scope);
  assert.equal(sent, 1);
  assert.equal(canReviseOutcome(store.privateDispatch, entry), false);
  assert.equal(outcomeHistory(store.privateDispatch, next)[0].source.key, source.key);
  assert.deepEqual(outcomeHistory(store.privateDispatch, { ...next, source: { ...next.source, threadId: "other" } }), []);
  tasks.a = { ...tasks.a, canOpenWorkbench: false };
  assert.deepEqual(outcomeHistory(store.privateDispatch, next), []);
});

test("重连只恢复授权主体的版本摘要，同名替换、撤权、清除话题和损坏索引均不可恢复内容", async () => {
  const data = new Map(), storage = { get: async key => data.get(key) ?? null, set: async (key, value) => data.set(key, value),
    delete: async key => data.delete(key) };
  const owner = { scope: "a".repeat(64), login: "b".repeat(64), grant: 1, registrationId: "phone", registrationEpoch: 3,
    nodeId: "node", botId: "bot" };
  const start = fixture(), requests = new PrivateRequests(storage), first = start.store.privateDispatch;
  first.outcomeJournal = () => ({ requests, owner });
  const link = outcomeRevision(first, start.entry, start.source, async () => {});
  link.link("accepted-turn");
  const thread = start.entry.task.source.threadId;
  assert.equal((await requests.readOutcomes(owner.scope, thread)).length, 1);
  const raw = data.get(OUTCOME_HISTORY_KEY);
  for (const sensitive of ["report.md", "ref-2", "accepted-turn", "session-1", "immutable-a", "run-a", "dispatch-a", "不属于选段"]) {
    assert.ok(!raw.includes(sensitive));
  }
  async function restore(change = {}, subject = owner) {
    const a = { ...receipt(), ...change };
    const b = { ...receipt(), attemptId: "b", source: { ...a.source, turnId: "accepted-turn" } };
    const controller = { getSnapshot: () => ({ tasks: { a, b } }), outcomeJournal: () => ({ owner: subject, requests: new PrivateRequests(storage) }) };
    await restoreOutcomeHistory(controller, b);
    return outcomeHistory(controller, b);
  }
  const [previous] = await restore();
  assert.equal(bindOutcome(previous.entry, coord, bytes(), previous.source).key, start.source.key);
  assert.throws(() => bindOutcome(previous.entry, coord, { ...bytes(), sourceVersion: "new-version" }, previous.source));
  assert.deepEqual(await restore({ runId: "replacement" }), []);
  assert.deepEqual(await restore({ canOpenWorkbench: false }), []);
  assert.deepEqual(await restore({}, { ...owner, scope: "c".repeat(64) }), []);
  await requests.clearActions(owner.scope, thread);
  assert.deepEqual(await restore(), []);
  for (const cleanup of [() => requests.retire(row => row.registrationId === "phone"), () => requests.clear()]) {
    data.set(OUTCOME_HISTORY_KEY, raw);
    await cleanup();
    assert.deepEqual(await restore(), []);
  }
  for (const corrupt of ["{", raw.replace(start.source.key, "bad"), JSON.stringify([{ ...JSON.parse(raw)[0], file: "leak" }])]) {
    data.set(OUTCOME_HISTORY_KEY, corrupt);
    assert.deepEqual(await restore(), []);
    assert.equal(data.has(OUTCOME_HISTORY_KEY), false);
  }
});

test("SAF 选择目录回环在前台按原账号、任务、会话与版本重读后才写入，取消、失权、换版均不写", async () => {
  for (const scenario of ["success", "cancel", "background", "changed-account", "changed-connection", "changed-host", "changed-task",
    "revoked", "coordinate", "version", "late-loss", "write-failure"]) {
    const { entry, source, store, state, tasks } = fixture();
    let foreground = true, checks = 0, writes = 0, reads = 0;
    const host = { active: { hostId: source.hostId, bindingId: "phone", registrationId: "reg", connectionGeneration: 7 },
      sessionId: source.sessionId, fileBytes: null, accessLost: false };
    const business = { getSnapshot: () => host, closeFile: () => { host.fileBytes = null; },
      verifyFileVersion: async pin => {
        assert.ok(foreground);
        assert.equal(pin, source);
        if (++checks === 2 && scenario === "late-loss") host.accessLost = true;
      },
      readFile: async (target, mode, options) => {
        assert.ok(foreground);
        assert.equal(mode, "download");
        assert.ok(options.current());
        options.checkSource(bytes());
        reads++;
        assert.deepEqual(target, bytes().target);
        host.fileBytes = bytes();
        if (scenario === "version") host.fileBytes.sourceVersion = "replaced";
      } };
    store.isCurrentDshConnection = context => state.active.context === context;
    store.privateDispatch.resolveFileTarget = async (dispatchId, attemptId, ref, current) => {
      assert.deepEqual([dispatchId, attemptId, ref], [entry.task.dispatchId, entry.task.attemptId, entry.ref]);
      assert.ok(foreground);
      if (scenario === "revoked") throw new Error("permission/denied");
      return { current, res: scenario === "coordinate" ? { ...coord, index: 0 } : coord };
    };
    const job = saveOutcome(store, business, entry, source, () => foreground, async () => {
      foreground = false;
      state.active.dshAccess = null;
      await Promise.resolve();
      assert.equal(checks + reads + writes, 0);
      foreground = scenario !== "background";
      if (scenario === "cancel") return null;
      if (scenario === "changed-account") store.privateDraftScope = () => "other";
      if (scenario === "changed-connection") state.active.connectionSerial++;
      if (scenario === "changed-host") host.active = { ...host.active, connectionGeneration: 8 };
      tasks.a = { ...tasks.a, ...(scenario === "changed-task" ? { runId: "other" } : {}) };
      return file => {
        if (scenario === "write-failure") throw new Error("write failure");
        assert.ok(foreground);
        assert.deepEqual(file.bytes, bytes().bytes);
        writes++;
      };
    });
    if (scenario === "success") assert.equal(await job, true);
    else if (scenario === "cancel") assert.equal(await job, false);
    else await assert.rejects(job);
    assert.equal(writes, scenario === "success" ? 1 : 0, scenario);
    assert.equal(host.fileBytes, null);
  }
});

test("下载型文件先校验授权和版本，预览失败不会下载或在后台继续读取，显式保存保留原坐标", async () => {
  const state = { sessionId: "session-1", caps: ["file"], fileBytes: null };
  const target = { seq: 2, index: 1 };
  const stat = { name: "archive.zip", version: "pinned", bytes: 3, kind: "binary", inWorkspace: true };
  let reads = 0, available = true, controller;
  const active = { context: { mode: "shared" }, rpc: { request: async (method, args) => {
    if (method === "file/stat") return stat;
    assert.equal(method, "file/read");
    assert.equal(args.expectedVersion, "pinned");
    reads++;
    return { ...stat, offset: 0, length: 3, eof: true, data: "YWJj" };
  } } };
  const host = { options: {}, getActive: () => active, requireSessionRead: () => active, getState: () => state,
    getCurrentFile: () => controller, setCurrentFile: next => { controller = next; }, closeFile() { state.fileBytes = null; },
    selection: () => ({ request: { isCurrent: () => true }, check() {} }), publish(next) { Object.assign(state, next); } };
  const options = { current: () => available, checkSource: value => {
    assert.deepEqual(value, { name: "archive.zip", sourceVersion: "pinned", target });
  } };
  await assert.rejects(readDeliverableFile(host, target, "preview", options), { code: "file/preview-unsupported" });
  await assert.rejects(readDeliverableFile(host, target, "download", { ...options, checkSource: () => { throw new Error("changed"); } }), /changed/);
  available = false;
  await assert.rejects(readDeliverableFile(host, target, "download", options));
  assert.equal(reads, 0);
  available = true;
  await readDeliverableFile(host, target, "download", options);
  assert.equal(reads, 1);
  assert.equal(state.fileBytes.sourceVersion, "pinned");
  assert.deepEqual(state.fileBytes.target, target);
  assert.equal(Buffer.from(state.fileBytes.bytes).toString(), "abc");
});
