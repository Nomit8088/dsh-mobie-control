import type { ReactNode } from "react";
import { View } from "react-native";

import { useLayoutFrame } from "./useLayoutFrame.ts";

/** Centers the transcript and composer. The screen header stays full width outside this column. */
export function MessageColumn({ children }: { children: ReactNode }) {
  const frame = useLayoutFrame();
  return (
    <View style={frame.landscape
      ? { flex: 1, width: "100%", maxWidth: frame.messageMaxWidth, alignSelf: "center" }
      : { flex: 1 }}>
      {children}
    </View>
  );
}
