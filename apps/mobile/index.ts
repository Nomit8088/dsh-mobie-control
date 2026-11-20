import { registerRootComponent } from "expo";
import { AppRegistry } from "react-native";
import { decideHeadlessStartFromTaskData } from "./src/native/platform-notification-runtime.ts";

// The native user-enabled foreground service owns task start/finish. This handler keeps
// the existing runtime's heartbeats active while the Activity is backgrounded — but ONLY
// for a start the native CetusBackgroundService fence already allowed. On a platform-
// configured install an untagged / stale-boot / unreadable / future task is released
// immediately so it can never bring up current-account business or read credentials
// (C-09: the real JS task is no longer an unconditional empty promise).
AppRegistry.registerHeadlessTask("CetusBackgroundConnection", () => async (taskData: unknown) => {
  const decision = decideHeadlessStartFromTaskData(taskData);
  if (!decision.proceed) return; // fenced: release the task without starting business
  return new Promise<void>(() => {}); // current binding keepalive held by the native service
});

import App from "./App";

registerRootComponent(App);
