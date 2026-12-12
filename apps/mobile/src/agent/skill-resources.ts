/**
 * App channel of the Gateway Skill resource API (`/api/v1/app/resources/skills/{method}`): paths, the
 * capability header and strict response parsers. Request shapes come from `parseSkillRequest`; the
 * write results reuse the protocol receipt validator so the App never keeps its own copy of them.
 */
import {
  CAP_RESOURCES_V1,
  isBotSkillDescription,
  isBotSkillName,
  isBotSkillSlug,
  isPlatformAccountId,
  isSkillDigest,
  isSkillGrant,
  isSkillReceipt,
  isSkillResourceId,
  isSkillStatus,
  isSkillTarget,
  isSkillVersion,
  platformExact,
  platformInteger,
  type SkillRequestMap,
  type SkillResponseMap,
  type SkillSummary,
} from "@dsh-mobile/protocol";

export const SKILL_RESOURCES_HEADER = "x-cetus-resources";
export const SKILL_RESOURCES_HEADERS: Readonly<Record<string, string>> = { [SKILL_RESOURCES_HEADER]: CAP_RESOURCES_V1 };
export const APP_SKILL_RESOURCES_PATH = "/api/v1/app/resources/skills/";

/** Methods the App uses. Uploads, review and configuration stay in the management console. */
export type AppSkillMethod = "list" | "preview" | "rollback" | "remove" | "restore" | "track" | "status";
export type AppSkillCommitMethod = "rollback" | "remove" | "restore" | "track";
export type SkillResourceReply<T> = { readonly supported: true; readonly value: T } | { readonly supported: false };

type Check = (value: unknown) => boolean;
const oneOf = (...items: string[]): Check => v => typeof v === "string" && items.includes(v);
const id = (kind: Parameters<typeof isSkillResourceId>[1]): Check => v => isSkillResourceId(v, kind);
const bool: Check = v => typeof v === "boolean";
const list = (check: Check, max = 200): Check => v => Array.isArray(v) && v.length <= max && v.every(check);
const errorCode: Check = v => typeof v === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(v);

function exactWith(value: unknown, required: Record<string, Check>, optional: Record<string, Check>): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const present = Object.fromEntries(Object.entries(optional).filter(([key]) => Object.hasOwn(value, key)));
  return platformExact(value, { ...required, ...present });
}

const candidate: Check = v => exactWith(v, { candidateId: id("candidate"), state: oneOf("pending", "conflict"), version: isSkillVersion },
  { baseReleaseId: id("release") });
const install: Check = v => exactWith(v, {
  target: isSkillTarget, desiredRevision: platformInteger,
  state: oneOf("pending", "deferred", "applied", "failed", "unknown", "removed", "revoked", "conflict"),
}, {
  desiredReleaseId: id("release"), desiredVersion: isSkillVersion, action: oneOf("install", "rollback", "remove"),
  appliedReleaseId: id("release"), appliedVersion: isSkillVersion, appliedRevision: platformInteger, observedDigest: isSkillDigest, error: errorCode,
});
const release: Check = v => platformExact(v, { releaseId: id("release"), version: isSkillVersion, createdAt: platformInteger });
const upstream: Check = v => platformExact(v, { state: oneOf("current", "available", "ignored"), releaseId: id("release"), version: isSkillVersion, modified: bool })
  || platformExact(v, { state: oneOf("unavailable"), modified: bool });
const removal: Check = v => exactWith(v, { mode: oneOf("local", "retire"), revision: platformInteger, removedAt: platformInteger },
  { target: isSkillTarget, restoredAt: platformInteger, restoreRevision: platformInteger });

function isSkillSummary(v: unknown): v is SkillSummary {
  return exactWith(v, {
    slug: isBotSkillSlug, name: isBotSkillName, description: isBotSkillDescription,
    ownerKind: oneOf("builtin", "shared", "personal"), ownerId: x => x === "platform" || isPlatformAccountId(x),
    skillId: id("skill"), revision: platformInteger, publishMode: oneOf("confirm", "auto"),
  }, {
    role: oneOf("use", "suggest", "maintain"), candidates: list(candidate), currentReleaseId: id("release"),
    upstreamId: id("skill"), baseReleaseId: id("release"), currentVersion: isSkillVersion, grants: list(isSkillGrant, 500),
    targets: list(isSkillTarget, 500), installs: list(install, 500), retiredRevision: platformInteger, canFork: bool,
    releases: list(release, 50), upstream, removals: list(removal, 50),
  });
}

export function parseSkillListResponse(value: unknown): SkillResponseMap["list"] | null {
  return exactWith(value, { items: list(isSkillSummary, 50) }, { nextCursor: x => typeof x === "string" && /^[A-Za-z0-9_-]{1,512}$/.test(x) })
    ? value as SkillResponseMap["list"] : null;
}

/** True when every item carries the P1-F lifecycle fields that a newer Gateway always returns. */
export function skillListHasLifecycle(items: readonly SkillSummary[]): boolean {
  return items.every(item => Array.isArray(item.removals) && typeof item.canFork === "boolean");
}

const ZERO_DIGEST = "0".repeat(64);

export function parseSkillResult<M extends AppSkillMethod>(method: M, request: SkillRequestMap[M], value: unknown): SkillResponseMap[M] | null {
  if (method === "list") return parseSkillListResponse(value) as SkillResponseMap[M] | null;
  if (method === "status") return isSkillStatus(value, request as SkillRequestMap["status"]) ? value as SkillResponseMap[M] : null;
  // A receipt wraps the exact write result; its other fields are synthetic and only satisfy the shape.
  const operationId = (request as { operationId: string }).operationId;
  return isSkillReceipt({ method, operationId, parameterDigest: ZERO_DIGEST, result: value }) ? value as SkillResponseMap[M] : null;
}
