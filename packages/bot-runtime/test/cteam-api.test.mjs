import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { cteamOpenApiSchema, cteamToolInputSchema, executeCTeamAction, probeCTeamConnection } from "../lib/cteam-api.js";

const token = "test-cteam-credential";
const userId = "developer.one";
const uuid = "0123456789abcdef0123456789abcdef";
const anotherUuid = "00112233445566778899aabbccddeeff";
const code = "DOC-7";
const signal = new AbortController().signal;

// Synthetic paths and field names exercise the mapping. A deployment must supply its documented contract.
const contract = {
  probeQuery: "node-validation",
  search: {
    method: "POST",
    segments: ["fixtures", "work-items", "search"],
    userId: "query",
    query: { in: "body", name: "text" },
    limit: { in: "body", name: "take" },
    items: ["payload", "results"],
    success: { path: ["ok"], equals: true },
  },
  detail: {
    method: "GET",
    segments: ["fixtures", "work-items", "{key}"],
    userId: "query",
    uuid: { in: "path", name: "key" },
    item: ["payload"],
  },
  fields: { uuid: ["key"], code: ["reference"], title: ["content", "title"], status: ["stage"], description: ["content", "description"] },
};

const entry = (reference = code, key = uuid, content = {}) => ({ key, reference, content });
const search = (...results) => ({ ok: true, payload: { results } });
const detail = value => ({ payload: value });

function setup(responses = [], overrides = {}) {
  const calls = [];
  const options = {
    contract, token, userId, signal, ...overrides,
    request: async (input, receivedSignal) => {
      assert.equal(receivedSignal, signal);
      assert.deepEqual(input.headers, { "X-DEVOPS-ACCESS-TOKEN": token });
      const response = responses[calls.length];
      calls.push(input);
      if (response instanceof Error) throw response;
      return response;
    },
  };
  return { calls, options, execute: action => executeCTeamAction({ ...options, action }) };
}

test("CTeam requires a node-owned contract and blocks dynamic routes, methods and bindings", async () => {
  const action = { action: "search_work_items", query: "text" };
  const unavailable = setup([], { contract: undefined });
  await assert.rejects(unavailable.execute(action), { code: "unavailable" });
  await assert.rejects(probeCTeamConnection(unavailable.options), { code: "unavailable" });
  assert.equal(unavailable.calls.length, 0);
  assert.equal(cteamOpenApiSchema.safeParse(contract).success, true);
  const forbidden = [
    { ...contract, search: { ...contract.search, method: "PUT" } },
    { ...contract, search: { ...contract.search, method: "GET" } },
    { ...contract, search: { ...contract.search, segments: ["https://example.test"] } },
    { ...contract, search: { ...contract.search, segments: ["..", "admin"] } },
    { ...contract, search: { ...contract.search, segments: ["work-items%2Fsearch"] } },
    { ...contract, search: { ...contract.search, query: { in: "query", name: "userId" } } },
    { ...contract, search: { ...contract.search, query: contract.search.limit } },
    { ...contract, detail: { ...contract.detail, segments: ["fixtures", "{other}"] } },
    { ...contract, detail: { ...contract.detail, segments: ["fixtures", "{key}", "{key}"] } },
    { ...contract, detail: { ...contract.detail, uuid: { in: "query", name: "key" } } },
    { ...contract, fields: { ...contract.fields, title: ["__proto__"] } },
  ];
  for (const configured of forbidden) {
    const fake = setup([], { contract: configured });
    await assert.rejects(fake.execute(action), { code: "invalid-input" });
    assert.equal(fake.calls.length, 0);
  }
  assert.equal(z.toJSONSchema(cteamToolInputSchema).type, "object");
  assert.equal(cteamToolInputSchema.safeParse({ request: { ...action, path: "/elsewhere" } }).success, false);
  assert.equal(cteamToolInputSchema.safeParse({ request: { action: "update_work_item", uuid } }).success, false);
});

test("CTeam uses only declared read routes and projects bounded, redacted fields", async () => {
  const item = {
    ...entry(code, uuid, { title: `Work ${token}`, description: `Header X-DEVOPS-ACCESS-TOKEN: ${token}\npassword: other-secret` }),
    stage: "open", other: "private", provider_token: "something private",
  };
  const fake = setup([search(item, entry("DOC-8", anotherUuid))]);
  const result = await fake.execute({ action: "search_work_items", query: " working ", limit: 1 });
  assert.deepEqual(fake.calls[0], {
    method: "POST", segments: contract.search.segments, headers: { "X-DEVOPS-ACCESS-TOKEN": token },
    query: { userId }, body: { text: "working", take: 1 },
  });
  assert.equal(result.truncated, true);
  assert.equal(result.items.length, 1);
  assert.deepEqual(result.items[0], { uuid, code, title: "Work [REDACTED]", status: "open", excerpt: "Header X-DEVOPS-ACCESS-TOKEN: [REDACTED]\npassword: [REDACTED]" });
  assert.doesNotMatch(JSON.stringify(result), /private|credential|other-secret/);

  const large = setup([search(...Array.from({ length: 20 }, () => entry(code, uuid, { description: "测".repeat(1200) })))]);
  const bounded = await large.execute({ action: "search_work_items", query: "working", limit: 20 });
  assert.equal(bounded.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(bounded)) <= 24 * 1024);
});

test("CTeam detail enforces the exact 32-hex UUID and checks the response identity", async () => {
  const fake = setup([detail(entry(code, uuid.toUpperCase()))]);
  const result = await fake.execute({ action: "get_work_item_detail", uuid });
  assert.deepEqual(fake.calls[0], {
    method: "GET", segments: ["fixtures", "work-items", uuid], headers: { "X-DEVOPS-ACCESS-TOKEN": token }, query: { userId },
  });
  assert.equal(result.items[0].uuid, uuid.toUpperCase());
  const invalid = setup();
  for (const value of [`${uuid}\n`, ` ${uuid}`, "01234567-89ab-cdef-0123-456789abcdef", `g${uuid.slice(1)}`]) {
    await assert.rejects(invalid.execute({ action: "get_work_item_detail", uuid: value }), { code: "invalid-input" });
  }
  assert.equal(invalid.calls.length, 0);
  const wrongResponse = setup([detail(entry(code, anotherUuid))]);
  await assert.rejects(wrongResponse.execute({ action: "get_work_item_detail", uuid }), { code: "invalid-response" });
});

test("CTeam code lookup uses exact matching and rechecks code and UUID after detail fetch", async () => {
  const action = { action: "lookup_by_code", code };
  const fake = setup([search(entry("DOC-70", anotherUuid), entry()), detail(entry())]);
  const result = await fake.execute(action);
  assert.deepEqual(fake.calls[0].body, { text: code, take: 20 });
  assert.deepEqual(fake.calls[1].segments, ["fixtures", "work-items", uuid]);
  assert.equal(result.items[0].code, code);
  const miss = setup([search(entry("DOC-70", anotherUuid), entry("doc-7"))]);
  assert.deepEqual((await miss.execute(action)).items, []);
  assert.equal(miss.calls.length, 1);
  const fullPage = setup([search(...Array.from({ length: 20 }, (_, i) => entry(`DOC-${70 + i}`, anotherUuid)))]);
  assert.deepEqual(await fullPage.execute(action), { action: action.action, items: [], truncated: true });
  const ambiguous = setup([search(entry(), entry(code, anotherUuid))]);
  await assert.rejects(ambiguous.execute(action), { code: "invalid-response" });
  assert.equal(ambiguous.calls.length, 1);
  for (const mismatched of [entry("DOC-8"), entry(code, anotherUuid)]) {
    const fake = setup([search(entry()), detail(mismatched)]);
    await assert.rejects(fake.execute(action), { code: "invalid-response" });
  }
});

test("CTeam probes with a single bounded item and rejects malformed envelopes and rows", async () => {
  const healthy = setup([search(entry())]);
  await probeCTeamConnection(healthy.options);
  assert.deepEqual(healthy.calls[0].body, { text: contract.probeQuery, take: 1 });
  for (const fakeResponse of [
    { payload: { results: [] } },
    { ok: true, payload: { results: {} } },
    search(entry(), entry()),
    search(entry(code, "not-a-uuid")),
    search({ key: uuid }),
  ]) {
    const fake = setup([fakeResponse]);
    await assert.rejects(probeCTeamConnection(fake.options), { code: "invalid-response" });
  }
  const failed = setup([new Error(`untrusted upstream secret ${token}`)]);
  await assert.rejects(probeCTeamConnection(failed.options), error =>
    error.code === "upstream" && error.cause === undefined && !String(error).includes(token));
});

test("CTeam supports documented GET search and POST detail mappings with root JSON payloads", async () => {
  const alternate = {
    ...contract,
    search: { ...contract.search, method: "GET", userId: "query", query: { in: "query", name: "term" }, limit: { in: "query", name: "size" }, items: [], success: undefined },
    detail: { method: "POST", segments: ["fixtures", "work-items", "retrieve"], userId: "body", uuid: { in: "body", name: "key" }, item: [] },
  };
  const fake = setup([[entry()], entry()], { contract: alternate });
  await fake.execute({ action: "lookup_by_code", code });
  assert.deepEqual(fake.calls[0].query, { userId, term: code, size: 20 });
  assert.equal(fake.calls[0].body, undefined);
  assert.equal(fake.calls[0].method, "GET");
  assert.deepEqual(fake.calls[1].body, { userId, key: uuid });
  assert.equal(fake.calls[1].query, undefined);
  assert.equal(fake.calls[1].method, "POST");
});
