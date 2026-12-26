import { createHash } from "node:crypto";
import { z } from "zod";
import {
  BotConnectorApiError,
  connectorApiToken,
  connectorRedactor,
  connectorText,
  jsonObject,
  requestConnectorJson,
  type BotConnectorApiInput,
  type BotConnectorApiRequest,
} from "./rest-api-common.ts";

export { BotConnectorApiError, type BotConnectorApiInput, type BotConnectorApiRequest } from "./rest-api-common.ts";

const MAX_RESULTS = 20;
const DEFAULT_LIMIT = 10;
const MAX_RESULT_BYTES = 24 * 1024;
const MAX_FILE_BYTES = 128 * 1024;
const FILE_PREVIEW_BYTES = 8_000;
const API = ["api", "v4"] as const;

const id = z.number().int().positive();
const iid = { iid: id.describe("Project-local issue or merge request IID") };
const projectPath = z.string().max(255).regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.-]*)+$/);
const projectId = z.union([id, z.string().regex(/^[1-9][0-9]{0,15}$/), projectPath])
  .describe("Project numeric ID or unencoded namespace/project path");
const instance = { instanceId: z.string().regex(/^[a-f0-9]{32}$/).optional() };
const project = { projectId };
const page = { page: z.number().int().min(1).max(1_000).optional(), limit: z.number().int().min(1).max(MAX_RESULTS).optional() };
const singleLine = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+$/u);
const query = singleLine(256);
const path = singleLine(512).refine(value => value.split("/").every(part => part !== "" && part !== "." && part !== "..") && !/[\\%]/.test(value));
const ref = singleLine(255).refine(value => value.split("/").every(part => part !== "" && part !== "." && part !== "..") && !/[\\%\s]/u.test(value));
const state = z.enum(["opened", "closed"]);
const pipelineId = { pipelineId: id };

// GitLab recognizes slash quick actions in descriptions and notes after removing CR characters.
const markdown = z.string().max(8_000)
  .refine(value => [...value].every(character => character === "\n" || character === "\r" || character === "\t" || !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(character)))
  .refine(value => !/^\s*\//m.test(value.replace(/\r/g, "")), { message: "GitLab slash quick actions are forbidden" });
const comment = markdown.refine(value => value.trim().length > 0);
const title = singleLine(240);
const labels = z.array(singleLine(100)
  .refine(value => !/[,\\%]/.test(value) && value.split("/").every(part => part !== "." && part !== "..")))
  .max(20).describe("Existing GitLab label names to set. An empty list clears labels.");
const update = { labels: labels.optional(), state: state.optional() };

const readActions = [
  z.strictObject({ ...instance, action: z.literal("search"), scope: z.enum(["projects", "issues", "merge_requests", "commits", "blobs"]), query, projectId: projectId.optional(), ...page })
    .refine(action => action.scope !== "projects" || action.projectId === undefined),
  z.strictObject({ ...instance, action: z.literal("list_projects"), query: query.optional(), ...page }),
  z.strictObject({ ...instance, action: z.literal("get_project"), ...project }),
  z.strictObject({ ...instance, action: z.literal("get_file"), ...project, path, ref: ref.optional() }),
  z.strictObject({ ...instance, action: z.literal("list_tree"), ...project, path: path.optional(), ref: ref.optional(), ...page }),
  z.strictObject({ ...instance, action: z.literal("list_branches"), ...project, query: query.optional(), ...page }),
  z.strictObject({ ...instance, action: z.literal("get_branch"), ...project, branch: ref }),
  z.strictObject({ ...instance, action: z.literal("list_commits"), ...project, ref: ref.optional(), path: path.optional(), ...page }),
  z.strictObject({ ...instance, action: z.literal("get_commit"), ...project, ref }),
  z.strictObject({ ...instance, action: z.literal("list_issues"), ...project, query: query.optional(), state: state.optional(), ...page }),
  z.strictObject({ ...instance, action: z.literal("get_issue"), ...project, ...iid }),
  z.strictObject({ ...instance, action: z.literal("list_merge_requests"), ...project, query: query.optional(), state: z.enum(["opened", "closed", "merged"]).optional(), ...page }),
  z.strictObject({ ...instance, action: z.literal("get_merge_request"), ...project, ...iid }),
  z.strictObject({ ...instance, action: z.literal("list_pipelines"), ...project, ref: ref.optional(), ...page }),
  z.strictObject({ ...instance, action: z.literal("get_pipeline"), ...project, ...pipelineId }),
  z.strictObject({ ...instance, action: z.literal("list_jobs"), ...project, pipelineId: id.optional(), ...page }),
  z.strictObject({ ...instance, action: z.literal("get_job"), ...project, jobId: id }),
] as const;

const hasUpdate = (input: { labels?: string[]; state?: string }) => input.labels !== undefined || input.state !== undefined;
const writeActions = [
  z.strictObject({ ...instance, action: z.literal("create_issue"), ...project, title, description: markdown.optional() }),
  z.strictObject({ ...instance, action: z.literal("comment_issue"), ...project, ...iid, body: comment }),
  z.strictObject({ ...instance, action: z.literal("update_issue"), ...project, ...iid, ...update }).refine(hasUpdate),
  z.strictObject({ ...instance, action: z.literal("create_merge_request"), ...project, title, description: markdown.optional(), sourceBranch: ref, targetBranch: ref }),
  z.strictObject({ ...instance, action: z.literal("comment_merge_request"), ...project, ...iid, body: comment }),
  z.strictObject({ ...instance, action: z.literal("update_merge_request"), ...project, ...iid, ...update }).refine(hasUpdate),
] as const;

export const gitlabReadActionSchema = z.discriminatedUnion("action", readActions);
export const gitlabWriteActionSchema = z.discriminatedUnion("action", writeActions);
export const gitlabActionSchema = z.discriminatedUnion("action", [...readActions, ...writeActions]);
export type BotGitLabReadAction = z.infer<typeof gitlabReadActionSchema>;
export type BotGitLabWriteAction = z.infer<typeof gitlabWriteActionSchema>;
export type BotGitLabAction = z.infer<typeof gitlabActionSchema>;
export const gitlabReadToolInputSchema = z.strictObject({ request: gitlabReadActionSchema });
export const gitlabWriteToolInputSchema = z.strictObject({ request: gitlabWriteActionSchema });
export function isGitLabWriteAction(action: BotGitLabAction): action is BotGitLabWriteAction {
  return writeActions.some(schema => schema.shape.action.value === action.action);
}

export const GITLAB_READ_ACTION_NAMES = [
  "list_instances",
  "search",
  "list_projects",
  "get_project",
  "get_file",
  "list_tree",
  "list_branches",
  "get_branch",
  "list_commits",
  "get_commit",
  "list_issues",
  "get_issue",
  "list_merge_requests",
  "get_merge_request",
  "list_pipelines",
  "get_pipeline",
  "list_jobs",
  "get_job",
] as const;

export const GITLAB_WRITE_ACTION_NAMES = [
  "create_issue",
  "comment_issue",
  "update_issue",
  "create_merge_request",
  "comment_merge_request",
  "update_merge_request",
] as const;

const flatProjectId = z.union([z.number().int().positive(), z.string().min(1).max(255)]);

/**
 * Compact model-facing flat input schema for `bot_gitlab_read`.
 * Runtime `execute` still enforces strict `gitlabReadActionSchema` + instance allowlist.
 */
export function createGitLabReadModelInputSchema(instanceIds: readonly [string, ...string[]]) {
  const instanceId = z.enum(instanceIds);
  const requireInstance = instanceIds.length > 1;
  const request = z.strictObject({
    action: z.enum(GITLAB_READ_ACTION_NAMES),
    instanceId: instanceId.optional(),
    projectId: flatProjectId.optional().describe("Numeric ID or namespace/project path"),
    scope: z.enum(["projects", "issues", "merge_requests", "commits", "blobs"]).optional(),
    query: z.string().min(1).max(256).optional(),
    path: z.string().min(1).max(512).optional(),
    ref: z.string().min(1).max(255).optional(),
    branch: z.string().min(1).max(255).optional(),
    iid: z.number().int().positive().optional(),
    state: z.enum(["opened", "closed", "merged"]).optional(),
    pipelineId: z.number().int().positive().optional(),
    jobId: z.number().int().positive().optional(),
    page: z.number().int().min(1).max(1_000).optional(),
    limit: z.number().int().min(1).max(MAX_RESULTS).optional(),
  }).superRefine((value, ctx) => {
    if (requireInstance && value.action !== "list_instances" && value.instanceId === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["instanceId"],
        message: "instanceId is required when multiple GitLab instances are connected",
      });
    }
  });
  return z.strictObject({ request });
}

/**
 * Compact model-facing flat input schema for `bot_gitlab_write`.
 * Runtime `beforeApproval` and `execute` still enforce strict `gitlabWriteActionSchema` + instance allowlist.
 */
export function createGitLabWriteModelInputSchema(instanceIds: readonly [string, ...string[]]) {
  const instanceId = instanceIds.length === 1 ? z.enum(instanceIds).optional() : z.enum(instanceIds);
  const request = z.strictObject({
    action: z.enum(GITLAB_WRITE_ACTION_NAMES),
    instanceId,
    projectId: flatProjectId.describe("Numeric ID or namespace/project path"),
    iid: z.number().int().positive().optional(),
    title: z.string().min(1).max(240).optional(),
    description: z.string().max(8_000).optional(),
    body: z.string().min(1).max(8_000).optional(),
    labels: z.array(z.string().min(1).max(100)).max(20).optional(),
    state: state.optional(),
    sourceBranch: z.string().min(1).max(255).optional(),
    targetBranch: z.string().min(1).max(255).optional(),
  });
  return z.strictObject({ request });
}

/** Formats a Zod validation error into a concise, secret-free message for the model. */
export function formatGitLabValidationError(error: z.ZodError, action?: unknown): string {
  const label = typeof action === "string" && action.length <= 40 ? ` for action "${action}"` : "";
  const parts = error.issues.slice(0, 4).map(issue => {
    const field = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
    if (issue.code === "unrecognized_keys" && "keys" in issue && Array.isArray(issue.keys)) {
      return `${field}unsupported field(s) ${issue.keys.slice(0, 6).join(", ")}`;
    }
    return `${field}${issue.message}`;
  });
  return `Invalid GitLab parameters${label}: ${parts.join("; ") || "check required fields and values"}`;
}

const itemKinds = ["project", "file", "tree_entry", "branch", "commit", "issue", "merge_request", "pipeline", "job", "note", "blob"] as const;
type ItemKind = typeof itemKinds[number];
const gitlabItemSchema = z.strictObject({
  kind: z.enum(itemKinds),
  id: z.union([z.number(), z.string()]).optional(),
  iid: z.number().optional(),
  projectId: z.number().optional(),
  title: z.string().optional(),
  path: z.string().optional(),
  state: z.string().optional(),
  excerpt: z.string().optional(),
  url: z.string().optional(),
  labels: z.array(z.string()).optional(),
  ref: z.string().optional(),
  sha: z.string().optional(),
  size: z.number().optional(),
  sourceBranch: z.string().optional(),
  targetBranch: z.string().optional(),
  updatedAt: z.string().optional(),
  contentStatus: z.enum(["text", "binary", "too_large"]).optional(),
  contentTruncated: z.boolean().optional(),
  startLine: z.number().optional(),
});
export const gitlabResultSchema = z.strictObject({
  action: z.string(),
  items: z.array(gitlabItemSchema).max(MAX_RESULTS),
  truncated: z.boolean(),
  nextPage: z.number().optional(),
});
export type BotGitLabResult = z.infer<typeof gitlabResultSchema>;
type GitLabItem = z.infer<typeof gitlabItemSchema>;

type Query = NonNullable<BotConnectorApiInput["query"]>;
interface GitLabRoute {
  kind: ItemKind;
  segments: readonly string[];
  page?: number;
  limit?: number;
  query?: Query;
  method?: "POST" | "PUT";
  body?: Record<string, unknown>;
}

function optionalParam(key: string, value: Query[string] | undefined): Query {
  return value === undefined ? {} : { [key]: value };
}

function routeFor(action: BotGitLabAction): GitLabRoute {
  const base = "projectId" in action && action.projectId !== undefined
    ? [...API, "projects", String(action.projectId)]
    : API;
  const collection = (kind: ItemKind, path: string[], query?: Query): GitLabRoute => {
    const page = "page" in action ? action.page ?? 1 : 1;
    const limit = "limit" in action ? action.limit ?? DEFAULT_LIMIT : DEFAULT_LIMIT;
    return { kind, segments: [...base, ...path], page, limit, query: { ...query, page, per_page: limit } };
  };
  const one = (kind: ItemKind, path: string[], query?: Query): GitLabRoute => ({
    kind, segments: [...base, ...path], ...(query && { query }),
  });
  const rep = ["repository"];
  const issue = "iid" in action ? ["issues", String(action.iid)] : ["issues"];
  const mr = "iid" in action ? ["merge_requests", String(action.iid)] : ["merge_requests"];
  switch (action.action) {
    case "search": {
      const kinds = { projects: "project", issues: "issue", merge_requests: "merge_request", commits: "commit", blobs: "blob" } as const;
      return collection(kinds[action.scope], ["search"], { scope: action.scope, search: action.query });
    }
    case "list_projects":
      return collection("project", ["projects"], { membership: true, ...optionalParam("search", action.query) });
    case "get_project":
      return one("project", []);
    case "get_file":
      return one("file", [...rep, "files", action.path], { ref: action.ref ?? "HEAD" });
    case "list_tree":
      return collection("tree_entry", [...rep, "tree"], { ...optionalParam("path", action.path), ...optionalParam("ref", action.ref) });
    case "list_branches":
      return collection("branch", [...rep, "branches"], optionalParam("search", action.query));
    case "get_branch":
      return one("branch", [...rep, "branches", action.branch]);
    case "list_commits":
      return collection("commit", [...rep, "commits"], { ...optionalParam("path", action.path), ...optionalParam("ref_name", action.ref) });
    case "get_commit":
      return one("commit", [...rep, "commits", action.ref]);
    case "list_issues":
      return collection("issue", issue, { ...optionalParam("search", action.query), ...optionalParam("state", action.state) });
    case "get_issue":
      return one("issue", issue);
    case "list_merge_requests":
      return collection("merge_request", mr, { ...optionalParam("search", action.query), ...optionalParam("state", action.state) });
    case "get_merge_request":
      return one("merge_request", mr);
    case "list_pipelines":
      return collection("pipeline", ["pipelines"], optionalParam("ref", action.ref));
    case "get_pipeline":
      return one("pipeline", ["pipelines", String(action.pipelineId)]);
    case "list_jobs":
      return collection("job", action.pipelineId === undefined ? ["jobs"] : ["pipelines", String(action.pipelineId), "jobs"]);
    case "get_job":
      return one("job", ["jobs", String(action.jobId)]);
    case "create_issue":
      return { ...one("issue", issue), method: "POST", body: { title: action.title, ...optionalParam("description", action.description) } };
    case "create_merge_request":
      return {
        ...one("merge_request", mr), method: "POST",
        body: { title: action.title, source_branch: action.sourceBranch, target_branch: action.targetBranch, ...optionalParam("description", action.description) },
      };
    case "comment_issue":
    case "comment_merge_request":
      return {
        ...one("note", [...(action.action === "comment_issue" ? issue : mr), "notes"]),
        method: "POST", body: { body: action.body },
      };
    case "update_issue":
    case "update_merge_request": {
      const isIssue = action.action === "update_issue";
      return {
        ...one(isIssue ? "issue" : "merge_request", isIssue ? issue : mr), method: "PUT",
        body: {
          ...optionalParam("labels", action.labels?.join(",")),
          ...optionalParam("state_event", action.state && (action.state === "opened" ? "reopen" : "close")),
        },
      };
    }
  }
}

function resultUrl(value: unknown, origin: string | undefined, redact: (value: string) => string): string | undefined {
  if (!origin || typeof value !== "string" || value.length > 1024 || redact(value) !== value) return;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && url.origin === origin && !url.username && !url.password && !url.search && !url.hash) {
      const path = decodeURIComponent(url.pathname);
      if (redact(path) === path && !/[\p{Cc}\p{Cf}]/u.test(path)) return url.href;
    }
  } catch {
    // Upstream display URLs are optional.
  }
}

function natural(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function projectGitLabItem(kind: ItemKind, data: unknown, redact: (value: string) => string, origin: string | undefined): GitLabItem {
  const row = jsonObject(data);
  const text = (value: unknown, max = 240) => connectorText(value, max, redact);
  const common = { kind, url: resultUrl(row.web_url, origin, redact) };
  const id = natural(row.id);
  const iid = natural(row.iid);
  const projectId = natural(row.project_id);
  switch (kind) {
    case "project":
      if (!id) throw new BotConnectorApiError("invalid-response");
      return { ...common, id, title: text(row.name_with_namespace ?? row.name), path: text(row.path_with_namespace, 512), ref: text(row.default_branch), excerpt: text(row.description, 1_200) };
    case "issue":
    case "merge_request": {
      if (!iid) throw new BotConnectorApiError("invalid-response");
      const item = {
        ...common, id, iid, projectId, title: text(row.title), state: text(row.state, 40), excerpt: text(row.description, 1_200),
        labels: Array.isArray(row.labels) ? row.labels.slice(0, 20).flatMap(label => typeof label === "string" ? [text(label, 100)!] : []) : undefined,
        updatedAt: text(row.updated_at, 40),
      };
      return kind === "issue" ? item : { ...item, sourceBranch: text(row.source_branch), targetBranch: text(row.target_branch) };
    }
    case "branch": {
      const title = text(row.name);
      if (!title) throw new BotConnectorApiError("invalid-response");
      const sha = row.commit ? text(jsonObject(row.commit).id, 64) : undefined;
      return { ...common, title, sha };
    }
    case "commit": {
      const sha = text(row.id, 64);
      if (!sha) throw new BotConnectorApiError("invalid-response");
      return { ...common, id: sha, title: text(row.title), projectId, excerpt: text(row.message, 1_200), updatedAt: text(row.committed_date, 40) };
    }
    case "tree_entry": {
      const path = text(row.path, 512);
      if (!path) throw new BotConnectorApiError("invalid-response");
      return { ...common, id: text(row.id, 64), title: text(row.name), path, state: text(row.type, 40) };
    }
    case "pipeline":
    case "job":
      if (!id) throw new BotConnectorApiError("invalid-response");
      return { ...common, id, iid, title: text(row.name), projectId, state: text(row.status, 40), ref: text(row.ref), sha: text(row.sha, 64), updatedAt: text(row.updated_at ?? row.finished_at, 40) };
    case "note":
      if (!id) throw new BotConnectorApiError("invalid-response");
      return { ...common, id, excerpt: text(row.body, 1_200), updatedAt: text(row.updated_at, 40) };
    case "blob": {
      const path = text(row.path ?? row.filename, 512);
      if (!path) throw new BotConnectorApiError("invalid-response");
      return { ...common, path, projectId, ref: text(row.ref), startLine: natural(row.startline), excerpt: text(row.data, 1_200) };
    }
    case "file": {
      const path = text(row.file_path, 512);
      const size = natural(row.size);
      if (!path || size === undefined || row.encoding !== "base64" || typeof row.content !== "string") {
        throw new BotConnectorApiError("invalid-response");
      }
      const file: GitLabItem = { ...common, path, title: text(row.file_name), ref: text(row.ref), sha: text(row.last_commit_id, 64), size };
      if (size > MAX_FILE_BYTES || row.content.length > Math.ceil(MAX_FILE_BYTES / 3) * 4) {
        return { ...file, contentStatus: "too_large" };
      }
      const bytes = Buffer.from(row.content, "base64");
      if (bytes.toString("base64") !== row.content) throw new BotConnectorApiError("invalid-response");
      let decoded: string;
      try {
        decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        return { ...file, contentStatus: "binary" };
      }
      if (/[\u0000-\u0008\u000e-\u001f\u007f]/.test(decoded)) return { ...file, contentStatus: "binary" };
      const cleaned = connectorText(decoded, Number.MAX_SAFE_INTEGER, redact, true)!;
      const preview = Buffer.from(cleaned);
      // Stream decoding leaves a partial final UTF-8 sequence out of the preview.
      const excerpt = new TextDecoder().decode(preview.subarray(0, FILE_PREVIEW_BYTES), { stream: true });
      return { ...file, contentStatus: "text", excerpt, contentTruncated: preview.length > FILE_PREVIEW_BYTES };
    }
  }
}

export async function executeGitLabAction(params: {
  request: BotConnectorApiRequest;
  token: string;
  action: BotGitLabAction;
  signal: AbortSignal;
  origin?: string;
  approved?: boolean;
}): Promise<BotGitLabResult> {
  const { request, token, signal, origin } = params;
  const parsed = gitlabActionSchema.safeParse(params.action);
  if (!parsed.success || !connectorApiToken(token)) throw new BotConnectorApiError("invalid-input");
  const action = parsed.data;
  if (isGitLabWriteAction(action) && params.approved !== true) throw new BotConnectorApiError("approval-required");
  const headers = { "PRIVATE-TOKEN": token };
  if ((action.action === "update_issue" || action.action === "update_merge_request") && action.labels?.length) {
    // GitLab's issuable update can create a project label when a requested label doesn't exist.
    await Promise.all([...new Set(action.labels)].map(async name => {
      const segments = [...API, "projects", String(action.projectId), "labels", name];
      const label = jsonObject(await requestConnectorJson(request, { segments, headers }, signal));
      if (!natural(label.id) || label.name !== name || label.archived === true) throw new BotConnectorApiError("invalid-response");
    }));
  }
  const route = routeFor(action);
  const response = await requestConnectorJson(request, {
    segments: route.segments,
    ...(route.query && { query: route.query }),
    ...(route.method && { method: route.method, body: route.body }),
    headers,
  }, signal);
  if (route.limit !== undefined && !Array.isArray(response)) throw new BotConnectorApiError("invalid-response");
  const rows = route.limit === undefined ? [response] : (response as unknown[]);
  const redact = connectorRedactor(token);
  const items: GitLabItem[] = [];
  let truncated = rows.length > (route.limit ?? 1);
  let bytes = 128;
  for (const row of rows.slice(0, route.limit ?? 1)) {
    const item = projectGitLabItem(route.kind, row, redact, origin);
    const size = Buffer.byteLength(JSON.stringify(item)) + 1;
    if (bytes + size > MAX_RESULT_BYTES) {
      truncated = true;
      break;
    }
    truncated ||= item.contentStatus === "too_large" || item.contentTruncated === true;
    bytes += size;
    items.push(item);
  }
  const nextPage = route.page !== undefined && route.page < 1_000 && rows.length >= route.limit! ? route.page + 1 : undefined;
  return { action: action.action, items, truncated, ...(nextPage !== undefined && { nextPage }) };
}

export async function probeGitLabConnection(params: {
  request: BotConnectorApiRequest;
  token: string;
  signal: AbortSignal;
}): Promise<void> {
  const { request, token, signal } = params;
  if (!connectorApiToken(token)) throw new BotConnectorApiError("invalid-input");
  const result = jsonObject(await requestConnectorJson(request, { segments: [...API, "user"], headers: { "PRIVATE-TOKEN": token } }, signal));
  if (!natural(result.id) || typeof result.username !== "string" || !result.username.trim()) {
    throw new BotConnectorApiError("invalid-response");
  }
}

// Internal evidence reads. Never use display text (trimmed/redacted) as project identity.
export type GitLabIssueComment = Extract<BotGitLabWriteAction, { action: "comment_issue" }>;
export type GitLabSession = { request: BotConnectorApiRequest; token: string; signal: AbortSignal };

async function approvalRead({ request, token, signal }: GitLabSession, ...path: string[]) {
  if (!connectorApiToken(token)) throw new BotConnectorApiError("invalid-input");
  return jsonObject(await requestConnectorJson(request, {
    segments: [...API, ...path], headers: { "PRIVATE-TOKEN": token },
  }, signal));
}

export async function gitlabProjectMatches(session: GitLabSession, id: number, path: string) {
  if (!natural(id) || !projectPath.safeParse(path).success || connectorRedactor(session.token)(path) !== path) return false;
  const project = await approvalRead(session, "projects", String(id));
  return project.id === id && project.path_with_namespace === path;
}

export async function gitlabIssueSnapshot(session: GitLabSession, action: GitLabIssueComment, requireCommentAccess = false) {
  if (action.action !== "comment_issue" || !gitlabWriteActionSchema.safeParse(action).success ||
      connectorRedactor(session.token)(action.body) !== action.body) throw new BotConnectorApiError("invalid-input");
  const target = await readIssueTarget(session, action);
  if (requireCommentAccess) {
    // Project visibility alone proves neither the token scope nor the user's permission on this issue.
    const pat = await approvalRead(session, "personal_access_tokens", "self");
    if (pat.active !== true || pat.revoked !== false || pat.user_id !== target.authorId ||
        !Array.isArray(pat.scopes) || !pat.scopes.includes("api")) throw new BotConnectorApiError("unavailable");
    const query = `{project(fullPath:${JSON.stringify(target.path)}){issue(iid:"${target.iid}"){id userPermissions{createNote}}}}`;
    const result = jsonObject(await requestConnectorJson(session.request, {
      segments: ["api", "graphql"], query: { query }, headers: { "PRIVATE-TOKEN": session.token },
    }, session.signal));
    const issue = jsonObject(jsonObject(jsonObject(result.data).project).issue);
    if (result.errors || issue.id !== `gid://gitlab/Issue/${target.issueId}` ||
        jsonObject(issue.userPermissions).createNote !== true) throw new BotConnectorApiError("unavailable");
  }
  return target;
}

async function readIssueTarget(session: GitLabSession, action: Pick<GitLabIssueComment, "projectId" | "iid">) {
  const redact = connectorRedactor(session.token);
  const author = await approvalRead(session, "user");
  const project = await approvalRead(session, "projects", String(action.projectId));
  const authorId = natural(author.id);
  const projectId = natural(project.id);
  const path = project.path_with_namespace;
  const visibility = project.visibility;
  const issues = project.issues_access_level;
  if (!authorId || author.state !== "active" || !projectId || project.archived !== false ||
      typeof path !== "string" || !projectPath.safeParse(path).success || redact(path) !== path ||
      (String(action.projectId) !== String(projectId) && action.projectId !== path) ||
      (visibility !== "private" && visibility !== "internal" && visibility !== "public") ||
      (issues !== "private" && issues !== "enabled")) throw new BotConnectorApiError("invalid-response");
  // Resolve paths to stable numeric IDs. A later namespace transfer cannot redirect the write.
  const issue = await approvalRead(session, "projects", String(projectId), "issues", String(action.iid));
  const issueId = natural(issue.id);
  const updatedAt = issue.updated_at;
  const confidential = issue.confidential;
  if (!issueId || issue.project_id !== projectId || issue.iid !== action.iid ||
      typeof confidential !== "boolean" || typeof updatedAt !== "string" || updatedAt.length > 64 ||
      !Number.isFinite(Date.parse(updatedAt)) || issue.moved_to_id != null) throw new BotConnectorApiError("invalid-response");
  return { projectId, path, visibility, issues, issueId, iid: action.iid, confidential, updatedAt, authorId };
}

export type GitLabIssueTarget = Awaited<ReturnType<typeof gitlabIssueSnapshot>>;

export async function inspectGitlabIssueNote(session: GitLabSession, target: GitLabIssueTarget,
  noteId: number, bodyDigest: string): Promise<boolean> {
  if (![target.projectId, target.iid, target.issueId, target.authorId, noteId].every(natural)) return false;
  const current = await readIssueTarget(session, target);
  // A new comment can change updated_at. The approved identity and audience must still match.
  if (current.authorId !== target.authorId || current.projectId !== target.projectId || current.path !== target.path ||
      current.visibility !== target.visibility || current.issues !== target.issues || current.issueId !== target.issueId ||
      current.confidential !== target.confidential) return false;
  const note = await approvalRead(session, "projects", String(target.projectId), "issues", String(target.iid), "notes", String(noteId));
  return note.id === noteId && note.project_id === target.projectId && note.noteable_type === "Issue" &&
    note.noteable_id === target.issueId && note.noteable_iid === target.iid && note.system === false &&
    note.internal === false && (note.confidential === undefined || note.confidential === false) &&
    jsonObject(note.author).id === target.authorId && typeof note.body === "string" && !/\p{Cs}/u.test(note.body) &&
    createHash("sha256").update(note.body).digest("hex") === bodyDigest;
}
