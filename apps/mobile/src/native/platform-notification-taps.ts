import { AppState } from "react-native";
import { PRIVATE_CHAT_V2 } from "../chat/private-chat-variant.ts";
import type { DshMobileNativeModule } from "../../modules/dsh-mobile-native/index.ts";
import type { PlatformNotificationDestination } from "../contracts/notifications.ts";
import { parseEventNotificationDestination, type NotificationDestination } from "../store/notification-navigation.ts";
import { envelopeFromAction } from "./platform-notification-runtime.ts";

export { parseEventNotificationDestination };

/** A prior-process tap supplies coordinates only. The navigator must fetch the card again. */
export function createPlatformNotificationTaps(native: DshMobileNativeModule, loginKey: () => string | null) {
  return (
    open: (target: PlatformNotificationDestination) => void,
    onEventTap?: (destination: NotificationDestination, expiresAt: number, current: () => boolean, eventId: string, hint: boolean) => void,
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
          const login = loginKey();
          const actions = await native.drainNotificationActions();
          if (disposed || AppState.currentState !== "active") return;
          if (login !== loginKey()) { dirty = true; continue; }
          const handled = actions.filter(
            action => action.actionId === "open-hint" || (action.actionId === "open" && ((action.scope && action.fence) || action.eventDestination)),
          );
          if (handled.length) await native.ackNotificationActions(handled.map(action => action.eventId));
          if (disposed || AppState.currentState !== "active") return;
          const action = handled.at(-1);
          if (!action) continue;
          if (action.eventDestination) {
            const current = () => !!login && loginKey() === login;
            if (!onEventTap || !current() || action.expiresAt === undefined || !Number.isSafeInteger(action.expiresAt) || action.expiresAt <= Date.now()) continue;
            const destination = parseEventNotificationDestination(action.eventDestination);
            const hint = action.actionId === "open-hint";
            if (!destination || (hint && (!PRIVATE_CHAT_V2 || destination.kind !== "bot-confirm" || !destination.threadId))) continue;
            onEventTap(destination, action.expiresAt, current, action.id.replace(/^agg:/, ""), hint);
            continue;
          }
          if (!("kind" in action)) continue;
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
