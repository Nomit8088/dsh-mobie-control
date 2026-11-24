import type { PluginClipboard } from "../../contracts/plugin-interactions.ts";

export const NATIVE_CLIPBOARD_MAX_CHARS = 8000;
export type CopyTextOutcome = "copied" | "shared" | "empty" | "failed";

/** Copy via native clipboard when supported and within limits; otherwise fall back to system share. */
export async function copyOrShareText(
  value: string,
  options?: {
    clipboard?: PluginClipboard | undefined;
    share?: ((text: string) => Promise<unknown>) | undefined;
    now?: (() => number) | undefined;
  },
): Promise<CopyTextOutcome> {
  if (!value) return "empty";
  if (options?.clipboard && value.length <= NATIVE_CLIPBOARD_MAX_CHARS && !value.includes("\u0000")) {
    try {
      const expiresAt = (options.now?.() ?? Date.now()) + 2500;
      await options.clipboard.copy(value, expiresAt);
      return "copied";
    } catch {
      // Fall through to system share sheet when native clipboard rejects or is unavailable.
    }
  }
  if (options?.share) {
    try {
      await options.share(value);
      return "shared";
    } catch {
      return "failed";
    }
  }
  return "failed";
}
