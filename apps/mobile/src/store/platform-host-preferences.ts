import { utf8 } from "@dsh-mobile/protocol";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

import type { KeyValueStore } from "../contracts/storage.ts";

export interface PlatformHostPreferenceScope {
  readonly platformId: string;
  readonly platformOrigin: string;
  readonly accountId: string;
  readonly registrationId: string;
  readonly hostId: string;
}

export type PlatformReminderKind = "approval" | "question" | "turn-result";

export interface PlatformHostReminderPreferences {
  readonly enabled: boolean;
  readonly kinds: readonly PlatformReminderKind[];
}

export interface PlatformHostPreferences {
  readonly backgroundEnabled: boolean;
  readonly pushEnabled?: boolean;
  /** Missing explicit intent leaves the caller's legacy policy in effect. */
  readonly reminders: PlatformHostReminderPreferences | null;
}

export interface PlatformHostPreferencePatch {
  readonly backgroundEnabled?: boolean;
  readonly pushEnabled?: boolean;
  readonly reminders?: PlatformHostReminderPreferences;
}

export interface PlatformHostPreferenceStore {
  read(scope: PlatformHostPreferenceScope): Promise<PlatformHostPreferences>;
  update(scope: PlatformHostPreferenceScope, patch: PlatformHostPreferencePatch): Promise<PlatformHostPreferences>;
}

const VERSION = 1;
const MAX_RECORD_LENGTH = 512;
const reminderKinds: readonly PlatformReminderKind[] = ["approval", "question", "turn-result"];

export const DEFAULT_PLATFORM_HOST_REMINDER_KINDS: readonly PlatformReminderKind[] = Object.freeze(["approval", "question"]);

export function resolvePlatformHostReminders(
  preferences: PlatformHostPreferences, legacyTurnResults: boolean,
): PlatformHostReminderPreferences {
  return preferences.reminders ?? (legacyTurnResults
    ? { enabled: true, kinds: ["turn-result"] }
    : { enabled: false, kinds: DEFAULT_PLATFORM_HOST_REMINDER_KINDS });
}

export function platformHostPreferenceStorageKey(scope: PlatformHostPreferenceScope): string {
  const fields = [scope.platformId, scope.platformOrigin, scope.accountId, scope.registrationId, scope.hostId];
  if (fields.some(field => typeof field !== "string" || !field || field.length > 512 || /[\p{Cc}\p{Cs}]/u.test(field))) {
    throw new Error("Invalid platform host preference scope");
  }
  return `dsh-mobile.platform-host-preferences.${bytesToHex(sha256(utf8(JSON.stringify(fields))))}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseReminders(value: unknown): PlatformHostReminderPreferences {
  if (!isRecord(value) || typeof value.enabled !== "boolean" || !Array.isArray(value.kinds)
    || value.kinds.length > reminderKinds.length) {
    throw new Error("Invalid platform host reminder preferences");
  }
  const selected = new Set<unknown>(value.kinds);
  const kinds = reminderKinds.filter(kind => selected.has(kind));
  if (kinds.length !== value.kinds.length) throw new Error("Invalid platform host reminder kinds");
  return { enabled: value.enabled, kinds };
}

function parsePreferences(raw: string | null): PlatformHostPreferences {
  if (raw === null) return { backgroundEnabled: false, reminders: null };
  if (raw.length > MAX_RECORD_LENGTH) throw new Error("Invalid platform host preferences");
  const record: unknown = JSON.parse(raw);
  if (!isRecord(record) || record.version !== VERSION || typeof record.backgroundEnabled !== "boolean" || (record.pushEnabled !== undefined && typeof record.pushEnabled !== "boolean")) {
    throw new Error("Invalid platform host preferences or unsupported version");
  }
  return {
    backgroundEnabled: record.backgroundEnabled,
    ...(typeof record.pushEnabled === "boolean" && { pushEnabled: record.pushEnabled }),
    reminders: record.reminders === null ? null : parseReminders(record.reminders),
  };
}

export function createPlatformHostPreferences(storage: KeyValueStore): PlatformHostPreferenceStore {
  const writes = new Map<string, Promise<void>>();
  const read = async (key: string) => parsePreferences(await storage.get(key));
  return {
    async read(scope) {
      const key = platformHostPreferenceStorageKey(scope);
      await writes.get(key);
      return read(key);
    },
    async update(scope, patch) {
      const key = platformHostPreferenceStorageKey(scope);
      const backgroundEnabled = patch.backgroundEnabled;
      const pushEnabled = patch.pushEnabled;
      if (pushEnabled !== undefined && typeof pushEnabled !== "boolean") throw new Error("Invalid push preference");
      if (backgroundEnabled !== undefined && typeof backgroundEnabled !== "boolean") {
        throw new Error("Invalid platform host background preference");
      }
      const reminders = patch.reminders === undefined ? undefined : parseReminders(patch.reminders);
      const operation = (writes.get(key) ?? Promise.resolve()).then(async () => {
        const current = await read(key);
        const next = {
          backgroundEnabled: backgroundEnabled ?? current.backgroundEnabled,
          ...((pushEnabled ?? current.pushEnabled) !== undefined && { pushEnabled: pushEnabled ?? current.pushEnabled }),
          reminders: reminders ?? current.reminders,
        };
        if (backgroundEnabled !== undefined || pushEnabled !== undefined || reminders !== undefined) {
          await storage.set(key, JSON.stringify({ version: VERSION, ...next }));
        }
        return next;
      });
      const queued = operation.then(() => {}, () => {});
      writes.set(key, queued);
      try {
        return await operation;
      } finally {
        if (writes.get(key) === queued) writes.delete(key);
      }
    },
  };
}
