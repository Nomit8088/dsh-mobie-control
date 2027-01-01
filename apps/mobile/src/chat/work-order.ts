import type { BotWorkItem, BotWorkView } from '@dsh-mobile/protocol';

type Item = BotWorkItem & { entryRef?: string };
type Selection = { readonly viewRef: string; readonly ordinal: number };
export type WorkPosition = Selection & {
  readonly ref: string;
  readonly entryRef?: string;
  readonly fileOrdinal?: number;
};
export interface WorkOrder {
  readonly requestId: string;
  readonly threadId: string;
  readonly viewRef: string;
  readonly seq: number;
  readonly phase: BotWorkView['phase'];
  readonly tasks: readonly WorkPosition[];
  readonly files: readonly WorkPosition[];
}

// Only a rendered, protocol-validated snapshot can establish order. Keep no titles or facts.
export function workOrder(view: BotWorkView, previous?: WorkOrder | null): WorkOrder | null {
  if (!('items' in view) || !view.items.length) return null;
  const { requestId, threadId, viewRef, seq, phase, items } = view;
  if (previous && (previous.requestId !== requestId || previous.threadId !== threadId || previous.viewRef !== viewRef
    || previous.phase === 'final' || previous.seq + 1 !== seq || items.length < previous.tasks.length)) return null;

  const tasks: WorkPosition[] = [], files: WorkPosition[] = [];
  for (const [index, item] of items.entries()) {
    const { ref, entryRef, artifact } = item;
    const file = artifact === 'declared' || artifact === 'readable';
    const unique = entryRef && entryRef !== viewRef && !items.some(other => other.ref === entryRef
      || other.evidence.includes(entryRef) || other !== item && other.entryRef === entryRef);
    const position: WorkPosition = { viewRef, ordinal: index + 1, ref, ...(unique && { entryRef }),
      ...(file && { fileOrdinal: files.length + 1 }) };
    const old = previous?.tasks[index];
    if (old && (old.ref !== ref || old.entryRef !== position.entryRef || old.fileOrdinal !== position.fileOrdinal)) return null;
    tasks.push(position);
    if (file) files.push(position);
  }
  return { requestId, threadId, viewRef, seq, phase, tasks, files };
}

const numbers = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
const ordinals = [...numbers, '十', ...numbers.map(n => `十${n}`), '二十'];
const ordinalOf = (n: string) => /^\d+$/u.test(n) ? Number(n) : ordinals.indexOf(n) + 1;

/** The original owner still parses the complete instruction and decides whether it can open the item. */
export function planOrdinal(text: string) {
  const position = /^计划(?:里|中|的)?第([一二三四五六七八九十\d]+)项(?:先别做|暂缓|暂停)/u.exec(text.normalize('NFKC').replace(/[ \t]/gu, ''));
  if (position) return ordinalOf(position[1]!);
}

// A file number is local to the displayed file list. The wire always uses its original item position.
export function workSelection(order: WorkOrder | null | undefined, text: string): Selection | 'choose' | undefined {
  const input = text.normalize('NFKC');
  const positions = [...input.matchAll(/第\s*([零〇一二两三四五六七八九十百千\d]+)\s*(个\s*(?:文件|附件|文档)|份|项|个|件|条|张)/gu)];
  const last = positions.at(-1);
  if (!last) return undefined;
  if (!order || positions.length > 2) return 'choose';
  const prefix = input.slice(0, last.index);
  if (/(?:不是|不要|别查|排除|跳过)\s*$/u.test(prefix)) return 'choose';
  if (positions.length === 2) {
    const first = positions[0]!;
    const between = prefix.slice(first.index + first[0].length).replace(/[\s,。]/gu, '');
    const corrected = /^(?:不对)?(?:改问|改成|我说的是|应该是|不对是?)$/u.test(between)
      || /不是\s*$/u.test(input.slice(0, first.index)) && /^(?:而?是)?$/u.test(between);
    if (!corrected) return 'choose';
  }
  const n = last[1]!;
  const ordinal = ordinalOf(n);
  const rows = /份|文件|附件|文档/u.test(last[2]!) ? order.files : order.tasks;
  const row = rows[ordinal - 1];
  return row ? { viewRef: row.viewRef, ordinal: row.ordinal } : 'choose';
}

// The App's original-entry adapter must check the source coordinates and live grant for this action.
export interface WorkFileProof extends Selection {
  ref: string;
  entryRef: string;
  authorized: boolean;
  version: string;
  currentVersion: string;
  opened: boolean;
  readVersion?: string;
  complete?: boolean;
}

export function workFile(position: WorkPosition, item: Item, proof?: WorkFileProof): 'original' | 'viewable' | 'open' | 'read' {
  if (!position.fileOrdinal || !position.entryRef || item.ref !== position.ref || item.entryRef !== position.entryRef
    || item.artifact !== 'readable' || item.facts?.some(f => f.kind === 'pending')) return 'original';
  if (!proof) return 'viewable';
  if (proof.authorized !== true || proof.opened !== true || proof.viewRef !== position.viewRef || proof.ordinal !== position.ordinal
    || proof.ref !== position.ref || proof.entryRef !== position.entryRef || typeof proof.version !== 'string' || !proof.version.trim()
    || proof.currentVersion !== proof.version) return 'original';
  if (proof.readVersion === undefined && proof.complete === undefined) return 'open';
  const bodies = item.facts?.filter(f => f.kind === 'content');
  const body = bodies?.[0];
  return proof.complete === true && proof.readVersion === proof.version && bodies?.length === 1 && body?.text.trim()
    && body.evidence.length && body.evidence.every(e => item.evidence.includes(e)) ? 'read' : 'original';
}
