import { useEffect, useState } from "react";
import { Keyboard, Platform, useWindowDimensions } from "react-native";

import { resolveLayoutFrame, type LayoutFrame } from "./layout-frame.ts";

export function useLayoutFrame(): LayoutFrame {
  const { width, height } = useWindowDimensions();
  return resolveLayoutFrame(width, height);
}

export function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const showEvent = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvent = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const show = Keyboard.addListener(showEvent, () => setOpen(true));
    const hide = Keyboard.addListener(hideEvent, () => setOpen(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return open;
}
