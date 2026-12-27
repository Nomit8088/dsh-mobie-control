import { isAccountId, isBotId } from "./bot-contracts.js";
import { isSha256Hex } from "./bot-fields.js";
import { isKnowledgeWritePath, isKnowledgeWriteText, isBotKnowledgeBranch as branch, isBotKnowledgeCommit as commit } from "./bot-knowledge.js";
import { isBotSpaceId } from "./bot-spaces.js";
import { platformParseData } from "./platform-data.js";
import { platformExact } from "./platform.js";
export function knowledgeHostLeaseMethod(action) {
    return action === "status" || action === "receipt" ? "dispatch/inspect" : "dispatch/send";
}
export function parseKnowledgeHostRequest(raw) {
    return platformParseData(raw, value => {
        if (!value || typeof value !== "object")
            return false;
        const target = { accountId: isAccountId, botId: isBotId, spaceId: isBotSpaceId, libraryId: isBotSpaceId,
            remoteHash: isSha256Hex, branch, ...(Object.hasOwn(value, "notesSubdir") ? { notesSubdir: isKnowledgeWritePath } : {}) };
        if (platformExact(value, { ...target, action: v => v === "status" }))
            return true;
        if (platformExact(value, { ...target, action: v => v === "pull", baseVersion: commit }))
            return true;
        if (!platformExact(value, { ...target, action: v => v === "prepare" || v === "confirm" || v === "receipt",
            operationId: isBotSpaceId, baseVersion: commit, ref: v => isKnowledgeWritePath(v) && /\.md$/iu.test(v), text: isKnowledgeWriteText,
        }))
            return false;
        const change = value;
        return !change.notesSubdir || change.ref.startsWith(`${change.notesSubdir}/`);
    });
}
export function parseKnowledgeHostReply(raw) {
    return platformParseData(raw, value => platformExact(value, { state: v => v === "clean" || v === "dirty", commit })
        || platformExact(value, { state: v => v === "clean" || v === "dirty", commit, remoteCommit: commit })
        || platformExact(value, { state: v => v === "ready" || v === "pushed" || v === "pulled", commit })
        || platformExact(value, { state: v => v === "conflict" || v === "failed" || v === "unknown" }));
}
