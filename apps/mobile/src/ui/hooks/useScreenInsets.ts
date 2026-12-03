import { useEffect, useState } from "react";
import { DeviceEventEmitter, Dimensions, StatusBar } from "react-native";
import { getNativeModule, type NativeSystemBarInsets } from "../../../modules/dsh-mobile-native/index.ts";

export interface ScreenInsets {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
  /**
   * Navigation or status bar inset, excluding the display cutout.
   * Present only when the native report separates bars from the cutout.
   */
  readonly barLeft?: number;
  readonly barRight?: number;
  /** Cutout-only safe inset. Absent on older native reports, which keep the combined edge inset. */
  readonly cutoutLeft?: number;
  readonly cutoutRight?: number;
  /** Window-relative vertical span of that edge's cutout, in dp. Absent when the rects are unknown. */
  readonly cutoutLeftSpanTop?: number;
  readonly cutoutLeftSpanBottom?: number;
  readonly cutoutRightSpanTop?: number;
  readonly cutoutRightSpanBottom?: number;
}

const DEFAULT_TOP_INSET = 24;
const DEFAULT_BOTTOM_INSET = 12;

function positiveInset(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function nonNegative(value: number | null | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function cutoutGeometry(nativeInsets?: NativeSystemBarInsets | null): Pick<
  ScreenInsets,
  "barLeft" | "barRight" | "cutoutLeft" | "cutoutRight" | "cutoutLeftSpanTop" | "cutoutLeftSpanBottom" | "cutoutRightSpanTop" | "cutoutRightSpanBottom"
> | null {
  if (nativeInsets?.cutoutLeft === undefined && nativeInsets?.cutoutRight === undefined) return null;
  const leftTop = nonNegative(nativeInsets.cutoutLeftSpanTop);
  const leftBottom = nonNegative(nativeInsets.cutoutLeftSpanBottom);
  const rightTop = nonNegative(nativeInsets.cutoutRightSpanTop);
  const rightBottom = nonNegative(nativeInsets.cutoutRightSpanBottom);
  return {
    barLeft: positiveInset(nativeInsets.barLeft),
    barRight: positiveInset(nativeInsets.barRight),
    cutoutLeft: positiveInset(nativeInsets.cutoutLeft),
    cutoutRight: positiveInset(nativeInsets.cutoutRight),
    ...(leftTop !== undefined && leftBottom !== undefined && leftBottom > leftTop
      ? { cutoutLeftSpanTop: leftTop, cutoutLeftSpanBottom: leftBottom }
      : {}),
    ...(rightTop !== undefined && rightBottom !== undefined && rightBottom > rightTop
      ? { cutoutRightSpanTop: rightTop, cutoutRightSpanBottom: rightBottom }
      : {}),
  };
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
  const geometry = cutoutGeometry(nativeInsets);
  return {
    top: nativeInsets?.landscapeFullscreen === true ? top : Math.max(fallbackTop, top),
    bottom: Math.max(DEFAULT_BOTTOM_INSET, positiveInset(nativeInsets?.bottom)),
    left: positiveInset(nativeInsets?.left),
    right: positiveInset(nativeInsets?.right),
    ...geometry,
  };
}

function sameInsets(left: ScreenInsets, right: ScreenInsets): boolean {
  return left.top === right.top && left.bottom === right.bottom && left.left === right.left && left.right === right.right
    && left.barLeft === right.barLeft && left.barRight === right.barRight
    && left.cutoutLeft === right.cutoutLeft && left.cutoutRight === right.cutoutRight
    && left.cutoutLeftSpanTop === right.cutoutLeftSpanTop && left.cutoutLeftSpanBottom === right.cutoutLeftSpanBottom
    && left.cutoutRightSpanTop === right.cutoutRightSpanTop && left.cutoutRightSpanBottom === right.cutoutRightSpanBottom;
}

export interface BandPadding {
  readonly paddingLeft: number;
  readonly paddingRight: number;
}

/**
 * Landscape chat uses the full screen width. The front camera is not reserved,
 * so the header and transcript stay aligned. A navigation bar on the side is
 * still kept when the native report separates it from the cutout. Older reports
 * mix the camera into the side insets; those are dropped because the visible
 * blank is the camera, while gesture navigation is the bottom inset.
 */
export function landscapeSymmetricPadding(insets: ScreenInsets): BandPadding {
  if (insets.barLeft !== undefined || insets.barRight !== undefined || insets.cutoutLeft !== undefined || insets.cutoutRight !== undefined) {
    return { paddingLeft: insets.barLeft ?? 0, paddingRight: insets.barRight ?? 0 };
  }
  return { paddingLeft: 0, paddingRight: 0 };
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
