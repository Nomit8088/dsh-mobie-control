import { AppState } from "react-native";
import type { DshMobileNativeModule } from "../../modules/dsh-mobile-native/index.ts";
import type { PlatformNotificationDestination } from "../contracts/notifications.ts";
import { parseEventNotificationDestination, type NotificationDestination } from "../store/notification-navigation.ts";
import { envelopeFromAction } from "./platform-notification-runtime.ts";

export { parseEventNotificationDestination };

/** Native returns only live, locally created, user-tapped notification actions. */
export function createPlatformNotificationTaps(native: DshMobileNativeModule) {
  return (
    open: (target: PlatformNotificationDestination) => void,
    onEventTap?: (destination: NotificationDestination, expiresAt: number) => void,
  ): (() => void) => {
    let disposed = false;
    let draining = false;
    let dirty = false;
    const drain = async (): Promise<void> => {
      dirty = true;
      if (draining || disposed || AppState.currentState !== "active") return;
      draining = true;
      try {
        do {
          dirty = false;
          const actions = await native.drainNotificationActions();
          if (disposed || AppState.currentState !== "active") return;
          const handled = actions.filter(
            action => action.actionId === "open" && ((action.scope && action.fence) || action.eventDestination),
          );
          if (handled.length) await native.ackNotificationActions(handled.map(action => action.eventId));
          if (disposed || AppState.currentState !== "active") return;
          const action = handled.at(-1);
          if (!action) continue;
          if (action.eventDestination) {
            if (!onEventTap || action.expiresAt === undefined || action.expiresAt <= Date.now()) continue;
            const destination = parseEventNotificationDestination(action.eventDestination);
            if (!destination) continue;
            onEventTap(destination, action.expiresAt);
            continue;
          }
          const parsed = envelopeFromAction(action);
          if (!parsed.ok) continue;
          const { scope, fence, sessionId, expiresAt } = parsed.envelope;
          if (!sessionId || expiresAt === undefined || expiresAt <= Date.now()) continue;
          const pending = (action.kind === "approval" || action.kind === "question") && action.pendingId
            ? { kind: action.kind, pendingId: action.pendingId } as const : undefined;
          if ((action.kind === "approval" || action.kind === "question") && !pending) continue;
          open({ scope, fence, sessionId, expiresAt, accessRevision: action.accessRevision, pending });
        } while (dirty && !disposed && AppState.currentState === "active");
      } finally { draining = false; }
    };
    const refresh = () => { void drain().catch(() => {}); };
    const tap = native.addListener("onNotificationAction", refresh);
    const state = AppState.addEventListener("change", refresh);
    refresh();
    return () => { disposed = true; tap.remove(); state.remove(); };
  };
}
