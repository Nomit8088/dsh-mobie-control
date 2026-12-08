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

const MAX_RESULTS = 20;
const DEFAULT_LIMIT = 10;
const MAX_RESULT_BYTES = 24 * 1024;
const uuid = z.string().length(32).regex(/^[0-9a-f]{32}$/i);
const code = z.string().min(1).max(128).regex(/^[^\s\p{Cc}\p{Cf}\p{Cs}]+$/u);
const query = z.string().trim().min(1).max(256).regex(/^[^\p{Cc}\p{Cf}\p{Cs}]+$/u);
const limit = z.number().int().min(1).max(MAX_RESULTS);

export const cteamActionSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("search_work_items"), query, limit: limit.optional() }),
  z.strictObject({ action: z.literal("get_work_item_detail"), uuid }),
  z.strictObject({ action: z.literal("lookup_by_code"), code }),
]);
export type BotCTeamAction = z.infer<typeof cteamActionSchema>;
export const cteamToolInputSchema = z.strictObject({ request: cteamActionSchema });

const fieldName = z.string().min(1).max(80).regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/)
  .refine(value => !["constructor", "prototype", "__proto__"].includes(value));
const fieldPath = z.array(fieldName).max(8);
const valuePath = fieldPath.min(1);
const parameterName = fieldName.refine(value => value !== "userId");
const fixedSegment = z.string().max(128).regex(/^[A-Za-z0-9_~-][A-Za-z0-9_.~-]*$/);
const method = z.enum(["GET", "POST"]);
const location = z.enum(["query", "body"]);
const parameter = z.strictObject({ in: location, name: parameterName });
const constant = z.strictObject({ path: valuePath, equals: z.union([z.string().max(128), z.number(), z.boolean()]) });

/** Node-owned mapping of documented read operations. No deployment has an implicit route. */
export const cteamOpenApiSchema = z.strictObject({
  probeQuery: query,
  search: z.strictObject({
    method,
    segments: z.array(fixedSegment).min(1).max(12),
    userId: location,
    query: parameter,
    limit: parameter,
    items: fieldPath,
    success: constant.optional(),
  }),
  detail: z.strictObject({
    method,
    segments: z.array(z.union([fixedSegment, z.string().regex(/^\{[A-Za-z0-9_][A-Za-z0-9_.-]{0,79}\}$/)])).min(1).max(12),
    userId: location,
    uuid: z.strictObject({ in: z.enum(["query", "body", "path"]), name: parameterName }),
    item: fieldPath,
    success: constant.optional(),
  }),
  fields: z.strictObject({
    uuid: valuePath,
    code: valuePath,
    title: valuePath.optional(),
    status: valuePath.optional(),
    description: valuePath.optional(),
  }),
}).superRefine(({ search, detail, fields }, ctx) => {
  if (search.method === "GET" && [search.userId, search.query.in, search.limit.in].includes("body")) {
    ctx.addIssue({ code: "custom", path: ["search"], message: "GET search parameters must be in the query" });
  }
  if (detail.method === "GET" && [detail.userId, detail.uuid.in].includes("body")) {
    ctx.addIssue({ code: "custom", path: ["detail"], message: "GET detail parameters must be in the query or path" });
  }
  if (search.query.name === search.limit.name && search.query.in === search.limit.in) {
    ctx.addIssue({ code: "custom", path: ["search", "limit"], message: "Search query and limit must have distinct bindings" });
  }
  const placeholders = detail.segments.filter(segment => segment.startsWith("{"));
  const validPath = detail.uuid.in === "path"
    ? placeholders.length === 1 && placeholders[0] === `{${detail.uuid.name}}`
    : placeholders.length === 0;
  if (!validPath) {
    ctx.addIssue({ code: "custom", path: ["detail", "segments"], message: "Detail path placeholders must match the UUID binding" });
  }
  if (JSON.stringify(fields.uuid) === JSON.stringify(fields.code)) {
    ctx.addIssue({ code: "custom", path: ["fields", "code"], message: "UUID and code require distinct field paths" });
  }
});
export type BotCTeamOpenApi = z.infer<typeof cteamOpenApiSchema>;

const itemSchema = z.strictObject({
  uuid,
  code: z.string(),
  title: z.string().optional(),
  status: z.string().optional(),
  excerpt: z.string().optional(),
});
type CTeamItem = z.infer<typeof itemSchema>;
export const cteamResultSchema = z.strictObject({
  action: z.enum(["search_work_items", "get_work_item_detail", "lookup_by_code"]),
  items: z.array(itemSchema).max(MAX_RESULTS),
  truncated: z.boolean(),
});
export type BotCTeamResult = z.infer<typeof cteamResultSchema>;

type Params = {
  request: BotConnectorApiRequest;
  token: string;
  userId: string;
  signal: AbortSignal;
  contract?: BotCTeamOpenApi;
};

type ReadRequest = Omit<BotConnectorApiInput, "headers" | "method"> & { method: "GET" | "POST" };
type ReadOperation = BotCTeamOpenApi["search"] | BotCTeamOpenApi["detail"];
type Binding = { in: "query" | "body"; name: string };
type Parameter = [binding: Binding, value: string | number];

function readRequest(operation: ReadOperation, userId: string, args: Parameter[], segments = operation.segments): ReadRequest {
  const bindings: Parameter[] = [[{ in: operation.userId, name: "userId" }, userId], ...args];
  const query = Object.fromEntries(bindings.filter(([binding]) => binding.in === "query").map(([binding, value]) => [binding.name, value]));
  const body = Object.fromEntries(bindings.filter(([binding]) => binding.in === "body").map(([binding, value]) => [binding.name, value]));
  return {
    method: operation.method,
    segments,
    ...(Object.keys(query).length && { query }),
    ...(Object.keys(body).length && { body }),
  };
}

function valueAt(value: unknown, fields: readonly string[]): unknown {
  for (const field of fields) {
    if (!value || typeof value !== "object" || Array.isArray(value) || !Object.hasOwn(value, field)) return undefined;
    value = (value as Record<string, unknown>)[field];
  }
  return value;
}

function configured(params: Params): BotCTeamOpenApi {
  if (!params.contract) throw new BotConnectorApiError("unavailable");
  const parsed = cteamOpenApiSchema.safeParse(params.contract);
  if (!parsed.success || !connectorApiToken(params.token) || typeof params.userId !== "string" || !/^[A-Za-z0-9_.@-]{1,128}$/.test(params.userId)) {
    throw new BotConnectorApiError("invalid-input");
  }
  return parsed.data;
}

async function read(params: Params, spec: ReadRequest, operation: ReadOperation): Promise<unknown> {
  const result = await requestConnectorJson(params.request, {
    ...spec,
    headers: { "X-DEVOPS-ACCESS-TOKEN": params.token },
  }, params.signal);
  if (operation.success && valueAt(result, operation.success.path) !== operation.success.equals) {
    throw new BotConnectorApiError("invalid-response");
  }
  return result;
}

function identify(row: unknown, fields: BotCTeamOpenApi["fields"]): { uuid: string; code: string } {
  const entry = jsonObject(row);
  const workItemUuid = uuid.safeParse(valueAt(entry, fields.uuid));
  const workItemCode = code.safeParse(valueAt(entry, fields.code));
  if (!workItemUuid.success || !workItemCode.success) throw new BotConnectorApiError("invalid-response");
  return { uuid: workItemUuid.data, code: workItemCode.data };
}

function projectItem(row: unknown, identity: { uuid: string; code: string }, fields: BotCTeamOpenApi["fields"], redact: (value: string) => string): CTeamItem {
  if (redact(identity.uuid) !== identity.uuid) throw new BotConnectorApiError("invalid-response");
  const readText = (path: string[] | undefined, max: number) => path ? connectorText(valueAt(row, path), max, redact) : undefined;
  return {
    uuid: identity.uuid,
    code: redact(identity.code),
    title: readText(fields.title, 240),
    status: readText(fields.status, 120),
    excerpt: readText(fields.description, 1_200),
  };
}

async function searchRows(params: Params, contract: BotCTeamOpenApi, term: string, limit: number): Promise<unknown[]> {
  const { search } = contract;
  const spec = readRequest(search, params.userId, [[search.query, term], [search.limit, limit]]);
  const result = valueAt(await read(params, spec, search), search.items);
  if (!Array.isArray(result)) throw new BotConnectorApiError("invalid-response");
  return result;
}

async function detailRow(params: Params, contract: BotCTeamOpenApi, id: string): Promise<unknown> {
  const { detail } = contract;
  const { in: location, name } = detail.uuid;
  const segments = location === "path" ? detail.segments.map(segment => segment === `{${name}}` ? id : segment) : detail.segments;
  const args: Parameter[] = location === "path" ? [] : [[{ in: location, name }, id]];
  return valueAt(await read(params, readRequest(detail, params.userId, args, segments), detail), detail.item);
}

export async function probeCTeamConnection(params: Params): Promise<void> {
  const contract = configured(params);
  const rows = await searchRows(params, contract, contract.probeQuery, 1);
  if (rows.length > 1) throw new BotConnectorApiError("invalid-response");
  for (const row of rows) identify(row, contract.fields);
}

export async function executeCTeamAction(params: Params & { action: BotCTeamAction }): Promise<BotCTeamResult> {
  const parsed = cteamActionSchema.safeParse(params.action);
  if (!parsed.success) throw new BotConnectorApiError("invalid-input");
  const contract = configured(params);
  const action = parsed.data;
  const redact = connectorRedactor(params.token);
  const { fields } = contract;
  const result: BotCTeamResult = { action: action.action, items: [], truncated: false };
  if (action.action === "search_work_items") {
    const limit = action.limit ?? DEFAULT_LIMIT;
    const rows = await searchRows(params, contract, action.query, limit);
    result.truncated = rows.length > limit;
    let bytes = 128;
    for (const row of rows.slice(0, limit)) {
      const item = projectItem(row, identify(row, fields), fields, redact);
      bytes += Buffer.byteLength(JSON.stringify(item)) + 1;
      if (bytes > MAX_RESULT_BYTES) {
        result.truncated = true;
        break;
      }
      result.items.push(item);
    }
    return result;
  }

  let workItemUuid: string;
  if (action.action === "lookup_by_code") {
    const rows = await searchRows(params, contract, action.code, MAX_RESULTS);
    if (rows.length > MAX_RESULTS) throw new BotConnectorApiError("invalid-response");
    const matches = rows.map(row => identify(row, fields)).filter(row => row.code === action.code);
    if (matches.length === 0) return { ...result, truncated: rows.length === MAX_RESULTS };
    if (matches.length > 1) throw new BotConnectorApiError("invalid-response");
    workItemUuid = matches[0]!.uuid;
  } else {
    workItemUuid = action.uuid;
  }

  const row = await detailRow(params, contract, workItemUuid);
  const identity = identify(row, fields);
  if (identity.uuid.toLowerCase() !== workItemUuid.toLowerCase() || (action.action === "lookup_by_code" && identity.code !== action.code)) {
    throw new BotConnectorApiError("invalid-response");
  }
  result.items.push(projectItem(row, identity, fields, redact));
  return result;
}
