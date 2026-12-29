import assert from "node:assert/strict";
import test from "node:test";
import { createGoogleCalendarWriteTool, createGoogleDriveWriteTool } from "../lib/capabilities/google-writes.js";
import { liveRecord, PrivateApprovals } from "../lib/engine/private-approvals.js";
import { GoogleApi } from "../lib/google-api.js";
import { reconcileConnectorWrite } from "../lib/private-connectors.js";

const timeZone = "Asia/Shanghai";
const start = "2026-12-31T23:00:00+08:00";
const end = "2027-01-01T01:00:00+08:00";
const create = { action: "create_event", summary: "跨年会议", start, end, timeZone };
const update = { action: "update_event", eventId: "event_1" };
const token = "fixture-token";

function fixture() {
  const writes = [];
  const event = {
    id: update.eventId, etag: '"original"', summary: create.summary, location: "会议室", description: "原说明",
    start: { dateTime: start, timeZone }, end: { dateTime: end, timeZone },
  };
  const api = new GoogleApi({ clientId: "test", clientSecret: "test", redirectUri: "https://example.test/cb" }, async (url, init) => {
    if (init.method === "POST" && String(url).includes("/upload/drive/")) {
      const metadata = JSON.parse(init.body.split("\r\n")[3]);
      writes.push(metadata);
      return Response.json({ ...metadata, id: "file_1" });
    }
    if (init.method === "POST" || init.method === "PATCH") {
      const body = JSON.parse(init.body);
      writes.push(body);
      if (init.method === "POST") for (const key of Object.keys(event)) delete event[key];
      Object.assign(event, body, { etag: '"changed"' });
    }
    return Response.json(event);
  });
  const signal = new AbortController().signal;
  const common = { signal, scope: {}, ledger: { appendAudit() {} }, now: Date.now };
  const inspectEvent = id => api.readCalendarEventMeta(token, id, signal);
  const adapter = {
    resolveSnapshot: () => ({}),
    async executeWrite(request, options) {
      options.beforeOutbound();
      const method = { create_file: "createDriveFile", update_event: "updateCalendarEvent", create_event: "createCalendarEvent" }[request.action];
      return [await api[method](token, request, signal)];
    },
  };
  const calendar = createGoogleCalendarWriteTool({ ...common, calendarWrite: {
    ...adapter, allowedActions: ["create_event", "update_event"], inspectEvent,
  } });
  const drive = createGoogleDriveWriteTool({ ...common, driveWrite: { ...adapter, allowedActions: ["create_file"] } });
  async function execute(args) {
    const tool = args.action === "create_file" ? drive : calendar;
    const prepared = await tool.prepareConnectorApproval(args, "call");
    await tool.execute(args, { agent: { toolCallId: "call" }, claimOutbound() {} });
    return prepared;
  }
  const reconcile = prepared => reconcileConnectorWrite({
    connectorAccess: { matchesSnapshot: () => true }, google: { inspectCalendarEvent: (_, id) => inspectEvent(id) },
  }, {}, prepared.connectorBinding, () => {}, signal);
  return { api, calendar, drive, event, writes, execute, reconcile };
}

test("CET-079 R3: reject an unapplied time zone before approval and in the Google API", async () => {
  const { api, calendar, writes, execute, reconcile } = fixture();
  const day = { ...create, start: "2026-12-31", end: "2027-01-01" };
  for (const args of [{ ...update, summary: "changed", timeZone }, day, { ...day, ...update }, { ...create, timeZone: "Unknown/Zone" }]) {
    await assert.rejects(calendar.prepareConnectorApproval(args), { code: "protocol/args-invalid" });
    const method = args.action === "create_event" ? "createCalendarEvent" : "updateCalendarEvent";
    await assert.rejects(api[method](token, { ...args, id: args.eventId }), { code: "invalid-input" });
  }
  assert.equal(writes.length, 0);
  const approved = await execute({ ...day, timeZone: undefined });
  assert.deepEqual(writes[0].start, { date: day.start });
  assert.deepEqual(writes[0].end, { date: day.end });
  assert.equal(await reconcile(approved), "succeeded");
});

test("CET-079 R3: verify every approved endpoint's time zone, including single-bound changes", async () => {
  for (const args of [create, { ...update, start, end, timeZone }, { ...update, start, timeZone }, { ...update, end, timeZone }]) {
    const { event, writes, execute, reconcile } = fixture();
    const approved = await execute(args);
    for (const bound of ["start", "end"]) {
      if (args[bound]) assert.deepEqual(writes[0][bound], { dateTime: args[bound], timeZone });
      else assert.equal(writes[0][bound], undefined);
      event[bound].timeZone = "Asia/Taipei";
      if (args[bound]) assert.equal(await reconcile(approved), "unknown", `${args.action} mismatched ${bound}`);
      event[bound].timeZone = timeZone;
    }
    assert.equal(await reconcile(approved), "succeeded");
    assert.equal(writes.length, 1);
  }
});

test("CET-079 R3: no attendees is an explicit constraint and incomplete lists are not proof", async () => {
  const { event, execute, reconcile } = fixture();
  const approved = await execute(create);
  assert.equal(approved.preview.参会人, "无");
  assert.equal(await reconcile(approved), "succeeded");
  event.attendees = [{ email: "extra@example.com" }];
  assert.equal(await reconcile(approved), "unknown");
  event.attendees = [{ displayName: "Unknown attendee" }];
  assert.equal(await reconcile(approved), "unknown");
  event.attendees = [];
  event.attendeesOmitted = true;
  assert.equal(await reconcile(approved), "unknown");
});

test("CET-079 R3: reconciliation compares original fields, not display-normalized or shortened values", async () => {
  const { event, execute, reconcile } = fixture();
  const approved = await execute({ ...create, summary: "two  spaces", description: "a".repeat(4000) });
  event.summary = "two spaces";
  assert.equal(await reconcile(approved), "unknown");
  event.summary = "two  spaces";
  assert.equal(await reconcile(approved), "succeeded");
  event.description += "!";
  assert.equal(await reconcile(approved), "unknown");
});

test("CET-079 R3: actual live approval details announce clearing location and description", async () => {
  const { calendar, writes } = fixture();
  const args = { ...update, location: "", description: "" };
  const approval = await calendar.prepareConnectorApproval(args, "call");
  const row = {
    toolName: calendar.id, status: "pending", turnId: "turn_1", toolCallId: "call", confirmId: "cfm_1",
    argsDigest: "a".repeat(64), summary: approval.summary, argsPreview: approval.preview, createdAt: 1, expiresAt: 10,
  };
  const source = { threadId: "thr_main", turnId: row.turnId, requestId: "req_1", sourceKind: "user", sourceMessageId: "user:turn_1", sourceRevision: 1 };
  const record = liveRecord(row, source);
  const approvals = new PrivateApprovals({ now: () => 2, ledger: {
    getConfirmation: () => row, privateRecords: { sweep() {}, material: () => record },
  } });
  const result = await approvals.details({ assertAccess() {} }, { threadId: source.threadId, confirmId: row.confirmId });
  assert.equal(result.complete, true);
  const details = result.details.map(d => `${d.label} ${d.value}`).join("\n");
  assert.match(details, /清空原地点/);
  assert.match(details, /清空原说明/);
  await calendar.execute(args, { agent: { toolCallId: "call" }, claimOutbound() {} });
  assert.equal(writes[0].location, "");
  assert.equal(writes[0].description, "");
});

test("CET-079 R3: Drive rejects unsupported types before approval and sends exactly the previewed type", async () => {
  const { drive, api, writes, execute } = fixture();
  const args = { action: "create_file", name: "demo", content: "hello", mimeType: "text/html" };
  await assert.rejects(drive.prepareConnectorApproval(args), { code: "protocol/args-invalid" });
  await assert.rejects(api.createDriveFile(token, args), { code: "invalid-input" });
  assert.equal(writes.length, 0);
  for (const mimeType of [undefined, "text/plain", "text/csv", "text/markdown", "application/vnd.google-apps.document"]) {
    const approved = await execute({ ...args, mimeType });
    assert.equal(approved.preview.类型, mimeType ?? "text/plain");
    assert.equal(writes.at(-1).mimeType, approved.preview.类型);
  }
});
