/**
 * App channel of the Gateway Skill resource API (`/api/v1/app/resources/skills/{method}`): paths, the
 * capability header and strict response parsers. Request and response shapes come from the protocol
 * validators (`parseSkillRequest`, `isSkillListResponse`, `isSkillWriteResult`), never from an App copy.
 */
import {
  CAP_RESOURCES_V1,
  CAP_SKILL_LIBRARY_V1,
  SKILL_LIBRARY_HEADER,
  isSkillListResponse,
  isSkillStatus,
  isSkillWriteResult,
  type SkillRequestMap,
  type SkillResponseMap,
  type SkillSummary,
} from "@dsh-mobile/protocol";

export const SKILL_RESOURCES_HEADER = "x-cetus-resources";
export const SKILL_RESOURCES_HEADERS: Readonly<Record<string, string>> = { [SKILL_RESOURCES_HEADER]: CAP_RESOURCES_V1 };
/**
 * Skill requests also ask for personal library mode. Older Gateways ignore the header. The mode is read only from
 * `library: true` in the list body, because the Android transport does not expose response headers.
 */
export const SKILL_REQUEST_HEADERS: Readonly<Record<string, string>> = { ...SKILL_RESOURCES_HEADERS, [SKILL_LIBRARY_HEADER]: CAP_SKILL_LIBRARY_V1 };
export const APP_SKILL_RESOURCES_PATH = "/api/v1/app/resources/skills/";

/** Methods the App uses. Uploads, review and configuration stay in the management console. */
export type AppSkillMethod = "list" | "preview" | "rollback" | "remove" | "restore" | "track" | "status";
export type AppSkillCommitMethod = "rollback" | "remove" | "restore" | "track";
export type SkillResourceReply<T> = { readonly supported: true; readonly value: T } | { readonly supported: false };

export function parseSkillListResponse(value: unknown): SkillResponseMap["list"] | null {
  return isSkillListResponse(value) ? value : null;
}

/** True when every item carries the P1-F lifecycle fields that a newer Gateway always returns. */
export function skillListHasLifecycle(items: readonly SkillSummary[]): boolean {
  return items.every(item => Array.isArray(item.removals) && typeof item.canFork === "boolean");
}

export function parseSkillResult<M extends AppSkillMethod>(method: M, request: SkillRequestMap[M], value: unknown): SkillResponseMap[M] | null {
  if (method === "list") return parseSkillListResponse(value) as SkillResponseMap[M] | null;
  if (method === "status") return isSkillStatus(value, request as SkillRequestMap["status"]) ? value as SkillResponseMap[M] : null;
  return isSkillWriteResult(method as Exclude<AppSkillMethod, "list" | "status">, value) ? value as SkillResponseMap[M] : null;
}
