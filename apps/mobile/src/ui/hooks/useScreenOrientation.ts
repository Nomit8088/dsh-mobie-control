import { useCallback, useEffect, useRef, useState } from "react";
import { useWindowDimensions } from "react-native";

import { getNativeModule } from "../../../modules/dsh-mobile-native/index.ts";

export type ScreenOrientationMode = "portrait" | "landscape" | "unspecified";

type OptionalOrientationModule = {
  setScreenOrientation?: (mode: ScreenOrientationMode) => Promise<boolean>;
};

function resolveOrientationSetter(): ((mode: ScreenOrientationMode) => Promise<boolean>) | undefined {
  try {
    const native = getNativeModule() as OptionalOrientationModule;
    return typeof native.setScreenOrientation === "function" ? native.setScreenOrientation.bind(native) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Manages optional native screen-orientation switching inside full-screen review
 * modals and restores `"unspecified"` when the modal hides or unmounts.
 */
export function useModalOrientation(visible: boolean) {
  const { width, height } = useWindowDimensions();
  const [supported] = useState(() => resolveOrientationSetter() !== undefined);
  const [requestedMode, setRequestedMode] = useState<ScreenOrientationMode>("unspecified");
  const requestedRef = useRef<ScreenOrientationMode>("unspecified");

  const apply = useCallback((mode: ScreenOrientationMode) => {
    const setter = resolveOrientationSetter();
    if (!setter) return;
    requestedRef.current = mode;
    setRequestedMode(mode);
    void setter(mode).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!visible && requestedRef.current !== "unspecified") {
      apply("unspecified");
    }
  }, [apply, visible]);

  useEffect(() => () => {
    if (requestedRef.current !== "unspecified") {
      const setter = resolveOrientationSetter();
      requestedRef.current = "unspecified";
      if (setter) void setter("unspecified").catch(() => undefined);
    }
  }, []);

  const isLandscape = requestedMode === "landscape" || (requestedMode === "unspecified" && width > height);
  const toggleLandscape = useCallback(() => {
    if (isLandscape) {
      apply(requestedRef.current === "landscape" ? "unspecified" : "portrait");
    } else {
      apply("landscape");
    }
  }, [apply, isLandscape]);

  return {
    supported,
    isLandscape,
    toggleLandscape,
  };
}
