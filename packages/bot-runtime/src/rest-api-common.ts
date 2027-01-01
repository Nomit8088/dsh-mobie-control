import { BotError, type BotErrorCode } from "@dsh-mobile/protocol";

export interface BotConnectorApiInput {
  onPage?: import('./connector-http.ts').ConnectorHttpInput['onPage'];
  method?: "GET" | "POST" | "PUT";
  segments: readonly string[];
  query?: Record<string, string | number | boolean>;
  headers: Readonly<Record<string, string>>;
  body?: unknown;
}

/** The node owns URL construction, egress policy, deadlines and raw response limits. */
export type BotConnectorApiRequest = (input: BotConnectorApiInput, signal: AbortSignal) => Promise<unknown>;

const ERROR_MESSAGES = {
  "invalid-input": "Invalid connector input.",
  "invalid-response": "The connector returned an invalid response.",
  "approval-required": "This action requires approval.",
  unavailable: "The connector is unavailable.",
  cancelled: "The connector request was cancelled.",
  upstream: "The connector request failed.",
} as const;

export class BotConnectorApiError extends Error {
  constructor(readonly code: keyof typeof ERROR_MESSAGES) {
    super(ERROR_MESSAGES[code]);
    this.name = "BotConnectorApiError";
  }
}

const SAFE_REQUEST_ERRORS = new Set<BotErrorCode>([
  "connector/auth-failed", "connector/target-blocked", "connector/connect-failed",
  "connector/not-connected", "connector/conflict", "permission/denied", "turn/cancelled",
]);

export async function requestConnectorJson(
  request: BotConnectorApiRequest,
  input: BotConnectorApiInput,
  signal: AbortSignal,
): Promise<unknown> {
  if (signal.aborted) throw new BotConnectorApiError("cancelled");
  let result: unknown;
  try {
    result = await request(input, signal);
  } catch (error) {
    if (signal.aborted) throw new BotConnectorApiError("cancelled");
    if (error instanceof BotError && SAFE_REQUEST_ERRORS.has(error.code)) throw new BotError(error.code);
    throw new BotConnectorApiError("upstream");
  }
  if (signal.aborted) throw new BotConnectorApiError("cancelled");
  return result;
}

export function connectorApiToken(token: unknown): token is string {
  return typeof token === "string" && /^[\x21-\x7e]{1,2048}$/.test(token);
}

export function jsonObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  throw new BotConnectorApiError("invalid-response");
}

const REDACTED = "[REDACTED]";
const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g;
const TOKEN_PREFIX = /\b(?:glpat|gldt|glrt|glcbt|glptt|glft|glimt|glagent|gloas|glsoat|glffct|glwt|glut)-[\w-]{8,}|\b(?:gh[opurs]_|github_pat_)[\w-]{8,}|\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const CREDENTIAL_FIELD = /(\b(?:x-devops-access-token|private[-_]token|(?:access|refresh|auth)[-_]?token|client[-_]?secret|api[-_]?key|password|passwd|authorization|token)["']?\s*[:=]\s*)(?:(?:Bearer|Basic)[ \t]+)?(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s&;<>"'`,]+)/gi;
const URL_USERINFO = /(https?:\/\/)[^\s/]+@/gi;

export function connectorRedactor(token: string): (value: string) => string {
  const encoded = encodeURIComponent(token);
  const serialized = JSON.stringify(token).slice(1, -1);
  const variants = [...new Set([token, encoded, serialized])].sort((a, b) => b.length - a.length);
  return value => {
    for (const variant of variants) value = value.replaceAll(variant, REDACTED);
    return value.replace(PRIVATE_KEY, REDACTED)
      .replace(TOKEN_PREFIX, REDACTED)
      .replace(CREDENTIAL_FIELD, `$1${REDACTED}`)
      .replace(URL_USERINFO, `$1${REDACTED}@`);
  };
}

export function connectorText(value: unknown, max: number, redact: (value: string) => string, preserveWhitespace = false): string | undefined {
  if (typeof value !== "string") return;
  const cleaned = redact(value)
    .replace(/\r\n?/g, "\n")
    .replace(/[^\S\n\t\p{Zs}]|[\p{Cc}\p{Cf}\p{Cs}]/gu, character => character === "\n" || character === "\t" ? character : " ");
  return (preserveWhitespace ? cleaned : cleaned.trim()).slice(0, max).replace(/\p{Cs}$/u, "");
}
