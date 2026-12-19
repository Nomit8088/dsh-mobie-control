/**
 * Runtime bindings for the ChatGPT-style control surface.
 *
 * Colour data and metrics live in `palette.ts` (pure, importable from Node for
 * the design previewer); this module only adds the React hook that resolves the
 * palette for the active theme.
 */
import { createContext, useContext, useMemo } from "react";
import { FONT_SCALE_FACTORS } from "../../theme/types.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { codexColors, scaledCodexFonts, type CodexColors, type CodexFontSizes } from "./palette.ts";

export {
  COMPOSER_CLEARANCE,
  codexColors,
  metrics,
  scaledCodexFonts,
  SECTION_CARD_GAP,
  SECTION_CARD_INSET,
  type CodexColors,
  type CodexFontSizes,
} from "./palette.ts";

/** Resolved palette for the current theme. */
export function useCodexColors(): CodexColors {
  const { resolvedScheme } = useTheme();
  return codexColors(resolvedScheme);
}

export const ChatFontScale = createContext(1);

/** Only the transcript subtree supplies an additional reading scale. */
export function useCodexFontScale(): number {
  const { settings } = useTheme();
  return FONT_SCALE_FACTORS[settings.fontScale] * useContext(ChatFontScale);
}

/** Resolved font ramp scaled by the user's appearance preference. */
export function useCodexFonts(): CodexFontSizes {
  const scale = useCodexFontScale();
  return useMemo(() => scaledCodexFonts(scale), [scale]);
}
