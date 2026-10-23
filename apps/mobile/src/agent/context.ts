/**
 * Skill context adapter: binds the T0 skill surface to the native module and
 * the D1 device kernel. RN-only (bootstrap-owned), matching the repo rule that
 * screens never touch the native module directly.
 */
import type { SkillContext } from "./skills.ts";
import type { DeviceKernel } from "../device/executor.ts";

interface NativeSkillModule {
  openCalendarDraft(title: string, beginMs?: number, endMs?: number, note?: string): Promise<boolean>;
  openSmsDraft(phoneNumber: string, body: string): Promise<boolean>;
  openDeepLink(url: string): Promise<boolean>;
}

export function createNativeSkillContext(native: NativeSkillModule, kernel: DeviceKernel): SkillContext {
  return {
    mediaRecent: (limit, days) => kernel.mediaRecent(limit, days),
    openCalendarDraft: (title, beginMs, endMs, note) =>
      native.openCalendarDraft(title, ...(beginMs === undefined ? [] : [beginMs]), ...(endMs === undefined ? [] : [endMs]), ...(note === undefined ? [] : [note])),
    openSmsDraft: (phoneNumber, body) => native.openSmsDraft(phoneNumber, body),
    openDeepLink: (url) => native.openDeepLink(url),
    now: () => Date.now(),
  };
}
