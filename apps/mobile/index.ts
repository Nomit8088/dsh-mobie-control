import { registerRootComponent } from "expo";
import { AppRegistry } from "react-native";

// The native user-enabled foreground service owns task start/finish. This keeps
// the existing runtime's heartbeats active while the Activity is backgrounded.
AppRegistry.registerHeadlessTask("CetusBackgroundConnection", () => async () => new Promise<void>(() => {}));

import App from "./App";

registerRootComponent(App);
