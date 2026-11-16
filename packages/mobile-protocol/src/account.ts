/** Required account context for the exclusive-owner instance authorization model. */
import { BridgeError } from "./errors.ts";

export const CAP_ACCOUNT_CONTEXT = "account/context/v1";
export const ACCOUNT_ACTIONS = Object.freeze([
  "workspace/read",
  "workspace/write",
  "session/read",
  "session/write",
  "session/execute",
  "interaction/respond",
  "notification/read",
  "file/read",
  "file/write",
  "device/use",
] as const);
export type AccountAction = typeof ACCOUNT_ACTIONS[number];

export interface AccountContext {
  version: 1;
  accountId: string;
  displayName: string;
  ownerAccountId: string;
  hostId: string;
  bindingId: string;
  deviceId: string;
  role: "operator";
  scope: "instance";
  policyRevision: number;
  authEpoch: number;
  actions: AccountAction[];
}

export interface AccountOwner {
  accountId: string;
  displayName: string;
  policyRevision: number;
  initializedAt: number;
}

/** Local admin input only; the phone never chooses the instance owner. */
export interface AccountOwnerInitializeArgs {
  hostId: string;
  accountId?: string;
  displayName: string;
  confirm: true;
}

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;
const PROTOTYPE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const EXPECTED_KEYS = ["hostId", "bindingId", "deviceId", "accountId", "authEpoch"] as const;
type ExpectedAccountContext = Partial<Pick<AccountContext, typeof EXPECTED_KEYS[number]>>;

function invalid(): never { throw new BridgeError("account/context-invalid"); }

/** Accept JSON-style own data fields, never inherited values or accessors. */
function object(value: unknown, allowed?: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return invalid();
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return invalid();
  const fields: Record<string, unknown> = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || PROTOTYPE_KEYS.has(key) || allowed && !allowed.includes(key)) return invalid();
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor)) return invalid();
    fields[key] = descriptor.value;
  }
  return fields;
}

/** Account IDs encode 16 random bytes as a 22-character base64url identifier. */
export function isAccountId(value: unknown): value is string {
  return typeof value === "string" && /^acc_[A-Za-z0-9_-]{22}$/.test(value);
}
function accountId(value: unknown): string { return isAccountId(value) ? value : invalid(); }
function identifier(value: unknown): string {
  return typeof value === "string" && value.length >= 1 && value.length <= 256 && !CONTROL_CHARACTERS.test(value) ? value : invalid();
}
function displayName(value: unknown): string {
  if (typeof value !== "string" || CONTROL_CHARACTERS.test(value)) return invalid();
  const trimmed = value.trim();
  return trimmed.length >= 1 && trimmed.length <= 80 ? trimmed : invalid();
}
function positiveInteger(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : invalid();
}
function actions(value: unknown): AccountAction[] {
  if (!Array.isArray(value) || value.length !== ACCOUNT_ACTIONS.length) return invalid();
  const parsed: AccountAction[] = [];
  for (const action of value) {
    if (typeof action !== "string" || !(ACCOUNT_ACTIONS as readonly string[]).includes(action) || parsed.includes(action as AccountAction)) return invalid();
    parsed.push(action as AccountAction);
  }
  return parsed;
}

/** Validate the authenticated scope and return a detached whitelist projection. */
export function parseAccountContext(value: unknown, expected?: ExpectedAccountContext): AccountContext {
  const item = object(value);
  if (item.version !== 1 || item.role !== "operator" || item.scope !== "instance") return invalid();
  const parsed: AccountContext = {
    version: 1,
    accountId: accountId(item.accountId),
    displayName: displayName(item.displayName),
    ownerAccountId: accountId(item.ownerAccountId),
    hostId: identifier(item.hostId),
    bindingId: identifier(item.bindingId),
    deviceId: identifier(item.deviceId),
    role: "operator",
    scope: "instance",
    policyRevision: positiveInteger(item.policyRevision),
    authEpoch: positiveInteger(item.authEpoch),
    actions: actions(item.actions),
  };
  if (parsed.ownerAccountId !== parsed.accountId) return invalid();
  if (expected !== undefined) {
    const constraints = object(expected, EXPECTED_KEYS);
    for (const key of EXPECTED_KEYS) {
      if (Object.hasOwn(constraints, key) && constraints[key] !== parsed[key]) return invalid();
    }
  }
  return parsed;
}

export function parseAccountOwnerInitializeArgs(value: unknown): AccountOwnerInitializeArgs {
  const args = object(value, ["hostId", "accountId", "displayName", "confirm"]);
  if (args.confirm !== true) return invalid();
  return {
    hostId: identifier(args.hostId),
    ...(Object.hasOwn(args, "accountId") ? { accountId: accountId(args.accountId) } : {}),
    displayName: displayName(args.displayName),
    confirm: true,
  };
}

export function parseAccountOwner(value: unknown): AccountOwner {
  const item = object(value, ["accountId", "displayName", "policyRevision", "initializedAt"]);
  if (typeof item.initializedAt !== "number" || !Number.isSafeInteger(item.initializedAt) || item.initializedAt < 0) return invalid();
  return {
    accountId: accountId(item.accountId),
    displayName: displayName(item.displayName),
    policyRevision: positiveInteger(item.policyRevision),
    initializedAt: item.initializedAt,
  };
}
