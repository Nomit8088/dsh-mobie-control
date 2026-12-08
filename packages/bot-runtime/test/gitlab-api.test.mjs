import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import {
  executeGitLabAction,
  gitlabReadToolInputSchema,
  gitlabWriteToolInputSchema,
  isGitLabWriteAction,
  probeGitLabConnection,
} from "../lib/gitlab-api.js";

const projectId = "division/group/cetus";
const instanceId = "0123456789abcdef0123456789abcdef";
const origin = "https://gitlab.example.test";
const token = "fixture%pat-value";
const api = ["api", "v4"];
const project = [...api, "projects", projectId];
const signal = new AbortController().signal;

async function run(action, response, { approved, origin: displayOrigin = origin } = {}) {
  const calls = [];
  const result = await executeGitLabAction({
    approved,
    token,
    action,
    origin: displayOrigin,
    signal,
    request: async (input, receivedSignal) => {
      assert.equal(receivedSignal, signal);
      calls.push(input);
      if (input.segments.at(-2) === "labels") return { id: 1, name: input.segments.at(-1) };
      return response;
    },
  });
  assert.equal(calls.length, 1 + (action.labels?.length ?? 0));
  for (const call of calls) assert.deepEqual(call.headers, { "PRIVATE-TOKEN": token });
  return { input: calls.at(-1), calls, result };
}

function rejectsBeforeDial(action, code, approved = true) {
  let called = false;
  const result = executeGitLabAction({
    action, approved, token, signal,
    request: async () => { called = true; },
  });
  return assert.rejects(result, { code }).then(() => assert.equal(called, false));
}

const reads = [
  [{ action: "search", scope: "projects", query: "cetus", page: 2, limit: 1 }, ["search"], { scope: "projects", search: "cetus", page: 2, per_page: 1 }, [{ id: 1 }]],
  [{ action: "search", scope: "issues", projectId, query: "work" }, ["projects", projectId, "search"], { scope: "issues", search: "work", page: 1, per_page: 10 }, [{ iid: 4 }]],
  [{ action: "list_projects", query: "cetus" }, ["projects"], { membership: true, search: "cetus", page: 1, per_page: 10 }, [{ id: 1 }]],
  [{ action: "get_project", projectId }, ["projects", projectId], undefined, { id: 1 }],
  [{ action: "get_file", projectId, path: "docs/中文.md" }, ["projects", projectId, "repository", "files", "docs/中文.md"], { ref: "HEAD" }, { file_path: "docs/中文.md", size: 2, encoding: "base64", content: "aGk=" }],
  [{ action: "list_tree", projectId, path: "src/one", ref: "feature/one" }, ["projects", projectId, "repository", "tree"], { path: "src/one", ref: "feature/one", page: 1, per_page: 10 }, [{ path: "src/one/index.ts" }]],
  [{ action: "list_branches", projectId, query: "feat" }, ["projects", projectId, "repository", "branches"], { search: "feat", page: 1, per_page: 10 }, [{ name: "feat/one" }]],
  [{ action: "get_branch", projectId, branch: "feat/one" }, ["projects", projectId, "repository", "branches", "feat/one"], undefined, { name: "feat/one" }],
  [{ action: "list_commits", projectId, ref: "feat/one", path: "src/one" }, ["projects", projectId, "repository", "commits"], { ref_name: "feat/one", path: "src/one", page: 1, per_page: 10 }, [{ id: "abc" }]],
  [{ action: "get_commit", projectId, ref: "abc" }, ["projects", projectId, "repository", "commits", "abc"], undefined, { id: "abc" }],
  [{ action: "list_issues", projectId, state: "opened", query: "search" }, ["projects", projectId, "issues"], { state: "opened", search: "search", page: 1, per_page: 10 }, [{ iid: 3 }]],
  [{ action: "get_issue", projectId, iid: 3 }, ["projects", projectId, "issues", "3"], undefined, { iid: 3 }],
  [{ action: "list_merge_requests", projectId, state: "merged" }, ["projects", projectId, "merge_requests"], { state: "merged", page: 1, per_page: 10 }, [{ iid: 4 }]],
  [{ action: "get_merge_request", projectId, iid: 4 }, ["projects", projectId, "merge_requests", "4"], undefined, { iid: 4 }],
  [{ action: "list_pipelines", projectId, ref: "feat/one" }, ["projects", projectId, "pipelines"], { ref: "feat/one", page: 1, per_page: 10 }, [{ id: 5 }]],
  [{ action: "get_pipeline", projectId, pipelineId: 5 }, ["projects", projectId, "pipelines", "5"], undefined, { id: 5 }],
  [{ action: "list_jobs", projectId }, ["projects", projectId, "jobs"], { page: 1, per_page: 10 }, [{ id: 6 }]],
  [{ action: "list_jobs", projectId, pipelineId: 5 }, ["projects", projectId, "pipelines", "5", "jobs"], { page: 1, per_page: 10 }, [{ id: 6 }]],
  [{ action: "get_job", projectId, jobId: 6 }, ["projects", projectId, "jobs", "6"], undefined, { id: 6 }],
];

test("GitLab allowlists read routes and passes each logical segment unencoded to the transport", async () => {
  for (const [action, segments, query, response] of reads) {
    const { input, result } = await run({ ...action, instanceId }, response);
    assert.equal(isGitLabWriteAction(action), false, action.action);
    assert.deepEqual(input.segments, [...api, ...segments], action.action);
    assert.deepEqual(input.query, query, action.action);
    assert.equal(input.method, undefined, action.action);
    assert.equal(input.body, undefined, action.action);
    assert.equal(result.items.length, 1, action.action);
  }
});

const writes = [
  [{ action: "create_issue", projectId, title: "Example", description: "Description" }, ["issues"], "POST", { title: "Example", description: "Description" }, { iid: 3 }],
  [{ action: "comment_issue", projectId, iid: 3, body: "Text" }, ["issues", "3", "notes"], "POST", { body: "Text" }, { id: 7 }],
  [{ action: "update_issue", projectId, iid: 3, labels: ["bug", "review"], state: "opened" }, ["issues", "3"], "PUT", { labels: "bug,review", state_event: "reopen" }, { iid: 3 }],
  [{ action: "create_merge_request", projectId, title: "Example", sourceBranch: "feat/new", targetBranch: "main" }, ["merge_requests"], "POST", { title: "Example", source_branch: "feat/new", target_branch: "main" }, { iid: 4 }],
  [{ action: "comment_merge_request", projectId, iid: 4, body: "Text" }, ["merge_requests", "4", "notes"], "POST", { body: "Text" }, { id: 7 }],
  [{ action: "update_merge_request", projectId, iid: 4, labels: [], state: "closed" }, ["merge_requests", "4"], "PUT", { labels: "", state_event: "close" }, { iid: 4 }],
];

test("all six GitLab writes require approval and use documented fixed request fields", async () => {
  for (const [action, segments, method, body, response] of writes) {
    assert.equal(isGitLabWriteAction(action), true, action.action);
    await rejectsBeforeDial(action, "approval-required", false);
    const { input, calls, result } = await run({ ...action, instanceId }, response, { approved: true });
    assert.deepEqual(calls.slice(0, -1), (action.labels ?? []).map(label => ({
      segments: [...project, "labels", label], headers: { "PRIVATE-TOKEN": token },
    })));
    assert.deepEqual(input.segments, [...project, ...segments], action.action);
    assert.deepEqual(input.body, body, action.action);
    assert.equal(input.method, method, action.action);
    assert.equal(input.query, undefined, action.action);
    assert.equal(result.items.length, 1, action.action);
  }
});

test("GitLab skips approved mutations when a replacement label cannot be verified", async () => {
  for (const response of [{ id: 1, name: "different" }, { id: 1, name: "bug", archived: true }, { message: "not found" }]) {
    const calls = [];
    const action = { action: "update_issue", projectId, iid: 3, labels: ["bug"], state: "closed" };
    const result = executeGitLabAction({
      request: async input => { calls.push(input); return response; }, token, action, signal, approved: true,
    });
    await assert.rejects(result, { code: "invalid-response" });
    assert.deepEqual(calls.map(input => input.segments), [[...project, "labels", "bug"]]);
    assert.ok(calls.every(input => input.method === undefined));
  }
});

test("strict inputs reject route overrides, unsupported fields and GitLab slash quick actions", async () => {
  const invalid = [
    { action: "delete_issue", projectId, iid: 1 },
    { action: "get_project", projectId: "https://example.test/project" },
    { action: "get_project", projectId: "group%2Fproject" },
    { action: "search", scope: "projects", query: "foo", projectId },
    { action: "get_file", projectId, path: "src/../README" },
    { action: "get_branch", projectId, branch: ".." },
    { action: "list_jobs", projectId, limit: 100 },
    { action: "list_tree", projectId, recursive: true },
    { action: "get_project", projectId, instanceId: "anything" },
    { action: "get_project", projectId, method: "PUT" },
    { action: "update_issue", projectId, iid: 3, title: "overwrite" },
    { action: "update_issue", projectId, iid: 3 },
    { action: "update_issue", projectId, iid: 3, labels: ["bug,review"] },
    { action: "update_merge_request", projectId, iid: 3, state: "merged" },
    { action: "comment_merge_request", projectId, iid: 3, body: "text\n/mer\rge" },
    { action: "comment_issue", projectId, iid: 3, body: "/assign @dev" },
    { action: "create_issue", projectId, title: "Example", description: "text\n \t /close" },
  ];
  for (const action of invalid) await rejectsBeforeDial(action, "invalid-input");
  assert.equal(z.toJSONSchema(gitlabReadToolInputSchema).type, "object");
  assert.equal(z.toJSONSchema(gitlabWriteToolInputSchema).type, "object");
  assert.equal(gitlabReadToolInputSchema.safeParse({ request: writes[0][0] }).success, false);
  assert.equal(gitlabWriteToolInputSchema.safeParse({ request: reads[0][0] }).success, false);
});

test("GitLab projects bounded structured fields, redacts secrets and accepts clean same-origin display URLs", async () => {
  const data = [
    { id: 1, iid: 4, title: `item ${token}`, description: `key=${encodeURIComponent(token)}\npassword: secret\nglpat-private-example`, web_url: `${origin}/p/-/issues/4`, author: { private_token: "other-secret" } },
    { id: 2, iid: 5, title: "other item", web_url: `${origin}/p/-/issues/5?token=secret` },
    { id: 3, iid: 6, title: "third item", web_url: "https://elsewhere.example.test/p" },
  ];
  const { result } = await run({ action: "list_issues", projectId, limit: 2 }, data);
  assert.equal(result.truncated, true);
  assert.equal(result.nextPage, 2);
  assert.equal(result.items[0].url, `${origin}/p/-/issues/4`);
  assert.equal(result.items[1].url, undefined);
  assert.match(result.items[0].excerpt, /\[REDACTED\]/);
  assert.doesNotMatch(JSON.stringify(result), /fixture|secret|glpat|author|elsewhere/);
  const bigRows = Array.from({ length: 20 }, (_, i) => ({ iid: i + 1, description: "测".repeat(1200) }));
  const big = await run({ action: "list_issues", projectId, limit: 20 }, bigRows);
  assert.equal(big.result.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(big.result)) <= 24 * 1024);
});

test("GitLab file preview decodes safe UTF-8 text and keeps metadata for binary and oversized files", async () => {
  const action = { action: "get_file", projectId, path: "docs/example" };
  const payload = { file_path: action.path, encoding: "base64", file_name: "example" };
  const text = Buffer.from(`  一行\nPRIVATE-TOKEN: ${token}\nsecond line\n`);
  const source = await run(action, { ...payload, content: text.toString("base64"), size: text.length });
  assert.equal(source.result.items[0].excerpt, "  一行\nPRIVATE-TOKEN: [REDACTED]\nsecond line\n");
  assert.doesNotMatch(JSON.stringify(source.result), /fixture/);
  assert.equal(source.result.items[0].contentStatus, "text");
  const longText = Buffer.from("测".repeat(3_000));
  const preview = await run(action, { ...payload, content: longText.toString("base64"), size: longText.length });
  assert.equal(preview.result.items[0].excerpt, "测".repeat(2_666));
  assert.equal(preview.result.items[0].contentTruncated, true);
  assert.equal(preview.result.truncated, true);
  const binary = await run(action, { ...payload, content: "/wA=", size: 2 });
  assert.equal(binary.result.items[0].contentStatus, "binary");
  assert.equal(binary.result.items[0].excerpt, undefined);
  const large = await run(action, { ...payload, content: "", size: 129 * 1024 });
  assert.equal(large.result.items[0].contentStatus, "too_large");
  assert.equal(large.result.truncated, true);
  await assert.rejects(run(action, { ...payload, content: "%%%", size: 2 }), { code: "invalid-response" });
});

test("GitLab probe checks the authenticated user shape and strips transport error detail", async () => {
  const request = async input => {
    assert.deepEqual(input, { segments: [...api, "user"], headers: { "PRIVATE-TOKEN": token } });
    return { id: 1, username: "dev" };
  };
  await probeGitLabConnection({ request, signal, token });
  await assert.rejects(probeGitLabConnection({ request: async () => ({ id: 1 }), signal, token }), { code: "invalid-response" });
  const denied = async () => { throw new Error(`Authorization rejected: ${token}`); };
  await assert.rejects(probeGitLabConnection({ request: denied, signal, token }), error =>
    error.code === "upstream" && error.cause === undefined && !String(error).includes(token));
  const controller = new AbortController();
  const aborted = async () => { controller.abort(token); return { id: 1, username: "dev" }; };
  await assert.rejects(probeGitLabConnection({ request: aborted, signal: controller.signal, token }), { code: "cancelled" });
});
