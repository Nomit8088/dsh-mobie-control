import type { LibSQLStore } from "@mastra/libsql";
import { BotError } from "@dsh-mobile/protocol";
import { digestApproval } from "../pending-action.ts";

const layers = ["executionWorkflow", "agentic-loop"] as const;
type Binding = {
  threadId: string; resourceId: string; runId: string; toolCallId: string; argsDigest: string;
};
export type Retirement = Binding & { messageId: string; created: number[] };

function mismatch(): never { throw new BotError("confirm/mismatch"); }

async function layer(storage: LibSQLStore, binding: Binding, index: number) {
  const workflows = await storage.getStore("workflows");
  if (!workflows) mismatch();
  const workflowName = layers[index]!;
  const run = await workflows.getWorkflowRunById({ workflowName, runId: binding.runId });
  if (!run) return;
  const snapshot = run.snapshot as { status?: string; resumeLabels?: object };
  const labels = Object.keys(snapshot.resumeLabels ?? {});
  if (run.runId !== binding.runId || run.resourceId !== binding.resourceId || run.workflowName !== workflowName
    || snapshot.status !== "suspended" || labels.length !== 1 || labels[0] !== binding.toolCallId) mismatch();
  return { created: new Date(run.createdAt).getTime(), remove: () => workflows.deleteWorkflowRunById({
    workflowName, runId: binding.runId, storageVersion: run.storageVersion,
  }) };
}

async function marker(storage: LibSQLStore, b: Binding, messageId?: string) {
  const memory = await storage.getStore("memory");
  if (!memory) mismatch();
  const { messages } = messageId ? await memory.listMessagesById({ messageIds: [messageId] })
    : await memory.listMessages({ threadId: b.threadId, resourceId: b.resourceId, perPage: 16, includeTotal: false,
      orderBy: { field: "createdAt", direction: "DESC" } });
  const matches = messages.filter(m => m.role === "assistant" && m.threadId === b.threadId && m.resourceId === b.resourceId
    && (messageId ? m.id === messageId : Object.hasOwn(m.content.metadata?.pendingToolApprovals ?? {}, b.toolCallId)));
  const m = matches[0];
  if (matches.length !== 1 || !m) mismatch();
  const { pendingToolApprovals, ...metadata } = m.content.metadata ?? {};
  const approvals = pendingToolApprovals as Record<string, { runId: string; toolName: string; toolCallId: string; args: unknown }> | undefined;
  const calls = m.content.parts.filter(p => p.type === "tool-invocation");
  if (!approvals && !calls.length && messageId) return;
  const approval = approvals?.[b.toolCallId];
  const invocation = calls[0]?.toolInvocation;
  if (!approval || Object.keys(approvals!).length !== 1 || approval.runId !== b.runId || approval.toolName !== "bot_gitlab_write"
    || approval.toolCallId !== b.toolCallId || digestApproval(approval.args) !== b.argsDigest || calls.length !== 1
    || invocation?.state !== "call" || invocation.toolName !== approval.toolName || invocation.toolCallId !== b.toolCallId
    || digestApproval(invocation.args) !== b.argsDigest) mismatch();
  const parts = m.content.parts.filter(p => p.type !== "tool-invocation");
  return { messageId: m.id, remove: () => memory.saveMessages({ messages: [{ ...m, content: { ...m.content, parts, metadata } }] }) };
}

/** Before SQLite takes ownership no external state may change. Failed preflight stays live. */
export async function prepareRetirement(storage: LibSQLStore, binding: Binding): Promise<Retirement | undefined> {
  if (!binding.toolCallId || !binding.runId) return;
  try {
    const original = await marker(storage, binding);
    const runs = await Promise.all(layers.map((_, i) => layer(storage, binding, i)));
    if (original && runs.every(r => r && Number.isFinite(r.created))) {
      return { ...binding, messageId: original.messageId, created: runs.map(r => r!.created) };
    }
  } catch { /* Cannot prove exclusive ownership. */ }
}

/** Odd phases are durable intents, even phases prove absence. An unexplained disappearance is never success. */
export async function retireApproval(storage: LibSQLStore, b: Retirement, phase: number, save: (phase: number) => void) {
  const read = async (i: number) => {
    if (i === 2) return marker(storage, b, b.messageId);
    const run = await layer(storage, b, i);
    if (run && run.created !== b.created[i]) mismatch();
    return run;
  };
  for (let i = 0; i < 3; i++) {
    const entry = await read(i);
    const intent = 2 * i + 1;
    if (phase > intent) {
      if (entry) mismatch();
      continue;
    }
    if (phase < intent) {
      if (!entry) mismatch();
      save(intent);
    }
    if (entry) await entry.remove();
    if (await read(i)) mismatch();
    save(intent + 1);
  }
  for (let i = 0; i < 3; i++) if (await read(i)) mismatch();
}
