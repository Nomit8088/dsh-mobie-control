/**
 * Runtime bindings for the ChatGPT-style control surface.
 *
 * Colour data and metrics live in `palette.ts` (pure, importable from Node for
 * the design previewer); this module only adds the React hook that resolves the
 * palette for the active theme.
 */
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { codexColors, type CodexColors } from "./palette.ts";

export { COMPOSER_CLEARANCE, codexColors, metrics, SECTION_CARD_GAP, SECTION_CARD_INSET, type CodexColors } from "./palette.ts";

/** Resolved palette for the current theme. */
export function useCodexColors(): CodexColors {
  const { tokens } = useTheme();
  return codexColors(tokens.scheme);
}
