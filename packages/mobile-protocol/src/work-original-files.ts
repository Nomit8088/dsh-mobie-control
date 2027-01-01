import { parseDshConfigInspectArgs, type DshConfigInspectFile } from './bot-dispatch-config.ts';
import { DEFAULT_LIMITS } from './constants.ts';
import { platformParseData } from './platform-data.ts';
import { platformExact, platformInteger } from './platform.ts';
import { classifyBotTaskExportName } from './task-wire.ts';

/** A query identifies the original dispatch. Only the host resolves its declarations. */
export interface DshOriginalFilesArgs {
  schemaVersion: 1;
  dispatchId: string;
  attemptId: string;
  sendRequestId: string;
  sessionId: string;
  runId: string;
  revision: number;
  instructionDigest: string;
  purpose: 'list' | 'duplicates' | 'records' | 'conclusion';
}

export interface DshOriginalFilesReply {
  request: DshOriginalFilesArgs;
  files: (DshConfigInspectFile & { version: string; bytes: number; sha256: string })[];
  result: { kind: 'list' }
    | { kind: 'duplicates'; rows: number; duplicates: number }
    | { kind: 'records'; scope: 'presented'; count: 0 }
    | { kind: 'conclusion'; digest: string };
}

const digest = (x: unknown) => typeof x === 'string' && /^[a-f0-9]{64}$/u.test(x);
function request(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const { purpose, revision, instructionDigest, runId, ...base } = value as DshOriginalFilesArgs;
  return Object.keys(base).length === 5 && !!base.sessionId && !!parseDshConfigInspectArgs(base)
    && digest(runId) && digest(instructionDigest) && platformInteger(revision) && revision > 0
    && ['list', 'duplicates', 'records', 'conclusion'].includes(purpose);
}

export function parseDshOriginalFilesArgs(value: unknown): DshOriginalFilesArgs | null {
  return platformParseData(value, request);
}

export function isOriginalFileName(x: unknown): x is string {
  return typeof x === 'string' && /^[\p{L}\p{N}_-][\p{L}\p{N}_. -]{0,240}\.(?:csv|md|txt)$/iu.test(x)
    && 'mime' in classifyBotTaskExportName(x);
}

function file(value: unknown) {
  return platformExact(value, { seq: platformInteger, index: platformInteger, version: digest, sha256: digest,
    name: isOriginalFileName,
    bytes: x => typeof x === 'number' && x > 0 && x <= DEFAULT_LIMITS.fileReadChunkBytes });
}

export function parseDshOriginalFilesReply(value: unknown): DshOriginalFilesReply | null {
  return platformParseData(value, raw => {
    if (!platformExact(raw, { request, files: x => Array.isArray(x) && x.length >= 1 && x.length <= 2 && x.every(file),
      result: x => !!x && typeof x === 'object' })) return false;
    const { request: args, files, result } = raw as DshOriginalFilesReply;
    if (args.purpose !== result.kind || files.filter(f => /\.csv$/iu.test(f.name)).length !== 1
      || files.some((f, i) => i > 0 && (f.seq < files[i - 1].seq || f.seq === files[i - 1].seq && f.index <= files[i - 1].index))) return false;
    const kind = (x: unknown) => x === args.purpose;
    switch (result.kind) {
      case 'list': return platformExact(result, { kind });
      case 'conclusion': return files.length === 2 && platformExact(result, { kind, digest });
      case 'records': return files.length === 1 && platformExact(result, { kind, scope: x => x === 'presented', count: x => x === 0 });
      case 'duplicates': return platformExact(result, { kind, rows: platformInteger, duplicates: platformInteger })
        && result.rows > result.duplicates && result.rows < files.find(f => /\.csv$/iu.test(f.name))!.bytes;
      default: return false;
    }
  });
}
