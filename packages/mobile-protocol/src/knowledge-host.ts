import { isAccountId, isBotId } from "./bot-contracts.ts";
import { isSha256Hex } from "./bot-fields.ts";
import { isKnowledgeWritePath, isKnowledgeWriteText, isBotKnowledgeBranch as branch, isBotKnowledgeCommit as commit } from "./bot-knowledge.ts";
import { isBotSpaceId } from "./bot-spaces.ts";
import { platformParseData } from "./platform-data.ts";
import { platformExact } from "./platform.ts";

/** Only the pinned Bridge knows the physical root and its Git credentials. */
export interface KnowledgeHostTarget {
  readonly accountId: string;
  readonly botId: string;
  readonly spaceId: string;
  readonly libraryId: string;
  readonly remoteHash: string;
  readonly branch: string;
  readonly notesSubdir?: string;
}
export type KnowledgeHostRequest = KnowledgeHostTarget & ({ readonly action: "status" }
  | { readonly action: "pull"; readonly baseVersion: string } | {
  readonly action: "prepare" | "confirm" | "receipt";
  readonly operationId: string;
  readonly ref: string;
  readonly text: string;
  readonly baseVersion: string;
});
export type KnowledgeHostReply =
  | { readonly state: "clean" | "dirty"; readonly commit: string; readonly remoteCommit?: string }
  | { readonly state: "ready" | "pushed" | "pulled"; readonly commit: string; readonly remoteCommit?: never }
  | { readonly state: "conflict" | "failed" | "unknown"; readonly commit?: never; readonly remoteCommit?: never };

export function knowledgeHostLeaseMethod(action: KnowledgeHostRequest["action"]) {
  return action === "status" || action === "receipt" ? "dispatch/inspect" : "dispatch/send";
}

export function parseKnowledgeHostRequest(raw: unknown): KnowledgeHostRequest | null {
  return platformParseData<KnowledgeHostRequest>(raw, value => {
    if (!value || typeof value !== "object") return false;
    const target = { accountId: isAccountId, botId: isBotId, spaceId: isBotSpaceId, libraryId: isBotSpaceId,
      remoteHash: isSha256Hex, branch, ...(Object.hasOwn(value, "notesSubdir") ? { notesSubdir: isKnowledgeWritePath } : {}) };
    if (platformExact(value, { ...target, action: v => v === "status" })) return true;
    if (platformExact(value, { ...target, action: v => v === "pull", baseVersion: commit })) return true;
    if (!platformExact(value, { ...target, action: v => v === "prepare" || v === "confirm" || v === "receipt",
      operationId: isBotSpaceId, baseVersion: commit, ref: v => isKnowledgeWritePath(v) && /\.md$/iu.test(v), text: isKnowledgeWriteText,
    })) return false;
    const change = value as { ref: string; notesSubdir?: string };
    return !change.notesSubdir || change.ref.startsWith(`${change.notesSubdir}/`);
  });
}

export function parseKnowledgeHostReply(raw: unknown): KnowledgeHostReply | null {
  return platformParseData<KnowledgeHostReply>(raw, value =>
    platformExact(value, { state: v => v === "clean" || v === "dirty", commit })
    || platformExact(value, { state: v => v === "clean" || v === "dirty", commit, remoteCommit: commit })
    || platformExact(value, { state: v => v === "ready" || v === "pushed" || v === "pulled", commit })
    || platformExact(value, { state: v => v === "conflict" || v === "failed" || v === "unknown" }));
}
