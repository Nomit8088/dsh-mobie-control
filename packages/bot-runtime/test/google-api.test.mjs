import assert from "node:assert/strict";
import { test } from "node:test";
import { GoogleApi, GoogleApiError } from "../lib/google-api.js";

const config = {
  clientId: "cetus-example.apps.googleusercontent.com",
  clientSecret: "example-secret",
  redirectUri: "https://node.cetus.example/oauth/google/callback",
};
const gmail = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
const calendar = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const drive = "https://www.googleapis.com/drive/v3/files";
const gmailModifyScope = "https://www.googleapis.com/auth/gmail.modify";
const gmailSendScope = "https://www.googleapis.com/auth/gmail.send";
const calendarScope = "https://www.googleapis.com/auth/calendar.events";
const driveScope = "https://www.googleapis.com/auth/drive";
const gmailReadonlyScope = "https://www.googleapis.com/auth/gmail.readonly";
const calendarReadonlyScope = "https://www.googleapis.com/auth/calendar.events.owned.readonly";

function fakeApi(handler) {
  const calls = [];
  const api = new GoogleApi(config, async (input, options) => {
    const url = new URL(input);
    const endpoint = `${url.origin}${url.pathname}`;
    calls.push({ endpoint, url, options });
    assert.equal(options.redirect, "error");
    assert.ok(options.signal instanceof AbortSignal);
    return handler({ endpoint, url, options });
  });
  return { api, calls };
}

function errorCode(code) {
  return error => {
    assert.ok(error instanceof GoogleApiError);
    assert.equal(error.code, code);
    assert.equal(error.cause, undefined);
    assert.doesNotMatch(String(error), /example-secret|private-upstream|ya29\.private/);
    return true;
  };
}

function checkRead({ options }) {
  assert.equal(options.method, "GET");
  assert.equal(new Headers(options.headers).get("authorization"), "Bearer ya29.private");
  assert.equal(options.body, undefined);
}

test("authorization requests offline PKCE consent for just the selected minimal scopes", () => {
  const { api, calls } = fakeApi(() => assert.fail("unexpected network request"));
  const auth = new URL(api.authorizationUrl("opaque-state", "pkce-challenge", [calendarReadonlyScope], "person@example.com"));
  assert.equal(`${auth.origin}${auth.pathname}`, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.deepEqual(Object.fromEntries(auth.searchParams), {
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: `openid email ${calendarReadonlyScope}`,
    state: "opaque-state",
    code_challenge: "pkce-challenge",
    code_challenge_method: "S256",
    access_type: "offline",
    prompt: "consent",
    login_hint: "person@example.com",
  });
  assert.equal(JSON.stringify(api), "{}");
  assert.throws(() => api.authorizationUrl("state", "challenge", ["https://evil.example/scope"]), errorCode("invalid-input"));
  assert.throws(() => api.authorizationUrl("state", "challenge", []), errorCode("invalid-input"));
  assert.equal(calls.length, 0);
});

test("exchange and refresh use form posts and report only explicitly returned read-only scopes", async () => {
  const { api } = fakeApi(({ endpoint, url, options }) => {
    assert.equal(endpoint, "https://oauth2.googleapis.com/token");
    assert.equal(url.search, "");
    assert.equal(options.method, "POST");
    const form = Object.fromEntries(options.body);
    assert.equal(form.client_id, config.clientId);
    assert.equal(form.client_secret, config.clientSecret);
    assert.equal(new Headers(options.headers).get("content-type"), "application/x-www-form-urlencoded");
    if (form.grant_type === "authorization_code") {
      assert.equal(form.code, "code+value");
      assert.equal(form.code_verifier, "specific-verifier");
      assert.equal(form.redirect_uri, config.redirectUri);
      return Response.json({
        access_token: "ya29.access", refresh_token: "1//refresh", expires_in: 3600, token_type: "Bearer",
        scope: `${calendarReadonlyScope} openid ${gmailReadonlyScope}`,
      });
    }
    assert.equal(form.grant_type, "refresh_token");
    assert.equal(form.refresh_token, "1//refresh");
    assert.equal(form.code, undefined);
    assert.equal(form.redirect_uri, undefined);
    return Response.json({ access_token: "ya29.new", expires_in: 3599, token_type: "Bearer" });
  });
  assert.deepEqual(await api.exchange("code+value", "specific-verifier"), {
    accessToken: "ya29.access",
    refreshToken: "1//refresh",
    expiresIn: 3600,
    scopes: [calendarReadonlyScope, "openid", gmailReadonlyScope],
    services: ["gmail", "calendar"],
  });
  assert.deepEqual(await api.refresh("1//refresh"), { accessToken: "ya29.new", expiresIn: 3599 });
  const emptyGrant = fakeApi(() => Response.json({ access_token: "ya29.access", expires_in: 3600, scope: "openid email" }));
  assert.deepEqual((await emptyGrant.api.exchange("code", "verifier")).services, []);
});

test("refresh invalid_grant, HTTP refusals, redirects and network failures have fixed errors", async () => {
  const tests = [
    [400, { error: "invalid_grant", error_description: "private-upstream" }, "unauthorized"],
    [400, { error: "invalid_client", error_description: "private-upstream" }, "upstream"],
    [401, { error: "private-upstream" }, "unauthorized"],
    [403, { error: "private-upstream" }, "forbidden"],
    [429, { error: "private-upstream" }, "rate-limited"],
    [503, { error: "private-upstream" }, "upstream"],
  ];
  for (const [status, body, expected] of tests) {
    const { api, calls } = fakeApi(() => Response.json(body, { status }));
    await assert.rejects(api.refresh("1//refresh"), errorCode(expected));
    assert.equal(calls.length, 1);
  }
  const redirect = fakeApi(() => Response.redirect("https://private-upstream.example", 307));
  await assert.rejects(redirect.api.identity("ya29.private"), errorCode("upstream"));
  assert.equal(redirect.calls.length, 1);
  const network = fakeApi(() => { throw new Error("private-upstream ya29.private"); });
  await assert.rejects(network.api.identity("ya29.private"), errorCode("upstream"));
  const malformed = fakeApi(() => Response.json({ access_token: "ya29.private", expires_in: -5 }));
  await assert.rejects(malformed.api.exchange("code", "verifier"), errorCode("invalid-response"));
});

test("identity requires a verified email and a Google subject from userinfo", async () => {
  const verified = fakeApi(call => {
    checkRead(call);
    assert.equal(call.endpoint, "https://openidconnect.googleapis.com/v1/userinfo");
    assert.equal(call.url.search, "");
    return Response.json({ sub: "abc-123", email: "person@example.com", email_verified: true, name: "Ignored" });
  });
  assert.deepEqual(await verified.api.identity("ya29.private"), { subject: "abc-123", email: "person@example.com" });
  for (const [payload, code] of [
    [{ sub: "abc-123", email: "person@example.com", email_verified: false }, "forbidden"],
    [{ sub: "abc-123", email: "person@example.com", email_verified: "true" }, "invalid-response"],
    [{ sub: "abc-123", email: "person example.com", email_verified: true }, "invalid-response"],
    [{ email: "person@example.com", email_verified: true }, "invalid-response"],
  ]) {
    const { api } = fakeApi(() => Response.json(payload));
    await assert.rejects(api.identity("ya29.private"), errorCode(code));
  }
});

test("service and ID validation refuse off-endpoint paths without issuing a request", async () => {
  const { api, calls } = fakeApi(() => assert.fail("unexpected network request"));
  for (const id of ["..", ".", "a/b", "%2e%2e", "x?alt=media", "https://example.com", ""] ) {
    await assert.rejects(api.read("ya29.private", "drive", id), errorCode("invalid-input"));
  }
  await assert.rejects(api.read("ya29.private", "contacts", "id"), errorCode("invalid-input"));
  await assert.rejects(api.search("ya29.private", "contacts", "test"), errorCode("invalid-input"));
  await assert.rejects(api.search("ya29.private", "gmail", "a\u0000b"), errorCode("invalid-input"));
  await assert.rejects(api.identity("ya29.private\r\nHost: example.com"), errorCode("invalid-input"));
  assert.equal(calls.length, 0);
});

test("Gmail search preserves query syntax and maps bounded metadata to readable IDs", async () => {
  const { api, calls } = fakeApi(call => {
    const { endpoint, url } = call;
    checkRead(call);
    if (endpoint === gmail) {
      assert.equal(url.searchParams.get("q"), "from:person@example.com subject:(team & ops)");
      assert.equal(url.searchParams.get("maxResults"), "10");
      return Response.json({ messages: [{ id: "msg_1" }, { id: "msg_1" }, { id: "gone" }, { id: "../escaped" }] });
    }
    assert.equal(url.searchParams.get("format"), "metadata");
    assert.deepEqual(url.searchParams.getAll("metadataHeaders"), ["Subject", "From"]);
    if (endpoint === `${gmail}/gone`) return new Response(null, { status: 404 });
    assert.equal(endpoint, `${gmail}/msg_1`);
    return Response.json({ id: "msg_1", snippet: "Here is the update.", payload: { headers: [{ name: "sUBJect", value: "Team update" }] } });
  });
  assert.deepEqual(await api.search("ya29.private", "gmail", "from:person@example.com subject:(team & ops)"), [
    { id: "msg_1", title: "Team update", url: "https://mail.google.com/mail/u/0/#all/msg_1", excerpt: "Here is the update." },
  ]);
  assert.equal(calls.length, 3);
});

test("Gmail read extracts text/plain without downloading attachments or returning HTML", async () => {
  const encode = text => Buffer.from(text).toString("base64url");
  const { api, calls } = fakeApi(call => {
    checkRead(call);
    assert.equal(call.endpoint, `${gmail}/msg_1`);
    assert.equal(call.url.searchParams.get("format"), "full");
    return Response.json({
      id: "msg_1", snippet: "Fallback", payload: {
        mimeType: "multipart/mixed",
        headers: [{ name: "Subject", value: "Read me" }],
        parts: [
          { mimeType: "text/plain", filename: "private.txt", body: { data: encode("attachment") } },
          { mimeType: "text/html", body: { data: encode("<script>private</script>") } },
          { mimeType: "text/plain", body: { data: encode("Guten Tag\n你好") } },
        ],
      },
    });
  });
  const result = await api.read("ya29.private", "gmail", "msg_1");
  assert.equal(result.title, "Read me");
  assert.equal(result.excerpt, "Guten Tag 你好");
  assert.equal(calls.length, 1);
});

test("Gmail read falls back to metadata when the full message exceeds the response budget", async () => {
  const { api, calls } = fakeApi(({ url }) => url.searchParams.get("format") === "full"
    ? Response.json({ id: "msg_1", payload: { body: "X".repeat(300 * 1024) } })
    : Response.json({ id: "msg_1", snippet: "Bounded summary" }));
  assert.equal((await api.read("ya29.private", "gmail", "msg_1")).excerpt, "Bounded summary");
  assert.equal(calls.length, 2);
});

test("Calendar uses the primary calendar for full-text search, upcoming listings, and event read", async () => {
  const event = {
    id: "abc_20260101T120000Z",
    summary: "Team review",
    description: "Bring your notes.",
    start: { date: "2026-01-01" },
    htmlLink: "https://www.google.com/calendar/event?eid=abc_123&continue=https://outside.example",
  };
  const { api, calls } = fakeApi(call => {
    checkRead(call);
    if (call.endpoint === `${calendar}/${event.id}`) return Response.json(event);
    assert.equal(call.endpoint, calendar);
    const { searchParams } = call.url;
    assert.equal(searchParams.get("singleEvents"), "true");
    assert.equal(searchParams.get("showDeleted"), "false");
    return Response.json({ items: [event, { id: "deleted", status: "cancelled" }, { id: "fake", htmlLink: "https://bad.example/event?eid=abc" }] });
  });
  const results = await api.search("ya29.private", "calendar", "team review");
  assert.equal(calls[0].url.searchParams.get("q"), "team review");
  assert.deepEqual(results, [
    { id: event.id, title: "Team review", url: "https://www.google.com/calendar/event?eid=abc_123", excerpt: "2026-01-01 — Bring your notes." },
    { id: "fake", title: "Calendar event", excerpt: "" },
  ]);
  await api.search("ya29.private", "calendar", " ");
  assert.ok(Number.isFinite(Date.parse(calls[1].url.searchParams.get("timeMin"))));
  assert.equal(calls[1].url.searchParams.get("orderBy"), "startTime");
  assert.equal(calls[1].url.searchParams.has("q"), false);
  assert.equal((await api.read("ya29.private", "calendar", results[0].id)).title, "Team review");
});

test("Drive escapes query literals and reads only bounded text or a text export", async () => {
  const files = [
    { id: "plain_id", name: "Plain", mimeType: "text/plain", webViewLink: "https://bad.example/file" },
    { id: "docs_id", name: "Doc", mimeType: "application/vnd.google-apps.document" },
    { id: "sheets_id", name: "Sheet", mimeType: "application/vnd.google-apps.spreadsheet" },
    { id: "binary_id", name: "Binary", mimeType: "application/octet-stream", description: "Metadata only" },
  ];
  let mediaCancelled = false;
  const { api, calls } = fakeApi(call => {
    checkRead(call);
    const { endpoint, url, options } = call;
    if (endpoint === drive) return Response.json({ files });
    if (endpoint === `${drive}/docs_id/export`) {
      assert.equal(url.searchParams.get("mimeType"), "text/plain");
      return new Response("Document content", { headers: { "content-type": "text/plain; charset=UTF-8" } });
    }
    if (endpoint === `${drive}/sheets_id/export`) {
      assert.equal(url.searchParams.get("mimeType"), "text/csv");
      return new Response("Col1,Col2", { headers: { "content-type": "text/csv" } });
    }
    if (url.searchParams.get("alt") === "media") {
      assert.equal(endpoint, `${drive}/plain_id`);
      assert.equal(new Headers(options.headers).get("range"), "bytes=0-16383");
      const stream = new ReadableStream({
        start(controller) { controller.enqueue(new TextEncoder().encode("x".repeat(20_000))); },
        cancel() { mediaCancelled = true; },
      });
      return new Response(stream, { headers: { "content-type": "text/plain" } });
    }
    const file = files.find(item => `${drive}/${item.id}` === endpoint);
    return file ? Response.json(file) : new Response(null, { status: 404 });
  });
  const items = await api.search("ya29.private", "drive", "name's \\ backup");
  assert.equal(calls[0].url.searchParams.get("q"), "trashed = false and (name contains 'name\\'s \\\\ backup' or fullText contains 'name\\'s \\\\ backup')");
  assert.equal(items[0].url, "https://drive.google.com/open?id=plain_id");
  assert.equal((await api.read("ya29.private", "drive", items[0].id)).excerpt, "x".repeat(1000));
  assert.equal(mediaCancelled, true);
  assert.equal((await api.read("ya29.private", "drive", items[1].id)).excerpt, "Document content");
  assert.equal((await api.read("ya29.private", "drive", items[2].id)).excerpt, "Col1,Col2");
  assert.equal((await api.read("ya29.private", "drive", items[3].id)).excerpt, "Metadata only");
  assert.equal(calls.filter(call => call.endpoint === `${drive}/binary_id`).length, 1);
  assert.equal(await api.read("ya29.private", "drive", "missing"), null);
});

test("the adapter rejects oversized OAuth and malformed JSON bodies", async () => {
  let cancelled = false;
  const oversized = fakeApi(() => {
    const stream = new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(20_000)); },
      cancel() { cancelled = true; },
    });
    return new Response(stream);
  });
  await assert.rejects(oversized.api.identity("ya29.private"), errorCode("response-too-large"));
  assert.equal(cancelled, true);
  const malformed = fakeApi(() => new Response('{"private-upstream"'));
  await assert.rejects(malformed.api.identity("ya29.private"), errorCode("invalid-response"));
});

test("caller cancellation and the operation deadline abort the upstream request with redacted errors", async t => {
  const { api, calls } = fakeApi(() => new Promise(() => {}));
  const parent = new AbortController();
  const pending = api.identity("ya29.private", parent.signal);
  parent.abort(new Error("private-upstream"));
  await assert.rejects(pending, errorCode("cancelled"));
  assert.equal(calls[0].options.signal.aborted, true);
  await assert.rejects(api.identity("ya29.private", parent.signal), errorCode("cancelled"));
  assert.equal(calls.length, 1);

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const timed = api.identity("ya29.private");
  t.mock.timers.tick(10_000);
  await assert.rejects(timed, errorCode("timeout"));
  assert.equal(calls[1].options.signal.aborted, true);
});

test("Google write APIs support Gmail send/draft, Calendar create/update/delete, and Drive create/update", async () => {
  const requests = [];
  const { api } = fakeApi(({ url, options }) => {
    const parsed = url;
    requests.push({ method: options.method ?? "GET", url: url.href, body: options.body });
    if (parsed.pathname === "/gmail/v1/users/me/messages/send") {
      return Response.json({ id: "msg_sent_1" });
    }
    if (parsed.pathname === "/gmail/v1/users/me/drafts") {
      return Response.json({ id: "draft_1", message: { id: "msg_draft_1" } });
    }
    if (parsed.pathname === "/calendar/v3/calendars/primary/events" && options.method === "POST") {
      return Response.json({ id: "evt_1", summary: "Kickoff", start: { dateTime: "2026-06-01T10:00:00Z" }, htmlLink: "https://calendar.google.com/calendar/event?eid=ZWlkMQ" });
    }
    if (parsed.pathname === "/calendar/v3/calendars/primary/events/evt_1" && options.method === "PATCH") {
      return Response.json({ id: "evt_1", summary: "Kickoff Updated", start: { dateTime: "2026-06-01T11:00:00Z" } });
    }
    if (parsed.pathname === "/calendar/v3/calendars/primary/events/evt_1" && options.method === "DELETE") {
      return new Response(null, { status: 204 });
    }
    if (parsed.pathname === "/upload/drive/v3/files" && options.method === "POST") {
      return Response.json({ id: "drv_1", name: "notes.md", mimeType: "text/markdown" });
    }
    if (parsed.pathname === "/upload/drive/v3/files/drv_1" && options.method === "PATCH") {
      return Response.json({ id: "drv_1", name: "notes.md", mimeType: "text/markdown" });
    }
    throw new Error(`unexpected ${options.method} ${url}`);
  });

  const sent = await api.sendMail("ya29.tok", { to: "alice@example.com", subject: "周报", body: "一切正常" });
  assert.equal(sent.id, "msg_sent_1");
  assert.equal(sent.url, "https://mail.google.com/mail/u/0/#all/msg_sent_1");

  const draft = await api.createDraft("ya29.tok", { to: "bob@example.com", subject: "Draft", body: "Hello" });
  assert.equal(draft.id, "draft_1");
  assert.equal(draft.url, "https://mail.google.com/mail/u/0/#all/msg_draft_1");

  const createdEvt = await api.createCalendarEvent("ya29.tok", {
    summary: "Kickoff",
    start: "2026-06-01T10:00:00Z",
    end: "2026-06-01T11:00:00Z",
    attendees: ["alice@example.com"],
  });
  assert.equal(createdEvt.id, "evt_1");
  assert.equal(createdEvt.title, "Kickoff");

  const updatedEvt = await api.updateCalendarEvent("ya29.tok", {
    id: "evt_1",
    summary: "Kickoff Updated",
    start: "2026-06-01T11:00:00Z",
  });
  assert.equal(updatedEvt.title, "Kickoff Updated");

  const deletedEvt = await api.deleteCalendarEvent("ya29.tok", "evt_1");
  assert.match(deletedEvt.excerpt, /evt_1/);

  const createdFile = await api.createDriveFile("ya29.tok", { name: "notes.md", content: "# Hello", mimeType: "text/markdown" });
  assert.equal(createdFile.id, "drv_1");
  assert.equal(createdFile.url, "https://drive.google.com/open?id=drv_1");

  const updatedFile = await api.updateDriveFile("ya29.tok", { id: "drv_1", content: "# Updated", mimeType: "text/markdown" });
  assert.equal(updatedFile.id, "drv_1");
  assert.equal(requests.length, 7);
});
