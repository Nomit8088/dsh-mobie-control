import { useEffect, useState } from "react";
import { Dimensions, StatusBar } from "react-native";
import { getNativeModule } from "../../../modules/dsh-mobile-native/index.ts";

export interface ScreenInsets {
  readonly top: number;
  readonly bottom: number;
}

const DEFAULT_TOP_INSET = 24;
const DEFAULT_BOTTOM_INSET = 12;

export function resolveScreenInsets(
  statusBarHeight?: number | null,
  nativeInsets?: { top?: number | null; bottom?: number | null } | null,
): ScreenInsets {
  const fallbackTop =
    typeof statusBarHeight === "number" && Number.isFinite(statusBarHeight) && statusBarHeight >= 0
      ? statusBarHeight
      : DEFAULT_TOP_INSET;
  const nativeTop =
    typeof nativeInsets?.top === "number" && Number.isFinite(nativeInsets.top) && nativeInsets.top > 0
      ? nativeInsets.top
      : 0;
  const nativeBottom =
    typeof nativeInsets?.bottom === "number" && Number.isFinite(nativeInsets.bottom) && nativeInsets.bottom > 0
      ? nativeInsets.bottom
      : 0;
  return {
    top: Math.max(fallbackTop, nativeTop),
    bottom: Math.max(DEFAULT_BOTTOM_INSET, nativeBottom),
  };
}

type OptionalInsetsModule = {
  getSystemBarInsets?: () => Promise<{ top?: number; bottom?: number }>;
};

export function useScreenInsets(): ScreenInsets {
  const [insets, setInsets] = useState<ScreenInsets>(() => resolveScreenInsets(StatusBar.currentHeight));

  useEffect(() => {
    let active = true;
    const sync = () => {
      const base = resolveScreenInsets(StatusBar.currentHeight);
      if (active) setInsets((previous) => (previous.top === base.top && previous.bottom === base.bottom ? previous : base));
      try {
        const native = getNativeModule() as OptionalInsetsModule;
        if (typeof native.getSystemBarInsets !== "function") return;
        void native.getSystemBarInsets().then((nativeInsets) => {
          if (!active) return;
          const resolved = resolveScreenInsets(StatusBar.currentHeight, nativeInsets);
          setInsets((previous) => (previous.top === resolved.top && previous.bottom === resolved.bottom ? previous : resolved));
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
