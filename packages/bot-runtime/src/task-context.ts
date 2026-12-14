import { createHash, randomBytes } from "node:crypto";
import { BotError, botValueCanonicalJson } from "@dsh-mobile/protocol";
import { z } from "zod";

export const taskId = z.string().regex(/^[\w.:@+-]{1,256}$/u);
const revision = z.number().int().nonnegative();
export const taskAction = z.enum(["discuss", "inspect", "writeCode", "test", "publishMR"]);
export type TaskAction = z.infer<typeof taskAction>;
export const scopeSchema = z.strictObject({
  platformId: taskId, nodeId: taskId, accountId: taskId, botId: taskId, spaceId: taskId,
  threadId: taskId.refine(id => !id.startsWith("group:")), deviceEpoch: revision, deviceId: taskId,
  accountEpoch: revision, nodeEpoch: revision, botGrantEpoch: revision,
});
export type TaskScope = z.infer<typeof scopeSchema>;
export const filterFields = {
  hostId: taskId.optional(), projectId: taskId.optional(), versionFamily: taskId.optional(),
  workspaceId: taskId.optional(), sessionId: taskId.optional(),
};
export type TaskFilter = Partial<Record<keyof typeof filterFields, string>>;
// Only expose approved display fields. The host directory must resolve real workspaces and skill identities.
export const candidateSchema = z.object({
  hostId: taskId, projectId: taskId, versionFamily: taskId, workspaceId: taskId, sessionId: taskId.optional(),
  title: z.string().max(512).refine(title => !/(?:^|\s)(?:\/|[a-z]:[\\/]|\\\\)|[\x00-\x1f]/iu.test(title)), registered: z.boolean(), archived: z.boolean(), online: z.boolean(),
  environmentRevision: revision, catalogRevision: revision, grantEpoch: revision, policyRevision: revision,
  switchRevision: revision, enforceableActions: z.array(taskAction), skillIds: z.array(taskId),
  connectorRevisions: z.record(taskId, revision), skillDigest: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
  running: z.boolean().optional(), updatedAt: revision.optional(), expiresAt: revision.optional(),
});
export type TaskCandidate = z.infer<typeof candidateSchema>;
const option = z.strictObject({ id: taskId, text: z.string() });
const messageSchema = z.strictObject({
  messageId: taskId, threadId: taskId, spaceId: taskId, sourceRevision: revision,
  source: z.enum(["human", "bot", "dsh", "external"]), text: z.string(), replyTo: taskId.optional(),
  options: z.array(option).optional(), selectedIds: z.array(taskId).optional(),
  items: z.array(option).optional(), selectedItemId: taskId.optional(), supersedes: taskId.optional(),
  // Only a trusted durable source can attest a standalone restriction. No RPC accepts this field.
  nonAnswer: z.literal('restriction').optional(),
  deniedActions: z.array(taskAction).optional(), unavailable: z.boolean().optional(),
});
export type TaskMessage = z.infer<typeof messageSchema>;
export interface TaskSources {
  /** Synchronous fence for the authenticated private turn, device, bot settings and live policy. */
  assertAccess(): void;
  /** Exact persistent version, already filtered to the authenticated account, bot, thread and space. */
  readMessage(id: string): Promise<TaskMessage | null>;
  /** Synchronously check the full ordered evidence and refreshed target against current sources. Required for dispatch, binding adoption and status. */
  matchesSnapshot?(messages: readonly TaskMessage[], target: Readonly<TaskCandidate>): boolean;
  /** Complete authorized inventory, never just the first page. Empty on missing capability. */
  discover(filter: TaskFilter): Promise<readonly TaskCandidate[]>;
}
export const newId = (prefix: string) => `${prefix}_${randomBytes(16).toString("hex")}`;
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
export const digest = (value: unknown) => sha(botValueCanonicalJson(value));
export function requireTask(ok: unknown, code: "permission/denied" | "protocol/args-invalid" | "dsh/target-changed" | "turn/request-id-conflict" | "capability/unavailable" = "permission/denied"): asserts ok {
  if (!ok) throw new BotError(code);
}

/** Resolve only durable source coordinates. Never infer a choice from the current display order. */
export async function readSources(scope: TaskScope, ids: string[], sources: TaskSources) {
  const seen = new Map<string, TaskMessage>();
  const denied = new Set<TaskAction>();
  const messages: TaskMessage[] = [];
  for (const id of ids) {
    sources.assertAccess();
    const parsed = messageSchema.safeParse(await sources.readMessage(id));
    requireTask(parsed.success);
    const m = parsed.data;
    requireTask(m.messageId === id && m.threadId === scope.threadId && m.spaceId === scope.spaceId && !m.unavailable);
    requireTask(!seen.has(id), "protocol/args-invalid");
    if (m.replyTo) requireTask(seen.has(m.replyTo));
    if (m.options || m.items) {
      const entries = m.options ?? m.items!;
      requireTask(!(m.options && m.items) && new Set(entries.map(v => v.id)).size === entries.length);
    }
    if (m.nonAnswer) requireTask(m.source === 'human' && m.deniedActions?.length && !m.replyTo && !m.supersedes
      && !m.selectedIds && !m.selectedItemId, 'protocol/args-invalid');
    if (m.source === 'human') {
      if (m.supersedes) requireTask(seen.get(m.supersedes)?.source === 'human');
      for (const action of m.deniedActions ?? []) denied.add(action);
    } else requireTask(!m.selectedIds && !m.selectedItemId && !m.supersedes && !m.deniedActions);
    seen.set(id, m);
    messages.push(m);
  }
  sources.assertAccess();
  requireTask(messages.some(m => m.source === "human" && m.text.trim().length > 0));
  // Canonical JSON rejects unpaired surrogates before UTF-8 encoding could silently replace them.
  try { botValueCanonicalJson(messages); } catch { throw new BotError("protocol/args-invalid"); }
  const refs = messages.map(({ text, ...rest }) => ({ ...rest, textDigest: sha(text) }));
  return { messages, refs, deniedActions: [...denied], digest: digest({ scope, refs }) };
}

// An invalid choice must not undo a verified denial. Only task/message may persist
// restrictions between reading the authoritative sources and validating the replies.
export function validateReplies(messages: TaskMessage[]) {
  const seen = new Map<string, TaskMessage>();
  const pending = new Set<string>();
  for (const m of messages) {
    const prior = m.replyTo && seen.get(m.replyTo);
    if (m.source === "human") {
      if (m.selectedIds || (prior && prior.options)) {
        requireTask(prior && (prior.source === "bot" || prior.source === "dsh") && prior.options && m.selectedIds?.length);
        const options = prior.options;
        requireTask(new Set(m.selectedIds).size === m.selectedIds.length && m.selectedIds.every(key => options.some(o => o.id === key)));
      }
      if (m.selectedItemId || (prior && prior.items)) {
        requireTask(prior && prior.items?.some(item => item.id === m.selectedItemId));
      }
      // A structured prompt requires a structured answer, regardless of wording or intervening notes.
      const text = m.text.trim().normalize('NFKC');
      const ordinal = /^(?:请|就|我|使用|用|选(?:择)?|按|要|取|把|将|还是|\s)*第\s*[一二三四五六七八九十百零两\d]+\s*[个条项行份]/u.test(text);
      const optionReply = /^(?:请|就|我|选(?:择)?|答案(?:是)?|用|还是|\s)*[A-Za-z](?=[，,。.!！、]|$)/u.test(text);
      const selection = m.selectedIds?.length || m.selectedItemId;
      if (selection) {
        requireTask(prior && (pending.has(prior.messageId) || (m.supersedes && seen.get(m.supersedes)?.replyTo === prior.messageId)),
          'protocol/args-invalid');
        pending.delete(prior.messageId);
      } else if (pending.size) {
        // A refusal, correction or code sample cannot resolve a pending question.
        const code = text.startsWith('```') && text.endsWith('\n```') && text.indexOf('```',3) === text.length - 3;
        requireTask(!m.replyTo && (m.nonAnswer || m.supersedes || code), 'protocol/args-invalid');
      }
      if (ordinal) requireTask(prior && prior.items && m.selectedItemId, 'protocol/args-invalid');
      if (optionReply) requireTask(prior && prior.options && m.selectedIds?.length, 'protocol/args-invalid');
    } else {
      if (m.options || m.items) pending.add(m.messageId);
    }
    seen.set(m.messageId,m);
  }
}

export async function readEvidence(scope: TaskScope, ids: string[], sources: TaskSources) {
  const evidence = await readSources(scope,ids,sources);
  validateReplies(evidence.messages);
  return evidence;
}
