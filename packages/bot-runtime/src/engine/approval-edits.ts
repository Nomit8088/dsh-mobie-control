import { BotError, type BotPrivateEdit } from "@dsh-mobile/protocol";
import type { ConnectorPreparedApproval, StageApproval } from "../capabilities/google-writes.ts";
import { gitlabWriteToolInputSchema } from "../gitlab-api.ts";
import type { BotConfirmationRow } from "../ledger.ts";
import { digestApproval } from "../pending-action.ts";

export interface LiveEditor {
  args: Record<string, unknown>;
  preview: (args: Record<string, unknown>) => Record<string, unknown>;
  prepare?: (args: unknown, call: string, stage: StageApproval) => Promise<ConnectorPreparedApproval>;
  check: (row: BotConfirmationRow) => void;
  commit: (row: BotConfirmationRow, args: Record<string, unknown>, binding?: Record<string, unknown>) => void;
}

// Only expose actual content fields of the original action. Never accept operation, identity,
// notification policy, project, destination folder, instance, or conditional-write keys.
export function editableFields(tool: string, input: Record<string, unknown>, preview?: Record<string, unknown>): BotPrivateEdit[] {
  const args = tool === "bot_gitlab_write" ? input.request as Record<string, unknown> : input;
  if (!args) return [];
  let keys: BotPrivateEdit["key"][] = [];
  if ((tool === "bot_google_gmail_write" || tool === "bot_mail_write") && (args.action === "send" || args.action === "create_draft")) {
    keys = ["to", "cc", "bcc", "subject", "body"];
  } else if (tool === "bot_google_calendar_write" && (args.action === "create_event" || args.action === "update_event")) {
    const [start, end] = typeof preview?.修改后时间 === "string" ? preview.修改后时间.split(" ~ ") : [];
    const attendees = Array.isArray(args.attendees) ? args.attendees.join(", ") : preview?.参会人;
    const values = { summary: args.summary ?? preview?.修改后标题, start: args.start ?? start, end: args.end ?? end,
      attendees: attendees === "无" ? "" : attendees, location: args.location, description: args.description };
    return (Object.keys(values) as (keyof typeof values)[]).flatMap(key => typeof values[key] === "string" ? [{ key, value: values[key] }] : []);
  } else if (tool === "bot_google_drive_write" && args.action === "create_file") keys = ["name", "content"];
  else if (tool === "bot_gitlab_write") keys = ["title", "description", "body"];
  return keys.flatMap(key => typeof args[key] === "string" ? [{ key, value: args[key] }] : []);
}

export async function stageLiveEdit(editor: LiveEditor, original: BotConfirmationRow, changes: BotPrivateEdit[]) {
  const { toolName, toolCallId } = original;
  const patch = Object.fromEntries(changes.map(({ key, value }) => [key, key === "attendees"
    ? value.trim() ? value.split(/[,，]/).map(address => address.trim()) : [] : value]));
  const gitlab = toolName === "bot_gitlab_write";
  const args = gitlab ? { request: { ...editor.args.request as Record<string, unknown>, ...patch } } : { ...editor.args, ...patch };
  let prepared: ConnectorPreparedApproval | undefined;
  let install: (() => void) | undefined;
  if (gitlab) {
    if (!gitlabWriteToolInputSchema.safeParse(args).success) throw new BotError("protocol/args-invalid");
  } else {
    prepared = await editor.prepare?.(args, toolCallId, commit => { install = commit; });
    if (!prepared || !install) throw new BotError("private/stale");
  }
  const row = { ...original, argsDigest: digestApproval(args, prepared?.binding), title: prepared?.title ?? original.title,
    summary: prepared?.summary ?? original.summary, argsPreview: prepared?.preview ?? editor.preview(args) };
  return { row, args, prepared, commit: () => { install?.(); editor.args = args; editor.commit(row, args, prepared?.binding); } };
}

export interface RevisedInput {
  original: string; tool: string; args: Record<string, unknown>; binding?: Record<string, unknown>; digest: string;
}

/** Mastra resumes the original call. Swap in only the exact revision that won manual approval. */
export function approvedInput(revised: Map<string, RevisedInput>, call: string, tool: string, original: unknown): unknown {
  const entry = revised.get(call);
  if (!entry) return original;
  if (entry.tool !== tool || entry.original !== digestApproval(original) || entry.digest !== digestApproval(entry.args, entry.binding)) {
    throw new BotError("confirm/mismatch");
  }
  revised.delete(call);
  return entry.args;
}
