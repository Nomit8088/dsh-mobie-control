import { useEffect, useState } from "react";
import { DeviceEventEmitter, Dimensions, StatusBar } from "react-native";
import { getNativeModule, type NativeSystemBarInsets } from "../../../modules/dsh-mobile-native/index.ts";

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
  nativeInsets?: NativeSystemBarInsets | null,
): ScreenInsets {
  const fallbackTop =
    typeof statusBarHeight === "number" && Number.isFinite(statusBarHeight) && statusBarHeight >= 0
      ? statusBarHeight
      : DEFAULT_TOP_INSET;
  const top = positiveInset(nativeInsets?.top);
  return {
    top: nativeInsets?.landscapeFullscreen === true ? top : Math.max(fallbackTop, top),
    bottom: Math.max(DEFAULT_BOTTOM_INSET, positiveInset(nativeInsets?.bottom)),
    left: positiveInset(nativeInsets?.left),
    right: positiveInset(nativeInsets?.right),
  };
}

function sameInsets(left: ScreenInsets, right: ScreenInsets): boolean {
  return left.top === right.top && left.bottom === right.bottom && left.left === right.left && left.right === right.right;
}

/** Keeps controls inside system-bar and physical display-cutout boundaries. */
export function screenEdges(insets: ScreenInsets): { paddingTop: number; paddingLeft: number; paddingRight: number } {
  return { paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right };
}

export function useScreenInsets(): ScreenInsets {
  const [insets, setInsets] = useState<ScreenInsets>(() => resolveScreenInsets(StatusBar.currentHeight));

  useEffect(() => {
    let active = true;
    let revision = 0;
    const apply = (nativeInsets: NativeSystemBarInsets) => {
      const resolved = resolveScreenInsets(StatusBar.currentHeight, nativeInsets);
      setInsets(previous => sameInsets(previous, resolved) ? previous : resolved);
    };
    const sync = () => {
      const request = ++revision;
      try {
        const native = getNativeModule();
        void native.getSystemBarInsets?.().then(nativeInsets => {
          if (active && request === revision) apply(nativeInsets);
        }).catch(() => undefined);
      } catch {
        // Native module unavailable in preview/non-Android hosts.
      }
    };
    const nativeSubscription = DeviceEventEmitter.addListener("cetusSystemBarInsetsChanged", (nativeInsets: NativeSystemBarInsets) => {
      ++revision;
      apply(nativeInsets);
    });
    const dimensionsSubscription = Dimensions.addEventListener("change", sync);
    sync();
    return () => {
      active = false;
      nativeSubscription.remove();
      dimensionsSubscription.remove();
    };
  }, []);

  return insets;
}
