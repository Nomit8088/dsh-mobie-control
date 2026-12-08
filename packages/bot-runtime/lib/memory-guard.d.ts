/**
 * Guardrails and token estimators for the three-tier Personal Agent memory system.
 * Pure Node/TS (zero external deps, zero hardcoded host/company paths or secrets).
 */
/**
 * Lightweight bilingual (CJK + Latin) token estimator used for L1/L2 prompt budgets
 * and L3 dynamic hot-window rolling compaction.
 */
export declare function estimateTextTokens(text: string): number;
export interface MemorySecretCheckResult {
    readonly rejected: boolean;
    readonly reason?: string;
}
/**
 * Inspects candidate memory text and blocks suspected credentials, API keys,
 * tokens, private keys, and password assignments before persistence.
 */
export declare function detectMemorySecret(text: string): MemorySecretCheckResult;
/**
 * Detects prompt-injection payloads attempting to smuggle override directives
 * into persistent long-term memory via AI tool calls or automatic extraction.
 */
export declare function detectMemoryInjection(text: string): boolean;
/**
 * Normalizes memory content for storage (trims outer whitespace, collapses excessive blank lines).
 */
export declare function sanitizeMemoryContent(content: string): string;
/**
 * Extracts clean search terms from a user query or turn message for FTS5 trigram
 * and short-word LIKE fallback.
 */
export declare function extractSearchTerms(query: string, maxTerms?: number): {
    readonly ftsTerms: readonly string[];
    readonly likeTerms: readonly string[];
};
/** Escapes a literal string for SQL `LIKE ... ESCAPE '\'`. */
export declare function escapeSqlLike(term: string): string;
/** Builds a safe FTS5 MATCH expression using double-quoted literal phrases joined with OR. */
export declare function buildFts5OrQuery(terms: readonly string[]): string | null;
