/**
 * Deterministic thread titles (zero model calls), shared by auto-titling and topic-switch suggestions.
 * Widths are measured in units: wide (CJK, kana, Hangul, fullwidth, emoji) = 1.75, other = 1, so the
 * default budget of 28 fits about 16 CJK characters or 28 Latin characters in the composer capsule.
 */
export declare const BOT_THREAD_TITLE_MAX_UNITS = 28;
export declare function threadTitleUnits(text: string): number;
/**
 * Strips markdown syntax, fenced code, @mentions, URLs, attachment placeholders, control characters and
 * whitespace runs. Returns the first usable line (joined with the following lines when it is very short),
 * or an empty string when no letters or digits remain.
 */
export declare function cleanThreadTitleSource(raw: string): string;
/**
 * Cuts a cleaned title to the capsule budget, preferring a word boundary for Latin text, and appends "…"
 * (outside the budget) when anything was cut.
 */
export declare function shortenThreadTitle(text: string, maxUnits?: number): string;
/** Returns a capsule-sized title derived from a user message, or `null` when nothing usable remains. */
export declare function deriveThreadTitle(raw: string, maxUnits?: number): string | null;
