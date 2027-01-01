import type { BotAttachmentRef, DispatchPlan, DispatchWireTask } from "@dsh-mobile/protocol";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { BotStore } from "../store/bot-store.ts";
import type { PlatformBusinessStore } from "../store/platform-business.ts";
import type { PlatformBusinessState } from "../store/platform-business/types.ts";
import { dispatchFiles, type PrivateDispatchController } from "../store/private-dispatch.ts";
import { parseDelimited } from "../preview/viewer/delimited.ts";
import { inferAttachmentMimeType, privateAttachmentLimits } from "./private-attachments.ts";
import { encodeQuotes } from "./quote-cards.ts";

export type OutcomeFile = { task: DispatchWireTask; ref: string; name: string };
export type OutcomeCoord = { hostId: string; sessionId: string; seq: number; index: number; name: string };
export type OutcomeVersion = OutcomeCoord & { version: string; key: string };
type VersionPin = Pick<OutcomeVersion, "key">;
export type OutcomeBytes = NonNullable<PlatformBusinessState["fileBytes"]>;
export type OutcomeMode = "solo" | "pair" | "slide";
export type OpenedOutcome = { entry: OutcomeFile; source: OutcomeVersion; file: OutcomeBytes; current(): boolean };

/** Local navigation only. Authority stays with private/resolve and the selected host session. */
export interface OutcomeRequest {
  entry: OutcomeFile;
  entries: readonly OutcomeFile[];
  versions: ReadonlyMap<OutcomeFile, VersionPin>;
  revise?: boolean;
  historical: boolean;
  remember(opened: OpenedOutcome): void;
  invalidate(): void;
  accept(): boolean;
  cancel(): void;
  mode: OutcomeMode;
  companion?: OpenedOutcome;
  open(entry: OutcomeFile, mode?: OutcomeMode, companion?: OpenedOutcome): void;
  list(): void;
  task(): void;
  dismiss(): void;
}

export function outcomeEntries(tasks: readonly DispatchWireTask[], plan?: DispatchPlan): OutcomeFile[] {
  const first = tasks[0]?.source;
  if (plan && (plan.turnId !== first?.turnId || tasks.some(task => !plan.items.some(item =>
    item.state === "submitted" && item.attemptId === task.attemptId && item.dispatchId === task.dispatchId)))) return [];
  if (!first || tasks.some(({ source }) => source.threadId !== first.threadId || source.spaceId !== first.spaceId ||
    source.contextId !== first.contextId || source.turnId !== first.turnId || (!plan && source.requestId !== first.requestId))) return [];
  const seen = new Set<string>();
  return tasks.flatMap(task => dispatchFiles(task).flatMap(({ ref, name }) => {
    const key = JSON.stringify([task.dispatchId, task.attemptId, task.runId, ref]);
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ task, ref, name }];
  }));
}

export function currentOutcome(controller: PrivateDispatchController, entry: OutcomeFile) {
  const task = controller.getSnapshot().tasks[entry.task.attemptId];
  return task === entry.task && dispatchFiles(task).some(f => f.ref === entry.ref && f.name === entry.name);
}

export async function resolveOutcomeTarget(controller: PrivateDispatchController, entry: OutcomeFile, source: OutcomeVersion, current: () => boolean) {
  const stale = () => new Error("任务或文件已变化，请重新打开原文件");
  if (!current() || !currentOutcome(controller, entry)) throw stale();
  const checked = await controller.resolveFileTarget(entry.task.dispatchId, entry.task.attemptId, entry.ref, current);
  if (!checked?.current() || checked.res.seq !== source.seq || checked.res.index !== source.index ||
    checked.res.hostId !== source.hostId || checked.res.sessionId !== source.sessionId || checked.res.name !== source.name) throw stale();
  return checked;
}

/** Only the acknowledged turn of a user-initiated revision links two deliveries. Never infer lineage from chat text. */
const revisions = new WeakMap<DispatchWireTask, { nextTurnKey: string; ref: string; source: VersionPin; scope?: string | undefined }>();
const digest = (...parts: unknown[]) => bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(parts))));
function originKey({ task, ref, name }: OutcomeFile) {
  const { threadId, spaceId, contextId, turnId, requestId } = task.source;
  return digest(threadId, spaceId, contextId, turnId, requestId, task.dispatchId, task.attemptId, task.runId,
    task.target.workspaceId, task.target.hostId, task.boundSessionId, ref, name);
}

export async function restoreOutcomeHistory(controller: PrivateDispatchController, task: DispatchWireTask) {
  const journal = controller.outcomeJournal?.();
  if (!journal) return false;
  const { threadId, spaceId, contextId } = task.source;
  const rows = await journal.requests.readOutcomes(journal.owner.scope, threadId);
  const { tasks } = controller.getSnapshot();
  if (!rows.length || controller.outcomeJournal()?.owner.scope !== journal.owner.scope || tasks[task.attemptId] !== task) return false;
  const pins = new Map(rows.map(row => [row.origin.requestId, row]));
  let changed = false;
  for (const candidate of Object.values(tasks)) {
    if (revisions.has(candidate) || candidate.source.threadId !== threadId || candidate.source.spaceId !== spaceId ||
      candidate.source.contextId !== contextId) continue;
    for (const entry of outcomeEntries([candidate])) {
      const row = pins.get(originKey(entry));
      if (!row) continue;
      revisions.set(candidate, { ref: entry.ref, source: { key: row.versionKey }, nextTurnKey: row.nextTurnKey, scope: journal.owner.scope });
      changed = true;
      break;
    }
  }
  return changed;
}

export function canReviseOutcome(controller: PrivateDispatchController, entry: OutcomeFile) {
  return currentOutcome(controller, entry) && !revisions.has(entry.task);
}

export function outcomeRevision(controller: PrivateDispatchController, entry: OutcomeFile, source: OutcomeVersion,
  verify: (value: OutcomeVersion) => Promise<void>) {
  const journal = controller.outcomeJournal?.();
  const current = () => canReviseOutcome(controller, entry) && (!controller.outcomeJournal ||
    !!journal && controller.outcomeJournal()?.owner.scope === journal.owner.scope);
  return {
    current,
    async verify() {
      try {
        const target = await resolveOutcomeTarget(controller, entry, source, current);
        if (!target.current()) return false;
        await verify(source);
        return target.current();
      } catch { return false; }
    },
    link(turnId: string) {
      if (!current() || !turnId || entry.task.source.turnId === turnId) return;
      const nextTurnKey = digest(turnId);
      revisions.set(entry.task, { nextTurnKey, ref: entry.ref, source: { key: source.key }, scope: journal?.owner.scope });
      if (journal) void journal.requests.recordOutcome(journal.owner, entry.task.source.threadId, originKey(entry), source.key,
        nextTurnKey).catch(() => {});
    },
  };
}

export function outcomeHistory(controller: PrivateDispatchController, task: DispatchWireTask) {
  const byTurn = new Map<string, { entry: OutcomeFile; source: VersionPin }>();
  const scope = controller.outcomeJournal?.()?.owner.scope;
  for (const candidate of Object.values(controller.getSnapshot().tasks)) {
    const revision = revisions.get(candidate);
    if (!revision || revision.scope !== scope || candidate.source.threadId !== task.source.threadId || candidate.source.spaceId !== task.source.spaceId ||
        candidate.source.contextId !== task.source.contextId) continue;
    const entry = outcomeEntries([candidate]).find(e => e.ref === revision.ref);
    if (!entry || byTurn.has(revision.nextTurnKey)) return [];
    byTurn.set(revision.nextTurnKey, { entry, source: revision.source });
  }
  const history = [];
  let previous = byTurn.get(digest(task.source.turnId));
  while (previous) {
    history.push(previous);
    if (history.length > byTurn.size) return [];
    previous = byTurn.get(digest(previous.entry.task.source.turnId));
  }
  return history;
}

/** Only label an explicitly named before/after pair in a single run. Names never resolve the reads. */
export function outcomePair(entries: readonly OutcomeFile[], selected?: OutcomeFile): [OutcomeFile, OutcomeFile] | undefined {
  const groups = new Map<string, [OutcomeFile[], OutcomeFile[]]>();
  for (const entry of entries) {
    const m = /^(.*?)(修改前|修改后|改前|改后|before|after)([^/\\]*)\.(png|jpe?g|webp)$/iu.exec(entry.name);
    if (!m) continue;
    const { task } = entry;
    const id = JSON.stringify([task.target.hostId, task.boundSessionId, task.dispatchId, task.attemptId, task.runId, m[1], m[3]]);
    const group = groups.get(id) ?? [[], []];
    group[/^(修改前|改前|before)$/iu.test(m[2]!) ? 0 : 1].push(entry);
    groups.set(id, group);
  }
  for (const [before, after] of groups.values()) {
    if (before.length === 1 && after.length === 1 && (!selected || selected === before[0] || selected === after[0])) return [before[0]!, after[0]!];
  }
}

export function bindOutcome(entry: OutcomeFile, coord: OutcomeCoord, file: Pick<OutcomeBytes, "name" | "sourceVersion" | "target">,
  prior?: VersionPin): OutcomeVersion {
  const { task, name, ref } = entry;
  const { hostId, sessionId, seq, index } = coord;
  if (task.target.hostId !== hostId || !task.runId || task.boundSessionId !== sessionId || !sessionId || !file.sourceVersion ||
    !Number.isSafeInteger(seq) || seq < 0 || !Number.isSafeInteger(index) || index < 0 || file.target?.seq !== seq || file.target?.index !== index ||
    file.name !== name || coord.name !== name || !dispatchFiles(task).some(f => f.ref === ref && f.name === name)) {
    throw new Error("交付文件待核实，请返回原任务");
  }
  const key = digest(originKey(entry), seq, index, file.sourceVersion);
  if (prior && prior.key !== key) throw new Error("文件版本已变化，请返回原任务核对");
  return { hostId, sessionId, seq, index, name, version: file.sourceVersion, key };
}

export function outcomeLabel(entry: OutcomeFile, source: VersionPin) {
  return `${entry.name} · ${entry.task.hostName} · 版本 ${source.key.slice(0, 8)}`;
}

// SAF backgrounds Android and retires the viewer. Hold no bytes across the picker, then resolve and read again.
export async function saveOutcome(store: BotStore, business: PlatformBusinessStore, entry: OutcomeFile, source: OutcomeVersion,
  current: () => boolean, pick: () => Promise<((file: OutcomeBytes, current: () => boolean) => void | Promise<void>) | null>) {
  const { context, connectionSerial } = store.getSnapshot().active ?? {};
  const scope = store.privateDraftScope();
  const host = business.getSnapshot().active;
  const { attemptId } = entry.task;
  const allowed = () => {
    const bot = store.getSnapshot().active, state = business.getSnapshot();
    return current() && !!scope && scope === store.privateDraftScope() && !!context && bot?.context === context &&
      bot.connectionSerial === connectionSerial && store.isCurrentDshConnection(context) &&
      entry.task.source.threadId === (bot.activeThreadId ?? context.threadId) && bot.dshAccess?.hosts.has(source.hostId) !== false &&
      !!host && !!state.active && host.hostId === source.hostId && state.active.hostId === host.hostId &&
      state.active.bindingId === host.bindingId && state.active.registrationId === host.registrationId &&
      state.active.connectionGeneration === host.connectionGeneration && state.sessionId === source.sessionId && !state.accessLost;
  };
  const stale = () => new Error("访问权限或文件版本已变化，请重新打开原文件");
  if (!allowed() || !currentOutcome(store.privateDispatch, entry)) throw stale();
  const write = await pick();
  if (!write) return false;
  if (!allowed()) throw stale();
  const task = store.privateDispatch.getSnapshot().tasks[attemptId];
  const candidate = task && { ...entry, task };
  if (!candidate || !currentOutcome(store.privateDispatch, candidate) || originKey(candidate) !== originKey(entry)) throw stale();
  const checked = await resolveOutcomeTarget(store.privateDispatch, candidate, source, allowed);
  if (!checked.current()) throw stale();
  await business.verifyFileVersion(source);
  if (!checked.current()) throw stale();
  await business.readFile({ seq: source.seq, index: source.index }, "download", { current: checked.current,
    checkSource: value => bindOutcome(candidate, checked.res, value, source) });
  const file = business.getSnapshot().fileBytes;
  if (!file || file.target?.seq !== source.seq || file.target.index !== source.index) throw stale();
  try {
    if (!checked.current()) throw stale();
    bindOutcome(candidate, checked.res, file, source);
    await business.verifyFileVersion(source);
    if (!checked.current() || business.getSnapshot().fileBytes !== file) throw stale();
    await write(file, () => checked.current() && business.getSnapshot().fileBytes === file);
    return true;
  } finally {
    if (business.getSnapshot().fileBytes === file) business.closeFile();
  }
}

export type OutcomeSelection = { key: string; text: string };
export function selectOutcome(source: OutcomeVersion, value: string): OutcomeSelection | undefined {
  const text = value.trim().slice(0, 500).replace(/[\ud800-\udbff]$/, "");
  if (text && !/[\p{Cs}\x00]/u.test(text)) return { key: source.key, text };
}

/** The full viewer remains available for large files and formats requiring a worker. */
export function outcomeRows(file: OutcomeBytes) {
  if (file.bytes.byteLength > 512 * 1024 || !/\.(csv|tsv|patch|diff)$/iu.test(file.name)) return;
  try {
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(file.bytes);
    const table = /\.[ct]sv$/iu.test(file.name);
    const rows = table ? parseDelimited(raw, /\.tsv$/iu.test(file.name) ? "\t" : ",") : raw.split(/\r?\n/u).map(line => [line]);
    if (rows.length > 5000 || rows.some(row => row.length > 64 || row.some(value => value.length > 4096))) return;
    return { table, rows: rows.map((cells, index) => ({ cells, index, label: cells.join(" · ") })) };
  } catch { return; }
}

/** A selection must never fall back to uploading the full file, even on a stale tap. */
export async function askOutcome(store: BotStore, inputs: readonly OpenedOutcome[], question: string,
  selection: OutcomeSelection | undefined, verify: (source: OutcomeVersion) => Promise<void>, signal: AbortSignal) {
  const active = store.getSnapshot().active;
  const context = active?.context, serial = active?.connectionSerial;
  const expectedScope = store.privateDraftScope();
  const first = inputs[0];
  const current = () => {
    const now = store.getSnapshot().active;
    return !signal.aborted && !!context && now?.context === context && now.connectionSerial === serial &&
      store.privateDraftScope() === expectedScope && !store.knowledge.getSnapshot().reference &&
      inputs.every(({ entry, current }) => current() && currentOutcome(store.privateDispatch, entry) &&
        entry.task.source.threadId === (now.activeThreadId ?? context.threadId) && now.dshAccess?.hosts.has(entry.task.target.hostId));
  };
  const check = () => { if (!current()) throw new Error("访问权限或文件已变化，请返回原任务"); };
  if (!first || !expectedScope || !active || !question.trim() || inputs.length > 2 ||
    (inputs.length > 1 && !outcomePair(inputs.map(i => i.entry))) || (selection && (inputs.length !== 1 || selection.key !== first.source.key ||
    selectOutcome(first.source, selection.text)?.text !== selection.text))) throw new Error("请重新核对文件和选段");
  const attachments: BotAttachmentRef[] = [];
  for (const item of inputs) {
    const { file, source, entry } = item;
    check();
    bindOutcome(entry, source, file, source);
    await verify(source);
    check();
    if (selection) continue;
    const limits = privateAttachmentLimits(active);
    const mimeType = file.derived ? "application/pdf" : inferAttachmentMimeType(file.name) ??
      (file.mode === "code" || file.mode === "html" ? "text/plain" : undefined);
    if (!limits || !file.bytes.length || file.bytes.length > limits.maxBytes || !mimeType || !active.attachmentMimeTypes?.some(t => t === mimeType)) {
      throw new Error("当前 Bot 无法读取该文件，请选段提问");
    }
    if (mimeType.startsWith("image/") && !active.imageModels.some(id => id === (active.selectedModel ?? active.context?.chatFeatures?.defaultModel))) {
      throw new Error("请选择支持图片的模型");
    }
    const fileName = file.derived ? `${file.name}.pdf` : file.name;
    const ref = await store.uploadAttachment({ fileName, mimeType, bytes: file.bytes, signal });
    check();
    if (ref.sha256 !== bytesToHex(sha256(file.bytes)) || ref.bytes !== file.bytes.length || ref.mimeType !== mimeType) throw new Error("附件版本校验失败");
    attachments.push(ref);
  }
  for (const item of inputs) { check(); await verify(item.source); }
  check();
  const quote = inputs.map(({ entry, source }) => `${outcomeLabel(entry, source)} · 原任务 ${entry.task.attemptId}`).join("\n");
  const body = encodeQuotes(`${selection ? "只根据“选段”下一行起的正文回答，不读取其他内容。文件名、版本和任务号仅供定位，请勿复述。" : "仅根据本次所附版本回答。"}\n${question.trim()}`,
    [{ kind: "assistant", text: selection ? `${quote} · 选段\n${selection.text}` : quote }]);
  const result = await store.sendMessage(body, { expectedScope, ...(serial !== undefined && { expectedConnectionSerial: serial }),
    attachments, outcomeCurrent: current });
  if (!result.ok) throw new Error(result.message);
}
