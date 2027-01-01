import type { DshObserveRecord } from './bot-dsh.ts';
import { platformExact, platformInteger } from './platform.ts';

/** This contract covers creation and immediate readback only. No present, download or live file access. */
export function parseTextCreation(text: string) {
  const match = /^(?:(?:用普通派发[，,])?(?:请|帮我)?在「([\p{L}\p{N} _.-]{1,64})」(?:项目|工作区)(?:执行|派发)任务[：:] *)?((?:新建|创建)(?:文件)?「([\p{L}\p{N}][\p{L}\p{N}_-]{0,63}\.(?:txt|md))」[，,]内容为「([^「」\p{C}\p{Zl}\p{Zp}]{1,160})」[，,](?:并|再)读回核对(?:全文)?。?)$/u.exec(text);
  if (!match || !match[4]!.trim() || /\.\.\. \(line truncated to \d+ chars\)$/u.test(match[4]!)) return;
  return { workspace: match[1], instruction: match[2]!, name: match[3]!, line: match[4]! };
}

export interface DshWorkSettlement {
  kind: 'text-created-and-checked';
  writeSeq: number;
  readSeq: number;
  proof: string;
}

export function isDshWorkSettlement(value: unknown): value is DshWorkSettlement {
  const seq = (v: unknown) => platformInteger(v) && Number(v) > 0;
  return platformExact(value, { kind: v => v === 'text-created-and-checked', writeSeq: seq, readSeq: seq,
    proof: v => typeof v === 'string' && /^[a-f0-9]{64}$/u.test(v) })
    && (value as DshWorkSettlement).writeSeq + 1 < (value as DshWorkSettlement).readSeq;
}

/** Correlate two durable successful tool receipts inside the authenticated observation, without disclosing text or paths. */
export function textCreationProof(record: DshObserveRecord, instructionDigest: string, writeSeq: number, readSeq: number,
  digest: (value: string) => string): DshWorkSettlement {
  const kind = 'text-created-and-checked';
  const { sourceId, requestId, runId, revision, at } = record;
  return { kind, writeSeq, readSeq, proof: digest(JSON.stringify([kind, sourceId, requestId, runId, revision, at, instructionDigest, writeSeq, readSeq])) };
}
