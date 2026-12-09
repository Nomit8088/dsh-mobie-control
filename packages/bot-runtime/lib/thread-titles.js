import { isBotThreadTitle } from "@dsh-mobile/protocol";
/**
 * Deterministic thread titles (zero model calls), shared by auto-titling and topic-switch suggestions.
 * Widths are measured in units: wide (CJK, kana, Hangul, fullwidth, emoji) = 1.75, other = 1, so the
 * default budget of 28 fits about 16 CJK characters or 28 Latin characters in the composer capsule.
 */
export const BOT_THREAD_TITLE_MAX_UNITS = 28;
const WIDE_CHAR_RE = /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{20000}-\u{3FFFD}]|\p{Extended_Pictographic}/u;
const ATTACHMENT_PLACEHOLDER_RE = /\[(?:附件|图片|文件|语音|视频|attachment|image|file)(?:[\s:：][^\]\n]*)?\]/giu;
const URL_RE = /\b(?:https?|ftp|file):\/\/[^\s<>()（）]+|\bwww\.[^\s<>()（）]+/giu;
const MENTION_RE = /(^|[^\p{L}\p{N}_.@])@[\p{L}\p{N}_.-]+/gu;
const EDGE_PUNCT_RE = /^[\s,.;:!?，。；：！？、·…\-—~～]+|[\s,.;:，。；：、·…\-—~～]+$/gu;
const USABLE_RE = /[\p{L}\p{N}]/u;
const SHORT_LINE_UNITS = 6;
function charUnits(ch) {
    return WIDE_CHAR_RE.test(ch) ? 1.75 : 1;
}
export function threadTitleUnits(text) {
    let units = 0;
    for (const ch of text)
        units += charUnits(ch);
    return units;
}
function cleanLine(line) {
    return line
        .replace(/^\s{0,3}#{1,6}\s+/, "")
        .replace(/^\s*>+\s?/, "")
        .replace(/^\s*(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/, "")
        .replace(/^\s*\|?\s*:?-{3,}[\s|:-]*$/, "")
        .replace(/`+/g, "")
        .replace(/\*\*|__|~~/g, "")
        .replace(/(^|\s)[*_]+/g, "$1")
        .replace(/[*_]+(?=\s|$)/g, "")
        .replace(/\s*\|\s*/g, " ")
        .replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, " ")
        .replace(/\s+/g, " ")
        .replace(EDGE_PUNCT_RE, "")
        .trim();
}
/**
 * Strips markdown syntax, fenced code, @mentions, URLs, attachment placeholders, control characters and
 * whitespace runs. Returns the first usable line (joined with the following lines when it is very short),
 * or an empty string when no letters or digits remain.
 */
export function cleanThreadTitleSource(raw) {
    const text = raw
        .replace(/\r\n?/g, "\n")
        .replace(/```[\s\S]*?(?:```|$)/g, "\n")
        .replace(/<\/?[A-Za-z][^>\n]{0,200}>/g, " ")
        .replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, " ")
        .replace(/\[([^\]\n]+)\]\([^)\n]*\)/g, "$1")
        .replace(ATTACHMENT_PLACEHOLDER_RE, " ")
        .replace(URL_RE, " ")
        .replace(MENTION_RE, "$1 ");
    const lines = text.split("\n").map(cleanLine).filter(line => USABLE_RE.test(line));
    if (lines.length === 0)
        return "";
    const first = lines[0];
    if (lines.length > 1 && threadTitleUnits(first) < SHORT_LINE_UNITS) {
        return lines.join(" ").replace(/\s+/g, " ").trim();
    }
    return first;
}
/**
 * Cuts a cleaned title to the capsule budget, preferring a word boundary for Latin text, and appends "…"
 * (outside the budget) when anything was cut.
 */
export function shortenThreadTitle(text, maxUnits = BOT_THREAD_TITLE_MAX_UNITS) {
    const trimmed = text.trim();
    if (threadTitleUnits(trimmed) <= maxUnits)
        return trimmed;
    const chars = [...trimmed];
    let used = 0;
    let count = 0;
    for (const ch of chars) {
        const w = charUnits(ch);
        if (used + w > maxUnits)
            break;
        used += w;
        count += 1;
    }
    let cut = chars.slice(0, count).join("");
    const next = chars[count];
    if (!WIDE_CHAR_RE.test(cut) && next !== undefined && next !== " ") {
        const space = cut.lastIndexOf(" ");
        if (space >= cut.length / 2)
            cut = cut.slice(0, space);
    }
    cut = cut.replace(EDGE_PUNCT_RE, "").trim();
    return cut ? `${cut}…` : "";
}
/** Returns a capsule-sized title derived from a user message, or `null` when nothing usable remains. */
export function deriveThreadTitle(raw, maxUnits = BOT_THREAD_TITLE_MAX_UNITS) {
    const cleaned = cleanThreadTitleSource(raw);
    if (!cleaned)
        return null;
    const title = shortenThreadTitle(cleaned, maxUnits);
    return title && USABLE_RE.test(title) && isBotThreadTitle(title) ? title : null;
}
