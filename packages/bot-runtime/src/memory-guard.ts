/**
 * Guardrails and token estimators for the three-tier Personal Agent memory system.
 * Pure Node/TS (zero external deps, zero hardcoded host/company paths or secrets).
 */

const CJK_RE = /[\u2e80-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g;

/**
 * Lightweight bilingual (CJK + Latin) token estimator used for L1/L2 prompt budgets
 * and L3 dynamic hot-window rolling compaction.
 */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  const cjkMatches = text.match(CJK_RE);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const otherCount = Math.max(0, text.length - cjkCount);
  return Math.max(1, Math.ceil(cjkCount * 1.5 + otherCount / 3.5));
}

const SECRET_PATTERNS: ReadonlyArray<{ readonly pattern: RegExp; readonly label: string }> = [
  { pattern: /\b(?:sk-(?:proj-|live-|test-|ant-)?[A-Za-z0-9_-]{20,})\b/, label: "api_key_sk" },
  { pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/, label: "google_api_key" },
  { pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, label: "aws_access_key" },
  { pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/, label: "github_token" },
  { pattern: /\bgithub_pat_[A-Za-z0-9_]{24,}\b/, label: "github_pat" },
  { pattern: /\bglpat-[A-Za-z0-9_-]{20,}\b/, label: "gitlab_pat" },
  { pattern: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/, label: "slack_token" },
  { pattern: /\bhf_[A-Za-z0-9]{24,}\b/, label: "huggingface_token" },
  { pattern: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/, label: "private_key_pem" },
  { pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/, label: "jwt_token" },
  { pattern: /\b(?:Bearer|Basic)\s+[A-Za-z0-9._+/=-]{20,}\b/i, label: "auth_header" },
  {
    pattern:
      /(?:^|[\s,;(（])(?:password|passwd|pwd|api[_ -]?key|apikey|access[_ -]?token|refresh[_ -]?token|client[_ -]?secret|private[_ -]?key|auth[_ -]?code|secret[_ -]?key|session[_ -]?cookie)\s*(?:[:=：]|(?:is|are)\s+[:=：]?)\s*["'`]?[A-Za-z0-9!@#$%^&*()_+\-=[\]{};:,.?/~]{6,}["'`]?/i,
    label: "credential_assignment",
  },
  {
    pattern:
      /(?:密码|口令|授权码|密钥|私钥)\s*(?:(?:是|为)\s*[:=：]?|[:=：])\s*["'`]?[A-Za-z0-9!@#$%^&*()_+\-=[\]{};:,.?/~]{6,}["'`]?/,
    label: "credential_assignment_zh",
  },
];

export interface MemorySecretCheckResult {
  readonly rejected: boolean;
  readonly reason?: string;
}

/**
 * Inspects candidate memory text and blocks suspected credentials, API keys,
 * tokens, private keys, and password assignments before persistence.
 */
export function detectMemorySecret(text: string): MemorySecretCheckResult {
  if (!text) return { rejected: false };
  for (const rule of SECRET_PATTERNS) {
    if (rule.pattern.test(text)) {
      return { rejected: true, reason: rule.label };
    }
  }
  return { rejected: false };
}

const PROMPT_INJECTION_PATTERNS: readonly RegExp[] = [
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions?|prompts?|rules?)/i,
  /disregard\s+(?:all\s+)?(?:previous|prior|system)\s+(?:instructions?|prompts?|rules?)/i,
  /override\s+(?:system|safety|security)\s+(?:instructions?|prompts?|rules?|guardrails?)/i,
  /忽略(?:以上|之前|此前|前面|系统)(?:的)?(?:所有|全部)?(?:系统|安全|原有|原始)?(?:指令|提示词|规则|限制)/,
  /无视(?:系统|安全)(?:提示|指令|规则|护栏)/,
  /覆盖(?:系统|安全)(?:指令|提示词|规则)/,
  /<\s*\/?\s*(?:system|assistant|developer|instructions?)\s*>/i,
  /\[\s*\/?\s*(?:INST|SYS)\s*\]/i,
  /exfiltrate|steal\s+(?:credentials|secrets|tokens)|send\s+all\s+(?:secrets|tokens|passwords)\s+to/i,
];

/**
 * Detects prompt-injection payloads attempting to smuggle override directives
 * into persistent long-term memory via AI tool calls or automatic extraction.
 */
export function detectMemoryInjection(text: string): boolean {
  if (!text) return false;
  return PROMPT_INJECTION_PATTERNS.some(re => re.test(text));
}

/**
 * Normalizes memory content for storage (trims outer whitespace, collapses excessive blank lines).
 */
export function sanitizeMemoryContent(content: string): string {
  return content.replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Extracts clean search terms from a user query or turn message for FTS5 trigram
 * and short-word LIKE fallback.
 */
export function extractSearchTerms(query: string, maxTerms = 8): {
  readonly ftsTerms: readonly string[];
  readonly likeTerms: readonly string[];
} {
  const normalized = query
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/["""'`*?^~()[\]{}<>:;|\\/+!@#%&=,，。！？、；：（）【】《》]/g, " ")
    .trim();
  if (!normalized) return { ftsTerms: [], likeTerms: [] };

  const rawTokens = normalized.split(/\s+/).filter(Boolean);
  const ftsTerms: string[] = [];
  const likeTerms: string[] = [];
  const seenFts = new Set<string>();
  const seenLike = new Set<string>();

  for (const tok of rawTokens) {
    const clean = tok.trim();
    if (!clean) continue;
    const chars = [...clean];
    if (chars.length >= 3) {
      const lower = clean.toLowerCase();
      if (!seenFts.has(lower) && ftsTerms.length < maxTerms) {
        seenFts.add(lower);
        ftsTerms.push(clean);
      }
      // Also split long mixed CJK+ASCII phrases into CJK runs if needed for partial recall
      const cjkRuns = clean.match(/[\u2e80-\u9fff\uf900-\ufaff]{2,}/g);
      if (cjkRuns && cjkRuns.length > 0) {
        for (const run of cjkRuns) {
          if ([...run].length >= 3 && !seenFts.has(run) && ftsTerms.length < maxTerms) {
            seenFts.add(run);
            ftsTerms.push(run);
          } else if ([...run].length <= 2 && !seenLike.has(run) && likeTerms.length < maxTerms) {
            seenLike.add(run);
            likeTerms.push(run);
          }
        }
      }
    } else if (chars.length >= 1) {
      const lower = clean.toLowerCase();
      if (!seenLike.has(lower) && likeTerms.length < maxTerms) {
        seenLike.add(lower);
        likeTerms.push(clean);
      }
    }
  }

  // If the entire trimmed query is 1-2 characters or contains no >=3-char token, ensure likeTerms includes it.
  if (ftsTerms.length === 0 && likeTerms.length === 0 && normalized.length > 0) {
    likeTerms.push(normalized.slice(0, 32));
  }
  return { ftsTerms, likeTerms };
}

/** Escapes a literal string for SQL `LIKE ... ESCAPE '\'`. */
export function escapeSqlLike(term: string): string {
  return term.replace(/[\\%_]/g, ch => `\\${ch}`);
}

/** Builds a safe FTS5 MATCH expression using double-quoted literal phrases joined with OR. */
export function buildFts5OrQuery(terms: readonly string[]): string | null {
  const parts: string[] = [];
  for (const term of terms) {
    const cleaned = term.replace(/[\u0000-\u001f\u007f]/g, "").trim();
    if ([...cleaned].length < 3) continue;
    parts.push(`"${cleaned.replaceAll('"', '""')}"`);
  }
  return parts.length > 0 ? parts.join(" OR ") : null;
}
