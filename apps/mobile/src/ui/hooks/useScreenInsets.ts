import { useEffect, useState } from "react";
import { Dimensions, StatusBar } from "react-native";
import { getNativeModule } from "../../../modules/dsh-mobile-native/index.ts";

export interface ScreenInsets {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

const DEFAULT_TOP_INSET = 24;
const DEFAULT_BOTTOM_INSET = 12;

function positiveInset(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

export function resolveScreenInsets(
  statusBarHeight?: number | null,
  nativeInsets?: { top?: number | null; bottom?: number | null; left?: number | null; right?: number | null } | null,
): ScreenInsets {
  const fallbackTop =
    typeof statusBarHeight === "number" && Number.isFinite(statusBarHeight) && statusBarHeight >= 0
      ? statusBarHeight
      : DEFAULT_TOP_INSET;
  return {
    top: Math.max(fallbackTop, positiveInset(nativeInsets?.top)),
    bottom: Math.max(DEFAULT_BOTTOM_INSET, positiveInset(nativeInsets?.bottom)),
    left: positiveInset(nativeInsets?.left),
    right: positiveInset(nativeInsets?.right),
  };
}

function sameInsets(left: ScreenInsets, right: ScreenInsets): boolean {
  return left.top === right.top && left.bottom === right.bottom && left.left === right.left && left.right === right.right;
}

/** Root padding. Left and right stay 0 until a cutout or gesture inset is reported. */
export function screenEdges(insets: ScreenInsets): { paddingTop: number; paddingLeft: number; paddingRight: number } {
  return { paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right };
}

type OptionalInsetsModule = {
  getSystemBarInsets?: () => Promise<{ top?: number; bottom?: number; left?: number; right?: number }>;
};

export function useScreenInsets(): ScreenInsets {
  const [insets, setInsets] = useState<ScreenInsets>(() => resolveScreenInsets(StatusBar.currentHeight));

  useEffect(() => {
    let active = true;
    const sync = () => {
      const base = resolveScreenInsets(StatusBar.currentHeight);
      if (active) setInsets((previous) => (sameInsets(previous, base) ? previous : base));
      try {
        const native = getNativeModule() as OptionalInsetsModule;
        if (typeof native.getSystemBarInsets !== "function") return;
        void native.getSystemBarInsets().then((nativeInsets) => {
          if (!active) return;
          const resolved = resolveScreenInsets(StatusBar.currentHeight, nativeInsets);
          setInsets((previous) => (sameInsets(previous, resolved) ? previous : resolved));
        }).catch(() => undefined);
      } catch {
        // Native module unavailable in preview/non-Android hosts.
      }
    };
    sync();
    const subscription = Dimensions.addEventListener("change", sync);
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  return insets;
}
