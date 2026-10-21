/**
 * DSH brand lockup.
 *
 * The screens previously borrowed OpenAI's product name ("Codex") as their
 * title and reply label, which read as a different product. This component puts
 * the actual product identity in the drawer header, drawn from the official
 * geometry in `dsh-brand-geometry.ts` (extracted from the DSH Web GUI bundle by
 * `tools/brand-assets/build.mjs`).
 *
 * The app bar and the chat signature use the whale-maid avatar instead
 * (`WhaleAvatar.tsx`), since those spots lead with the agent the user is
 * talking to rather than the product wordmark.
 *
 * The rasterised PNGs exist because React Native cannot host inline SVG; two ink
 * polarities ship instead of one tinted at runtime, because RN has no bitmap
 * tint and the mark is a solid silhouette that would only blur under one.
 */
import { Image, type ImageStyle, type StyleProp } from "react-native";

import brandLockup from "../../../assets/brand/brand-lockup.png";
import brandLockupInvert from "../../../assets/brand/brand-lockup-invert.png";
import { BRAND_LOCKUP_VIEWBOX } from "./dsh-brand-geometry.ts";
import { useCodexColors } from "../codex/tokens.ts";

/** Intrinsic aspect ratio, used to size the lockup without distorting it. */
export const LOCKUP_ASPECT = BRAND_LOCKUP_VIEWBOX.width / BRAND_LOCKUP_VIEWBOX.height;

export interface BrandLockupProps {
  /** Height in points; width follows the official aspect ratio. */
  size?: number;
  /** Force one ink polarity instead of following the theme. */
  tone?: "ink" | "invert";
  style?: StyleProp<ImageStyle>;
}

/** The full product lockup: whale, `deepseek` wordmark, `HARNESS` badge. */
export function BrandLockup({ size = 18, tone, style }: BrandLockupProps) {
  const colors = useCodexColors();
  const white = tone === undefined ? isLightColor(colors.text) : tone === "invert";
  return (
    <Image
      source={white ? brandLockupInvert : brandLockup}
      accessibilityIgnoresInvertColors
      style={[{ width: size * LOCKUP_ASPECT, height: size }, style]}
      resizeMode="contain"
    />
  );
}

/**
 * Whether a palette colour is light enough to need the white (inverted) mark.
 *
 * The palette only carries hex colours, so a luminance test is enough and keeps
 * the rule usable by the HTML preview, which has no native tint either.
 */
export function isLightColor(hex: string): boolean {
  const value = hex.replace("#", "");
  if (value.length !== 6) return true;
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 140;
}
